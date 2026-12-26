//! HTTP adapter around a directly usable application service.
mod cad_upload;
pub mod cameras;
pub mod catalog;
pub mod desktop;
pub mod device_models;
mod lidar_visuals;
pub mod lidars;
pub mod logging;
mod model_preview;
pub mod navigation;
mod obstacle_experiment;
mod operations;
pub mod programs;
pub mod project;
mod project_edit;
mod robot_joints;
pub mod route_mission;
pub mod variants;
mod workbench;
pub use operations::{Command, OperationError, Operations, ProgramAction};

use arena_core::{
    API_VERSION, ApiError, Health, Operation, RemoteReply, RemoteRequest, RuntimeStatus,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{Request, StatusCode},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
};
use tracing::Instrument;

pub fn router(operations: Operations) -> Router {
    Router::new()
        .route(
            "/api/v1/definitions/{key}/variants/{id}/programs",
            get(variant_program_document).put(variant_program_save),
        )
        .route("/", get(workbench::index))
        .route("/assets/{*path}", get(workbench::file))
        .route(
            "/experiments/obstacles-v2/{file}",
            get(workbench::experiment_file),
        )
        .route("/api/v1/health", get(health))
        .route(
            "/api/v1/experiments/obstacles/simulate",
            post(obstacle_experiment::simulate).layer(axum::extract::DefaultBodyLimit::max(256)),
        )
        .route("/api/v1/robots/{robot}/navigation", get(navigation_view))
        .route(
            "/api/v1/robots/{robot}/navigation/mission",
            post(navigation_mission),
        )
        .route("/api/v1/status", get(status))
        .route("/api/v1/catalog", get(catalog))
        .route("/api/v1/directory", get(directory))
        .route("/api/v1/device-models", get(device_model_list))
        .route("/api/v1/robot-models", get(robot_models))
        .route(
            "/api/v1/robot-models/upload/{format}/{unit}",
            post(cad_upload::upload).layer(axum::extract::DefaultBodyLimit::max(320 * 1024 * 1024)),
        )
        .route("/api/v1/robots", post(robot_create))
        .route("/api/v1/robots/{key}", axum::routing::delete(robot_delete))
        .route("/api/v1/robots/{key}/usage", get(robot_usage))
        .route(
            "/api/v1/device-models/restore-builtins",
            post(device_restore_builtins),
        )
        .route("/api/v1/device-protocols", get(device_protocols))
        .route(
            "/api/v1/device-models/{name}/details",
            get(device_model_details),
        )
        .route(
            "/api/v1/device-models/{name}",
            axum::routing::put(device_model_save).delete(device_model_delete),
        )
        .route(
            "/api/v1/robots/{robot}/can/{generation}/{cursor}",
            get(can_frames),
        )
        .route("/api/v1/robots/{robot}/arm-positions", get(arm_positions))
        .route("/api/v1/robots/{robot}/electromagnets", get(electromagnets))
        .route("/api/v1/projects/{id}", get(project_edit::workspace))
        .route(
            "/api/v1/projects/{id}/scenes/{key}",
            get(project_edit::scene).put(project_edit::save),
        )
        .route(
            "/api/v1/projects/{id}/scenes/{key}/validate",
            post(project_edit::validate),
        )
        .route("/api/v1/project", get(project_workspace))
        .route("/api/v1/projects/{id}/load", post(project_select))
        .route("/api/v1/definitions/{key}/variants", get(variant_list))
        .route(
            "/api/v1/definitions/{key}/variants/{id}",
            axum::routing::put(variant_save).delete(variant_delete),
        )
        .route(
            "/api/v1/definitions/{key}/programs",
            get(program_document).put(program_save),
        )
        .route(
            "/api/v1/project/scenes/{key}",
            get(project_scene).put(project_save),
        )
        .route(
            "/api/v1/project/scenes/{key}/validate",
            post(project_validate),
        )
        .route("/api/v1/project/scenes/{key}/load", post(project_load))
        .route("/api/v1/scene/{action}", post(scene_action))
        .route(
            "/api/v1/robots/{robot}/programs/{program}/{action}",
            post(program_action),
        )
        .route("/api/v1/robots/{robot}/remotes/{receiver}", post(remote))
        .route("/api/v1/operations/{id}", get(operation))
        .fallback(frontend_fallback)
        .layer(middleware::from_fn(trace_request))
        .with_state(operations)
}

