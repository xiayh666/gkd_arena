import models from "../../../crates/arena-devices/src/models.json";
export const data = {
  scene: {
    id: "demo-scene",
    phase: "stopped",
    physics_running: false,
    competition_enabled: false,
    robots: [
      {
        instance_id: "robot-a",
        definition_id: "infantry",
        phase: "configured",
        environment_running: false,
        devices_ready: false,
        programs: [
          { id: "control", phase: "stopped", restart_count: 0, error: null },
        ],
      },
    ],
  },
};
export const catalog = {
  scene_id: "demo-scene",
  device_models: models,
  robots: [
    {
      instance_id: "robot-a",
      definition_id: "infantry",
      version: "1.0.0",
      can_buses: ["can0"],
      serial_ports: ["imu"],
      programs: [],
      motors: [
        {
          name: "yaw",
          model: "DJI_GM6020",
          bus: "can0",
          id: 1,
          joint: "yaw_joint",
        },
      ],
      imus: [],
      remotes: [],
    },
  ],
};
export const sceneDocument = {
  key: "demo-scene",
  revision: "revision-1",
  document: {
    id: "demo-scene",
    robots: [
      {
        id: "robot-a",
        template: "infantry",
        translation_m: [0, 0, 0],
        yaw_rad: 0,
        programs: null,
      },
    ],
  },
};
export const workspace = {
  id: "demo-scene",
  loaded_scene: "demo-scene",
  loaded_revision: "revision-1",
  scenes: [
    {
      key: "demo-scene",
      id: "demo-scene",
      robot_count: 1,
      revision: "revision-1",
    },
  ],
  templates: [
    {
      key: "infantry",
      definition_id: "infantry",
      version: "1.0.0",
      programs: ["control"],
    },
  ],
};
