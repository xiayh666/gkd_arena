//! Exercise real CAN payloads through the same virtual board used by physics.
use arena_devices::{CanFrame, Devices, HardwareConfig, JointSample, PhysicalCommand, Registry};
use serde_json::json;
use std::collections::BTreeSet;

const MS: u64 = 1_000_000;
const MIT: u32 = 1;
const POSITION: u32 = 0x101;
const SPEED: u32 = 0x201;
const FORCE: u32 = 0x301;

fn config(mode: &str) -> HardwareConfig {
    serde_json::from_value(json!({
        "schema_version":1, "command_timeout_ms":100, "sample_timeout_ms":100,
        "motors":[{"name":"joint_motor","model":"DM_J4310","joint":"axis","id":1,"bus":"can0",
            "protocol_config":{"master_id":17,"dm_queries":true},
            "drive":{"control_mode":mode,"servo":{
                "position_kp":1.0, "position_ki":0.0, "velocity_kp":2.0, "velocity_ki":0.0,
                "acceleration_rad_s2":1000.0, "deceleration_rad_s2":1000.0
            }}
        }]
    }))
    .unwrap()
}

fn board(cfg: HardwareConfig) -> Devices {
    let mut d = Devices::new(cfg).unwrap();
    d.update_single(JointSample::default(), 0).unwrap();
    d
}

fn velocity_board(kp: f64, ki: f64) -> Devices {
    let mut cfg = config("velocity");
    let servo = &mut cfg.motors[0].drive.as_mut().unwrap().servo;
    servo.velocity_kp = Some(kp);
    servo.velocity_ki = Some(ki);
    board(cfg)
}

fn frame(id: u32, bytes: &[u8]) -> CanFrame {
    CanFrame::new(id, bytes).unwrap()
}
fn special(id: u32, code: u8) -> CanFrame {
    frame(id, &[255, 255, 255, 255, 255, 255, 255, code])
}
fn speed(v: f32) -> CanFrame {
    frame(SPEED, &v.to_le_bytes())
}
fn position(p: f32, limit: f32) -> CanFrame {
    frame(POSITION, &[p.to_le_bytes(), limit.to_le_bytes()].concat())
}
fn force(p: f32, speed: u16, current: u16) -> CanFrame {
    let mut data = [0; 8];
    data[..4].copy_from_slice(&p.to_le_bytes());
    data[4..6].copy_from_slice(&speed.to_le_bytes());
    data[6..].copy_from_slice(&current.to_le_bytes());
    frame(FORCE, &data)
}

fn send(d: &mut Devices, command: CanFrame, ms: u64) {
    assert!(d.receive("can0", command, ms * MS).unwrap(), "{command:?}");
}
fn start(d: &mut Devices, target: CanFrame) {
    send(d, special(target.id, 0xfc), 0);
    send(d, target, 0);
}
fn output(d: &mut Devices, ms: u64, torque: f64, damping: f64) {
    let (PhysicalCommand::Torque(actual), slope) = d.command_single(ms * MS).unwrap() else {
        panic!("a Damiao drive must apply torque");
    };
    assert!(
        (actual - torque).abs() < 1e-9,
        "{ms} ms: {actual} vs {torque} Nm"
    );
    assert_eq!(slope, damping);
}
fn step(d: &mut Devices, ms: u64, torque: f64, damping: f64) {
    d.update_single(JointSample::default(), ms * MS).unwrap();
    output(d, ms, torque, damping);
}
fn query(d: &mut Devices, bytes: &[u8], ms: u64) -> Option<CanFrame> {
    d.query("can0", &frame(0x7ff, bytes), ms * MS).unwrap()
}
fn read(d: &mut Devices, rid: u8, ms: u64) -> u32 {
    let response = query(d, &[1, 0, 0x33, rid], ms).unwrap();
    assert_eq!((response.id, response.len), (17, 8));
    assert_eq!(response.data[..4], [1, 0, 0x33, rid]);
    u32::from_le_bytes(response.data[4..].try_into().unwrap())
}
fn write(d: &mut Devices, rid: u8, value: u32, ms: u64) {
    let bytes = [[1, 0, 0x55, rid], value.to_le_bytes()].concat();
    assert_eq!(query(d, &bytes, ms), Some(frame(17, &bytes)));
}

