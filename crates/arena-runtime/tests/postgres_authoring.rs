mod support;
use arena_runtime::{Operations, variants};
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc};
use support::Fixture;
fn fingerprint(bytes: &[u8]) -> String {
    format!(
        "{:016x}",
        bytes
            .iter()
            .fold(14695981039346656037u64, |h, b| (h ^ u64::from(*b))
                .wrapping_mul(1099511628211))
    )
}
fn fixture() -> Fixture {
    let f = Fixture::new(json!([{"id":"observer","command":["/usr/bin/true"]}]), 2);
    let mut robot: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.root.join("robot.json")).unwrap()).unwrap();
    robot["hardware"] = json!({"devices":{"schema_version":1,"joints":["wheel"],"motors":[{"name":"drive","model":"DJI_M3508","bus":"can0","id":1,"joint":"wheel"}],"command_timeout_ms":100,"sample_timeout_ms":100},"imus":[],"remotes":[]});
    robot["hardware"]["electromagnets"] =
        json!([{"name":"fixture_magnet","bus":"can0","command_id":768,"bit":0}]);
    f.write("robot.json", robot);
    let mut platform: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.root.join("platform.json")).unwrap()).unwrap();
    platform["webots"] = json!({"executable":"/usr/bin/true","controller":"/usr/bin/true"});
    f.write("platform.json", platform);
    let mut scene: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.root.join("scene.json")).unwrap()).unwrap();
    scene["world"] = json!("World.wbt");
    f.write("scene.json", scene);
    let world_text = "#VRML_SIM R2025a utf8\nWorldInfo {}\n";
    std::fs::write(f.root.join("World.wbt"), world_text).unwrap();
    std::fs::write(f.root.join("field.stl"), b"field").unwrap();
    let world_asset = format!("variant-test-{}.stl", arena_robot_runtime::generation());
    let world_dist =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../frontend/dist/assets/worlds");
    std::fs::create_dir_all(&world_dist).unwrap();
    std::fs::write(world_dist.join(&world_asset), b"field").unwrap();
    f.write("World.preview.json",json!({"world_text":world_text,"mesh":"field.stl","mesh_fingerprint":fingerprint(b"field"),"url":format!("/assets/worlds/{world_asset}")}));

    let source = "#VRML_SIM R2025a utf8\nPROTO Fixture [] { Robot { children [ DEF BODY Shape { appearance PBRAppearance { baseColor 0.1 0.2 0.3 } geometry Box { size 1 1 1 } } ] } }";
    std::fs::write(f.root.join("Fixture.proto"), source).unwrap();
    let asset = format!("fixture-{}.glb", arena_robot_runtime::generation());
    let dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../frontend/dist/assets/robots");
    std::fs::create_dir_all(&dist).unwrap();
    let gltf = json!({"asset":{"version":"2.0"},"nodes":[{"name":"chassis","children":[1]},{"name":"BODY","mesh":0}],"materials":[{"name":"BODY","pbrMetallicRoughness":{"baseColorFactor":[0.1,0.2,0.3,1.]}}]});
    let mut js = serde_json::to_vec(&gltf).unwrap();
    while !js.len().is_multiple_of(4) {
        js.push(b' ');
    }
    let mut bytes = b"glTF".to_vec();
    bytes.extend(2u32.to_le_bytes());
    bytes.extend((20 + js.len() + 8).to_le_bytes()[..4].iter());
    bytes.extend((js.len() as u32).to_le_bytes());
    bytes.extend(0x4e4f534au32.to_le_bytes());
    bytes.extend(js);
    bytes.extend(0u32.to_le_bytes());
    bytes.extend(0x004e4942u32.to_le_bytes());
    std::fs::write(dist.join(&asset), &bytes).unwrap();
    for ext in ["-edges.json", "-edges.bin"] {
        std::fs::write(
            dist.join(asset.replace(".glb", ext)),
            if ext.ends_with("json") {
                b"{}" as &[u8]
            } else {
                b""
            },
        )
        .unwrap();
    }
    f.write("Fixture.editor.json",json!({"prototype_fingerprint":fingerprint(source.as_bytes()),"mesh_fingerprints":{},"glb_fingerprint":fingerprint(&bytes),"model_revision":"base","visual":{"url":format!("/assets/robots/{asset}"),"model_revision":"base","nodes":["chassis"],"source_kind":"webots_proto"}}));
    f
}
async fn operations(f: &Fixture, url: &str) -> Operations {
    let url = url.to_owned();
    let path = f.root.clone();
    tokio::task::spawn_blocking(move || {
        let db = Arc::new(arena_runtime::device_models::database_connect(&url).unwrap());
        let o = Operations::with_storage(
            arena_config::load(path.join("platform.json")).unwrap(),
            arena_robot_runtime::Options {
                worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
                state_directory: path.join("state"),
                log_filter: "info".into(),
                log_json: false,
            },
            Some(db),
        );
        o.validate_storage().unwrap();
        o
    })
    .await
    .unwrap()
}
async fn serve(o: Operations) -> (String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/api/v1", listener.local_addr().unwrap());
    (
        url,
        tokio::spawn(async move {
            axum::serve(listener, arena_runtime::router(o))
                .await
                .unwrap()
        }),
    )
}
async fn get(c: &reqwest::Client, url: &str) -> Value {
    let r = c.get(url).send().await.unwrap();
    assert!(r.status().is_success(), "GET failed: {}", r.status());
    r.json().await.unwrap()
}
async fn put(c: &reqwest::Client, url: &str, body: Value) -> Value {
    let r = c.put(url).json(&body).send().await.unwrap();
    let status = r.status();
    let body: Value = r.json().await.unwrap();
    assert!(status.is_success(), "{status}: {body}");
    body
}
async fn sql(url: &str, query: &'static str) -> i64 {
    let url = url.to_owned();
    tokio::task::spawn_blocking(move || {
        postgres::Client::connect(&url, postgres::NoTls)
            .unwrap()
            .query_one(query, &[])
            .unwrap()
            .get(0)
    })
    .await
    .unwrap()
}
// Recreate the last shipped schema before opening it through the application.
// These migrations depend on a transaction-local search path.
fn seed_v9_scene(db: &mut postgres::Client) -> i64 {
    let mut tx = db.transaction().unwrap();
    let empty: bool = tx
        .query_one(
            "SELECT to_regnamespace('arena_catalog') IS NULL
                AND to_regclass('public.arena_schema_migration') IS NULL",
            &[],
        )
        .unwrap()
        .get(0);
    assert!(empty, "scene upgrade test requires its own empty database");
    tx.batch_execute(
        "CREATE TABLE public.arena_schema_migration (
            version integer PRIMARY KEY, installed_at timestamptz NOT NULL DEFAULT current_timestamp
        )",
    )
    .unwrap();
    let migrations = [
        include_str!("../../arena-storage/migrations/0001_catalog.sql"),
        include_str!("../../arena-storage/migrations/0002_authoring.sql"),
        include_str!("../../arena-storage/migrations/0003_snapshot_retention.sql"),
        include_str!("../../arena-storage/migrations/0004_directory.sql"),
        include_str!("../../arena-storage/migrations/0005_device_product.sql"),
        include_str!("../../arena-storage/migrations/0006_robot_directory.sql"),
        include_str!("../../arena-storage/migrations/0007_device_library_visibility.sql"),
        include_str!("../../arena-storage/migrations/0008_blank_robot.sql"),
        include_str!("../../arena-storage/migrations/0009_scene_physics.sql"),
    ];
    for (index, migration) in migrations.iter().enumerate() {
        tx.batch_execute(migration).unwrap();
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES($1)",
            &[&((index + 1) as i32)],
        )
        .unwrap();
    }
    // Publish actual v9 rows, including the pinned robot revision. No model
    // files, Webots executable or fixture in another test database are needed.
    tx.batch_execute(
        "SET LOCAL search_path=arena_catalog,pg_catalog;
         INSERT INTO robot_library(library_key) VALUES('test');
         INSERT INTO robot(library_id,robot_key) SELECT id,'rig' FROM robot_library;
         INSERT INTO robot_version(robot_id,version) SELECT id,'1.0.0' FROM robot;
         INSERT INTO asset(kind,uri,fingerprint_algorithm,fingerprint) VALUES
           ('model','asset://rig.glb','fnv1a64','0000000000000001'),
           ('proto','asset://rig.proto','fnv1a64','0000000000000002');
         INSERT INTO proto(robot_version_id,proto_key) SELECT id,'default' FROM robot_version;
         INSERT INTO proto_revision(proto_id,revision,display_name,model_asset_id,
                                    prototype_asset_id,program_policy,interface_policy)
           SELECT id,'proto-v9','Rig',(SELECT id FROM asset WHERE kind='model'),
                  (SELECT id FROM asset WHERE kind='proto'),'inherit','inherit' FROM proto;
         UPDATE proto_revision SET state='published';
         UPDATE proto SET head_revision_id=(SELECT id FROM proto_revision);

         INSERT INTO project(project_key) VALUES('upgrade');
         INSERT INTO project_library SELECT p.id,l.id FROM project p CROSS JOIN robot_library l;
         INSERT INTO project_robot_dependency(project_id,alias,robot_version_id)
           SELECT p.id,'rig',v.id FROM project p CROSS JOIN robot_version v;
         INSERT INTO scene(project_id,scene_key) SELECT id,'main' FROM project;
         INSERT INTO scene_revision(scene_id,revision,display_name,ground_friction,ground_rolling_resistance)
           SELECT id,'legacy','main',1.5,0.005 FROM scene;
         INSERT INTO scene_entity(scene_revision_id,entity_key,kind,x_m,y_m,z_m,yaw_rad,position)
           SELECT id,'alpha','robot',-2,1,0.25,-0.5,0 FROM scene_revision
           UNION ALL SELECT id,'box','object',1,2,3,0.2,1 FROM scene_revision;
         INSERT INTO scene_robot(scene_revision_id,entity_key,proto_revision_id,program_selection,
                                 template_key,model_revision)
           SELECT s.id,'alpha',r.id,'inherit','rig','model-v9' FROM scene_revision s CROSS JOIN proto_revision r;
         INSERT INTO scene_object(scene_revision_id,entity_key,geometry,size_x_m,size_y_m,size_z_m,color,mass_kg)
           SELECT id,'box','box',1,2,3,'#aabbcc',3 FROM scene_revision;
         UPDATE scene_revision SET state='published';
         UPDATE scene SET head_revision_id=(SELECT id FROM scene_revision);
         UPDATE project SET active_scene='main',imported=true;",
    )
    .unwrap();
    let version = tx
        .query_one("SELECT id FROM arena_catalog.robot_version", &[])
        .unwrap()
        .get(0);
    tx.commit().unwrap();
    version
}

