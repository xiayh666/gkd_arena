use arena_core::{ApiError, Health, RuntimeStatus};
use std::path::Path;

// 真实 HTTP 健康和状态必须区分管理进程运行与设备、物理仿真就绪。
#[tokio::test]
async fn management_status_and_unsupported_execution() {
    let config = arena_config::load(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../configs/platform.json"),
    )
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            arena_runtime::router(arena_runtime::Operations::new(
                config,
                arena_robot_runtime::Options::local().unwrap(),
            )),
        )
        .await
        .unwrap()
    });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let page = client
        .get(format!("http://{address}/"))
        .send()
        .await
        .unwrap();
    if Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../frontend/dist/index.html")
        .exists()
    {
        assert_eq!(page.status(), 200);
        assert!(
            page.headers()["content-type"]
                .to_str()
                .unwrap()
                .contains("text/html")
        );
        let html = page.text().await.unwrap();
        assert!(html.contains("/assets/"));
        let detail = client
            .get(format!("http://{address}/devices/DJI_GM6020"))
            .send()
            .await
            .unwrap();
        assert_eq!(detail.status(), 200);
        assert!(
            detail.headers()["content-type"]
                .to_str()
                .unwrap()
                .contains("text/html")
        );
        assert_eq!(
            client
                .get(format!("http://{address}/api/v1/missing"))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        let script_path = html
            .split("src=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap();
        let script = client
            .get(format!("http://{address}{script_path}"))
            .send()
            .await
            .unwrap();
        assert_eq!(script.status(), 200);
        assert!(
            script.headers()["content-type"]
                .to_str()
                .unwrap()
                .contains("text/javascript")
        );
    } else {
        assert_eq!(page.status(), 404);
        assert!(page.text().await.unwrap().contains("npm run build"));
    }
    // 内容目录使用显式公开字段，禁止泄漏命令、环境变量与宿主挂载。
    let catalog = client
        .get(format!("http://{address}/api/v1/catalog"))
        .send()
        .await
        .unwrap()
        .json::<serde_json::Value>()
        .await
        .unwrap();
    assert_eq!(catalog["robots"].as_array().unwrap().len(), 3);
    // 导入的步兵外观独立于运行场景，不得替换场景实例或导出宿主路径。
    let infantry = catalog["robots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["definition_id"] == "infantry")
        .unwrap();
    assert_eq!(infantry["visual"]["triangles"], 2_075_533);
    assert!(
        infantry["visual"]["url"]
            .as_str()
            .unwrap()
            .starts_with("/assets/robots/infantry-webots-")
    );
    assert_eq!(infantry["visual"]["source_kind"], "webots_proto");
    assert!(
        infantry["visual"]["model_revision"]
            .as_str()
            .is_some_and(|v| !v.is_empty())
    );
    assert!(catalog["device_models"].as_array().unwrap().len() >= 5);
    let robot = &catalog["robots"][0];
    assert!(robot.get("can_buses").is_some());
    for program in robot["programs"].as_array().unwrap() {
        assert!(program.get("environment").is_none());
        assert!(program.get("command").is_none());
    }
    assert!(robot.get("read_only_mounts").is_none());
    let health = client
        .get(format!("http://{address}/api/v1/health"))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Health>()
        .await
        .unwrap();
    assert_eq!(health.status, "ok");
    let status = client
        .get(format!("http://{address}/api/v1/status"))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<RuntimeStatus>()
        .await
        .unwrap();
    assert_eq!(status.scene.robots.len(), 2);
    assert!(!status.scene.physics_running);
    assert!(status.scene.robots.iter().all(|r| !r.programs_running));
    let response = client
        .post(format!("http://{address}/api/v1/scene/not-supported"))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 404);
    assert_eq!(
        response.json::<ApiError>().await.unwrap().code,
        "unsupported_endpoint"
    );
    server.abort();
    assert!(server.await.unwrap_err().is_cancelled());
}