#[test]
fn each_mode_accepts_only_its_own_enabled_frames_and_expires_without_a_fresh_target() {
    for (mode, rid, target, torque, slope) in [
        ("mit", 1, frame(MIT, &[0, 0, 0, 0, 0, 0, 15, 255]), 7., 0.),
        ("position_velocity", 2, position(3., 0.5), 1., 2.),
        ("velocity", 3, speed(1.), 2., 2.),
        ("position_force", 4, force(3., 75, 5000), 1.5, 2.),
    ] {
        let mut d = board(config(mode));
        assert_eq!(read(&mut d, 10, 0), rid);
        assert_eq!(
            d.can_command_ids()["can0"],
            BTreeSet::from([MIT, POSITION, SPEED, FORCE, 0x7ff])
        );
        assert!(!d.receive("can0", target, 0).unwrap());
        send(&mut d, special(target.id, 0xfc), 0);
        output(&mut d, 0, 0., 0.);
        send(&mut d, target, 0);
        step(&mut d, 10, torque, slope);
        send(&mut d, special(target.id, 0xfc), 60);
        output(&mut d, 60, torque, slope);
        // Matching the low CAN byte can trigger a reply but cannot set a target.
        let wrong_mode = if target.id == SPEED { POSITION } else { SPEED };
        assert!(d.replies_to(wrong_mode));
        assert!(!d.replies_to(target.id + 1));
        for bad in [
            CanFrame {
                id: wrong_mode,
                ..target
            },
            CanFrame {
                id: target.id + 1,
                ..target
            },
            CanFrame {
                len: target.len - 1,
                ..target
            },
        ] {
            assert!(!d.receive("can0", bad, 99 * MS).unwrap());
        }
        assert!(!d.receive("can1", target, 99 * MS).unwrap());
        assert_eq!(read(&mut d, 10, 99), rid);
        output(&mut d, 99, torque, slope);
        output(&mut d, 100, 0., 0.);
        assert!(!d.receive("can0", target, 100 * MS).unwrap());
    }
}

#[test]
fn nonfinite_float_fields_do_not_replace_or_extend_the_last_target() {
    for x in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        for (mode, valid, invalid) in [
            ("velocity", speed(1.), speed(x)),
            ("position_velocity", position(1., 1.), position(x, 1.)),
            ("position_velocity", position(1., 1.), position(1., x)),
            (
                "position_force",
                force(1., 100, 10000),
                force(x, 100, 10000),
            ),
        ] {
            let mut d = board(config(mode));
            start(&mut d, valid);
            assert!(!d.receive("can0", invalid, 95 * MS).unwrap());
            step(&mut d, 99, 2., 2.);
            output(&mut d, 100, 0., 0.);
        }
    }
}

#[test]
fn mit_wire_torque_range_and_mechanical_peak_are_independent() {
    for (model, range, peak) in [
        ("DM_J4310", 10f32, 7.),
        ("DM_J4340", 27., 27.),
        ("DM_J8009P", 54., 40.),
    ] {
        let mut cfg = config("mit");
        cfg.motors[0].model = model.into();
        let mut d = board(cfg);
        assert_eq!(f32::from_bits(read(&mut d, 23, 0)), range);
        // Kp=Kd=0, feedforward alone sweeps the signed 12-bit field.
        start(&mut d, frame(MIT, &[0, 0, 0, 0, 0, 0, 0x0f, 0xff]));
        output(&mut d, 0, peak, 0.);
        send(&mut d, frame(MIT, &[0; 8]), 1);
        output(&mut d, 1, -peak, 0.);
        send(&mut d, frame(MIT, &[0, 0, 0, 0, 0, 0, 0x0a, 0xaa]), 2);
        output(&mut d, 2, f64::from(range) / 3., 0.);
    }
}

