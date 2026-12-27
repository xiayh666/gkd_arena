use arena_devices::{imu_serial, CanFrame, Devices, HardwareConfig, JointSample, PhysicalCommand};
use serde_json::json;
use std::collections::BTreeMap;
fn config(model: &str) -> HardwareConfig {
    serde_json::from_value(json!({"schema_version":1,"joints":["axis"],"command_timeout_ms":50,"sample_timeout_ms":50,
        "motors":[{"name":"motor","model":model,"bus":"can0","id":1,"joint":"axis",
            "protocol_config": if model == "M9025" { json!({"speed_rad_per_count":0.01}) } else { json!({}) }}]})).unwrap()
}
fn sample(position: f64) -> BTreeMap<String, JointSample> {
    BTreeMap::from([(
        "axis".into(),
        JointSample {
            position_rad: position,
            velocity_rad_s: 1.,
            torque_nm: 0.2,
        },
    )])
}
// Linux 经典 CAN 封装须拒绝扩展、错误、RTR 帧和非法 DLC。
#[test]
fn classic_can_roundtrip_and_reject_invalid_frames() {
    let frame = CanFrame::new(0x200, &[1, 2, 3]).unwrap();
    assert_eq!(CanFrame::decode(&frame.encode()).unwrap(), frame);
    for flag in [0x80000000u32, 0x40000000, 0x20000000] {
        let mut bytes = frame.encode();
        bytes[..4].copy_from_slice(&(flag | 0x200).to_le_bytes());
        assert!(CanFrame::decode(&bytes).is_err());
    }
    let mut bytes = frame.encode();
    bytes[4] = 9;
    assert!(CanFrame::decode(&bytes).is_err());
    assert!(CanFrame::decode(&bytes[..15]).is_err());
}
// DJI 分组槽位使用大端命令，真实位置映射为编码器，电流字段明确为命令回显。
#[test]
fn dji_command_feedback_and_transmission() {
    let mut cfg = config("DJI_M3508");
    cfg.motors[0].ratio = 2.;
    cfg.motors[0].direction = -1;
    let mut devices = Devices::new(cfg).unwrap();
    devices.update(sample(0.01), 1_000_000).unwrap();
    assert!(devices
        .receive(
            "can0",
            CanFrame::new(0x200, &[0x20, 0, 0, 0, 0, 0, 0, 0]).unwrap(),
            2_000_000
        )
        .unwrap());
    assert_eq!(
        devices.commands(2_000_000)["axis"],
        PhysicalCommand::Torque(-6.)
    );
    let frame = devices.feedback(2_000_000).unwrap()[0].1;
    assert_eq!(frame.id, 0x201);
    assert_eq!(&frame.data[4..6], &8192i16.to_be_bytes());
    assert!(u16::from_be_bytes(frame.data[..2].try_into().unwrap()) > 7000);
}
// Tiny negative angles can round rem_euclid(TAU) to TAU itself. Feedback
// still has to fit the encoder's half-open range or native drivers drop it.
#[test]
fn dji_encoder_stays_in_range_at_floating_point_wrap_boundary() {
    for model in ["DJI_GM6020", "DJI_M3508", "DJI_M2006"] {
        for position in [-1e-20, -1e-16, -1e-15, 0., 1e-20, std::f64::consts::TAU] {
            let mut devices = Devices::new(config(model)).unwrap();
            devices.update(sample(position), 1).unwrap();
            let frame = devices.feedback(1).unwrap()[0].1;
            let encoder = u16::from_be_bytes(frame.data[..2].try_into().unwrap());
            assert!(
                encoder < 8192,
                "{model}, position={position}: encoder={encoder}"
            );
        }
    }
}
// 型号、总线、DLC 错误不能续命令期限；采样恢复不恢复旧电流。
#[test]
fn stale_commands_and_samples_revoke_output() {
    let mut devices = Devices::new(config("DJI_GM6020")).unwrap();
    devices.update(sample(0.), 1).unwrap();
    let command = CanFrame::new(0x1ff, &[0x3a, 0x98, 0, 0, 0, 0, 0, 0]).unwrap();
    devices.receive("can0", command, 2).unwrap();
    assert_eq!(devices.commands(3)["axis"], PhysicalCommand::Torque(0.75));
    assert!(!devices.receive("can1", command, 49_000_000).unwrap());
    assert!(!devices
        .receive("can0", CanFrame::new(0x1ff, &[0; 7]).unwrap(), 49_000_000)
        .unwrap());
    devices.update(sample(0.1), 49_000_000).unwrap();
    assert_eq!(
        devices.commands(50_000_002)["axis"],
        PhysicalCommand::Torque(0.)
    );
    assert!(devices.feedback(100_000_000).unwrap().is_empty());
    devices.update(sample(0.2), 100_000_001).unwrap();
    assert_eq!(
        devices.commands(100_000_002)["axis"],
        PhysicalCommand::Torque(0.)
    );
}
// J6006 必须先显式使能；失效后新的速度包不能重新使能。
#[test]
fn j6006_enable_disable_and_nonfinite() {
    let mut devices = Devices::new(config("J6006")).unwrap();
    devices.update(sample(0.), 1).unwrap();
    let velocity = CanFrame::new(1, &10f32.to_le_bytes()).unwrap();
    devices.receive("can0", velocity, 2).unwrap();
    assert_eq!(devices.commands(3)["axis"], PhysicalCommand::Torque(0.));
    devices
        .receive(
            "can0",
            CanFrame::new(1, &[255, 255, 255, 255, 255, 255, 255, 252]).unwrap(),
            4,
        )
        .unwrap();
    devices.receive("can0", velocity, 5).unwrap();
    assert_eq!(devices.commands(6)["axis"], PhysicalCommand::Velocity(10.));
    assert_eq!(devices.feedback(7).unwrap()[0].1.data[7], 25);
    assert!(devices
        .receive(
            "can0",
            CanFrame::new(1, &f32::NAN.to_le_bytes()).unwrap(),
            8
        )
        .is_err());
    devices.update(sample(0.), 49_000_000).unwrap();
    devices.commands(50_000_006);
    devices.receive("can0", velocity, 50_000_007).unwrap();
    assert_eq!(
        devices.commands(50_000_008)["axis"],
        PhysicalCommand::Torque(0.)
    );
}
// M9025 使用 A0 小端电流及显式速度缩放，不能误用 DJI 格式。
#[test]
fn m9025_protocol() {
    let mut devices = Devices::new(config("M9025")).unwrap();
    devices.update(sample(0.), 1).unwrap();
    let mut bytes = [0; 8];
    bytes[0] = 0xa0;
    bytes[4..6].copy_from_slice(&16384i16.to_le_bytes());
    devices
        .receive("can0", CanFrame::new(0x141, &bytes).unwrap(), 2)
        .unwrap();
    let frame = devices.feedback(3).unwrap()[0].1;
    assert_eq!(frame.id, 0x141);
    assert_eq!(frame.data[0], 0xa0);
    assert_eq!(&frame.data[4..6], &100i16.to_le_bytes());
}
// 错误配置必须启动前拒绝：地址冲突、非法传动和未声明标定来源。
#[test]
fn invalid_mapping_and_conflicts() {
    let mut cfg = config("DJI_M3508");
    cfg.motors.push(cfg.motors[0].clone());
    cfg.motors[1].name = "second".into();
    assert!(cfg.validate().is_err());
    let mut cfg = config("DJI_M3508");
    cfg.motors[0].ratio = 0.;
    assert!(cfg.validate().is_err());
    let mut cfg = config("DJI_GM6020");
    cfg.motors[0].id = 8;
    assert!(cfg.validate().is_err());
    assert!(config("unknown").validate().is_err());
}

