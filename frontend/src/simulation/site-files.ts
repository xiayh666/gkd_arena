// The small same-origin loader supplies the worker's CSP. The executable
// payload uses the same authenticated transfer and storage as scene assets.
import * as Effect from 'effect/Effect';
import * as Duration from 'effect/Duration';
import {withFileLock} from '../core/files';
import {fromPromise, run} from '../core/tasks';
import manifest from '../../../deploy/site/simulation.json';
import {peer} from '../downloads/peer';
import {BrowserFiles, type FileStore} from '../downloads/storage';

type Module = keyof typeof manifest.workers;
export const controllers = manifest.controllers;
const filename = (name:Module) => name + '-' + manifest.workers[name] + '.js';
export function workerURL(name:Module) {
  return '/site-app/arena-init-' + filename(name);
}

export class ProjectModules {
  private readonly programs = new Map<Module, Effect.Effect<Blob, Error>>();
  private readonly controller = new AbortController();
  constructor(
    private readonly user = peer.accountId,
    private readonly files:FileStore = new BrowserFiles('arena-engines-' + user),
  ) {}
  close() {
    this.controller.abort();
    this.programs.clear();
  }

  load(name: Module) {
    return run(this.program(name), this.controller.signal);
  }

  private program(name: Module) {
    const existing = this.programs.get(name);
    if (existing) return existing;
    const {user, files, controller} = this;
    const hash = manifest.workers[name], expected = manifest.sizes[name];
    const read = Effect.gen(function*() {
      if (!user || user !== peer.accountId) return yield* Effect.fail(Error('请重新打开项目。'));
      // An account may retain one copy per module. Verify the actual bytes,
      // because a corrupt cache entry can have the expected size.
      const saved = yield* fromPromise(() => files.get(name)).pipe(Effect.catch(() => Effect.succeed(undefined)));
      if (saved?.size === expected) {
        const bytes = yield* fromPromise(() => saved.arrayBuffer());
        const digest = yield* fromPromise(() => crypto.subtle.digest('SHA-256', bytes));
        const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
        if (actual === hash) return saved;
      }
      const data = yield* fromPromise(signal => peer.buffer('/engines/arena-' + filename(name), {
        hash, expected, signal: AbortSignal.any([signal, controller.signal]),
      }));
      if (user !== peer.accountId) return yield* Effect.fail(Error('请重新打开项目。'));
      const file = new Blob([data], {type:'text/javascript'});
      // Storage is optional. A verified in-memory copy still works on a full disk.
      yield* Effect.ignore(fromPromise(() => files.put(name, file)));
      return file;
    });
    const program = Effect.runSync(Effect.cachedWithTTL(
      withFileLock('arena-engine-' + user + '-' + name, read),
      exit => exit._tag === 'Success' ? Duration.infinity : 0,
    ));
    this.programs.set(name, program);
    return program;
  }

  private preload(names: Module[]) {
    if (this.controller.signal.aborted) return;
    Effect.runFork(Effect.forEach(names, name => Effect.ignore(this.program(name)), {
      concurrency: 'unbounded', discard: true,
    }), {signal: this.controller.signal});
  }

  createWorker(){
    const worker = new Worker(workerURL('mujoco'),{name:'Arena · MuJoCo'});
    worker.addEventListener('message',event=>{
      const {type,name,port} = event.data;
      if(type!=='engine-module')return;
      event.stopImmediatePropagation();
      if(!Object.hasOwn(manifest.workers,name) || !(port instanceof MessagePort))return;
      if (this.controller.signal.aborted) { port.close(); return; }
      const bytes = Effect.flatMap(this.program(name), file => fromPromise(() => file.arrayBuffer()));
      const reply = Effect.match(bytes, {
        onSuccess: data => port.postMessage({bytes:data}, [data]),
        onFailure: error => port.postMessage({error:error.message || '仿真程序读取失败。'}),
      });
      Effect.runFork(Effect.ensuring(reply, Effect.sync(() => port.close())), {signal: this.controller.signal});
    });
    // Fetch in parallel with the loader. Navigation remains optional.
    this.preload(['mujoco']);
    return worker;
  }

  prepareNavigation() {
    this.preload(['navigation', 'planner']);
  }
}
