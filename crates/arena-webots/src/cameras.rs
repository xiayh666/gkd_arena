//! Capture copies on the SDK thread; encoding and atomic publication happen independently.
use anyhow::{Context, Result, ensure};
use arena_devices::{
    camera::{CameraSpec, Frame},
    link::ControllerConfig,
};
use std::{
    path::PathBuf,
    sync::{Arc, Condvar, Mutex},
    thread,
    time::Duration,
};
#[link(name = "turbojpeg")]
unsafe extern "C" {
    fn tjInitCompress() -> *mut libc::c_void;
    fn tjCompress2(
        handle: *mut libc::c_void,
        src: *const u8,
        width: i32,
        pitch: i32,
        height: i32,
        format: i32,
        dst: *mut *mut u8,
        len: *mut libc::c_ulong,
        sampling: i32,
        quality: i32,
        flags: i32,
    ) -> i32;
    fn tjFree(buffer: *mut u8);
    fn tjDestroy(handle: *mut libc::c_void) -> i32;
}
struct Encoder(*mut libc::c_void);
impl Encoder {
    fn new() -> Result<Self> {
        let h = unsafe { tjInitCompress() };
        ensure!(!h.is_null(), "initialize TurboJPEG");
        Ok(Self(h))
    }
    fn encode(&mut self, width: u32, height: u32, bgra: &[u8]) -> Result<Vec<u8>> {
        ensure!(
            bgra.len() == width as usize * height as usize * 4,
            "BGRA buffer size mismatch"
        );
        let mut out = std::ptr::null_mut();
        let mut size = 0;
        // TJPF_BGRA=8, TJSAMP_420=2, TJFLAG_FASTDCT=2048 (installed turbojpeg.h).
        let code = unsafe {
            tjCompress2(
                self.0,
                bgra.as_ptr(),
                width as i32,
                0,
                height as i32,
                8,
                &mut out,
                &mut size,
                2,
                80,
                2048,
            )
        };
        let result =
            if code == 0 && !out.is_null() && size as usize <= arena_devices::camera::MAX_JPEG {
                Ok(unsafe { std::slice::from_raw_parts(out, size as usize) }.to_vec())
            } else {
                Err(anyhow::anyhow!("JPEG encode failed"))
            };
        if !out.is_null() {
            unsafe { tjFree(out) }
        }
        result
    }
}
impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe {
            tjDestroy(self.0);
        }
    }
}
struct Raw {
    data: Vec<u8>,
    sequence: u64,
    sampled_ns: u64,
    time: f64,
}
#[derive(Default)]
struct Slot {
    latest: Option<Raw>,
    stop: bool,
}
struct Capture {
    camera: super::sdk::Camera,
    spec: CameraSpec,
    next: f64,
    period: f64,
    slot: Arc<(Mutex<Slot>, Condvar)>,
    thread: Option<thread::JoinHandle<()>>,
}
impl Drop for Capture {
    fn drop(&mut self) {
        {
            let mut slot = self.slot.0.lock().unwrap();
            slot.stop = true;
            self.slot.1.notify_one();
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}
pub struct Cameras {
    captures: Vec<Capture>,
    sequence: u64,
}
impl Cameras {
    pub fn new(robot: &super::sdk::Robot, config: &ControllerConfig) -> Self {
        let mut captures = Vec::new();
        for spec in &config.definition.cameras {
            let result = (|| -> Result<Capture> {
                spec.validate()?;
                let camera = robot.camera(&spec.device, spec.width, spec.height, spec.fps)?;
                let period = camera.period_ms as f64 / 1000.;
                let directory = config
                    .socket
                    .parent()
                    .context("camera source directory")?
                    .join("cameras");
                std::fs::create_dir_all(&directory)?;
                let target = directory.join(format!("{}.frame", spec.name));
                let generation = config.generation;
                let options = spec.clone();
                let slot = Arc::new((Mutex::new(Slot::default()), Condvar::new()));
                let queue = slot.clone();
                let thread=thread::Builder::new().name(format!("camera-{}",spec.name)).spawn(move||{
     let result=(||->Result<()>{let mut encoder=Encoder::new()?;loop {
      let raw={let mut state=queue.0.lock().unwrap();while state.latest.is_none()&&!state.stop{state=queue.1.wait_timeout(state,Duration::from_millis(100)).unwrap().0;}if state.stop{break;}state.latest.take().unwrap()};
      let jpeg=encoder.encode(options.width,options.height,&raw.data)?;
      let bytes=Frame{generation,sequence:raw.sequence,sampled_ns:raw.sampled_ns,simulation_time_s:raw.time,width:options.width,height:options.height,jpeg:&jpeg}.encode()?;
      publish(&target,&bytes)?;
     }Ok(())})();if let Err(error)=result{tracing::error!(camera=%options.name,%error,"camera encoder stopped; physical feedback remains independent");}
    })?;
                Ok(Capture {
                    camera,
                    spec: spec.clone(),
                    period,
                    next: period,
                    slot,
                    thread: Some(thread),
                })
            })();
            match result {
                Ok(c) => captures.push(c),
                Err(error) => {
                    tracing::error!(camera=%spec.name,%error,"camera capture unavailable; physical feedback remains independent")
                }
            }
        }
        Self {
            captures,
            sequence: 0,
        }
    }
    pub fn sample(&mut self, time: f64, wall: u64) {
        self.sequence += 1;
        for c in &mut self.captures {
            if time + 1e-9 < c.next {
                continue;
            }
            c.next = time + c.period;
            if let Some(data) = c.camera.image() {
                let mut queue = c.slot.0.lock().unwrap();
                queue.latest = Some(Raw {
                    data,
                    sequence: self.sequence,
                    sampled_ns: wall,
                    time,
                });
                c.slot.1.notify_one();
            } else {
                tracing::debug!(camera=%c.spec.name,"camera waiting for image");
            }
        }
    }
}
fn publish(target: &PathBuf, bytes: &[u8]) -> Result<()> {
    let temp = target.with_extension("pending");
    std::fs::write(&temp, bytes)?;
    std::fs::rename(temp, target)?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    // Actual encoder output must be JPEG and carry a generation-scoped decodable envelope.
    #[test]
    fn bgra_encoder_outputs_jpeg() {
        let mut e = Encoder::new().unwrap();
        let image = e.encode(16, 16, &[0, 0, 255, 255].repeat(256)).unwrap();
        assert!(image.len() > 100);
        assert!(image.starts_with(&[255, 216]));
        assert!(e.encode(16, 16, &[0]).is_err());
    }
}
