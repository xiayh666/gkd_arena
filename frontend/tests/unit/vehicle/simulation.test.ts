import {expect, test, vi} from 'vitest';
import {SimulationLink} from '@/vehicle/simulation';

const target = {instance:'robot', generation:'a', buses:['can0']};

test('stopping a capture aborts the current read and discards late batches', async () => {
  let finish!: (value:Response) => void;
  const read = vi.fn((_path:string, _init?:RequestInit) =>
    new Promise<Response>(resolve => { finish = resolve; }));
  const link = new SimulationLink(target, read);
  const events = vi.fn();
  link.listen(events);
  expect(link.send({type:'can.start',buses:['can1']})).toBe(false);
  expect(link.send({type:'can.start',buses:['can0']})).toBe(true);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(read.mock.calls[0][0]).toBe('/api/v1/robots/robot/can/a/0');
  link.send({type:'can.stop'});
  finish(Response.json({cursor:1, rows:[], dropped:0}));
  await vi.waitFor(() => expect(read.mock.calls[0][1]?.signal?.aborted).toBe(true));
  expect(events).not.toHaveBeenCalled();
});

test('stopping from the first request cannot overwrite the owner of a replacement capture', async () => {
  let link!: SimulationLink;
  const read = vi.fn((_path:string, _init?:RequestInit) => new Promise<Response>(() => {}));
  read.mockImplementationOnce(async () => {
    link.send({type:'can.stop'});
    return Response.json({cursor:0, rows:[], dropped:0});
  });
  link = new SimulationLink(target, read);
  const events = vi.fn();
  link.listen(events);
  expect(link.send({type:'can.start', buses:['can0']})).toBe(true);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(link.send({type:'can.start', buses:['can0']})).toBe(true);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(link.send({type:'can.start', buses:['can0']})).toBe(false);
  link.send({type:'can.stop'});
  await vi.waitFor(() => expect(read.mock.calls[1][1]?.signal?.aborted).toBe(true));
  expect(events).not.toHaveBeenCalled();
});

test('invalid batches terminate the current capture without an automatic restart', async () => {
  const read = vi.fn(async () => Response.json({cursor:0,rows:[],dropped:0}));
  const link = new SimulationLink(target, read);
  const events = vi.fn();
  link.listen(events);
  link.send({type:'can.start',buses:['can0']});
  await vi.waitFor(() => expect(events).toHaveBeenCalledExactlyOnceWith({type:'can',state:'browser_failed'}));
  expect(read).toHaveBeenCalledOnce();
});
