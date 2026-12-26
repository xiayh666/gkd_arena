//! Read-only debug tap. Only Worker::prepare starts it, *after* checking that
//! the network namespace is private and creating this robot's vcan devices.
//! A slow reader can lose observations; it never backpressures the device relay.
use anyhow::{Context, Result, ensure};
use arena_devices::CanFrame;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    fs::File,
    io::{self, Read, Write},
    os::{
        fd::{AsRawFd, OwnedFd},
        unix::{
            fs::FileTypeExt,
            net::{UnixListener, UnixStream},
        },
    },
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const CAPACITY: usize = 32768;
const PAGE: usize = 4096;
const DEADLINE: Duration = Duration::from_millis(400);
const IDLE: Duration = Duration::from_secs(3);
const SOCKET: &str = "frames.sock";

#[derive(Serialize, Deserialize, Debug)]
pub struct Batch {
    pub cursor: u64,
    pub dropped: u64,
    pub rows: Vec<Observation>,
}
#[derive(Serialize, Deserialize, Debug)]
pub struct Observation {
    us: u64,
    bus: String,
    id: u32,
    data: String,
}
#[derive(Clone, Copy)]
struct Item {
    us: u64,
    bus: usize,
    frame: CanFrame,
}
struct Capture {
    items: VecDeque<Item>,
    next: u64,
}
impl Capture {
    fn new() -> Self {
        Self {
            items: VecDeque::new(),
            next: 1,
        }
    }
    fn push(&mut self, item: Item) {
        if self.items.len() == CAPACITY {
            self.items.pop_front();
        }
        self.items.push_back(item);
        self.next += 1;
    }
    fn batch(&self, cursor: u64, buses: &[String]) -> Result<Batch> {
        ensure!(cursor <= self.next, "invalid CAN cursor");
        // A new reader starts now and cannot inherit another user's backlog.
        if cursor == 0 {
            return Ok(Batch {
                cursor: self.next,
                dropped: 0,
                rows: vec![],
            });
        }
        let oldest = self.next - self.items.len() as u64;
        let start = cursor.max(oldest);
        let rows = self
            .items
            .iter()
            .skip((start - oldest) as usize)
            .take(PAGE)
            .map(|item| {
                let mut data = String::with_capacity(16);
                for b in &item.frame.data[..item.frame.len as usize] {
                    use std::fmt::Write;
                    let _ = write!(data, "{b:02X}");
                }
                Observation {
                    us: item.us,
                    bus: buses[item.bus].clone(),
                    id: item.frame.id,
                    data,
                }
            })
            .collect::<Vec<_>>();
        Ok(Batch {
            cursor: start + rows.len() as u64,
            dropped: start - cursor,
            rows,
        })
    }
}

// The host has only a private Unix stream endpoint. No CAN descriptor is ever
// passed across the namespace boundary. Use a short dirfd path for long worktrees.
pub fn read_batch(directory: &Path, cursor: u64) -> Result<Batch> {
    let directory = File::open(directory)?;
    let path = PathBuf::from(format!(
        "/proc/self/fd/{}/{}",
        directory.as_raw_fd(),
        SOCKET
    ));
    ensure!(
        path.symlink_metadata()?.file_type().is_socket(),
        "CAN monitor unavailable"
    );
    let mut stream = UnixStream::connect(path)?;
    stream.set_read_timeout(Some(DEADLINE))?;
    stream.set_write_timeout(Some(DEADLINE))?;
    stream.write_all(&cursor.to_be_bytes())?;
    let mut data = Vec::new();
    stream.take(1024 * 1024).read_to_end(&mut data)?;
    let page: Batch = serde_json::from_slice(&data)?;
    ensure!(
        page.rows.len() <= PAGE && page.cursor > 0,
        "invalid frame batch"
    );
    let consistent = if cursor == 0 {
        page.dropped == 0 && page.rows.is_empty()
    } else {
        cursor
            .checked_add(page.dropped)
            .and_then(|n| n.checked_add(page.rows.len() as u64))
            == Some(page.cursor)
    };
    ensure!(consistent, "inconsistent CAN monitor cursor");
    Ok(page)
}

pub(crate) fn start(buses: Vec<String>) {
    if buses.is_empty() {
        return;
    }
    let result = std::thread::Builder::new()
        .name("vcan-observer".into())
        .spawn(move || {
            let path = Path::new("/opt/arena/observe").join(SOCKET);
            let result = UnixListener::bind(path)
                .context("prepare CAN debug socket")
                .and_then(|listener| serve(listener, &buses));
            if let Err(err) = result {
                tracing::warn!(%err,"CAN debug observer stopped");
            }
        });
    if let Err(err) = result {
        tracing::warn!(%err,"CAN debug observer unavailable");
    }
}

