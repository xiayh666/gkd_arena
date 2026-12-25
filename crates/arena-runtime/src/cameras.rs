//! Version-local camera capture settings and static PROTO device insertion.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Mount {
    /// Empty means the root Robot; otherwise an exact Solid DEF in the source PROTO.
    #[serde(default)]
    pub parent: String,
    #[serde(default)]
    pub translation_m: [f64; 3],
    #[serde(default = "rotation")]
    pub rotation: [f64; 4],
}
fn rotation() -> [f64; 4] {
    [0., 0., 1., 0.]
}
impl Default for Mount {
    fn default() -> Self {
        Self {
            parent: String::new(),
            translation_m: [0.; 3],
            rotation: rotation(),
        }
    }
}
impl Mount {
    pub(crate) fn validate(&self) -> Result<()> {
        ensure!(
            self.translation_m
                .iter()
                .chain(self.rotation.iter())
                .all(|v| v.is_finite()),
            "camera mount pose must be finite"
        );
        let n = self.rotation[..3].iter().map(|v| v * v).sum::<f64>();
        ensure!(
            n.is_finite() && n > 1e-20,
            "camera mount rotation axis must be nonzero"
        );
        Ok(())
    }
}
pub fn apply_definition(
    def: &mut arena_config::RobotDefinition,
    spec: &crate::variants::Spec,
) -> Result<()> {
    for (id, entry) in &spec.entries {
        let Some(c) = entry.camera.as_ref().filter(|c| c.enabled) else {
            continue;
        };
        c.mount.validate()?;
        let interfaces = spec
            .interfaces
            .as_ref()
            .context("enabled camera requires interface configuration")?;
        let binding = interfaces
            .components
            .get(id)
            .context("enabled camera must be bound to a TCP interface")?;
        let endpoint = interfaces
            .network
            .iter()
            .find(|n| n.name == binding.interface && n.protocol == "tcp")
            .context("enabled camera requires a TCP network endpoint")?;
        let name = id
            .strip_prefix("component:")
            .context("invalid camera component identifier")?;
        let camera = arena_devices::camera::CameraSpec {
            name: name.into(),
            device: format!("arena_camera_{name}"),
            width: c.width,
            height: c.height,
            fps: c.fps,
            interface: endpoint.name.clone(),
            address: endpoint.address.clone(),
            port: endpoint.port,
        };
        camera.validate()?;
        def.hardware
            .as_mut()
            .context("camera requires Webots hardware definition")?
            .cameras
            .push(camera);
    }
    Ok(())
}
pub(crate) fn parent_close(text: &str, parent: &str) -> Result<usize> {
    ensure!(
        !text.contains("%{") && !text.contains("%<"),
        "camera mounting requires a static PROTO"
    );
    let spans = crate::variants::tokens(text);
    let t = |i: usize| spans.get(i).map(|&(a, b)| &text[a..b]).unwrap_or("");
    let mut ends = vec![0; spans.len()];
    let mut stack = Vec::new();
    for i in 0..spans.len() {
        if matches!(t(i), "{" | "[") {
            stack.push(i);
        } else if matches!(t(i), "}" | "]") {
            let a = stack.pop().context("unbalanced camera mount PROTO")?;
            ensure!(
                (t(a) == "{") == (t(i) == "}"),
                "unbalanced camera mount PROTO"
            );
            ends[a] = i;
        }
    }
    ensure!(stack.is_empty(), "unbalanced camera mount PROTO");
    let nodes: Vec<_> = (0..spans.len().saturating_sub(1))
        .filter(|&i| {
            t(i + 1) == "{"
                && if parent.is_empty() {
                    t(i) == "Robot"
                } else {
                    t(i) == "Solid" && i >= 2 && t(i - 2) == "DEF" && t(i - 1) == parent
                }
        })
        .collect();
    ensure!(
        nodes.len() == 1,
        "camera mount must identify one Robot or Solid DEF: {parent}"
    );
    let open = nodes[0] + 1;
    let mut i = open + 1;
    while i < ends[open] {
        if t(i) == "children" {
            ensure!(
                t(i + 1) == "[",
                "camera mount children must be a static list"
            );
            return Ok(spans[ends[i + 1]].0);
        }
        if matches!(t(i), "{" | "[") {
            i = ends[i] + 1;
        } else {
            i += 1;
        }
    }
    anyhow::bail!("camera mount requires a children list")
}
pub fn inject(text: &str, spec: &crate::variants::Spec) -> Result<String> {
    let mut insertions = BTreeMap::<usize, String>::new();
    for (id, entry) in &spec.entries {
        let Some(c) = entry.camera.as_ref().filter(|c| c.enabled) else {
            continue;
        };
        c.mount.validate()?;
        let name = format!(
            "arena_camera_{}",
            id.strip_prefix("component:")
                .context("invalid camera component")?
        );
        ensure!(
            !text.contains(&serde_json::to_string(&name)?),
            "camera device name already exists"
        );
        let at = parent_close(text, &c.mount.parent)?;
        let numbers = |v: &[f64]| {
            v.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(" ")
        };
        insertions.entry(at).or_default().push_str(&format!("\n Camera {{ name {} translation {} rotation {} width {} height {} fieldOfView {} near 0.01 far 100 antiAliasing FALSE ambientOcclusionRadius 0 bloomThreshold -1 }}\n",serde_json::to_string(&name)?,numbers(&c.mount.translation_m),numbers(&c.mount.rotation),c.width,c.height,c.fov_deg.to_radians()));
    }
    let mut result = text.to_owned();
    for (at, value) in insertions.into_iter().rev() {
        result.insert_str(at, &value);
    }
    Ok(result)
}
/// Public mount choices contain model DEF identifiers, never host paths.
pub fn mounts(text: &str) -> Vec<String> {
    let spans = crate::variants::tokens(text);
    let t = |i: usize| spans.get(i).map(|&(a, b)| &text[a..b]).unwrap_or("");
    (0..spans.len().saturating_sub(3))
        .filter(|&i| t(i) == "DEF" && t(i + 2) == "Solid" && t(i + 3) == "{")
        .map(|i| t(i + 1).to_owned())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    // A camera follows its explicit Solid, without moving it to the root or changing physical text.
    #[test]
    fn exact_mount_only() {
        let source = "PROTO Test [] { Robot { children [ DEF GIMBAL Solid { children [ Shape {} ] physics Physics { mass 2 } } ] physics Physics { mass 10 } } }";
        let n = parent_close(source, "GIMBAL").unwrap();
        assert_eq!(&source[n..n + 1], "]");
        let mut out = source.to_owned();
        out.insert_str(n, "Camera {} ");
        assert!(out.contains("Shape {} Camera {} ] physics Physics { mass 2 }"));
        assert!(parent_close(source, "missing").is_err());
        assert!(
            parent_close(
                &source.replace("children [ Shape {} ]", "children IS custom"),
                "GIMBAL"
            )
            .is_err()
        );
    }
}