#[test]
#[ignore = "requires an empty arena_transform_upgrade database via ARENA_MIGRATION_TEST_DATABASE_URL"]
fn scene_transform_columns_round_trip() {
    use arena_storage::{Postgres, authoring::SceneInput};

    let url = std::env::var("ARENA_MIGRATION_TEST_DATABASE_URL").unwrap();
    let config = url.parse::<postgres::Config>().unwrap();
    assert_eq!(config.get_dbname(), Some("arena_transform_upgrade"));
    let mut sql = config.connect(postgres::NoTls).unwrap();
    let version = seed_v9_scene(&mut sql);
    let versions = |sql: &mut postgres::Client| {
        sql.query_one(
            "SELECT array_agg(version ORDER BY version) FROM public.arena_schema_migration",
            &[],
        )
        .unwrap()
        .get::<_, Vec<i32>>(0)
    };
    assert_eq!(versions(&mut sql), (1..=9).collect::<Vec<_>>());
    let legacy = json!({
        "id":"main","world":null,"ground_friction":1.5,"ground_rolling_resistance":0.005,
        "robots":[{"id":"alpha","template":"rig","model_revision":"model-v9","programs":null,
                   "translation_m":[-2.,1.,0.25],"yaw_rad":-0.5}],
        "objects":[{"id":"box","geometry":{"kind":"box","size_m":[1.,2.,3.]},
                    "translation_m":[1.,2.,3.],"yaw_rad":0.2,"color":"#aabbcc","mass_kg":3.}]
    });

    // Only the real connection path may execute 0010. The old document and
    // revision must remain readable from a second connection with no rewrites.
    let writer = Postgres::connect(&url, &[]).unwrap();
    assert_eq!(versions(&mut sql), (1..=10).collect::<Vec<_>>());
    let reader = Postgres::connect(&url, &[]).unwrap();
    let read = |db: &Postgres| db.scene("upgrade", "main").unwrap().unwrap();
    assert_eq!(read(&reader), ("legacy".into(), legacy.clone()));
    let identity_rows = |sql: &mut postgres::Client| {
        sql.query_one(
            "SELECT count(*) FROM arena_catalog.scene_entity e
             JOIN arena_catalog.scene s ON s.head_revision_id=e.scene_revision_id
             WHERE num_nonnulls(roll_rad,pitch_rad,scale_x,scale_y,scale_z)=0",
            &[],
        )
        .unwrap()
        .get::<_, i64>(0)
    };
    assert_eq!(identity_rows(&mut sql), 2);

    let mut edited = legacy;
    edited["robots"][0]["roll_rad"] = json!(-0.125);
    edited["robots"][0]["pitch_rad"] = json!(0.25);
    edited["robots"][0]["scale"] = json!([1.5, 1.5, 1.5]);
    edited["objects"][0]["roll_rad"] = json!(0.3);
    edited["objects"][0]["pitch_rad"] = json!(-0.4);
    edited["objects"][0]["scale"] = json!([0.5, 2., 4.]);
    edited["objects"].as_array_mut().unwrap().push(json!({
        "id":"ball","geometry":{"kind":"sphere","radius_m":0.1},
        "translation_m":[0.,0.,0.],"yaw_rad":0.,"color":"#ffffff","mass_kg":null
    }));
    let mut input = SceneInput {
        project: "upgrade".into(),
        key: "main".into(),
        revision: "edited".into(),
        document: edited.clone(),
        robots: vec![("alpha".into(), version, "default".into(), "proto-v9".into())],
    };
    input.document["objects"][1]["roll_rad"] = json!(0.);
    input.document["objects"][1]["pitch_rad"] = json!(-0.);
    input.document["objects"][1]["scale"] = json!([1., 1., 1.]);
    writer
        .save_scene(input.clone(), Some("legacy".into()))
        .unwrap();
    assert_eq!(read(&reader), ("edited".into(), edited.clone()));
    assert_eq!(identity_rows(&mut sql), 1);

    // Neither stale writers nor invalid robot/object scales can move the head.
    assert!(
        reader
            .save_scene(input.clone(), Some("legacy".into()))
            .is_err()
    );
    for (key, scale) in [("robots", [1., 1., 2.]), ("objects", [0., 1., 1.])] {
        let mut invalid = input.clone();
        invalid.revision = format!("invalid-{key}");
        invalid.document[key][0]["scale"] = json!(scale);
        assert!(reader.save_scene(invalid, Some("edited".into())).is_err());
        assert_eq!(read(&writer), ("edited".into(), edited.clone()));
    }
    drop(reader);
    drop(writer);
    let reopened = Postgres::connect(&url, &[]).unwrap();
    assert_eq!(read(&reopened), ("edited".into(), edited));
    assert_eq!(versions(&mut sql), (1..=10).collect::<Vec<_>>());
}

