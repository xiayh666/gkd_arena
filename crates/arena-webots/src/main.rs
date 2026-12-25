//! Webots-specific physical sampling and device simulation. SDK calls stay on the step thread.
mod cameras;
mod lidars;
mod sdk;
use anyhow::{Context, Result, ensure};
use arena_devices::{
    CanFrame, Devices, JointSample, PhysicalCommand, imu_serial,
    link::{self, ControllerConfig},
};
use std::{
    collections::BTreeMap,
    os::unix::net::UnixDatagram,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};

struct Shared {
    devices: Devices,
    serials: BTreeMap<u16, (u64, Vec<u8>)>,
    magnets: BTreeMap<String, (u64, bool)>,
}
struct Io {
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
    received: Arc<AtomicU64>,
    sent: Arc<AtomicU64>,
}
impl Drop for Io {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
fn transport(config: &ControllerConfig, shared: Arc<Mutex<Shared>>) -> Result<Io> {
    let socket = UnixDatagram::bind(&config.socket).context("bind controller device channel")?;
    socket.set_nonblocking(true)?;
    let config = config.clone();
    let stop = Arc::new(AtomicBool::new(false));
    let stopping = stop.clone();
    let received = Arc::new(AtomicU64::new(0));
    let rx = received.clone();
    let sent = Arc::new(AtomicU64::new(0));
    let tx = sent.clone();
    let thread = thread::spawn(move || {
        let timeout = config.definition.devices.sample_timeout_ms * 1_000_000;
        let mut buffer = [0; link::MAX_PACKET];
        while !stopping.load(Ordering::Acquire) {
            if !config.enabled_file.is_file() {
                shared.lock().unwrap().devices.stop();
            }
            for _ in 0..128 {
                let (size, peer) = match socket.recv_from(&mut buffer) {
                    Ok(value) => value,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(_) => break,
                };
                if peer.as_pathname() != Some(config.peer.as_path())
                    || !config.enabled_file.is_file()
                {
                    continue;
                }
                let now = link::now_ns();
                let Ok(packet) = link::decode(&buffer[..size], &config.generation, now, timeout)
                else {
                    continue;
                };
                if packet.kind != link::CAN_COMMAND {
                    continue;
                }
                let Some(bus) = config.buses.get(packet.endpoint as usize) else {
                    continue;
                };
                if let Ok(frame) = CanFrame::decode(packet.payload) {
                    let reply = {
                        let mut state = shared.lock().unwrap();
                        let stamp = state.devices.sampled_ns().unwrap_or(0);
                        state
                            .devices
                            .query(bus, &frame, now)
                            .ok()
                            .flatten()
                            .map(|reply| (reply, stamp))
                    };
                    if let Some((reply, stamp)) = reply {
                        if let Ok(bytes) = link::encode(
                            link::CAN_REPLY,
                            packet.endpoint,
                            config.generation,
                            stamp,
                            &reply.encode(),
                        ) {
                            let _ = socket.send_to(&bytes, &config.peer);
                        }
                        continue;
                    }
                    let channels: Vec<_> = config
                        .definition
                        .electromagnets
                        .iter()
                        .filter(|m| &m.bus == bus && m.command_id == frame.id)
                        .collect();
                    if !channels.is_empty() {
                        if frame.len == 1 {
                            let allowed = channels.iter().fold(0u8, |mask, m| mask | (1 << m.bit));
                            if frame.data[0] & !allowed == 0 {
                                let mut state = shared.lock().unwrap();
                                for m in channels {
                                    state.magnets.insert(
                                        m.name.clone(),
                                        (now, frame.data[0] & (1 << m.bit) != 0),
                                    );
                                }
                                rx.fetch_add(1, Ordering::Relaxed);
                            }
                        }
                        continue;
                    }
                }
                if let Ok(frame) = CanFrame::decode(packet.payload)
                    && shared
                        .lock()
                        .unwrap()
                        .devices
                        .receive(bus, frame, now)
                        .unwrap_or(false)
                {
                    rx.fetch_add(1, Ordering::Relaxed);
                }
            }
            let now = link::now_ns();
            let (frames, sampled, serials, fresh) = {
                let mut state = shared.lock().unwrap();
                let frames = state.devices.feedback(now).unwrap_or_default();
                (
                    frames,
                    state.devices.sampled_ns().unwrap_or(0),
                    state.serials.clone(),
                    state.devices.fresh(now),
                )
            };
            if fresh {
                let can: Vec<_> = frames
                    .into_iter()
                    .filter_map(|(bus, frame)| {
                        config
                            .buses
                            .iter()
                            .position(|b| b == &bus)
                            .map(|index| (index as u16, frame))
                    })
                    .collect();
                let serial: Vec<_> = serials
                    .into_iter()
                    .filter_map(|(index, (stamp, bytes))| {
                        (stamp == sampled).then_some((index, bytes))
                    })
                    .collect();
                // One source clock and one datagram: CAN cannot crowd the IMU out of the queue.
                match link::encode_feedback(&can, &serial).and_then(|payload| {
                    link::encode(
                        link::FEEDBACK_SAMPLE,
                        0,
                        config.generation,
                        sampled,
                        &payload,
                    )
                }) {
                    Ok(packet) => {
                        if socket.send_to(&packet, &config.peer).is_ok() {
                            tx.fetch_add(can.len() as u64, Ordering::Relaxed);
                        }
                    }
                    Err(error) => {
                        tracing::error!(%error, "physical sample cannot fit transport");
                        shared.lock().unwrap().devices.stop();
                        break;
                    }
                }
            }
            thread::sleep(Duration::from_micros(500));
        }
    });
    Ok(Io {
        stop,
        thread: Some(thread),
        received,
        sent,
    })
}
fn run() -> Result<()> {
    let path = std::env::args_os()
        .nth(1)
        .context("controller requires a configuration file argument")?;
    let config: ControllerConfig = serde_json::from_slice(&std::fs::read(path)?)?;
    ensure!(
        config.max_joint_torque_nm.is_finite() && config.max_joint_torque_nm > 0.,
        "invalid joint torque limit"
    );
    let registry = config.definition.registry()?;
    let devices = Devices::with_registry(config.definition.devices.clone(), &registry)?;
    let robot = sdk::Robot::new(&config.robot_id)?;
    let gps = config
        .diagnostic_position_device
        .as_ref()
        .map(|name| robot.gps(name))
        .transpose()?;
    let joints: BTreeMap<_, _> = config
        .definition
        .devices
        .joints
        .iter()
        .map(|name| Ok((name.clone(), robot.joint(name, config.max_joint_torque_nm)?)))
        .collect::<Result<_>>()?;
    let imus: Vec<_> = config
        .definition
        .imus
        .iter()
        .map(|imu| {
            let index = config
                .serial_ports
                .iter()
                .position(|p| p == &imu.serial_port)
                .context("unmapped IMU serial port")? as u16;
            Ok((index, robot.imu(&imu.orientation_device, &imu.gyro_device)?))
        })
        .collect::<Result<_>>()?;
    let magnets: BTreeMap<_, _> = config
        .definition
        .electromagnets
        .iter()
        .map(|m| Ok((m.name.clone(), robot.connector(&m.name)?)))
        .collect::<Result<_>>()?;
    let shared = Arc::new(Mutex::new(Shared {
        devices,
        serials: BTreeMap::new(),
        magnets: BTreeMap::new(),
    }));
    let io = transport(&config, shared.clone())?;
    tracing::info!(robot_id=%config.robot_id,"controller connected; waiting for finite physical feedback");
    let mut previous = BTreeMap::new();
    let mut previous_time = None;
    if let Some((translation_m, rotation)) = robot.pose() {
        // One startup snapshot, before any physics step; not a live webpage feed.
        let path = config.diagnostic.with_extension("initial.json");
        let temporary = path.with_extension("tmp");
        std::fs::write(
            &temporary,
            serde_json::to_vec(
                &serde_json::json!({"translation_m":translation_m,"rotation":rotation}),
            )?,
        )?;
        std::fs::rename(temporary, path)?;
    }
    let mut cameras = cameras::Cameras::new(&robot, &config);
    let mut lidars = lidars::Lidars::new(&robot, &config);
    let mut diagnostic_at = 0.;
    let mut sequence = 0u64;
    let mut invalid = false;
    while robot.step() {
        let time = robot.time();
        let wall = link::now_ns();
        let mut samples = BTreeMap::new();
        for (name, joint) in &joints {
            let (position, torque) = joint.sample();
            let velocity = previous_time.map_or(0., |last| {
                if time > last {
                    (position - previous.get(name).copied().unwrap_or(position)) / (time - last)
                } else {
                    0.
                }
            });
            samples.insert(
                name.clone(),
                JointSample {
                    position_rad: position,
                    velocity_rad_s: velocity,
                    torque_nm: torque,
                },
            );
        }
        let mut serials = BTreeMap::<u16, (u64, Vec<u8>)>::new();
        let mut imu_valid = true;
        for (index, imu) in &imus {
            match imu.sample().and_then(|(rpy, gyro)| imu_serial(rpy, gyro)) {
                Ok(bytes) => serials
                    .entry(*index)
                    .or_insert_with(|| (wall, Vec::new()))
                    .1
                    .extend(bytes),
                Err(_) => imu_valid = false,
            }
        }
        let commands = {
            let mut state = shared.lock().unwrap();
            if !imu_valid || state.devices.update(samples.clone(), wall).is_err() {
                state.devices.stop();
                state.serials.clear();
                if !invalid {
                    tracing::warn!(robot_id=%config.robot_id,"non-finite or incomplete physical sample; output disabled");
                }
                invalid = true;
                BTreeMap::new()
            } else {
                invalid = false;
                state.serials = serials;
                if !config.enabled_file.is_file() {
                    state.devices.stop();
                }
                state.devices.commands(wall)
            }
        };
        let mut applied = BTreeMap::new();
        for (name, joint) in &joints {
            applied.insert(
                name.clone(),
                joint.apply(
                    commands
                        .get(name)
                        .copied()
                        .unwrap_or(PhysicalCommand::Torque(0.)),
                ),
            );
        }
        let magnet_commands = {
            let state = shared.lock().unwrap();
            magnets
                .keys()
                .map(|name| {
                    let powered = !invalid
                        && config.enabled_file.is_file()
                        && state.devices.fresh(wall)
                        && state.magnets.get(name).is_some_and(|(stamp, on)| {
                            *on && wall >= *stamp && wall - stamp <= 100_000_000
                        });
                    (name.clone(), powered)
                })
                .collect::<BTreeMap<_, _>>()
        };
        let magnet_status: BTreeMap<_, _> = magnets
            .iter()
            .map(|(name, magnet)| {
                let powered = magnet_commands[name];
                let (present, attached) = magnet.apply(powered);
                (
                    name.clone(),
                    serde_json::json!({"powered":powered,"aligned":present,"attached":attached}),
                )
            })
            .collect();
        cameras.sample(time, link::now_ns());
        lidars.sample(time, link::now_ns());
        if time >= diagnostic_at {
            let diagnostic = serde_json::json!({"robot_id":config.robot_id,"sequence":sequence,"simulation_time_s":time,
                "sample_monotonic_ns":wall,"joints":samples,"commands":applied,"requested_commands":commands,
                "electromagnets":magnet_status,
                "position_m":gps.as_ref().and_then(|g| g.sample()),
                "can_commands_received":io.received.load(Ordering::Relaxed),"feedback_frames_sent":io.sent.load(Ordering::Relaxed),
                "feedback_current_source":"command echo, not measured current"});
            let temporary = config.diagnostic.with_extension("tmp");
            std::fs::write(&temporary, serde_json::to_vec_pretty(&diagnostic)?)?;
            std::fs::rename(temporary, &config.diagnostic)?;
            diagnostic_at = time + 0.05;
        }
        previous = samples
            .iter()
            .map(|(name, sample)| (name.clone(), sample.position_rad))
            .collect();
        previous_time = Some(time);
        sequence += 1;
    }
    shared.lock().unwrap().devices.stop();
    for joint in joints.values() {
        joint.apply(PhysicalCommand::Torque(0.));
    }
    drop(io);
    Ok(())
}
fn main() {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_target(false)
        .init();
    if let Err(error) = run() {
        tracing::error!(error=%format!("{error:#}"),"Webots controller failed");
        std::process::exit(1);
    }
}
