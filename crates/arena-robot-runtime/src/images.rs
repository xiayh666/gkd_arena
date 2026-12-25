//! Prepare immutable local Docker images. No container process or daemon socket enters a robot.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct ImageEnvironment {
    pub environment: BTreeMap<String, String>,
}
pub struct Prepared {
    pub root: PathBuf,
    pub environment: ImageEnvironment,
}
fn docker(args: &[&str], output: Option<&Path>) -> Result<Vec<u8>> {
    let file = output.map(File::create).transpose()?;
    let mut child = Command::new("/usr/bin/docker")
        .args(args)
        .stdin(Stdio::null())
        .stdout(file.map(Stdio::from).unwrap_or_else(Stdio::piped))
        .stderr(Stdio::null())
        .spawn()
        .context("Docker is unavailable")?;
    let reader = child.stdout.take().map(|stdout| {
        std::thread::spawn(move || -> Result<Vec<u8>> {
            let mut bytes = Vec::new();
            stdout.take(1_048_577).read_to_end(&mut bytes)?;
            ensure!(
                bytes.len() <= 1_048_576,
                "Docker metadata exceeds the supported limit"
            );
            Ok(bytes)
        })
    });
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if child.try_wait()?.is_some() {
            break;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("Docker image preparation timed out");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let result = child.wait_with_output()?;
    // Do not include daemon output: image environment or build metadata may contain credentials.
    ensure!(
        result.status.success(),
        "Docker image preparation failed; ensure the image exists locally and Docker is accessible"
    );
    reader
        .map(|reader| {
            reader
                .join()
                .map_err(|_| anyhow::anyhow!("Docker metadata reader failed"))?
        })
        .transpose()
        .map(Option::unwrap_or_default)
}
// Stream the export: ROS images must not need a second, equally large temporary tar archive.
fn export_into(container: &str, root: &Path) -> Result<()> {
    let mut child = Command::new("/usr/bin/docker")
        .args(["export", container])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("export Docker image")?;
    let stdout = child.stdout.take().context("Docker export pipe")?;
    let root = root.to_owned();
    let unpack = std::thread::spawn(move || -> Result<()> {
        let mut tar = tar::Archive::new(stdout);
        tar.set_preserve_permissions(false);
        tar.set_preserve_ownerships(false);
        // Preserve the existing traversal/symlink protection; skip host device nodes.
        for entry in tar.entries()? {
            let mut entry = entry?;
            let kind = entry.header().entry_type();
            if kind.is_file() || kind.is_dir() || kind.is_symlink() || kind.is_hard_link() {
                ensure!(
                    entry.unpack_in(&root)?,
                    "image archive contains an escaping path"
                );
            }
        }
        Ok(())
    });
    let deadline = Instant::now() + Duration::from_secs(120);
    let status = (|| -> Result<_> {
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(status);
            }
            ensure!(Instant::now() < deadline, "Docker image export timed out");
            std::thread::sleep(Duration::from_millis(20));
        }
    })();
    if status.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    let extracted = unpack
        .join()
        .map_err(|_| anyhow::anyhow!("Docker image extraction worker failed"))?;
    ensure!(status?.success(), "Docker image export failed");
    extracted
}
struct Container(String);
impl Drop for Container {
    fn drop(&mut self) {
        let _ = docker(&["rm", "-f", "--volumes", &self.0], None);
    }
}
pub fn prepare(image: &str, cache: &Path) -> Result<Prepared> {
    let id = String::from_utf8(docker(
        &["image", "inspect", "--format", "{{.Id}}", image],
        None,
    )?)?;
    let digest = id
        .trim()
        .strip_prefix("sha256:")
        .context("invalid Docker image ID")?;
    ensure!(
        digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid Docker image ID"
    );
    super::secure_directory(cache)?;
    let destination = cache.join(digest);
    let metadata = destination.join("environment.json");
    if metadata.is_file() && destination.join("root").is_dir() {
        return Ok(Prepared {
            root: destination.join("root"),
            environment: serde_json::from_slice(&std::fs::read(metadata)?)?,
        });
    }
    super::secure_directory(cache)?;
    let temporary = cache.join(format!(".{}", super::generation()));
    super::secure_directory(&temporary)?;
    let result = (|| -> Result<Prepared> {
        let container = Container(format!("arena-image-prep-{}", super::generation()));
        docker(
            &[
                "create",
                "--name",
                &container.0,
                "--network",
                "none",
                "--entrypoint",
                "/bin/true",
                id.trim(),
            ],
            None,
        )?;
        // Inspect the immutable ID so a tag change cannot mismatch exported files and environment.
        // The container may have been created after a tag change: verify before accepting it.
        let actual = String::from_utf8(docker(
            &["inspect", "--format", "{{.Image}}", &container.0],
            None,
        )?)?;
        ensure!(
            actual.trim() == id.trim(),
            "Docker image tag changed during preparation; retry"
        );
        let environment: Option<Vec<String>> = serde_json::from_slice(&docker(
            &[
                "image",
                "inspect",
                "--format",
                "{{json .Config.Env}}",
                id.trim(),
            ],
            None,
        )?)?;
        let environment = ImageEnvironment {
            environment: environment
                .unwrap_or_default()
                .into_iter()
                .filter_map(|s| s.split_once('=').map(|(k, v)| (k.into(), v.into())))
                .collect(),
        };
        let root = temporary.join("root");
        std::fs::create_dir(&root)?;
        export_into(&container.0, &root)?;
        std::fs::write(
            temporary.join("environment.json"),
            serde_json::to_vec(&environment)?,
        )?;
        // Cache creation is serialized by scene lifecycle admission; another service may win safely.
        match std::fs::rename(&temporary, &destination) {
            Ok(()) => {}
            Err(_) if metadata.is_file() => {
                std::fs::remove_dir_all(&temporary)?;
            }
            Err(e) => return Err(e.into()),
        }
        Ok(Prepared {
            root: destination.join("root"),
            environment: serde_json::from_slice(&std::fs::read(&metadata)?)?,
        })
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&temporary);
    }
    result
}

/// Mount destinations must exist before the image is made read-only. Never follow image symlinks on the host.
pub fn mountpoint(root: &Path, target: &Path, file: bool) -> Result<()> {
    let mut path = root.to_path_buf();
    let components = target
        .components()
        .filter_map(|c| {
            if let std::path::Component::Normal(s) = c {
                Some(s)
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    for (i, component) in components.iter().enumerate() {
        path.push(component);
        match std::fs::symlink_metadata(&path) {
            Ok(metadata) => ensure!(
                !metadata.file_type().is_symlink(),
                "image mount destination traverses a symlink"
            ),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if file && i + 1 == components.len() {
                    File::create(&path)?;
                } else {
                    std::fs::create_dir(&path)?;
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}
