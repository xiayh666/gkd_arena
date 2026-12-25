//! SDK-thread sampling with a bounded latest-scan publication worker.
use anyhow::{Context, Result, ensure};
use arena_devices::{
    lidar::{self, Scan},
    link::ControllerConfig,
};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
#[derive(Default)]
struct Slot {
    latest: Option<Scan>,
    stop: bool,
}
struct Capture {
    sensor: super::sdk::Lidar,
    generation: [u8; 16],
    sequence: u64,
    slice: u64,
    begin: u64,
    next: u64,
    points: Vec<lidar::Point>,
    free_rays: Vec<lidar::Point>,
    imu: Vec<lidar::Imu>,
    slot: Arc<(Mutex<Slot>, Condvar)>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Drop for Capture {
    fn drop(&mut self) {
        {
            let mut state = self.slot.0.lock().unwrap();
            state.stop = true;
            self.slot.1.notify_one();
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
pub struct Lidars {
    captures: Vec<Capture>,
}
impl Lidars {
    pub fn new(robot: &super::sdk::Robot, config: &ControllerConfig) -> Self {
        let mut captures = Vec::new();
        for spec in &config.definition.lidars {
            let result = (|| -> Result<Capture> {
                spec.validate()?;
                let sensor = robot.lidar(spec)?;
                let directory = config
                    .socket
                    .parent()
                    .context("lidar directory")?
                    .join("lidars");
                std::fs::create_dir_all(&directory)?;
                let target = directory.join(format!("{}.scan", spec.name));
                let slot = Arc::new((Mutex::new(Slot::default()), Condvar::new()));
                let queue = slot.clone();
                let name = spec.name.clone();
                let worker = thread::Builder::new().name(format!("lidar-{name}")).spawn(move || {
                    if let Err(error) = publish_scans(queue, target, &name) {
                        tracing::error!(lidar=%name,%error,"lidar publisher stopped; motor feedback remains independent");
                    }
                })?;
                Ok(Capture {
                    sensor,
                    generation: config.generation,
                    sequence: 0,
                    slice: 0,
                    begin: 0,
                    next: 20_000_000,
                    points: Vec::with_capacity(lidar::MAX_POINTS),
                    free_rays: Vec::with_capacity(lidar::MAX_POINTS),
                    imu: Vec::with_capacity(100),
                    slot,
                    worker: Some(worker),
                })
            })();
            match result {
                Ok(c) => captures.push(c),
                Err(error) => {
                    tracing::error!(lidar=%spec.name,%error,"lidar unavailable; motor feedback remains independent")
                }
            }
        }
        Self { captures }
    }
    pub fn sample(&mut self, time: f64, wall: u64) {
        let now = (time * 1e9).round() as u64;
        for c in &mut self.captures {
            if let Some(imu) = c.sensor.imu(now) {
                c.imu.push(imu);
                c.imu
                    .retain(|i| i.time_ns >= now.saturating_sub(500_000_000));
            }
            if now < c.next {
                continue;
            }
            c.next = now + 20_000_000;
            if let Some((points, free)) = c.sensor.points(c.slice, (now - c.begin) as u32) {
                c.points.extend(points);
                c.free_rays.extend(free);
            }
            c.slice += 1;
            if now - c.begin >= lidar::SCAN_NS {
                c.sequence += 1;
                let scan = Scan {
                    schema_version: 2,
                    generation: c.generation,
                    sequence: c.sequence,
                    sampled_ns: wall,
                    begin_ns: c.begin,
                    end_ns: now,
                    points: std::mem::take(&mut c.points),
                    free_rays: std::mem::take(&mut c.free_rays),
                    imu: c.imu.clone(),
                };
                let mut slot = c.slot.0.lock().unwrap();
                slot.latest = Some(scan);
                c.slot.1.notify_one();
                c.begin = now;
            }
        }
    }
}

fn publish_scans(
    queue: Arc<(Mutex<Slot>, Condvar)>,
    target: std::path::PathBuf,
    name: &str,
) -> Result<()> {
    let mut warned = false;
    loop {
        let scan = {
            let mut state = queue.0.lock().unwrap();
            while state.latest.is_none() && !state.stop {
                state = queue.1.wait(state).unwrap();
            }
            if state.stop {
                break;
            }
            state.latest.take().unwrap()
        };
        if let Err(error) = scan.validate(&scan.generation, scan.sampled_ns) {
            if !warned {
                tracing::warn!(lidar=%name,%error,points=scan.points.len(),imu=scan.imu.len(),"discarding incomplete lidar scan");
                warned = true;
            }
            continue;
        }
        let bytes = serde_json::to_vec(&scan)?;
        ensure!(
            bytes.len() <= lidar::MAX_BYTES,
            "lidar serialization exceeds capacity"
        );
        let temporary = target.with_extension("pending");
        std::fs::write(&temporary, bytes)?;
        std::fs::rename(temporary, &target)?;
    }
    Ok(())
}
