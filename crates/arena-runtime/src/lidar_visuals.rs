//! The same small box assembly is projected to Webots and GLB; no parallel hand-built preview.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::BTreeMap;
#[derive(Clone)]
pub struct Part {
    pub name: String,
    pub center: [f64; 3],
    pub size: [f64; 3],
    pub color: [f64; 3],
}
pub fn parts(id: &str, c: &crate::lidars::Configuration) -> Vec<Part> {
    if !c.housing {
        return Vec::new();
    }
    let mut boxes = vec![
        ([0., 0., -0.04], [0.065, 0.065, 0.035], [0.16, 0.17, 0.19]),
        (
            [0., 0., -0.017],
            [0.067, 0.067, 0.008],
            [0.025, 0.055, 0.065],
        ),
        ([0., 0., -0.009], [0.065, 0.065, 0.004], [0.22, 0.24, 0.26]),
        (
            [0.033, 0., -0.014],
            [0.002, 0.008, 0.004],
            [0.15, 0.65, 0.3],
        ),
    ];
    if c.bracket {
        boxes.extend([
            ([0., -0.052, 0.], [0.012, 0.008, 0.12], [0.13, 0.14, 0.16]),
            ([0., 0.052, 0.], [0.012, 0.008, 0.12], [0.13, 0.14, 0.16]),
            ([0., 0., -0.06], [0.014, 0.112, 0.008], [0.13, 0.14, 0.16]),
            ([0., 0., 0.06], [0.04, 0.112, 0.008], [0.13, 0.14, 0.16]),
            ([0., 0., -0.045], [0.025, 0.025, 0.024], [0.13, 0.14, 0.16]),
        ]);
    }
    boxes
        .into_iter()
        .enumerate()
        .map(|(i, (center, size, color))| Part {
            name: format!("ARENA_LIDAR_{id}_{i}_VISUAL"),
            center,
            size,
            color,
        })
        .collect()
}
pub fn proto(parts: &[Part]) -> String {
    let vector = |v: [f64; 3]| format!("{} {} {}", v[0], v[1], v[2]);
    parts.iter().map(|p|format!("Pose {{ translation {} children [ DEF {} Shape {{ castShadows FALSE appearance PBRAppearance {{ baseColor {} roughness 0.6 metalness 0.15 }} geometry Box {{ size {} }} }} ] }}\n",vector(p.center),p.name,vector(p.color),vector(p.size))).collect()
}
type Matrix = [[f64; 4]; 4];
fn identity() -> Matrix {
    [
        [1., 0., 0., 0.],
        [0., 1., 0., 0.],
        [0., 0., 1., 0.],
        [0., 0., 0., 1.],
    ]
}
fn multiply(a: Matrix, b: Matrix) -> Matrix {
    std::array::from_fn(|r| std::array::from_fn(|c| (0..4).map(|k| a[r][k] * b[k][c]).sum()))
}
fn pose(t: [f64; 3], a: [f64; 4], scale: [f64; 3]) -> Matrix {
    let mut m = identity();
    let length = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
    if a[3] != 0. && length > 0. {
        let x = a[0] / length;
        let y = a[1] / length;
        let z = a[2] / length;
        let (s, c) = a[3].sin_cos();
        let k = 1. - c;
        m[0][..3].copy_from_slice(&[c + x * x * k, x * y * k - z * s, x * z * k + y * s]);
        m[1][..3].copy_from_slice(&[y * x * k + z * s, c + y * y * k, y * z * k - x * s]);
        m[2][..3].copy_from_slice(&[z * x * k - y * s, z * y * k + x * s, c + z * z * k]);
    }
    for r in 0..3 {
        for (c, s) in scale.iter().enumerate() {
            m[r][c] *= s;
        }
        m[r][3] = t[r];
    }
    m
}
// Resolve static ancestor transforms, including the physical link above a mounted sensor.
fn mount_matrix(source: &str, mount: &crate::cameras::Mount) -> Result<Matrix> {
    let spans = crate::variants::tokens(source);
    let t = |i: usize| spans.get(i).map(|&(a, b)| &source[a..b]).unwrap_or("");
    let mut ends = vec![0; spans.len()];
    let mut stack = Vec::new();
    for i in 0..spans.len() {
        if matches!(t(i), "{" | "[") {
            stack.push(i);
        } else if matches!(t(i), "}" | "]") {
            let open = stack.pop().context("unbalanced sensor mount")?;
            ends[open] = i;
        }
    }
    let target = (0..spans.len())
        .find(|&i| {
            t(i + 1) == "{"
                && if mount.parent.is_empty() {
                    t(i) == "Robot"
                } else {
                    i >= 2 && t(i - 2) == "DEF" && t(i - 1) == mount.parent && t(i) == "Solid"
                }
        })
        .context("unknown sensor visual mount")?;
    let mut result = identity();
    for i in 0..=target {
        if t(i + 1) != "{"
            || ends[i + 1] < target
            || !matches!(t(i), "Robot" | "Solid" | "Pose" | "Transform")
        {
            continue;
        }
        let mut translation = [0.; 3];
        let mut rotation = [0., 0., 1., 0.];
        let mut scale = [1.; 3];
        let mut j = i + 2;
        while j < ends[i + 1] {
            let count = match t(j) {
                "translation" | "scale" => 3,
                "rotation" => 4,
                _ => 0,
            };
            if count > 0 {
                if t(j + 1) == "IS" {
                    ensure!(t(i) == "Robot", "non-static sensor ancestor");
                    j += 3;
                    continue;
                } else {
                    let values = (1..=count)
                        .map(|k| {
                            t(j + k)
                                .parse::<f64>()
                                .context("invalid sensor ancestor transform")
                        })
                        .collect::<Result<Vec<_>>>()?;
                    match t(j) {
                        "translation" => translation.copy_from_slice(&values),
                        "rotation" => rotation.copy_from_slice(&values),
                        "scale" => scale.copy_from_slice(&values),
                        _ => {}
                    }
                    j += count + 1;
                    continue;
                }
            }
            if matches!(t(j), "{" | "[") {
                j = ends[j] + 1;
            } else {
                j += 1;
            }
        }
        result = multiply(result, pose(translation, rotation, scale));
    }
    Ok(multiply(
        result,
        pose(mount.translation_m, mount.rotation, [1.; 3]),
    ))
}
fn array(
    gltf: &mut Value,
    bin: &mut Vec<u8>,
    data: &[u8],
    count: usize,
    kind: &str,
    component: u32,
    bounds: Option<([f32; 3], [f32; 3])>,
) -> usize {
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    let offset = bin.len();
    bin.extend_from_slice(data);
    let views = gltf["bufferViews"].as_array_mut().unwrap();
    let view = views.len();
    views.push(json!({"buffer":0,"byteOffset":offset,"byteLength":data.len()}));
    let mut item = json!({"bufferView":view,"componentType":component,"count":count,"type":kind});
    if let Some((min, max)) = bounds {
        item["min"] = json!(min);
        item["max"] = json!(max);
    }
    let accessors = gltf["accessors"].as_array_mut().unwrap();
    let index = accessors.len();
    accessors.push(item);
    index
}
#[derive(Default)]
pub struct Added {
    pub edges: BTreeMap<String, Value>,
    pub edge_bytes: Vec<u8>,
    pub bounds: Vec<[f64; 3]>,
    pub shapes: usize,
}
pub fn append(
    gltf: &mut Value,
    bin: &mut Vec<u8>,
    source: &str,
    spec: &crate::variants::Spec,
    edge_offset: usize,
) -> Result<Added> {
    let mut added = Added::default();
    for (id, entry) in &spec.entries {
        let Some(c) = entry.lidar.as_ref().filter(|c| c.housing) else {
            continue;
        };
        let parts = parts(id.trim_start_matches("component:"), c);
        let matrix = mount_matrix(source, &c.mount)?;
        let mut children = Vec::new();
        for p in parts {
            let corners: [[f32; 3]; 8] = std::array::from_fn(|i| {
                std::array::from_fn(|k| {
                    (p.center[k]
                        + p.size[k]
                            * if (([0, 1, 2, 3, 4, 5, 6, 7][i] >> k) & 1) == 1 {
                                0.5
                            } else {
                                -0.5
                            }) as f32
                })
            });
            // Binary corner order is x=bit0, y=bit1, z=bit2.
            let faces = [
                ([0, 2, 3, 1], [0., 0., -1.]),
                ([4, 5, 7, 6], [0., 0., 1.]),
                ([0, 4, 6, 2], [-1., 0., 0.]),
                ([1, 3, 7, 5], [1., 0., 0.]),
                ([0, 1, 5, 4], [0., -1., 0.]),
                ([2, 6, 7, 3], [0., 1., 0.]),
            ];
            let mut positions = Vec::new();
            let mut normals = Vec::new();
            let mut indices = Vec::new();
            for (f, (corners_i, normal)) in faces.iter().enumerate() {
                for i in corners_i {
                    positions.extend(corners[*i]);
                    normals.extend(normal);
                }
                for i in [0u32, 1, 2, 0, 2, 3] {
                    indices.push(f as u32 * 4 + i);
                }
            }
            let floats = |values: &[f32]| {
                values
                    .iter()
                    .flat_map(|f| f.to_le_bytes())
                    .collect::<Vec<_>>()
            };
            let min = std::array::from_fn(|k| (p.center[k] - p.size[k] / 2.) as f32);
            let max = std::array::from_fn(|k| (p.center[k] + p.size[k] / 2.) as f32);
            let pos = array(
                gltf,
                bin,
                &floats(&positions),
                24,
                "VEC3",
                5126,
                Some((min, max)),
            );
            let norm = array(gltf, bin, &floats(&normals), 24, "VEC3", 5126, None);
            let index = array(
                gltf,
                bin,
                &indices
                    .iter()
                    .flat_map(|i| i.to_le_bytes())
                    .collect::<Vec<_>>(),
                36,
                "SCALAR",
                5125,
                None,
            );
            let materials = gltf["materials"].as_array_mut().context("GLB materials")?;
            let material = materials.len();
            materials.push(json!({"name":p.name,"pbrMetallicRoughness":{"baseColorFactor":[p.color[0],p.color[1],p.color[2],1.],"roughnessFactor":0.6,"metallicFactor":0.15}}));
            let meshes = gltf["meshes"].as_array_mut().context("GLB meshes")?;
            let mesh = meshes.len();
            meshes.push(json!({"name":p.name,"primitives":[{"attributes":{"POSITION":pos,"NORMAL":norm},"indices":index,"material":material}]}));
            let nodes = gltf["nodes"].as_array_mut().unwrap();
            children.push(nodes.len());
            nodes.push(json!({"name":p.name,"mesh":mesh,"matrix":(0..16).map(|i|matrix[i%4][i/4]).collect::<Vec<_>>()}));
            let offset = added.edge_bytes.len() + edge_offset;
            for i in 0..8 {
                for k in 0..3 {
                    let j = i ^ (1 << k);
                    if i < j {
                        added.edge_bytes.extend(floats(&corners[i]));
                        added.edge_bytes.extend(floats(&corners[j]));
                    }
                }
            }
            added
                .edges
                .insert(p.name, json!({"offset":offset,"count":72}));
            for corner in corners {
                added.bounds.push(std::array::from_fn(|r| {
                    matrix[r][3] + (0..3).map(|k| matrix[r][k] * corner[k] as f64).sum::<f64>()
                }));
            }
            added.shapes += 1;
        }
        let nodes = gltf["nodes"].as_array_mut().unwrap();
        let group = nodes.len();
        nodes.push(json!({"name":format!("lidar_{}",id.trim_start_matches("component:")),"children":children}));
        let root = gltf["scenes"][0]["nodes"][0].as_u64().context("GLB root")? as usize;
        gltf["nodes"][root]["children"]
            .as_array_mut()
            .context("GLB root children")?
            .push(json!(group));
    }
    if added.shapes > 0 {
        gltf["buffers"][0]["byteLength"] = json!(bin.len());
    }
    Ok(added)
}
#[cfg(test)]
mod tests {
    use super::*;
    // An inverted top mount must transform the housing and bracket identically in PROTO and GLB.
    #[test]
    fn inverted_mount_projects_same_boxes() {
        let c:crate::lidars::Configuration=serde_json::from_value(json!({"enabled":true,"housing":true,"bracket":true,"horizontal_resolution":1024,"vertical_resolution":64,"max_range_m":40,"mount":{"parent":"","translation_m":[0,0,0.37],"rotation":[1,0,0,std::f64::consts::PI]}})).unwrap();
        let p = parts("mid360", &c);
        assert_eq!(p.len(), 9);
        assert!(proto(&p).contains("ARENA_LIDAR_mid360_0_VISUAL"));
        let dynamic_source = "PROTO Fixture [ field SFVec3f translation 0 0 0 field SFRotation rotation 0 0 1 0 ] { Robot { translation IS translation rotation IS rotation children [] } }";
        assert!(mount_matrix(dynamic_source, &c.mount).is_ok());
        let m = mount_matrix("PROTO Fixture [] { Robot { children [] } }", &c.mount).unwrap();
        assert!((m[2][2] + 1.).abs() < 1e-12);
        assert_eq!(m[2][3], 0.37);
        let mut gltf = json!({"bufferViews":[],"accessors":[],"materials":[],"meshes":[],"nodes":[{"children":[]}],"scenes":[{"nodes":[0]}],"buffers":[{"byteLength":0}]});
        let spec:crate::variants::Spec=serde_json::from_value(json!({"name":"sentry","colors":{},"motors":{},"entries":{"component:mid360":{"name":"MID360","kind":"component","component_type":"lidar","lidar":c}}})).unwrap();
        let mut bin = Vec::new();
        let added = append(
            &mut gltf,
            &mut bin,
            "PROTO Fixture [] { Robot { children [] } }",
            &spec,
            100,
        )
        .unwrap();
        assert_eq!(added.shapes, 9);
        assert_eq!(added.edges["ARENA_LIDAR_mid360_0_VISUAL"]["offset"], 100);
        assert!(added.bounds.iter().all(|p| p[2] > 0.30 && p[2] < 0.44));
        assert_eq!(gltf["nodes"][1]["matrix"][14], 0.37);
    }
}