#[test]
fn custom_shaft_limits_use_explicit_torque_then_product_key_then_legacy_name() {
    let builtins = Registry::builtins().unwrap();
    for (name, key, explicit, peak) in [
        ("copy", Some("dm-j4310"), Some(12.), 12.),
        ("DM_J4310", Some("dm-j4340"), None, 27.),
        ("DM_J4310", None, None, 7.),
        ("DM_J4310", Some("unknown"), None, 1.),
        ("copy", None, None, 1.),
    ] {
        let mut model = builtins.model("DM_J4310").unwrap().clone();
        model.name = name.into();
        model.product_key = key.map(str::to_owned);
        model.torque_nm_at_limit = explicit;
        model.parameters["torque_range_nm"] = json!(64.);
        let mut registry = Registry::builtin_protocols().unwrap();
        registry.register_model(model).unwrap();
        let mut cfg = config("mit");
        cfg.motors[0].model = name.into();
        cfg.motors[0].protocol_config = json!({"master_id":17});
        let mut d = Devices::with_registry(cfg, &registry).unwrap();
        d.update_single(JointSample::default(), 0).unwrap();
        assert_eq!(f32::from_bits(read(&mut d, 23, 0)), 64.);
        start(&mut d, frame(MIT, &[0, 0, 0, 0, 0, 0, 0x0f, 0xff]));
        output(&mut d, 0, peak, 0.);
        send(&mut d, frame(MIT, &[0; 8]), 1);
        output(&mut d, 1, -peak, 0.);
    }
}

#[test]
fn mit_uses_packed_position_velocity_and_both_gains_against_the_shaft_sample() {
    let mut d = board(config("mit"));
    // P=12.5, V=30, Kp=500, Kd=5, feedforward is half a count above zero.
    start(
        &mut d,
        frame(MIT, &[0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xf8, 0]),
    );
    d.update_single(
        JointSample {
            position_rad: 12.495,
            velocity_rad_s: 29.5,
            torque_nm: 0.,
        },
        MS,
    )
    .unwrap();
    output(&mut d, 1, 5. + 10. / 4095., 5.);
}

#[test]
fn velocity_ramp_brakes_before_reversing_and_respects_the_model_speed_limit() {
    let mut cfg = config("velocity");
    let servo = &mut cfg.motors[0].drive.as_mut().unwrap().servo;
    servo.acceleration_rad_s2 = Some(10.);
    servo.deceleration_rad_s2 = Some(20.);
    let mut d = board(cfg);
    start(&mut d, speed(20.));
    step(&mut d, 30, 0.6, 2.);
    send(&mut d, speed(-20.), 30);
    step(&mut d, 40, 0.2, 2.);
    // Five milliseconds to brake to zero, five to accelerate in reverse.
    step(&mut d, 50, -0.1, 2.);

    let mut registry = Registry::builtins().unwrap();
    let mut model = registry.model("DM_J4310").unwrap().clone();
    model.name = "limited".into();
    model.command_limit = 0.75;
    model.torque_nm_at_limit = Some(7.);
    registry.register_model(model).unwrap();
    let mut cfg = config("velocity");
    cfg.motors[0].model = "limited".into();
    let mut d = Devices::with_registry(cfg, &registry).unwrap();
    d.update_single(JointSample::default(), 0).unwrap();
    start(&mut d, speed(100.));
    step(&mut d, 10, 1.5, 2.);
}

#[test]
fn integrators_advance_once_per_sample_and_reset_on_disable() {
    let mut d = velocity_board(2., 10.);
    start(&mut d, speed(1.));
    step(&mut d, 10, 2.1, 2.);
    send(&mut d, special(SPEED, 0xfc), 11);
    send(&mut d, speed(1.), 12);
    output(&mut d, 14, 2.1, 2.);
    assert_eq!(d.commands(15 * MS)["axis"], PhysicalCommand::Torque(2.1));
    step(&mut d, 20, 2.2, 2.);
    send(&mut d, special(SPEED, 0xfd), 20);
    output(&mut d, 20, 0., 0.);
    send(&mut d, special(SPEED, 0xfc), 20);
    send(&mut d, speed(1.), 20);
    step(&mut d, 30, 2.1, 2.);
}

