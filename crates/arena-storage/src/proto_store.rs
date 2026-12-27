use crate::authoring::{Motor, ProtoInput, array, asset, insert_programs, read_programs, text};
use crate::{Postgres, StorageError, decode, insert_revision, write_lock};
use anyhow::{Context, Result, ensure};
use postgres::{Row, Transaction};
use serde_json::{Value, json};
use std::collections::BTreeMap;
impl Postgres {
    pub fn proto_snapshots(&self, version: i64) -> Result<Vec<(Value, bool)>> {
        self.read_protos(version, false)
    }
    pub fn proto_current(&self, version: i64) -> Result<Vec<(Value, bool)>> {
        self.read_protos(version, true)
    }
    fn read_protos(&self, version: i64, current_only: bool) -> Result<Vec<(Value, bool)>> {
        self.access(move|c|{
   let mut t=c.transaction().map_err(StorageError::from)?;
   let mut result=Vec::new();
   for row in t.query("SELECT r.*,p.proto_key,COALESCE((p.deleted_at IS NULL AND p.head_revision_id=r.id),false) AS current FROM arena_catalog.proto p JOIN arena_catalog.proto_revision r ON r.proto_id=p.id WHERE p.robot_version_id=$1 AND r.state='published' AND (NOT $2 OR (p.deleted_at IS NULL AND p.head_revision_id=r.id)) ORDER BY (p.proto_key='default') DESC,p.id,r.id",&[&version,&current_only]).map_err(StorageError::from)? {
    let current:bool=row.get("current");result.push((read_proto(&mut t,&row)?,current));
   }
   t.commit().map_err(StorageError::from)?;Ok(result)
  })
    }
    pub fn proto_snapshot(
        &self,
        version: i64,
        key: &str,
        revision: Option<String>,
    ) -> Result<Option<Value>> {
        let key = key.to_owned();
        self.access(move|c| {
            let mut t=c.transaction().map_err(StorageError::from)?;
            let row=t.query_opt("SELECT r.*,p.proto_key FROM arena_catalog.proto p JOIN arena_catalog.proto_revision r ON r.proto_id=p.id WHERE p.robot_version_id=$1 AND p.proto_key=$2 AND r.state='published' AND (($3::text IS NULL AND p.head_revision_id=r.id) OR r.revision=$3) ORDER BY (p.head_revision_id=r.id) DESC,r.id DESC LIMIT 1",&[&version,&key,&revision]).map_err(StorageError::from)?;
            let value=row.as_ref().map(|r|read_proto(&mut t,r)).transpose()?;t.commit().map_err(StorageError::from)?;Ok(value)
        })
    }
    pub fn save_proto(
        &self,
        input: ProtoInput,
        expected: Option<String>,
        historical: bool,
    ) -> Result<()> {
        self.access(move|c|{
   let mut t=c.transaction().map_err(StorageError::from)?;write_lock(&mut t)?;
   let v=&input.variant;let key=text(v,"id")?;let revision=text(v,"revision")?;
   let p:i64=t.query_one("INSERT INTO arena_catalog.proto(robot_version_id,proto_key) VALUES($1,$2) ON CONFLICT(robot_version_id,proto_key) DO UPDATE SET proto_key=excluded.proto_key RETURNING id",&[&input.version,&key]).map_err(StorageError::from)?.get(0);
   let current=t.query_one("SELECT CASE WHEN p.deleted_at IS NULL THEN r.revision END FROM arena_catalog.proto p LEFT JOIN arena_catalog.proto_revision r ON r.id=p.head_revision_id WHERE p.id=$1 FOR UPDATE OF p",&[&p]).map_err(StorageError::from)?.get::<_,Option<String>>(0);
   if !historical {ensure!(current==expected,StorageError::Conflict);}
   let program_revision:Option<i64>=if v["spec"]["programs"].is_array(){None}else{t.query_one("SELECT program_revision_id FROM arena_catalog.robot_version WHERE id=$1",&[&input.version]).map_err(StorageError::from)?.get(0)};
   let prior=t.query_opt("SELECT id FROM arena_catalog.proto_revision WHERE proto_id=$1 AND revision=$2 AND program_revision_id IS NOT DISTINCT FROM $3",&[&p,&revision,&program_revision]).map_err(StorageError::from)?;
   let id=if let Some(r)=prior{r.get::<_,i64>(0)}else{insert_proto(&mut t,p,&input)?};
   if !historical {t.execute("UPDATE arena_catalog.proto SET head_revision_id=$2,deleted_at=NULL WHERE id=$1",&[&p,&id]).map_err(StorageError::from)?;}
   if !historical && expected.is_some(){t.query_one("SELECT arena_catalog.collect_unused_snapshots()",&[]).map_err(StorageError::from)?;}t.commit().map_err(StorageError::from)?;Ok(())
  })
    }
    pub fn delete_proto(&self, version: i64, key: &str, expected: &str) -> Result<()> {
        let key = key.to_owned();
        let expected = expected.to_owned();
        ensure!(key != "default", "base PROTO cannot be deleted");
        self.access(move|c|{
   let mut t=c.transaction().map_err(StorageError::from)?;write_lock(&mut t)?;
   let row=t.query_opt("SELECT p.id,r.revision FROM arena_catalog.proto p JOIN arena_catalog.proto_revision r ON r.id=p.head_revision_id WHERE p.robot_version_id=$1 AND p.proto_key=$2 AND p.deleted_at IS NULL FOR UPDATE OF p",&[&version,&key]).map_err(StorageError::from)?.context("unknown PROTO")?;
   ensure!(row.get::<_,String>(1)==expected,StorageError::Conflict);
   let id:i64=row.get(0);t.execute("UPDATE arena_catalog.proto SET deleted_at=current_timestamp,head_revision_id=NULL WHERE id=$1",&[&id]).map_err(StorageError::from)?;
   t.query_one("SELECT arena_catalog.collect_unused_snapshots()",&[]).map_err(StorageError::from)?;t.commit().map_err(StorageError::from)?;Ok(())
  })
    }
}
fn attr(
    t: &mut Transaction<'_>,
    id: i64,
    category: &str,
    key: &str,
    value: &str,
    pos: i32,
) -> Result<()> {
    t.execute("INSERT INTO arena_catalog.proto_attribute(proto_revision_id,category,attribute_key,value,position) VALUES($1,$2,$3,$4,$5)",&[&id,&category,&key,&value,&pos]).map_err(StorageError::from)?;
    Ok(())
}
pub(crate) fn insert_proto(t: &mut Transaction<'_>, proto: i64, input: &ProtoInput) -> Result<i64> {
    let v = &input.variant;
    let s = &v["spec"];
    let model = asset(t, "model", &input.model)?;
    let prototype = asset(t, "proto", &input.prototype)?;
    let pp = if s["programs"].is_array() {
        "override"
    } else {
        "inherit"
    };
    let ip = if s["interfaces"].is_object() {
        "override"
    } else {
        "inherit"
    };
    let visual = v.get("visual").filter(|v| !v.is_null());
    let id:i64=t.query_one("INSERT INTO arena_catalog.proto_revision(proto_id,revision,display_name,model_asset_id,prototype_asset_id,program_policy,interface_policy,prototype_name,visual,program_revision_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,(CASE WHEN $6='inherit' THEN (SELECT program_revision_id FROM arena_catalog.robot_version WHERE id=$10) ELSE NULL END)) RETURNING id",&[&proto,&text(v,"revision")?,&text(s,"name")?,&model,&prototype,&pp,&ip,&text(v,"prototype")?,&visual,&input.version]).map_err(StorageError::from)?.get(0);
    for mesh in &input.meshes {
        t.execute("INSERT INTO arena_catalog.asset_mesh(asset_id,mesh_key) VALUES($1,$2) ON CONFLICT DO NOTHING",&[&model,&mesh]).map_err(StorageError::from)?;
    }
    let mut model_ids = BTreeMap::new();
    for (position, (definition, revision)) in input.models.iter().enumerate() {
        let identity = if let Some(r) = t
            .query_opt(
                "SELECT id FROM arena_catalog.device_model WHERE model_key=$1",
                &[&definition.name],
            )
            .map_err(StorageError::from)?
        {
            r.get::<_, i64>(0)
        } else {
            t.query_one("INSERT INTO arena_catalog.device_model(model_key,catalog_visible) VALUES($1,false) RETURNING id",&[&definition.name]).map_err(StorageError::from)?.get(0)
        };
        let revision_id = insert_revision(t, identity, definition, revision, None)?;
        let explicit = array(s, "device_models")
            .iter()
            .any(|m| m["name"].as_str() == Some(&definition.name));
        t.execute("INSERT INTO arena_catalog.proto_model_snapshot(proto_revision_id,device_model_revision_id,explicit_snapshot,position,definition_override) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",&[&id,&revision_id,&explicit,&(position as i32),&input.source_models.contains(&definition.name)]).map_err(StorageError::from)?;
        model_ids.insert(definition.name.clone(), revision_id);
    }
    for (field, category) in [
        ("motors", "motor_model"),
        ("component_names", "component_name"),
    ] {
        if let Some(map) = s[field].as_object() {
            for (key, value) in map {
                attr(
                    t,
                    id,
                    category,
                    key,
                    value.as_str().context("invalid authoring attribute")?,
                    0,
                )?;
            }
        }
    }
    for (i, key) in array(s, "removed_components").iter().enumerate() {
        attr(
            t,
            id,
            "removed",
            key.as_str().context("invalid removed component")?,
            "",
            i as i32,
        )?;
    }
    let mut entries: BTreeMap<String, Value> = input
        .components
        .iter()
        .map(|c| (c["key"].as_str().unwrap().into(), c.clone()))
        .collect();
    for (key, color) in s["colors"].as_object().into_iter().flatten() {
        entries.entry(format!("appearance:{key}")).or_insert(
            json!({"key":format!("appearance:{key}"),"kind":"appearance","name":key,"color":color}),
        );
    }
    if let Some(custom) = s["entries"].as_object() {
        for (key, entry) in custom {
            let e=entries.entry(key.clone()).or_insert_with(||json!({"key":key,"kind":entry["kind"],"name":entry["name"],"type":entry["component_type"],"motor":entry["motor"],"model":entry["model"]}));
            e["name"] = entry["name"].clone();
            e["options"] = entry.clone();
            e["origin"] = json!("custom");
        }
    }
    // Base labels can retain model associations even if there is no hardware implementation.
    if let Some(parts) = s["parts"].as_object() {
        for key in parts.keys() {
            entries.entry(key.clone()).or_insert_with(||json!({"key":key,"kind":"component","type":key.split(':').next().unwrap_or("custom"),"name":key}));
        }
    }
    let mut component_types = BTreeMap::new();
    let mut motor_aliases = BTreeMap::new();
    for (position, (key, e)) in entries.iter().enumerate() {
        let kind = e["kind"].as_str().unwrap_or("component");
        let origin = e["origin"].as_str().unwrap_or("base");
        let options = e.get("options").cloned().unwrap_or(json!({}));
        let name = s["component_names"]
            .get(key)
            .and_then(Value::as_str)
            .or_else(|| e["name"].as_str())
            .unwrap_or(key);
        t.execute("INSERT INTO arena_catalog.proto_entry(proto_revision_id,entry_key,entry_kind,name,origin,position,entry_options) VALUES($1,$2,$3,$4,$5,$6,$7)",&[&id,&key,&kind,&name,&origin,&(position as i32),&if kind=="component" {json!({})}else{options_without_hardware(&options)}]).map_err(StorageError::from)?;
        if kind == "appearance" {
            let color = e["color"].as_str().unwrap_or("#ffffff");
            t.execute("INSERT INTO arena_catalog.proto_appearance(proto_revision_id,entry_key,color) VALUES($1,$2,$3)",&[&id,&key,&color]).map_err(StorageError::from)?;
        } else {
            let mut ty = e["type"].as_str().unwrap_or("custom");
            if ![
                "motor", "imu", "remote", "camera", "lidar", "video", "custom",
            ]
            .contains(&ty)
            {
                ty = "custom";
            }
            let motor = &e["motor"];
            let model_name = motor["model"]
                .as_str()
                .or_else(|| e["model"].as_str())
                .unwrap_or("");
            let device_model = model_ids.get(model_name);
            let mut parameters = options_without_hardware(&options);
            if let Some(p) = parameters.as_object_mut() {
                p.remove("model");
                p.remove("description");
            }
            if let Some(params) = e.get("parameters") {
                parameters["base"] = params.clone();
            }
            if ty == "motor" {
                // Every component freezes its effective drive. Only an explicit
                // base override belongs in the editable spec.motor_drives map.
                if let Some(drive) = motor.get("drive").filter(|v| !v.is_null()) {
                    parameters["motor_drive"] = drive.clone();
                }
                if origin == "base"
                    && let Some(drive) = s["motor_drives"].get(text(motor, "name")?)
                {
                    ensure!(
                        parameters["motor_drive"] == *drive,
                        "motor drive override differs from effective hardware"
                    );
                    parameters["motor_drive_override"] = json!(true);
                }
            }
            let description = options["description"].as_str().unwrap_or("");
            let entry_model = options["model"].as_str().unwrap_or(model_name);
            t.execute("INSERT INTO arena_catalog.proto_component(proto_revision_id,entry_key,component_type,device_model_revision_id,description,parameters,model_name) VALUES($1,$2,$3,$4,$5,$6,$7)",&[&id,&key,&ty,&device_model,&description,&parameters,&entry_model]).map_err(StorageError::from)?;
            component_types.insert(key.clone(), ty.to_owned());
            if ty == "motor" {
                ensure!(motor.is_object(), "motor configuration missing");
                let mname = text(motor, "name")?;
                motor_aliases.insert(format!("motor:{mname}"), key.clone());
                let ratio = motor["ratio"].as_f64().unwrap_or(1.);
                let direction = motor["direction"].as_i64().unwrap_or(1) as i16;
                let offset = motor["encoder_offset_rad"].as_f64().unwrap_or(0.);
                let protocol = motor
                    .get("protocol_config")
                    .filter(|v| v.is_object())
                    .cloned()
                    .unwrap_or(json!({}));
                ensure!(
                    protocol.get("servo").is_none() && protocol.get("control_mode").is_none(),
                    "drive settings must be stored outside motor protocol options"
                );
                let calibration = motor.get("calibration").filter(|v| !v.is_null());
                let address = motor["id"].as_i64().context("missing motor address")? as i16;
                t.execute("INSERT INTO arena_catalog.motor_configuration(proto_revision_id,entry_key,ratio,direction,joint_key,encoder_offset_rad,protocol_options,motor_name,bus_name,device_address,model_name,calibration,protocol_was_null) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",&[&id,&key,&ratio,&direction,&text(motor,"joint")?,&offset,&protocol,&mname,&text(motor,"bus")?,&address,&model_name,&calibration,&motor["protocol_config"].is_null()]).map_err(StorageError::from)?;
            }
        }
    }
    let interfaces = &input.interfaces;
    let mut kinds = BTreeMap::new();
    for (kind, field) in [("can", "can"), ("serial", "serial"), ("network", "network")] {
        for (i, c) in array(interfaces, field).iter().enumerate() {
            let key = text(c, "name")?;
            kinds.insert(key.to_owned(), kind);
            let bitrate = c["bitrate"].as_i64().map(|v| v as i32);
            let baud = c["baud_rate"].as_i64().map(|v| v as i32);
            let bits = c["data_bits"].as_i64().map(|v| v as i16);
            let stop = c["stop_bits"].as_i64().map(|v| v as i16);
            let parity = c["parity"].as_str();
            let protocol = c["protocol"].as_str();
            let address = c["address"].as_str();
            let port = c["port"].as_i64().map(|v| v as i32);
            t.execute("INSERT INTO arena_catalog.proto_interface(proto_revision_id,interface_key,kind,bitrate,baud_rate,data_bits,stop_bits,parity,protocol,address,port,position) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",&[&id,&key,&kind,&bitrate,&baud,&bits,&stop,&parity,&protocol,&address,&port,&(i as i32)]).map_err(StorageError::from)?;
        }
    }
    for (binding, c) in interfaces["components"].as_object().into_iter().flatten() {
        let key = motor_aliases.get(binding).unwrap_or(binding);
        let ty = component_types
            .get(key)
            .context("unknown component binding in snapshot")?;
        let endpoint = text(c, "interface")?;
        let kind = kinds.get(endpoint).context("unknown endpoint")?;
        let address = c["address"].as_i64().map(|v| v as i16).or_else(|| {
            entries
                .get(key)
                .and_then(|e| e["motor"]["id"].as_i64())
                .map(|v| v as i16)
        });
        let explicit = s["interfaces"]["components"].get(binding).is_some();
        t.execute("INSERT INTO arena_catalog.component_interface_binding(proto_revision_id,entry_key,interface_key,component_type,interface_kind,device_address,explicit_binding,binding_key,address_explicit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",&[&id,&key,&endpoint,&ty,&kind,&address,&explicit,&binding,&c["address"].is_number()]).map_err(StorageError::from)?;
    }
    insert_programs(t, id, &input.programs, false)?;
    let mut program_bindings: BTreeMap<(String, String), (bool, bool, i32, i32)> = BTreeMap::new();
    for p in &input.programs {
        for (i, endpoint) in array(p, "interfaces").iter().enumerate() {
            program_bindings.insert(
                (
                    text(p, "id")?.into(),
                    endpoint
                        .as_str()
                        .context("invalid program endpoint")?
                        .into(),
                ),
                (true, false, i as i32, 0),
            );
        }
    }
    for (program, endpoints) in s["interfaces"]["programs"]
        .as_object()
        .into_iter()
        .flatten()
    {
        attr(t, id, "interface_program", program, "", 0)?;
        for (i, endpoint) in endpoints
            .as_array()
            .context("invalid interface programs")?
            .iter()
            .enumerate()
        {
            let value = program_bindings
                .entry((
                    program.clone(),
                    endpoint.as_str().context("invalid endpoint")?.into(),
                ))
                .or_insert((false, false, 0, 0));
            value.1 = true;
            value.3 = i as i32;
        }
    }
    for ((program, endpoint), (dp, di, pos, ipos)) in program_bindings {
        t.execute("INSERT INTO arena_catalog.program_interface_binding(proto_revision_id,program_key,interface_key,declared_program,declared_interface,position,interface_position) VALUES($1,$2,$3,$4,$5,$6,$7)",&[&id,&program,&endpoint,&dp,&di,&pos,&ipos]).map_err(StorageError::from)?;
    }
    for (key, meshes) in s["parts"].as_object().into_iter().flatten() {
        attr(t, id, "parts", key, "", 0)?;
        for (i, mesh) in meshes
            .as_array()
            .context("invalid part list")?
            .iter()
            .enumerate()
        {
            let mesh = mesh.as_str().context("invalid mesh key")?;
            t.execute("INSERT INTO arena_catalog.entry_mesh_binding(proto_revision_id,entry_key,asset_id,mesh_key,position) VALUES($1,$2,$3,$4,$5)",&[&id,&key,&model,&mesh,&(i as i32)]).map_err(StorageError::from)?;
        }
    }
    for (key, color) in s["mesh_colors"].as_object().into_iter().flatten() {
        let color = color.as_str().context("invalid mesh color")?;
        t.execute("INSERT INTO arena_catalog.proto_mesh_color(proto_revision_id,asset_id,mesh_key,color) VALUES($1,$2,$3,$4)",&[&id,&model,&key,&color]).map_err(StorageError::from)?;
    }
    t.execute(
        "UPDATE arena_catalog.proto_revision SET state='published' WHERE id=$1",
        &[&id],
    )
    .map_err(StorageError::from)?;
    Ok(id)
}
fn options_without_hardware(v: &Value) -> Value {
    let mut v = v.clone();
    if let Some(m) = v.as_object_mut() {
        for k in ["motor", "kind", "name", "component_type"] {
            m.remove(k);
        }
    }
    v
}
fn read_proto(t: &mut Transaction<'_>, row: &Row) -> Result<Value> {
    let id: i64 = row.get("id");
    let mut spec = json!({"name":row.get::<_,String>("display_name"),"colors":{},"motors":{},"component_names":{},"removed_components":[],"parts":{},"mesh_colors":{},"entries":{},"device_models":[]});
    for a in t.query("SELECT * FROM arena_catalog.proto_attribute WHERE proto_revision_id=$1 ORDER BY position,attribute_key",&[&id]).map_err(StorageError::from)? {
  let key:String=a.get("attribute_key");let value:String=a.get("value");match a.get::<_,&str>("category"){
   "color"=>spec["colors"][&key]=json!(value),"motor_model"=>spec["motors"][&key]=json!(value),"component_name"=>spec["component_names"][&key]=json!(value),
   "removed"=>spec["removed_components"].as_array_mut().unwrap().push(json!(key)),"parts"=>spec["parts"][&key]=json!([]),_=>{}
  }
 }
    let mut custom_motors = BTreeMap::<String, Value>::new();
    for motor in motor_rows(t, id, true)? {
        if motor.get::<_, &str>("origin") == "custom" {
            custom_motors.insert(motor.get("entry_key"), read_motor(&motor));
        } else {
            let name: &str = motor.get("motor_name");
            spec["motor_drives"][name] = motor
                .get::<_, Option<Value>>("motor_drive")
                .context("missing motor drive override")?;
        }
    }
    for a in t.query("SELECT e.entry_key,a.color FROM arena_catalog.proto_entry e JOIN arena_catalog.proto_appearance a ON (a.proto_revision_id,a.entry_key)=(e.proto_revision_id,e.entry_key) WHERE e.proto_revision_id=$1 AND e.origin='base'",&[&id]).map_err(StorageError::from)? {let key:String=a.get(0);spec["colors"][key.strip_prefix("appearance:").context("invalid appearance key")?]=json!(a.get::<_,String>(1));}
    for e in t
        .query(
            "SELECT e.*, c.component_type, c.model_name, c.description,
                    c.parameters - 'base' - 'motor_drive' AS parameters
             FROM arena_catalog.proto_entry e
             LEFT JOIN arena_catalog.proto_component c USING (proto_revision_id, entry_key)
             WHERE e.proto_revision_id=$1 AND e.origin='custom' ORDER BY e.position",
            &[&id],
        )
        .map_err(StorageError::from)?
    {
        let key: &str = e.get("entry_key");
        let kind: &str = e.get("entry_kind");
        let mut entry: Value = if kind == "component" {
            let mut component: Value = e.get("parameters");
            component["model"] = json!(e.get::<_, &str>("model_name"));
            component["description"] = json!(e.get::<_, &str>("description"));
            if let Some(motor) = custom_motors.remove(key) {
                component["motor"] = motor;
            }
            component
        } else {
            let mut appearance: Value = e.get("entry_options");
            if appearance.get("model").is_none() {
                appearance["model"] = json!("");
            }
            if appearance.get("description").is_none() {
                appearance["description"] = json!("");
            }
            appearance
        };
        entry["kind"] = json!(kind);
        entry["name"] = json!(e.get::<_, &str>("name"));
        entry["component_type"] = json!(
            e.get::<_, Option<&str>>("component_type")
                .unwrap_or("custom")
        );
        spec["entries"][key] = entry;
    }
    for m in t.query("SELECT m.model_key,m.builtin,r.* FROM arena_catalog.proto_model_snapshot s JOIN arena_catalog.device_model_revision r ON r.id=s.device_model_revision_id JOIN arena_catalog.device_model m ON m.id=r.device_model_id WHERE s.proto_revision_id=$1 AND s.explicit_snapshot ORDER BY s.position",&[&id]).map_err(StorageError::from)? {spec["device_models"].as_array_mut().unwrap().push(serde_json::to_value(decode(&m)?.definition)?);}
    if row.get::<_, &str>("program_policy") == "override" {
        spec["programs"] = json!(read_programs(t, id, false)?);
    }
    if row.get::<_, &str>("interface_policy") == "override" {
        let mut interfaces =
            json!({"can":[],"serial":[],"network":[],"components":{},"programs":{}});
        for i in t.query("SELECT * FROM arena_catalog.proto_interface WHERE proto_revision_id=$1 ORDER BY position,interface_key",&[&id]).map_err(StorageError::from)?{
   let kind:String=i.get("kind");let mut value=json!({"name":i.get::<_,String>("interface_key")});
   let fields:&[&str]=match kind.as_str(){"can"=>&["bitrate"],"serial"=>&["baud_rate","data_bits","stop_bits","parity"],_=>&["protocol","address","port"]};
   for f in fields{value[*f]=if ["parity","protocol","address"].contains(f){json!(i.get::<_,String>(*f))}else if ["data_bits","stop_bits"].contains(f){json!(i.get::<_,i16>(*f))}else{json!(i.get::<_,i32>(*f))};}
   interfaces[&kind].as_array_mut().unwrap().push(value);
  }
        for c in t.query("SELECT * FROM arena_catalog.component_interface_binding WHERE proto_revision_id=$1 AND explicit_binding",&[&id]).map_err(StorageError::from)?{
   let key:String=c.get("binding_key");let mut value=json!({"interface":c.get::<_,String>("interface_key")});if c.get::<_,bool>("address_explicit") && let Some(a)=c.get::<_,Option<i16>>("device_address"){value["address"]=json!(a);}interfaces["components"][&key]=value;
  }
        for p in t.query("SELECT attribute_key FROM arena_catalog.proto_attribute WHERE proto_revision_id=$1 AND category='interface_program'",&[&id]).map_err(StorageError::from)? {let key:String=p.get(0);interfaces["programs"][&key]=json!([]);}
        for p in t.query("SELECT program_key,interface_key FROM arena_catalog.program_interface_binding WHERE proto_revision_id=$1 AND declared_interface ORDER BY interface_position",&[&id]).map_err(StorageError::from)?{let key:String=p.get(0);interfaces["programs"][&key].as_array_mut().context("missing program binding marker")?.push(json!(p.get::<_,String>(1)));}
        spec["interfaces"] = interfaces;
    }
    for b in t.query("SELECT entry_key,mesh_key FROM arena_catalog.entry_mesh_binding WHERE proto_revision_id=$1 ORDER BY position",&[&id]).map_err(StorageError::from)? {let key:String=b.get(0);spec["parts"][&key].as_array_mut().context("missing parts marker")?.push(json!(b.get::<_,String>(1)));}
    for c in t
        .query(
            "SELECT mesh_key,color FROM arena_catalog.proto_mesh_color WHERE proto_revision_id=$1",
            &[&id],
        )
        .map_err(StorageError::from)?
    {
        let key: String = c.get(0);
        spec["mesh_colors"][&key] = json!(c.get::<_, String>(1));
    }
    Ok(
        json!({"id":row.get::<_,String>("proto_key"),"revision":row.get::<_,String>("revision"),"spec":spec,"prototype":row.get::<_,String>("prototype_name"),"visual":row.get::<_,Option<Value>>("visual")}),
    )
}
fn motor_rows(t: &mut Transaction<'_>, id: i64, authored_only: bool) -> Result<Vec<Row>> {
    Ok(t.query(
        "SELECT m.*, e.origin, c.parameters->'motor_drive' AS motor_drive
         FROM arena_catalog.motor_configuration m
         JOIN arena_catalog.proto_component c USING (proto_revision_id, entry_key)
         JOIN arena_catalog.proto_entry e USING (proto_revision_id, entry_key)
         WHERE m.proto_revision_id=$1 AND
               (NOT $2 OR e.origin='custom' OR c.parameters->'motor_drive_override'='true'::jsonb)
         ORDER BY m.entry_key",
        &[&id, &authored_only],
    )
    .map_err(StorageError::from)?)
}

