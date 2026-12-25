//! Revision lineage and actual component/scene usage from normalized foreign keys.
use crate::{Postgres, StorageError, decode};
use anyhow::{Result, ensure};
use serde_json::{Value, json};
impl Postgres {
    pub fn model_details(&self, name: &str) -> Result<Value> {
        let name = name.to_owned();
        self.access(move|c|{
            let mut tx=c.transaction().map_err(StorageError::from)?;
            let model=tx.query_opt("SELECT id,head_revision_id,(deleted_at IS NOT NULL OR EXISTS(SELECT 1 FROM arena_catalog.hidden_device_model h WHERE h.device_model_id=device_model.id)) AS deleted FROM arena_catalog.device_model WHERE model_key=$1 AND catalog_visible",&[&name]).map_err(StorageError::from)?;
            ensure!(model.is_some(),StorageError::UnknownModel);let model=model.unwrap();
            let id:i64=model.get(0);let head:Option<i64>=model.get(1);
            let history=tx.query("SELECT m.model_key,m.builtin,r.* FROM arena_catalog.device_model_revision r JOIN arena_catalog.device_model m ON m.id=r.device_model_id WHERE m.id=$1 ORDER BY r.id DESC",&[&id]).map_err(StorageError::from)?.iter().map(|r|{
                let entry=decode(r)?;
                Ok(json!({"definition":entry.definition,"revision":entry.revision,"is_current":Some(r.get::<_,i64>("id"))==head}))
            }).collect::<Result<Vec<_>>>()?;
            let usage=tx.query("SELECT l.library_key,robot.robot_key,v.version,p.proto_key,r.display_name,r.revision,COALESCE(p.deleted_at IS NULL AND p.head_revision_id=r.id,false) AS current_proto,m.revision AS model_revision,e.entry_key,e.name,COALESCE((SELECT jsonb_agg(jsonb_build_object('project',project.project_key,'scene',scene.scene_key,'instance',sr.entity_key) ORDER BY project.project_key,scene.scene_key,sr.entity_key) FROM arena_catalog.scene_robot sr JOIN arena_catalog.scene_revision saved ON saved.id=sr.scene_revision_id JOIN arena_catalog.scene scene ON scene.head_revision_id=saved.id JOIN arena_catalog.project project ON project.id=scene.project_id WHERE sr.proto_revision_id=r.id),'[]'::jsonb) AS scenes FROM arena_catalog.proto_component component JOIN arena_catalog.device_model_revision m ON m.id=component.device_model_revision_id JOIN arena_catalog.proto_entry e ON e.proto_revision_id=component.proto_revision_id AND e.entry_key=component.entry_key JOIN arena_catalog.proto_revision r ON r.id=component.proto_revision_id JOIN arena_catalog.proto p ON p.id=r.proto_id JOIN arena_catalog.robot_version v ON v.id=p.robot_version_id JOIN arena_catalog.robot robot ON robot.id=v.robot_id JOIN arena_catalog.robot_library l ON l.id=robot.library_id WHERE m.device_model_id=$1 ORDER BY l.library_key,robot.robot_key,v.version,p.proto_key,r.id DESC,e.entry_key",&[&id]).map_err(StorageError::from)?.into_iter().map(|r|json!({"library":r.get::<_,String>(0),"robot":r.get::<_,String>(1),"version":r.get::<_,String>(2),"proto_id":r.get::<_,String>(3),"proto_name":r.get::<_,String>(4),"proto_revision":r.get::<_,String>(5),"is_current_proto":r.get::<_,bool>(6),"model_revision":r.get::<_,String>(7),"component":r.get::<_,String>(8),"component_name":r.get::<_,String>(9),"scenes":r.get::<_,Value>(10)})).collect::<Vec<_>>();
            let deleted:bool=model.get("deleted");
            tx.commit().map_err(StorageError::from)?;
            Ok(json!({"history":history,"usage":usage,"usage_available":true,"history_available":true,"deleted":deleted}))
        })
    }
}