async fn trace_request(request: Request<axum::body::Body>, next: Next) -> Response {
    // Do not log query strings, headers or request bodies (they may contain credentials).
    let span = tracing::debug_span!("http_request", method = %request.method(), path = %request.uri().path());
    async move {
        let started = std::time::Instant::now();
        let response = next.run(request).await;
        tracing::debug!(
            status = response.status().as_u16(),
            elapsed_ms = started.elapsed().as_millis() as u64,
            "request completed"
        );
        response
    }
    .instrument(span)
    .await
}

async fn directory(State(operations): State<Operations>) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.directory())
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "directory_error",
                "directory task failed",
            )
        })?
        .map(Json)
        .map_err(project_error)
}
async fn health() -> Json<Health> {
    Json(Health {
        api_version: API_VERSION,
        service: "arena-runtime".into(),
        status: "ok".into(),
    })
}
async fn status(State(operations): State<Operations>) -> Json<RuntimeStatus> {
    Json(operations.status())
}
type ApiResult<T> = Result<T, (StatusCode, Json<ApiError>)>;
fn error(status: StatusCode, code: &str, message: &str) -> (StatusCode, Json<ApiError>) {
    (
        status,
        Json(ApiError {
            code: code.into(),
            message: message.into(),
        }),
    )
}
fn domain_error(value: OperationError) -> (StatusCode, Json<ApiError>) {
    let (status, code) = match value {
        OperationError::Busy => (StatusCode::CONFLICT, "operation_in_progress"),
        OperationError::Closing => (StatusCode::SERVICE_UNAVAILABLE, "runtime_closing"),
        OperationError::Unavailable => (StatusCode::SERVICE_UNAVAILABLE, "runtime_unavailable"),
        OperationError::UnknownProgram => (StatusCode::NOT_FOUND, "unknown_program"),
        OperationError::UnknownOperation => (StatusCode::NOT_FOUND, "unknown_operation"),
        OperationError::NoExecutor => (
            StatusCode::INTERNAL_SERVER_ERROR,
            "runtime_executor_unavailable",
        ),
    };
    error(status, code, &value.to_string())
}
async fn scene_action(
    State(operations): State<Operations>,
    Path(action): Path<String>,
) -> ApiResult<(StatusCode, Json<Operation>)> {
    let command = match action.as_str() {
        "start" => Command::Start,
        "stop" => Command::Stop,
        _ => {
            return Err(error(
                StatusCode::NOT_FOUND,
                "unsupported_endpoint",
                "unknown scene action",
            ));
        }
    };
    (if matches!(command, Command::Stop)
        && operations
            .status()
            .capabilities
            .iter()
            .any(|c| c == "webots_physics")
    {
        operations.request_stop()
    } else {
        operations.submit(command)
    })
    .map(|value| (StatusCode::ACCEPTED, Json(value)))
    .map_err(domain_error)
}
async fn program_action(
    State(operations): State<Operations>,
    Path((robot, program, action)): Path<(String, String, String)>,
) -> ApiResult<(StatusCode, Json<Operation>)> {
    let action = match action.as_str() {
        "start" => ProgramAction::Start,
        "stop" => ProgramAction::Stop,
        "restart" => ProgramAction::Restart,
        _ => {
            return Err(error(
                StatusCode::NOT_FOUND,
                "unsupported_endpoint",
                "unknown program action",
            ));
        }
    };
    operations
        .submit(Command::Program {
            robot,
            program,
            action,
        })
        .map(|value| (StatusCode::ACCEPTED, Json(value)))
        .map_err(domain_error)
}
async fn operation(
    State(operations): State<Operations>,
    Path(id): Path<String>,
) -> ApiResult<Json<Operation>> {
    operations.operation(&id).map(Json).map_err(domain_error)
}
async fn unsupported() -> (StatusCode, Json<ApiError>) {
    error(
        StatusCode::NOT_FOUND,
        "unsupported_endpoint",
        "unknown management endpoint",
    )
}

async fn can_frames(
    State(operations): State<Operations>,
    Path((robot, generation, cursor)): Path<(String, String, u64)>,
) -> ApiResult<Json<arena_robot_runtime::can_monitor::Batch>> {
    tokio::task::spawn_blocking(move || operations.can_frames(&robot, &generation, cursor))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "can_monitor_failed",
                "CAN monitor task failed",
            )
        })?
        .map(Json)
        .map_err(|_| {
            error(
                StatusCode::CONFLICT,
                "can_monitor_inactive",
                "CAN monitor unavailable for this robot generation",
            )
        })
}

