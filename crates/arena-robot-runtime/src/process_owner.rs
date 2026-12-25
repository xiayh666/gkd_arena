//! Linux parent-death signals are tied to the spawning thread, not just its process.
//! Keep that thread alive for every namespace environment even when Tokio retires its caller.
use anyhow::{Context, Result};
use std::{
    process::{Child, Command},
    sync::mpsc,
    thread,
};
pub(crate) struct Owner {
    lifetime: Option<mpsc::Sender<()>>,
    thread: Option<thread::JoinHandle<()>>,
}
impl Drop for Owner {
    fn drop(&mut self) {
        self.lifetime.take();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
pub(crate) fn spawn(mut command: Command) -> Result<(Child, Owner)> {
    let (result_tx, result_rx) = mpsc::sync_channel(1);
    let (lifetime_tx, lifetime_rx) = mpsc::channel();
    let thread = thread::Builder::new()
        .name("arena-process-owner".into())
        .spawn(move || {
            if result_tx.send(command.spawn()).is_ok() {
                let _ = lifetime_rx.recv();
            }
        })
        .context("start process ownership thread")?;
    let owner = Owner {
        lifetime: Some(lifetime_tx),
        thread: Some(thread),
    };
    let child = result_rx
        .recv()
        .context("process ownership thread exited")??;
    Ok((child, owner))
}
