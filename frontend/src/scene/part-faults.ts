import {Group, Material, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshPhongMaterial, MeshStandardMaterial} from 'three';

export type FaultPart = {robot:string; motor:string; meshes:readonly string[]};

// SceneView clones display materials per mesh at installation. The shared GLB,
// geometry and maps stay untouched, including on the software rendering path.
function tint(material:Material) {
  if (!(material instanceof MeshStandardMaterial || material instanceof MeshLambertMaterial ||
        material instanceof MeshPhongMaterial || material instanceof MeshBasicMaterial)) return;
  const color = material.color.clone();
  material.color.set('#e63238');
  if (material instanceof MeshBasicMaterial) return () => material.color.copy(color);
  const emissive = material.emissive.clone();
  const intensity = material.emissiveIntensity;
  material.emissive.set('#df1b27');
  material.emissiveIntensity = .55;
  return () => {
    material.color.copy(color);
    material.emissive.copy(emissive);
    material.emissiveIntensity = intensity;
  };
}

export class PartFaults {
  private key = '[]';
  private readonly byRobot = new Map<string, Map<string, string>>();
  private readonly restore = new WeakMap<Group, (() => void)[]>();

  constructor(private readonly objects:ReadonlyMap<string, Group>) {}

  set(parts:readonly FaultPart[]) {
    const key = JSON.stringify(parts);
    if (key === this.key) return false;
    this.key = key;
    const changed = new Set(this.byRobot.keys());
    this.byRobot.clear();
    for (const {robot, motor, meshes} of parts) {
      if (!meshes.length) continue;
      changed.add(robot);
      const mapping = this.byRobot.get(robot) ?? new Map<string, string>();
      for (const name of meshes) if (name && !mapping.has(name)) mapping.set(name, motor);
      this.byRobot.set(robot, mapping);
    }
    for (const id of changed) {
      const group = this.objects.get(id);
      if (group) this.apply(group);
    }
    return true;
  }

  motorAt(robot:string, mesh:string) {
    return this.byRobot.get(robot)?.get(mesh);
  }

  // A model can finish loading after its first fault report.
  apply(group:Group) {
    this.clear(group);
    const mapping = this.byRobot.get(group.userData.instanceId);
    if (!mapping?.size) return;
    const reset:(() => void)[] = [];
    const seen = new Set<Material>();
    group.traverse(node => {
      if (!(node instanceof Mesh) || !mapping.has(node.name)) return;
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        if (seen.has(material)) continue;
        seen.add(material);
        const restore = tint(material);
        if (restore) reset.push(restore);
      }
    });
    if (reset.length) this.restore.set(group, reset);
  }

  clear(group:Group) {
    const reset = this.restore.get(group);
    if (!reset) return;
    for (const restore of reset) restore();
    this.restore.delete(group);
  }
}