fn read_motor(r: &Row) -> Value {
    let mut motor = json!({
        "name":r.get::<_,String>("motor_name"), "model":r.get::<_,String>("model_name"),
        "bus":r.get::<_,String>("bus_name"), "id":r.get::<_,i16>("device_address"),
        "joint":r.get::<_,String>("joint_key"), "ratio":r.get::<_,f64>("ratio"),
        "direction":r.get::<_,i16>("direction"), "encoder_offset_rad":r.get::<_,f64>("encoder_offset_rad"),
        "protocol_config":if r.get::<_,bool>("protocol_was_null"){Value::Null}else{r.get::<_,Value>("protocol_options")},
        "calibration":r.get::<_,Option<Value>>("calibration")
    });
    if let Some(drive) = r.get::<_, Option<Value>>("motor_drive") {
        motor["drive"] = drive;
    }
    motor
}

impl Postgres {
    /// Build the public robot catalog from relational defaults rather than cached source definitions.
    pub fn robot_definition(&self, version: i64) -> Result<Value> {
        self.access(move|c|{
   let mut t=c.transaction().map_err(StorageError::from)?;
   let v=t.query_one("SELECT v.*,r.robot_key FROM arena_catalog.robot_version v JOIN arena_catalog.robot r ON r.id=v.robot_id WHERE v.id=$1",&[&version]).map_err(StorageError::from)?;
   let row=t.query_one("SELECT r.*,p.proto_key FROM arena_catalog.proto p JOIN arena_catalog.proto_revision r ON r.id=p.head_revision_id WHERE p.robot_version_id=$1 AND p.proto_key='default'",&[&version]).map_err(StorageError::from)?;
   let id:i64=row.get("id");let default=read_proto(&mut t,&row)?;let mut motors=Vec::new();let mut imus=Vec::new();let mut remotes=Vec::new();
   for m in motor_rows(&mut t,id,false)?{
      let spec=serde_json::from_value::<arena_devices::MotorSpec>(read_motor(&m))?;
      motors.push(Motor::from(&spec));
   }
   for r in t.query("SELECT component_type,parameters FROM arena_catalog.proto_component WHERE proto_revision_id=$1 AND component_type IN ('imu','remote') ORDER BY entry_key",&[&id]).map_err(StorageError::from)?{
    let p:Value=r.get("parameters");let receiver=json!({"name":p["base"]["name"],"serial_port":p["base"]["serial_port"]});if r.get::<_,&str>("component_type")=="imu"{imus.push(receiver)}else{remotes.push(receiver)}
   }
   let mut electromagnets=Vec::new();
   for r in t.query("SELECT parameters FROM arena_catalog.proto_component WHERE proto_revision_id=$1 AND component_type='custom' AND entry_key LIKE 'electromagnet:%' ORDER BY entry_key",&[&id]).map_err(StorageError::from)? {
    let params:Value=r.get("parameters");if let Some(base)=params.get("base") { electromagnets.push(base.clone()); }
   }
   let interfaces=&default["spec"]["interfaces"];
   let programs=if let Some(pid)=v.get::<_,Option<i64>>("program_revision_id"){read_programs(&mut t,pid,true)?}else{vec![]};
   let programs=programs.into_iter().map(|p|json!({"id":p["id"],"interfaces":p["interfaces"],"depends_on":p["depends_on"],"critical":p["critical"]})).collect::<Vec<_>>();
   let version:String=v.get("version");
   let result=json!({"definition_id":v.get::<_,String>("robot_key"),"version":if version.is_empty(){None}else{Some(version)},"instance_id":"","visual":default["visual"],"joints":v.get::<_,Vec<String>>("joints"),"camera_mounts":v.get::<_,Vec<String>>("camera_mounts"),"interfaces":interfaces,"can_buses":array(interfaces,"can").iter().map(|i|i["name"].clone()).collect::<Vec<_>>(),"serial_ports":array(interfaces,"serial").iter().map(|i|i["name"].clone()).collect::<Vec<_>>(),"motors":motors,"imus":imus,"remotes":remotes,"electromagnets":electromagnets,"programs":programs});
   t.commit().map_err(StorageError::from)?;Ok(result)
  })
    }
}

