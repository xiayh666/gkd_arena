//! Register one public source robot in an existing project, without replacing scenes.
use anyhow::{Context, Result, ensure};
use arena_storage::{
    Postgres,
    authoring::{Identity, ProtoInput, Resource},
};
use serde_json::{Value, json};
use std::{fs, path::PathBuf};
fn fingerprint(bytes: &[u8]) -> String {
    format!(
        "{:016x}",
        bytes
            .iter()
            .fold(14695981039346656037u64, |h, b| (h ^ u64::from(*b))
                .wrapping_mul(1099511628211))
    )
}
fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    let check = args.len() == 3 && args[1] == "--check";
    ensure!(
        check || args.len() == 4 || (args.len() == 5 && args[4] == "--refresh"),
        "usage: register_robot PROJECT LIBRARY DEFINITION.json [--refresh] or register_robot --check DEFINITION.json"
    );
    let path = PathBuf::from(&args[if check { 2 } else { 3 }]).canonicalize()?;
    let input: Value = serde_json::from_slice(&fs::read(&path)?)?;
    let infer_joints = input["hardware"]["devices"].get("joints").is_none();
    let mut definition: arena_config::RobotDefinition = serde_json::from_value(input)?;
    let proto = path
        .parent()
        .unwrap()
        .join(&definition.model.prototype)
        .canonicalize()?;
    let mut validated = definition.clone();
    validated.model.prototype = proto.clone();
    for mount in &mut validated.read_only_mounts {
        mount.source = path.parent().unwrap().join(&mount.source).canonicalize()?;
    }
    validated.validate_authoring()?;
    let manifest: Value = serde_json::from_slice(&fs::read(proto.with_extension("editor.json"))?)?;
    ensure!(
        manifest["prototype_fingerprint"] == fingerprint(&fs::read(&proto)?),
        "stale PROTO preview"
    );
    for (mesh, expected) in manifest["mesh_fingerprints"]
        .as_object()
        .context("missing mesh fingerprints")?
    {
        ensure!(
            expected == &json!(fingerprint(&fs::read(proto.parent().unwrap().join(mesh))?)),
            "stale mesh"
        );
    }
    let root = std::env::var_os("ARENA_WEB_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("frontend/dist"));
    let url = manifest["visual"]["url"]
        .as_str()
        .context("missing model URL")?;
    ensure!(
        url.starts_with("/assets/robots/") && !url.contains(".."),
        "invalid model URL"
    );
    let bytes = fs::read(root.join(url.trim_start_matches('/')))?;
    ensure!(
        manifest["glb_fingerprint"] == fingerprint(&bytes),
        "stale GLB"
    );
    let mut variant = arena_runtime::variants::base_variant(&proto, &definition)?;
    // The database stores the joint inventory at version level, before a user
    // creates the first motor. Keep explicit lists and the configured order.
    if infer_joints && let Some(hardware) = definition.hardware.as_mut() {
        let joints = &mut hardware.devices.joints;
        if let Some(hinges) = variant.visual.as_ref().and_then(|v| v["hinges"].as_array()) {
            for h in hinges.iter().filter(|h| h["passive"] == false) {
                let name = h["name"].as_str().context("missing hinge name")?.to_owned();
                if !joints.contains(&name) {
                    joints.push(name);
                }
            }
        }
        hardware
            .devices
            .validate_with_registry(&hardware.registry()?)?;
    }
    if check {
        let visual = variant.visual.context("missing visual")?;
        println!(
            "{}",
            json!({"id":definition.id,"joints":definition.hardware.as_ref().map(|h|&h.devices.joints),"hinges":visual["hinges"],"joint_meshes":visual["joint_meshes"]})
        );
        return Ok(());
    }
    let models = arena_devices::builtin_models()
        .into_iter()
        .map(|m| {
            let r = fingerprint(&serde_json::to_vec(&m).unwrap());
            (m, r)
        })
        .collect::<Vec<_>>();
    let db = Postgres::connect(
        &std::env::var("ARENA_DATABASE_URL").context("use tools/database/local.py run")?,
        &models,
    )?;
    ensure!(
        db.authoring_ready(&args[1])?,
        "target project must already exist"
    );
    // Robot resources are global. Preserve snapshots and existing project aliases.
    let directory = db.project_directory(&args[1])?;
    let mut expected = None;
    if let Some(v) = directory.versions.iter().find(|v| {
        v.library == args[2]
            && v.robot == definition.id
            && Some(v.version.as_str()) == definition.version.as_deref()
    }) {
        let stored = db.robot_definition(v.version_id)?;
        let stored_joints = stored["joints"]
            .as_array()
            .context("stored joints missing")?;
        ensure!(
            definition
                .hardware
                .iter()
                .flat_map(|h| &h.devices.motors)
                .all(|m| stored_joints
                    .iter()
                    .any(|j| j.as_str() == Some(m.joint.as_str()))),
            "new joints require a new robot version"
        );
        ensure!(
            db.proto_snapshot(v.version_id, "default", None)?.is_some(),
            "incomplete previous import"
        );
        let h = definition.hardware.as_ref();
        db.register_version(Identity {
            project: args[1].clone(),
            library: args[2].clone(),
            robot: definition.id.clone(),
            version: definition.version.clone().context("version required")?,
            alias: None,
            joints: h.map(|h| h.devices.joints.clone()).unwrap_or_default(),
            camera_mounts: vec![],
            hardware_timing: h.map(|h| {
                (
                    h.devices.command_timeout_ms as i64,
                    h.devices.sample_timeout_ms as i64,
                )
            }),
        })?;
        if args.len() == 4 {
            println!("robot already registered: {}", definition.id);
            return Ok(());
        }
        expected = db
            .proto_snapshot(v.version_id, "default", None)?
            .and_then(|v| v["revision"].as_str().map(str::to_owned));
    }
    let hardware = definition.hardware.as_ref();
    let joints = hardware
        .map(|h| h.devices.joints.clone())
        .unwrap_or_default();
    let version = db.register_version(Identity {
        project: args[1].clone(),
        library: args[2].clone(),
        robot: definition.id.clone(),
        version: definition.version.clone().context("version required")?,
        alias: None,
        joints,
        camera_mounts: vec![],
        hardware_timing: hardware.map(|h| {
            (
                h.devices.command_timeout_ms as i64,
                h.devices.sample_timeout_ms as i64,
            )
        }),
    })?;
    let programs = if let Some((_, programs)) = db.version_programs(version)? {
        programs
    } else {
        let programs = arena_runtime::programs::source_specs(&definition)
            .iter()
            .map(serde_json::to_value)
            .collect::<std::result::Result<Vec<_>, _>>()?;
        db.save_version_programs(
            version,
            None,
            fingerprint(&serde_json::to_vec(&programs)?),
            programs.clone(),
        )?;
        programs
    };

    if let Some(names) = manifest.get("component_names") {
        variant.spec.component_names = serde_json::from_value(names.clone())?;
        variant.spec.component_names.retain(|key, _| {
            hardware
                .into_iter()
                .flat_map(|h| &h.devices.motors)
                .any(|m| key == &format!("motor:{}", m.name))
        });
    }
    // Imported previews can bind each motor directly to its own mesh part.
    for motor in hardware.into_iter().flat_map(|h| &h.devices.motors) {
        let part = match motor.joint.as_str() {
            "gimbal_yaw" => "yaw",
            "gimbal_pitch" => "pitch",
            joint => joint,
        };
        if let Some(meshes) = variant.visual.as_ref().and_then(|v| {
            v["joint_meshes"]
                .get(&motor.joint)
                .or_else(|| v["part_meshes"].get(part))
        }) {
            variant.spec.parts.insert(
                format!("motor:{}", motor.name),
                serde_json::from_value(meshes.clone())?,
            );
        }
    }
    // Remote transmissions can bind the fixed input motor and driven link.
    if let Some(parts) = manifest.get("component_parts") {
        let parts: std::collections::BTreeMap<String, Vec<String>> =
            serde_json::from_value(parts.clone())?;
        for (key, meshes) in parts {
            anyhow::ensure!(
                variant.spec.parts.contains_key(&key),
                "unknown component {key}"
            );
            variant.spec.parts.insert(key, meshes);
        }
    }
    let mut interfaces = arena_config::InterfaceConfiguration::from_robot(&definition);
    for motor in hardware.into_iter().flat_map(|h| &h.devices.motors) {
        interfaces.components.insert(
            format!("motor:{}", motor.name),
            arena_config::Connection {
                interface: motor.bus.clone(),
                address: Some(motor.id),
            },
        );
    }
    let mut components: Vec<Value> = hardware.into_iter().flat_map(|h|h.devices.motors.iter()).map(|m|json!({"key":format!("motor:{}",m.name),"kind":"component","name":m.name,"type":"motor","motor":m,"model":m.model})).collect();
    for remote in hardware.into_iter().flat_map(|h| &h.remotes) {
        components.push(json!({"key":format!("remote:{}",remote.name),"kind":"component","name":remote.name,"type":"remote","parameters":remote}));
        interfaces.components.insert(
            format!("remote:{}", remote.name),
            arena_config::Connection {
                interface: remote.serial_port.clone(),
                address: None,
            },
        );
    }
    for magnet in hardware.into_iter().flat_map(|h| &h.electromagnets) {
        components.push(json!({"key":format!("electromagnet:{}",magnet.name),"kind":"component","name":magnet.name,"type":"custom","parameters":magnet}));
    }
    variant.spec.interfaces = Some(interfaces.clone());
    let mut revision_bytes = fs::read(&proto)?;
    revision_bytes.extend(serde_json::to_vec(&variant.spec)?);
    revision_bytes.extend(serde_json::to_vec(&definition.hardware)?);
    revision_bytes.extend_from_slice(b"visual-snapshot-revision-v3-electromagnets");
    variant.revision = fingerprint(&revision_bytes);
    if let Some(visual) = variant.visual.as_mut() {
        visual["model_revision"] = json!(variant.revision);
    }
    db.save_proto(
        ProtoInput {
            source_models: vec![],
            version,
            variant: serde_json::to_value(&variant)?,
            components,
            programs,
            interfaces: serde_json::to_value(interfaces)?,
            models,
            model: Resource {
                uri: url.into(),
                fingerprint: fingerprint(&bytes),
            },
            prototype: Resource {
                uri: format!(
                    "asset://robots/{}:{}/{}",
                    definition.id,
                    definition.version.unwrap(),
                    variant.prototype
                ),
                fingerprint: fingerprint(&fs::read(&proto)?),
            },
            meshes: variant.visual.as_ref().context("visual required")?["part_meshes"]
                .as_object()
                .context("mesh parts required")?
                .values()
                .flat_map(|v| v.as_array().into_iter().flatten())
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect(),
        },
        expected,
        false,
    )?;
    println!(
        "registered {} in {} (existing scenes unchanged)",
        definition.id, args[1]
    );
    Ok(())
}
