//! Minimal bindings checked against the installed Webots C headers. All calls stay on one thread.
use anyhow::{Result, ensure};
use std::ffi::{CStr, CString};
type Tag = u16;
unsafe extern "C" {
    fn wb_connector_enable_presence(tag: Tag, period: i32);
    fn wb_connector_get_presence(tag: Tag) -> i32;
    fn wb_connector_lock(tag: Tag);
    fn wb_connector_unlock(tag: Tag);
    fn wb_connector_is_locked(tag: Tag) -> bool;
    fn wb_lidar_enable(tag: Tag, period: i32);
    fn wb_lidar_enable_point_cloud(tag: Tag);
    fn wb_lidar_get_range_image(tag: Tag) -> *const f32;
    fn wb_lidar_get_fov(tag: Tag) -> f64;
    fn wb_lidar_get_min_range(tag: Tag) -> f64;
    fn wb_lidar_get_vertical_fov(tag: Tag) -> f64;
    fn wb_lidar_get_point_cloud(tag: Tag) -> *const LidarPoint;
    fn wb_lidar_get_horizontal_resolution(tag: Tag) -> i32;
    fn wb_lidar_get_number_of_layers(tag: Tag) -> i32;
    fn wb_accelerometer_enable(tag: Tag, period: i32);
    fn wb_accelerometer_get_values(tag: Tag) -> *const f64;
    fn wb_camera_enable(tag: Tag, period: i32);
    fn wb_camera_get_image(tag: Tag) -> *const u8;
    fn wb_camera_get_width(tag: Tag) -> i32;
    fn wb_camera_get_height(tag: Tag) -> i32;
    fn wb_robot_init() -> i32;
    fn wb_robot_cleanup();
    fn wb_robot_get_supervisor() -> bool;
    fn wb_supervisor_node_get_self() -> *mut libc::c_void;
    fn wb_supervisor_node_get_position(node: *mut libc::c_void) -> *const f64;
    fn wb_supervisor_node_get_orientation(node: *mut libc::c_void) -> *const f64;
    fn wb_robot_step(duration: i32) -> i32;
    fn wb_robot_get_name() -> *const libc::c_char;
    fn wb_robot_get_time() -> f64;
    fn wb_robot_get_basic_time_step() -> f64;
    fn wb_robot_get_device(name: *const libc::c_char) -> Tag;
    fn wb_motor_get_max_torque(tag: Tag) -> f64;
    fn wb_motor_get_max_velocity(tag: Tag) -> f64;
    fn wb_motor_set_position(tag: Tag, value: f64);
    fn wb_motor_set_velocity(tag: Tag, value: f64);
    fn wb_motor_set_torque(tag: Tag, value: f64);
    fn wb_motor_set_available_torque(tag: Tag, value: f64);
    fn wb_motor_enable_torque_feedback(tag: Tag, period: i32);
    fn wb_motor_get_torque_feedback(tag: Tag) -> f64;
    fn wb_position_sensor_enable(tag: Tag, period: i32);
    fn wb_position_sensor_get_value(tag: Tag) -> f64;
    fn wb_inertial_unit_enable(tag: Tag, period: i32);
    fn wb_inertial_unit_get_roll_pitch_yaw(tag: Tag) -> *const f64;
    fn wb_gps_enable(tag: Tag, period: i32);
    fn wb_gps_get_values(tag: Tag) -> *const f64;
    fn wb_gyro_enable(tag: Tag, period: i32);
    fn wb_gyro_get_values(tag: Tag) -> *const f64;
}
pub struct Robot {
    pub step_ms: i32,
    _thread_bound: std::marker::PhantomData<std::rc::Rc<()>>,
}
impl Robot {
    pub fn new(expected: &str) -> Result<Self> {
        unsafe {
            wb_robot_init();
        }
        let robot = Self {
            step_ms: unsafe { wb_robot_get_basic_time_step() } as i32,
            _thread_bound: Default::default(),
        };
        let actual = unsafe { CStr::from_ptr(wb_robot_get_name()) }.to_str()?;
        ensure!(actual == expected, "Webots robot name mismatch: {actual}");
        ensure!(robot.step_ms > 0, "invalid Webots step");
        Ok(robot)
    }
    /// Read only this robot; never traverse or mutate the world.
    pub fn pose(&self) -> Option<([f64; 3], [f64; 9])> {
        unsafe {
            if !wb_robot_get_supervisor() {
                return None;
            }
            let node = wb_supervisor_node_get_self();
            if node.is_null() {
                return None;
            }
            let position = wb_supervisor_node_get_position(node);
            let orientation = wb_supervisor_node_get_orientation(node);
            if position.is_null() || orientation.is_null() {
                return None;
            }
            let position: [f64; 3] = std::slice::from_raw_parts(position, 3).try_into().ok()?;
            let orientation: [f64; 9] =
                std::slice::from_raw_parts(orientation, 9).try_into().ok()?;
            position
                .iter()
                .chain(orientation.iter())
                .all(|v| v.is_finite())
                .then_some((position, orientation))
        }
    }
    pub fn step(&self) -> bool {
        unsafe { wb_robot_step(self.step_ms) != -1 }
    }
    pub fn time(&self) -> f64 {
        unsafe { wb_robot_get_time() }
    }
    pub fn device(&self, name: &str) -> Result<Tag> {
        let tag = unsafe { wb_robot_get_device(CString::new(name)?.as_ptr()) };
        ensure!(tag != 0, "missing Webots device {name}");
        Ok(tag)
    }
    pub fn connector(&self, name: &str) -> Result<Connector> {
        let tag = self.device(name)?;
        unsafe {
            wb_connector_enable_presence(tag, self.step_ms);
            wb_connector_unlock(tag);
        }
        Ok(Connector { tag })
    }
    pub fn joint(&self, name: &str, limit: f64) -> Result<Joint> {
        let motor = self.device(name)?;
        let sensor = self.device(&format!("{name}_sensor"))?;
        let maximum = unsafe { wb_motor_get_max_torque(motor) };
        let velocity_limit = unsafe { wb_motor_get_max_velocity(motor) };
        ensure!(
            maximum.is_finite()
                && maximum > 0.
                && velocity_limit.is_finite()
                && velocity_limit > 0.,
            "invalid physical actuator limits"
        );
        let limit = limit.min(maximum);
        unsafe {
            wb_motor_set_position(motor, f64::INFINITY);
            wb_motor_set_velocity(motor, 0.);
            wb_motor_set_available_torque(motor, limit);
            wb_motor_set_torque(motor, 0.);
            wb_motor_enable_torque_feedback(motor, self.step_ms);
            wb_position_sensor_enable(sensor, self.step_ms);
        }
        Ok(Joint {
            motor,
            sensor,
            limit,
            velocity_limit,
        })
    }
    pub fn lidar(&self, spec: &arena_devices::lidar::LidarSpec) -> Result<Lidar> {
        ensure!(
            self.step_ms <= 20 && 20 % self.step_ms == 0,
            "MID360 needs a physical step dividing 20 ms"
        );
        let tag = self.device(&spec.device)?;
        let gyro = self.device(&format!("{}_gyro", spec.device))?;
        let accel = self.device(&format!("{}_accelerometer", spec.device))?;
        unsafe {
            ensure!(
                wb_lidar_get_horizontal_resolution(tag) == spec.horizontal_resolution as i32
                    && wb_lidar_get_number_of_layers(tag) == spec.vertical_resolution as i32,
                "lidar dimensions differ from PROTO"
            );
            wb_lidar_enable(tag, 20);
            wb_lidar_enable_point_cloud(tag);
            wb_gyro_enable(gyro, self.step_ms);
            wb_accelerometer_enable(accel, self.step_ms);
        }
        Ok(Lidar {
            tag,
            gyro,
            accel,
            count: spec.horizontal_resolution as usize * spec.vertical_resolution as usize,
            max_range: spec.max_range_m as f32,
            // Only the lab profile aligns minRange with near=0.01. Otherwise
            // +inf could mean a near occluder: do not manufacture free space.
            trusted_misses: unsafe { wb_lidar_get_min_range(tag) } <= 0.010001,
            directions: beam_directions(
                spec.horizontal_resolution as usize,
                spec.vertical_resolution as usize,
                unsafe { wb_lidar_get_fov(tag) },
                unsafe { wb_lidar_get_vertical_fov(tag) },
            ),
            candidates: (0..spec.vertical_resolution as usize)
                .filter(|layer| {
                    52. - 104. * *layer as f64 / (spec.vertical_resolution - 1) as f64 >= -8.
                })
                .flat_map(|layer| {
                    (0..spec.horizontal_resolution as usize)
                        .map(move |column| layer * spec.horizontal_resolution as usize + column)
                })
                .collect(),
        })
    }
    pub fn camera(&self, name: &str, width: u32, height: u32, fps: f64) -> Result<Camera> {
        let tag = self.device(name)?;
        ensure!(
            unsafe { wb_camera_get_width(tag) } == width as i32
                && unsafe { wb_camera_get_height(tag) } == height as i32,
            "configured camera dimensions do not match PROTO"
        );
        let period_ms = ((1000. / fps / self.step_ms as f64).ceil() as i32).max(1) * self.step_ms;
        unsafe { wb_camera_enable(tag, period_ms) };
        Ok(Camera {
            tag,
            bytes: width as usize * height as usize * 4,
            period_ms,
        })
    }
    pub fn gps(&self, name: &str) -> Result<Gps> {
        let tag = self.device(name)?;
        unsafe {
            wb_gps_enable(tag, self.step_ms);
        }
        Ok(Gps(tag))
    }
    pub fn imu(&self, orientation: &str, angular_velocity: &str) -> Result<Imu> {
        let imu = self.device(orientation)?;
        let gyro = self.device(angular_velocity)?;
        unsafe {
            wb_inertial_unit_enable(imu, self.step_ms);
            wb_gyro_enable(gyro, self.step_ms);
        }
        Ok(Imu { imu, gyro })
    }
}
impl Drop for Robot {
    fn drop(&mut self) {
        unsafe {
            wb_robot_cleanup();
        }
    }
}
pub struct Joint {
    motor: Tag,
    sensor: Tag,
    limit: f64,
    velocity_limit: f64,
}
impl Joint {
    pub fn sample(&self) -> (f64, f64) {
        unsafe {
            (
                wb_position_sensor_get_value(self.sensor),
                wb_motor_get_torque_feedback(self.motor),
            )
        }
    }
    pub fn apply(&self, command: arena_devices::PhysicalCommand) -> arena_devices::PhysicalCommand {
        use arena_devices::PhysicalCommand;
        unsafe {
            match command {
                PhysicalCommand::Torque(value) => {
                    let applied = value.clamp(-self.limit, self.limit);
                    wb_motor_set_torque(self.motor, applied);
                    PhysicalCommand::Torque(applied)
                }
                PhysicalCommand::Velocity(value) => {
                    let applied = value.clamp(-self.velocity_limit, self.velocity_limit);
                    wb_motor_set_position(self.motor, f64::INFINITY);
                    wb_motor_set_available_torque(self.motor, self.limit);
                    wb_motor_set_velocity(self.motor, applied);
                    PhysicalCommand::Velocity(applied)
                }
            }
        }
    }
}
pub struct Imu {
    imu: Tag,
    gyro: Tag,
}
impl Imu {
    pub fn sample(&self) -> Result<([f64; 3], [f64; 3])> {
        unsafe {
            let rpy = wb_inertial_unit_get_roll_pitch_yaw(self.imu);
            let gyro = wb_gyro_get_values(self.gyro);
            ensure!(!rpy.is_null() && !gyro.is_null(), "null Webots IMU sample");
            Ok((
                [rpy.read(), rpy.add(1).read(), rpy.add(2).read()],
                [gyro.read(), gyro.add(1).read(), gyro.add(2).read()],
            ))
        }
    }
}

