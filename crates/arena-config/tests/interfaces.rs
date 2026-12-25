use arena_config::{InterfaceConfiguration, RobotDefinition};
use serde_json::json;
fn robot() -> RobotDefinition {
    serde_json::from_value(json!({"config_version":1,"id":"robot","model":{"prototype":"Robot.proto"},"can_buses":["can0"],"serial_ports":["imu"],"programs":[{"id":"control","command":["/bin/true"],"interfaces":["can0"]}],"hardware":{"devices":{"schema_version":1,"joints":["wheel"],"motors":[{"name":"drive","model":"DJI_M3508","bus":"can0","id":1,"joint":"wheel"}],"command_timeout_ms":100,"sample_timeout_ms":100},"imus":[],"remotes":[]}})).unwrap()
}
fn interfaces() -> InterfaceConfiguration {
    serde_json::from_value(json!({"can":[{"name":"drive_bus","bitrate":1000000}],"serial":[{"name":"imu","baud_rate":115200,"data_bits":8,"stop_bits":1,"parity":"none"}],"network":[{"name":"vision","protocol":"udp","address":"127.0.0.1","port":9000}],"components":{"motor:drive":{"interface":"drive_bus","address":2}},"programs":{"control":["drive_bus","vision"]}})).unwrap()
}
// CAN重命名与电机/程序绑定作为最终配置一起校验，网络只出现在选定程序的公开参数中。
#[test]
fn interface_configuration_updates_runtime_definition() {
    let mut robot = robot();
    let config = interfaces();
    config.apply(&mut robot).unwrap();
    robot.validate().unwrap();
    assert_eq!(robot.can_buses, vec!["drive_bus"]);
    let motor = &robot.hardware.as_ref().unwrap().devices.motors[0];
    assert_eq!((&motor.bus, motor.id), (&"drive_bus".to_owned(), 2));
    let exposed: serde_json::Value =
        serde_json::from_str(&robot.programs[0].environment["ARENA_INTERFACES"]).unwrap();
    assert_eq!(exposed["network"][0]["port"], 9000);
    assert_eq!(exposed["serial"], json!([]));
}
// 不能删除仍由电机或程序引用的端点，也不能把电机连到串口。
#[test]
fn referenced_or_mistyped_interfaces_are_rejected() {
    let mut config = interfaces();
    config.components.clear();
    let mut robot = robot();
    config.apply(&mut robot).unwrap();
    assert!(robot.validate().is_err());
    config.components.insert(
        "motor:drive".into(),
        serde_json::from_value(json!({"interface":"imu"})).unwrap(),
    );
    assert!(config.apply(&mut robot).is_err());
}
// 拒绝跨类型重名、非法串口参数、重复端口和非隔离地址。
#[test]
fn endpoint_parameters_are_validated() {
    for change in [
        json!({"network":[{"name":"drive_bus","protocol":"udp","address":"127.0.0.1","port":1}]}),
        json!({"serial":[{"name":"tty0","baud_rate":0,"data_bits":8,"stop_bits":1,"parity":"none"}]}),
        json!({"network":[{"name":"vision","protocol":"udp","address":"0.0.0.0","port":9000}]}),
        json!({"network":[{"name":"a","protocol":"tcp","address":"127.0.0.1","port":10},{"name":"b","protocol":"tcp","address":"127.0.0.1","port":10}]}),
    ] {
        let mut value = serde_json::to_value(interfaces()).unwrap();
        for (k, v) in change.as_object().unwrap() {
            value[k] = v.clone();
        }
        let config: InterfaceConfiguration = serde_json::from_value(value).unwrap();
        assert!(config.validate().is_err());
    }
}
