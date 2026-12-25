use arena_devices::link;

// Wrong-run, expired and future physical samples must never renew device readiness.
#[test]
fn source_identity_and_source_time_survive_transport() {
    let generation = [7; 16];
    let bytes = link::encode(link::CAN_FEEDBACK, 513, generation, 1000, &[1, 2, 3]).unwrap();
    let packet = link::decode(&bytes, &generation, 1010, 50).unwrap();
    assert_eq!(packet.endpoint, 513);
    assert_eq!(packet.sampled_ns, 1000);
    assert_eq!(packet.payload, [1, 2, 3]);
    assert!(link::decode(&bytes, &[8; 16], 1010, 50).is_err());
    assert!(link::decode(&bytes, &generation, 1051, 50).is_err());
    assert!(link::decode(&bytes, &generation, 999, 50).is_err());
    for size in 0..link::HEADER {
        assert!(link::decode(&bytes[..size], &generation, 1010, 50).is_err());
    }
}

// Virtual input preserves the native 13-channel format and rejects invalid physical values.
#[test]
fn remote_payload_is_validated_before_writing_serial() {
    let values = [100, -660, 660, 0, 0, 2, 3, -32768, 32767, 0, 1, 0, 65535];
    let bytes = link::control_pad(&values).unwrap();
    assert_eq!(&bytes[..3], &[0x55, 0xaa, 2]);
    assert_eq!(bytes.len(), 55);
    for (i, value) in values.iter().enumerate() {
        assert_eq!(&bytes[3 + i * 4..7 + i * 4], &value.to_le_bytes());
    }
    for (index, invalid) in [(0, 661), (5, 0), (6, 4), (7, 32768), (10, 2), (12, 65536)] {
        let mut bad = values;
        bad[index] = invalid;
        assert!(link::control_pad(&bad).is_err());
    }
}

#[test]
fn complete_multi_motor_and_imu_sample_is_one_datagram() {
    let can: Vec<_> = (0..10)
        .map(|id| {
            (
                1,
                arena_devices::CanFrame {
                    id: 0x201 + id,
                    data: [0; 8],
                    len: 8,
                },
            )
        })
        .collect();
    let serial = vec![(0, vec![0x55, 0xaa, 1, 0, 0, 0])];
    let payload = link::encode_feedback(&can, &serial).unwrap();
    let bytes = link::encode(link::FEEDBACK_SAMPLE, 0, [7; 16], 1000, &payload).unwrap();
    assert!(bytes.len() < link::MAX_PACKET);
    let packet = link::decode(&bytes, &[7; 16], 1040, 50).unwrap();
    let entries = link::decode_feedback(packet.payload).unwrap();
    assert_eq!(entries.len(), 11);
    assert_eq!(entries[10].kind, link::SERIAL_FEEDBACK);
    assert_eq!(entries[10].payload, serial[0].1);
    assert_eq!(packet.sampled_ns, 1000);
    assert!(link::decode(&bytes, &[7; 16], 1051, 50).is_err());
    for size in 0..payload.len() {
        assert!(link::decode_feedback(&payload[..size]).is_err());
    }
}

#[test]
fn malformed_or_oversized_sample_never_partially_succeeds() {
    assert!(link::encode_feedback(&[], &[(0, vec![1; link::MAX_PACKET])]).is_err());
    assert!(link::encode_feedback(&[], &[(0, vec![])]).is_err());
    let mut bytes = link::encode_feedback(&[], &[(0, vec![1])]).unwrap();
    bytes[2] = link::CAN_COMMAND;
    assert!(link::decode_feedback(&bytes).is_err());
    bytes[2] = link::CAN_FEEDBACK;
    assert!(link::decode_feedback(&bytes).is_err());
    let mut bytes = link::encode_feedback(&[], &[]).unwrap();
    assert!(link::decode_feedback(&bytes).unwrap().is_empty());
    bytes.push(0);
    assert!(link::decode_feedback(&bytes).is_err());
}

#[test]
fn motors_supply_joint_order_only_when_list_is_omitted() {
    let motors:Vec<_>=["lift","wheel","lift"].into_iter().enumerate().map(|(i,j)|
        serde_json::json!({"name":format!("drive{i}"),"bus":"can0","id":i+1,"model":"DJI_M3508","joint":j})).collect();
    let mut input = serde_json::json!({"schema_version":1,"motors":motors,"command_timeout_ms":50,"sample_timeout_ms":50});
    let config: arena_devices::HardwareConfig = serde_json::from_value(input.clone()).unwrap();
    assert_eq!(config.joints, ["lift", "wheel"]);
    input["joints"] = serde_json::json!([]);
    let explicit: arena_devices::HardwareConfig = serde_json::from_value(input).unwrap();
    assert!(explicit.joints.is_empty());
}
