//! Host-owned RTKit admission. The isolated exec helper keeps its PID across exec;
//! SO_PEERCRED supplies the host PID, never a PID asserted by a robot program.
use anyhow::{Context, Result, bail, ensure};
use arena_config::{ProgramScheduling, SchedulingMode};
use arena_core::SchedulingStatus;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read, Write},
    os::{
        fd::AsRawFd,
        unix::{
            fs::PermissionsExt,
            net::{UnixListener, UnixStream},
            process::CommandExt,
        },
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Serialize, Deserialize)]
struct Reply {
    status: Option<SchedulingStatus>,
    error: Option<String>,
}

pub(crate) struct Server {
    root: Arc<AtomicU32>,
    stop: Arc<AtomicBool>,
    thread: Option<thread::JoinHandle<()>>,
    path: PathBuf,
}
impl Server {
    pub fn new(policies: BTreeMap<String, ProgramScheduling>) -> Result<Self> {
        use std::os::unix::fs::DirBuilderExt;
        // AF_UNIX paths are limited to 107 bytes, independent of the project/state path length.
        let directory = Path::new("/tmp").join(format!("arena-sched-{}", crate::generation()));
        std::fs::DirBuilder::new().mode(0o700).create(&directory)?;
        let mut server = Self {
            root: Arc::new(AtomicU32::new(0)),
            stop: Arc::new(AtomicBool::new(false)),
            thread: None,
            path: directory.join("admit.sock"),
        };
        let path = &server.path;
        let listener = UnixListener::bind(path).context("bind scheduling admission")?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        listener.set_nonblocking(true)?;
        let (owner, stopping) = (server.root.clone(), server.stop.clone());
        let thread = thread::spawn(move || {
            while !stopping.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let reply =
                            match admit(&mut stream, owner.load(Ordering::Acquire), &policies) {
                                Ok(status) => Reply {
                                    status: Some(status),
                                    error: None,
                                },
                                Err(error) => Reply {
                                    status: None,
                                    error: Some(format!("{error:#}")),
                                },
                            };
                        let _ = serde_json::to_writer(&mut stream, &reply);
                        let _ = stream.write_all(b"\n");
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5))
                    }
                    Err(_) => break,
                }
            }
        });
        server.thread = Some(thread);
        Ok(server)
    }
    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn set_root(&self, pid: u32) {
        self.root.store(pid, Ordering::Release);
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        let _ = std::fs::remove_file(&self.path);
        if let Some(directory) = self.path.parent() {
            let _ = std::fs::remove_dir(directory);
        }
    }
}

fn owned(pid: u32, root: u32) -> bool {
    if root == 0 || pid == root {
        return false;
    }
    let mut current = pid;
    for _ in 0..128 {
        let Ok(status) = std::fs::read_to_string(format!("/proc/{current}/status")) else {
            return false;
        };
        let Some(parent) = status
            .lines()
            .find_map(|line| line.strip_prefix("PPid:")?.trim().parse::<u32>().ok())
        else {
            return false;
        };
        if parent == root {
            return true;
        }
        if parent <= 1 || parent == current {
            return false;
        }
        current = parent;
    }
    false
}

fn admit(
    stream: &mut UnixStream,
    root: u32,
    policies: &BTreeMap<String, ProgramScheduling>,
) -> Result<SchedulingStatus> {
    stream.set_read_timeout(Some(Duration::from_millis(500)))?;
    stream.set_write_timeout(Some(Duration::from_millis(500)))?;
    let mut peer: libc::ucred = unsafe { std::mem::zeroed() };
    let mut size = std::mem::size_of_val(&peer) as libc::socklen_t;
    ensure!(
        unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                (&mut peer as *mut libc::ucred).cast(),
                &mut size,
            )
        } == 0,
        "read scheduling peer credentials"
    );
    ensure!(
        peer.uid == unsafe { libc::geteuid() } && peer.pid > 0 && owned(peer.pid as u32, root),
        "scheduling peer is not an owned isolated descendant"
    );
    let mut id = String::new();
    BufReader::new((&mut *stream).take(128)).read_line(&mut id)?;
    ensure!(id.ends_with('\n'), "incomplete scheduling request");
    let request = policies
        .get(id.trim_end())
        .context("program has no host scheduling request")?;
    apply(peer.pid, request, rtkit)
}

