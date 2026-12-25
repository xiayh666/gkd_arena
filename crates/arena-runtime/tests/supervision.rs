mod support;
use arena_core::{ProgramPhase, RobotPhase, ScenePhase};
use serde_json::json;
use support::{Fixture, start, status, wait};

fn sleeping_programs() -> serde_json::Value {
    json!([
        {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true},
        {"id":"observer","command":["/usr/bin/sleep","60"],"depends_on":["controller"]}
    ])
}

#[test]
fn scheduling_admission_precedes_exec_and_reapplies_after_restart() {
    // Real peer credentials and exec preserve process identity; stopped status must not claim live scheduling.
    let fixture = Fixture::new(sleeping_programs(), 1);
    fixture.write(
        "platform.json",
        json!({"config_version":1,"manager_bind":"127.0.0.1:0","scene":"scene.json",
        "scheduling":{"robot-0":{"controller":{"mode":"normal"}}}}),
    );
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    let before = status(&manager);
    let observed = before.scene.robots[0].programs[0]
        .scheduling
        .as_ref()
        .unwrap();
    assert_eq!(observed.requested, "normal");
    assert!(!observed.realtime);
    assert_eq!(observed.priority, 0);
    assert!(before.scene.robots[0].programs[1].scheduling.is_none());
    manager.program("robot-0", "controller", "restart").unwrap();
    let after = status(&manager);
    assert_ne!(
        before.scene.robots[0].programs[0].namespace_pid,
        after.scene.robots[0].programs[0].namespace_pid
    );
    assert_eq!(
        after.scene.robots[0].programs[0]
            .scheduling
            .as_ref()
            .unwrap()
            .requested,
        "normal"
    );
    manager.program("robot-0", "controller", "stop").unwrap();
    assert!(
        status(&manager).scene.robots[0]
            .programs
            .iter()
            .all(|p| p.scheduling.is_none())
    );
}

#[test]
fn scheduling_rejects_undeclared_program_and_rolls_back() {
    // Even an owned peer cannot select a host scheduling policy absent from its robot's allowlist.
    let fixture = Fixture::new(
        json!([{"id":"controller","critical":true,"command":[
        "/opt/arena/worker","--scheduled-program","undeclared","--scheduling-result","/work/bad.json","--","/usr/bin/sleep","60"]}]),
        1,
    );
    fixture.write(
        "platform.json",
        json!({"config_version":1,"manager_bind":"127.0.0.1:0","scene":"scene.json",
        "scheduling":{"robot-0":{"controller":{"mode":"normal"}}}}),
    );
    let mut manager = fixture.manager();
    assert!(manager.start().is_err());
    assert!(
        status(&manager)
            .scene
            .robots
            .iter()
            .all(|r| !r.environment_running && !r.programs_running)
    );
}

