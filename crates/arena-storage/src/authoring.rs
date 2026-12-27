//! Relational authoring aggregates. JSON values are transport DTOs, decomposed into typed rows.
use crate::{Postgres, StorageError, write_lock};
use anyhow::{Context, Result, ensure};
use postgres::{Row, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// The catalog and each frozen PROTO template share the same public motor
/// projection. Never serialize a MotorSpec here: it also carries calibration
/// records and private driver options.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Motor {
    pub name: String,
    pub model: String,
    pub bus: String,
    pub id: u32,
    pub joint: String,
    #[serde(default)]
    pub feedback: FeedbackOptions,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drive: Option<arena_devices::DriveSettings>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct FeedbackOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub master_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_range_rad: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub velocity_range_rad_s: Option<f32>,
}

impl From<&arena_devices::MotorSpec> for Motor {
    fn from(spec: &arena_devices::MotorSpec) -> Self {
        Self {
            name: spec.name.clone(),
            model: spec.model.clone(),
            bus: spec.bus.clone(),
            id: spec.id.into(),
            joint: spec.joint.clone(),
            feedback: serde_json::from_value(spec.protocol_config.clone()).unwrap_or_default(),
            drive: arena_devices::damiao_drive(spec),
        }
    }
}

#[derive(Clone)]
pub struct Identity {
    pub hardware_timing: Option<(i64, i64)>,
    pub project: String,
    pub library: String,
    pub robot: String,
    pub version: String,
    pub alias: Option<String>,
    pub joints: Vec<String>,
    pub camera_mounts: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Resource {
    pub uri: String,
    pub fingerprint: String,
}
#[derive(Clone)]
pub struct ProtoInput {
    pub source_models: Vec<String>,
    pub version: i64,
    pub variant: Value,
    pub components: Vec<Value>,
    pub programs: Vec<Value>,
    pub interfaces: Value,
    pub models: Vec<(arena_devices::ModelDefinition, String)>,
    pub model: Resource,
    pub prototype: Resource,
    pub meshes: Vec<String>,
}
#[derive(Clone)]
pub struct SceneInput {
    pub project: String,
    pub key: String,
    pub revision: String,
    pub document: Value,
    // Instance identity, robot version, PROTO identity and immutable revision.
    pub robots: Vec<(String, i64, String, String)>,
}
impl Postgres {
    pub fn authoring_ready(&self, project: &str) -> Result<bool> {
        let project = project.to_owned();
        self.access(move |c| {
            Ok(c.query_opt(
                "SELECT imported FROM arena_catalog.project WHERE project_key=$1",
                &[&project],
            )
            .map_err(StorageError::from)?
            .is_some_and(|r| r.get(0)))
        })
    }
    pub fn finish_import(&self, project: &str) -> Result<()> {
        let project = project.to_owned();
        self.access(move |c| {
            let mut transaction = c.transaction().map_err(StorageError::from)?;
            transaction
                .execute(
                    "UPDATE arena_catalog.project SET imported=true WHERE project_key=$1",
                    &[&project],
                )
                .map_err(StorageError::from)?;
            transaction
                .query_one("SELECT arena_catalog.collect_unused_snapshots()", &[])
                .map_err(StorageError::from)?;
            transaction.commit().map_err(StorageError::from)?;
            Ok(())
        })
    }
    pub fn register_version(&self, identity: Identity) -> Result<i64> {
        self.access(move|c| {
   let mut t=c.transaction().map_err(StorageError::from)?;write_lock(&mut t)?;
   let l:i64=t.query_one("INSERT INTO arena_catalog.robot_library(library_key) VALUES($1) ON CONFLICT(library_key) DO UPDATE SET library_key=excluded.library_key RETURNING id",&[&identity.library]).map_err(StorageError::from)?.get(0);
   let r:i64=t.query_one("INSERT INTO arena_catalog.robot(library_id,robot_key) VALUES($1,$2) ON CONFLICT(library_id,robot_key) DO UPDATE SET robot_key=excluded.robot_key RETURNING id",&[&l,&identity.robot]).map_err(StorageError::from)?.get(0);
   let v:i64=t.query_one("INSERT INTO arena_catalog.robot_version(robot_id,version,joints,camera_mounts,has_hardware,command_timeout_ms,sample_timeout_ms) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(robot_id,version) DO UPDATE SET version=excluded.version RETURNING id",&[&r,&identity.version,&identity.joints,&identity.camera_mounts,&identity.hardware_timing.is_some(),&identity.hardware_timing.map(|t|t.0),&identity.hardware_timing.map(|t|t.1)]).map_err(StorageError::from)?.get(0);
   let p:i64=t.query_one("INSERT INTO arena_catalog.project(project_key) VALUES($1) ON CONFLICT(project_key) DO UPDATE SET project_key=excluded.project_key RETURNING id",&[&identity.project]).map_err(StorageError::from)?.get(0);
   t.execute("INSERT INTO arena_catalog.project_library(project_id,library_id) VALUES($1,$2) ON CONFLICT DO NOTHING",&[&p,&l]).map_err(StorageError::from)?;
   if let Some(alias)=&identity.alias {
       t.execute("INSERT INTO arena_catalog.project_robot_dependency(project_id,alias,robot_version_id) VALUES($1,$2,$3) ON CONFLICT(project_id,alias) DO UPDATE SET robot_version_id=excluded.robot_version_id",&[&p,alias,&v]).map_err(StorageError::from)?;
   }

   t.commit().map_err(StorageError::from)?;Ok(v)
  })
    }
    pub fn version_programs(&self, version: i64) -> Result<Option<(String, Vec<Value>)>> {
        self.access(move|c| {
   let mut t=c.transaction().map_err(StorageError::from)?;
   let Some(r)=t.query_opt("SELECT p.id,p.revision FROM arena_catalog.robot_version v JOIN arena_catalog.version_program_revision p ON p.id=v.program_revision_id WHERE v.id=$1",&[&version]).map_err(StorageError::from)? else{return Ok(None)};
   let id:i64=r.get(0);let revision:String=r.get(1);
   let values=read_programs(&mut t,id,true)?;t.commit().map_err(StorageError::from)?;Ok(Some((revision,values)))
  })
    }
    pub fn save_version_programs(
        &self,
        version: i64,
        expected: Option<String>,
        revision: String,
        programs: Vec<Value>,
    ) -> Result<()> {
        self.save_version_programs_with_snapshots(version, expected, revision, programs, Vec::new())
    }
    pub fn save_version_programs_with_snapshots(
        &self,
        version: i64,
        expected: Option<String>,
        revision: String,
        programs: Vec<Value>,
        snapshots: Vec<ProtoInput>,
    ) -> Result<()> {
        self.access(move|c| {
   let mut t=c.transaction().map_err(StorageError::from)?;write_lock(&mut t)?;
   let row=t.query_one("SELECT p.revision FROM arena_catalog.robot_version v LEFT JOIN arena_catalog.version_program_revision p ON p.id=v.program_revision_id WHERE v.id=$1 FOR UPDATE OF v",&[&version]).map_err(StorageError::from)?;
   ensure!(row.get::<_,Option<String>>(0)==expected,StorageError::Conflict);
   let prior=t.query_opt("SELECT id FROM arena_catalog.version_program_revision WHERE robot_version_id=$1 AND revision=$2",&[&version,&revision]).map_err(StorageError::from)?;
   let id=if let Some(r)=prior {r.get::<_,i64>(0)}else{
    let id:i64=t.query_one("INSERT INTO arena_catalog.version_program_revision(robot_version_id,revision) VALUES($1,$2) RETURNING id",&[&version,&revision]).map_err(StorageError::from)?.get(0);
    insert_programs(&mut t,id,&programs,true)?;t.execute("UPDATE arena_catalog.version_program_revision SET state='published' WHERE id=$1",&[&id]).map_err(StorageError::from)?;id
   };
   t.execute("UPDATE arena_catalog.robot_version SET program_revision_id=$2 WHERE id=$1",&[&version,&id]).map_err(StorageError::from)?;
   for snapshot in &snapshots {crate::proto_store::refresh_inherited_snapshot(&mut t,snapshot)?;}
   if expected.is_some(){t.query_one("SELECT arena_catalog.collect_unused_snapshots()",&[]).map_err(StorageError::from)?;}t.commit().map_err(StorageError::from)?;Ok(())
  })
    }
    pub fn scene_keys(&self, project: &str) -> Result<Vec<String>> {
        let project = project.to_owned();
        self.access(move|c|Ok(c.query("SELECT s.scene_key FROM arena_catalog.scene s JOIN arena_catalog.project p ON p.id=s.project_id WHERE p.project_key=$1 AND s.head_revision_id IS NOT NULL ORDER BY s.scene_key",&[&project]).map_err(StorageError::from)?.iter().map(|r|r.get(0)).collect()))
    }
    pub fn scene(&self, project: &str, key: &str) -> Result<Option<(String, Value)>> {
        let project = project.to_owned();
        let key = key.to_owned();
        self.access(move|c| {
   let mut t=c.transaction().map_err(StorageError::from)?;
   let Some(r)=t.query_opt("SELECT r.*,a.fingerprint FROM arena_catalog.scene s JOIN arena_catalog.project p ON p.id=s.project_id JOIN arena_catalog.scene_revision r ON r.id=s.head_revision_id LEFT JOIN arena_catalog.asset a ON a.id=r.world_asset_id WHERE p.project_key=$1 AND s.scene_key=$2",&[&project,&key]).map_err(StorageError::from)? else{return Ok(None)};
   let id:i64=r.get("id");let revision:String=r.get("revision");
   let world=r.get::<_,Option<String>>("world_key").map(|key|json!({"key":key,"fingerprint":r.get::<_,String>("fingerprint"),"mesh_url":r.get::<_,Option<String>>("world_mesh_url")}));
   let mut robots=Vec::new();let mut objects=Vec::new();
   for e in t.query("SELECT * FROM arena_catalog.scene_entity WHERE scene_revision_id=$1 ORDER BY position,entity_key",&[&id]).map_err(StorageError::from)? {
    let key:String=e.get("entity_key");let pose=json!([e.get::<_,f64>("x_m"),e.get::<_,f64>("y_m"),e.get::<_,f64>("z_m")]);let yaw:f64=e.get("yaw_rad");
    if e.get::<_,&str>("kind")=="robot" {
     let r=t.query_one("SELECT * FROM arena_catalog.scene_robot WHERE scene_revision_id=$1 AND entity_key=$2",&[&id,&key]).map_err(StorageError::from)?;
     let selection:Value=if r.get::<_,&str>("program_selection")=="inherit" {Value::Null}else{json!(t.query("SELECT program_key FROM arena_catalog.scene_robot_program WHERE scene_revision_id=$1 AND entity_key=$2 ORDER BY position",&[&id,&key]).map_err(StorageError::from)?.iter().map(|r|r.get::<_,String>(0)).collect::<Vec<_>>())};
     robots.push(with_transform(&e, json!({"id":key,"template":r.get::<_,String>("template_key"),"model_revision":r.get::<_,Option<String>>("model_revision"),"translation_m":pose,"yaw_rad":yaw,"programs":selection})));
    }else{
     let o=t.query_one("SELECT * FROM arena_catalog.scene_object WHERE scene_revision_id=$1 AND entity_key=$2",&[&id,&key]).map_err(StorageError::from)?;
     let geometry=match o.get::<_,&str>("geometry") {
      "box"=>json!({"kind":"box","size_m":[o.get::<_,f64>("size_x_m"),o.get::<_,f64>("size_y_m"),o.get::<_,f64>("size_z_m")]}),
      "sphere"=>json!({"kind":"sphere","radius_m":o.get::<_,f64>("radius_m")}),
      _=>json!({"kind":"cylinder","radius_m":o.get::<_,f64>("radius_m"),"height_m":o.get::<_,f64>("height_m")})};
     objects.push(with_transform(&e, json!({"id":key,"geometry":geometry,"translation_m":pose,"yaw_rad":yaw,"color":o.get::<_,String>("color"),"mass_kg":o.get::<_,Option<f64>>("mass_kg")})));
    }
   }
   let doc=json!({"id":r.get::<_,String>("display_name"),"world":world,"robots":robots,"objects":objects,"ground_friction":r.get::<_,Option<f64>>("ground_friction"),"ground_rolling_resistance":r.get::<_,Option<f64>>("ground_rolling_resistance")});t.commit().map_err(StorageError::from)?;Ok(Some((revision,doc)))
  })
    }
    pub fn save_scene(&self, input: SceneInput, expected: Option<String>) -> Result<()> {
        self.access(move|c| {
   let mut t=c.transaction().map_err(StorageError::from)?;write_lock(&mut t)?;
   let project:i64=t.query_one("SELECT id FROM arena_catalog.project WHERE project_key=$1",&[&input.project]).map_err(StorageError::from)?.get(0);
   let scene:i64=t.query_one("INSERT INTO arena_catalog.scene(project_id,scene_key) VALUES($1,$2) ON CONFLICT(project_id,scene_key) DO UPDATE SET scene_key=excluded.scene_key RETURNING id",&[&project,&input.key]).map_err(StorageError::from)?.get(0);
   let current=t.query_one("SELECT r.revision FROM arena_catalog.scene s LEFT JOIN arena_catalog.scene_revision r ON r.id=s.head_revision_id WHERE s.id=$1 FOR UPDATE OF s",&[&scene]).map_err(StorageError::from)?.get::<_,Option<String>>(0);
   ensure!(current==expected,StorageError::Conflict);
   if let Some(r)=t.query_opt("SELECT id FROM arena_catalog.scene_revision WHERE scene_id=$1 AND revision=$2",&[&scene,&input.revision]).map_err(StorageError::from)? {
    let id:i64=r.get(0);t.execute("UPDATE arena_catalog.scene SET head_revision_id=$2 WHERE id=$1",&[&scene,&id]).map_err(StorageError::from)?;
   }else{
    let d=&input.document;let w=&d["world"];
    let world=if w.is_object(){Some(asset(&mut t,"world",&Resource{uri:w["mesh_url"].as_str().unwrap_or("asset://world").into(),fingerprint:text(w,"fingerprint")?.into()})?)}else{None};
    let wk=w["key"].as_str();let wm=w["mesh_url"].as_str();
    let friction=d["ground_friction"].as_f64();let rolling=d["ground_rolling_resistance"].as_f64();
    let id:i64=t.query_one("INSERT INTO arena_catalog.scene_revision(scene_id,revision,display_name,world_asset_id,world_key,world_mesh_url,ground_friction,ground_rolling_resistance) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",&[&scene,&input.revision,&text(d,"id")?,&world,&wk,&wm,&friction,&rolling]).map_err(StorageError::from)?.get(0);
    for (position,e) in array(d,"robots").iter().chain(array(d,"objects")).enumerate() {
     let key=text(e,"id")?;
     let robot=e.get("template").is_some();
     insert_entity(&mut t, id, key, if robot {"robot"} else {"object"}, position as i32, e)?;
     if robot {
      let (_,version,proto,revision)=input.robots.iter().find(|r|r.0==key).context("missing scene PROTO reference")?;
      let pinned:i64=t.query_one("SELECT r.id FROM arena_catalog.proto p JOIN arena_catalog.proto_revision r ON r.proto_id=p.id WHERE p.robot_version_id=$1 AND p.proto_key=$2 AND r.revision=$3 AND r.state='published' ORDER BY (p.head_revision_id=r.id) DESC,r.id DESC LIMIT 1",&[version,proto,revision]).map_err(StorageError::from)?.get(0);
      let mode=if e["programs"].is_array(){"selected"}else{"inherit"};
      let mr=e["model_revision"].as_str();
      t.execute("INSERT INTO arena_catalog.scene_robot(scene_revision_id,entity_key,proto_revision_id,program_selection,template_key,model_revision) VALUES($1,$2,$3,$4,$5,$6)",&[&id,&key,&pinned,&mode,&text(e,"template")?,&mr]).map_err(StorageError::from)?;
      for (i,p) in array(e,"programs").iter().enumerate() {let p=p.as_str().context("invalid program key")?;t.execute("INSERT INTO arena_catalog.scene_robot_program(scene_revision_id,entity_key,proto_revision_id,program_key,position) VALUES($1,$2,$3,$4,$5)",&[&id,&key,&pinned,&p,&(i as i32)]).map_err(StorageError::from)?;}
     }else{
      let g=&e["geometry"];let kind=text(g,"kind")?;
      let x=g["size_m"][0].as_f64();let y=g["size_m"][1].as_f64();let z=g["size_m"][2].as_f64();let radius=g["radius_m"].as_f64();let height=g["height_m"].as_f64();let mass=e["mass_kg"].as_f64();
      t.execute("INSERT INTO arena_catalog.scene_object(scene_revision_id,entity_key,geometry,size_x_m,size_y_m,size_z_m,radius_m,height_m,color,mass_kg) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",&[&id,&key,&kind,&x,&y,&z,&radius,&height,&text(e,"color")?,&mass]).map_err(StorageError::from)?;
     }
    }
    t.execute("UPDATE arena_catalog.scene_revision SET state='published' WHERE id=$1",&[&id]).map_err(StorageError::from)?;
    t.execute("UPDATE arena_catalog.scene SET head_revision_id=$2 WHERE id=$1",&[&scene,&id]).map_err(StorageError::from)?;
   }
   if t.query_one("SELECT imported FROM arena_catalog.project WHERE id=$1",&[&project]).map_err(StorageError::from)?.get::<_,bool>(0){t.query_one("SELECT arena_catalog.collect_unused_snapshots()",&[]).map_err(StorageError::from)?;}t.commit().map_err(StorageError::from)?;Ok(())
  })
    }
}
fn with_transform(row: &Row, mut entity: Value) -> Value {
    for key in ["roll_rad", "pitch_rad"] {
        if let Some(angle) = row.get::<_, Option<f64>>(key).filter(|a| *a != 0.) {
            entity[key] = json!(angle);
        }
    }
    if let Some(x) = row.get::<_, Option<f64>>("scale_x") {
        let scale = [x, row.get("scale_y"), row.get("scale_z")];
        if scale != [1.; 3] {
            entity["scale"] = json!(scale);
        }
    }
    entity
}

fn insert_entity(
    tx: &mut Transaction<'_>,
    scene: i64,
    key: &str,
    kind: &str,
    position: i32,
    entity: &Value,
) -> Result<()> {
    let translation = &entity["translation_m"];
    let angle = |key: &str| -> Result<Option<f64>> {
        Ok(entity
            .get(key)
            .map(number)
            .transpose()?
            .filter(|a| *a != 0.))
    };
    let scale = entity
        .get("scale")
        .map(|v| serde_json::from_value::<[f64; 3]>(v.clone()))
        .transpose()?
        .filter(|s| *s != [1.; 3]);
    tx.execute(
        "INSERT INTO arena_catalog.scene_entity
            (scene_revision_id,entity_key,kind,x_m,y_m,z_m,yaw_rad,position,
             roll_rad,pitch_rad,scale_x,scale_y,scale_z)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        &[
            &scene,
            &key,
            &kind,
            &number(&translation[0])?,
            &number(&translation[1])?,
            &number(&translation[2])?,
            &number(&entity["yaw_rad"])?,
            &position,
            &angle("roll_rad")?,
            &angle("pitch_rad")?,
            &scale.map(|s| s[0]),
            &scale.map(|s| s[1]),
            &scale.map(|s| s[2]),
        ],
    )
    .map_err(StorageError::from)?;
    Ok(())
}

pub(crate) fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key]
        .as_str()
        .with_context(|| format!("missing public field {key}"))
}
pub(crate) fn number(v: &Value) -> Result<f64> {
    v.as_f64().context("invalid numeric field")
}
pub(crate) fn array<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v[key].as_array().map(Vec::as_slice).unwrap_or(&[])
}
pub(crate) fn asset(t: &mut Transaction<'_>, kind: &str, r: &Resource) -> Result<i64> {
    t.execute("INSERT INTO arena_catalog.asset(kind,uri,fingerprint_algorithm,fingerprint) VALUES($1,$2,'fnv1a64',$3) ON CONFLICT DO NOTHING",&[&kind,&r.uri,&r.fingerprint]).map_err(StorageError::from)?;
    Ok(t.query_one("SELECT id FROM arena_catalog.asset WHERE kind=$1 AND fingerprint_algorithm='fnv1a64' AND fingerprint=$2",&[&kind,&r.fingerprint]).map_err(StorageError::from)?.get(0))
}
pub(crate) fn insert_programs(
    t: &mut Transaction<'_>,
    id: i64,
    programs: &[Value],
    version: bool,
) -> Result<()> {
    let table = if version {
        "version_program"
    } else {
        "proto_program"
    };
    let parent = if version {
        "program_revision_id"
    } else {
        "proto_revision_id"
    };
    for (i, p) in programs.iter().enumerate() {
        let mut options = p.clone();
        for key in [
            "id",
            "purpose",
            "critical",
            "startup_timeout_ms",
            "depends_on",
            "interfaces",
        ] {
            options
                .as_object_mut()
                .context("program object required")?
                .remove(key);
        }
        if let Some(execution) = options.get_mut("execution").and_then(Value::as_object_mut) {
            execution.remove("kind");
        }
        let interfaces = array(p, "interfaces")
            .iter()
            .map(|v| v.as_str().unwrap_or_default().to_owned())
            .collect::<Vec<_>>();
        let sql = if version {
            format!(
                "INSERT INTO arena_catalog.{table}({parent},program_key,purpose,execution_kind,public_launch_options,critical,startup_timeout_ms,position,interfaces) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)"
            )
        } else {
            format!(
                "INSERT INTO arena_catalog.{table}({parent},program_key,purpose,execution_kind,public_launch_options,critical,startup_timeout_ms,position) VALUES($1,$2,$3,$4,$5,$6,$7,$8)"
            )
        };
        let purpose = p["purpose"].as_str().unwrap_or("other");
        let execution = p["execution"]["kind"].as_str().unwrap_or("native");
        let critical = p["critical"].as_bool().unwrap_or(false);
        let timeout = p["startup_timeout_ms"]
            .as_i64()
            .context("invalid startup timeout")?;
        let position = i as i32;
        let program_key = text(p, "id")?;
        let mut params: Vec<&(dyn postgres::types::ToSql + Sync)> = vec![
            &id,
            &program_key,
            &purpose,
            &execution,
            &options,
            &critical,
            &timeout,
            &position,
        ];
        if version {
            params.push(&interfaces);
        }
        t.execute(&sql, &params).map_err(StorageError::from)?;
    }
    for p in programs {
        let table = if version {
            "version_program_dependency"
        } else {
            "program_dependency"
        };
        for (i, d) in array(p, "depends_on").iter().enumerate() {
            let dependency = d.as_str().context("invalid dependency")?;
            t.execute(&format!("INSERT INTO arena_catalog.{table}({parent},program_key,depends_on_key,position) VALUES($1,$2,$3,$4)"),&[&id,&text(p,"id")?,&dependency,&(i as i32)]).map_err(StorageError::from)?;
        }
    }
    Ok(())
}
pub(crate) fn read_programs(t: &mut Transaction<'_>, id: i64, version: bool) -> Result<Vec<Value>> {
    let table = if version {
        "version_program"
    } else {
        "proto_program"
    };
    let parent = if version {
        "program_revision_id"
    } else {
        "proto_revision_id"
    };
    let dep = if version {
        "version_program_dependency"
    } else {
        "program_dependency"
    };
    let mut result = Vec::new();
    for r in t.query(&format!("SELECT * FROM arena_catalog.{table} WHERE {parent}=$1 ORDER BY position,program_key"),&[&id]).map_err(StorageError::from)?{
  let key:String=r.get("program_key");let mut p:Value=r.get("public_launch_options");
  p["execution"]["kind"]=json!(r.get::<_,String>("execution_kind"));
  p["id"]=json!(key);p["purpose"]=json!(r.get::<_,String>("purpose"));p["critical"]=json!(r.get::<_,bool>("critical"));p["startup_timeout_ms"]=json!(r.get::<_,i64>("startup_timeout_ms"));
  p["depends_on"]=json!(t.query(&format!("SELECT depends_on_key FROM arena_catalog.{dep} WHERE {parent}=$1 AND program_key=$2 ORDER BY position"),&[&id,&key]).map_err(StorageError::from)?.iter().map(|r|r.get::<_,String>(0)).collect::<Vec<_>>());
  p["interfaces"]=if version{json!(r.get::<_,Vec<String>>("interfaces"))}else{json!(t.query("SELECT interface_key FROM arena_catalog.program_interface_binding WHERE proto_revision_id=$1 AND program_key=$2 AND declared_program ORDER BY position",&[&id,&key]).map_err(StorageError::from)?.iter().map(|r|r.get::<_,String>(0)).collect::<Vec<_>>())};
  result.push(p);
 }
    Ok(result)
}
impl Postgres {
    pub fn has_default_proto(&self, version: i64) -> Result<bool> {
        self.access(move|c|Ok(c.query_one("SELECT EXISTS(SELECT 1 FROM arena_catalog.proto WHERE robot_version_id=$1 AND proto_key='default' AND head_revision_id IS NOT NULL)",&[&version]).map_err(StorageError::from)?.get(0)))
    }
}
#[derive(Clone)]
pub struct ProtoTemplate {
    pub id: String,
    pub revision: String,
    pub name: String,
    pub visual: Option<Value>,
    pub programs: Option<Vec<String>>,
    pub current: bool,
    pub motors: Vec<Motor>,
}
impl Postgres {
    /// Read the exact motor rows for every published revision in the same
    /// statement as its metadata. A deleted head may still be used by a scene.
    pub fn proto_templates(&self, version: i64) -> Result<Vec<ProtoTemplate>> {
        self.access(move |c| {
            let rows = c.query(
                "SELECT p.proto_key, r.revision, r.display_name, r.visual, r.program_policy,
                        COALESCE(p.deleted_at IS NULL AND p.head_revision_id=r.id, false) AS current,
                        ARRAY(SELECT g.program_key FROM arena_catalog.proto_program g
                              WHERE g.proto_revision_id=r.id ORDER BY g.position) AS programs,
                        ARRAY(SELECT jsonb_build_object(
                                  'name', m.motor_name, 'model', m.model_name, 'bus', m.bus_name,
                                  'id', m.device_address, 'joint', m.joint_key,
                                  'protocol_config', m.protocol_options,
                                  'drive', c.parameters->'motor_drive')
                              FROM arena_catalog.motor_configuration m
                              JOIN arena_catalog.proto_component c USING (proto_revision_id, entry_key)
                              WHERE m.proto_revision_id=r.id ORDER BY m.entry_key) AS motors
                 FROM arena_catalog.proto p JOIN arena_catalog.proto_revision r ON r.proto_id=p.id
                 WHERE p.robot_version_id=$1 AND r.state='published'
                 ORDER BY p.id, r.id",
                &[&version],
            ).map_err(StorageError::from)?;
            rows.iter().map(|r| {
                let motors = r.get::<_, Vec<Value>>("motors").into_iter()
                    .map(|value| {
                        let motor = serde_json::from_value::<arena_devices::MotorSpec>(value)?;
                        Ok(Motor::from(&motor))
                    })
                    .collect::<Result<Vec<_>>>()?;
                Ok(ProtoTemplate {
                    id: r.get("proto_key"),
                    revision: r.get("revision"),
                    name: r.get("display_name"),
                    visual: r.get("visual"),
                    programs: (r.get::<_, &str>("program_policy") == "override")
                        .then(|| r.get("programs")),
                    current: r.get("current"),
                    motors,
                })
            }).collect()
        })
    }
}

