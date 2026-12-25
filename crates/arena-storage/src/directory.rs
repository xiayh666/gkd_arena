//! Public directory identities and dependency edges; deployment paths never enter this projection.
use crate::{Postgres, StorageError, write_lock};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Dependency {
    pub alias: String,
    pub library: String,
    pub robot: String,
    pub version: String,
    pub version_id: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub active_scene: Option<String>,
    pub dependencies: Vec<Dependency>,
    pub scenes: Vec<String>,
    pub versions: Vec<Dependency>,
}
impl Postgres {
    pub fn register_project_library(&self, project: &str, library: Option<&str>) -> Result<()> {
        let project = project.to_owned();
        let library = library.map(str::to_owned);
        self.access(move|c|{
            let mut tx=c.transaction().map_err(StorageError::from)?;write_lock(&mut tx)?;
            let row=tx.query_one("INSERT INTO arena_catalog.project(project_key) VALUES($1) ON CONFLICT(project_key) DO UPDATE SET project_key=excluded.project_key RETURNING id,imported",&[&project]).map_err(StorageError::from)?;
            ensure!(!row.get::<_,bool>(1),"directory already initialized");
            if let Some(library)=library {
                let l:i64=tx.query_one("INSERT INTO arena_catalog.robot_library(library_key) VALUES($1) ON CONFLICT(library_key) DO UPDATE SET library_key=excluded.library_key RETURNING id",&[&library]).map_err(StorageError::from)?.get(0);
                tx.execute("INSERT INTO arena_catalog.project_library(project_id,library_id) VALUES($1,$2) ON CONFLICT DO NOTHING",&[&row.get::<_,i64>(0),&l]).map_err(StorageError::from)?;
            }
            tx.commit().map_err(StorageError::from)?;Ok(())
        })
    }
    pub fn project_directory(&self, project: &str) -> Result<Project> {
        let project = project.to_owned();
        self.access(move |c| {
            let mut tx = c.transaction().map_err(StorageError::from)?;
            let row = tx.query_opt("SELECT id,active_scene,imported FROM arena_catalog.project WHERE project_key=$1", &[&project]).map_err(StorageError::from)?.context("unknown database project")?;
            ensure!(row.get::<_,bool>("imported"), "database project import is incomplete");
            let id: i64 = row.get("id");
            let dependencies = tx.query("SELECT d.alias,l.library_key,r.robot_key,v.version,v.id FROM arena_catalog.project_robot_dependency d JOIN arena_catalog.robot_version v ON v.id=d.robot_version_id JOIN arena_catalog.robot r ON r.id=v.robot_id JOIN arena_catalog.robot_library l ON l.id=r.library_id WHERE d.project_id=$1 AND v.deleted_at IS NULL ORDER BY d.alias", &[&id]).map_err(StorageError::from)?.into_iter().map(|r|Dependency{alias:r.get(0),library:r.get(1),robot:r.get(2),version:r.get(3),version_id:r.get(4)}).collect();
            let scenes=tx.query("SELECT scene_key FROM arena_catalog.scene WHERE project_id=$1 AND head_revision_id IS NOT NULL ORDER BY scene_key", &[&id]).map_err(StorageError::from)?.into_iter().map(|r|r.get(0)).collect();
            let versions=tx.query("SELECT l.library_key,r.robot_key,v.version,v.id FROM arena_catalog.robot_library l JOIN arena_catalog.robot r ON r.library_id=l.id JOIN arena_catalog.robot_version v ON v.robot_id=r.id WHERE v.deleted_at IS NULL ORDER BY l.library_key,r.robot_key,v.version", &[]).map_err(StorageError::from)?.into_iter().map(|r|Dependency{alias:String::new(),library:r.get(0),robot:r.get(1),version:r.get(2),version_id:r.get(3)}).collect();
            let result=Project{id:project,active_scene:row.get("active_scene"),dependencies,scenes,versions};
            tx.commit().map_err(StorageError::from)?;
            Ok(result)
        })
    }
    pub fn set_initial_scene(&self, project: &str, scene: &str) -> Result<()> {
        let project = project.to_owned();
        let scene = scene.to_owned();
        self.access(move |c| {
            let mut tx = c.transaction().map_err(StorageError::from)?;
            write_lock(&mut tx)?;
            let row = tx
                .query_one(
                    "SELECT imported FROM arena_catalog.project WHERE project_key=$1",
                    &[&project],
                )
                .map_err(StorageError::from)?;
            ensure!(!row.get::<_, bool>(0), "directory already initialized");
            tx.execute(
                "UPDATE arena_catalog.project SET active_scene=$2 WHERE project_key=$1",
                &[&project, &scene],
            )
            .map_err(StorageError::from)?;
            tx.commit().map_err(StorageError::from)?;
            Ok(())
        })
    }
    pub fn directory(&self) -> Result<Value> {
        self.access(move |c| {
            let mut tx=c.transaction().map_err(StorageError::from)?;
            let libraries=tx.query("SELECT l.library_key,r.robot_key,v.version FROM arena_catalog.robot_library l LEFT JOIN arena_catalog.robot r ON r.library_id=l.id LEFT JOIN arena_catalog.robot_version v ON v.robot_id=r.id WHERE v.id IS NOT NULL AND v.deleted_at IS NULL ORDER BY l.library_key,r.robot_key,v.version", &[]).map_err(StorageError::from)?.into_iter().map(|r|json!({"library":r.get::<_,String>(0),"robot":r.get::<_,Option<String>>(1),"version":r.get::<_,Option<String>>(2)})).collect::<Vec<_>>();
            let projects=tx.query("SELECT project_key,active_scene FROM arena_catalog.project WHERE imported ORDER BY project_key", &[]).map_err(StorageError::from)?.into_iter().map(|r|json!({"id":r.get::<_,String>(0),"active_scene":r.get::<_,Option<String>>(1)})).collect::<Vec<_>>();
            let dependencies=tx.query("SELECT p.project_key,d.alias,l.library_key,r.robot_key,v.version FROM arena_catalog.project_robot_dependency d JOIN arena_catalog.project p ON p.id=d.project_id JOIN arena_catalog.robot_version v ON v.id=d.robot_version_id JOIN arena_catalog.robot r ON r.id=v.robot_id JOIN arena_catalog.robot_library l ON l.id=r.library_id WHERE p.imported AND v.deleted_at IS NULL ORDER BY p.project_key,d.alias", &[]).map_err(StorageError::from)?.into_iter().map(|r|json!({"project":r.get::<_,String>(0),"alias":r.get::<_,String>(1),"library":r.get::<_,String>(2),"robot":r.get::<_,String>(3),"version":r.get::<_,String>(4)})).collect::<Vec<_>>();
            let library_ids=tx.query("SELECT library_key FROM arena_catalog.robot_library ORDER BY library_key",&[]).map_err(StorageError::from)?.into_iter().map(|r|r.get::<_,String>(0)).collect::<Vec<_>>();
            let project_libraries=tx.query("SELECT p.project_key,l.library_key FROM arena_catalog.project_library b JOIN arena_catalog.project p ON p.id=b.project_id JOIN arena_catalog.robot_library l ON l.id=b.library_id WHERE p.imported ORDER BY p.project_key,l.library_key",&[]).map_err(StorageError::from)?.into_iter().map(|r|json!({"project":r.get::<_,String>(0),"library":r.get::<_,String>(1)})).collect::<Vec<_>>();
            tx.commit().map_err(StorageError::from)?;
            Ok(json!({"projects":projects,"libraries":library_ids,"project_libraries":project_libraries,"robot_versions":libraries,"dependencies":dependencies}))
        })
    }
}
