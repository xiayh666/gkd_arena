mod support;
use serde_json::json;
use support::{Fixture, start, status};
// 同名CAN、PTY和UDP端口在两台机器人内独立创建，程序收到选中接口参数。
#[test]
fn interface_declarations_reach_isolated_programs() {
    let script = "import os,json,socket,time; c=json.loads(os.environ['ARENA_INTERFACES']); assert c['can'][0]['name']=='drive_bus'; assert c['serial'][0]['baud_rate']==230400; can=socket.socket(socket.AF_CAN,socket.SOCK_RAW,socket.CAN_RAW); can.bind(('drive_bus',)); assert os.path.exists('/dev/tty_ui'); s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.bind(('127.0.0.1',19350)); open('/work/interfaces-ok','w').write('isolated'); time.sleep(60)";
    let programs = json!([{"id":"observer","command":["/usr/bin/python3","-c",script],"interfaces":["drive_bus","tty_ui","vision"]}]);
    let fixture = Fixture::new(programs.clone(), 2);
    fixture.write("robot.json",json!({"config_version":1,"id":"fixture","model":{"prototype":"Fixture.proto"},"can_buses":["drive_bus"],"serial_ports":["tty_ui"],"programs":programs,"interfaces":{"can":[{"name":"drive_bus","bitrate":1000000}],"serial":[{"name":"tty_ui","baud_rate":230400,"data_bits":8,"stop_bits":1,"parity":"none"}],"network":[{"name":"vision","protocol":"udp","address":"127.0.0.1","port":19350}]}}));
    let mut manager = fixture.manager();
    start(&mut manager, &fixture);
    let state = status(&manager);
    for id in ["robot-0", "robot-1"] {
        let marker = fixture.work(&state, id).join("interfaces-ok");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !marker.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(marker.exists(), "{}", fixture.diagnostic());
        assert_eq!(std::fs::read_to_string(marker).unwrap(), "isolated");
    }
    manager.stop();
}
