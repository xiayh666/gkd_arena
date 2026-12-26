import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import type {Definition} from '@/api';
import {catalogUpdatesLayer, type CatalogUpdates} from '@/application/catalog';
import {WorkspaceTransport} from '@/core/http';
import {run} from '@/core/tasks';
import {addRobot, canRemove, confirmRemoval, inspectRemoval, robotIdentity} from '@/robots/assembly';

const robots: Definition[] = [{
  definition_id:'fixture', version:'1', instance_id:'one', can_buses:[], serial_ports:[],
  motors:[], programs:[], imus:[], remotes:[],
}];
function fixture() {
  const send = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({}));
  const execute = <A, E>(task: Effect.Effect<A, E, WorkspaceTransport | CatalogUpdates>) => run(task.pipe(Effect.provideService(WorkspaceTransport, {send}), Effect.provide(catalogUpdatesLayer)));
  return {execute, send};
}

test('duplicate or invalid identities and missing copy sources cannot start a write', async () => {
  const {execute, send} = fixture();
  expect(robotIdentity(robots, 'fixture', '1')).toMatchObject({duplicate:true, valid:false});
  for (const command of [
    addRobot(robots, 'fixture', '1', {kind:'blank'}),
    addRobot(robots, 'invalid id', '1', {kind:'blank'}),
    addRobot(robots, 'other', '1', {kind:'copy', source:'deleted:1'}),
    addRobot(robots, 'other', '1', {kind:'model', model:''}),
  ]) await expect(execute(command)).rejects.toMatchObject({_tag:'RobotChangeRejected'});
  expect(send).not.toHaveBeenCalled();
});

test('removal consumes the inspected revision and rejects any current scene references', async () => {
  const {execute, send} = fixture();
  send.mockResolvedValueOnce(Response.json({revision:'checked', loaded:false, scenes:[]}));
  const inspected = await execute(inspectRemoval('fixture:1'));
  for (const usage of [
    {...inspected.usage, loaded:true},
    {...inspected.usage, scenes:[{project:'project', scene:'scene', instance:'red'}]},
  ]) {
    const target = {...inspected, usage};
    expect(canRemove(target)).toBe(false);
    await expect(execute(confirmRemoval(robots, target))).rejects.toThrow('引用');
  }
  await expect(execute(confirmRemoval([], inspected))).rejects.toThrow('不存在');
  expect(send).toHaveBeenCalledOnce();
  await execute(confirmRemoval(robots, inspected));
  expect(send.mock.calls[1]).toEqual(['/api/v1/robots/fixture%3A1', expect.objectContaining({
    method:'DELETE', body:JSON.stringify({revision:'checked'}),
  })]);
});
