//! Project-scoped authoring endpoints. They never load or launch a simulation.
use super::{ApiResult, Operations, project, project_error};
use axum::{
    Json,
    extract::{Path, State},
};

async fn edit<T: Send + 'static>(
    operations: Operations,
    id: String,
    f: impl FnOnce(&project::ProjectStore) -> anyhow::Result<T> + Send + 'static,
) -> ApiResult<Json<T>> {
    tokio::task::spawn_blocking(move || operations.in_project(&id, f))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}

pub(super) async fn workspace(
    State(ops): State<Operations>,
    Path(id): Path<String>,
) -> ApiResult<Json<project::Workspace>> {
    edit(ops, id, |store| {
        let mut value = store.workspace()?;
        let (key, _) = store.initial("");
        let selected = value
            .scenes
            .iter()
            .find(|s| s.key == key)
            .or_else(|| value.scenes.first())
            .ok_or_else(|| anyhow::anyhow!("project has no saved scenes"))?;
        value.loaded_scene = selected.key.clone();
        value.loaded_revision = selected.revision.clone();
        Ok(value)
    })
    .await
}
pub(super) async fn scene(
    State(ops): State<Operations>,
    Path((id, key)): Path<(String, String)>,
) -> ApiResult<Json<project::SceneDocument>> {
    edit(ops, id, move |store| store.document(&key)).await
}
pub(super) async fn save(
    State(ops): State<Operations>,
    Path((id, key)): Path<(String, String)>,
    Json(request): Json<project::Save>,
) -> ApiResult<Json<project::SceneDocument>> {
    edit(ops, id, move |store| store.save(&key, request)).await
}
pub(super) async fn validate(
    State(ops): State<Operations>,
    Path((id, key)): Path<(String, String)>,
    Json(document): Json<project::Document>,
) -> ApiResult<Json<serde_json::Value>> {
    edit(ops, id, move |store| {
        store.validate(&key, &document)?;
        Ok(serde_json::json!({"valid": true}))
    })
    .await
}
