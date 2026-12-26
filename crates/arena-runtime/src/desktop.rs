//! Loopback-only Webots companion for the hosted editor. This router is
//! served instead of the management router, never on the appliance.
use crate::{ApiResult, Command, Operations, domain_error, error, project};
use arena_core::{Operation, OperationState, ScenePhase};
use axum::{
    Json, Router,
    extract::{Path, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::RwLock;

pub const PORT: u16 = 17906;
const SITE: &str = "https://arena.xiayh.com.cn";
const PROTOCOL: &str = "arena-desktop-v1";

#[derive(Clone)]
struct Desktop {
    ops: Operations,
    binding: Arc<RwLock<Option<Binding>>>,
    host: String,
}
#[derive(Clone, Serialize)]
struct Binding {
    project: String,
    key: String,
    revision: String,
    // Non-secret generation identifier. A stale UI cannot stop a later run.
    run: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Launch {
    project: String,
    key: String,
    revision: String,
    document: project::Document,
}

pub fn router(ops: Operations, port: u16) -> Router {
    let desktop = Desktop {
        ops: ops.clone(),
        binding: Default::default(),
        host: format!("127.0.0.1:{port}"),
    };
    let controls = Router::new()
        .route(
            "/api/v1/robots/{robot}/can/{generation}/{cursor}",
            get(crate::can_frames),
        )
        .route(
            "/api/v1/robots/{robot}/remotes/{receiver}",
            post(crate::remote),
        )
        .route(
            "/api/v1/robots/{robot}/programs/{program}/{action}",
            post(crate::program_action),
        )
        .route(
            "/api/v1/robots/{robot}/navigation",
            get(crate::navigation_view),
        )
        .route(
            "/api/v1/robots/{robot}/navigation/mission",
            post(crate::navigation_mission),
        )
        .route(
            "/api/v1/robots/{robot}/arm-positions",
            get(crate::arm_positions),
        )
        .route(
            "/api/v1/robots/{robot}/electromagnets",
            get(crate::electromagnets),
        )
        .route(
            "/api/v1/catalog",
            get(|State(ops): State<Operations>| async move { Json(ops.active_catalog()) }),
        )
        .route("/api/v1/operations/{id}", get(operation))
        .route("/api/v1/scene/stop", post(stop))
        .with_state(ops)
        .route_layer(middleware::from_fn_with_state(desktop.clone(), same_run));
    Router::new()
        .route("/api/v1/status", get(status))
        .route("/api/v1/scene/start", post(start))
        .with_state(desktop.clone())
        .merge(controls)
        .layer(middleware::from_fn_with_state(desktop, browser))
}

async fn browser(State(desktop): State<Desktop>, req: Request, next: Next) -> Response {
    let headers = req.headers();
    if headers.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(&desktop.host)
        || headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) != Some(SITE)
        || headers.get_all(header::ORIGIN).iter().count() != 1
        || req.uri().query().is_some()
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut res = if req.method() == Method::OPTIONS {
        let mut res = StatusCode::NO_CONTENT.into_response();
        let out = res.headers_mut();
        out.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, POST"),
        );
        out.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            HeaderValue::from_static("content-type, x-arena-desktop, x-arena-run"),
        );
        out.insert(
            header::ACCESS_CONTROL_MAX_AGE,
            HeaderValue::from_static("600"),
        );
        out.insert(
            "access-control-allow-private-network",
            HeaderValue::from_static("true"),
        );
        res
    } else if headers.get("x-arena-desktop").and_then(|v| v.to_str().ok()) == Some(PROTOCOL)
        && matches!(*req.method(), Method::GET | Method::POST)
    {
        next.run(req).await
    } else {
        StatusCode::FORBIDDEN.into_response()
    };
    let h = res.headers_mut();
    h.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static(SITE),
    );
    h.insert(header::VARY, HeaderValue::from_static("Origin"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

// Keep the read guard until dispatch completes. Starting a new scene takes
// the write guard so a checked command cannot cross a run boundary.
async fn same_run(State(desktop): State<Desktop>, req: Request, next: Next) -> Response {
    let current = desktop.binding.read().await;
    let run = req
        .headers()
        .get("x-arena-run")
        .and_then(|v| v.to_str().ok());
    if current
        .as_ref()
        .is_none_or(|binding| Some(binding.run.as_str()) != run)
    {
        return error(
            StatusCode::CONFLICT,
            "stale_run",
            "本机仿真已切换，请刷新状态。",
        )
        .into_response();
    }
    next.run(req).await
}

async fn status(State(desktop): State<Desktop>) -> Json<serde_json::Value> {
    let binding = desktop.binding.read().await;
    let mut scene = desktop.ops.status().scene;
    let mut active = binding.as_ref();
    if let Some(current) = active {
        let pending = desktop
            .ops
            .operation(&current.run)
            .is_ok_and(|op| matches!(op.state, OperationState::Queued | OperationState::Running));
        if pending && matches!(scene.phase, ScenePhase::Configured | ScenePhase::Stopped) {
            scene.phase = ScenePhase::Starting;
        } else if matches!(scene.phase, ScenePhase::Configured | ScenePhase::Stopped) {
            active = None;
        }
    }
    Json(serde_json::json!({"protocol":PROTOCOL,"binding":active,"scene":scene}))
}

async fn start(
    State(desktop): State<Desktop>,
    Json(req): Json<Launch>,
) -> ApiResult<(StatusCode, Json<Operation>)> {
    if req.revision.is_empty() || req.revision.len() > 128 || req.project.len() > 128 {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "invalid_scene",
            "请先保存有效场景。",
        ));
    }
    // A duplicate request cannot silently queue behind another launch.
    let mut current = desktop
        .binding
        .clone()
        .try_write_owned()
        .map_err(|_| domain_error(crate::OperationError::Busy))?;
    tokio::task::spawn_blocking(move || {
        let Launch {
            project,
            key,
            revision,
            document,
        } = req;
        desktop
            .ops
            .prepare_desktop(&project, &key, &revision, &document)
            .map_err(|e| {
                tracing::warn!(error=%e,"desktop scene validation failed");
                let reason = e.to_string();
                let message = if reason.contains("stop the scene") || reason.contains("busy") {
                    "本机正在运行其他场景，请先停止。"
                } else if reason.contains("world") {
                    "本机场地缺失或版本不一致，请同步场地资源。"
                } else if reason.contains("robot") || reason.contains("variant") {
                    "本机机器人定义或模型版本不一致，请同步对应 PROTO 和资源。"
                } else {
                    "本机无法加载该场景，请检查本机项目、资源和电控配置。"
                };
                error(StatusCode::CONFLICT, "desktop_scene", message)
            })?;
        let op = desktop.ops.submit(Command::Start).map_err(domain_error)?;
        *current = Some(Binding {
            project,
            key,
            revision,
            run: op.id.clone(),
        });
        Ok((StatusCode::ACCEPTED, Json(op)))
    })
    .await
    .map_err(|_| domain_error(crate::OperationError::Unavailable))?
}

async fn stop(State(ops): State<Operations>) -> ApiResult<(StatusCode, Json<Operation>)> {
    let op = ops.request_stop().map_err(domain_error)?;
    Ok((StatusCode::ACCEPTED, Json(op)))
}

async fn operation(
    State(ops): State<Operations>,
    Path(id): Path<String>,
) -> ApiResult<Json<Operation>> {
    let mut op = ops.operation(&id).map_err(domain_error)?;
    // Detailed local process paths and logs stay on the workstation.
    if let Some(reason) = &op.message {
        op.message = Some(
            if reason.contains("startup cancelled") {
                "已取消启动"
            } else if reason.contains("Webots") || reason.contains("physical devices") {
                "本机 Webots 启动失败，请检查窗口、适配器和设备反馈。"
            } else {
                "本机仿真操作失败，请查看本机运行日志。"
            }
            .into(),
        );
    }
    Ok(Json(op))
}