#[test]
#[ignore = "requires a disposable authoring PostgreSQL database"]
fn damiao_drive_snapshots_round_trip() {
    use arena_runtime::project::{ProjectStore, Save};
    let url = std::env::var("ARENA_TEST_DATABASE_URL").unwrap();
    let f = fixture();
    let mut robot: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("robot.json")).unwrap()).unwrap();
    let protocol = json!({"master_id":17,"dm_queries":true,"mit":true,
        "position_range_rad":12.5,"velocity_range_rad_s":30.0,"timeout_ticks":2000});
    let native = json!({"control_mode":"position_force","servo":{"velocity_kp":2.5}});
    robot["hardware"]["devices"]["joints"] = json!(["wheel", "shoulder", "wrist"]);
    robot["hardware"]["devices"]["motors"] = json!([
        {"name":"drive","model":"DM_J4310","bus":"can0","id":1,"joint":"wheel",
         "direction":-1,"encoder_offset_rad":-0.25,"protocol_config":protocol},
        {"name":"shoulder","model":"DM_J4340","bus":"can0","id":2,"joint":"shoulder",
         "drive":native}
    ]);
    f.write("robot.json", robot.clone());
    let open = || {
        let db = Arc::new(arena_runtime::device_models::database_connect(&url).unwrap());
        let config = arena_config::load(f.root.join("platform.json")).unwrap();
        let store =
            ProjectStore::with_database(&config, &f.root.join("state"), db.clone(), None).unwrap();
        (store, db)
    };
    let (store, db) = open();
    let key = "fixture:unversioned";
    let version = db
        .project_directory("debug")
        .unwrap()
        .dependencies
        .into_iter()
        .find(|d| d.alias == "fixture" && d.version.is_empty())
        .unwrap()
        .version_id;
    let original = db.robot_definition(version).unwrap();
    assert_eq!(
        original["motors"][0],
        json!({
            "name":"drive","model":"DM_J4310","bus":"can0","id":1,"joint":"wheel",
            "feedback":{"master_id":17,"position_range_rad":12.5,"velocity_range_rad_s":30.0},
            "drive":{"control_mode":"mit"}
        })
    );
    assert_eq!(original["motors"][1]["drive"], native);
    let hardware = db.base_hardware(version).unwrap().unwrap();
    assert!(hardware["devices"]["motors"][0].get("drive").is_none());
    assert_eq!(hardware["devices"]["motors"][1]["drive"], native);
    assert!(hardware["devices"]["motors"][1]["protocol_config"].is_null());
    let default = store.variants(key).unwrap().remove(0);
    let mut spec = default.spec;
    assert!(spec.motor_drives.is_empty());
    spec.name = "Position".into();
    let tuning = json!({"control_mode":"position_velocity",
        "servo":{"position_kp":6.0,"velocity_ki":0.5,"acceleration_rad_s2":42.0}});
    spec.motor_drives.insert(
        "drive".into(),
        serde_json::from_value(tuning.clone()).unwrap(),
    );
    let saved = store
        .save_variant(
            key,
            "tuned",
            variants::Save {
                revision: None,
                spec: spec.clone(),
            },
        )
        .unwrap();
    let visual = saved.visual.as_ref().unwrap();
    assert_ne!(saved.prototype, default.prototype);
    assert_ne!(saved.revision, default.revision);
    assert_eq!(visual["model_revision"], saved.revision);
    assert_eq!(visual["geometry_revision"], default.revision);
    assert_eq!(visual["url"], original["visual"]["url"]);
    let mut scene = store.document("debug").unwrap().document;
    let pinned = format!("fixture@tuned@{}", saved.revision);
    scene.id = "pinned".into();
    scene.robots[0].template = pinned.clone();
    scene.robots[0].model_revision = Some(saved.revision.clone());
    store
        .save(
            "pinned",
            Save {
                revision: None,
                document: scene,
            },
        )
        .unwrap();
    spec.motor_drives.insert(
        "drive".into(),
        serde_json::from_value(json!({"control_mode":"velocity"})).unwrap(),
    );
    let updated = store
        .save_variant(
            key,
            "tuned",
            variants::Save {
                revision: Some(saved.revision.clone()),
                spec: spec.clone(),
            },
        )
        .unwrap();
    assert_ne!(updated.revision, saved.revision);
    assert_eq!(
        updated.visual.unwrap()["geometry_revision"],
        default.revision
    );
    spec.component_names
        .insert("motor:drive".into(), "Display name".into());
    let custom_drive = json!({"control_mode":"mit","servo":{"position_kp":3.0}});
    let custom_protocol = json!({"master_id":31,"dm_queries":true,"mit":false});
    spec.entries.insert(
        "component:wrist".into(),
        serde_json::from_value(json!({
            "kind":"component","name":"Wrist","component_type":"motor",
            "motor":{"name":"wrist","model":"DM_J4310","bus":"can1","id":2,"joint":"wrist",
                     "protocol_config":custom_protocol,"drive":custom_drive}
        }))
        .unwrap(),
    );
    spec.interfaces.as_mut().unwrap().components.insert(
        "motor:drive".into(),
        arena_config::Connection {
            interface: "can1".into(),
            address: Some(3),
        },
    );
    let head = store
        .save_variant(
            key,
            "tuned",
            variants::Save {
                revision: Some(updated.revision),
                spec,
            },
        )
        .unwrap();
    assert!(head.visual.unwrap().get("geometry_revision").is_none());
    let mut sql = postgres::Client::connect(&url, postgres::NoTls).unwrap();
    let rows = sql
        .query(
            "SELECT m.motor_name, m.protocol_options, c.parameters->'motor_drive'
             FROM arena_catalog.motor_configuration m
             JOIN arena_catalog.proto_component c USING (proto_revision_id,entry_key)
             JOIN arena_catalog.proto_revision r ON r.id=m.proto_revision_id
             JOIN arena_catalog.proto p ON p.id=r.proto_id
             WHERE p.robot_version_id=$1 AND p.proto_key='tuned' AND r.revision=$2",
            &[&version, &head.revision],
        )
        .unwrap();
    assert_eq!(rows.len(), 3);
    for row in rows {
        let (options, drive) = match row.get::<_, &str>(0) {
            "drive" => (protocol.clone(), json!({"control_mode":"velocity"})),
            "shoulder" => (json!({}), native.clone()),
            "wrist" => (custom_protocol.clone(), custom_drive.clone()),
            name => panic!("unexpected motor {name}"),
        };
        assert_eq!(row.get::<_, Value>(1), options);
        assert_eq!(row.get::<_, Value>(2), drive);
    }
    drop(sql);
    drop(store);
    drop(db);
    // The deployment source may change independently of the frozen base.
    robot["hardware"]["devices"]["motors"][0]["protocol_config"]["mit"] = json!(false);
    robot["hardware"]["devices"]["motors"][1]["drive"] = json!({"control_mode":"velocity"});
    f.write("robot.json", robot);
    let (reopened, db) = open();
    let restored = reopened
        .variants(key)
        .unwrap()
        .into_iter()
        .find(|v| v.id == "tuned")
        .unwrap();
    assert_eq!(json!(restored.spec), json!(head.spec));
    let templates = reopened.workspace().unwrap().templates;
    let base = templates
        .iter()
        .find(|t| t.variant_id == "default")
        .unwrap();
    assert_eq!(json!(base.motors), original["motors"]);
    let current = templates
        .iter()
        .find(|t| t.is_current && t.variant_id == "tuned")
        .unwrap();
    let drive = current.motors.iter().find(|m| m.name == "drive").unwrap();
    assert_eq!(json!(drive.drive), json!({"control_mode":"velocity"}));
    assert_eq!(drive.bus, "can1");
    assert_eq!(drive.id, 3);
    let wrist = current.motors.iter().find(|m| m.name == "wrist").unwrap();
    assert_eq!(json!(wrist.drive), custom_drive);
    assert_eq!(wrist.feedback.master_id, Some(31));
    let previous = templates.iter().find(|t| t.key == pinned).unwrap();
    assert!(!previous.is_current);
    let mut expected = original["motors"][0].clone();
    expected["drive"] = tuning.clone();
    assert_eq!(json!(previous.motors[0]), expected);
    assert_eq!(json!(previous.motors[1].drive), native);
    assert_eq!(
        previous.visual.as_ref().unwrap()["geometry_revision"],
        default.revision
    );
    reopened
        .delete_variant(
            key,
            "tuned",
            variants::Delete {
                revision: head.revision,
            },
        )
        .unwrap();
    let stored = db
        .proto_snapshot(version, "tuned", previous.model_revision.clone())
        .unwrap()
        .unwrap();
    assert_eq!(stored["spec"]["motor_drives"], json!({"drive":tuning}));
    let document = reopened.document("pinned").unwrap().document;
    let loaded = reopened.validate("pinned", &document).unwrap();
    let motors = &loaded.robots[0]
        .definition
        .hardware
        .as_ref()
        .unwrap()
        .devices
        .motors;
    assert_eq!(json!(motors[1].drive), native);
    assert!(motors[1].protocol_config.is_null());
    let motor = &motors[0];
    assert_eq!(json!(motor.drive), tuning);
    assert_eq!(motor.protocol_config, protocol);
    assert_eq!(motor.encoder_offset_rad, -0.25);
    assert_eq!(motor.direction, -1);
    registered_drive_copies(&url);
}