#[test]
fn velocity_pi_uses_partial_steps_at_both_limits_and_recovers_on_reversal() {
    let mut d = velocity_board(1., 10000.);
    start(&mut d, speed(1.));
    // A 10 Nm integral step has only 6 Nm of room beside the 1 Nm P term.
    step(&mut d, 1, 7., 0.);
    step(&mut d, 2, 7., 0.);
    send(&mut d, speed(0.), 2);
    step(&mut d, 3, 6., 1.);
    send(&mut d, speed(-1.), 3);
    step(&mut d, 4, -5., 1.);
    output(&mut d, 4, -5., 1.);
    step(&mut d, 5, -7., 0.);
    send(&mut d, speed(0.), 5);
    step(&mut d, 6, -6., 1.);
}

#[test]
fn saturated_proportional_term_allows_only_unwinding() {
    let mut d = velocity_board(8., 1000.);
    start(&mut d, speed(1.));
    step(&mut d, 1, 7., 0.);
    send(&mut d, speed(0.), 1);
    step(&mut d, 2, 0., 8.);
    // Build up 3 Nm, preserve it under stronger same-direction P, then
    // discharge 1 Nm per sample under a saturated reverse P.
    send(&mut d, speed(0.5), 2);
    step(&mut d, 8, 7., 0.);
    send(&mut d, speed(1.), 8);
    step(&mut d, 9, 7., 0.);
    send(&mut d, speed(0.), 9);
    step(&mut d, 10, 3., 8.);
    send(&mut d, speed(-1.), 10);
    step(&mut d, 11, -6., 8.);
    step(&mut d, 12, -7., 0.);
    step(&mut d, 14, -7., 0.);
    send(&mut d, speed(0.), 14);
    step(&mut d, 15, 0., 8.);
}

#[test]
fn constant_error_reaches_the_same_limit_and_stored_effort_across_sample_periods() {
    for period in [1, 2, 5, 10] {
        let mut d = velocity_board(1., 1000.);
        start(&mut d, speed(0.));
        let sample = JointSample {
            velocity_rad_s: -1.,
            ..JointSample::default()
        };
        for tick in 1..=10 / period {
            let ms = tick * period;
            d.update_single(sample, ms * MS).unwrap();
            let expected = (1. + ms as f64).min(7.);
            output(&mut d, ms, expected, if ms < 6 { 1. } else { 0. });
        }
        step(&mut d, 11, 6., 1.);
    }
}

#[test]
fn position_pi_obeys_speed_cap_without_integrating_against_it() {
    let mut cfg = config("position_velocity");
    cfg.motors[0].drive.as_mut().unwrap().servo.position_ki = Some(10.);
    let mut d = board(cfg);
    start(&mut d, position(8., 0.25));
    step(&mut d, 10, 0.5, 2.);
    send(&mut d, position(0.5, 1.), 10);
    step(&mut d, 20, 1.1, 2.);
    output(&mut d, 25, 1.1, 2.);
    step(&mut d, 30, 1.2, 2.);
    send(&mut d, position(1., 0.), 30);
    step(&mut d, 40, 0., 2.);
}

#[test]
fn force_mode_decodes_hundredths_of_speed_and_ten_thousandths_of_current() {
    let mut d = board(config("position_force"));
    start(&mut d, force(-2., 75, 10000));
    step(&mut d, 10, -1.5, 2.);
    send(&mut d, force(-2., 75, 500), 10);
    step(&mut d, 20, -0.35, 0.);
    send(&mut d, force(-2., 75, 0), 20);
    step(&mut d, 30, 0., 0.);
}

