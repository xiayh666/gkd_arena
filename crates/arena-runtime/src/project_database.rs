use super::*;
use arena_storage::{
    Postgres,
    authoring::{Identity, ProtoInput, Resource, SceneInput},
};
use serde_json::{Value, json};
use std::{collections::BTreeSet, sync::Arc};

impl ProjectStore {
    /// A named project can be opened for just one request. Reuse verified
    /// deployment assets across those opens, never the database decision.
    pub(super) fn verify_registered_geometry(&mut self, sibling: Option<&Self>) -> Result<()> {
        let Some(db) = &self.database else {
            return Ok(());
        };
        for (key, source) in &self.program_sources {
            let Some(version) = self.database_versions.get(key) else {
                continue;
            };
            let Some(proto) = self.prototypes.get(key) else {
                continue;
            };
            if !source
                .hardware
                .iter()
                .flat_map(|h| &h.devices.motors)
                .any(|m| arena_devices::damiao_drive(m).is_some())
            {
                continue;
            }
            let Some(snapshot) = db.proto_snapshot(*version, "default", None)? else {
                continue;
            };
            let default = serde_json::from_value(snapshot)?;
            let frozen = self.program_base(key)?;
            let previous = sibling
                .filter(|s| s.database_versions.get(key) == Some(version))
                .and_then(|s| s.registered_geometry.get(key));
            match crate::variants::registered_geometry(proto, source, &frozen, &default, previous) {
                Ok(Some(verified)) => {
                    self.registered_geometry.insert(key.clone(), verified);
                }
                Ok(None) => {}
                // A missing GLB or mesh disables sharing for this definition.
                // It must not hide unrelated projects from the editor.
                Err(error) => tracing::warn!(%key, %error, "registered geometry unavailable"),
            }
        }
        Ok(())
    }