#[test]
fn damiao_speed_mode_uses_offset_and_requires_enable() {
    for model in ["DM_J4310", "DM_J8009P", "DM_J4340"] {
        let mut devices = Devices::new(config(model)).unwrap();
        devices.update(sample(0.), 1).unwrap();
        let speed = CanFrame::new(0x201, &1.25f32.to_le_bytes()).unwrap();
        assert!(!devices
            .receive("can0", CanFrame::new(1, &1.25f32.to_le_bytes()).unwrap(), 2)
            .unwrap());
        devices.receive("can0", speed, 3).unwrap();
        assert_eq!(devices.commands(4)["axis"], PhysicalCommand::Torque(0.));
        devices
            .receive(
                "can0",
                CanFrame::new(0x201, &[255, 255, 255, 255, 255, 255, 255, 252]).unwrap(),
                5,
            )
            .unwrap();
        devices.receive("can0", speed, 6).unwrap();
        // A fresh physics sample advances the shaft's speed ramp. At 1 rad/s
        // the motor must still accelerate toward the requested 1.25 rad/s.
        devices.update(sample(0.), 25_000_006).unwrap();
        assert!(matches!(
            devices.commands(25_000_007)["axis"],
            PhysicalCommand::Torque(t) if t.is_finite() && t > 0.
        ));
        let feedback = devices.feedback(25_000_007).unwrap()[0].1;
        assert_eq!(feedback.id, 0);
        assert_eq!(feedback.data[0], 0x11);
        devices
            .receive(
                "can0",
                CanFrame::new(0x201, &[255, 255, 255, 255, 255, 255, 255, 253]).unwrap(),
                25_000_008,
            )
            .unwrap();
        assert_eq!(
            devices.commands(25_000_009)["axis"],
            PhysicalCommand::Torque(0.)
        );
    }
}
// IMU 串口保持原 key1 的角度顺序与陀螺仪单位，拒绝 NaN。
#[test]
fn imu_wire_format() {
    let bytes = imu_serial(
        [0., std::f64::consts::FRAC_PI_2, std::f64::consts::PI],
        [1., 2., 3.],
    )
    .unwrap();
    assert_eq!(bytes.len(), 27);
    assert_eq!(&bytes[..3], &[0x55, 0xaa, 1]);
    let values: Vec<_> = bytes[3..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|v| f32::from_le_bytes(*v))
        .collect();
    assert_eq!(values, [180., 90., 0., 3., 2., 1.]);
    assert!(imu_serial([f64::NAN, 0., 0.], [0.; 3]).is_err());
}
// 乱序和不完整物理采样不能刷新设备新鲜度。
#[test]
fn sample_validation() {
    let mut devices = Devices::new(config("DJI_M3508")).unwrap();
    devices.update(sample(0.), 1).unwrap();
    assert!(devices.update(sample(1.), 1).is_err());
    assert!(devices.update(BTreeMap::new(), 2).is_err());
    assert!(devices.update(sample(f64::NAN), 2).is_err());
}

