/// <reference types="vite/client" />
import type {Connection} from '../downloads/connection';
// Only standalone builds discover the optional, locally generated runtimes.
type Controllers = {
  infantry: string | null;
  revisions: Record<string, string>;
  lidar: string | null;
  transforms?: 1;
};
const local = import.meta.glob<string>('./generated/arena-{mujoco,navigation,planner}.js', {
  query: '?url', import: 'default', eager: true,
});
const manifest = import.meta.glob<Controllers>('./generated/controllers.json', {
  import: 'default', eager: true,
});
export const controllers: Controllers | undefined = Object.values(manifest)[0];
export const workerURL = (name: string) => local['./generated/arena-' + name + '.js'] ?? '';

// Standalone builds include the workers locally.
export class ProjectModules {
  constructor(_resources:Pick<Connection,'accountId'|'bytes'>){}
  createWorker(){return new Worker(workerURL('mujoco'),{name:'Arena · MuJoCo'});}
  prepareNavigation(){}
  close(){}
}
