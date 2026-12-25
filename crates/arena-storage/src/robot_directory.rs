//! Transactional robot identities; shared resources and immutable snapshots stay normalized.
use crate::authoring::{ProtoInput, insert_programs};
use crate::{Postgres, StorageError, write_lock};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
pub struct CreateRobot {
    pub source: i64,
    pub name: String,
    pub version: String,
    pub program_revision: String,
    pub programs: Vec<Value>,
    pub snapshots: Vec<ProtoInput>,
}
impl Postgres {
    pub fn robot_model_pending(&self, version: i64) -> Result<bool> {
        self.access(move |c| {
            Ok(c.query_one(
                "SELECT model_pending FROM arena_catalog.robot_version WHERE id=$1",
                &[&version],
            )
            .map_err(StorageError::from)?
            .get(0))
        })
    }
    pub fn create_blank_robot(
        &self,
        name: &str,
        version: &str,
        mut input: ProtoInput,
        program_revision: &str,
    ) -> Result<i64> {
        let (name, version, program_revision) = (
            name.to_owned(),
            version.to_owned(),
            program_revision.to_owned(),
        );
        self.access(move |c| {
            let mut tx=c.transaction().map_err(StorageError::from)?;write_lock(&mut tx)?;
            // New identities have their own authoring library, independent of any copied product.
            let library="shared-robots".to_owned();
            let library_id:i64=tx.query_one("INSERT INTO arena_catalog.robot_library(library_key) VALUES($1) ON CONFLICT(library_key) DO UPDATE SET library_key=excluded.library_key RETURNING id", &[&library]).map_err(StorageError::from)?.get(0);
            ensure!(tx.query_opt("SELECT 1 FROM arena_catalog.robot_version v JOIN arena_catalog.robot r ON r.id=v.robot_id WHERE r.robot_key=$1 AND v.version=$2", &[&name,&version]).map_err(StorageError::from)?.is_none(), "robot identity conflict");
            let count:i64=tx.query_one("SELECT count(*) FROM arena_catalog.robot_version WHERE deleted_at IS NULL", &[]).map_err(StorageError::from)?.get(0);ensure!(count<256,"at most 256 robot versions");
            let robot:i64=tx.query_one("INSERT INTO arena_catalog.robot(library_id,robot_key) VALUES($1,$2) ON CONFLICT(library_id,robot_key) DO UPDATE SET robot_key=excluded.robot_key RETURNING id", &[&library_id,&name]).map_err(StorageError::from)?.get(0);
            let version:i64=tx.query_one("INSERT INTO arena_catalog.robot_version(robot_id,version,model_pending) VALUES($1,$2,true) RETURNING id", &[&robot,&version]).map_err(StorageError::from)?.get(0);
            let programs:i64=tx.query_one("INSERT INTO arena_catalog.version_program_revision(robot_version_id,revision) VALUES($1,$2) RETURNING id", &[&version,&program_revision]).map_err(StorageError::from)?.get(0);
            tx.execute("UPDATE arena_catalog.version_program_revision SET state='published' WHERE id=$1", &[&programs]).map_err(StorageError::from)?;
            tx.execute("UPDATE arena_catalog.robot_version SET program_revision_id=$2 WHERE id=$1", &[&version,&programs]).map_err(StorageError::from)?;
            if input.variant["visual"]["installed_model"].is_string() {
                let joints:Vec<String>=input.variant["visual"]["hinges"].as_array().into_iter().flatten()
                    .filter(|h|h["passive"]==false).filter_map(|h|h["name"].as_str().map(str::to_owned)).collect();
                tx.execute("UPDATE arena_catalog.robot_version SET has_hardware=true, joints=$2, command_timeout_ms=50,sample_timeout_ms=50 WHERE id=$1",&[&version,&joints]).map_err(StorageError::from)?;
            }
            input.version=version;
            let proto:i64=tx.query_one("INSERT INTO arena_catalog.proto(robot_version_id,proto_key) VALUES($1,'default') RETURNING id", &[&version]).map_err(StorageError::from)?.get(0);
            let revision=crate::proto_store::insert_proto(&mut tx,proto,&input)?;
            tx.execute("UPDATE arena_catalog.proto SET head_revision_id=$2 WHERE id=$1", &[&proto,&revision]).map_err(StorageError::from)?;
            if input.variant["visual"]["installed_model"].is_string() {
                input.variant["id"]="assembly".into();
                input.variant["spec"]["name"]="装配方案".into();
                let editable:i64=tx.query_one("INSERT INTO arena_catalog.proto(robot_version_id,proto_key) VALUES($1,'assembly') RETURNING id", &[&version]).map_err(StorageError::from)?.get(0);
                let head=crate::proto_store::insert_proto(&mut tx,editable,&input)?;
                tx.execute("UPDATE arena_catalog.proto SET head_revision_id=$2 WHERE id=$1",&[&editable,&head]).map_err(StorageError::from)?;
            }
            tx.commit().map_err(StorageError::from)?;Ok(version)
        })
    }
    pub fn deployment_identity(&self, version: i64) -> Result<(String, String, String)> {
        self.access(move|c|{
   let row=c.query_one("SELECT l.library_key,r.robot_key,v.version FROM arena_catalog.robot_version target JOIN arena_catalog.robot_version v ON v.id=COALESCE(target.deployment_source_id,target.id) JOIN arena_catalog.robot r ON r.id=v.robot_id JOIN arena_catalog.robot_library l ON l.id=r.library_id WHERE target.id=$1",&[&version]).map_err(StorageError::from)?;
   Ok((row.get(0),row.get(1),row.get(2)))
  })
    }
    pub fn create_robot(&self, request: CreateRobot) -> Result<i64> {
        self.access(move|c|{
   let mut tx=c.transaction().map_err(StorageError::from)?;write_lock(&mut tx)?;
   let source=tx.query_opt("SELECT v.*,r.library_id FROM arena_catalog.robot_version v JOIN arena_catalog.robot r ON r.id=v.robot_id WHERE v.id=$1 AND v.deleted_at IS NULL FOR UPDATE OF v",&[&request.source]).map_err(StorageError::from)?.context("unknown source robot")?;
   let source_program:Option<i64>=source.get("program_revision_id");
   let prior=tx.query_opt("SELECT revision FROM arena_catalog.version_program_revision WHERE id=$1",&[&source_program]).map_err(StorageError::from)?;
   ensure!(prior.is_some_and(|r|r.get::<_,String>(0)==request.program_revision),StorageError::Conflict);
   let heads=tx.query("SELECT p.proto_key,r.revision FROM arena_catalog.proto p JOIN arena_catalog.proto_revision r ON r.id=p.head_revision_id WHERE p.robot_version_id=$1 AND p.deleted_at IS NULL",&[&request.source]).map_err(StorageError::from)?;
   ensure!(heads.len()==request.snapshots.len() && heads.iter().all(|r| request.snapshots.iter().any(|s|s.variant["id"]==r.get::<_,String>(0)&&s.variant["revision"]==r.get::<_,String>(1))),StorageError::Conflict);
   ensure!(request.snapshots.iter().any(|s|s.variant["id"]=="default"),"source has no default PROTO");
   let lib:i64=tx.query_one("INSERT INTO arena_catalog.robot_library(library_key) VALUES('shared-robots') ON CONFLICT(library_key) DO UPDATE SET library_key=excluded.library_key RETURNING id",&[]).map_err(StorageError::from)?.get(0);
   let duplicate=tx.query_opt("SELECT v.id FROM arena_catalog.robot_version v JOIN arena_catalog.robot r ON r.id=v.robot_id WHERE r.robot_key=$1 AND v.version=$2",&[&request.name,&request.version]).map_err(StorageError::from)?;
   ensure!(duplicate.is_none(),"robot identity conflict: choose another name or version");
   let count:i64=tx.query_one("SELECT count(*) FROM arena_catalog.robot_version WHERE deleted_at IS NULL",&[]).map_err(StorageError::from)?.get(0);ensure!(count<256,"at most 256 robot versions");
   let robot:i64=tx.query_one("INSERT INTO arena_catalog.robot(library_id,robot_key) VALUES($1,$2) ON CONFLICT(library_id,robot_key) DO UPDATE SET robot_key=excluded.robot_key RETURNING id",&[&lib,&request.name]).map_err(StorageError::from)?.get(0);
   let deployment=source.get::<_,Option<i64>>("deployment_source_id").unwrap_or(request.source);
   let version:i64=tx.query_one("INSERT INTO arena_catalog.robot_version(robot_id,version,definition_asset_id,joints,camera_mounts,has_hardware,command_timeout_ms,sample_timeout_ms,deployment_source_id,model_pending) SELECT $1,$2,definition_asset_id,joints,camera_mounts,has_hardware,command_timeout_ms,sample_timeout_ms,$3,model_pending FROM arena_catalog.robot_version WHERE id=$4 RETURNING id",&[&robot,&request.version,&deployment,&request.source]).map_err(StorageError::from)?.get(0);
   let program:i64=tx.query_one("INSERT INTO arena_catalog.version_program_revision(robot_version_id,revision) VALUES($1,$2) RETURNING id",&[&version,&request.program_revision]).map_err(StorageError::from)?.get(0);
   insert_programs(&mut tx,program,&request.programs,true)?;
   tx.execute("UPDATE arena_catalog.version_program_revision SET state='published' WHERE id=$1",&[&program]).map_err(StorageError::from)?;
   tx.execute("UPDATE arena_catalog.robot_version SET program_revision_id=$2 WHERE id=$1",&[&version,&program]).map_err(StorageError::from)?;
   for mut input in request.snapshots {
    input.version=version;
    let key=input.variant["id"].as_str().context("PROTO key missing")?;
    let proto:i64=tx.query_one("INSERT INTO arena_catalog.proto(robot_version_id,proto_key) VALUES($1,$2) RETURNING id",&[&version,&key]).map_err(StorageError::from)?.get(0);
    let revision=crate::proto_store::insert_proto(&mut tx,proto,&input)?;
    tx.execute("UPDATE arena_catalog.proto SET head_revision_id=$2 WHERE id=$1",&[&proto,&revision]).map_err(StorageError::from)?;
   }
   tx.commit().map_err(StorageError::from)?;Ok(version)
  })
    }
    pub fn robot_usage(&self, version: i64) -> Result<Value> {
        self.access(move|c|{
   let rows=c.query("SELECT project.project_key,s.scene_key,e.entity_key FROM arena_catalog.scene_robot e JOIN arena_catalog.proto_revision pr ON pr.id=e.proto_revision_id JOIN arena_catalog.proto p ON p.id=pr.proto_id JOIN arena_catalog.scene s ON s.head_revision_id=e.scene_revision_id JOIN arena_catalog.project project ON project.id=s.project_id WHERE p.robot_version_id=$1 ORDER BY project.project_key,s.scene_key,e.entity_key",&[&version]).map_err(StorageError::from)?;
   Ok(json!({"scenes":rows.iter().map(|r|json!({"project":r.get::<_,String>(0),"scene":r.get::<_,String>(1),"instance":r.get::<_,String>(2)})).collect::<Vec<_>>()}))
  })
    }
    pub fn delete_robot(&self, version: i64, expected: &str) -> Result<()> {
        let expected = expected.to_owned();
        self.access(move|c|{
   let mut tx=c.transaction().map_err(StorageError::from)?;write_lock(&mut tx)?;
   let row=tx.query_opt("SELECT r.revision FROM arena_catalog.robot_version v JOIN arena_catalog.proto p ON p.robot_version_id=v.id AND p.proto_key='default' JOIN arena_catalog.proto_revision r ON r.id=p.head_revision_id WHERE v.id=$1 AND v.deleted_at IS NULL FOR UPDATE OF v",&[&version]).map_err(StorageError::from)?.context("unknown robot version")?;
   ensure!(row.get::<_,String>(0)==expected,StorageError::Conflict);
   let used:bool=tx.query_one("SELECT EXISTS(SELECT 1 FROM arena_catalog.scene_robot e JOIN arena_catalog.proto_revision r ON r.id=e.proto_revision_id JOIN arena_catalog.proto p ON p.id=r.proto_id JOIN arena_catalog.scene s ON s.head_revision_id=e.scene_revision_id WHERE p.robot_version_id=$1)",&[&version]).map_err(StorageError::from)?.get(0);
   ensure!(!used,"robot is referenced by saved scenes; remove scene instances before deletion (conflict)");
   tx.execute("UPDATE arena_catalog.robot_version SET deleted_at=current_timestamp WHERE id=$1",&[&version]).map_err(StorageError::from)?;
   tx.execute("DELETE FROM arena_catalog.project_robot_dependency WHERE robot_version_id=$1",&[&version]).map_err(StorageError::from)?;
   tx.commit().map_err(StorageError::from)?;Ok(())
  })
    }
}
