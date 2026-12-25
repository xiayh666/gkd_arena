use anyhow::{Result, ensure};
use arena_devices::{
    CanAddress, CanFrame, CommandMode, CommandState, DecodedCommand, Devices, HardwareConfig,
    JointSample, ModelDefinition, MotorDriver, MotorSpec, PhysicalCommand, Registry,
};
use serde_json::json;
use std::collections::BTreeMap;

fn config(model: &str) -> HardwareConfig {
    serde_json::from_value(json!({
        "schema_version":1,"joints":["axis"],"command_timeout_ms":50,"sample_timeout_ms":50,
        "motors":[{"name":"motor","model":model,"bus":"can0","id":1,"joint":"axis"}]
    }))
    .unwrap()
}
fn sample(position: f64) -> BTreeMap<String, JointSample> {
    BTreeMap::from([(
        "axis".into(),
        JointSample {
            position_rad: position,
            velocity_rad_s: 1.,
            torque_nm: 0.,
        },
    )])
}

#[test]
fn add_a_model_from_json_without_changing_devices_or_codecs() {
    let mut registry = Registry::builtins().unwrap();
    let mut model = registry.model("DJI_GM6020").unwrap().clone();
    model.name = "lab_motor".into();
    model.command_limit = 2000.;
    model.torque_nm_at_limit = Some(8.);
    model.reduction = 2.;
    model.parameters = json!({"command_ids":[768],"feedback_base":896,"max_id":4,"encoder_counts":4096,"temperature":30});
    registry
        .load_models_json(&serde_json::to_string(&vec![model]).unwrap())
        .unwrap();
    let mut devices = Devices::with_registry(config("lab_motor"), &registry).unwrap();
    devices
        .update(sample(std::f64::consts::FRAC_PI_2), 1)
        .unwrap();
    devices
        .receive(
            "can0",
            CanFrame::new(0x300, &[3, 232, 0, 0, 0, 0, 0, 0]).unwrap(),
            2,
        )
        .unwrap();
    assert_eq!(devices.commands(3)["axis"], PhysicalCommand::Torque(4.));
    let frame = devices.feedback(3).unwrap()[0].1;
    assert_eq!(frame.id, 0x381);
    assert_eq!(
        u16::from_be_bytes(frame.data[..2].try_into().unwrap()),
        2048
    );
    assert_eq!(frame.data[6], 30);
    assert!(
        Devices::new(config("lab_motor")).is_err(),
        "registries are not process-global"
    );
}

// A protocol implemented outside arena-devices, using its public extension interface.
struct LinearProtocol {
    address: CanAddress,
}
fn linear_factory(spec: &MotorSpec, model: &ModelDefinition) -> Result<Box<dyn MotorDriver>> {
    ensure!(
        model.command_mode == CommandMode::Torque,
        "linear test protocol needs torque"
    );
    Ok(Box::new(LinearProtocol {
        address: CanAddress {
            command_id: 0x500 + spec.id as u32,
            command_slot: 0,
            feedback_id: 0x600 + spec.id as u32,
            feedback_discriminator: None,
        },
    }))
}
impl MotorDriver for LinearProtocol {
    fn address(&self) -> CanAddress {
        self.address
    }
    fn decode(&self, frame: &CanFrame) -> Result<Option<DecodedCommand>> {
        if frame.id != self.address.command_id || frame.len != 2 {
            return Ok(None);
        }
        Ok(Some(DecodedCommand::Setpoint {
            value: i16::from_le_bytes(frame.data[..2].try_into()?) as f64,
            auto_enable: true,
        }))
    }
    fn feedback(&self, sample: JointSample, _: CommandState) -> Result<CanFrame> {
        CanFrame::new(
            self.address.feedback_id,
            &((sample.position_rad * 1000.).round() as i16).to_le_bytes(),
        )
    }
}
#[test]
fn add_an_external_protocol_without_modifying_the_registry_or_devices() {
    let mut registry = Registry::new();
    registry
        .register_protocol("linear", linear_factory)
        .unwrap();
    registry
        .register_model(ModelDefinition {
            product_key: None,
            name: "custom".into(),
            protocol: "linear".into(),
            command_mode: CommandMode::Torque,
            command_limit: 100.,
            reduction: 1.,
            torque_nm_at_limit: Some(4.),
            parameter_source: "integration test".into(),
            parameters: json!({}),
        })
        .unwrap();
    let mut cfg = config("custom");
    cfg.motors[0].ratio = 2.;
    cfg.motors[0].direction = -1;
    let mut devices = Devices::with_registry(cfg, &registry).unwrap();
    devices.update(sample(0.125), 1).unwrap();
    assert!(
        devices
            .receive(
                "can0",
                CanFrame::new(0x501, &50i16.to_le_bytes()).unwrap(),
                2
            )
            .unwrap()
    );
    assert_eq!(devices.commands(3)["axis"], PhysicalCommand::Torque(-4.));
    let feedback = devices.feedback(3).unwrap()[0].1;
    assert_eq!(feedback.id, 0x601);
    assert_eq!(&feedback.data[..2], &(-250i16).to_le_bytes());
    devices.update(sample(0.), 49_000_000).unwrap();
    assert_eq!(
        devices.commands(50_000_002)["axis"],
        PhysicalCommand::Torque(0.)
    );
}

#[test]
fn invalid_registration_does_not_replace_or_partially_publish_models() {
    let mut registry = Registry::builtins().unwrap();
    let mut first = registry.model("DJI_M3508").unwrap().clone();
    assert!(registry.register_model(first.clone()).is_err());
    first.name = "valid_in_bad_batch".into();
    let mut second = first.clone();
    second.name = "invalid".into();
    second.protocol = "not_registered".into();
    assert!(
        registry
            .load_models_json(&serde_json::to_string(&vec![first.clone(), second]).unwrap())
            .is_err()
    );
    assert!(registry.model(&first.name).is_err());
    first.command_limit = f64::NAN;
    assert!(registry.register_model(first).is_err());
    assert_eq!(registry.model("DJI_M3508").unwrap().command_limit, 16384.);
}

#[test]
fn new_velocity_packet_cannot_renew_expired_enable_without_a_poll() {
    let mut devices = Devices::new(config("J6006")).unwrap();
    devices.update(sample(0.), 1).unwrap();
    devices
        .receive(
            "can0",
            CanFrame::new(1, &[255, 255, 255, 255, 255, 255, 255, 252]).unwrap(),
            2,
        )
        .unwrap();
    devices
        .receive("can0", CanFrame::new(1, &10f32.to_le_bytes()).unwrap(), 3)
        .unwrap();
    devices.update(sample(0.), 49_000_000).unwrap();
    // No commands()/feedback() call between the deadline and the next receive.
    devices
        .receive(
            "can0",
            CanFrame::new(1, &20f32.to_le_bytes()).unwrap(),
            50_000_004,
        )
        .unwrap();
    assert_eq!(
        devices.commands(50_000_005)["axis"],
        PhysicalCommand::Torque(0.)
    );
}