// Use a second project and robot in the same disposable database. Registered
// defaults include their motor bindings and an independent revision hash.
fn registered_drive_copies(url: &str) {
    use arena_runtime::project::ProjectStore;
    let f = fixture();
    let read = |file: &str| -> Value {
        serde_json::from_slice(&std::fs::read(f.root.join(file)).unwrap()).unwrap()
    };
    let mut scene = read("scene.json");
    scene["id"] = json!("registered");
    f.write("scene.json", scene);
    let mut robot = read("robot.json");
    robot["id"] = json!("registered");
    robot["version"] = json!("1.0.7");
    // Deliberately use an order different from PostgreSQL's entry keys.
    robot["hardware"]["devices"]["joints"] = json!(["wheel", "arm"]);
    robot["hardware"]["devices"]["motors"] = json!([
        {"name":"wheel","model":"DJI_M3508","bus":"can1","id":1,"joint":"wheel"},
        {"name":"arm","model":"DM_J4310","bus":"can0","id":1,"joint":"arm",
         "protocol_config":{"master_id":17,"dm_queries":true,"mit":true}}
    ]);
    f.write("robot.json", robot.clone());
    let mut manifest = read("Fixture.editor.json");
    manifest["visual"]["source_sha256"] = json!("a".repeat(64));
    manifest["visual"]["joint_meshes"] = json!({"arm":["BODY"]});
    manifest["component_names"] = json!({"motor:arm":"Drive motor"});
    f.write("Fixture.editor.json", manifest.clone());
    let proto = f.root.join("Fixture.proto");
    let definition = serde_json::from_value(robot.clone()).unwrap();
    let source = variants::base_variant(&proto, &definition).unwrap();
    let registered = variants::registered_variant(&proto, &definition, source.clone()).unwrap();
    let mut legacy_bytes = std::fs::read(&proto).unwrap();
    legacy_bytes.extend(serde_json::to_vec(&registered.spec).unwrap());
    legacy_bytes.extend(serde_json::to_vec(&definition.hardware).unwrap());
    legacy_bytes.extend_from_slice(b"visual-snapshot-revision-v3-electromagnets");
    assert_eq!(registered.revision, fingerprint(&legacy_bytes));
    assert_ne!(registered.revision, source.revision);
    assert_eq!(registered.spec.parts["motor:arm"], ["BODY"]);
    assert!(
        registered
            .visual
            .as_ref()
            .unwrap()
            .get("geometry_revision")
            .is_none()
    );
    let key = "registered:1.0.7";
    let import = json!({"schema_version":1,"project_id":"registered",
        "variants":{(key):[registered]}});
    let db = Arc::new(arena_runtime::device_models::database_connect(url).unwrap());
    let open = |import: Option<&Value>| {
        let config = arena_config::load(f.root.join("platform.json")).unwrap();
        ProjectStore::with_database(&config, &f.root.join("state"), db.clone(), import).unwrap()
    };
    let store = open(Some(&import));
    let default = store.workspace().unwrap().templates.remove(0);
    assert_eq!(default.model_revision.as_ref(), Some(&registered.revision));
    assert_eq!(
        default.visual.unwrap()["geometry_revision"],
        source.revision
    );
    let mut spec = registered.spec.clone();
    spec.name = "Copy".into();
    let mut revision = None;
    for mode in [None, Some("position_velocity"), None] {
        spec.motor_drives.clear();
        if let Some(mode) = mode {
            spec.motor_drives.insert(
                "arm".into(),
                serde_json::from_value(json!({"control_mode":mode})).unwrap(),
            );
        }
        let copy = store
            .save_variant(
                key,
                "copy",
                variants::Save {
                    revision,
                    spec: spec.clone(),
                },
            )
            .unwrap();
        let visual = copy.visual.unwrap();
        assert_eq!(visual["geometry_revision"], source.revision);
        assert_eq!(visual["source_sha256"], manifest["visual"]["source_sha256"]);
        assert_eq!(visual["model_revision"], copy.revision);
        revision = Some(copy.revision);
    }
    spec.interfaces
        .as_mut()
        .unwrap()
        .components
        .get_mut("motor:arm")
        .unwrap()
        .address = Some(3);
    let edited = store
        .save_variant(key, "copy", variants::Save { revision, spec })
        .unwrap();
    assert!(edited.visual.unwrap().get("geometry_revision").is_none());
    drop(store);
    // The address is absent from the mesh fingerprint. It must still match
    // the frozen hardware before the server may endorse registered geometry.
    robot["hardware"]["devices"]["motors"][1]["protocol_config"]["master_id"] = json!(19);
    f.write("robot.json", robot);
    let reopened = open(None);
    let default = reopened.workspace().unwrap().templates.remove(0);
    assert!(default.visual.unwrap().get("geometry_revision").is_none());
}