// 真实双机器人环境创建独立 user/net/mount/pid namespace、vcan 和 PTY。
#[test]
fn isolated_environments_and_individual_program_lifecycle() {
    let fixture = Fixture::new(sleeping_programs(), 2);
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    let before = status(&manager);
    assert_eq!(before.scene.phase, ScenePhase::SoftwareRunning);
    assert!(!before.scene.physics_running);
    for robot in &before.scene.robots {
        assert!(robot.environment_running && robot.programs_running);
        assert!(!robot.devices_ready);
        assert_eq!(
            robot.isolation.as_ref().unwrap().can_buses,
            ["can0", "can1"]
        );
    }
    for key in ["user", "net", "mnt", "pid"] {
        assert_ne!(
            before.scene.robots[0]
                .isolation
                .as_ref()
                .unwrap()
                .namespaces[key],
            before.scene.robots[1]
                .isolation
                .as_ref()
                .unwrap()
                .namespaces[key]
        );
    }
    manager.program("robot-0", "observer", "stop").unwrap();
    let stopped = status(&manager);
    assert_eq!(
        stopped.scene.robots[0].programs[1].phase,
        ProgramPhase::Stopped
    );
    assert_eq!(
        stopped.scene.robots[0].programs[0].namespace_pid,
        before.scene.robots[0].programs[0].namespace_pid
    );
    assert!(stopped.scene.robots[1].programs_running);
    manager.program("robot-0", "observer", "start").unwrap();
    manager.program("robot-0", "observer", "restart").unwrap();
    assert_ne!(
        status(&manager).scene.robots[0].programs[1].namespace_pid,
        before.scene.robots[0].programs[1].namespace_pid
    );
    manager.program("robot-0", "controller", "stop").unwrap();
    assert_eq!(status(&manager).scene.robots[0].phase, RobotPhase::Safe);
    assert!(
        status(&manager).scene.robots[0]
            .programs
            .iter()
            .all(|p| p.namespace_pid.is_none())
    );
    assert!(manager.program("robot-0", "observer", "start").is_err());
    manager.program("robot-0", "controller", "start").unwrap();
    assert!(status(&manager).scene.robots[0].programs_running);
    manager.stop();
    assert_eq!(status(&manager).scene.phase, ScenePhase::Stopped);
    assert!(
        status(&manager)
            .scene
            .robots
            .iter()
            .all(|r| !r.environment_running)
    );
}

// 新代次不得复用旧环境；双管理器不能同时拥有同一场景。
#[test]
fn ownership_lock_and_fresh_generation() {
    let fixture = Fixture::new(sleeping_programs(), 1);
    let mut first = fixture.manager();
    let mut second = fixture.manager();
    start(&mut first, &fixture);
    let previous = status(&first).scene.robots[0]
        .isolation
        .clone()
        .unwrap()
        .generation;
    assert!(second.start().unwrap_err().to_string().contains("owned"));
    first.stop();
    start(&mut second, &fixture);
    assert_ne!(
        previous,
        status(&second).scene.robots[0]
            .isolation
            .as_ref()
            .unwrap()
            .generation
    );
}

