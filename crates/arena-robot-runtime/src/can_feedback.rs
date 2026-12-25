//! Linux SocketCAN cyclic feedback, with finite leases renewed only by a NEW physical sample.
//! Shared command/feedback identifiers retain RAW transport, avoiding feedback-command loops.
use anyhow::{Result, ensure};
use arena_devices::link;
use std::{
    collections::BTreeMap,
    io,
    mem::{offset_of, size_of},
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
};

const PERIOD_NS: u64 = 500_000;
const LEASE_NS: u64 = 20_000_000;
#[repr(C)]
struct Timeval {
    seconds: libc::c_long,
    micros: libc::c_long,
}
#[repr(C)]
struct Header {
    opcode: u32,
    flags: u32,
    count: u32,
    first: Timeval,
    following: Timeval,
    id: u32,
    frames: u32,
}

fn setup(id: u32, raw: &[u8; 16], source: u64, timeout: u64, now: u64) -> Option<Vec<u8>> {
    let remaining = source.saturating_add(timeout).saturating_sub(now);
    // Reserve one interval for setup. Never grant a new source a full timeout from receipt.
    let count = (remaining.min(LEASE_NS) / PERIOD_NS).saturating_sub(1);
    if count == 0 {
        return None;
    }
    let mut packet = vec![0; size_of::<Header>() + 16];
    let mut word = |offset: usize, value: u32| {
        packet[offset..offset + 4].copy_from_slice(&value.to_ne_bytes())
    };
    word(offset_of!(Header, opcode), 1); // TX_SETUP
    word(offset_of!(Header, flags), 3); // SETTIMER | STARTTIMER, one immediate frame
    word(offset_of!(Header, count), count as u32);
    word(offset_of!(Header, id), id);
    word(offset_of!(Header, frames), 1);
    let offset = offset_of!(Header, first) + offset_of!(Timeval, micros);
    packet[offset..offset + size_of::<libc::c_long>()]
        .copy_from_slice(&(500 as libc::c_long).to_ne_bytes());
    packet[size_of::<Header>()..].copy_from_slice(raw);
    Some(packet)
}

pub struct CyclicFeedback {
    socket: OwnedFd,
    installed: BTreeMap<u32, u64>,
}
impl CyclicFeedback {
    pub fn new(name: &str) -> Result<Self> {
        let fd = unsafe {
            libc::socket(
                libc::PF_CAN,
                libc::SOCK_DGRAM | libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC,
                libc::CAN_BCM,
            )
        };
        ensure!(
            fd >= 0,
            "open isolated CAN BCM: {}",
            io::Error::last_os_error()
        );
        let socket = unsafe { OwnedFd::from_raw_fd(fd) };
        let name = std::ffi::CString::new(name)?;
        let mut address: libc::sockaddr_can = unsafe { std::mem::zeroed() };
        address.can_family = libc::AF_CAN as u16;
        address.can_ifindex = unsafe { libc::if_nametoindex(name.as_ptr()) } as i32;
        ensure!(
            address.can_ifindex > 0,
            "unknown isolated CAN BCM interface"
        );
        ensure!(
            unsafe {
                libc::connect(
                    fd,
                    (&address as *const libc::sockaddr_can).cast(),
                    size_of::<libc::sockaddr_can>() as u32,
                )
            } == 0,
            "connect isolated CAN BCM: {}",
            io::Error::last_os_error()
        );
        Ok(Self {
            socket,
            installed: BTreeMap::new(),
        })
    }
    fn write(&self, bytes: &[u8]) -> Result<()> {
        let size =
            unsafe { libc::write(self.socket.as_raw_fd(), bytes.as_ptr().cast(), bytes.len()) };
        ensure!(
            size == bytes.len() as isize,
            "schedule isolated CAN feedback: {}",
            io::Error::last_os_error()
        );
        Ok(())
    }
    pub fn update(&mut self, id: u32, raw: &[u8; 16], source: u64, timeout: u64) -> Result<()> {
        if self.installed.get(&id) == Some(&source) {
            return Ok(());
        }
        if let Some(packet) = setup(id, raw, source, timeout, link::now_ns()) {
            self.write(&packet)?;
            self.installed.insert(id, source);
        }
        Ok(())
    }
    pub fn retain(&mut self, active: impl Fn(u32) -> bool) -> Result<()> {
        let obsolete: Vec<_> = self
            .installed
            .keys()
            .copied()
            .filter(|id| !active(*id))
            .collect();
        for id in obsolete {
            let mut packet = vec![0; size_of::<Header>()];
            packet[offset_of!(Header, opcode)..offset_of!(Header, opcode) + 4]
                .copy_from_slice(&2u32.to_ne_bytes()); // TX_DELETE
            packet[offset_of!(Header, id)..offset_of!(Header, id) + 4]
                .copy_from_slice(&id.to_ne_bytes());
            self.write(&packet)?;
            self.installed.remove(&id);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn count(packet: &[u8]) -> u32 {
        let i = offset_of!(Header, count);
        u32::from_ne_bytes(packet[i..i + 4].try_into().unwrap())
    }
    #[test]
    fn kernel_lease_uses_source_budget_and_is_shorter_than_sample_expiry() {
        let packet = setup(0x205, &[0; 16], 100, 50_000_000, 100).unwrap();
        assert_eq!(count(&packet), 39);
        let delayed = setup(0x205, &[0; 16], 100, 50_000_000, 48_000_100).unwrap();
        assert_eq!(count(&delayed), 3);
        assert!(setup(0x205, &[0; 16], 100, 50_000_000, 50_000_100).is_none());
        assert!(setup(0x205, &[0; 16], 100, 50_000_000, 49_500_100).is_none());
        assert_eq!(
            size_of::<Header>(),
            if size_of::<libc::c_long>() == 8 {
                56
            } else {
                36
            }
        );
    }
}
