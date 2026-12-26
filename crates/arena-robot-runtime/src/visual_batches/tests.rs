use super::*;
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("arena-batches-{}", crate::generation()));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn visual(name: &str, color: &str, mesh: &str) -> String {
    format!(
        "DEF {name} Shape {{ castShadows FALSE appearance PBRAppearance {{ baseColor {color} roughness 0.4 metalness 0.3 }} geometry Mesh {{ url [ \"{mesh}\" ] }} }}"
    )
}
#[test]
fn headless_keeps_bounding_objects_and_sensor_views() {
    let (f, p) = fixture();
    let display = visual("ARM_1_VISUAL", "1 0 0", "one.obj");
    let collision = visual("BODY_0_VISUAL", "0 1 0", "two.obj");
    let original = format!(
        "Robot {{ children [ {display} ] boundingObject Group {{ children [ {collision} ] }} physics Physics {{ mass 2 }} }}"
    );
    std::fs::write(&p, &original).unwrap();
    let target = prepare(&p, &f.0.join("run"), true).unwrap();
    let result = std::fs::read_to_string(target).unwrap();
    assert!(!result.contains("ARM_1_VISUAL"));
    assert!(result.contains("boundingObject Group { children [ DEF BODY_0_VISUAL"));
    assert!(result.contains("two.obj"));
    assert!(result.contains("physics Physics { mass 2 }"));
    assert_eq!(std::fs::read_to_string(&p).unwrap(), original);
    for node in [
        "Lidar {}",
        "Camera {}",
        "RangeFinder {}",
        "USE ARM_1_VISUAL",
        "EXTERNPROTO \"a.proto\"",
    ] {
        let with_sensor = original.replace("children [", &format!("children [ {node}"));
        assert!(!sensor_free(&with_sensor));
        std::fs::write(&p, with_sensor).unwrap();
        let path = prepare(&p, &f.0.join("sensor"), true).unwrap();
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.contains("ARM_1_VISUAL"));
    }
}

#[test]
fn headless_cad_pose_only_accepts_one_static_display_shape() {
    let pose = |inside: &str| {
        format!(
            "DEF INSTANCE_15_VISUAL Pose {{ translation 0 1 2 rotation 1 0 0 1.57 children [ {inside} ] }}"
        )
    };
    let named = visual("arm_instance_15_visual", "1 0 0", "arm-3-display.obj");
    for line in [
        &named[..],
        named.strip_prefix("DEF arm_instance_15_visual ").unwrap(),
    ] {
        let text = pose(line);
        let ts = tokens(&text);
        assert_eq!(display_pose_end(&ts, 0), Some(ts.len()));
    }
    for text in [
        pose(&format!("{} Solid {{}}", named)),
        pose("Robot {}"),
        pose(&named.replace("-display.obj", "-collision.obj")),
    ] {
        assert!(display_pose_end(&tokens(&text), 0).is_none());
    }
}

#[test]
fn headless_installed_prototypes_retain_physics() {
    // Compare all tokens except the source's authoring visuals and
    // resolve relative collision URLs before comparing.
    for (model, count) in [
        ("infantry/model/Infantry.proto", 77),
        ("assembly27/1.0.6/model/Heavy.proto", 449),
        ("assembly27/1.0.7/model/Heavy.proto", 356),
    ] {
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../assets/robots")
            .join(model);
        if !source.exists() {
            continue;
        }
        let source = source.canonicalize().unwrap();
        let original = std::fs::read_to_string(&source).unwrap();
        let f = Fixture::new();
        let output = prepare(&source, &f.0, true).unwrap();
        let actual = std::fs::read_to_string(output).unwrap();
        let mut expected = Vec::new();
        let ts = tokens(&original);
        let mut skipped = 0;
        let mut i = 0;
        while i < ts.len() {
            if ts[i].value == "DEF" && ts.get(i + 1).is_some_and(|t| t.value.ends_with("_VISUAL")) {
                assert!(matches!(ts[i + 2].value, "Shape" | "Pose"));
                i = close(&ts, i + 3, "{", "}").unwrap() + 1;
                skipped += 1;
                continue;
            }
            let value = ts[i].value;
            expected.push(
                if i >= 2 && ts[i - 2].value == "url" && ts[i - 1].value == "[" {
                    serde_json::to_string(
                        &source
                            .parent()
                            .unwrap()
                            .join(serde_json::from_str::<String>(value).unwrap()),
                    )
                    .unwrap()
                } else {
                    value.to_owned()
                },
            );
            i += 1;
        }
        assert_eq!(skipped, count, "{model}");
        let ts = tokens(&actual);
        assert_eq!(ts.len(), expected.len(), "{model}");
        for (n, (a, b)) in ts.iter().zip(expected.iter()).enumerate() {
            assert_eq!(a.value, b, "{model} token {n}");
        }
    }
}