#[test]
fn transmission_maps_effort_and_damping_but_feedback_tracks_only_the_measured_sample() {
    let mut cfg = config("velocity");
    let m = &mut cfg.motors[0];
    m.ratio = 2.;
    m.direction = -1;
    m.encoder_offset_rad = 0.5;
    m.protocol_config["position_range_rad"] = json!(3.);
    m.protocol_config["velocity_range_rad_s"] = json!(1.);
    let mut d = board(cfg);
    start(&mut d, speed(0.5));
    let sample = JointSample {
        position_rad: 1.,
        velocity_rad_s: 0.25,
        torque_nm: -10.,
    };
    d.update_single(sample, 10 * MS).unwrap();
    // Shaft P=-1.5, V=-0.5, T=+5. The drive's requested +2 Nm is not a measurement.
    let expected = frame(17, &[0x11, 0x40, 0, 0x40, 0x0b, 0xff, 25, 25]);
    output(&mut d, 10, -4., 8.);
    assert_eq!(d.feedback_single(10 * MS).unwrap(), Some(expected));
    send(&mut d, speed(-0.5), 10);
    d.update_single(sample, 20 * MS).unwrap();
    output(&mut d, 20, 0., 8.);
    assert_eq!(query(&mut d, &[1, 0, 0xcc, 0], 20), Some(expected));
    assert_eq!(f32::from_bits(read(&mut d, 0x50, 20)), -1.5);
    send(&mut d, special(SPEED, 0xfe), 20);
    output(&mut d, 20, 0., 0.);
    assert_eq!(f32::from_bits(read(&mut d, 0x51, 20)), 0.);
}

#[test]
fn changing_mode_clears_the_target_and_only_disabled_save_survives_power_cycle() {
    let mut d = board(config("velocity"));
    start(&mut d, speed(1.));
    step(&mut d, 10, 2., 2.);
    let save = [1, 0, 0xaa, 1];
    for invalid in [
        [1, 0, 0x55, 10, 5, 0, 0, 0],
        [1, 0, 0x55, 8, 2, 0, 0, 0],
        [2, 0, 0x55, 10, 1, 0, 0, 0],
        [1, 0, 0x33, 10, 1, 0, 0, 0],
    ] {
        assert_eq!(query(&mut d, &invalid, 10), None);
    }
    assert_eq!(query(&mut d, &[1, 0, 0x55, 10], 10), None);
    assert_eq!(query(&mut d, &[1, 0, 0x33, 25], 10), None);
    output(&mut d, 10, 2., 2.);
    write(&mut d, 10, 2, 11);
    output(&mut d, 11, 0., 0.);
    assert_eq!(read(&mut d, 10, 11), 2);
    assert!(!d.receive("can0", speed(1.), 11 * MS).unwrap());
    send(&mut d, special(POSITION, 0xfc), 11);
    send(&mut d, position(-1., 1.), 11);
    step(&mut d, 20, -2., 2.);
    assert_eq!(query(&mut d, &save, 20), None);
    d.power_cycle();
    assert_eq!(read(&mut d, 10, 21), 3);
    assert!(!d.receive("can0", speed(1.), 21 * MS).unwrap());
    output(&mut d, 21, 0., 0.);
    write(&mut d, 10, 4, 22);
    write(&mut d, 9, 400, 22);
    assert_eq!(query(&mut d, &save, 22), Some(frame(17, &save)));
    write(&mut d, 10, 1, 23);
    write(&mut d, 9, 0, 23);
    d.power_cycle();
    assert_eq!(read(&mut d, 10, 24), 4);
    assert_eq!(read(&mut d, 9, 24), 400);
    assert!(!d.receive("can0", force(1., 100, 5000), 24 * MS).unwrap());
}

#[test]
fn damiao_register_queries_default_on_and_can_be_disabled_explicitly() {
    let mut cfg = config("velocity");
    cfg.motors[0].protocol_config = json!({"master_id":17});
    let mut d = board(cfg.clone());
    assert!(d.can_command_ids()["can0"].contains(&0x7ff));
    assert_eq!(read(&mut d, 10, 0), 3);
    write(&mut d, 10, 1, 0);
    assert_eq!(read(&mut d, 10, 0), 1);

    cfg.motors[0].protocol_config["dm_queries"] = json!(false);
    let mut d = board(cfg);
    assert!(!d.can_command_ids()["can0"].contains(&0x7ff));
    assert_eq!(query(&mut d, &[1, 0, 0x33, 10], 0), None);
    assert_eq!(query(&mut d, &[1, 0, 0x55, 10, 1, 0, 0, 0], 0), None);
    start(&mut d, speed(1.));
    step(&mut d, 1, 2., 2.);
}

