//! Namespace-local byte relay. Motor protocols and Webots handles stay outside this process.
use anyhow::{Context, Result, ensure};
use arena_devices::{
    CanFrame,
    link::{self, ControllerConfig},
};
use std::{
    collections::BTreeMap,
    io,
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::net::UnixDatagram,
    },
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};

pub struct SerialPort {
    fd: OwnedFd,
    pending: Vec<u8>,
    deadline: u64,
}
impl SerialPort {
    pub fn new(fd: OwnedFd) -> Self {
        Self {
            fd,
            pending: Vec::new(),
            deadline: 0,
        }
    }
}
pub type Serials = BTreeMap<String, Arc<Mutex<SerialPort>>>;
pub struct DeviceRelay {
    config: ControllerConfig,
    sampled: Arc<AtomicU64>,
    failed: Arc<Mutex<Option<String>>>,
    stale_warned: AtomicBool,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
    serials: Serials,
}
impl DeviceRelay {
    pub fn new(config: ControllerConfig, serials: Serials) -> Result<Self> {
        let socket = UnixDatagram::bind(&config.peer).context("bind isolated device relay")?;
        socket.set_nonblocking(true)?;
        let buses: Vec<_> = config
            .buses
            .iter()
            .map(|name| raw_can(name, config.can_command_ids.get(name)))
            .collect::<Result<_>>()?;
        let sampled = Arc::new(AtomicU64::new(0));
        let failed = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));
        let (latest, failure, stopping, options, ports) = (
            sampled.clone(),
            failed.clone(),
            stop.clone(),
            config.clone(),
            serials.clone(),
        );
        let thread = thread::Builder::new()
            .name("device-relay".into())
            .spawn(move || {
                let result = run(&options, socket, buses, &ports, &latest, &stopping);
                if let Err(error) = result {
                    *failure.lock().unwrap() = Some(format!("{error:#}"));
                }
            })?;
        Ok(Self {
            config,
            sampled,
            failed,
            stale_warned: AtomicBool::new(false),
            stop,
            thread: Some(thread),
            serials,
        })
    }
    pub fn link_failure(&self) -> Option<String> {
        if self.config.fault_file.exists() {
            return Some("Webots link fault marker is present".into());
        }
        if let Some(error) = self.failed.lock().unwrap().as_ref() {
            return Some(format!("device relay exited: {error}"));
        }
        None
    }
    pub fn freshness_failure(&self) -> Option<String> {
        if let Some(error) = self.link_failure() {
            return Some(error);
        }
        let sampled = self.sampled.load(Ordering::Acquire);
        if sampled == 0 {
            return Some("no valid physical sample received".into());
        }
        let age = link::now_ns().saturating_sub(sampled);
        let timeout = self.config.definition.devices.sample_timeout_ms;
        (age > timeout * 1_000_000).then(|| {
            format!(
                "physical sample age {:.3} ms exceeds {timeout} ms",
                age as f64 / 1e6
            )
        })
    }
    pub fn fresh(&self) -> bool {
        self.freshness_failure().is_none()
    }
    pub fn warn_if_stale(&self) {
        if let Some(reason) = self.freshness_failure() {
            if !self.stale_warned.swap(true, Ordering::Relaxed) {
                tracing::warn!(%reason, "physical device feedback is stale; programs continue running");
            }
        } else {
            self.stale_warned.store(false, Ordering::Relaxed);
        }
    }
    pub fn enable(&self) -> Result<()> {
        ensure!(
            self.link_failure().is_none() && self.sampled.load(Ordering::Acquire) != 0,
            "robot device feedback is not ready or device link has failed"
        );
        self.warn_if_stale();
        std::fs::write(&self.config.enabled_file, b"enabled")?;
        Ok(())
    }
    pub fn disable(&self) {
        let _ = std::fs::remove_file(&self.config.enabled_file);
    }
    pub fn remote(&self, receiver: &str, values: &[i32; 13], expires_ns: u64) -> Result<()> {
        ensure!(
            self.fresh() && self.config.enabled_file.is_file(),
            "robot devices are not enabled"
        );
        let spec = self
            .config
            .definition
            .remotes
            .iter()
            .find(|r| r.name == receiver)
            .context("unknown remote receiver")?;
        write_serial(
            self.serials
                .get(&spec.serial_port)
                .context("remote serial port not available")?,
            &link::control_pad(values)?,
            expires_ns.min(link::now_ns() + 50_000_000),
        )
    }
}
impl Drop for DeviceRelay {
    fn drop(&mut self) {
        self.disable();
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
pub(crate) fn raw_can(
    name: &str,
    commands: Option<&std::collections::BTreeSet<u32>>,
) -> Result<OwnedFd> {
    let fd = unsafe {
        libc::socket(
            libc::PF_CAN,
            libc::SOCK_RAW | libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC,
            libc::CAN_RAW,
        )
    };
    ensure!(
        fd >= 0,
        "open isolated SocketCAN: {}",
        io::Error::last_os_error()
    );
    let fd = unsafe { OwnedFd::from_raw_fd(fd) };
    if let Some(commands) = commands {
        // Match standard data frames only. CAN_ERR_FLAG selects error reception,
        // so including it in this mask would silently exclude native commands.
        let filters: Vec<[u32; 2]> = commands.iter().map(|id| [*id, 0xc000_07ff]).collect();
        ensure!(
            unsafe {
                libc::setsockopt(
                    fd.as_raw_fd(),
                    libc::SOL_CAN_RAW,
                    libc::CAN_RAW_FILTER,
                    filters.as_ptr().cast(),
                    std::mem::size_of_val(filters.as_slice()) as u32,
                )
            } == 0,
            "filter isolated native CAN command identifiers"
        );
    }
    let name = std::ffi::CString::new(name)?;
    let index = unsafe { libc::if_nametoindex(name.as_ptr()) };
    ensure!(index > 0, "unknown isolated CAN interface");
    let mut address: libc::sockaddr_can = unsafe { std::mem::zeroed() };
    address.can_family = libc::AF_CAN as u16;
    address.can_ifindex = index as i32;
    ensure!(
        unsafe {
            libc::bind(
                fd.as_raw_fd(),
                &address as *const _ as *const libc::sockaddr,
                std::mem::size_of_val(&address) as u32,
            )
        } == 0,
        "bind isolated SocketCAN: {}",
        io::Error::last_os_error()
    );
    Ok(fd)
}
fn write_serial(port: &Arc<Mutex<SerialPort>>, bytes: &[u8], deadline: u64) -> Result<()> {
    // Serial contention must not block the motor-feedback scheduler.
    let mut port = match port.try_lock() {
        Ok(port) => port,
        Err(std::sync::TryLockError::WouldBlock) => return Ok(()),
        Err(std::sync::TryLockError::Poisoned(_)) => {
            anyhow::bail!("isolated serial writer panicked")
        }
    };
    let mut poll = libc::pollfd {
        fd: port.fd.as_raw_fd(),
        events: libc::POLLOUT,
        revents: 0,
    };
    ensure!(
        unsafe { libc::poll(&mut poll, 1, 0) } >= 0,
        "poll isolated PTY"
    );
    if poll.revents & libc::POLLHUP != 0 {
        // No consumer: do not build a stale startup backlog. A closed reader ends its stream.
        port.pending.clear();
        return Ok(());
    }
    if !port.pending.is_empty() {
        ensure!(
            link::now_ns() <= port.deadline,
            "partial serial frame expired under backpressure"
        );
        let written = unsafe {
            libc::write(
                port.fd.as_raw_fd(),
                port.pending.as_ptr().cast(),
                port.pending.len(),
            )
        };
        if written < 0 {
            let error = io::Error::last_os_error();
            if matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
            ) {
                return Ok(());
            }
            return Err(error).context("finish isolated PTY frame");
        }
        port.pending.drain(..written as usize);
        if !port.pending.is_empty() {
            return Ok(());
        }
    }
    if link::now_ns() > deadline {
        return Ok(());
    }
    let written = unsafe { libc::write(port.fd.as_raw_fd(), bytes.as_ptr().cast(), bytes.len()) };
    if written < 0 {
        let error = io::Error::last_os_error();
        if matches!(
            error.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
        ) {
            return Ok(()); // No prefix was sent: discard this whole frame, not part of a stream.
        }
        return Err(error).context("write isolated PTY");
    }
    if (written as usize) < bytes.len() {
        // A consumed prefix cannot be undone with tcflush. Finish its tail before another frame.
        port.pending.extend_from_slice(&bytes[written as usize..]);
        port.deadline = deadline;
    }
    Ok(())
}
fn run(
    config: &ControllerConfig,
    socket: UnixDatagram,
    buses: Vec<OwnedFd>,
    serials: &Serials,
    latest: &AtomicU64,
    stopping: &AtomicBool,
) -> Result<()> {
    let mut cyclic: Vec<_> = config
        .buses
        .iter()
        .map(|bus| {
            config
                .can_command_ids
                .contains_key(bus)
                .then(|| crate::can_feedback::CyclicFeedback::new(bus))
                .transpose()
        })
        .collect::<Result<_>>()?;
    let timeout = config.definition.devices.sample_timeout_ms * 1_000_000;
    let mut buffer = [0; link::MAX_PACKET];
    let mut can_cache = BTreeMap::<(usize, u32), (u64, [u8; 16])>::new();
    let mut serial_cache = BTreeMap::<usize, (u64, Vec<u8>)>::new();
    let mut serial_sent = BTreeMap::<usize, u64>::new();
    let period = Duration::from_micros(500);
    let mut next = std::time::Instant::now();
    while !stopping.load(Ordering::Acquire) {
        for (index, bus) in buses.iter().enumerate() {
            for _ in 0..128 {
                let mut raw = [0; 16];
                let size =
                    unsafe { libc::read(bus.as_raw_fd(), raw.as_mut_ptr().cast(), raw.len()) };
                if size < 0 {
                    let error = io::Error::last_os_error();
                    if error.kind() == io::ErrorKind::WouldBlock {
                        break;
                    }
                    return Err(error).context("read isolated CAN");
                }
                if size != 16 || CanFrame::decode(&raw).is_err() || !config.enabled_file.is_file() {
                    continue;
                }
                let packet = link::encode(
                    link::CAN_COMMAND,
                    index as u16,
                    config.generation,
                    link::now_ns(),
                    &raw,
                )?;
                match socket.send_to(&packet, &config.socket) {
                    Ok(_) => {}
                    Err(error)
                        if [
                            io::ErrorKind::WouldBlock,
                            io::ErrorKind::NotFound,
                            io::ErrorKind::ConnectionRefused,
                        ]
                        .contains(&error.kind()) => {}
                    Err(error) => return Err(error).context("send device command"),
                }
            }
        }
        for _ in 0..128 {
            let (size, peer) = match socket.recv_from(&mut buffer) {
                Ok(value) => value,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => break,
                Err(error) => return Err(error).context("receive device feedback"),
            };
            if peer.as_pathname() != Some(config.socket.as_path()) {
                continue;
            }
            let Ok(packet) =
                link::decode(&buffer[..size], &config.generation, link::now_ns(), timeout)
            else {
                continue;
            };
            match packet.kind {
                link::FEEDBACK_SAMPLE => {
                    let Ok(entries) = link::decode_feedback(packet.payload) else {
                        continue;
                    };
                    if entries.iter().any(|entry| match entry.kind {
                        link::CAN_FEEDBACK => entry.endpoint as usize >= buses.len(),
                        link::SERIAL_FEEDBACK => config
                            .serial_ports
                            .get(entry.endpoint as usize)
                            .is_none_or(|name| !serials.contains_key(name)),
                        _ => true,
                    }) {
                        continue;
                    }
                    let mut next_can = BTreeMap::new();
                    let mut next_serial = BTreeMap::new();
                    for entry in entries {
                        if entry.kind == link::CAN_FEEDBACK {
                            let frame = CanFrame::decode(entry.payload)?;
                            next_can.insert(
                                (entry.endpoint as usize, frame.id),
                                (packet.sampled_ns, frame.encode()),
                            );
                        } else {
                            next_serial.insert(
                                entry.endpoint as usize,
                                (packet.sampled_ns, entry.payload.to_vec()),
                            );
                        }
                    }
                    can_cache = next_can;
                    serial_cache = next_serial;
                    latest.fetch_max(packet.sampled_ns, Ordering::AcqRel);
                }
                link::CAN_REPLY => {
                    if let Some(bus) = buses.get(packet.endpoint as usize)
                        && let Ok(frame) = CanFrame::decode(packet.payload)
                        && config.enabled_file.is_file()
                    {
                        let raw = frame.encode();
                        let _ =
                            unsafe { libc::write(bus.as_raw_fd(), raw.as_ptr().cast(), raw.len()) };
                    }
                }
                link::CAN_FEEDBACK => {
                    let index = packet.endpoint as usize;
                    let Some(_) = buses.get(index) else {
                        continue;
                    };
                    let Ok(frame) = CanFrame::decode(packet.payload) else {
                        continue;
                    };
                    can_cache.insert((index, frame.id), (packet.sampled_ns, frame.encode()));
                }
                link::SERIAL_FEEDBACK => {
                    let Some(name) = config.serial_ports.get(packet.endpoint as usize) else {
                        continue;
                    };
                    if serials.contains_key(name) {
                        serial_cache.insert(
                            packet.endpoint as usize,
                            (packet.sampled_ns, packet.payload.to_vec()),
                        );
                    }
                }
                link::HEARTBEAT if packet.payload.is_empty() => {
                    latest.fetch_max(packet.sampled_ns, Ordering::AcqRel);
                }
                _ => {}
            }
        }
        // Renew native transport from the last physical source, never from receipt time.
        // Coalesce controller bursts, so Webots/Unix scheduling does not dictate CAN cadence.
        let now = link::now_ns();
        can_cache.retain(|_, (sampled, _)| now.saturating_sub(*sampled) <= timeout);
        serial_cache.retain(|_, (sampled, _)| now.saturating_sub(*sampled) <= timeout);
        for ((index, id), (sampled, raw)) in &can_cache {
            let aliases_command = config
                .can_command_ids
                .get(&config.buses[*index])
                .is_some_and(|ids| ids.contains(id));
            if !aliases_command && let Some(scheduler) = &mut cyclic[*index] {
                scheduler.update(*id, raw, *sampled, timeout)?;
            } else {
                let _ = unsafe {
                    libc::write(buses[*index].as_raw_fd(), raw.as_ptr().cast(), raw.len())
                };
            }
        }
        for (index, scheduler) in cyclic.iter_mut().enumerate() {
            if let Some(scheduler) = scheduler {
                scheduler.retain(|id| can_cache.contains_key(&(index, id)))?;
            }
        }
        // IMU freshness has a different transport budget from the 2 ms motor watchdog.
        // Sending the same serial sample at CAN cadence floods the native serial parser.
        // Bound serial delivery to 500 Hz, while retaining the physical source expiry above.
        for (index, (sampled, bytes)) in &serial_cache {
            if now.saturating_sub(*serial_sent.get(index).unwrap_or(&0)) >= 2_000_000
                && let Some(port) = serials.get(&config.serial_ports[*index])
            {
                write_serial(port, bytes, sampled.saturating_add(timeout))?;
                serial_sent.insert(*index, now);
            }
        }
        next += period;
        let now = std::time::Instant::now();
        if next > now {
            thread::sleep(next - now);
        } else {
            next = now;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_sample_warns_without_failing_link_or_blocking_program_enable() {
        let directory = std::env::temp_dir().join(format!(
            "arena-stale-feedback-{}-{}",
            std::process::id(),
            link::now_ns()
        ));
        std::fs::create_dir(&directory).unwrap();
        let robot: serde_json::Value =
            serde_json::from_str(include_str!("../../../configs/robots/axis-rig.json")).unwrap();
        let config: ControllerConfig = serde_json::from_value(serde_json::json!({
            "robot_id": "test", "generation": ([0; 16]), "max_joint_torque_nm": 10.,
            "definition": robot["hardware"], "buses": [], "serial_ports": [],
            "socket": directory.join("socket"), "peer": directory.join("peer"),
            "diagnostic": directory.join("diagnostic"),
            "enabled_file": directory.join("enabled"), "fault_file": directory.join("fault")
        }))
        .unwrap();
        let relay = DeviceRelay {
            config,
            sampled: Arc::new(AtomicU64::new(link::now_ns() - 1_000_000_000)),
            failed: Arc::new(Mutex::new(None)),
            stale_warned: AtomicBool::new(false),
            stop: Arc::new(AtomicBool::new(false)),
            thread: None,
            serials: Serials::new(),
        };
        assert!(!relay.fresh());
        assert!(relay.link_failure().is_none());
        relay.enable().unwrap();
        assert!(relay.config.enabled_file.exists());
        assert!(relay.stale_warned.load(Ordering::Relaxed));
        relay.sampled.store(link::now_ns(), Ordering::Release);
        relay.warn_if_stale();
        assert!(!relay.stale_warned.load(Ordering::Relaxed));
        std::fs::write(&relay.config.fault_file, b"fault").unwrap();
        assert!(relay.link_failure().is_some());
        assert!(relay.enable().is_err());
        relay.disable();
        drop(relay);
        std::fs::remove_dir_all(directory).unwrap();
    }

    fn pipe() -> (OwnedFd, OwnedFd) {
        let mut fds = [-1; 2];
        assert_eq!(
            unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_NONBLOCK | libc::O_CLOEXEC) },
            0
        );
        unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) }
    }

    #[test]
    fn backpressure_preserves_partial_tail_before_next_frame() {
        let (reader, writer) = pipe();
        let filler = [42u8; 4096];
        while unsafe { libc::write(writer.as_raw_fd(), filler.as_ptr().cast(), filler.len()) } > 0 {
        }
        // The receiver has already consumed a frame prefix. Only its unsent tail remains.
        let port = Arc::new(Mutex::new(SerialPort {
            fd: writer,
            pending: vec![3, 4],
            deadline: link::now_ns() + 1_000_000_000,
        }));
        write_serial(&port, &[5, 6], link::now_ns() + 1_000_000_000).unwrap();
        assert_eq!(port.lock().unwrap().pending, [3, 4]);
        let mut buffer = [0u8; 4096];
        while unsafe { libc::read(reader.as_raw_fd(), buffer.as_mut_ptr().cast(), buffer.len()) }
            > 0
        {}
        write_serial(&port, &[7, 8], link::now_ns() + 1_000_000_000).unwrap();
        let size =
            unsafe { libc::read(reader.as_raw_fd(), buffer.as_mut_ptr().cast(), buffer.len()) };
        assert_eq!(&buffer[..size as usize], &[3, 4, 7, 8]);
        assert!(port.lock().unwrap().pending.is_empty());
    }

    #[test]
    fn busy_serial_writer_does_not_block_motor_feedback_thread() {
        let (_reader, writer) = pipe();
        let port = Arc::new(Mutex::new(SerialPort::new(writer)));
        let guard = port.lock().unwrap();
        let (send, receive) = std::sync::mpsc::channel();
        let other = port.clone();
        let thread = std::thread::spawn(move || {
            send.send(write_serial(&other, &[1, 2], link::now_ns() + 1_000_000_000).is_ok())
                .unwrap();
        });
        assert!(receive.recv_timeout(Duration::from_secs(1)).unwrap());
        drop(guard);
        thread.join().unwrap();
    }

    #[test]
    fn expired_partial_frame_fails_instead_of_renewing_old_input() {
        let (_reader, writer) = pipe();
        let port = Arc::new(Mutex::new(SerialPort {
            fd: writer,
            pending: vec![3, 4],
            deadline: 0,
        }));
        let error = write_serial(&port, &[5, 6], link::now_ns() + 1_000_000).unwrap_err();
        assert!(error.to_string().contains("partial serial frame expired"));
        assert_eq!(port.lock().unwrap().pending, [3, 4]);
    }

    #[test]
    fn unopened_pty_does_not_queue_stale_sensor_frames() {
        let (mut master, mut slave) = (-1, -1);
        assert_eq!(
            unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    std::ptr::null(),
                )
            },
            0
        );
        let (master, slave) =
            unsafe { (OwnedFd::from_raw_fd(master), OwnedFd::from_raw_fd(slave)) };
        let mut name = [0i8; 256];
        assert_eq!(
            unsafe { libc::ttyname_r(slave.as_raw_fd(), name.as_mut_ptr(), name.len()) },
            0
        );
        let mut raw = std::mem::MaybeUninit::<libc::termios>::uninit();
        assert_eq!(
            unsafe { libc::tcgetattr(slave.as_raw_fd(), raw.as_mut_ptr()) },
            0
        );
        let mut raw = unsafe { raw.assume_init() };
        unsafe { libc::cfmakeraw(&mut raw) };
        assert_eq!(
            unsafe { libc::tcsetattr(slave.as_raw_fd(), libc::TCSANOW, &raw) },
            0
        );
        drop(slave);
        let port = Arc::new(Mutex::new(SerialPort::new(master)));
        write_serial(&port, &[1, 2], link::now_ns() + 1_000_000_000).unwrap();
        let fd = unsafe {
            libc::open(
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOCTTY,
            )
        };
        assert!(fd >= 0);
        let reader = unsafe { OwnedFd::from_raw_fd(fd) };
        let mut buffer = [0u8; 16];
        assert_eq!(
            unsafe { libc::read(reader.as_raw_fd(), buffer.as_mut_ptr().cast(), buffer.len()) },
            -1
        );
        write_serial(&port, &[7, 8], link::now_ns() + 1_000_000_000).unwrap();
        let mut readable = libc::pollfd {
            fd: reader.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        assert_eq!(unsafe { libc::poll(&mut readable, 1, 1000) }, 1);
        assert_eq!(
            unsafe { libc::read(reader.as_raw_fd(), buffer.as_mut_ptr().cast(), buffer.len()) },
            2
        );
        assert_eq!(&buffer[..2], &[7, 8]);
    }
}