pub(crate) fn refresh_inherited_snapshot(
    t: &mut Transaction<'_>,
    input: &ProtoInput,
) -> Result<()> {
    let key = text(&input.variant, "id")?;
    let revision = text(&input.variant, "revision")?;
    let row=t.query_one("SELECT p.id,r.revision FROM arena_catalog.proto p JOIN arena_catalog.proto_revision r ON r.id=p.head_revision_id WHERE p.robot_version_id=$1 AND p.proto_key=$2 AND p.deleted_at IS NULL FOR UPDATE OF p",&[&input.version,&key]).map_err(StorageError::from)?;
    let proto: i64 = row.get(0);
    ensure!(row.get::<_, String>(1) == revision, StorageError::Conflict);
    let program_revision: Option<i64> = t
        .query_one(
            "SELECT program_revision_id FROM arena_catalog.robot_version WHERE id=$1",
            &[&input.version],
        )
        .map_err(StorageError::from)?
        .get(0);
    let prior=t.query_opt("SELECT id FROM arena_catalog.proto_revision WHERE proto_id=$1 AND revision=$2 AND program_revision_id IS NOT DISTINCT FROM $3",&[&proto,&revision,&program_revision]).map_err(StorageError::from)?;
    let id = if let Some(row) = prior {
        row.get::<_, i64>(0)
    } else {
        insert_proto(t, proto, input)?
    };
    t.execute(
        "UPDATE arena_catalog.proto SET head_revision_id=$2 WHERE id=$1",
        &[&proto, &id],
    )
    .map_err(StorageError::from)?;
    Ok(())
}