// 同机器人内通过真实 TCP/SocketCAN 协作；双实例同端口、同路径互不覆盖。
#[test]
fn shared_ipc_inside_robot_and_private_network_files_between_robots() {
    let fixture = Fixture::new(
        json!([
            {"id":"client","command":["/usr/bin/python3","/opt/robot/assets/client.py"],"depends_on":["server"],"ready_file":"/work/client.ready"},
            {"id":"server","command":["/usr/bin/python3","/opt/robot/assets/server.py"],"critical":true,"ready_file":"/work/server.ready"}
        ]),
        2,
    );
    fixture.asset(
        "server.py",
        r#"
import os, socket, struct, time
from pathlib import Path
identity=os.readlink('/proc/self/ns/net')
for directory in ['/work','/run','/tmp']:
    Path(directory+'/same-name').write_text(identity)
tcp=socket.socket(); tcp.bind(('127.0.0.1',19091)); tcp.listen()
can=socket.socket(socket.PF_CAN,socket.SOCK_RAW,socket.CAN_RAW); can.bind(('can0',))
Path('/work/server.ready').write_text('ready')
connection,_=tcp.accept(); connection.sendall(identity.encode()); connection.close()
frame=can.recv(16)
assert struct.unpack('=IB3x8s',frame)[0]==0x123
Path('/work/can.received').write_text('received')
while True: time.sleep(.05)
"#,
    );
    fixture.asset("client.py",r#"
import os, socket, stat, struct, time
from pathlib import Path
identity=os.readlink('/proc/self/ns/net')
tcp=socket.create_connection(('127.0.0.1',19091)); assert tcp.recv(1024).decode()==identity; tcp.close()
for directory in ['/work','/run','/tmp']:
    assert Path(directory+'/same-name').read_text()==identity
can=socket.socket(socket.PF_CAN,socket.SOCK_RAW,socket.CAN_RAW); can.bind(('can0',))
can.send(struct.pack('=IB3x8s',0x123,8,b'fixture!'))
assert stat.S_ISCHR(os.stat('/dev/imu').st_mode)
fd=os.open('/dev/imu',os.O_RDWR|os.O_NOCTTY|os.O_NONBLOCK); os.close(fd)
assert not os.path.exists('/dev/ttyUSB0') and not os.path.exists('/sys') and not os.path.exists('/home')
capabilities={line.split(':')[0]:int(line.split(':')[1],16) for line in Path('/proc/self/status').read_text().splitlines() if line.startswith(('CapEff:','CapPrm:','CapBnd:'))}
assert capabilities['CapEff']==0 and capabilities['CapPrm']==0, str(capabilities)
try:
    Path('/opt/robot/assets/forbidden-write').write_text('must not write')
    raise AssertionError('software assets must be read only')
except OSError:
    pass
assert {name for _,name in socket.if_nameindex()}=={'lo','can0','can1'}
while not Path('/work/can.received').exists(): time.sleep(.01)
Path('/work/client.ready').write_text(identity)
while True: time.sleep(.05)
"#);
    let host_net = std::fs::read_link("/proc/self/ns/net").unwrap();
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    let snapshot = status(&manager);
    let first = fixture.work(&snapshot, "robot-0").join("same-name");
    let second = fixture.work(&snapshot, "robot-1").join("same-name");
    assert_ne!(
        std::fs::read_to_string(first).unwrap(),
        std::fs::read_to_string(second).unwrap()
    );
    for robot in ["robot-0", "robot-1"] {
        assert!(
            fixture
                .work(&snapshot, robot)
                .join("can.received")
                .is_file()
        );
    }
    manager.stop();
    assert_eq!(std::fs::read_link("/proc/self/ns/net").unwrap(), host_net);
}

// 非关键程序失败只按有限次数恢复，不能牵连电控或无限重启。
#[test]
fn noncritical_restart_budget_is_bounded() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true},
            {"id":"observer","command":["/usr/bin/python3","/opt/robot/assets/fail.py"],"restart":{"mode":"on_failure","max_retries":2,"backoff_ms":60}}
        ]),
        1,
    );
    fixture.asset(
        "fail.py",
        "import time\ntime.sleep(.3)\nraise SystemExit(17)\n",
    );
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    let controller_pid = status(&manager).scene.robots[0].programs[0].namespace_pid;
    wait(|| {
        let state = status(&manager);
        let program = &state.scene.robots[0].programs[1];
        program.phase == ProgramPhase::Failed && program.restart_count == 2
    });
    let state = status(&manager);
    assert_eq!(
        state.scene.robots[0].programs[0].namespace_pid,
        controller_pid
    );
    assert_eq!(state.scene.robots[0].programs[1].last_exit_code, Some(17));
    assert!(state.scene.robots[0].environment_running);
    std::thread::sleep(std::time::Duration::from_millis(250));
    assert_eq!(
        status(&manager).scene.robots[0].programs[1].restart_count,
        2
    );
}

// 关键进程退出停止本机器人整套软件，但另一个机器人继续运行。
#[test]
fn critical_failure_is_local_to_its_robot() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/python3","/opt/robot/assets/critical.py"],"critical":true},
            {"id":"observer","command":["/usr/bin/sleep","60"],"depends_on":["controller"]}
        ]),
        2,
    );
    fixture.asset("critical.py","from pathlib import Path\nimport time\nwhile not Path('/work/crash').exists(): time.sleep(.01)\nraise SystemExit(23)\n");
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    let before = status(&manager);
    std::fs::write(fixture.work(&before, "robot-0").join("crash"), "crash").unwrap();
    wait(|| status(&manager).scene.robots[0].phase == RobotPhase::Safe);
    let after = status(&manager);
    assert!(
        after.scene.robots[0]
            .programs
            .iter()
            .all(|p| p.namespace_pid.is_none())
    );
    assert_eq!(after.scene.robots[0].programs[0].last_exit_code, Some(23));
    assert!(after.scene.robots[1].programs_running);
    assert_eq!(
        after.scene.robots[1].programs[0].namespace_pid,
        before.scene.robots[1].programs[0].namespace_pid
    );
}