async fn arm_positions(
    State(operations): State<Operations>,
    Path(robot): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.arm_positions(&robot))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "arm_positions_task_failed",
                "status task failed",
            )
        })?
        .map(Json)
        .map_err(|e| {
            error(
                StatusCode::CONFLICT,
                "arm_positions_status_failed",
                &e.to_string(),
            )
        })
}

async fn electromagnets(
    State(operations): State<Operations>,
    Path(robot): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.electromagnets(&robot))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "electromagnet_task_failed",
                "status task failed",
            )
        })?
        .map(Json)
        .map_err(|e| {
            error(
                StatusCode::CONFLICT,
                "electromagnet_status_failed",
                &e.to_string(),
            )
        })
}

async fn remote(
    State(operations): State<Operations>,
    Path((robot, receiver)): Path<(String, String)>,
    Json(request): Json<RemoteRequest>,
) -> ApiResult<Json<RemoteReply>> {
    tokio::task::spawn_blocking(move || operations.remote(&robot, &receiver, request))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "remote_task_failed",
                "input task failed",
            )
        })?
        .map(Json)
        .map_err(|e| error(StatusCode::CONFLICT, "remote_rejected", &e.to_string()))
}

async fn catalog(State(operations): State<Operations>) -> ApiResult<Json<catalog::Catalog>> {
    tokio::task::spawn_blocking(move || operations.catalog())
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}

async fn frontend_fallback(uri: axum::http::Uri) -> Response {
    use axum::response::IntoResponse;
    if uri.path().starts_with("/api/") || uri.path().starts_with("/assets/") {
        unsupported().await.into_response()
    } else {
        workbench::index().await
    }
}