// 整条作者配置链读写关系表；停止读旧索引，跨连接冲突、历史引用及加载配置保持。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a disposable authoring PostgreSQL database"]
async fn authoring_relations_are_the_source_of_truth() {
    let url = std::env::var("ARENA_TEST_DATABASE_URL").unwrap();
    let f = fixture();
    let o = operations(&f, &url).await;
    let (root, server) = serve(o.clone()).await;
    let c = reqwest::Client::new();
    let key = "fixture:unversioned";
    let variants_url = format!("{root}/definitions/{key}/variants");
    let originals = get(&c, &variants_url).await;
    let values = originals
        .as_array()
        .or_else(|| originals["variants"].as_array())
        .unwrap();
    let mut spec: variants::Spec = serde_json::from_value(values[0]["spec"].clone()).unwrap();
    spec.name = "Database robot".into();
    spec.colors.insert("chassis".into(), "#9933ff".into());
    spec.motors.insert("drive".into(), "DJI_M2006".into());
    spec.component_names
        .insert("motor:drive".into(), "Drive label".into());
    spec.parts.insert("motor:drive".into(), vec!["BODY".into()]);
    spec.parts
        .insert("component:camera".into(), vec!["BODY".into()]);
    spec.parts.insert("appearance:trim".into(), vec![]);
    spec.mesh_colors.insert("BODY".into(), "#112233".into());
    spec.entries.insert("component:camera".into(),serde_json::from_value(json!({"kind":"component","name":"Camera","component_type":"camera","model":"test-camera","description":"round-trip configuration","camera":{"enabled":false,"mount":{},"width":640,"height":480,"fps":30,"fov_deg":90}})).unwrap());
    spec.entries.insert(
        "appearance:trim".into(),
        serde_json::from_value(
            json!({"kind":"appearance","name":"Trim","component_type":"custom"}),
        )
        .unwrap(),
    );
    spec.entries.insert("component:aux".into(),serde_json::from_value(json!({"kind":"component","name":"Aux motor","component_type":"motor","motor":{"name":"aux","model":"DJI_M2006","bus":"can1","id":2,"joint":"wheel"}})).unwrap());
    let mut z = arena_devices::builtin_models()[0].clone();
    z.name = "Proto_Zulu".into();
    let mut a = z.clone();
    a.name = "Proto_Alpha".into();
    spec.device_models = vec![z, a];
    let interfaces = spec.interfaces.as_mut().unwrap();
    interfaces.network.push(
        serde_json::from_value(
            json!({"name":"vision","protocol":"udp","address":"127.0.0.1","port":19090}),
        )
        .unwrap(),
    );
    interfaces.components.insert(
        "component:camera".into(),
        arena_config::Connection {
            interface: "vision".into(),
            address: None,
        },
    );
    interfaces
        .programs
        .insert("observer".into(), vec!["vision".into()]);
    interfaces.components.insert(
        "motor:aux".into(),
        arena_config::Connection {
            interface: "can1".into(),
            address: None,
        },
    );
    let programs = get(&c, &format!("{root}/definitions/{key}/programs")).await;
    let mut program = programs["programs"][0].clone();
    program["interfaces"] = json!(["vision"]);
    let vision=serde_json::from_value(json!({"id":"vision","purpose":"vision","execution":{"kind":"docker_image","image":"alpine:3.21"},"command":["/bin/true"],"interfaces":["vision"],"depends_on":["observer"],"critical":false,"startup_timeout_ms":1000})).unwrap();
    spec.programs = Some(vec![serde_json::from_value(program).unwrap(), vision]);
    let first = put(
        &c,
        &format!("{variants_url}/db"),
        json!({"revision":null,"spec":spec}),
    )
    .await;
    let list = get(&c, &variants_url).await;
    let values = list
        .as_array()
        .or_else(|| list["variants"].as_array())
        .unwrap();
    let saved = values.iter().find(|v| v["id"] == "db").unwrap();
    assert_eq!(
        serde_json::to_value(
            serde_json::from_value::<variants::Spec>(saved["spec"].clone()).unwrap()
        )
        .unwrap(),
        serde_json::to_value(&spec).unwrap()
    );
    assert_eq!(sql(&url,"SELECT count(*) FROM arena_catalog.motor_configuration m JOIN arena_catalog.proto_revision r ON r.id=m.proto_revision_id JOIN arena_catalog.proto p ON p.id=r.proto_id WHERE p.proto_key='db' AND m.model_name='DJI_M2006' AND m.entry_key='motor:drive'").await,1);
    assert!(
        sql(
            &url,
            "SELECT count(*) FROM arena_catalog.entry_mesh_binding"
        )
        .await
            > 0
    );
    assert!(sql(&url,"SELECT count(*) FROM arena_catalog.component_interface_binding WHERE interface_kind='network'").await>0);
    let workspace = get(&c, &format!("{root}/project")).await;
    let template = workspace["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["variant_id"] == "db")
        .unwrap();
    let original_scene = get(&c, &format!("{root}/project/scenes/debug")).await;
    let mut scene = original_scene["document"].clone();
    scene["id"] = json!("db-scene");
    scene["robots"][0]["template"] = template["key"].clone();
    scene["robots"][0]["model_revision"] = first["revision"].clone();
    scene["robots"][0]["translation_m"] = json!([1.0, 2.0, 0.1]);
    scene["robots"][0]["roll_rad"] = json!(-0.125);
    scene["robots"][0]["pitch_rad"] = json!(0.25);
    scene["robots"][0]["scale"] = json!([1.5, 1.5, 1.5]);
    scene["robots"][0]["programs"] = json!(["observer"]);
    scene["robots"][1]["programs"] = Value::Null;
    scene["objects"] = json!([{"id":"box","geometry":{"kind":"box","size_m":[1.0,2.0,0.5]},"translation_m":[3.0,0.0,0.0],"yaw_rad":0.2,"color":"#aabbcc","mass_kg":3.0}]);
    scene["objects"][0]["roll_rad"] = json!(0.3);
    scene["objects"][0]["pitch_rad"] = json!(-0.4);
    scene["objects"][0]["scale"] = json!([0.5, 2.0, 4.0]);
    let saved_scene = put(
        &c,
        &format!("{root}/project/scenes/db-scene"),
        json!({"revision":null,"document":scene}),
    )
    .await;
    assert_eq!(saved_scene["document"], scene);
    // Usage comes from the frozen component/model FK and the current saved scene's exact PROTO revision.
    let details = get(&c, &format!("{root}/device-models/DJI_M2006/details")).await;
    let usage = details["usage"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["proto_id"] == "db" && row["component"] == "motor:drive")
        .unwrap();
    assert_eq!(usage["proto_revision"], first["revision"]);
    assert_eq!(usage["is_current_proto"], true);
    assert!(!usage["model_revision"].as_str().unwrap().is_empty());
    assert!(
        usage["scenes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["scene"] == "db-scene" && s["instance"] == scene["robots"][0]["id"])
    );

    let mut second = spec.clone();
    second.name = "Updated".into();
    let second = put(
        &c,
        &format!("{variants_url}/db"),
        json!({"revision":first["revision"],"spec":second}),
    )
    .await;
    assert_eq!(
        c.put(format!("{variants_url}/db"))
            .json(&json!({"revision":first["revision"],"spec":spec}))
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    // A second edit replaces an unreferenced head immediately, without accumulating revisions.
    let mut third = second["spec"].clone();
    third["name"] = json!("Updated again");
    let second = put(
        &c,
        &format!("{variants_url}/db"),
        json!({"revision":second["revision"],"spec":third}),
    )
    .await;
    // Legacy metadata is deliberately corrupted after migration: PostgreSQL remains authoritative.
    let index = f.root.join(format!(
        "Fixture.{}.variants.json",
        fingerprint(key.as_bytes())
    ));
    std::fs::write(index, b"not json").unwrap();
    let mut changed_source: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("robot.json")).unwrap()).unwrap();
    changed_source["hardware"]["devices"]["motors"][0]["model"] = json!("DJI_M2006");
    changed_source["hardware"]["devices"]["motors"][0]["ratio"] = json!(9.0);
    changed_source["hardware"]["electromagnets"] = json!([]);
    f.write("robot.json", changed_source);
    server.abort();
    let restarted = operations(&f, &url).await;
    assert_eq!(
        serde_json::to_value(restarted.scene_document("db-scene").unwrap().document).unwrap(),
        scene
    );
    let old = restarted
        .workspace()
        .unwrap()
        .templates
        .into_iter()
        .find(|t| t.variant_id == "db" && t.model_revision.as_deref() == first["revision"].as_str())
        .unwrap();
    assert!(!old.is_current);
    restarted.load_scene("db-scene").unwrap();
    assert_eq!(restarted.status().scene.id, "db-scene");
    assert_eq!(restarted.status().scene.robots.len(), 2);
    assert_eq!(
        restarted
            .variants(key)
            .unwrap()
            .into_iter()
            .find(|v| v.id == "db")
            .unwrap()
            .revision,
        second["revision"].as_str().unwrap()
    );
    restarted
        .delete_variant(
            key,
            "db",
            variants::Delete {
                revision: second["revision"].as_str().unwrap().into(),
            },
        )
        .unwrap();
    restarted.load_scene("db-scene").unwrap(); // deleted catalog head must not invalidate the pinned old snapshot.
    // Version program edits persist independently while explicitly pinned PROTO programs remain unchanged.
    let mut empty = programs["programs"].as_array().unwrap().clone();
    empty[0]["startup_timeout_ms"] = json!(4321);
    let request = arena_runtime::programs::Save {
        revision: programs["revision"].as_str().unwrap().into(),
        programs: empty
            .into_iter()
            .map(|v| serde_json::from_value(v).unwrap())
            .collect(),
    };
    let saved = restarted.save_programs(key, request).unwrap();
    assert_eq!(saved.programs[0].startup_timeout_ms, 4321);
    let again = operations(&f, &url).await;
    assert_eq!(again.programs(key).unwrap().revision, saved.revision);
    assert!(again.variants(key).unwrap().iter().all(|v| v.id != "db"));
    again.load_scene("db-scene").unwrap();
    assert_eq!(
        sql(&url, "SELECT count(*) FROM arena_catalog.scene_object").await,
        1
    );
    assert!(
        sql(
            &url,
            "SELECT count(*) FROM arena_catalog.proto_revision WHERE state='published'"
        )
        .await
            >= 3
    );
    let load_config = arena_config::load(f.root.join("platform.json")).unwrap();
    let database_url = url.clone();
    let database = tokio::task::spawn_blocking(move || {
        Arc::new(arena_runtime::device_models::database_connect(&database_url).unwrap())
    })
    .await
    .unwrap();
    let store = arena_runtime::project::ProjectStore::with_database(
        &load_config,
        &f.root.join("state"),
        database,
        None,
    )
    .unwrap();
    let loaded = store
        .validate(
            "db-scene",
            &again.scene_document("db-scene").unwrap().document,
        )
        .unwrap();
    // 电磁铁随共享PROTO快照恢复，源文件改动不能丢失隔离CAN映射。
    let magnets = &loaded.robots[0]
        .definition
        .hardware
        .as_ref()
        .unwrap()
        .electromagnets;
    assert_eq!(magnets.len(), 1);
    assert_eq!(magnets[0].command_id, 0x300);
    assert_eq!(magnets[0].bus, "can0");
    assert_eq!(
        loaded.robots[0]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .model,
        "DJI_M2006"
    );
    assert_eq!(
        loaded.robots[1]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .model,
        "DJI_M3508"
    );
    assert_eq!(
        loaded.robots[1]
            .definition
            .hardware
            .as_ref()
            .unwrap()
            .devices
            .motors[0]
            .ratio,
        1.0
    );
    assert_eq!(loaded.scene.robots[0].translation_m, [1.0, 2.0, 0.1]);
    assert_eq!(loaded.scene.robots[0].roll_rad, -0.125);
    assert_eq!(loaded.scene.robots[0].pitch_rad, 0.25);
    assert_eq!(loaded.scene.robots[0].scale, [1.5; 3]);
    assert_eq!(loaded.scene.robots[1].scale, [1.; 3]);
    assert_eq!(loaded.scene.objects[0].scale, [0.5, 2., 4.]);
    // Only current heads and saved scene references retain snapshots. Deleted unused heads disappear.
    assert_eq!(sql(&url, "SELECT count(*) FROM arena_catalog.proto_revision r WHERE NOT EXISTS(SELECT 1 FROM arena_catalog.proto p WHERE p.head_revision_id=r.id) AND NOT EXISTS(SELECT 1 FROM arena_catalog.scene_robot s WHERE s.proto_revision_id=r.id)").await, 0);
    assert_eq!(sql(&url, "SELECT count(*) FROM arena_catalog.proto_revision r JOIN arena_catalog.proto p ON p.id=r.proto_id WHERE p.proto_key='db'").await, 1);
    let mut edited = again.scene_document("db-scene").unwrap();
    edited.document.robots.remove(0);
    again
        .save_scene(
            "db-scene",
            arena_runtime::project::Save {
                revision: Some(edited.revision),
                document: edited.document,
            },
        )
        .unwrap();
    assert_eq!(sql(&url, "SELECT count(*) FROM arena_catalog.proto_revision r JOIN arena_catalog.proto p ON p.id=r.proto_id WHERE p.proto_key='db'").await, 0);
    assert_eq!(sql(&url, "SELECT count(*) FROM arena_catalog.scene_revision r JOIN arena_catalog.scene s ON s.id=r.scene_id WHERE s.scene_key='db-scene'").await, 1);
    assert!(
        !f.root.join("state/editor").exists(),
        "database mode must not write editor JSON"
    );
}

// 目录从SQL恢复：未实例化版本和多个别名不丢失，移除旧清单后仍可启动并加载场景。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a separate disposable directory PostgreSQL database"]
async fn database_directory_owns_project_and_versions() {
    let url = std::env::var("ARENA_TEST_DATABASE_URL").unwrap();
    let f = fixture();
    let mut robot: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("robot.json")).unwrap()).unwrap();
    robot["read_only_mounts"][0]["source"] = json!("assets");
    robot["version"] = json!("1.0.0");
    f.write("robot.json", robot.clone());
    robot["version"] = json!("1.0.1");
    f.write("unused.json", robot);
    f.write("library.json",json!({"config_version":1,"id":"test-library","robots":[{"robot":"fixture","version":"1.0.0","definition":"robot.json"},{"robot":"fixture","version":"1.0.1","definition":"unused.json"}]}));
    f.write("project.json",json!({"config_version":1,"id":"directory-check","active_scene":"ordinary","scenes":{"ordinary":"scene.json"},"robots":{"main":{"library":"test-library","robot":"fixture","version":"1.0.0"},"twin":{"library":"test-library","robot":"fixture","version":"1.0.0"},"unused":{"library":"test-library","robot":"fixture","version":"1.0.1"}}}));
    let mut scene: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("scene.json")).unwrap()).unwrap();
    scene["robots"] = json!([{"id":"robot-0","robot":"main"}]);
    f.write("scene.json", scene);
    f.write("platform.json",json!({"config_version":1,"manager_bind":"127.0.0.1:0","project":"project.json","libraries":{"test-library":"library.json"},"webots":{"executable":"/usr/bin/true","controller":"/usr/bin/true"}}));
    let mut extra: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("unused.json")).unwrap()).unwrap();
    extra["version"] = json!("1.0.2");
    f.write("library-only.json", extra);
    let mut library: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("library.json")).unwrap()).unwrap();
    library["robots"]
        .as_array_mut()
        .unwrap()
        .push(json!({"robot":"fixture","version":"1.0.2","definition":"library-only.json"}));
    f.write("library.json", library);
    f.write(
        "empty-library.json",
        json!({"config_version":1,"id":"empty-library","robots":[]}),
    );
    let mut host: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("platform.json")).unwrap()).unwrap();
    host["libraries"]["empty-library"] = json!("empty-library.json");
    f.write("platform.json", host);
    let original = operations(&f, &url).await;
    assert_eq!(original.workspace().unwrap().templates.len(), 3);
    let expected = serde_json::to_value(original.scene_document("ordinary").unwrap()).unwrap();
    let directory = original.directory().unwrap();
    assert_eq!(directory["robot_versions"].as_array().unwrap().len(), 3);
    assert_eq!(directory["dependencies"].as_array().unwrap().len(), 3);
    assert_eq!(directory["libraries"].as_array().unwrap().len(), 2);
    assert_eq!(directory["project_libraries"].as_array().unwrap().len(), 2);
    assert_eq!(directory["projects"][0]["active_scene"], "ordinary");
    // Host bindings retain execution definitions and resources, not the project/library/scene directory.
    f.write("database.json",json!({"config_version":1,"manager_bind":"127.0.0.1:0","require_database":true,"catalog":{"project":"directory-check","robots":{"test-library/fixture:1.0.0":"robot.json","test-library/fixture:1.0.1":"unused.json","test-library/fixture:1.0.2":"library-only.json"},"worlds":{"ordinary":"World.wbt"}},"webots":{"executable":"/usr/bin/true","controller":"/usr/bin/true"}}));
    let mut deployment: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("database.json")).unwrap()).unwrap();
    deployment["catalog"]["environment"] =
        json!({"ordinary":{"robot-0":{"observer":{"DIRECTORY_TEST":"host-only"}}}});
    f.write("database.json", deployment);
    // The database chooses the startup scene; invalid legacy public hardware cannot override it.
    let mut alternate: arena_runtime::project::Document =
        serde_json::from_value(expected["document"].clone()).unwrap();
    alternate.id = "database-active".into();
    alternate.ground_friction = Some(2.5);
    alternate.ground_rolling_resistance = Some(0.3);
    original
        .save_scene(
            "alternate",
            arena_runtime::project::Save {
                revision: None,
                document: alternate,
            },
        )
        .unwrap();
    let saved_physics = original.scene_document("alternate").unwrap().document;
    assert_eq!(saved_physics.ground_friction, Some(2.5));
    assert_eq!(saved_physics.ground_rolling_resistance, Some(0.3));
    assert_eq!(sql(&url,"WITH changed AS (UPDATE arena_catalog.project SET active_scene='alternate' WHERE project_key='directory-check' RETURNING id) SELECT count(*) FROM changed").await,1);
    let directory = original.directory().unwrap();
    let mut legacy: Value =
        serde_json::from_slice(&std::fs::read(f.root.join("robot.json")).unwrap()).unwrap();
    legacy["hardware"]["devices"]["motors"][0]["model"] = json!("missing-old-model");
    legacy["can_buses"] = json!(["obsolete"]);
    f.write("robot.json", legacy);
    for file in [
        "project.json",
        "library.json",
        "empty-library.json",
        "scene.json",
    ] {
        std::fs::remove_file(f.root.join(file)).unwrap();
    }
    let root = f.root.clone();
    let database_url = url.clone();
    let reopened = tokio::task::spawn_blocking(move || {
        let db = Arc::new(arena_runtime::device_models::database_connect(&database_url).unwrap());
        let (source, platform) = arena_config::load_platform(root.join("database.json")).unwrap();
        let store = arena_runtime::project::ProjectStore::open_database(
            &source,
            platform,
            &root.join("state"),
            db.clone(),
        )
        .unwrap();
        let document = store.document("ordinary").unwrap();
        let loaded = store.validate("ordinary", &document.document).unwrap();
        assert_eq!(
            loaded.robots[0].definition.programs[0]
                .environment
                .get("DIRECTORY_TEST")
                .map(String::as_str),
            Some("host-only")
        );
        Operations::open(
            &root.join("database.json"),
            arena_robot_runtime::Options {
                state_directory: root.join("state"),
                worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
                log_filter: "info".into(),
                log_json: false,
            },
            Some(db),
            None,
        )
        .unwrap()
    })
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(reopened.scene_document("ordinary").unwrap()).unwrap(),
        expected
    );
    assert_eq!(reopened.workspace().unwrap().loaded_scene, "alternate");
    assert_eq!(reopened.status().scene.id, "database-active");
    assert_eq!(reopened.workspace().unwrap().templates.len(), 4);
    assert_eq!(reopened.catalog().unwrap().robots.len(), 3);
    reopened.load_scene("ordinary").unwrap();
    let (endpoint, server) = serve(reopened.clone()).await;
    let public = get(&reqwest::Client::new(), &format!("{endpoint}/directory")).await;
    assert_eq!(public, directory);
    assert!(
        !serde_json::to_string(&public)
            .unwrap()
            .contains("robot.json")
    );
    assert!(!reopened.status().scene.physics_running);
    // Robot-library CRUD is a distinct identity, survives reopen, and shares immutable resources.
    let client = reqwest::Client::new();
    let resources = sql(&url, "SELECT count(*) FROM arena_catalog.asset").await;
    let created = put_robot(&client, &endpoint, "LibraryRobot", "fixture:1.0.0").await;
    assert_eq!(created["key"], "LibraryRobot:1.0.0");
    assert_eq!(reopened.catalog().unwrap().robots.len(), 4);
    assert_eq!(
        sql(&url, "SELECT count(*) FROM arena_catalog.asset").await,
        resources
    );
    let copied = get(
        &client,
        &format!("{endpoint}/definitions/LibraryRobot:1.0.0/variants"),
    )
    .await;
    let source = get(
        &client,
        &format!("{endpoint}/definitions/fixture:1.0.0/variants"),
    )
    .await;
    assert_eq!(copied, source);
    assert_eq!(
        client
            .post(format!("{endpoint}/robots"))
            .json(&json!({"name":"LibraryRobot","version":"1.0.0","source":"fixture:1.0.0"}))
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    let usage = get(
        &client,
        &format!("{endpoint}/robots/LibraryRobot:1.0.0/usage"),
    )
    .await;
    assert_eq!(usage["scenes"], json!([]));
    assert_eq!(usage["loaded"], false);
    let mut clone_scene = expected["document"].clone();
    clone_scene["id"] = json!("clone-scene");
    clone_scene["robots"][0]["template"] = json!(
        reopened
            .workspace()
            .unwrap()
            .templates
            .into_iter()
            .find(|t| t.definition_id == "LibraryRobot")
            .unwrap()
            .key
    );
    clone_scene["robots"][0]["model_revision"] = usage["revision"].clone();
    let clone_saved = put(
        &client,
        &format!("{endpoint}/project/scenes/clone-scene"),
        json!({"revision":null,"document":clone_scene}),
    )
    .await;
    assert_eq!(
        client
            .delete(format!("{endpoint}/robots/LibraryRobot:1.0.0"))
            .json(&json!({"revision":usage["revision"]}))
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    reopened.load_scene("clone-scene").unwrap();
    assert_eq!(
        reopened.status().scene.robots[0].definition_id,
        "LibraryRobot"
    );
    reopened.load_scene("ordinary").unwrap();
    clone_scene["robots"] = json!([]);
    put(
        &client,
        &format!("{endpoint}/project/scenes/clone-scene"),
        json!({"revision":clone_saved["revision"],"document":clone_scene}),
    )
    .await;
    assert_eq!(
        client
            .delete(format!("{endpoint}/robots/LibraryRobot:1.0.0"))
            .json(&json!({"revision":"stale"}))
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    assert_eq!(
        client
            .delete(format!("{endpoint}/robots/LibraryRobot:1.0.0"))
            .json(&json!({"revision":usage["revision"]}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(reopened.catalog().unwrap().robots.len(), 3);
    // Reopening resolves the new source binding and preserves soft deletion without host JSON edits.
    put_robot(&client, &endpoint, "ReopenedRobot", "fixture:1.0.0").await;
    let choices = get(&client, &format!("{endpoint}/robot-models")).await;
    let model="infantry/model/Infantry.proto";
    assert!(choices.as_array().unwrap().iter().any(|c|c["id"]==model && c["drives"]==10));
    let result=client.post(format!("{endpoint}/robots"))
        .json(&json!({"name":"ModelDraft","version":"1.0.0","model":model}))
        .send().await.unwrap();
    assert_eq!(result.status(),200,"{}",result.text().await.unwrap());
    let draft=reopened.catalog().unwrap().robots.into_iter().find(|r|r.definition_id=="ModelDraft").unwrap();
    assert_eq!(draft.joints.len(),10);
    assert!(draft.motors.is_empty() && draft.programs.is_empty());
    let plans=reopened.variants("ModelDraft:1.0.0").unwrap();
    assert!(plans.iter().any(|v|v.id=="assembly" && v.visual.is_some()));
    // CAD fixture uses an isolated model root so it cannot register test data in the user's library.
    if std::env::var_os("ARENA_TEST_CAD").is_some() {
        let mesh = "solid part\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 100 0 0\nvertex 0 200 0\nendloop\nendfacet\nendsolid part\n";
        let uploaded=client.post(format!("{endpoint}/robot-models/upload/stl/mm"))
            .body(mesh).send().await.unwrap().json::<Value>().await.unwrap();
        assert_eq!(uploaded["visual"]["triangles"],1,"{uploaded}");
        let result=client.post(format!("{endpoint}/robots"))
            .json(&json!({"name":"CadDraft","version":"1.0.0","model":uploaded["id"]}))
            .send().await.unwrap();
        assert_eq!(result.status(),200,"{}",result.text().await.unwrap());
        let plans=reopened.variants("CadDraft:1.0.0").unwrap();
        let plan=plans.iter().find(|v|v.id=="assembly").unwrap();
        let mut spec=serde_json::to_value(&plan.spec).unwrap();
        spec["colors"]["Part_1"]=json!("#123456");
        put(&client,&format!("{endpoint}/definitions/CadDraft:1.0.0/variants/assembly"),
            json!({"revision":plan.revision,"spec":spec})).await;
    }
    // Blank robots contain no inherited hardware/resources and survive SQL-only reopen.
    let response = client
        .post(format!("{endpoint}/robots"))
        .json(&json!({"name":"BlankRobot","version":"1.0.0"}))
        .send()
        .await
        .unwrap();
    let status = response.status();
    let body = response.json::<Value>().await.unwrap();
    assert_eq!(status, 200, "{body}");
    let blank = reopened
        .catalog()
        .unwrap()
        .robots
        .into_iter()
        .find(|r| r.definition_id == "BlankRobot")
        .unwrap();
    assert!(
        blank.motors.is_empty()
            && blank.programs.is_empty()
            && blank.can_buses.is_empty()
            && blank.serial_ports.is_empty()
            && blank.visual.is_none()
    );
    assert!(blank.joints.is_empty() && blank.camera_mounts.is_empty());
    assert!(
        !reopened
            .workspace()
            .unwrap()
            .templates
            .iter()
            .any(|t| t.definition_id == "BlankRobot")
    );
    let variants = reopened.variants("BlankRobot:1.0.0").unwrap();
    assert_eq!(variants.len(), 1);
    assert!(variants[0].spec.entries.is_empty());
    assert!(variants[0].visual.is_none());
    let editable=put(&client,&format!("{endpoint}/definitions/BlankRobot:1.0.0/variants/custom"),json!({"revision":null,"spec":{"name":"Custom empty","colors":{},"motors":{},"entries":{"component:custom":{"kind":"component","component_type":"custom","name":"New component"}}}})).await;
    assert!(editable["visual"].is_null());
    put_robot(&client, &endpoint, "BlankCopy", "BlankRobot:1.0.0").await;
    let root = f.root.clone();
    let database_url = url.clone();
    let again = tokio::task::spawn_blocking(move || {
        Operations::open(
            &root.join("database.json"),
            arena_robot_runtime::Options {
                state_directory: root.join("state"),
                worker_binary: PathBuf::from(env!("CARGO_BIN_EXE_arena-runtime")),
                log_filter: "info".into(),
                log_json: false,
            },
            Some(Arc::new(
                arena_runtime::device_models::database_connect(&database_url).unwrap(),
            )),
            None,
        )
        .unwrap()
    })
    .await
    .unwrap();
    assert!(
        again
            .catalog()
            .unwrap()
            .robots
            .iter()
            .any(|r| r.definition_id == "ReopenedRobot")
    );
    assert!(
        !again
            .catalog()
            .unwrap()
            .robots
            .iter()
            .any(|r| r.definition_id == "LibraryRobot")
    );
    assert!(!again.variants("ReopenedRobot:1.0.0").unwrap().is_empty());
    if std::env::var_os("ARENA_TEST_CAD").is_some(){
        let plans=again.variants("CadDraft:1.0.0").unwrap();
        let plan=plans.iter().find(|v|v.id=="assembly").unwrap();
        assert_eq!(plan.spec.colors["Part_1"],"#123456");
        assert_eq!(plan.visual.as_ref().unwrap()["cad_format"],"stl");
    }
    for name in ["BlankRobot", "BlankCopy"] {
        let blank = again
            .catalog()
            .unwrap()
            .robots
            .into_iter()
            .find(|r| r.definition_id == name)
            .unwrap();
        assert!(blank.motors.is_empty() && blank.programs.is_empty() && blank.visual.is_none());
        assert!(
            !again
                .workspace()
                .unwrap()
                .templates
                .iter()
                .any(|t| t.definition_id == name)
        );
    }
    assert!(!again.status().scene.physics_running);
    // Global resources remain identical in a project without robot-library links.
    let database_url = url.clone();
    let mut shared_document =
        serde_json::to_value(again.scene_document("ordinary").unwrap().document).unwrap();
    shared_document["id"] = json!("shared-empty");
    shared_document["robots"] = json!([]);
    tokio::task::spawn_blocking(move || {
        let db = arena_runtime::device_models::database_connect(&database_url).unwrap();
        db.register_project_library("shared-check", None).unwrap();
        db.save_scene(
            arena_storage::authoring::SceneInput {
                project: "shared-check".into(),
                key: "ordinary".into(),
                revision: "empty-shared-project".into(),
                document: shared_document,
                robots: vec![],
            },
            None,
        )
        .unwrap();
        db.set_initial_scene("shared-check", "ordinary").unwrap();
        db.finish_import("shared-check").unwrap();
    })
    .await
    .unwrap();
    let original_scene = serde_json::to_value(again.scene_document("ordinary").unwrap()).unwrap();
    let robot_keys = |o: &Operations| {
        let mut keys = o
            .catalog()
            .unwrap()
            .robots
            .iter()
            .map(|r| (r.definition_id.clone(), r.version.clone()))
            .collect::<Vec<_>>();
        keys.sort();
        keys
    };
    let shared_keys = robot_keys(&again);
    let proto_before =
        serde_json::to_value(again.variants("ReopenedRobot:1.0.0").unwrap()).unwrap();
    again.select_project("shared-check").unwrap();
    assert_eq!(robot_keys(&again), shared_keys);
    assert_eq!(
        serde_json::to_value(again.variants("ReopenedRobot:1.0.0").unwrap()).unwrap(),
        proto_before
    );
    let template = again
        .workspace()
        .unwrap()
        .templates
        .into_iter()
        .find(|t| t.definition_id == "ReopenedRobot")
        .unwrap();
    let mut document = again.scene_document("ordinary").unwrap().document;
    document.robots.push(serde_json::from_value(json!({"id":"shared-instance","template":template.key,"model_revision":template.model_revision,"translation_m":[0,0,0],"yaw_rad":0,"programs":null})).unwrap());
    again.validate_scene("ordinary", document).unwrap();
    again
        .create_robot(arena_runtime::project::robot_directory::Create {
            model: None,
            name: "CreatedAcrossProjects".into(),
            version: "1.0.0".into(),
            source: None,
        })
        .unwrap();
    let mut shared_spec = again.variants("ReopenedRobot:1.0.0").unwrap()[0]
        .spec
        .clone();
    shared_spec.name = "Shared across projects".into();
    let edited_proto = again
        .save_variant(
            "ReopenedRobot:1.0.0",
            "shared-edit",
            variants::Save {
                revision: None,
                spec: shared_spec,
            },
        )
        .unwrap();
    again
        .create_robot(arena_runtime::project::robot_directory::Create {
            model: None,
            name: "CopiedAcrossProjects".into(),
            version: "1.0.0".into(),
            source: Some("ReopenedRobot:1.0.0".into()),
        })
        .unwrap();
    again.select_project("directory-check").unwrap();
    assert!(
        again
            .catalog()
            .unwrap()
            .robots
            .iter()
            .any(|r| r.definition_id == "CreatedAcrossProjects")
    );
    assert!(
        again
            .catalog()
            .unwrap()
            .robots
            .iter()
            .any(|r| r.definition_id == "CopiedAcrossProjects")
    );
    assert_eq!(
        again
            .variants("ReopenedRobot:1.0.0")
            .unwrap()
            .into_iter()
            .find(|v| v.id == "shared-edit")
            .unwrap()
            .revision,
        edited_proto.revision
    );
    assert_eq!(
        serde_json::to_value(again.scene_document("ordinary").unwrap()).unwrap(),
        original_scene
    );
    // Removing an unused older version must not rename the remaining scene template.
    for version in ["1.0.0", "2.0.0"] {
        again
            .create_robot(arena_runtime::project::robot_directory::Create {
            model: None,
                name: "StableShared".into(),
                version: version.into(),
                source: Some("ReopenedRobot:1.0.0".into()),
            })
            .unwrap();
    }
    let template = again
        .workspace()
        .unwrap()
        .templates
        .into_iter()
        .find(|t| t.definition_id == "StableShared" && t.version.as_deref() == Some("2.0.0"))
        .unwrap()
        .key;
    let revision = again.robot_usage("StableShared:1.0.0").unwrap()["revision"]
        .as_str()
        .unwrap()
        .to_owned();
    again
        .delete_robot(
            "StableShared:1.0.0",
            arena_runtime::project::robot_directory::Delete { revision },
        )
        .unwrap();
    assert_eq!(
        again
            .workspace()
            .unwrap()
            .templates
            .into_iter()
            .find(|t| t.definition_id == "StableShared")
            .unwrap()
            .key,
        template
    );
    server.abort();
}

async fn put_robot(client: &reqwest::Client, root: &str, name: &str, source: &str) -> Value {
    let response = client
        .post(format!("{root}/robots"))
        .json(&json!({"name":name,"version":"1.0.0","source":source}))
        .send()
        .await
        .unwrap();
    let status = response.status();
    let value = response.json::<Value>().await.unwrap();
    assert_eq!(status, 200, "{value}");
    value
}