fn apply(
    pid: i32,
    request: &ProgramScheduling,
    realtime: impl FnOnce(i32, u32) -> Result<()>,
) -> Result<SchedulingStatus> {
    let mut allowed: libc::cpu_set_t = unsafe { std::mem::zeroed() };
    ensure!(
        unsafe { libc::sched_getaffinity(pid, std::mem::size_of_val(&allowed), &mut allowed) } == 0,
        "read inherited CPU affinity"
    );
    if !request.cpu_affinity.is_empty() {
        let mut selected: libc::cpu_set_t = unsafe { std::mem::zeroed() };
        for &cpu in &request.cpu_affinity {
            ensure!(
                cpu < libc::CPU_SETSIZE as usize && unsafe { libc::CPU_ISSET(cpu, &allowed) },
                "requested CPU {cpu} is outside inherited affinity"
            );
            unsafe { libc::CPU_SET(cpu, &mut selected) };
        }
        ensure!(
            unsafe { libc::sched_setaffinity(pid, std::mem::size_of_val(&selected), &selected) }
                == 0,
            "apply requested CPU affinity"
        );
    }
    let requested = match request.mode {
        SchedulingMode::Normal => "normal",
        SchedulingMode::Auto => "auto",
        SchedulingMode::Realtime => "realtime",
    };
    let result = match request.mode {
        SchedulingMode::Normal => Ok(()),
        _ => realtime(pid, request.priority),
    };
    let mut reason = match result {
        Ok(()) => None,
        Err(error) if matches!(request.mode, SchedulingMode::Auto) => Some(format!("{error:#}")),
        Err(error) => return Err(error),
    };
    let policy = unsafe { libc::sched_getscheduler(pid) };
    let mut parameter: libc::sched_param = unsafe { std::mem::zeroed() };
    ensure!(
        policy >= 0 && unsafe { libc::sched_getparam(pid, &mut parameter) } == 0,
        "observe program scheduling"
    );
    let is_realtime = policy & !libc::SCHED_RESET_ON_FORK == libc::SCHED_RR;
    let granted = is_realtime && parameter.sched_priority == request.priority as i32;
    if matches!(request.mode, SchedulingMode::Auto) && !granted && reason.is_none() {
        reason = Some("RTKit did not grant SCHED_RR".into());
    }
    ensure!(
        !matches!(request.mode, SchedulingMode::Realtime) || granted,
        "RTKit did not grant the requested SCHED_RR priority"
    );
    Ok(SchedulingStatus {
        requested: requested.into(),
        realtime: is_realtime,
        policy,
        priority: parameter.sched_priority,
        degraded_reason: reason,
        cpu_affinity: affinity(pid)?,
    })
}

fn affinity(pid: i32) -> Result<Vec<usize>> {
    let mut set: libc::cpu_set_t = unsafe { std::mem::zeroed() };
    ensure!(
        unsafe { libc::sched_getaffinity(pid, std::mem::size_of_val(&set), &mut set) } == 0,
        "observe actual CPU affinity"
    );
    Ok((0..libc::CPU_SETSIZE as usize)
        .filter(|&cpu| unsafe { libc::CPU_ISSET(cpu, &set) })
        .collect())
}

fn rtkit(pid: i32, priority: u32) -> Result<()> {
    let mut old: libc::rlimit = unsafe { std::mem::zeroed() };
    ensure!(
        unsafe { libc::prlimit(pid, libc::RLIMIT_RTTIME, std::ptr::null(), &mut old) } == 0,
        "read realtime CPU budget"
    );
    let budget = old.rlim_max.min(200_000);
    ensure!(budget > 0, "realtime CPU budget is zero");
    let limit = libc::rlimit {
        rlim_cur: budget,
        rlim_max: budget,
    };
    ensure!(
        unsafe { libc::prlimit(pid, libc::RLIMIT_RTTIME, &limit, std::ptr::null_mut()) } == 0,
        "bound realtime CPU budget"
    );
    let mut command = Command::new("/usr/bin/gdbus");
    command
        .args([
            "call",
            "--system",
            "--dest",
            "org.freedesktop.RealtimeKit1",
            "--object-path",
            "/org/freedesktop/RealtimeKit1",
            "--method",
            "org.freedesktop.RealtimeKit1.MakeThreadRealtimeWithPID",
            &pid.to_string(),
            &pid.to_string(),
            &priority.to_string(),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let owner = unsafe { libc::getpid() };
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            if libc::getppid() != owner {
                return Err(std::io::Error::other("scheduling owner exited"));
            }
            Ok(())
        });
    }
    let mut child = command.spawn().context("launch RTKit request")?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Some(status) = child.try_wait()? {
            ensure!(
                status.success(),
                "RTKit rejected bounded realtime scheduling"
            );
            return Ok(());
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            bail!("RTKit request timed out");
        }
        thread::sleep(Duration::from_millis(5));
    }
}