/// Optional internal physical-position diagnostic, not a synthetic native sensor feed.
pub struct Gps(Tag);
impl Gps {
    pub fn sample(&self) -> Option<[f64; 3]> {
        let values = unsafe { std::slice::from_raw_parts(wb_gps_get_values(self.0), 3) };
        values
            .iter()
            .all(|v| v.is_finite())
            .then(|| [values[0], values[1], values[2]])
    }
}

pub struct Camera {
    tag: Tag,
    bytes: usize,
    pub period_ms: i32,
}
impl Camera {
    pub fn image(&self) -> Option<Vec<u8>> {
        let ptr = unsafe { wb_camera_get_image(self.tag) };
        if ptr.is_null() {
            None
        } else {
            Some(unsafe { std::slice::from_raw_parts(ptr, self.bytes) }.to_vec())
        }
    }
}

#[repr(C)]
struct LidarPoint {
    x: f32,
    y: f32,
    z: f32,
    layer_id: i32,
    time: f32,
}
pub struct Lidar {
    tag: Tag,
    gyro: Tag,
    accel: Tag,
    count: usize,
    max_range: f32,
    trusted_misses: bool,
    candidates: Vec<usize>,
    directions: Vec<[f32; 3]>,
}
impl Lidar {
    pub fn imu(&self, time_ns: u64) -> Option<arena_devices::lidar::Imu> {
        unsafe {
            let g = wb_gyro_get_values(self.gyro);
            let a = wb_accelerometer_get_values(self.accel);
            if g.is_null() || a.is_null() {
                return None;
            }
            let gyro_rad_s = [*g, *g.add(1), *g.add(2)];
            let acceleration_g = [*a / 9.81, *a.add(1) / 9.81, *a.add(2) / 9.81];
            gyro_rad_s
                .iter()
                .chain(acceleration_g.iter())
                .all(|v| v.is_finite())
                .then_some(arena_devices::lidar::Imu {
                    time_ns,
                    gyro_rad_s,
                    acceleration_g,
                })
        }
    }
    pub fn points(
        &self,
        slice: u64,
        offset_ns: u32,
    ) -> Option<(
        Vec<arena_devices::lidar::Point>,
        Vec<arena_devices::lidar::Point>,
    )> {
        let ptr = unsafe { wb_lidar_get_point_cloud(self.tag) };
        let range = unsafe { wb_lidar_get_range_image(self.tag) };
        if ptr.is_null() || range.is_null() {
            return None;
        }
        let raw = unsafe { std::slice::from_raw_parts(ptr, self.count) };
        let range = unsafe { std::slice::from_raw_parts(range, self.count) };
        let count = arena_devices::lidar::POINTS_PER_SLICE.min(self.candidates.len());
        let shift = (slice.wrapping_mul(15485863) % self.candidates.len() as u64) as usize;
        let (mut hits, mut free) = (Vec::new(), Vec::new());
        for i in 0..count {
            let index = self.candidates
                [(i * self.candidates.len() / count + shift) % self.candidates.len()];
            let direction = self.directions[index];
            if direction[2] < (-7_f32).to_radians().sin()
                || direction[2] > 52_f32.to_radians().sin()
            {
                continue;
            }
            let p = &raw[index];
            let distance = p.x * p.x + p.y * p.y + p.z * p.z;
            if range[index] == f32::INFINITY && self.trusted_misses {
                free.push(arena_devices::lidar::Point {
                    xyz_m: direction.map(|v| v * self.max_range),
                    offset_ns,
                });
            } else if range[index].is_finite()
                && range[index] >= 0.01
                && distance.is_finite()
                && distance >= 0.01
                && distance <= self.max_range * self.max_range
            {
                hits.push(arena_devices::lidar::Point {
                    xyz_m: [p.x, p.y, p.z],
                    offset_ns,
                });
            }
            // NaN, negative infinity and invalid/near-clipped samples supply no free evidence.
        }
        Some((hits, free))
    }
}