// 关键程序按策略重启时恢复整组依赖，超过预算后保留安全状态。
#[test]
fn critical_failure_restarts_group_with_finite_budget() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/python3","/opt/robot/assets/fail.py"],"critical":true,"restart":{"mode":"on_failure","max_retries":1,"backoff_ms":70}},
            {"id":"observer","command":["/usr/bin/sleep","60"],"depends_on":["controller"]}
        ]),
        1,
    );
    fixture.asset(
        "fail.py",
        "import time\ntime.sleep(.4)\nraise SystemExit(31)\n",
    );
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    wait(|| {
        let state = status(&manager);
        let robot = &state.scene.robots[0];
        robot.phase == RobotPhase::Safe
            && robot.programs[0].restart_count == 1
            && robot.programs[0].phase == ProgramPhase::Failed
    });
    assert!(
        status(&manager).scene.robots[0]
            .programs
            .iter()
            .all(|p| p.namespace_pid.is_none())
    );
}

// 中途启动失败要回收所有已准备环境，并释放场景所有权。
#[test]
fn startup_failure_rolls_back_environments() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true},
            {"id":"missing","command":["/opt/robot/missing"]}
        ]),
        2,
    );
    let mut manager = fixture.manager();
    assert!(manager.start().is_err());
    let snapshot = status(&manager);
    assert_eq!(snapshot.scene.phase, ScenePhase::Failed);
    wait(|| {
        status(&manager)
            .scene
            .robots
            .iter()
            .all(|r| !r.environment_running)
    });
    assert!(snapshot.scene.robots.iter().all(|r| !r.programs_running));
    let mut second = fixture.manager();
    assert!(!second.start().unwrap_err().to_string().contains("owned"));
}

// 就绪文件超时应有明确失败，不得把仅存活的进程报告成就绪。
#[test]
fn readiness_timeout_stops_software() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true,"ready_file":"/work/never.ready","startup_timeout_ms":180}
        ]),
        1,
    );
    let mut manager = fixture.manager();
    assert!(
        manager
            .start()
            .unwrap_err()
            .to_string()
            .contains("readiness timeout")
    );
    assert_eq!(status(&manager).scene.phase, ScenePhase::Failed);
    wait(|| !status(&manager).scene.robots[0].environment_running);
}

// 单程序停止必须回收主动 setsid、忽略 SIGTERM 的子孙进程。
#[test]
fn detached_descendants_are_reclaimed_on_program_stop() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true},
            {"id":"observer","command":["/usr/bin/python3","/opt/robot/assets/detach.py"],"ready_file":"/work/heartbeat"}
        ]),
        1,
    );
    fixture.asset(
        "detach.py",
        r#"
import os, signal, time
from pathlib import Path
if os.fork()==0:
    os.setsid(); signal.signal(signal.SIGTERM,signal.SIG_IGN)
    while True:
        Path('/work/heartbeat').write_text(str(time.time_ns())); time.sleep(.02)
while True: time.sleep(.1)
"#,
    );
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    let heartbeat = fixture.work(&status(&manager), "robot-0").join("heartbeat");
    manager.program("robot-0", "observer", "stop").unwrap();
    let previous = std::fs::read_to_string(&heartbeat).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(150));
    assert_eq!(std::fs::read_to_string(heartbeat).unwrap(), previous);
    assert_eq!(
        status(&manager).scene.robots[0].programs[0].phase,
        ProgramPhase::Running
    );
}