/// Called in the already isolated, capability-dropped program process, before exec.
pub fn exec_program(program: &str, result_file: &Path, command: &[String]) -> Result<()> {
    ensure!(!command.is_empty(), "missing scheduled program command");
    let mut stream = UnixStream::connect("/opt/arena/scheduling.sock")
        .context("connect host scheduling admission")?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_millis(500)))?;
    writeln!(stream, "{program}")?;
    let mut line = String::new();
    // Up to CPU_SETSIZE observed indices plus status metadata, still explicitly bounded.
    BufReader::new(stream.take(16 * 1024)).read_line(&mut line)?;
    let reply: Reply = serde_json::from_str(&line).context("read host scheduling result")?;
    let temporary = result_file.with_extension("pending");
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)?;
    file.write_all(&serde_json::to_vec(&reply)?)?;
    std::fs::rename(&temporary, result_file)?;
    if let Some(error) = reply.error {
        bail!("program scheduling: {error}");
    }
    let status = reply.status.context("missing scheduling status")?;
    if let Some(reason) = &status.degraded_reason {
        tracing::warn!(program_id = program, reason, "program scheduling degraded");
    }
    let error = Command::new(&command[0]).args(&command[1..]).exec();
    Err(error).context("exec scheduled program")
}

pub(crate) fn read_result(path: &Path) -> Result<Option<SchedulingStatus>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).context("read scheduling readiness"),
    };
    let reply: Reply = serde_json::from_slice(&bytes).context("read scheduling result")?;
    if let Some(error) = reply.error {
        bail!("program scheduling: {error}");
    }
    Ok(Some(reply.status.context("missing scheduling status")?))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn affinity_is_observed_and_cannot_expand_inherited_mask() {
        // Pin only this test thread, restore its mask, and reject CPU indices outside that mask.
        let tid = unsafe { libc::syscall(libc::SYS_gettid) as i32 };
        let old = affinity(tid).unwrap();
        struct Restore(i32, Vec<usize>);
        impl Drop for Restore {
            fn drop(&mut self) {
                let mut set: libc::cpu_set_t = unsafe { std::mem::zeroed() };
                for &cpu in &self.1 {
                    unsafe { libc::CPU_SET(cpu, &mut set) };
                }
                assert_eq!(
                    unsafe { libc::sched_setaffinity(self.0, std::mem::size_of_val(&set), &set) },
                    0
                );
            }
        }
        let _restore = Restore(tid, old.clone());
        let request = ProgramScheduling {
            mode: SchedulingMode::Normal,
            priority: 10,
            cpu_affinity: vec![old[0]],
        };
        let state = apply(tid, &request, |_, _| unreachable!()).unwrap();
        assert_eq!(state.cpu_affinity, [old[0]]);
        let forbidden = old.get(1).copied().unwrap_or(libc::CPU_SETSIZE as usize);
        let request = ProgramScheduling {
            cpu_affinity: vec![forbidden],
            ..request
        };
        assert!(apply(tid, &request, |_, _| unreachable!()).is_err());
    }
    #[test]
    fn auto_reports_failure_and_strict_mode_rejects_it() {
        // Broker failure must be visible; strict realtime must never silently degrade.
        let pid = std::process::id() as i32;
        let request = ProgramScheduling {
            mode: SchedulingMode::Auto,
            priority: 10,
            cpu_affinity: Vec::new(),
        };
        let state = apply(pid, &request, |_, _| bail!("fixture denied")).unwrap();
        assert!(!state.realtime);
        assert!(state.degraded_reason.unwrap().contains("fixture denied"));
        let request = ProgramScheduling {
            mode: SchedulingMode::Realtime,
            priority: 10,
            cpu_affinity: Vec::new(),
        };
        assert!(apply(pid, &request, |_, _| bail!("fixture denied")).is_err());
    }
    #[test]
    fn unrelated_peer_cannot_request_scheduling() {
        // Credentials, not client-supplied PID text, determine ownership.
        let (mut client, mut server) = UnixStream::pair().unwrap();
        writeln!(client, "control").unwrap();
        assert!(
            admit(&mut server, std::process::id(), &BTreeMap::new())
                .unwrap_err()
                .to_string()
                .contains("not an owned")
        );
        assert!(!owned(std::process::id(), 0));
    }
}
