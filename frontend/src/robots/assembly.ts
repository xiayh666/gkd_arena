import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type {Definition} from '../api';
import {createRobot, removeRobot, robotUsage, type Usage} from './repository';
import {robotChanged} from '../application/catalog';
import {robotKey} from './robot-definition';

export class RobotChangeRejected extends Data.TaggedError('RobotChangeRejected')<{message: string}> {}

export function robotIdentity(robots: Definition[], name: string, version: string) {
  const id = name + ':' + version;
  const validName = /^[a-zA-Z0-9_-]{1,48}$/.test(name);
  const validVersion = /^[a-zA-Z0-9_.-]{1,16}$/.test(version);
  const duplicate = robots.some(robot => robotKey(robot) === id);
  return {id, validName, validVersion, duplicate, valid:validName && validVersion && !duplicate};
}

type Source = {kind:'blank'} | {kind:'model'; model:string} | {kind:'copy'; source:string};

export const addRobot = Effect.fn('Robots.add')(function*(
  robots: Definition[], name: string, version: string, source: Source,
) {
  const identity = robotIdentity(robots, name, version);
  if (!identity.valid) return yield* Effect.fail(new RobotChangeRejected({
    message:identity.duplicate ? '该名称和版本已存在' : '请检查机器人名称和版本。',
  }));
  if (source.kind === 'copy' && !robots.some(robot => robotKey(robot) === source.source))
    return yield* Effect.fail(new RobotChangeRejected({message:'复制来源已不可用，请重新选择。'}));
  if (source.kind === 'model' && !source.model)
    return yield* Effect.fail(new RobotChangeRejected({message:'请先选择可用的模型。'}));
  const payload = source.kind === 'model' ? {model:source.model}
    : source.kind === 'copy' ? {source:source.source} : undefined;
  yield* createRobot(name, version, payload);
  yield* robotChanged;
  return {id:identity.id, assembly:source.kind === 'model'};
});

export interface Removal {key: string; usage: Usage}
export const inspectRemoval = Effect.fn('Robots.inspectRemoval')(function*(key: string) {
  const usage = yield* robotUsage(key);
  return {key, usage};
});
export const canRemove = (target: Removal) => !target.usage.loaded && !target.usage.scenes.length;

// Confirmation consumes the exact revision inspected for this robot.
export const confirmRemoval = Effect.fn('Robots.confirmRemoval')(function*(robots: Definition[], target: Removal) {
  if (!robots.some(robot => robotKey(robot) === target.key))
    return yield* Effect.fail(new RobotChangeRejected({message:'机器人已不存在，请重新载入。'}));
  return yield* Effect.tap(removeRobot(target.key, target.usage), () => robotChanged);
});