impl Postgres {
    pub fn base_hardware(&self, version: i64) -> Result<Option<Value>> {
        self.access(move|c|{
   let mut t=c.transaction().map_err(StorageError::from)?;
   let v=t.query_one("SELECT * FROM arena_catalog.robot_version WHERE id=$1",&[&version]).map_err(StorageError::from)?;
   if !v.get::<_,bool>("has_hardware"){return Ok(None);}
   let id:i64=t.query_one("SELECT head_revision_id FROM arena_catalog.proto WHERE robot_version_id=$1 AND proto_key='default'",&[&version]).map_err(StorageError::from)?.get(0);
   let mut h=json!({"devices":{"schema_version":1,"joints":v.get::<_,Vec<String>>("joints"),"command_timeout_ms":v.get::<_,i64>("command_timeout_ms"),"sample_timeout_ms":v.get::<_,i64>("sample_timeout_ms"),"motors":[]},"models":[],"imus":[],"remotes":[],"cameras":[],"lidars":[],"electromagnets":[]});
   for m in motor_rows(&mut t,id,false)? {h["devices"]["motors"].as_array_mut().unwrap().push(read_motor(&m));}
   for r in t.query("SELECT component_type,parameters FROM arena_catalog.proto_component WHERE proto_revision_id=$1 AND component_type IN ('imu','remote','camera','lidar')",&[&id]).map_err(StorageError::from)? {
    let params:Value=r.get("parameters");if let Some(base)=params.get("base") {let ty=match r.get::<_,&str>("component_type"){"imu"=>"imus","remote"=>"remotes","camera"=>"cameras",_=>"lidars"};h[ty].as_array_mut().unwrap().push(base.clone());}
   }
   for r in t.query("SELECT parameters FROM arena_catalog.proto_component WHERE proto_revision_id=$1 AND component_type='custom' AND entry_key LIKE 'electromagnet:%' ORDER BY entry_key",&[&id]).map_err(StorageError::from)? {
    let params:Value=r.get("parameters");if let Some(base)=params.get("base") { h["electromagnets"].as_array_mut().unwrap().push(base.clone()); }
   }
   for m in t.query("SELECT m.model_key,m.builtin,r.* FROM arena_catalog.proto_model_snapshot s JOIN arena_catalog.device_model_revision r ON r.id=s.device_model_revision_id JOIN arena_catalog.device_model m ON m.id=r.device_model_id WHERE s.proto_revision_id=$1 AND s.definition_override ORDER BY s.position",&[&id]).map_err(StorageError::from)? {h["models"].as_array_mut().unwrap().push(serde_json::to_value(decode(&m)?.definition)?);}
   t.commit().map_err(StorageError::from)?;Ok(Some(h))
  })
    }
}
