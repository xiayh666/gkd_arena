mod support;
use serde_json::json;
use support::Fixture;

// 真正混合原生进程与Alpine镜像：依赖就绪、共享本机器人接口、双机器人隔离及停止回收。
#[test]
#[ignore = "requires local Docker alpine:3.21 and Linux namespace support"]
fn native_and_image_share_only_their_robot_environment() {
    let f = Fixture::new(
        json!([
            {"id":"control","purpose":"control","command":["/usr/bin/sh","-c","readlink /proc/self/ns/net > /work/native.net; touch /work/control.ready; sleep 60"],"ready_file":"/work/control.ready","interfaces":["can0"]},
            {"id":"navigation","purpose":"navigation","execution":{"kind":"docker_image","image":"alpine:3.21"},"command":["/bin/sh","-c","test -f /work/control.ready && cat /proc/self/status > /work/image.status && readlink /proc/self/ns/user > /work/image.user && ip link show can0 && readlink /proc/self/ns/net > /work/image.net && test ! -e /var/run/docker.sock && touch /work/image.ready; sleep 60"],"ready_file":"/work/image.ready","depends_on":["control"],"interfaces":["can0"]}
        ]),
        2,
    );
    let mut runtime = f.manager();
    runtime
        .start()
        .unwrap_or_else(|e| panic!("{e:#}{}", f.diagnostic()));
    let status = runtime.shared.lock().unwrap().status.clone();
    assert!(status.scene.robots.iter().all(|r| r.programs_running));
    let mut namespaces = Vec::new();
    for robot in &status.scene.robots {
        let work = f.work(&status, &robot.instance_id);
        let native = std::fs::read_to_string(work.join("native.net")).unwrap();
        let image = std::fs::read_to_string(work.join("image.net")).unwrap();
        assert_eq!(native, image);
        assert_eq!(
            image.trim(),
            robot.isolation.as_ref().unwrap().namespaces["net"]
        );
        assert!(work.join("image.ready").is_file());
        let user = std::fs::read_to_string(work.join("image.user")).unwrap();
        assert_eq!(
            user.trim(),
            robot.isolation.as_ref().unwrap().namespaces["user"]
        );
        let process_status = std::fs::read_to_string(work.join("image.status")).unwrap();
        for label in ["CapEff:", "CapPrm:"] {
            let line = process_status
                .lines()
                .find(|line| line.starts_with(label))
                .unwrap();
            assert_eq!(
                u64::from_str_radix(line.split_whitespace().nth(1).unwrap(), 16).unwrap(),
                0
            );
        }
        namespaces.push(image);
    }
    assert_ne!(namespaces[0], namespaces[1]);
    runtime.stop();
    assert!(
        runtime
            .shared
            .lock()
            .unwrap()
            .status
            .scene
            .robots
            .iter()
            .all(|r| !r.environment_running)
    );
}

// 缺失镜像不自动拉取，也不会留下运行中的机器人环境。
#[test]
#[ignore = "requires local Docker and Linux namespace support"]
fn missing_image_fails_before_program_execution() {
    let f = Fixture::new(
        json!([{"id":"vision","execution":{"kind":"docker_image","image":"gkd-arena-missing-image:verification"},"command":["/bin/sh"]}]),
        1,
    );
    let mut runtime = f.manager();
    let error = runtime.start().unwrap_err().to_string();
    assert!(error.contains("Docker image preparation failed"), "{error}");
    assert!(
        runtime
            .shared
            .lock()
            .unwrap()
            .status
            .scene
            .robots
            .iter()
            .all(|r| !r.environment_running)
    );
    runtime.stop();
}
