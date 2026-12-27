import type {PerspectiveCamera, Vector3} from 'three';

// Position and target determine the orbit distance. Preserve the quaternion
// separately because orbit.update() would lose a manually rolled camera.
export function preserveCamera(camera: PerspectiveCamera, target: Vector3) {
  const position = camera.position.clone();
  const orientation = camera.quaternion.clone();
  const up = camera.up.clone();
  const pivot = target.clone();
  const {zoom, fov, focus} = camera;
  return () => {
    camera.position.copy(position);
    camera.quaternion.copy(orientation);
    camera.up.copy(up);
    target.copy(pivot);
    camera.zoom = zoom;
    camera.fov = fov;
    camera.focus = focus;
    // Retain the current viewport aspect if a dock changed size during play.
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  };
}
