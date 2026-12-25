//! Static Webots hinge discovery. Never evaluate PROTO templates or infer
//! actuator names from geometry. Coordinates are local to the parent body.
use serde::Serialize;
use std::{collections::BTreeSet, path::Path};

#[derive(Debug, Serialize)]
pub struct Hinge {
    pub name: String,
    pub axis: [f64; 3],
    pub anchor: [f64; 3],
    pub passive: bool,
    pub min_stop: Option<f64>,
    pub max_stop: Option<f64>,
}

// Keep only direct fields. A nested endpoint must not donate its motor to
// an unpowered bearing above it.
fn field<'a>(t: &'a [&'a str], name: &str) -> Option<&'a [&'a str]> {
    let mut depth = 0;
    for (i, item) in t.iter().enumerate() {
        match *item {
            "{" | "[" => depth += 1,
            "}" | "]" => depth -= 1,
            key if depth == 0 && key == name => return Some(&t[i + 1..]),
            _ => {}
        }
    }
    None
}
fn body<'a>(t: &'a [&'a str]) -> Option<&'a [&'a str]> {
    let close = match *t.first()? {
        "{" => "}",
        "[" => "]",
        _ => return None,
    };
    let mut depth = 0;
    for (i, x) in t.iter().enumerate() {
        if x == &t[0] {
            depth += 1;
        }
        if *x == close {
            depth -= 1;
            if depth == 0 {
                return Some(&t[1..i]);
            }
        }
    }
    None
}
fn device(t: &[&str], kind: &str) -> Option<String> {
    if t.iter().filter(|x| **x == kind).count() != 1 {
        return None;
    }
    let name = field(body(field(t, kind)?)?, "name")?.first()?;
    Some(name.strip_prefix('"')?.strip_suffix('"')?.to_owned())
}
fn number(s: &str) -> Option<f64> {
    s.parse::<f64>().ok().filter(|x| x.is_finite())
}
fn vector(t: &[&str], key: &str, default: [f64; 3]) -> Option<[f64; 3]> {
    let Some(x) = field(t, key) else {
        return Some(default);
    };
    Some([number(x.first()?)?, number(x.get(1)?)?, number(x.get(2)?)?])
}
fn parse(text: &str) -> Vec<Hinge> {
    if text.contains("%<") || text.contains("%{") {
        return vec![];
    }
    let t: Vec<_> = crate::variants::tokens(text)
        .into_iter()
        .map(|(a, b)| &text[a..b])
        .collect();
    let mut result = vec![];
    for (i, &token) in t.iter().enumerate() {
        if token != "HingeJoint" {
            continue;
        }
        let Some(joint) = body(&t[i + 1..]) else {
            continue;
        };
        let Some(params) = field(joint, "HingeJointParameters").and_then(body) else {
            continue;
        };
        let devices = match field(joint, "device") {
            None => &[][..],
            Some(x) => {
                let Some(list) = body(x) else { continue };
                list
            }
        };
        let passive = devices.is_empty()
            || (field(devices, "RotationalMotor").is_none()
                && !devices.contains(&"USE")
                && !devices.contains(&"IS"));
        let name = if passive {
            if i >= 2 && t[i - 2] == "DEF" {
                t[i - 1].to_owned()
            } else {
                format!("hinge_{}", i)
            }
        } else {
            let Some(name) = device(devices, "RotationalMotor") else {
                continue;
            };
            if name.is_empty()
                || device(devices, "PositionSensor") != Some(format!("{name}_sensor"))
            {
                continue;
            }
            name
        };
        let (Some(axis), Some(anchor)) = (
            vector(params, "axis", [1., 0., 0.]),
            vector(params, "anchor", [0.; 3]),
        ) else {
            continue;
        };
        if axis == [0.; 3] {
            continue;
        }
        let stop = |key| field(params, key).and_then(|v| number(v.first()?));
        result.push(Hinge {
            name,
            axis,
            anchor,
            passive,
            min_stop: stop("minStop"),
            max_stop: stop("maxStop"),
        });
    }
    let mut names = BTreeSet::new();
    let mut repeated = BTreeSet::new();
    for h in &result {
        if !names.insert(h.name.clone()) {
            repeated.insert(h.name.clone());
        }
    }
    result.retain(|h| !repeated.contains(&h.name));
    result
}
pub fn discover(path: &Path) -> anyhow::Result<Vec<Hinge>> {
    Ok(parse(&std::fs::read_to_string(path)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nested_devices_and_comments() {
        let text = r#"# HingeJoint { jointParameters HingeJointParameters {} }
        DEF Bearing HingeJoint { jointParameters HingeJointParameters { axis 0 1 0 }
          endPoint Solid { children [ HingeJoint {
            jointParameters HingeJointParameters { axis -1 0 0 anchor 1 2 3 minStop -0.4 }
            device [ RotationalMotor { name "lift" } PositionSensor { name "lift_sensor" } ]
          } ] } }
        HingeJoint { jointParameters HingeJointParameters {} device [RotationalMotor { name "missing" }] }"#;
        let h = parse(text);
        assert_eq!(h.len(), 2);
        assert!(h[0].passive);
        assert_eq!(h[0].name, "Bearing");
        assert!(!h[1].passive);
        assert_eq!(h[1].anchor, [1., 2., 3.]);
        assert_eq!(h[1].min_stop, Some(-0.4));
    }
    #[test]
    fn current_models_match_motor_bindings() {
        for name in ["assembly27", "infantry"] {
            let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../configs/robots");
            let cfg: arena_config::RobotDefinition =
                serde_json::from_slice(&std::fs::read(dir.join(format!("{name}.json"))).unwrap())
                    .unwrap();
            let candidates = discover(&dir.join(cfg.model.prototype)).unwrap();
            let actual: BTreeSet<_> = candidates
                .into_iter()
                .filter(|h| !h.passive)
                .map(|h| h.name)
                .collect();
            assert_eq!(
                actual,
                cfg.hardware.unwrap().devices.joints.into_iter().collect()
            );
        }
    }
}
