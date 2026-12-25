use arena_config::{Geometry, SceneObject, validate_objects};
use std::collections::BTreeSet;
fn object() -> SceneObject {
    SceneObject {
        id: "obstacle".into(),
        geometry: Geometry::Box {
            size_m: [1., 2., 3.],
        },
        translation_m: [4., 5., 1.5],
        yaw_rad: 0.25,
        color: "#806040".into(),
        mass_kg: Some(12.),
    }
}
// 同一几何、位姿与质量用于世界实体和碰撞形状；静态物体不带Physics。
#[test]
fn world_solid_preserves_authoring_properties() {
    let mut o = object();
    validate_objects(&[o.clone()], &mut BTreeSet::new()).unwrap();
    let node = o.webots_node();
    assert!(node.contains("translation 4 5 1.5 rotation 0 0 1 0.25"));
    assert_eq!(node.matches("Box { size 1 2 3 }").count(), 2);
    assert!(node.contains("density -1 mass 12"));
    o.mass_kg = None;
    assert!(!o.webots_node().contains("physics"));
    o.geometry = Geometry::Cylinder {
        radius_m: 0.5,
        height_m: 2.,
    };
    assert_eq!(
        o.webots_node()
            .matches("Cylinder { radius 0.5 height 2")
            .count(),
        2
    );
    o.geometry = Geometry::Sphere { radius_m: 0.2 };
    assert_eq!(o.webots_node().matches("Sphere { radius 0.2").count(), 2);
}
// 拒绝跨机器人重复标识、非法尺寸、注入颜色及非正质量。
#[test]
fn rejects_invalid_object_data_and_shared_ids() {
    let mut ids = BTreeSet::from(["obstacle".into()]);
    assert!(validate_objects(&[object()], &mut ids).is_err());
    for invalid in ["../escape", "box\" {", ""] {
        let mut o = object();
        o.id = invalid.into();
        assert!(validate_objects(&[o], &mut BTreeSet::new()).is_err());
    }
    let mut o = object();
    o.mass_kg = Some(0.);
    assert!(validate_objects(&[o], &mut BTreeSet::new()).is_err());
    let mut o = object();
    o.geometry = Geometry::Box {
        size_m: [1., -1., 1.],
    };
    assert!(validate_objects(&[o], &mut BTreeSet::new()).is_err());
    let mut o = object();
    o.color = "#x00000".into();
    assert!(validate_objects(&[o], &mut BTreeSet::new()).is_err());
}
