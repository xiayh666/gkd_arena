use crate::{MotorDriver, MotorSpec};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// A physical capability, independent of a manufacturer's model names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandMode {
    Torque,
    Velocity,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelDefinition {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub product_key: Option<String>,
    pub protocol: String,
    pub command_mode: CommandMode,
    pub command_limit: f64,
    pub reduction: f64,
    pub torque_nm_at_limit: Option<f64>,
    /// Records assumptions; a development mapping is not manufacturer calibration.
    pub parameter_source: String,
    pub parameters: Value,
}

pub type DriverFactory = fn(&MotorSpec, &ModelDefinition) -> Result<Box<dyn MotorDriver>>;

/// An explicit, local registry. Constructed devices retain their own resolved definitions.
#[derive(Default)]
pub struct Registry {
    models: BTreeMap<String, ModelDefinition>,
    protocols: BTreeMap<String, DriverFactory>,
}
impl Registry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn builtin_protocols() -> Result<Self> {
        let mut registry = Self::new();
        crate::protocols::register(&mut registry)?;
        Ok(registry)
    }

    pub fn builtins() -> Result<Self> {
        let mut registry = Self::builtin_protocols()?;
        registry.load_models_json(include_str!("models.json"))?;
        Ok(registry)
    }

    pub fn register_protocol(&mut self, name: &str, factory: DriverFactory) -> Result<()> {
        ensure!(!name.trim().is_empty(), "empty protocol name");
        ensure!(
            !self.protocols.contains_key(name),
            "duplicate protocol: {name}"
        );
        self.protocols.insert(name.into(), factory);
        Ok(())
    }

    fn validate_model(&self, model: &ModelDefinition) -> Result<()> {
        ensure!(!model.name.trim().is_empty(), "empty model name");
        if let Some(key) = &model.product_key {
            ensure!(
                !key.is_empty()
                    && key.len() <= 64
                    && key
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)),
                "invalid product key"
            );
        }

        ensure!(
            self.protocols.contains_key(&model.protocol),
            "unknown protocol: {}",
            model.protocol
        );
        ensure!(
            !self.models.contains_key(&model.name),
            "duplicate model: {}",
            model.name
        );
        ensure!(
            model.command_limit.is_finite() && model.command_limit > 0.,
            "invalid command limit"
        );
        ensure!(
            model.reduction.is_finite() && model.reduction > 0.,
            "invalid reduction"
        );
        ensure!(
            !model.parameter_source.trim().is_empty(),
            "model requires a parameter source"
        );
        if let Some(torque) = model.torque_nm_at_limit {
            ensure!(torque.is_finite() && torque > 0., "invalid model torque");
        }
        ensure!(
            model.command_mode != CommandMode::Torque || model.torque_nm_at_limit.is_some(),
            "torque model requires an explicit torque mapping"
        );
        Ok(())
    }

    pub fn register_model(&mut self, model: ModelDefinition) -> Result<()> {
        self.validate_model(&model)?;
        self.models.insert(model.name.clone(), model);
        Ok(())
    }

    /// Parse and validate the whole batch before changing the registry.
    pub fn load_models_json(&mut self, data: &str) -> Result<()> {
        let models: Vec<ModelDefinition> =
            serde_json::from_str(data).context("read device models")?;
        let mut names = std::collections::BTreeSet::new();
        for model in &models {
            self.validate_model(model)?;
            ensure!(
                names.insert(&model.name),
                "duplicate model in batch: {}",
                model.name
            );
        }
        for model in models {
            self.models.insert(model.name.clone(), model);
        }
        Ok(())
    }

    pub fn model(&self, name: &str) -> Result<&ModelDefinition> {
        self.models
            .get(name)
            .with_context(|| format!("unknown motor model: {name}"))
    }

    pub(crate) fn create(
        &self,
        spec: &MotorSpec,
    ) -> Result<(ModelDefinition, Box<dyn MotorDriver>)> {
        let model = self.model(&spec.model)?;
        let factory = self
            .protocols
            .get(&model.protocol)
            .context("model protocol not registered")?;
        let driver = factory(spec, model)
            .with_context(|| format!("motor {} (model {})", spec.name, model.name))?;
        Ok((model.clone(), driver))
    }
}