#[test]
fn heavy_measured_dm_queries_and_encoder_coordinates() {
    let robot: serde_json::Value =
        serde_json::from_str(include_str!("../../../configs/robots/assembly27.json")).unwrap();
    let mut cfg: HardwareConfig =
        serde_json::from_value(robot["hardware"]["devices"].clone()).unwrap();
    let mut samples: BTreeMap<_, _> = cfg
        .joints
        .iter()
        .map(|name| (name.clone(), JointSample::default()))
        .collect();
    // Synthetic paired coordinates reproduce the measured encoder reading without assuming mechanical zero.
    let elbow = cfg
        .motors
        .iter_mut()
        .find(|m| m.joint == "arm_left_elbow")
        .unwrap();
    elbow.direction = -1;
    elbow.ratio = 2.;
    elbow.encoder_offset_rad = -2.13783;
    samples.insert(
        elbow.joint.clone(),
        JointSample {
            position_rad: 0.5,
            velocity_rad_s: 0.0035,
            torque_nm: 0.034,
        },
    );
    let mut d = Devices::new(cfg).unwrap();
    assert!(d.can_command_ids()["can0"].contains(&0x7ff));
    d.update(samples.clone(), 1).unwrap();
    let read = |id, rid| CanFrame::new(0x7ff, &[id, 0, 0x33, rid, 0, 0, 0, 0]).unwrap();
    // This snapshot predates explicit drive settings. The left arm uses the
    // legacy MIT flag while the right arm inherits the default velocity mode.
    for id in 1..=8 {
        let mode = d.query("can0", &read(id, 10), 2).unwrap().unwrap();
        let expected: u32 = if id <= 4 { 1 } else { 3 };
        assert_eq!(mode.data[4..], expected.to_le_bytes());
    }
    for (id, master) in [(1, 17), (2, 19), (3, 21), (4, 23)] {
        let r = d.query("can0", &read(id, 8), 2).unwrap().unwrap();
        assert_eq!(r.id, master);
        assert_eq!(r.data, [id, 0, 0x33, 8, id, 0, 0, 0]);
    }
    for (rid, v) in [
        (7, 21u32),
        (9, 2000),
        (10, 1),
        (21, 12.5f32.to_bits()),
        (22, 30f32.to_bits()),
        (23, 10f32.to_bits()),
    ] {
        let r = d.query("can0", &read(3, rid), 3).unwrap().unwrap();
        assert_eq!(r.data[4..], v.to_le_bytes());
    }
    assert!(d.query("can1", &read(3, 8), 4).unwrap().is_none());
    assert!(d.query("can0", &read(5, 9), 4).unwrap().is_none());
    for (id, vmax) in [(1, 30f32), (2, 45.), (3, 30.), (4, 45.)] {
        assert_eq!(
            d.query("can0", &read(id, 9), 4).unwrap().unwrap().data[4..],
            2000u32.to_le_bytes()
        );
        assert_eq!(
            d.query("can0", &read(id, 22), 4).unwrap().unwrap().data[4..],
            vmax.to_le_bytes()
        );
    }
    let refresh = CanFrame::new(0x7ff, &[3, 0, 0xcc, 0]).unwrap();
    let r = d.query("can0", &refresh, 5).unwrap().unwrap();
    assert_eq!((r.id, r.data[0]), (21, 3));
    let pos = u16::from_be_bytes([r.data[1], r.data[2]]) as f64 * 25. / 65535. - 12.5;
    assert!((pos + 3.13783).abs() < 0.0002);
    assert_eq!(&r.data[3..6], &[0x7f, 0xf7, 0xfc]);
    d.receive(
        "can0",
        CanFrame::new(3, &[255, 255, 255, 255, 255, 255, 255, 252]).unwrap(),
        6,
    )
    .unwrap();
    d.receive(
        "can0",
        CanFrame::new(3, &[0x80, 0, 0x80, 0, 0, 0, 0x0a, 0]).unwrap(),
        7,
    )
    .unwrap();
    assert_eq!(
        d.commands(8)["arm_left_elbow"],
        PhysicalCommand::Torque(-2. * (2. * 2560. / 4095. - 1.) * 10.)
    );
    // The J4310's 10 Nm wire range is wider than its 7 Nm shaft peak.
    // A reversed 2:1 transmission produces -14 Nm at the joint.
    assert!(d
        .receive(
            "can0",
            CanFrame::new(3, &[255, 255, 128, 15, 255, 0, 8, 0]).unwrap(),
            9
        )
        .unwrap());
    assert_eq!(
        d.commands(10)["arm_left_elbow"],
        PhysicalCommand::Torque(-14.)
    );
    d.update(samples, 40_000_000).unwrap();
    assert_eq!(
        d.query("can0", &refresh, 41_000_000).unwrap().unwrap().data[0],
        0x13
    );
    assert_eq!(
        d.query("can0", &refresh, 51_000_000).unwrap().unwrap().data[0],
        3
    );
    assert!(d.query("can0", &refresh, 91_000_000).unwrap().is_none());
}

