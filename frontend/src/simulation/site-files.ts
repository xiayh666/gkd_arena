// The small same-origin loader supplies the worker's CSP. The executable
// payload uses the same authenticated transfer and storage as scene assets.
import * as Effect from 'effect/Effect';
import {SharedReads, withFileLock} from '../core/files';
import {fromPromise, run} from '../core/tasks';
import manifest from '../../../deploy/site/simulation.json';
import type {Connection} from '../downloads/connection';
import {BrowserFiles, type FileStore} from '../downloads/storage';

type Module = keyof typeof manifest.workers;
export const controllers = manifest.controllers;
const filename = (name:Module) => name + '-' + manifest.workers[name] + '.js';
export function workerURL(name:Module) {
  return '/site-app/arena-init-' + filename(name);
}

export class ProjectModules {
  private readonly programs = new SharedReads<Module, Blob>('success');
  private readonly controller = new AbortController();
  constructor(
    private readonly link: Pick<Connection, 'accountId' | 'bytes'>,
    private readonly user = link.accountId,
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
    const {user, files, link} = this;
    const authorized = () => !!user && user === link.accountId;
    const hash = manifest.workers[name], expected = manifest.sizes[name];
    const read = Effect.gen(function*() {
      if (!authorized()) return yield* Effect.fail(Error('请重新打开项目。'));
      // An account may retain one copy per module. Verify the actual bytes,
      // because a corrupt cache entry can have the expected size.
      const saved = yield* fromPromise(() => files.get(name)).pipe(Effect.catch(() => Effect.succeed(undefined)));
      if (saved?.size === expected) {
        const bytes = yield* fromPromise(() => saved.arrayBuffer());
        const digest = yield* fromPromise(() => crypto.subtle.digest('SHA-256', bytes));
        const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
        if (actual === hash) return saved;
      }
      if (!authorized()) return yield* Effect.fail(Error('请重新打开项目。'));
      const data = yield* link.bytes('/engines/arena-' + filename(name), {hash, expected});
      if (!authorized()) return yield* Effect.fail(Error('请重新打开项目。'));
      const file = new Blob([data], {type:'text/javascript'});
      // Storage is optional. A verified in-memory copy still works on a full disk.
      yield* Effect.ignore(fromPromise(() => files.put(name, file)));
      return file;
    });
    return Effect.suspend(() => {
      if (!authorized()) return Effect.fail(Error('请重新打开项目。'));
      return Effect.flatMap(this.programs.read(name, withFileLock('arena-engine-' + user + '-' + name, read)),
        file => authorized() ? Effect.succeed(file) : Effect.fail(Error('请重新打开项目。')));
    });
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
        onSuccess: data => this.user && this.link.accountId === this.user
          ? port.postMessage({bytes:data}, [data])
          : port.postMessage({error:'请重新打开项目。'}),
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