fn serve(listener: UnixListener, buses: &[String]) -> Result<()> {
    let mut capture = Capture::new();
    let mut sockets: Vec<OwnedFd> = Vec::new();
    let mut last = Instant::now();
    let mut fds = vec![poll_fd(listener.as_raw_fd())];
    loop {
        if !sockets.is_empty() && last.elapsed() > IDLE {
            sockets.clear();
            fds.truncate(1);
            capture.items.clear();
        }
        let timeout = if sockets.is_empty() { -1 } else { 500 };
        // SAFETY: fds contains initialized pollfd entries and its allocation is
        // stable for the call. Only this worker thread owns the descriptors.
        if unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as _, timeout) } < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(err.into());
        }
        for (bus, fd) in sockets.iter().enumerate() {
            if fds[bus + 1].revents == 0 {
                continue;
            }
            for _ in 0..512 {
                let Some(item) = observe(fd.as_raw_fd(), bus)? else {
                    break;
                };
                if let Some(item) = item {
                    capture.push(item);
                }
            }
        }
        if fds[0].revents & libc::POLLIN == 0 {
            continue;
        }
        let (mut peer, _) = listener.accept()?;
        peer.set_read_timeout(Some(DEADLINE))?;
        peer.set_write_timeout(Some(DEADLINE))?;
        let mut request = [0; 8];
        if peer.read_exact(&mut request).is_err() {
            continue;
        }
        let cursor = u64::from_be_bytes(request);
        if sockets.is_empty() {
            sockets = buses
                .iter()
                .map(|bus| {
                    let socket = crate::devices::raw_can(bus, None)?;
                    timestamps(socket.as_raw_fd())?;
                    Ok(socket)
                })
                .collect::<Result<Vec<_>>>()?;
            fds.extend(sockets.iter().map(|s| poll_fd(s.as_raw_fd())));
        }
        last = Instant::now();
        if let Ok(page) = capture.batch(cursor, buses) {
            let data = serde_json::to_vec(&page)?;
            let _ = peer.write_all(&data);
        }
    }
}
fn poll_fd(fd: i32) -> libc::pollfd {
    libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    }
}
fn timestamps(fd: i32) -> io::Result<()> {
    let on: libc::c_int = 1;
    // SAFETY: the socket option takes a pointer to a live c_int of this size.
    if unsafe {
        libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_TIMESTAMPNS,
            (&on as *const libc::c_int).cast(),
            std::mem::size_of_val(&on) as _,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

// None means drained. Some(None) means a frame outside the simulator's
// classic 11-bit data contract. Kernel receive time drives plots and frequency.
fn observe(fd: i32, bus: usize) -> io::Result<Option<Option<Item>>> {
    let mut bytes = [0u8; 16];
    let mut vector = libc::iovec {
        iov_base: bytes.as_mut_ptr().cast(),
        iov_len: bytes.len(),
    };
    // The ancillary data buffer requires cmsghdr alignment.
    let mut control = [0usize; 12];
    // SAFETY: a zeroed msghdr has null pointers and zero lengths. All buffers
    // assigned below outlive recvmsg, and the kernel supplies the cmsg length.
    let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
    msg.msg_iov = &mut vector;
    msg.msg_iovlen = 1;
    msg.msg_control = control.as_mut_ptr().cast();
    msg.msg_controllen = std::mem::size_of_val(&control);
    let n = unsafe { libc::recvmsg(fd, &mut msg, libc::MSG_DONTWAIT) };
    if n < 0 {
        let err = io::Error::last_os_error();
        if matches!(
            err.kind(),
            io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
        ) {
            return Ok(None);
        }
        return Err(err);
    }
    if n != 16 || msg.msg_flags & libc::MSG_TRUNC != 0 {
        return Ok(Some(None));
    }
    let Ok(frame) = CanFrame::decode(&bytes) else {
        return Ok(Some(None));
    };
    let mut us = None;
    // SAFETY: MSG_CTRUNC is rejected, headers are traversed with CMSG macros,
    // and a timespec is read only after checking the returned payload length.
    if msg.msg_flags & libc::MSG_CTRUNC == 0 {
        unsafe {
            let mut h = libc::CMSG_FIRSTHDR(&msg);
            while !h.is_null() {
                if (*h).cmsg_level == libc::SOL_SOCKET
                    && (*h).cmsg_type == libc::SCM_TIMESTAMPNS
                    && (*h).cmsg_len
                        >= libc::CMSG_LEN(std::mem::size_of::<libc::timespec>() as _) as usize
                {
                    let time = libc::CMSG_DATA(h).cast::<libc::timespec>().read_unaligned();
                    us = Some(time.tv_sec as u64 * 1_000_000 + time.tv_nsec as u64 / 1_000);
                    break;
                }
                h = libc::CMSG_NXTHDR(&msg, h);
            }
        }
    }
    let us = us.unwrap_or_else(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_micros() as u64
    });
    Ok(Some(Some(Item { us, bus, frame })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixDatagram;

    fn item(us: u64) -> Item {
        Item {
            us,
            bus: 0,
            frame: CanFrame::new(0x234, &[0x07, 0x9A]).unwrap(),
        }
    }

    #[test]
    fn observations_are_independent_and_new_readers_start_live() {
        let buses = vec!["can0".to_string(), "can1".to_string()];
        let mut capture = Capture::new();
        let first = capture.batch(0, &buses).unwrap();
        assert_eq!(first.cursor, 1);
        capture.push(item(101));
        let second = capture.batch(0, &buses).unwrap();
        assert!(second.rows.is_empty());
        capture.push(Item {
            bus: 1,
            ..item(102)
        });
        let a = capture.batch(first.cursor, &buses).unwrap();
        let b = capture.batch(second.cursor, &buses).unwrap();
        assert_eq!(a.rows.len(), 2);
        assert_eq!(b.rows.len(), 1);
        assert_eq!(a.rows[0].us, 101);
        assert_eq!(b.rows[0].id, 0x234);
        assert_eq!(b.rows[0].data, "079A");
        assert_eq!(b.rows[0].bus, "can1");
        assert_eq!(a.cursor, b.cursor);
        assert!(capture.batch(a.cursor + 1, &buses).is_err());
        assert!(capture.batch(b.cursor, &buses).unwrap().rows.is_empty());
    }

    #[test]
    fn slow_reader_gets_bounded_pages_and_an_exact_loss_count() {
        let mut capture = Capture::new();
        let buses = vec!["can0".to_string()];
        for n in 0..(CAPACITY + 5) as u64 {
            capture.push(item(n));
        }
        let batch = capture.batch(1, &buses).unwrap();
        assert_eq!(batch.rows.len(), PAGE);
        assert_eq!(batch.dropped, 5);
        assert_eq!(batch.rows[0].us, 5);
        assert_eq!(batch.cursor, 1 + 5 + PAGE as u64);
        let next = capture.batch(batch.cursor, &buses).unwrap();
        assert_eq!(next.rows[0].us, 5 + PAGE as u64);
        assert_eq!(next.dropped, 0);
    }

    #[test]
    fn datagram_contract_and_timestamps_use_an_anonymous_socket_pair() {
        let (tx, rx) = UnixDatagram::pair().unwrap();
        timestamps(rx.as_raw_fd()).unwrap();
        assert!(observe(rx.as_raw_fd(), 0).unwrap().is_none());
        tx.send(&item(1).frame.encode()).unwrap();
        let good = observe(rx.as_raw_fd(), 2).unwrap().unwrap().unwrap();
        assert_eq!(good.bus, 2);
        assert!(good.us > 0);
        assert_eq!(good.frame, item(1).frame);
        let mut nonstandard = item(1).frame.encode();
        nonstandard[3] = 0x80;
        for data in [&[0; 8][..], &[0; 20], &nonstandard] {
            tx.send(data).unwrap();
            assert!(observe(rx.as_raw_fd(), 2).unwrap().unwrap().is_none());
        }
    }

    #[test]
    fn local_reader_accepts_only_consistent_replies_from_its_directory() {
        let dir = std::env::temp_dir().join(format!("arena-observer-test-{}", crate::generation()));
        std::fs::create_dir(&dir).unwrap();
        let listener = UnixListener::bind(dir.join(SOCKET)).unwrap();
        let responder = std::thread::spawn(move || {
            for cursor in [9u64, 0, 100] {
                let (mut peer, _) = listener.accept().unwrap();
                let mut buf = [0; 8];
                peer.read_exact(&mut buf).unwrap();
                assert_eq!(u64::from_be_bytes(buf), cursor);
                peer.write_all(br#"{"cursor":10,"rows":[{"bus":"can0","us":25,"id":2,"data":"00"}],"dropped":0}"#).unwrap();
            }
        });
        assert_eq!(read_batch(&dir, 9).unwrap().rows[0].data, "00");
        assert!(read_batch(&dir, 0).is_err());
        assert!(read_batch(&dir, 100).is_err());
        responder.join().unwrap();
        std::fs::remove_file(dir.join(SOCKET)).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
