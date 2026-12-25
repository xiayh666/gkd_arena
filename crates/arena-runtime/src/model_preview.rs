//! PROTO is authoritative. A GLB is accepted only as a verified projection of it.
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{collections::BTreeMap, path::Path};
#[derive(Deserialize)]
struct Manifest {
    prototype_fingerprint: String,
    mesh_fingerprints: BTreeMap<String, String>,
    glb_fingerprint: String,
    model_revision: String,
    visual: serde_json::Value,
}
pub(crate) fn fingerprint(bytes: &[u8]) -> String {
    let hash = bytes.iter().fold(14695981039346656037u64, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(1099511628211)
    });
    format!("{hash:016x}")
}
fn manifest(prototype: &Path) -> Result<Option<Manifest>> {
    let path = prototype.with_extension("editor.json");
    if !path.exists() {
        return Ok(None);
    }
    let result: Manifest = serde_json::from_slice(&std::fs::read(path)?)?;
    ensure!(
        fingerprint(&std::fs::read(prototype)?) == result.prototype_fingerprint,
        "PROTO changed: regenerate its editor preview"
    );
    Ok(Some(result))
}
pub fn visual(prototype: &Path) -> Result<Option<serde_json::Value>> {
    let Some(mut m) = manifest(prototype)? else {
        return Ok(None);
    };
    m.visual["hinges"] = serde_json::json!(crate::robot_joints::discover(prototype)?);
    Ok(Some(m.visual))
}
pub fn revision(prototype: &Path) -> Result<Option<String>> {
    Ok(manifest(prototype)?.map(|m| m.model_revision))
}
pub fn verify(prototype: &Path) -> Result<()> {
    let Some(m) = manifest(prototype)? else {
        return Ok(());
    };
    for (resource, expected) in m.mesh_fingerprints {
        ensure!(
            fingerprint(&std::fs::read(prototype.parent().unwrap().join(resource))?) == expected,
            "PROTO mesh changed: regenerate its editor preview"
        );
    }
    let url = m.visual["url"]
        .as_str()
        .context("missing model preview URL")?;
    ensure!(
        url.starts_with("/assets/robots/") && !url.contains("..") && !url.contains('\\'),
        "invalid model preview URL"
    );
    let bytes = std::fs::read(crate::workbench::root().join(url.trim_start_matches('/')))
        .context("PROTO preview unavailable: rebuild frontend")?;
    ensure!(
        fingerprint(&bytes) == m.glb_fingerprint,
        "PROTO preview differs from generated GLB: rebuild frontend"
    );
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    // 同一个机器人版本也不能加载另一个PROTO的预览；内容变化必须失效。
    #[test]
    fn changed_proto_invalidates_derived_preview() {
        let root =
            std::env::temp_dir().join(format!("arena-proto-{}", arena_robot_runtime::generation()));
        std::fs::create_dir_all(&root).unwrap();
        let proto = root.join("Robot.proto");
        std::fs::write(&proto, b"original").unwrap();
        std::fs::write(proto.with_extension("editor.json"),serde_json::to_vec(&serde_json::json!({"prototype_fingerprint":fingerprint(b"original"),"mesh_fingerprints":{},"glb_fingerprint":"unused","model_revision":"r1","visual":{"url":"/assets/robots/model.glb"}})).unwrap()).unwrap();
        assert_eq!(revision(&proto).unwrap().as_deref(), Some("r1"));
        std::fs::write(&proto, b"modified").unwrap();
        assert!(visual(&proto).is_err());
        assert!(verify(&proto).is_err());
        std::fs::write(&proto, b"original").unwrap();
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&std::fs::read(proto.with_extension("editor.json")).unwrap())
                .unwrap();
        manifest["mesh_fingerprints"] = serde_json::json!({"mesh.obj":fingerprint(b"mesh-before")});
        std::fs::write(
            proto.with_extension("editor.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        std::fs::write(root.join("mesh.obj"), b"mesh-after").unwrap();
        assert!(
            verify(&proto)
                .unwrap_err()
                .to_string()
                .contains("mesh changed")
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
