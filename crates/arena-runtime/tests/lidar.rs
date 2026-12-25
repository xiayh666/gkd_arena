use arena_runtime::{lidars, variants};
use serde_json::json;
fn spec() -> variants::Spec {
    serde_json::from_value(json!({"name":"MID360","colors":{},"motors":{},"entries":{"component:scan":{"name":"MID360","kind":"component","component_type":"lidar","lidar":{"enabled":true,"horizontal_resolution":1024,"vertical_resolution":64,"max_range_m":40,"mount":{"parent":"SENSOR_MOUNT","translation_m":[0.3,0.1,0.5],"rotation":[0,0,1,0.5]}}}}})).unwrap()
}
// The sensor uses an enclosing symmetric field; no tilted 360-degree projection may distort distances.
#[test]
fn mid360_mount_is_local_and_projection_is_untilted() {
    let source =
        "PROTO Fixture [] { Robot { children [ DEF SENSOR_MOUNT Solid { children [] } ] } }";
    let s = spec();
    let output = lidars::inject(source, &s).unwrap();
    assert!(
        output.contains("Solid { children [\nPose { translation 0.3 0.1 0.5 rotation 0 0 1 0.5")
    );
    assert!(output.contains("Lidar { name \"arena_lidar_scan\""));
    assert!(
        output.contains("Gyro { name \"arena_lidar_scan_gyro\" translation 0.011 0.02329 -0.04412")
    );
    assert!(!output.contains("tiltAngle"));
    let mut missing = s.clone();
    missing
        .entries
        .get_mut("component:scan")
        .unwrap()
        .lidar
        .as_mut()
        .unwrap()
        .mount
        .parent = "NO_SUCH_MOUNT".into();
    assert!(lidars::inject(source, &missing).is_err());
    missing
        .entries
        .get_mut("component:scan")
        .unwrap()
        .lidar
        .as_mut()
        .unwrap()
        .enabled = false;
    assert_eq!(lidars::inject(source, &missing).unwrap(), source);
}
