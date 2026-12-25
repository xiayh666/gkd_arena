//! Robot-network-local camera and lidar snapshots. Slow readers have no backpressure on physics or capture.
use anyhow::{Context, Result, ensure};
use arena_devices::{
    camera::{self, CameraSpec, Frame},
    lidar::{self, LidarSpec, Scan},
    link::{self, ControllerConfig},
};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
pub struct Servers {
    stop: Arc<AtomicBool>,
    threads: Vec<thread::JoinHandle<()>>,
}
impl Drop for Servers {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}
impl Servers {
    pub fn new(config: &ControllerConfig) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let mut threads = Vec::new();
        let mut groups = BTreeMap::<(String, u16), (Vec<CameraSpec>, Vec<LidarSpec>)>::new();
        for c in &config.definition.cameras {
            groups
                .entry((c.address.clone(), c.port))
                .or_default()
                .0
                .push(c.clone());
        }
        for l in &config.definition.lidars {
            groups
                .entry((l.address.clone(), l.port))
                .or_default()
                .1
                .push(l.clone());
        }
        for ((address, port), (cameras, lidars)) in groups {
            let started = (|| -> Result<_> {
                let listener = TcpListener::bind((address.as_str(), port))
                    .context("bind sensor TCP endpoint")?;
                listener.set_nonblocking(true)?;
                Ok(listener)
            })();
            let listener = match started {
                Ok(l) => l,
                Err(error) => {
                    tracing::error!(%error,port,"sensor endpoint unavailable; physical devices remain independent");
                    continue;
                }
            };
            let stop = stop.clone();
            let config = config.clone();
            threads.push(thread::spawn(move||{let mut clients=Vec::<thread::JoinHandle<()>>::new();while !stop.load(Ordering::Acquire){
    let mut i=0;while i<clients.len(){if clients[i].is_finished(){let _=clients.swap_remove(i).join();}else{i+=1;}}
    match listener.accept(){Ok((mut stream,_))=>{if clients.len()>=8{let _=stream.set_write_timeout(Some(Duration::from_millis(50)));let _=stream.write_all(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");continue;}let config=config.clone();let cameras=cameras.clone();let lidars=lidars.clone();let stopping=stop.clone();clients.push(thread::spawn(move||{if let Err(error)=serve(stream,&config,&cameras,&lidars,&stopping){tracing::debug!(%error,"sensor client disconnected");}}));},Err(e) if e.kind()==std::io::ErrorKind::WouldBlock=>thread::sleep(Duration::from_millis(10)),Err(_)=>break}
   }for t in clients {let _=t.join();}}));
        }
        Self { stop, threads }
    }
}
fn path(config: &ControllerConfig, name: &str) -> Result<PathBuf> {
    Ok(config
        .peer
        .parent()
        .context("missing camera directory")?
        .join("cameras")
        .join(format!("{name}.frame")))
}
fn latest(config: &ControllerConfig, c: &CameraSpec) -> Result<Vec<u8>> {
    let data = camera::read(&path(config, &c.name)?)?;
    let f = Frame::decode(&data, &config.generation, link::now_ns())?;
    ensure!(
        f.width == c.width && f.height == c.height,
        "camera dimensions mismatch"
    );
    Ok(data)
}
fn latest_scan(config: &ControllerConfig, lidar: &LidarSpec) -> Result<Vec<u8>> {
    let path = config
        .peer
        .parent()
        .context("missing lidar directory")?
        .join("lidars")
        .join(format!("{}.scan", lidar.name));
    let file = std::fs::File::open(path)?;
    let mut data = Vec::new();
    file.take(lidar::MAX_BYTES as u64 + 1)
        .read_to_end(&mut data)?;
    ensure!(data.len() <= lidar::MAX_BYTES, "lidar scan too large");
    let scan: Scan = serde_json::from_slice(&data)?;
    scan.validate(&config.generation, link::now_ns())?;
    Ok(data)
}
fn unavailable(stream: &mut TcpStream) -> Result<()> {
    stream.write_all(b"HTTP/1.1 503 Service Unavailable\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")?;
    Ok(())
}
fn serve(
    mut stream: TcpStream,
    config: &ControllerConfig,
    cameras: &[CameraSpec],
    lidars: &[LidarSpec],
    stop: &AtomicBool,
) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_millis(500)))?;
    stream.set_write_timeout(Some(Duration::from_millis(500)))?;
    let mut request = Vec::new();
    let mut buf = [0; 512];
    let deadline = Instant::now() + Duration::from_millis(500);
    while request.len() < 4096 && !request.windows(4).any(|w| w == b"\r\n\r\n") {
        ensure!(!stop.load(Ordering::Acquire), "sensor server stopping");
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .context("sensor request deadline exceeded")?;
        ensure!(!remaining.is_zero(), "sensor request deadline exceeded");
        stream.set_read_timeout(Some(remaining))?;
        let n = stream.read(&mut buf)?;
        ensure!(n > 0, "sensor request closed");
        request.extend_from_slice(&buf[..n]);
    }
    ensure!(
        request.windows(4).any(|w| w == b"\r\n\r\n"),
        "sensor request too large"
    );
    let request = std::str::from_utf8(&request)?;
    let mut parts = request.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next();
    let url = parts.next().unwrap_or("").split('?').next().unwrap_or("");
    if method != Some("GET") {
        return unavailable(&mut stream);
    }
    if let Some(lidar) = lidars
        .iter()
        .find(|l| url == format!("/lidars/{}/scan.json", l.name))
    {
        let data = match latest_scan(config, lidar) {
            Ok(data) => data,
            Err(_) => return unavailable(&mut stream),
        };
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            data.len()
        );
        return write_frame(&mut stream, &[header.as_bytes(), &data], stop);
    }
    let Some((c, mjpeg)) = cameras.iter().find_map(|c| {
        if url == format!("/cameras/{}/frame.jpg", c.name) {
            Some((c, false))
        } else if url == format!("/cameras/{}/stream.mjpg", c.name) {
            Some((c, true))
        } else {
            None
        }
    }) else {
        stream.write_all(
            b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        )?;
        return Ok(());
    };
    let first = match latest(config, c) {
        Ok(v) => v,
        Err(_) => return unavailable(&mut stream),
    };
    if !mjpeg {
        let f = Frame::decode(&first, &config.generation, link::now_ns())?;
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Arena-Sequence: {}\r\nX-Arena-Sampled-Ns: {}\r\nX-Arena-Simulation-Time: {}\r\nConnection: close\r\n\r\n",
            f.jpeg.len(),
            f.sequence,
            f.sampled_ns,
            f.simulation_time_s
        );
        write_frame(&mut stream, &[header.as_bytes(), f.jpeg], stop)?;
        return Ok(());
    }
    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=arena-frame\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")?;
    let mut current = first;
    let mut last = None;
    while !stop.load(Ordering::Acquire) {
        let f = Frame::decode(&current, &config.generation, link::now_ns())?;
        if last != Some(f.sequence) {
            let header = format!(
                "--arena-frame\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nX-Arena-Sequence: {}\r\nX-Arena-Sampled-Ns: {}\r\nX-Arena-Simulation-Time: {}\r\n\r\n",
                f.jpeg.len(),
                f.sequence,
                f.sampled_ns,
                f.simulation_time_s
            );
            write_frame(&mut stream, &[header.as_bytes(), f.jpeg, b"\r\n"], stop)?;
            last = Some(f.sequence);
        }
        thread::sleep(Duration::from_millis(10));
        current = latest(config, c)?;
    }
    Ok(())
}
// A deadline covers the whole frame, including partial writes from a trickling client.
fn write_frame(stream: &mut TcpStream, chunks: &[&[u8]], stop: &AtomicBool) -> Result<()> {
    let deadline = Instant::now() + Duration::from_millis(500);
    for chunk in chunks {
        let mut data = *chunk;
        while !data.is_empty() {
            ensure!(!stop.load(Ordering::Acquire), "sensor server stopping");
            let remaining = deadline
                .checked_duration_since(Instant::now())
                .context("sensor payload send deadline exceeded")?;
            ensure!(
                !remaining.is_zero(),
                "sensor payload send deadline exceeded"
            );
            stream.set_write_timeout(Some(remaining))?;
            let n = stream.write(data)?;
            ensure!(n > 0, "sensor client closed");
            data = &data[n..];
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    // A client that never drains images cannot hold the server past its finite frame deadline.
    #[test]
    fn slow_reader_has_total_deadline() {
        use std::os::fd::AsRawFd;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let _client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let mut stream = listener.accept().unwrap().0;
        let size = 4096_i32;
        assert_eq!(
            unsafe {
                libc::setsockopt(
                    stream.as_raw_fd(),
                    libc::SOL_SOCKET,
                    libc::SO_SNDBUF,
                    (&size as *const i32).cast(),
                    std::mem::size_of_val(&size) as libc::socklen_t,
                )
            },
            0
        );
        let data = vec![1; 4 * 1024 * 1024];
        let start = Instant::now();
        assert!(write_frame(&mut stream, &[&data], &AtomicBool::new(false)).is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
    }
    // LiDAR has the same generation/freshness boundary, including a strict file size limit.
    #[test]
    fn lidar_rejects_stale_foreign_and_oversized_scans() {
        let root = std::env::temp_dir().join(format!("arena-lidar-http-{}", crate::generation()));
        std::fs::create_dir_all(root.join("lidars")).unwrap();
        let config:ControllerConfig=serde_json::from_value(serde_json::json!({"robot_id":"lidar-test","generation":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],"definition":{"devices":{"schema_version":1,"joints":[],"motors":[],"command_timeout_ms":100,"sample_timeout_ms":100}},"buses":[],"serial_ports":[],"socket":root.join("controller.sock"),"peer":root.join("gateway.sock"),"diagnostic":root.join("physical.json"),"enabled_file":root.join("enabled"),"fault_file":root.join("fault"),"max_joint_torque_nm":30})).unwrap();
        let l = LidarSpec {
            name: "scan".into(),
            device: "scan".into(),
            horizontal_resolution: 1024,
            vertical_resolution: 64,
            max_range_m: 40.,
            interface: "sensors".into(),
            address: "127.0.0.1".into(),
            port: 9000,
        };
        let target = root.join("lidars/scan.scan");
        let mut scan = Scan {
            free_rays: vec![],
            schema_version: 1,
            generation: config.generation,
            sequence: 1,
            sampled_ns: link::now_ns(),
            begin_ns: 0,
            end_ns: 100_000_000,
            points: vec![lidar::Point {
                xyz_m: [1., 0., 0.],
                offset_ns: 20_000_000,
            }],
            imu: vec![lidar::Imu {
                time_ns: 20_000_000,
                gyro_rad_s: [0.; 3],
                acceleration_g: [0., 0., 1.],
            }],
        };
        std::fs::write(&target, serde_json::to_vec(&scan).unwrap()).unwrap();
        assert!(latest_scan(&config, &l).is_ok());
        scan.generation = [2; 16];
        std::fs::write(&target, serde_json::to_vec(&scan).unwrap()).unwrap();
        assert!(latest_scan(&config, &l).is_err());
        scan.generation = config.generation;
        scan.sampled_ns = link::now_ns().saturating_sub(2_000_000_000);
        std::fs::write(&target, serde_json::to_vec(&scan).unwrap()).unwrap();
        assert!(latest_scan(&config, &l).is_err());
        std::fs::write(&target, vec![b' '; lidar::MAX_BYTES + 1]).unwrap();
        assert!(latest_scan(&config, &l).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    // Only fresh frames of this run are served; stale or cross-generation images return 503.
    #[test]
    fn snapshots_reject_expired_and_foreign_frames() {
        let root = std::env::temp_dir().join(format!("arena-camera-http-{}", crate::generation()));
        std::fs::create_dir_all(root.join("cameras")).unwrap();
        let config:ControllerConfig=serde_json::from_value(serde_json::json!({"robot_id":"camera-test","generation":[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],"definition":{"devices":{"schema_version":1,"joints":[],"motors":[],"command_timeout_ms":100,"sample_timeout_ms":100}},"buses":[],"serial_ports":[],"socket":root.join("controller.sock"),"peer":root.join("gateway.sock"),"diagnostic":root.join("physical.json"),"enabled_file":root.join("enabled"),"fault_file":root.join("fault"),"max_joint_torque_nm":30})).unwrap();
        let c = CameraSpec {
            name: "eye".into(),
            device: "eye".into(),
            width: 16,
            height: 16,
            fps: 10.,
            interface: "vision".into(),
            address: "127.0.0.1".into(),
            port: 9000,
        };
        let response = |config: &ControllerConfig| {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let cfg = config.clone();
            let cam = c.clone();
            let t = thread::spawn(move || {
                serve(
                    listener.accept().unwrap().0,
                    &cfg,
                    &[cam],
                    &[],
                    &AtomicBool::new(false),
                )
            });
            let mut client = TcpStream::connect(address).unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            client
                .write_all(b"GET /cameras/eye/frame.jpg HTTP/1.1\r\nHost: localhost\r\n\r\n")
                .unwrap();
            let mut data = Vec::new();
            client.read_to_end(&mut data).unwrap();
            t.join().unwrap().unwrap();
            data
        };
        let image = [255, 216, 1, 255, 217];
        let now = link::now_ns();
        let mut f = Frame {
            generation: config.generation,
            sequence: 3,
            sampled_ns: now,
            simulation_time_s: 1.,
            width: 16,
            height: 16,
            jpeg: &image,
        };
        let target = path(&config, "eye").unwrap();
        std::fs::write(&target, f.encode().unwrap()).unwrap();
        let r = response(&config);
        assert!(r.starts_with(b"HTTP/1.1 200"));
        assert!(r.ends_with(&image));
        f.generation = [2; 16];
        std::fs::write(&target, f.encode().unwrap()).unwrap();
        assert!(response(&config).starts_with(b"HTTP/1.1 503"));
        f.generation = config.generation;
        f.sampled_ns = now.saturating_sub(2_000_000_000);
        std::fs::write(&target, f.encode().unwrap()).unwrap();
        assert!(response(&config).starts_with(b"HTTP/1.1 503"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