fn project_error(error: anyhow::Error) -> (StatusCode, Json<ApiError>) {
    if let Some(arena_storage::StorageError::Unavailable) =
        error.downcast_ref::<arena_storage::StorageError>()
    {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "database_unavailable",
            "database unavailable; retry after the database is restored",
        );
    }
    if let Some(arena_storage::StorageError::UnknownModel) =
        error.downcast_ref::<arena_storage::StorageError>()
    {
        return error_response(
            StatusCode::NOT_FOUND,
            "unknown_model",
            "device model not found",
        );
    }
    let message = format!("{error:#}");
    let status = if message.contains("conflict")
        || message.contains("stop the scene")
        || message.contains("busy")
    {
        StatusCode::CONFLICT
    } else {
        StatusCode::BAD_REQUEST
    };
    error_response(status, "project_error", &message)
}
fn error_response(status: StatusCode, code: &str, message: &str) -> (StatusCode, Json<ApiError>) {
    error(status, code, message)
}
async fn project_select(
    State(operations): State<Operations>,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.select_project(&id))
        .await
        .map_err(|e| project_error(e.into()))?
        .map_err(project_error)?;
    Ok(Json(serde_json::json!({"loaded":true})))
}
async fn project_workspace(
    State(operations): State<Operations>,
) -> ApiResult<Json<project::Workspace>> {
    tokio::task::spawn_blocking(move || operations.workspace())
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn project_scene(
    State(operations): State<Operations>,
    Path(key): Path<String>,
) -> ApiResult<Json<project::SceneDocument>> {
    tokio::task::spawn_blocking(move || operations.scene_document(&key))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn project_save(
    State(operations): State<Operations>,
    Path(key): Path<String>,
    Json(request): Json<project::Save>,
) -> ApiResult<Json<project::SceneDocument>> {
    tokio::task::spawn_blocking(move || operations.save_scene(&key, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn project_validate(
    State(operations): State<Operations>,
    Path(key): Path<String>,
    Json(document): Json<project::Document>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.validate_scene(&key, document))
        .await
        .map_err(|e| project_error(e.into()))?
        .map_err(project_error)?;
    Ok(Json(serde_json::json!({"valid":true})))
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct LoadScene {
    revision: Option<String>,
}
async fn project_load(
    State(operations): State<Operations>,
    Path(key): Path<String>,
    body: Option<Json<LoadScene>>,
) -> ApiResult<Json<serde_json::Value>> {
    let revision = body.and_then(|body| body.0.revision);
    tokio::task::spawn_blocking(move || operations.load_scene_revision(&key, revision.as_deref()))
        .await
        .map_err(|e| project_error(e.into()))?
        .map_err(project_error)?;
    Ok(Json(serde_json::json!({"loaded":true})))
}

async fn program_document(
    State(operations): State<Operations>,
    Path(key): Path<String>,
) -> ApiResult<Json<programs::Document>> {
    tokio::task::spawn_blocking(move || operations.programs(&key))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn program_save(
    State(operations): State<Operations>,
    Path(key): Path<String>,
    Json(request): Json<programs::Save>,
) -> ApiResult<Json<programs::Document>> {
    tokio::task::spawn_blocking(move || operations.save_programs(&key, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}

async fn variant_program_document(
    State(operations): State<Operations>,
    Path((key, id)): Path<(String, String)>,
) -> ApiResult<Json<programs::Document>> {
    tokio::task::spawn_blocking(move || operations.variant_programs(&key, &id))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn variant_program_save(
    State(operations): State<Operations>,
    Path((key, id)): Path<(String, String)>,
    Json(request): Json<programs::Save>,
) -> ApiResult<Json<programs::Document>> {
    tokio::task::spawn_blocking(move || operations.save_variant_programs(&key, &id, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}

async fn variant_list(
    State(operations): State<Operations>,
    Path(key): Path<String>,
) -> ApiResult<Json<Vec<variants::Variant>>> {
    tokio::task::spawn_blocking(move || operations.variants(&key))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn variant_save(
    State(operations): State<Operations>,
    Path((key, id)): Path<(String, String)>,
    Json(request): Json<variants::Save>,
) -> ApiResult<Json<variants::Variant>> {
    tokio::task::spawn_blocking(move || operations.save_variant(&key, &id, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}

async fn variant_delete(
    State(operations): State<Operations>,
    Path((key, id)): Path<(String, String)>,
    Json(request): Json<variants::Delete>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.delete_variant(&key, &id, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map_err(project_error)?;
    Ok(Json(serde_json::json!({"deleted":true})))
}

async fn robot_models() -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(project::robot_directory::model_choices)
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn robot_create(
    State(operations): State<Operations>,
    Json(request): Json<project::robot_directory::Create>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.create_robot(request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn robot_usage(
    State(operations): State<Operations>,
    Path(key): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.robot_usage(&key))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn robot_delete(
    State(operations): State<Operations>,
    Path(key): Path<String>,
    Json(request): Json<project::robot_directory::Delete>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.delete_robot(&key, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map_err(project_error)?;
    Ok(Json(serde_json::json!({"deleted":true})))
}
async fn device_restore_builtins(
    State(operations): State<Operations>,
) -> ApiResult<Json<device_models::Document>> {
    tokio::task::spawn_blocking(move || operations.restore_builtin_models())
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn device_protocols() -> Json<arena_devices::profiles::Protocols> {
    Json(arena_devices::profiles::Protocols {
        protocols: arena_devices::profiles::protocol_schemas(),
    })
}
async fn device_model_details(
    State(operations): State<Operations>,
    Path(name): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.device_model_details(&name))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn device_model_list(
    State(operations): State<Operations>,
) -> ApiResult<Json<device_models::Document>> {
    tokio::task::spawn_blocking(move || operations.device_models())
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn device_model_save(
    State(operations): State<Operations>,
    Path(name): Path<String>,
    Json(request): Json<device_models::Save>,
) -> ApiResult<Json<device_models::Entry>> {
    tokio::task::spawn_blocking(move || operations.save_device_model(&name, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
async fn device_model_delete(
    State(operations): State<Operations>,
    Path(name): Path<String>,
    Json(request): Json<device_models::Delete>,
) -> ApiResult<Json<serde_json::Value>> {
    tokio::task::spawn_blocking(move || operations.delete_device_model(&name, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map_err(project_error)?;
    Ok(Json(serde_json::json!({"deleted":true})))
}

async fn navigation_view(
    State(operations): State<Operations>,
    Path(robot): Path<String>,
) -> Json<navigation::View> {
    Json(
        tokio::task::spawn_blocking(move || operations.navigation(&robot))
            .await
            .unwrap_or_else(|_| navigation::View::unavailable("unavailable")),
    )
}

async fn navigation_mission(
    State(operations): State<Operations>,
    Path(robot): Path<String>,
    Json(request): Json<route_mission::Request>,
) -> ApiResult<Json<route_mission::Mission>> {
    tokio::task::spawn_blocking(move || operations.navigation_mission(&robot, request))
        .await
        .map_err(|e| project_error(e.into()))?
        .map(Json)
        .map_err(project_error)
}