// Webots R2025a fixed cylindrical lidar: pixel-centred azimuth, layer-centred elevation.
// Matches WbLidar::updatePointCloud; do not infer directions from infinite XYZ.
fn beam_directions(
    width: usize,
    layers: usize,
    horizontal_fov: f64,
    vertical_fov: f64,
) -> Vec<[f32; 3]> {
    (0..layers)
        .flat_map(|layer| {
            (0..width).map(move |column| {
                let phi = if layers > 1 {
                    vertical_fov * (0.5 - layer as f64 / (layers - 1) as f64)
                } else {
                    0.
                };
                let theta = horizontal_fov * (0.5 - (column as f64 + 0.5) / width as f64);
                [
                    (theta.cos() * phi.cos()) as f32,
                    (theta.sin() * phi.cos()) as f32,
                    phi.sin() as f32,
                ]
            })
        })
        .collect()
}

pub struct Connector {
    tag: Tag,
}
impl Connector {
    pub fn apply(&self, powered: bool) -> (bool, bool) {
        unsafe {
            let present = wb_connector_get_presence(self.tag) > 0;
            // No lock request while misaligned: never pull or teleport a remote head.
            if powered && present {
                wb_connector_lock(self.tag);
            } else {
                wb_connector_unlock(self.tag);
            }
            (
                present,
                powered && present && wb_connector_is_locked(self.tag),
            )
        }
    }
}

#[cfg(test)]
mod beam_tests {
    use super::*;
    // 方向遵循Webots像素中心约定，左右对称、分层且长度为1，避免无穷XYZ归一化。
    #[test]
    fn fixed_lidar_beam_directions_match_pixel_centres() {
        let dirs = beam_directions(4, 3, std::f64::consts::TAU, std::f64::consts::FRAC_PI_2);
        assert_eq!(dirs.len(), 12);
        for d in &dirs {
            assert!((d.iter().map(|v| v * v).sum::<f32>() - 1.).abs() < 1e-6);
        }
        assert!((dirs[0][2] - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-6);
        assert!(dirs[4][1] > 0. && dirs[7][1] < 0.);
        assert!(dirs[4][2].abs() < 1e-6);
        assert!((dirs[4][0] - dirs[7][0]).abs() < 1e-6);
    }
}
