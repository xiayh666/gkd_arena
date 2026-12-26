// The small same-origin loader supplies the worker's CSP. The executable
// payload uses the same authenticated transfer and storage as scene assets.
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
  private readonly pending = new Map<Module,Promise<Blob>>();
  private readonly controller = new AbortController();
  constructor(
    private readonly user = peer.accountId,
    private readonly files:FileStore = new BrowserFiles('arena-engines-' + user),
  ) {}
  close() {
    this.controller.abort();
    this.pending.clear();
  }

  load(name:Module) {
    const prior = this.pending.get(name);
    if(prior)return prior;
    const promise = this.read(name);
    this.pending.set(name,promise);
    void promise.catch(()=>{if(this.pending.get(name)===promise)this.pending.delete(name);});
    return promise;
  }

  private async read(name:Module) {
    const signal = this.controller.signal;
    const hash = manifest.workers[name], expected = manifest.sizes[name];
    const run = async()=>{
      signal.throwIfAborted();
      if(!this.user || this.user!==peer.accountId)throw Error('请重新打开项目。');
      // Retain at most one version of each module per account. Treat the
      // cache as untrusted and repair stale or corrupt entries on demand.
      const saved = await this.files.get(name).catch(()=>undefined);
      if(saved?.size===expected){
        const digest = await crypto.subtle.digest('SHA-256',await saved.arrayBuffer());
        const actual = Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
        if(actual===hash)return saved;
      }
      signal.throwIfAborted();
      const data = await peer.buffer('/engines/arena-'+filename(name),{hash,expected,signal});
      signal.throwIfAborted();
      const file = new Blob([data],{type:'text/javascript'});
      // Private browsing or a full disk must not prevent an in-memory run.
      await this.files.put(name,file).catch(()=>{});
      return file;
    };
    if(navigator.locks)return navigator.locks.request('arena-engine-'+this.user+'-'+name,{signal},run);
    return run();
  }

  createWorker(){
    const worker = new Worker(workerURL('mujoco'),{name:'Arena · MuJoCo'});
    worker.addEventListener('message',event=>{
      const {type,name,port} = event.data;
      if(type!=='engine-module')return;
      event.stopImmediatePropagation();
      if(!Object.hasOwn(manifest.workers,name) || !(port instanceof MessagePort))return;
      void this.load(name).then(file=>file.arrayBuffer()).then(bytes=>{
        this.controller.signal.throwIfAborted();
        port.postMessage({bytes},[bytes]);
      }).catch(error=>port.postMessage({error:error?.message || '仿真程序读取失败。'}))
        .finally(()=>port.close());
    });
    // Fetch in parallel with the loader. Navigation remains optional.
    void this.load('mujoco');
    return worker;
  }

  prepareNavigation(){
    void this.load('navigation');
    void this.load('planner');
  }
}