    pub(super) fn restore_database_base(
        &self,
        key: &str,
        base: &mut arena_config::RobotDefinition,
    ) -> Result<()> {
        if let Some(db) = &self.database {
            let version = *self
                .database_versions
                .get(key)
                .context("unknown robot definition")?;
            // During first import the immutable default snapshot may not exist yet.
            if db.has_default_proto(version)? {
                base.hardware = db
                    .base_hardware(version)?
                    .map(serde_json::from_value)
                    .transpose()?;
                let public = db.robot_definition(version)?;
                base.interfaces = public
                    .get("interfaces")
                    .filter(|v| !v.is_null())
                    .cloned()
                    .map(serde_json::from_value)
                    .transpose()?;
                base.can_buses = serde_json::from_value(public["can_buses"].clone())?;
                base.serial_ports = serde_json::from_value(public["serial_ports"].clone())?;
            }
        }
        Ok(())
    }
    pub(crate) fn catalog_definitions(&self) -> Result<Vec<crate::catalog::RobotDefinition>> {
        if let Some(db) = &self.database {
            self.database_versions
                .iter()
                .map(|(key, id)| {
                    let mut public: crate::catalog::RobotDefinition =
                        serde_json::from_value(db.robot_definition(*id)?)?;
                    if let Some(visual) = &mut public.visual {
                        crate::variants::remove_geometry_revision(visual);
                        if let Some(registered) = self.registered_geometry.get(key) {
                            registered.project(visual);
                        }
                    }
                    Ok(public)
                })
                .collect()
        } else {
            Ok(self.definitions.clone())
        }
    }
    pub(crate) fn enable_database(
        &mut self,
        store: Arc<Postgres>,
        config: &LoadedPlatform,
        import: Option<&Value>,
    ) -> Result<()> {
        if let Some(import) = import {
            ensure!(
                import["schema_version"] == 1 && import["project_id"].as_str() == Some(&self.id),
                "authoring import project/schema mismatch"
            );
        }
        let ready = store.authoring_ready(&self.id)?;
        ensure!(
            !ready || import.is_none(),
            "project already imported; refusing to overwrite database from bootstrap JSON"
        );
        if ready {
            let directory = store.project_directory(&self.id)?;
            for dependency in directory.versions {
                let key = arena_config::definition_key(
                    &dependency.robot,
                    if dependency.version.is_empty() {
                        None
                    } else {
                        Some(&dependency.version)
                    },
                );
                if let Some(previous) = self.database_versions.insert(key, dependency.version_id) {
                    ensure!(
                        previous == dependency.version_id,
                        "ambiguous robot version across libraries"
                    );
                }
            }
            self.database = Some(store);
            return self.verify_registered_geometry(None);
        }
        store.register_project_library(&self.id, None)?;
        for library in config.platform.libraries.keys() {
            store.register_project_library(&self.id, Some(library))?;
        }
        let dependencies = if let Some(path) = &config.platform.project {
            Some(serde_json::from_slice::<Project>(&std::fs::read(
                self.source.parent().unwrap().join(path),
            )?)?)
        } else {
            None
        };
        for definition in &self.definitions {
            let key = arena_config::definition_key(
                &definition.definition_id,
                definition.version.as_deref(),
            );
            if !self.prototypes.contains_key(&key) {
                continue;
            }
            let deps = dependencies
                .as_ref()
                .map(|p| {
                    p.robots
                        .iter()
                        .filter(|(_, d)| {
                            d.robot == definition.definition_id
                                && Some(d.version.as_str()) == definition.version.as_deref()
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let aliases = if deps.is_empty() && self.bootstrap_libraries.contains_key(&key) {
                vec![(self.bootstrap_libraries[&key].clone(), None)]
            } else if deps.is_empty() {
                vec![(
                    format!("local-{}", self.id),
                    Some(definition.definition_id.clone()),
                )]
            } else {
                deps.iter()
                    .map(|(alias, d)| (d.library.clone(), Some((*alias).clone())))
                    .collect()
            };
            for (library, alias) in aliases {
                let version = store.register_version(Identity {
                    hardware_timing: self
                        .program_sources
                        .get(&key)
                        .and_then(|base| base.hardware.as_ref())
                        .map(|h| {
                            (
                                h.devices.command_timeout_ms as i64,
                                h.devices.sample_timeout_ms as i64,
                            )
                        }),
                    project: self.id.clone(),
                    library,
                    alias,
                    robot: definition.definition_id.clone(),
                    version: definition.version.clone().unwrap_or_default(),
                    joints: definition.joints.clone(),
                    camera_mounts: definition.camera_mounts.clone(),
                })?;
                self.database_versions.insert(key.clone(), version);
            }
        }
        self.database = Some(store.clone());
        let mut scenes = self
            .sources
            .keys()
            .map(|k| Ok((k.clone(), self.seed(k)?)))
            .collect::<Result<BTreeMap<_, _>>>()?;
        if let Some(public) = import.and_then(|i| i["scenes"].as_object()) {
            for (key, value) in public {
                scenes.insert(
                    key.clone(),
                    serde_json::from_value(value["document"].clone())?,
                );
            }
        }
        // Only public source configuration and asset indexes are read. Never inspect private editor state.
        for (key, version) in &self.database_versions {
            if store.version_programs(*version)?.is_none() {
                let base = self.program_base(key)?;
                let programs = if let Some(p) = import.and_then(|i| i["programs"].get(key)) {
                    serde_json::from_value::<Vec<crate::programs::Spec>>(p["programs"].clone())?
                } else {
                    crate::programs::source_specs(&base)
                };
                store.save_version_programs(
                    *version,
                    None,
                    crate::programs::revision(&programs),
                    programs
                        .iter()
                        .map(serde_json::to_value)
                        .collect::<std::result::Result<Vec<_>, _>>()?,
                )?;
            }
            let base = self.variant_base(key)?;
            let mut snapshots = crate::variants::snapshots(&self.prototypes[key], &base)?;
            // Public API import can contain a newer current projection than the source asset index.
            if let Some(current_values) = import
                .and_then(|i| i["variants"].get(key))
                .and_then(Value::as_array)
            {
                // A registered default carries a different revision from the
                // original PROTO. Verify it independently before comparing any
                // imported copies, irrespective of the incoming array order.
                let mut verified_default = None;
                if current_values
                    .iter()
                    .any(|v| v["visual"].get("geometry_revision").is_some())
                    && let Some(value) = current_proto(current_values, "default")
                {
                    let default = serde_json::from_value(value.clone())?;
                    verified_default = crate::variants::registered_geometry(
                        &self.prototypes[key],
                        &self.program_sources[key],
                        &base,
                        &default,
                        None,
                    )?
                    .map(|registration| registration.projected_default());
                }
                for (v, current) in &mut snapshots {
                    if *current && current_proto(current_values, v.id.as_str()).is_none() {
                        *current = false;
                    }
                }
                for value in current_values {
                    let mut variant: crate::variants::Variant =
                        serde_json::from_value(value.clone())?;
                    crate::variants::verify_geometry_revision(
                        &self.prototypes[key],
                        verified_default.as_ref().unwrap_or(&snapshots[0].0),
                        &mut variant,
                    )?;
                    for (v, c) in &mut snapshots {
                        if v.id == variant.id {
                            *c = false;
                        }
                    }
                    snapshots.push((variant, true));
                }
            }
            let required = scenes
                .values()
                .flat_map(|scene| &scene.robots)
                .filter_map(|robot| {
                    let mut parts = robot.template.rsplitn(3, '@');
                    let revision = parts.next()?;
                    let id = parts.next()?;
                    parts.next()?;
                    Some((id.to_owned(), revision.to_owned()))
                })
                .collect::<BTreeSet<_>>();
            snapshots.retain(|(variant, current)| {
                *current || required.contains(&(variant.id.clone(), variant.revision.clone()))
            });
            // History first, then heads; resume after interrupted initial import without replacing existing heads.
            snapshots.sort_by_key(|(_, current)| *current);
            let mut existing = store
                .proto_snapshots(*version)?
                .into_iter()
                .filter(|(_, c)| *c)
                .filter_map(|(v, _)| v["id"].as_str().map(str::to_owned))
                .collect::<BTreeSet<_>>();
            for (variant, current) in snapshots {
                if current && existing.contains(&variant.id) {
                    continue;
                }
                store.save_proto(self.proto_input(key, &variant)?, None, !current)?;
                if current {
                    existing.insert(variant.id.clone());
                }
            }
        }
        for (key, mut document) in scenes {
            if store.scene(&self.id, &key)?.is_none() {
                let templates = self.expanded_templates()?;
                for robot in &mut document.robots {
                    robot.model_revision = templates
                        .get(&robot.template)
                        .context("unknown bootstrap template")?
                        .1
                        .model_revision
                        .clone();
                }
                store.save_scene(self.scene_input(&key, &document)?, None)?;
            }
        }
        let active = dependencies
            .as_ref()
            .map(|p| p.active_scene.clone())
            .or_else(|| {
                self.sources
                    .iter()
                    .find(|(_, s)| s.scene.id == config.scene.id)
                    .map(|(key, _)| key.clone())
            })
            .context("initial scene missing")?;
        store.set_initial_scene(&self.id, &active)?;
        store.finish_import(&self.id)?;
        self.verify_registered_geometry(None)
    }
    pub(super) fn proto_input(
        &self,
        key: &str,
        v: &crate::variants::Variant,
    ) -> Result<ProtoInput> {
        let base = self.program_base(key)?;
        let effective = crate::variants::hardware_snapshot(&base, &v.spec)?;
        let mut components = Vec::new();
        let mut models = BTreeMap::new();
        for model in arena_devices::builtin_models().into_iter().chain(
            effective
                .hardware
                .iter()
                .flat_map(|h| h.models.iter().cloned()),
        ) {
            models.insert(model.name.clone(), model);
        }
        if let Some(h) = &effective.hardware {
            for m in &h.devices.motors {
                let custom = v
                    .spec
                    .entries
                    .iter()
                    .find(|(_, e)| e.motor.as_ref().is_some_and(|other| other.name == m.name))
                    .map(|(key, _)| key.clone());
                components.push(json!({"key":custom.unwrap_or_else(||format!("motor:{}",m.name)),"kind":"component","name":m.name,"type":"motor","motor":m,"model":m.model}));
            }
            for (ty, receivers) in [
                ("imu", serde_json::to_value(&h.imus)?),
                ("remote", serde_json::to_value(&h.remotes)?),
            ] {
                for r in receivers.as_array().unwrap() {
                    let name = r["name"].as_str().context("receiver name missing")?;
                    components.push(json!({"key":format!("{ty}:{name}"),"kind":"component","name":name,"type":ty,"parameters":r}));
                }
            }
        }
        if let Some(h) = &effective.hardware {
            for magnet in &h.electromagnets {
                components.push(json!({"key":format!("electromagnet:{}",magnet.name),"kind":"component","name":magnet.name,"type":"custom","parameters":magnet}));
            }
            for (ty, items) in [
                ("camera", serde_json::to_value(&h.cameras)?),
                ("lidar", serde_json::to_value(&h.lidars)?),
            ] {
                for r in items.as_array().unwrap() {
                    if let Some(name) = r["name"].as_str() {
                        components.push(json!({"key":format!("{ty}:{name}"),"kind":"component","name":name,"type":ty,"parameters":r}));
                    }
                }
            }
        }
        for (key, entry) in &v.spec.entries {
            if matches!(entry.kind, crate::variants::EntryKind::Component)
                && !components.iter().any(|c| c["key"] == *key)
            {
                components.push(json!({"key":key,"kind":"component","type":entry.component_type,"name":entry.name,"model":entry.model,"motor":entry.motor}));
            }
        }
        for (part, ty) in [
            ("vision_camera", "camera"),
            ("dji_video_transmitter", "video"),
        ] {
            if v.spec.colors.contains_key(part) {
                components.push(
                    json!({"key":format!("{ty}:{part}"),"kind":"component","type":ty,"name":part}),
                );
            }
        }
        let mut interfaces = arena_config::InterfaceConfiguration::from_robot(&effective);
        for m in effective
            .hardware
            .iter()
            .flat_map(|h| h.devices.motors.iter())
        {
            interfaces
                .components
                .entry(format!("motor:{}", m.name))
                .or_insert(arena_config::Connection {
                    interface: m.bus.clone(),
                    address: Some(m.id),
                });
        }
        if let Some(h) = &effective.hardware {
            for r in &h.imus {
                interfaces
                    .components
                    .entry(format!("imu:{}", r.name))
                    .or_insert(arena_config::Connection {
                        interface: r.serial_port.clone(),
                        address: None,
                    });
            }
            for r in &h.remotes {
                interfaces
                    .components
                    .entry(format!("remote:{}", r.name))
                    .or_insert(arena_config::Connection {
                        interface: r.serial_port.clone(),
                        address: None,
                    });
            }
        }
        let programs = v
            .spec
            .programs
            .clone()
            .unwrap_or(self.programs(key)?.programs);
        let prototype_path = self.prototypes[key].parent().unwrap().join(&v.prototype);
        let prototype = Resource {
            uri: format!("asset://robots/{key}/{}", v.prototype),
            fingerprint: fingerprint(&std::fs::read(prototype_path)?),
        };
        let url = v.visual.as_ref().and_then(|v| v["url"].as_str());
        let (model, mut meshes) = if let Some(url) = url {
            let mut cache = self.database_assets.lock().unwrap();
            if !cache.contains_key(url) {
                ensure!(
                    url.starts_with("/assets/") && !url.contains("..") && !url.contains('\\'),
                    "invalid public model URL"
                );
                let bytes =
                    std::fs::read(crate::workbench::root().join(url.trim_start_matches('/')))?;
                ensure!(
                    bytes.len() >= 20 && &bytes[..4] == b"glTF",
                    "invalid GLB asset"
                );
                let length = u32::from_le_bytes(bytes[12..16].try_into()?) as usize;
                let gltf: Value =
                    serde_json::from_slice(bytes.get(20..20 + length).context("invalid GLB")?)?;
                let names = gltf["nodes"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|n| n.get("mesh").is_some())
                    .filter_map(|n| n["name"].as_str().map(str::to_owned))
                    .collect::<Vec<_>>();
                cache.insert(
                    url.to_owned(),
                    (
                        Resource {
                            uri: url.into(),
                            fingerprint: fingerprint(&bytes),
                        },
                        names,
                    ),
                );
            }
            cache[url].clone()
        } else {
            (
                Resource {
                    uri: format!("asset://robots/{key}/model"),
                    fingerprint: prototype.fingerprint.clone(),
                },
                Vec::new(),
            )
        };
        // Associations refer to real raw meshes; never invent names for a missing mesh.
        meshes.sort();
        meshes.dedup();
        let mut ordered_models = Vec::new();
        let mut included = BTreeSet::new();
        for model in &v.spec.device_models {
            included.insert(model.name.clone());
            ordered_models.push((model.clone(), crate::device_models::revision(model)));
        }
        for model in models.into_values().filter(|m| !included.contains(&m.name)) {
            let hash = crate::device_models::revision(&model);
            ordered_models.push((model, hash));
        }
        Ok(ProtoInput {
            source_models: effective
                .hardware
                .iter()
                .flat_map(|h| h.models.iter().map(|m| m.name.clone()))
                .collect(),
            version: self.database_versions[key],
            variant: serde_json::to_value(v)?,
            components,
            programs: programs
                .iter()
                .map(serde_json::to_value)
                .collect::<std::result::Result<Vec<_>, _>>()?,
            interfaces: serde_json::to_value(interfaces)?,
            models: ordered_models,
            model,
            prototype,
            meshes,
        })
    }
    pub(super) fn database_save_variant(
        &self,
        key: &str,
        id: &str,
        request: crate::variants::Save,
    ) -> Result<crate::variants::Variant> {
        let expected = request.revision.clone();
        let all = self.variants(key)?;
        let v = crate::variants::generate_with_registration(
            self.prototypes
                .get(key)
                .context("unknown robot definition")?,
            &self.variant_base(key)?,
            id,
            request,
            &all,
            self.registered_geometry.get(key),
        )?;
        self.database
            .as_ref()
            .unwrap()
            .save_proto(self.proto_input(key, &v)?, expected, false)?;
        Ok(v)
    }
    pub(super) fn scene_input(&self, key: &str, document: &Document) -> Result<SceneInput> {
        // Bootstrap imports also enter here, without a preceding editor validation.
        for robot in &document.robots {
            transform::validate(robot.roll_rad, robot.pitch_rad, robot.scale, None)?;
        }
        for object in &document.objects {
            transform::validate(
                object.roll_rad,
                object.pitch_rad,
                object.scale,
                Some(&object.geometry),
            )?;
        }
        let expanded = self.expanded_templates()?;
        let mut robots = Vec::new();
        for robot in &document.robots {
            let template = &expanded
                .get(&robot.template)
                .context("unknown scene robot template")?
                .1;
            let key =
                arena_config::definition_key(&template.definition_id, template.version.as_deref());
            let snapshot_revision = if template.variant_id == "default" {
                self.variants(&key)?
                    .into_iter()
                    .find(|v| v.id == "default")
                    .context("default PROTO missing")?
                    .revision
            } else {
                template
                    .model_revision
                    .clone()
                    .context("missing pinned PROTO revision")?
            };
            robots.push((
                robot.id.clone(),
                self.database_versions[&key],
                template.variant_id.clone(),
                snapshot_revision,
            ));
        }
        Ok(SceneInput {
            project: self.id.clone(),
            key: key.into(),
            revision: if document.ground_friction.is_some()
                || document.ground_rolling_resistance.is_some()
            {
                format!("physics-v2-{}", revision(document))
            } else {
                revision(document)
            },
            document: serde_json::to_value(document)?,
            robots,
        })
    }
    pub(super) fn inherited_program_snapshots(
        &self,
        key: &str,
        programs: &[crate::programs::Spec],
    ) -> Result<Vec<ProtoInput>> {
        self.variants(key)?
            .into_iter()
            .filter(|v| v.spec.programs.is_none())
            .map(|v| {
                let mut input = self.proto_input(key, &v)?;
                input.programs = programs
                    .iter()
                    .map(serde_json::to_value)
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                Ok(input)
            })
            .collect()
    }
    pub(super) fn program_overrides(&self) -> Result<BTreeMap<String, Vec<arena_config::Program>>> {
        if self.database.is_none() {
            return crate::programs::overrides(&self.directory, &self.program_sources);
        }
        self.program_sources
            .keys()
            .map(|key| {
                Ok((
                    key.clone(),
                    crate::programs::apply(
                        &self.program_base(key)?,
                        &self.programs(key)?.programs,
                    )?,
                ))
            })
            .collect()
    }
}
fn current_proto<'a>(values: &'a [Value], id: &str) -> Option<&'a Value> {
    values.iter().find(|v| v["id"].as_str() == Some(id))
}
