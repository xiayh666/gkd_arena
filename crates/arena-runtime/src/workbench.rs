use axum::{
    extract::Path,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use std::path::PathBuf;

pub(crate) fn root() -> PathBuf {
    std::env::var_os("ARENA_WEB_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../frontend/dist"))
}
pub(crate) fn tools_dir() -> PathBuf {
    std::env::var_os("ARENA_TOOLS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tools"))
}
pub async fn index() -> Response {
    asset("index.html".into()).await
}
pub async fn file(Path(path): Path<String>) -> Response {
    asset(format!("assets/{path}")).await
}
pub async fn experiment_file(Path(file): Path<String>) -> Response {
    if !["view.json", "cloud.bin", "patches.bin"].contains(&file.as_str()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    asset(format!("experiments/obstacles-v2/{file}")).await
}
async fn asset(path: String) -> Response {
    if path
        .split('/')
        .any(|part| part == ".." || part.starts_with('.'))
        || path.contains('\\')
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mime = if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".js") {
        "text/javascript; charset=utf-8"
    } else if path.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if path.ends_with(".webp") {
        "image/webp"
    } else if path.ends_with(".glb") {
        "model/gltf-binary"
    } else if path.ends_with(".json") {
        "application/json"
    } else {
        "application/octet-stream"
    };
    match tokio::task::spawn_blocking(move || std::fs::read(root().join(path))).await {
        Ok(Ok(bytes)) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            bytes,
        )
            .into_response(),
        _ => (
            StatusCode::NOT_FOUND,
            "Frontend build unavailable. Run: cd frontend && npm ci && npm run build",
        )
            .into_response(),
    }
}
