//! Management metadata follows protocol codecs, independent of specific motor model names.
use serde::Serialize;
use serde_json::{Value, json};

pub fn protocol_schemas() -> Value {
    let mut schemas: Value =
        serde_json::from_str(include_str!("profile_schema.json")).expect("protocol metadata");
    let models = crate::builtin_models();
    for schema in schemas.as_array_mut().expect("protocol list") {
        if let Some(example) = models
            .iter()
            .find(|m| m.protocol == schema["id"].as_str().unwrap_or(""))
        {
            schema["example"] = serde_json::to_value(example).expect("public profile");
        }
    }
    schemas
}
/// Synthetic instance options only for validating a model profile; never used as a runtime calibration.
pub fn profile_validation_options(protocol: &str) -> Value {
    match protocol {
        "a0_current" => json!({"speed_rad_per_count":1.0,"encoder_counts_per_turn":65535}),
        _ => Value::Null,
    }
}
#[derive(Serialize)]
pub struct Protocols {
    pub protocols: Value,
}
