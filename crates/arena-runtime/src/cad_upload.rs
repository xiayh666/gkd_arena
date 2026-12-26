//! Only raw CAD bytes cross the HTTP boundary. Generate all resource names locally.
use super::{ApiResult, Json, StatusCode, error, project_error};
use anyhow::{Context, Result, ensure};
use axum::{body::Bytes, extract::Path};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    process::{Command, Stdio},
};

struct Staging(PathBuf);
impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) async fn upload(
    Path((format, unit)): Path<(String, String)>,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    static BUSY: std::sync::Mutex<()> = std::sync::Mutex::new(());
    if !matches!(
        (format.as_str(), unit.as_str()),
        ("stl", "m" | "mm" | "cm") | ("step", "mm")
    ) || body.is_empty()
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "invalid_model",
            "请上传 STL、STEP 或 STP 文件",
        ));
    }
    tokio::task::spawn_blocking(move || {
        let _guard = BUSY
            .try_lock()
            .map_err(|_| anyhow::anyhow!("正在转换其他模型，请稍后重试"))?;
        convert(&format, &unit, body)
    })
    .await
    .map_err(|e| project_error(e.into()))?
    .map(Json)
    .map_err(project_error)
}

fn convert(format: &str, unit: &str, body: Bytes) -> Result<Value> {
    let root = crate::project::robot_directory::model_root().canonicalize()?;
    let uploads = root.join("uploads");
    fs::create_dir_all(&uploads)?;
    let dir = uploads.join(format!(".pending-{}", arena_robot_runtime::generation()));
    fs::create_dir(&dir)?;
    let stage = Staging(dir);
    let source = stage.0.join(format!("input.{format}"));
    fs::write(&source, &body)?;
    drop(body);
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    let python = std::env::var_os("ARENA_CAD_PYTHON")
        .map(PathBuf::from)
        .unwrap_or_else(|| repo.join(".local/device-cad/bin/python"));
    let status = Command::new("timeout")
        .args(["-k", "5s", "240s"])
        .arg(python)
        .arg(crate::workbench::tools_dir().join("preview/upload_cad.py"))
        .arg(&source)
        .arg(unit)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("OPENBLAS_NUM_THREADS", "1")
        .current_dir(&stage.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .context("无法启动 CAD 转换器")?;
    ensure!(
        status.success(),
        "模型转换失败，请检查文件格式、实体和网格规模"
    );
    let proto = stage.0.join("Imported.proto");
    let visual = crate::model_preview::visual(&proto)?.context("缺少模型预览")?;
    let file = visual["url"]
        .as_str()
        .and_then(|s| s.strip_prefix("/assets/robots/"))
        .context("invalid preview")?;
    ensure!(
        !file.contains('/') && file.ends_with(".glb"),
        "invalid GLB name"
    );
    let stem = file.strip_suffix(".glb").unwrap();
    for name in [
        format!("{stem}-edges.bin"),
        format!("{stem}-edges.json"),
        file.to_owned(),
    ] {
        let path = stage.0.join(&name);
        crate::variants::publish_asset(&name, &fs::read(&path)?)?;
        fs::remove_file(path)?;
    }
    crate::model_preview::verify(&proto)?;
    let digest = visual["model_revision"]
        .as_str()
        .context("missing revision")?;
    let digest = format!("{format}-{digest}");
    let dest = uploads.join(&digest);
    if !dest.exists() {
        fs::rename(&stage.0, &dest)?;
    }
    Ok(json!({"id":format!("uploads/{digest}/Imported.proto"),"drives":0,"visual":visual}))
}
