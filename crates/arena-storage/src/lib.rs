//! PostgreSQL management storage. Never used from a simulation/control tick.
pub mod authoring;
pub mod directory;
mod model_details;
mod proto_store;
pub mod robot_directory;
use anyhow::{Result, ensure};
use arena_devices::{CommandMode, ModelDefinition};
use postgres::{Client, Config, NoTls, Row, Transaction};
use std::{fmt, sync::mpsc, time::Duration};

const WRITE_LOCK: i64 = 0x4152454e414442;
const MIGRATION: &str = include_str!("../migrations/0001_catalog.sql");

#[derive(Debug)]
pub enum StorageError {
    Unavailable,
    Conflict,
    UnknownModel,
    ReadOnly,
    Limit,
}
impl fmt::Display for StorageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Unavailable => "database unavailable",
            Self::Conflict => "revision conflict: reload device model",
            Self::UnknownModel => "unknown device model",
            Self::ReadOnly => "built-in device model is read-only",
            Self::Limit => "too many custom device models",
        })
    }
}
impl std::error::Error for StorageError {}
// Do not expose SQL parameters, connection strings, server detail or credentials to HTTP/logs.
impl From<postgres::Error> for StorageError {
    fn from(error: postgres::Error) -> Self {
        tracing::warn!(
            sqlstate = error.code().map(|code| code.code()).unwrap_or("transport"),
            "database operation failed"
        );
        Self::Unavailable
    }
}

pub struct StoredModel {
    pub definition: ModelDefinition,
    pub revision: String,
    pub read_only: bool,
}

/// A bounded command queue owns one connection on a dedicated thread.
/// Callers wait on management blocking workers; connection creation and drop never nest Tokio runtimes.
/// Config is deliberately not Debug: it may contain a password.
type Job = Box<dyn FnOnce(&mut Client) + Send>;