// worker 不能作为普通宿主进程误启动，必须先核验全部隔离命名空间。
#[test]
fn worker_refuses_host_namespaces_before_device_setup() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let fixture = Fixture::new(sleeping_programs(), 1);
    let loaded = arena_config::load(fixture.root.join("platform.json")).unwrap();
    let bootstrap = arena_robot_runtime::protocol::Bootstrap {
        scheduled_programs: Default::default(),
        generation: "host-guard-test".into(),
        device_link: None,
        context: Default::default(),
        host_namespaces: arena_robot_runtime::worker::namespaces().unwrap(),
        definition: loaded.robots[0].definition.clone(),
    };
    let mut child = Command::new(env!("CARGO_BIN_EXE_arena-runtime"))
        .arg("--worker-mode")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    serde_json::to_writer(&mut input, &bootstrap).unwrap();
    input.write_all(b"\n").unwrap();
    drop(input);
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("refusing to run outside an isolated")
    );
    assert!(output.stdout.is_empty());
}

// 等待后续程序就绪时也要检测已运行关键程序失败，避免长时间滞留。
#[test]
fn critical_failure_interrupts_readiness_wait() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/python3","/opt/robot/assets/fail.py"],"critical":true},
            {"id":"observer","command":["/usr/bin/sleep","60"],"depends_on":["controller"],"ready_file":"/work/never","startup_timeout_ms":4000}
        ]),
        1,
    );
    fixture.asset(
        "fail.py",
        "import time\ntime.sleep(.2)\nraise SystemExit(19)\n",
    );
    let mut manager = fixture.manager();
    let began = std::time::Instant::now();
    assert!(
        manager
            .start()
            .unwrap_err()
            .to_string()
            .contains("critical program controller exited")
    );
    assert!(began.elapsed() < std::time::Duration::from_secs(2));
    wait(|| !status(&manager).scene.robots[0].environment_running);
}

// 取得锁后的准备失败必须立即释放所有权，不能要求调用者补一次 stop。
#[test]
fn preparation_failure_releases_scene_lock() {
    let fixture = Fixture::new(sleeping_programs(), 1);
    let mut first = fixture.manager();
    // Deliberately use a directory that cannot contain the per-generation directory.
    // Atomic directory creation failure is injected by denying write permission to the owned scene root.
    std::fs::create_dir(fixture.root.join("state")).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(
        fixture.root.join("state"),
        std::fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    std::fs::create_dir(fixture.root.join("state/debug")).unwrap();
    std::fs::set_permissions(
        fixture.root.join("state/debug"),
        std::fs::Permissions::from_mode(0o500),
    )
    .unwrap();
    if unsafe { libc::geteuid() } == 0 {
        return;
    } // root bypasses directory write permissions.
    assert!(first.start().is_err());
    std::fs::set_permissions(
        fixture.root.join("state/debug"),
        std::fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let mut second = fixture.manager();
    start(&mut second, &fixture);
}

// 辅助程序重启就绪失败只回收其依赖组，关键控制程序继续运行。
#[test]
fn noncritical_restart_readiness_failure_preserves_controller() {
    let fixture = Fixture::new(
        json!([
            {"id":"controller","command":["/usr/bin/sleep","60"],"critical":true},
            {"id":"observer","command":["/usr/bin/python3","/opt/robot/assets/observer.py"],
                "depends_on":["controller"],"ready_file":"/work/observer.ready","startup_timeout_ms":200}
        ]),
        1,
    );
    fixture.asset("observer.py", "from pathlib import Path\nimport time\nif not Path('/work/fail-next').exists(): Path('/work/observer.ready').touch()\ntime.sleep(60)\n");
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    let before = status(&manager);
    let controller = before.scene.robots[0].programs[0].namespace_pid;
    std::fs::write(fixture.work(&before, "robot-0").join("fail-next"), "fail").unwrap();
    assert!(manager.program("robot-0", "observer", "restart").is_err());
    let after = status(&manager);
    assert_eq!(after.scene.robots[0].phase, RobotPhase::Running);
    assert_eq!(after.scene.robots[0].programs[0].namespace_pid, controller);
    assert_eq!(
        after.scene.robots[0].programs[0].phase,
        ProgramPhase::Running
    );
    assert_eq!(
        after.scene.robots[0].programs[1].phase,
        ProgramPhase::Failed
    );
    assert!(after.scene.robots[0].programs[1].namespace_pid.is_none());
}