impl Postgres {
    pub fn collect_unused_snapshots(&self) -> Result<Value> {
        self.access(move |c| {
            Ok(
                c.query_one("SELECT arena_catalog.collect_unused_snapshots()", &[])
                    .map_err(StorageError::from)?
                    .get(0),
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_motor_projection_only_exposes_monitor_and_drive_fields() {
        let mut motor: arena_devices::MotorSpec = serde_json::from_value(json!({
            "name":"arm","model":"DJI_M3508","bus":"can0","id":1,"joint":"arm_joint",
            "ratio":2.0,"direction":-1,"encoder_offset_rad":1.25,
            "calibration":{"torque_nm_at_limit":1.0,"source":"calibration file"}
        }))
        .unwrap();
        let public = json!({"name":"arm","model":"DJI_M3508","bus":"can0",
            "id":1,"joint":"arm_joint","feedback":{}});
        assert_eq!(json!(Motor::from(&motor)), public);
        motor.model = "DM_J4340".into();
        let mut expected = public;
        expected["model"] = json!("DM_J4340");
        expected["drive"] = json!({"control_mode":"velocity"});
        assert_eq!(json!(Motor::from(&motor)), expected);
        motor.protocol_config = json!({
            "master_id":25,"timeout_ticks":1000,"dm_queries":true,"mit":true
        });
        expected["feedback"] = json!({"master_id":25});
        expected["drive"] = json!({"control_mode":"mit"});
        assert_eq!(json!(Motor::from(&motor)), expected);
        expected["drive"] = json!({"control_mode":"position_force","servo":{"velocity_kp":2.0}});
        motor.drive = Some(serde_json::from_value(expected["drive"].clone()).unwrap());
        assert_eq!(json!(Motor::from(&motor)), expected);
    }
}