pub struct Postgres {
    config: Config,
    sender: mpsc::SyncSender<Job>,
}
impl Postgres {
    pub fn connect(url: &str, builtins: &[(ModelDefinition, String)]) -> Result<Self> {
        let mut config: Config = url.parse().map_err(|_| StorageError::Unavailable)?;
        config.connect_timeout(Duration::from_secs(3));
        config.application_name("arena-management");
        let (sender, receiver) = mpsc::sync_channel::<Job>(32);
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let worker_config = config.clone();
        std::thread::Builder::new()
            .name("arena-database".into())
            .spawn(move || {
                let initialized = Self::open(&worker_config)
                    .map_err(anyhow::Error::from)
                    .and_then(|mut client| {
                        migrate(&mut client)?;
                        Ok(client)
                    });
                match initialized {
                    Ok(mut client) => {
                        if ready_tx.send(Ok(())).is_ok() {
                            for job in receiver {
                                job(&mut client);
                            }
                        }
                    }
                    Err(error) => {
                        let _ = ready_tx.send(Err(error));
                    }
                }
            })?;
        ready_rx.recv().map_err(|_| StorageError::Unavailable)??;
        let store = Self { config, sender };
        store.seed(builtins)?;
        Ok(store)
    }
    fn open(config: &Config) -> Result<Client, StorageError> {
        // Local deployment. A remote deployment must add and configure a TLS connector.
        let mut client = config.connect(NoTls)?;
        client.batch_execute("SET statement_timeout='3s'; SET lock_timeout='2s'")?;
        Ok(client)
    }
    fn access<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Client) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        let config = self.config.clone();
        self.sender
            .try_send(Box::new(move |client| {
                let result = (|| {
                    if client.is_closed() {
                        *client = Self::open(&config)?;
                    }
                    f(client)
                })();
                let _ = reply_tx.send(result);
            }))
            .map_err(|_| StorageError::Unavailable)?;
        reply_rx.recv().map_err(|_| StorageError::Unavailable)?
    }
    fn seed(&self, builtins: &[(ModelDefinition, String)]) -> Result<()> {
        let builtins = builtins.to_vec();
        self.access(move |client| {
            let mut tx = client.transaction().map_err(StorageError::from)?;
            write_lock(&mut tx)?;
            for (model, revision) in &builtins {
                if let Some(row) = current(&mut tx, &model.name)? {
                    ensure!(row.get::<_, bool>("builtin"), StorageError::Conflict);
                    ensure!(row.get::<_, Option<String>>("revision").as_deref() == Some(revision), StorageError::Conflict);
                    continue;
                }
                // Preallocate the revision ID to satisfy immutable built-in identity + deferred FK.
                let revision_id: i64 = tx.query_one("SELECT nextval(pg_get_serial_sequence('arena_catalog.device_model_revision','id'))", &[]).map_err(StorageError::from)?.get(0);
                let model_id: i64 = tx.query_one("INSERT INTO arena_catalog.device_model(model_key,builtin,head_revision_id) VALUES($1,true,$2) RETURNING id", &[&model.name,&revision_id]).map_err(StorageError::from)?.get(0);
                insert_revision(&mut tx, model_id, model, revision, Some(revision_id))?;
            }
            tx.commit().map_err(StorageError::from)?;
            Ok(())
        })
    }
    pub fn list(&self) -> Result<Vec<StoredModel>> {
        self.access(|client| client.query("SELECT m.model_key,m.builtin,r.* FROM arena_catalog.device_model m JOIN arena_catalog.device_model_revision r ON r.id=m.head_revision_id WHERE m.deleted_at IS NULL AND m.catalog_visible AND NOT EXISTS(SELECT 1 FROM arena_catalog.hidden_device_model hidden WHERE hidden.device_model_id=m.id) ORDER BY m.builtin DESC,m.model_key", &[])
            .map_err(StorageError::from)?.iter().map(decode).collect())
    }
    pub fn save(
        &self,
        model: &ModelDefinition,
        expected: Option<&str>,
        revision: &str,
    ) -> Result<()> {
        let model = model.clone();
        let expected = expected.map(str::to_owned);
        let revision = revision.to_owned();
        self.access(move |client| {
            let mut tx = client.transaction().map_err(StorageError::from)?;
            write_lock(&mut tx)?;
            save_in(&mut tx, &model, expected.as_deref(), &revision)?;
            tx.commit().map_err(StorageError::from)?;
            Ok(())
        })
    }
    pub fn delete(&self, name: &str, expected: &str) -> Result<()> {
        let name = name.to_owned();
        let expected = expected.to_owned();
        self.access(move |client| {
            let mut tx = client.transaction().map_err(StorageError::from)?;
            write_lock(&mut tx)?;
            let row = current(&mut tx, &name)?.ok_or(StorageError::UnknownModel)?;
            ensure!(!row.get::<_, bool>("deleted"), StorageError::UnknownModel);
            ensure!(
                row.get::<_, Option<String>>("revision").as_deref() == Some(expected.as_str()),
                StorageError::Conflict
            );
            let id: i64 = row.get("id");
            if row.get::<_,bool>("builtin") {
                tx.execute("INSERT INTO arena_catalog.hidden_device_model(device_model_id) VALUES($1) ON CONFLICT DO NOTHING",&[&id]).map_err(StorageError::from)?;
            } else {
                tx.execute("UPDATE arena_catalog.device_model SET deleted_at=current_timestamp WHERE id=$1",&[&id]).map_err(StorageError::from)?;
            }
            tx.commit().map_err(StorageError::from)?;
            Ok(())
        })
    }
    pub fn restore_builtin_models(&self) -> Result<()> {
        self.access(|c|{c.execute("DELETE FROM arena_catalog.hidden_device_model h USING arena_catalog.device_model m WHERE m.id=h.device_model_id AND m.builtin",&[]).map_err(StorageError::from)?;Ok(())})
    }
    /// All-or-nothing import. Identical active rows are skipped; differing/deleted identities conflict.
    pub fn import(&self, models: &[(ModelDefinition, String)]) -> Result<usize> {
        let models = models.to_vec();
        self.access(move |client| {
            let mut tx = client.transaction().map_err(StorageError::from)?;
            write_lock(&mut tx)?;
            let mut inserted = 0;
            for (model, revision) in &models {
                if let Some(row) = current(&mut tx, &model.name)? {
                    ensure!(
                        !row.get::<_, bool>("deleted")
                            && row.get::<_, Option<String>>("revision").as_deref()
                                == Some(revision),
                        StorageError::Conflict
                    );
                    continue;
                }
                save_in(&mut tx, model, None, revision)?;
                inserted += 1;
            }
            tx.commit().map_err(StorageError::from)?;
            Ok(inserted)
        })
    }
}
fn migrate(client: &mut Client) -> Result<()> {
    let mut tx = client.transaction().map_err(StorageError::from)?;
    write_lock(&mut tx)?;
    tx.batch_execute("CREATE TABLE IF NOT EXISTS public.arena_schema_migration(version integer PRIMARY KEY, installed_at timestamptz NOT NULL DEFAULT current_timestamp)").map_err(StorageError::from)?;
    let rows = tx
        .query(
            "SELECT version FROM public.arena_schema_migration ORDER BY version",
            &[],
        )
        .map_err(StorageError::from)?;
    ensure!(
        rows.iter().all(|r| (1..=10).contains(&r.get::<_, i32>(0))),
        "unsupported Arena database schema version"
    );
    if rows.is_empty() {
        let exists: bool = tx
            .query_one("SELECT to_regnamespace('arena_catalog') IS NOT NULL", &[])
            .map_err(StorageError::from)?
            .get(0);
        ensure!(
            !exists,
            "unmanaged arena_catalog schema exists; use an empty database"
        );
        tx.batch_execute(MIGRATION).map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(1)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 2) {
        tx.batch_execute(include_str!("../migrations/0002_authoring.sql"))
            .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(2)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 3) {
        tx.batch_execute(include_str!("../migrations/0003_snapshot_retention.sql"))
            .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(3)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 4) {
        tx.batch_execute(include_str!("../migrations/0004_directory.sql"))
            .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(4)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 5) {
        tx.batch_execute(include_str!("../migrations/0005_device_product.sql"))
            .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(5)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 6) {
        tx.batch_execute(include_str!("../migrations/0006_robot_directory.sql"))
            .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(6)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 7) {
        tx.batch_execute(include_str!(
            "../migrations/0007_device_library_visibility.sql"
        ))
        .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(7)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 8) {
        tx.batch_execute(include_str!("../migrations/0008_blank_robot.sql"))
            .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(8)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 9) {
        tx.batch_execute(include_str!("../migrations/0009_scene_physics.sql"))
            .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(9)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    if !rows.iter().any(|r| r.get::<_, i32>(0) == 10) {
        tx.batch_execute(include_str!("../migrations/0010_scene_transform.sql"))
            .map_err(StorageError::from)?;
        tx.execute(
            "INSERT INTO public.arena_schema_migration(version) VALUES(10)",
            &[],
        )
        .map_err(StorageError::from)?;
    }
    tx.commit().map_err(StorageError::from)?;
    Ok(())
}
fn write_lock(tx: &mut Transaction<'_>) -> Result<()> {
    tx.query_one("SELECT pg_advisory_xact_lock($1)", &[&WRITE_LOCK])
        .map_err(StorageError::from)?;
    Ok(())
}
fn current(tx: &mut Transaction<'_>, name: &str) -> Result<Option<Row>> {
    Ok(tx.query_opt("SELECT m.id,m.builtin,(m.deleted_at IS NOT NULL OR NOT m.catalog_visible OR m.head_revision_id IS NULL) AS deleted,m.head_revision_id,r.revision FROM arena_catalog.device_model m LEFT JOIN arena_catalog.device_model_revision r ON r.id=m.head_revision_id WHERE m.model_key=$1 FOR UPDATE OF m", &[&name]).map_err(StorageError::from)?)
}
fn save_in(
    tx: &mut Transaction<'_>,
    model: &ModelDefinition,
    expected: Option<&str>,
    revision: &str,
) -> Result<()> {
    let row = current(tx, &model.name)?;
    if let Some(row) = &row {
        ensure!(!row.get::<_, bool>("builtin"), StorageError::ReadOnly);
    }
    let active = row.as_ref().filter(|r| !r.get::<_, bool>("deleted"));
    let actual = active.and_then(|r| r.get::<_, Option<String>>("revision"));
    ensure!(actual.as_deref() == expected, StorageError::Conflict);
    if active.is_none() {
        let count: i64=tx.query_one("SELECT count(*) FROM arena_catalog.device_model WHERE NOT builtin AND deleted_at IS NULL AND catalog_visible", &[]).map_err(StorageError::from)?.get(0);
        ensure!(count < 128, StorageError::Limit);
    }
    let id: i64 = match &row {
        Some(row) => row.get("id"),
        None => tx
            .query_one(
                "INSERT INTO arena_catalog.device_model(model_key) VALUES($1) RETURNING id",
                &[&model.name],
            )
            .map_err(StorageError::from)?
            .get(0),
    };
    let revision_id = insert_revision(tx, id, model, revision, None)?;
    tx.execute(
        "UPDATE arena_catalog.device_model SET head_revision_id=$2,deleted_at=NULL,catalog_visible=true WHERE id=$1",
        &[&id, &revision_id],
    )
    .map_err(StorageError::from)?;
    Ok(())
}
fn insert_revision(
    tx: &mut Transaction<'_>,
    id: i64,
    model: &ModelDefinition,
    revision: &str,
    explicit_id: Option<i64>,
) -> Result<i64> {
    if let Some(row)=tx.query_opt("SELECT m.model_key,m.builtin,r.* FROM arena_catalog.device_model_revision r JOIN arena_catalog.device_model m ON m.id=r.device_model_id WHERE r.device_model_id=$1 AND r.revision=$2", &[&id,&revision]).map_err(StorageError::from)? {
        ensure!(serde_json::to_value(decode(&row)?.definition)?==serde_json::to_value(model)?,StorageError::Conflict);
        return Ok(row.get("id"));
    }
    let mode = match model.command_mode {
        CommandMode::Torque => "torque",
        CommandMode::Velocity => "velocity",
    };
    // Stable capability fields have dedicated columns; only protocol-specific options use JSONB.
    let result=if let Some(revision_id)=explicit_id {
        tx.query_one("INSERT INTO arena_catalog.device_model_revision(id,device_model_id,revision,driver_key,command_mode,command_limit,reduction,torque_nm_at_limit,parameter_source,parameters,product_key) OVERRIDING SYSTEM VALUE VALUES($11,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", &[&id,&revision,&model.protocol,&mode,&model.command_limit,&model.reduction,&model.torque_nm_at_limit,&model.parameter_source,&model.parameters,&model.product_key,&revision_id])
    } else {
        tx.query_one("INSERT INTO arena_catalog.device_model_revision(device_model_id,revision,driver_key,command_mode,command_limit,reduction,torque_nm_at_limit,parameter_source,parameters,product_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", &[&id,&revision,&model.protocol,&mode,&model.command_limit,&model.reduction,&model.torque_nm_at_limit,&model.parameter_source,&model.parameters,&model.product_key])
    }.map_err(StorageError::from)?;
    Ok(result.get(0))
}
fn decode(row: &Row) -> Result<StoredModel> {
    let mode: &str = row.get("command_mode");
    let command_mode = match mode {
        "torque" => CommandMode::Torque,
        "velocity" => CommandMode::Velocity,
        _ => return Err(StorageError::Unavailable.into()),
    };
    Ok(StoredModel {
        definition: ModelDefinition {
            name: row.get("model_key"),
            product_key: row.get("product_key"),
            protocol: row.get("driver_key"),
            command_mode,
            command_limit: row.get("command_limit"),
            reduction: row.get("reduction"),
            torque_nm_at_limit: row.get("torque_nm_at_limit"),
            parameter_source: row.get("parameter_source"),
            parameters: row.get("parameters"),
        },
        revision: row.get("revision"),
        read_only: row.get("builtin"),
    })
}