#[test]
fn heavy_real2sim_replays_all_twelve_encoder_counts() {
    let robot: serde_json::Value =
        serde_json::from_str(include_str!("../../../configs/robots/assembly27.json")).unwrap();
    let native: serde_json::Value =
        serde_json::from_str(include_str!("../../../configs/heavy/real2sim.json")).unwrap();
    let record: serde_json::Value =
        serde_json::from_str(include_str!("../../../doc/heavy-step-update/real2sim.json")).unwrap();
    let cfg: HardwareConfig = serde_json::from_value(robot["hardware"]["devices"].clone()).unwrap();
    let mut samples: BTreeMap<_, _> = cfg
        .joints
        .iter()
        .map(|j| (j.clone(), JointSample::default()))
        .collect();
    let mut devices = Devices::new(cfg).unwrap();
    let mut now = 0;
    for id in 1..=4u8 {
        let a = native["arms"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["index"] == id - 1)
            .unwrap();
        let arc = &record["local_encoder_ranges"][id.to_string()];
        let range = arc["position_range_rad"].as_f64().unwrap();
        let scale = a["encoder_scale"].as_f64().unwrap();
        let offset = a["encoder_offset_rad"].as_f64().unwrap();
        let low = a["min_rad"].as_f64().unwrap();
        let high = a["max_rad"].as_f64().unwrap();
        for (k, reading) in arc["unwrapped_rad"].as_array().unwrap().iter().enumerate() {
            let p = reading.as_f64().unwrap();
            let q = (p - offset) / scale;
            // Raw CAN samples can exceed model stops after folding zero alignment.
            let reference = &record["fold_reference"];
            let rest = &record["gravity_rest"][id.to_string()];
            let guard = a
                .get("effective_range_rad")
                .unwrap_or(&a["measured_range_rad"]);
            if let Some(zero) = rest["angle"]
                .as_f64()
                .or_else(|| reference["estimated_joint_rad"][id.to_string()].as_f64())
            {
                let measured = rest["encoder"]
                    .as_f64()
                    .unwrap_or_else(|| reference["encoder_rad"][id.to_string()].as_f64().unwrap());
                if id > 1 {
                    assert_eq!(scale.abs(), 1.0);
                }
                assert!((zero * scale + offset - measured).abs() < 1e-9);
                let planned = q.clamp(
                    a["plan_min_rad"].as_f64().unwrap(),
                    a["plan_max_rad"].as_f64().unwrap(),
                );
                assert!((low..=high).contains(&planned));
                let target = planned * scale + offset;
                assert!(target >= guard[0].as_f64().unwrap() + 0.02);
                assert!(target <= guard[1].as_f64().unwrap() - 0.02);
            } else if k != 1 {
                assert!((q - low).abs().min((q - high).abs()) < 1e-9);
            }
            samples
                .get_mut(a["name"].as_str().unwrap())
                .unwrap()
                .position_rad = q;
            now += 1;
            devices.update(samples.clone(), now).unwrap();
            let r = devices
                .query(
                    "can0",
                    &CanFrame::new(0x7ff, &[id, 0, 0xcc, 0]).unwrap(),
                    now,
                )
                .unwrap()
                .unwrap();
            let raw = u16::from_be_bytes([r.data[1], r.data[2]]);
            assert_eq!(r.id, 15 + 2 * u32::from(id));
            assert!(((2. * f64::from(raw) / 65535. - 1.) * range - p).abs() < 1e-10);
            let rid = devices
                .query(
                    "can0",
                    &CanFrame::new(0x7ff, &[id, 0, 0x33, 21, 0, 0, 0, 0]).unwrap(),
                    now,
                )
                .unwrap()
                .unwrap();
            assert_eq!(rid.data[4..], (range as f32).to_le_bytes());
        }
    }
}