fn fixture() -> (Fixture, PathBuf) {
    let f = Fixture::new();
    std::fs::write(f.0.join("one.obj"), "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n").unwrap();
    std::fs::write(f.0.join("two.obj"), "v 0 0 1\nv 1 0 1\nv 0 1 1\nf 3 2 1\n").unwrap();
    let p = f.0.join("Fixture.proto");
    (f, p)
}
// 合并保留顶点数、面绕序，后一个网格的索引正确偏移；源文件不变。
#[test]
fn preserves_geometry_and_source() {
    let (f, p) = fixture();
    let source = format!(
        "PROTO Fixture [] {{ Robot {{ children [ {} {} ] physics Physics {{ mass 12 }} }} }}",
        visual("BODY_0_VISUAL", "1 0 0", "one.obj"),
        visual("BODY_1_VISUAL", "1 0 0", "two.obj")
    );
    std::fs::write(&p, &source).unwrap();
    let out = prepare(&p, &f.0.join("runtime"), false).unwrap();
    assert_ne!(out, p);
    assert_eq!(std::fs::read_to_string(&p).unwrap(), source);
    let merged = std::fs::read_to_string(f.0.join("runtime/batch-0.obj")).unwrap();
    assert!(merged.contains("f 1//1 2//1 3//1\n"));
    assert!(merged.contains("f 6//2 5//2 4//2\n"));
    assert_eq!(merged.lines().filter(|l| l.starts_with("v ")).count(), 6);
    let proto = std::fs::read_to_string(out).unwrap();
    assert_eq!(
        tokens(&proto).iter().filter(|t| t.value == "Shape").count(),
        1
    );
    assert!(proto.contains("physics Physics { mass 12 }"));
}
#[test]
fn heavy_anonymous_display_chunks_keep_hard_edges_and_materials() {
    let (f, p) = fixture();
    std::fs::write(
        f.0.join("chassis-display-0.obj"),
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\nf 1 4 2\n",
    )
    .unwrap();
    let anonymous = visual("BODY_0_VISUAL", "0.1 0.2 0.3", "chassis-display-0.obj").replacen(
        "DEF BODY_0_VISUAL ",
        "",
        1,
    );
    let collision = format!("boundingObject Group {{ children [ {anonymous} ] }}");
    let source = format!(
        "PROTO Fixture [] {{ Robot {{ children [ DEF CHASSIS_VISUAL Group {{ children [ {anonymous} ] }} ] {collision} physics Physics {{ mass 12 }} }} }}"
    );
    std::fs::write(&p, &source).unwrap();
    let target = prepare(&p, &f.0.join("runtime"), false).unwrap();
    assert_ne!(target, p);
    assert_eq!(std::fs::read_to_string(&p).unwrap(), source);
    let output = std::fs::read_to_string(target).unwrap();
    assert!(output.contains("DEF CHASSIS_VISUAL Group"));
    assert!(output.contains("baseColor 0.1 0.2 0.3 roughness 0.4 metalness 0.3"));
    assert!(output.contains("physics Physics { mass 12 }"));
    let report: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.0.join("runtime/batches.json")).unwrap()).unwrap();
    assert_eq!(report["batches"].as_array().unwrap().len(), 1);
    let mesh = std::fs::read_to_string(f.0.join("runtime/batch-0.obj")).unwrap();
    assert!(mesh.contains("vn 0 0 1\n"));
    assert!(mesh.contains("vn 0 1 0\n"));
    assert!(mesh.contains("f 1//1 2//1 3//1\n"));
    assert!(mesh.contains("f 1//2 4//2 2//2\n"));
    assert!(output.contains("chassis-display-0.obj")); // collision retains original mesh
}
// 共用顶点的垂直平面必须保留不同法线，不能平均成导致鼓包的斜向法线。
#[test]
fn perpendicular_faces_keep_separate_normals() {
    let (f, _) = fixture();
    let p = f.0.join("corner.obj");
    std::fs::write(&p, "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\nf 1 4 2\n").unwrap();
    let (text, vertices, triangles, render_vertices) = merge(&[p]).unwrap();
    assert_eq!((vertices, triangles, render_vertices), (4, 2, 6));
    assert!(text.contains("vn 0 0 1\n"));
    assert!(text.contains("vn 0 1 0\n"));
    assert!(text.contains("f 1//1 2//1 3//1\n"));
    assert!(text.contains("f 1//2 4//2 2//2\n"));
}
// 异色、异部件、不同父节点及被USE引用的Shape必须保持各自身份。
#[test]
fn preserves_material_part_parent_and_def_references() {
    let (f, p) = fixture();
    for (second, separator, suffix) in [
        (visual("BODY_1_VISUAL", "0 1 0", "two.obj"), " ", ""),
        (visual("OTHER_1_VISUAL", "1 0 0", "two.obj"), " ", ""),
        (
            visual("BODY_1_VISUAL", "1 0 0", "two.obj"),
            "] } Group { children [",
            "",
        ),
        (
            visual("BODY_1_VISUAL", "1 0 0", "two.obj"),
            " ",
            "USE BODY_0_VISUAL",
        ),
    ] {
        let source = format!(
            "PROTO Fixture [] {{ Robot {{ children [ Group {{ children [ {} {separator} {second} ] }} {suffix} ] }} }}",
            visual("BODY_0_VISUAL", "1 0 0", "one.obj")
        );
        std::fs::write(&p, source).unwrap();
        let target = prepare(&p, &f.0.join("runtime"), false).unwrap();
        let result = std::fs::read_to_string(target).unwrap();
        assert_eq!(
            tokens(&result)
                .iter()
                .filter(|t| t.value == "Shape")
                .count(),
            2
        );
    }
}
// 有UV/法线等未支持属性时保留原始OBJ，不能悄悄丢弃材质或法线。
#[test]
fn unsupported_obj_is_not_rewritten() {
    let (f, p) = fixture();
    std::fs::write(f.0.join("two.obj"), "v 0 0 0\nvt 0 0\nf 1/1 1/1 1/1\n").unwrap();
    std::fs::write(
        &p,
        format!(
            "PROTO Fixture [] {{ Robot {{ children [ {} {} ] }} }}",
            visual("BODY_0_VISUAL", "1 0 0", "one.obj"),
            visual("BODY_1_VISUAL", "1 0 0", "two.obj")
        ),
    )
    .unwrap();
    let target = prepare(&p, &f.0.join("runtime"), false).unwrap();
    let text = std::fs::read_to_string(target).unwrap();
    assert!(text.contains("two.obj"));
    assert_eq!(
        tokens(&text).iter().filter(|t| t.value == "Shape").count(),
        2
    );
}
// 即使碰撞Shape使用相同命名规则，也禁止把它们当作绘制节点合并。
#[test]
fn collision_shapes_are_never_batched() {
    let (f, p) = fixture();
    std::fs::write(
        &p,
        format!(
            "PROTO Fixture [] {{ Robot {{ boundingObject Group {{ children [ {} {} ] }} }} }}",
            visual("BODY_0_VISUAL", "1 0 0", "one.obj"),
            visual("BODY_1_VISUAL", "1 0 0", "two.obj")
        ),
    )
    .unwrap();
    assert_eq!(prepare(&p, &f.0.join("runtime"), false).unwrap(), p);
}
#[test]
#[ignore = "requires legacy Heavy PROTO and full OBJ meshes"]
fn heavy_display_meshes_have_explicit_normals_without_geometry_changes() {
    let f = Fixture::new();
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/robots/assembly27/model/Heavy.proto")
        .canonicalize()
        .unwrap();
    let original = std::fs::read_to_string(&p).unwrap();
    let target = prepare(&p, &f.0, false).unwrap();
    assert_ne!(target, p);
    let report: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.0.join("batches.json")).unwrap()).unwrap();
    let mut triangles = 0;
    for batch in report["batches"].as_array().unwrap() {
        let meshes = batch["source_meshes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| p.parent().unwrap().join(v.as_str().unwrap()))
            .collect::<Vec<_>>();
        let (expected, vertices, faces, _) = merge(&meshes).unwrap();
        let actual = std::fs::read_to_string(batch["mesh"].as_str().unwrap()).unwrap();
        // The single-source converter and batch converter must retain identical
        // face positions/winding/normals, even when normal indexes differ.
        let expand = |text: &str| {
            let mut points = Vec::<[f64; 3]>::new();
            let mut normals = Vec::<[f64; 3]>::new();
            let mut corners = Vec::new();
            for line in text.lines() {
                let values = |s: &str| {
                    let v = s
                        .split_whitespace()
                        .map(|v| v.parse::<f64>().unwrap())
                        .collect::<Vec<_>>();
                    [v[0], v[1], v[2]]
                };
                if let Some(v) = line.strip_prefix("v ") {
                    points.push(values(v));
                }
                if let Some(n) = line.strip_prefix("vn ") {
                    normals.push(values(n));
                }
                if let Some(face) = line.strip_prefix("f ") {
                    for corner in face.split_whitespace() {
                        let (v, n) = corner.split_once("//").unwrap();
                        corners.push((
                            points[v.parse::<usize>().unwrap() - 1],
                            normals[n.parse::<usize>().unwrap() - 1],
                        ));
                    }
                }
            }
            corners
        };
        let expected = expand(&expected);
        let actual = expand(&actual);
        assert_eq!(expected.len(), actual.len());
        for ((point, normal), (other_point, other_normal)) in expected.iter().zip(&actual) {
            assert_eq!(point, other_point);
            assert!(
                normal
                    .iter()
                    .zip(other_normal)
                    .all(|(a, b)| (a - b).abs() < 2e-9)
            );
        }
        assert_eq!(batch["vertices"], vertices);
        triangles += faces;
    }
    assert_eq!(triangles, 1_793_764);
    let optimized = std::fs::read_to_string(target).unwrap();
    // Remove only visual Group subtrees and compare the complete physics structure.
    let physics = |text: &str| {
        let ts = tokens(text);
        let mut out = Vec::new();
        let mut i = 0;
        while i < ts.len() {
            if ts[i].value == "DEF"
                && ts.get(i + 1).is_some_and(|t| t.value.ends_with("_VISUAL"))
                && ts.get(i + 2).is_some_and(|t| t.value == "Group")
            {
                i = close(&ts, i + 3, "{", "}").unwrap() + 1;
            } else {
                out.push(ts[i].value.to_owned());
                i += 1;
            }
        }
        out
    };
    assert_eq!(physics(&original), physics(&optimized));
    assert_eq!(std::fs::read_to_string(p).unwrap(), original);
}
// 真实资产合批后仍保留所有面及硬边法线；全部物理节点与视觉以外的结构保持逐token一致。
#[test]
#[ignore = "requires installed Infantry OBJ meshes"]
fn infantry_batches_keep_physics_and_all_triangles() {
    let f = Fixture::new();
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/robots/infantry/model/Infantry.proto")
        .canonicalize()
        .unwrap();
    let original = std::fs::read_to_string(&p).unwrap();
    let out = prepare(&p, &f.0, false).unwrap();
    assert_ne!(out, p);
    let optimized = std::fs::read_to_string(&out).unwrap();
    fn without_visuals(s: &str) -> Vec<String> {
        let ts = tokens(s);
        let mut r = Vec::new();
        let mut i = 0;
        while i < ts.len() {
            if ts[i].value == "DEF" && ts.get(i + 2).is_some_and(|t| t.value == "Shape") {
                i = close(&ts, i + 3, "{", "}").unwrap() + 1;
                continue;
            }
            r.push(ts[i].value.to_owned());
            i += 1;
        }
        r
    }
    assert_eq!(without_visuals(&original), without_visuals(&optimized));
    assert!(
        tokens(&optimized)
            .iter()
            .filter(|t| t.value == "Shape")
            .count()
            < 77
    );
    let report: serde_json::Value =
        serde_json::from_slice(&std::fs::read(f.0.join("batches.json")).unwrap()).unwrap();
    assert!(report["removed_shapes"].as_u64().unwrap() > 0);
    assert!(
        report["batches"]
            .as_array()
            .unwrap()
            .iter()
            .all(|b| b["render_vertices"].as_u64().unwrap() <= 100_000)
    );
    let mut triangles = 0;
    let robot_tokens = tokens(&optimized);
    for (i, t) in robot_tokens.iter().enumerate() {
        if t.value == "url" {
            let url: String = serde_json::from_str(robot_tokens[i + 2].value).unwrap();
            let path = PathBuf::from(url);
            let path = if path.is_absolute() {
                path
            } else {
                p.parent().unwrap().join(path)
            };
            if path.extension().is_some_and(|e| e == "obj") {
                triangles += std::fs::read_to_string(path)
                    .unwrap()
                    .lines()
                    .filter(|l| l.starts_with("f "))
                    .count();
            }
        }
    }
    assert_eq!(triangles, 2_075_533);
    assert_eq!(std::fs::read_to_string(p).unwrap(), original);
}