#[test]
fn board_timeout_uses_fifty_microsecond_ticks_and_requires_fault_clear_then_enable() {
    let mut d = board(config("velocity"));
    start(&mut d, speed(1.));
    step(&mut d, 10, 2., 2.);
    // Changing RID 9 is not a command. The original target is already 20 ms old.
    write(&mut d, 9, 400, 20);
    output(&mut d, 20, 0., 0.);
    let status = |d: &mut Devices, ms: u64| d.feedback_single(ms * MS).unwrap().unwrap().data[0];
    assert_eq!(status(&mut d, 20), 0xd1);
    assert!(!d.receive("can0", special(SPEED, 0xfc), 21 * MS).unwrap());
    send(&mut d, special(SPEED, 0xfb), 22);
    assert_eq!(status(&mut d, 22), 1);
    assert!(!d.receive("can0", speed(1.), 22 * MS).unwrap());
    send(&mut d, special(SPEED, 0xfc), 23);
    send(&mut d, speed(1.), 23);
    step(&mut d, 42, 2., 2.);
    assert_eq!(status(&mut d, 42), 0x11);
    assert_eq!(status(&mut d, 43), 0xd1);
    output(&mut d, 43, 0., 0.);
}

#[test]
fn board_cannot_extend_the_platform_timeout_or_restore_motion_after_a_sample_gap() {
    for ticks in [0, 20000] {
        let mut cfg = config("velocity");
        cfg.motors[0].protocol_config["timeout_ticks"] = json!(ticks);
        let mut d = board(cfg);
        start(&mut d, speed(1.));
        step(&mut d, 90, 2., 2.);
        output(&mut d, 100, 0., 0.);
        assert_eq!(d.feedback_single(100 * MS).unwrap().unwrap().data[0], 1);
    }
    let mut cfg = config("velocity");
    cfg.sample_timeout_ms = 10;
    let mut d = board(cfg);
    start(&mut d, speed(1.));
    step(&mut d, 5, 2., 2.);
    assert!(d.feedback_single(16 * MS).unwrap().is_none());
    assert!(query(&mut d, &[1, 0, 0xcc, 0], 16).is_none());
    step(&mut d, 17, 0., 0.);
    assert!(!d.receive("can0", speed(1.), 17 * MS).unwrap());
}

#[test]
fn drive_parameters_are_separate_from_the_codec_and_legacy_speed_board() {
    for model in ["J6006", "DJI_M3508"] {
        let mut cfg = config("velocity");
        cfg.motors[0].model = model.into();
        cfg.motors[0].protocol_config = json!({});
        assert!(cfg.validate().is_err(), "{model} accepted Damiao tuning");
    }
    let mut cfg = config("velocity");
    cfg.motors[0].model = "J6006".into();
    cfg.motors[0].drive = None;
    cfg.motors[0].protocol_config = json!({"dm_queries":true});
    assert!(cfg.validate().is_err());
    cfg.motors[0].protocol_config = json!({"mit":false});
    let mut d = board(cfg);
    assert_eq!(d.can_command_ids()["can0"], BTreeSet::from([1]));
    assert_eq!(query(&mut d, &[1, 0, 0x33, 10], 0), None);
    start(&mut d, frame(1, &3f32.to_le_bytes()));
    assert_eq!(
        d.command_single(0),
        Some((PhysicalCommand::Velocity(3.), 0.))
    );
    assert!(!d.replies_to(1));
    for bad in [
        json!({"control_mode":"mit"}),
        json!({"servo":{"position_kp":1.}}),
    ] {
        let mut cfg = config("velocity");
        cfg.motors[0].drive = None;
        cfg.motors[0].protocol_config = bad;
        assert!(cfg.validate().is_err());
    }
}
