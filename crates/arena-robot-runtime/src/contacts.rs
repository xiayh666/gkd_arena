//! Explicit Webots mesh/wheel contact adapter. No controller or actuator access.
use anyhow::{Context, Result, ensure};
use arena_config::LoadedPlatform;
use std::{path::Path, process::Command};

pub fn instance_def(id: &str) -> String {
    format!(
        "ROBOT_{}",
        id.bytes().map(|b| format!("{b:02x}")).collect::<String>()
    )
}
const DEFAULT_ROLLING_RESISTANCE: f64 = 0.005;
fn contact_row(
    path: &str,
    wheel: &arena_config::WheelContact,
    ground_friction: Option<f64>,
    rolling: Option<f64>,
) -> Result<String> {
    Ok(format!(
        "{{{},{},{},{},{},{},{}}}",
        serde_json::to_string(path)?,
        wheel.friction[0],
        ground_friction.unwrap_or(wheel.friction[1]),
        wheel.slip[0],
        wheel.slip[1],
        rolling.unwrap_or(DEFAULT_ROLLING_RESISTANCE),
        wheel.roller_angle_rad
    ))
}
pub fn prepare(config: &LoadedPlatform, project: &Path, text: &mut String) -> Result<bool> {
    let mut rows = Vec::new();
    for robot in &config.robots {
        for wheel in &robot.definition.model.wheel_contacts {
            let path = format!("{}.{}", instance_def(&robot.instance.id), wheel.body_def);
            rows.push(contact_row(
                &path,
                wheel,
                config.scene.ground_friction,
                config.scene.ground_rolling_resistance,
            )?);
        }
    }
    if rows.is_empty() {
        return Ok(false);
    }
    ensure!(
        text.contains("DEF ARENA_FIELD "),
        "wheel contact mapping requires ARENA_FIELD in base world"
    );
    // The base world must leave physics ownership to this scene's per-instance registry.
    ensure!(
        !text.split_whitespace().any(|token| token == "physics"),
        "base world already declares a physics plugin"
    );
    ensure!(
        text.matches("WorldInfo {").count() == 1,
        "base world needs one WorldInfo node"
    );
    *text = text.replacen("WorldInfo {", "WorldInfo {\n physics \"arena_contacts\"", 1);
    let directory = project.join("plugins/physics/arena_contacts");
    std::fs::create_dir_all(&directory)?;
    std::fs::write(
        directory.join("field_contacts.c"),
        include_str!("field_contacts.c"),
    )?;
    std::fs::write(
        directory.join("field_contacts_config.h"),
        format!(
            "typedef struct {{const char *def; double mu1,mu2,slip1,slip2,rolling,roller_angle;}} WheelConfig;\n#define WHEEL_COUNT {}\nstatic const WheelConfig wheel_config[WHEEL_COUNT] = {{{}}};\n",
            rows.len(),
            rows.join(",\n")
        ),
    )?;
    let home = config
        .platform
        .webots
        .as_ref()
        .unwrap()
        .executable
        .parent()
        .context("Webots home missing")?;
    let output = Command::new("cc")
        .args([
            "-std=c11", "-O2", "-fPIC", "-shared", "-Wall", "-Wextra", "-Werror",
        ])
        .arg(format!("-I{}", home.join("include").display()))
        .arg(format!("-I{}", home.join("include/ode").display()))
        .arg(directory.join("field_contacts.c"))
        .arg("-o")
        .arg(directory.join("libarena_contacts.so"))
        .args(["-lm", "-lpthread"])
        .output()
        .context("compile Webots contact adapter")?;
    ensure!(
        output.status.success(),
        "contact adapter compile failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_omni_and_mecanum_roller_directions_remain_distinct() {
        let legacy: arena_config::WheelContact = serde_json::from_value(serde_json::json!({
            "body_def":"WHEEL", "friction":[0.,2.], "slip":[10.,0.]
        }))
        .unwrap();
        assert_eq!(legacy.roller_angle_rad, 0.);
        for sign in [-1., 1.] {
            let mut mecanum = legacy.clone();
            mecanum.roller_angle_rad = sign * std::f64::consts::FRAC_PI_4;
            let row = contact_row("WHEEL", &mecanum, Some(4.), None).unwrap();
            assert!(row.starts_with("{\"WHEEL\",0,4,10,0,0.005,"));
            assert!(row.ends_with(&format!("{}}}", mecanum.roller_angle_rad)));
        }
    }
    #[test]
    fn scene_friction_changes_driven_axis_only() {
        let wheel = arena_config::WheelContact {
            body_def: "wheel".into(),
            friction: [0., 2.],
            slip: [10., 0.],
            roller_angle_rad: 0.,
        };
        assert_eq!(
            contact_row("wheel", &wheel, None, None).unwrap(),
            "{\"wheel\",0,2,10,0,0.005,0}"
        );
        assert_eq!(
            contact_row("wheel", &wheel, Some(4.), Some(0.02)).unwrap(),
            "{\"wheel\",0,4,10,0,0.02,0}"
        );
        assert_eq!(
            contact_row("wheel", &wheel, None, Some(0.)).unwrap(),
            "{\"wheel\",0,2,10,0,0,0}"
        );
    }
}
