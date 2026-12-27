import * as S from 'effect/Schema';
import type {Catalog, DeviceModel, MotorDrive, Operation, Status, VisualModel, Workspace} from '../api';
import {contract, list} from '../core/contract';

const text = S.String;
const names = list(text);
const id = S.NonEmptyString;
const device = S.Struct({name: text, serial_port: text});

export const visualModel = S.Struct({
  url:text, poster:S.optional(text), triangles:S.Finite, up_axis:text, nodes:names,
  source_sha256:S.optional(text), model_revision:S.optional(text), geometry_revision:S.optional(id),
}) satisfies S.Schema<VisualModel>;
const visual = S.optional(S.NullOr(visualModel));

export const deviceModel = S.Struct({
  name: id, protocol: text, command_mode: text, command_limit: S.Finite, reduction: S.Finite,
  torque_nm_at_limit: S.NullOr(S.Finite), parameter_source: text, parameters: S.Record(text, S.Unknown),
  product_key: S.optional(text), read_only: S.optional(S.Boolean),
}) satisfies S.Schema<DeviceModel>;

export const motorDrive = S.Struct({
  control_mode: S.Literals(['mit', 'position_velocity', 'velocity', 'position_force']),
  servo: S.optional(S.Struct({
    velocity_kp:S.optional(S.Finite), velocity_ki:S.optional(S.Finite),
    position_kp:S.optional(S.Finite), position_ki:S.optional(S.Finite),
    acceleration_rad_s2:S.optional(S.Finite), deceleration_rad_s2:S.optional(S.Finite),
  })),
}) satisfies S.Schema<MotorDrive>;
const motors = list(S.Struct({
  name: text, model: text, bus: text, id: S.Finite, joint: text, drive:S.optional(motorDrive),
  feedback:S.optional(S.Struct({
    master_id:S.optional(S.Int), position_range_rad:S.optional(S.Finite), velocity_range_rad_s:S.optional(S.Finite),
  })),
}));

export const catalogResponse = contract<Catalog>(S.Struct({
  scene_id: text, device_models: list(deviceModel),
  robots: list(S.Struct({
    instance_id: text, definition_id: id, version: S.NullOr(text),
    can_buses: names, serial_ports: names, imus: list(device), remotes: list(device),
    programs: list(S.Struct({id, depends_on: names, critical: S.Boolean})),
    motors, visual,
  })),
}), '机器人目录响应无效');

export const projectListing = contract(S.Struct({projects: list(S.Struct({id}))}), '项目列表响应无效');

export const projectResponse = contract<Workspace>(S.Struct({
  id, loaded_scene: text, loaded_revision: text,
  scenes: list(S.Struct({key: id, id, robot_count: S.Int, revision: text})),
  templates: list(S.Struct({
    key: id, definition_id: id, version: S.NullOr(text), programs: names,
    motors:S.optional(motors), model_revision: S.optional(S.NullOr(text)), variant_id:S.optional(text), visual,
  })),
}), '项目响应无效');

export const statusResponse = contract<Status>(S.Struct({
  capabilities: S.optional(names),
  scene: S.Struct({
    id: text, phase: id, physics_running: S.Boolean, competition_enabled: S.Boolean,
    robots: list(S.Struct({
      instance_id: text, definition_id: text, phase: text, environment_running: S.Boolean,
      devices_ready: S.Boolean, failure: S.optional(S.NullOr(text)),
      isolation: S.optional(S.NullOr(S.Struct({
        generation: S.optional(text), can_buses: names, serial_ports: names,
      }))),
      programs: list(S.Struct({
        id, phase: text, restart_count: S.Int, error: S.NullOr(text),
        last_exit_code: S.optional(S.NullOr(S.Int)),
        scheduling: S.optional(S.NullOr(S.Struct({degraded_reason: S.optional(S.NullOr(text))}))),
      })),
    })),
  }),
}), '运行状态响应无效');

export const operationResponse = contract<Operation>(S.Struct({
  id, state: S.Literals(['queued', 'running', 'completed', 'failed']), message: S.optional(S.NullOr(text)),
}), '操作回执无效');
