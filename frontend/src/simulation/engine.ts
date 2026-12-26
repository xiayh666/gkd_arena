import { controllers, workerURL } from './worker-files';

export { controllers };
export { ProjectModules } from './worker-files';
export const browserWorker = workerURL('mujoco');
export const infantryVersion = controllers?.infantry;
export function navigationWorkers() {
  const navigation = workerURL('navigation');
  const planner = workerURL('planner');
  if (!navigation || !planner || !controllers?.lidar) throw Error('此版本缺少浏览器导航模块。');
  return {
    navigationUrl: new URL(navigation, document.baseURI).href,
    plannerUrl: new URL(planner, document.baseURI).href,
  };
}
export const offlineEditor = false;
