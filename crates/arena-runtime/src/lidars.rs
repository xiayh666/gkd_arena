//! MID-360 profile assembly; the ROS adapter runs as a robot-local image program.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Configuration {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub housing: bool,
    #[serde(default)]
    pub bracket: bool,
    #[serde(default)]
    pub mount: crate::cameras::Mount,
    pub horizontal_resolution: u32,
    pub vertical_resolution: u32,
    pub max_range_m: f64,
}
pub fn apply_definition(
    def: &mut arena_config::RobotDefinition,
    spec: &crate::variants::Spec,
) -> Result<()> {
    for (id, entry) in &spec.entries {
        let Some(c) = &entry.lidar else { continue };
        ensure!(
            matches!(entry.kind, crate::variants::EntryKind::Component)
                && entry.component_type == crate::variants::ComponentType::Lidar,
            "lidar configuration requires a lidar component"
        );
        c.mount.validate()?;
        // Validate the profile even while disabled; enabling adds the endpoint requirement.
        let mut lidar = arena_devices::lidar::LidarSpec {
            name: id
                .strip_prefix("component:")
                .context("invalid lidar component id")?
                .into(),
            device: format!("arena_lidar_{}", id.trim_start_matches("component:")),
            horizontal_resolution: c.horizontal_resolution,
            vertical_resolution: c.vertical_resolution,
            max_range_m: c.max_range_m,
            interface: String::new(),
            address: "127.0.0.1".into(),
            port: 1,
        };
        lidar.validate()?;
        if !c.enabled {
            continue;
        }
        let interfaces = spec
            .interfaces
            .as_ref()
            .context("MID360 requires interface configuration")?;
        let binding = interfaces
            .components
            .get(id)
            .context("enabled MID360 must be bound to a TCP interface")?;
        let endpoint = interfaces
            .network
            .iter()
            .find(|n| n.name == binding.interface && n.protocol == "tcp")
            .context("MID360 requires a TCP network endpoint")?;
        lidar.interface = endpoint.name.clone();
        lidar.address = endpoint.address.clone();
        lidar.port = endpoint.port;
        lidar.validate()?;
        def.hardware
            .as_mut()
            .context("MID360 requires a Webots hardware definition")?
            .lidars
            .push(lidar);
    }
    Ok(())
}
pub fn inject(text: &str, spec: &crate::variants::Spec) -> Result<String> {
    let mut output = text.to_owned();
    for (id, entry) in &spec.entries {
        let Some(c) = entry.lidar.as_ref().filter(|c| c.enabled || c.housing) else {
            continue;
        };
        let name = format!("arena_lidar_{}", id.trim_start_matches("component:"));
        ensure!(
            !text.contains(&serde_json::to_string(&name)?),
            "lidar device name already exists"
        );
        let at = crate::cameras::parent_close(&output, &c.mount.parent)?;
        let nums = |v: &[f64]| {
            v.iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(" ")
        };
        // Render a symmetric enclosing field, then crop by direction; avoid cylindrical tilt distortion.
        let node = format!(
            "\nPose {{ translation {} rotation {} children [ Lidar {{ name {} horizontalResolution {} numberOfLayers {} fieldOfView {} verticalFieldOfView {} near 0.01 minRange 0.1 maxRange {} type \"fixed\" projection \"cylindrical\" noise 0 }} Gyro {{ name {} translation 0.011 0.02329 -0.04412 }} Accelerometer {{ name {} translation 0.011 0.02329 -0.04412 }} ] }}\n",
            nums(&c.mount.translation_m),
            nums(&c.mount.rotation),
            serde_json::to_string(&name)?,
            c.horizontal_resolution,
            c.vertical_resolution,
            std::f64::consts::TAU,
            104_f64.to_radians(),
            c.max_range_m,
            serde_json::to_string(&format!("{name}_gyro"))?,
            serde_json::to_string(&format!("{name}_accelerometer"))?
        );
        let visuals = crate::lidar_visuals::proto(&crate::lidar_visuals::parts(
            id.trim_start_matches("component:"),
            c,
        ));
        let node = if c.enabled {
            node
        } else {
            format!(
                "\nPose {{ translation {} rotation {} children [ ] }}\n",
                nums(&c.mount.translation_m),
                nums(&c.mount.rotation)
            )
        };
        let at_children = node.rfind(" ] }").context("lidar housing container")?;
        let mut node = node;
        node.insert_str(at_children, &visuals);
        output.insert_str(at, &node);
    }
    Ok(output)
}
