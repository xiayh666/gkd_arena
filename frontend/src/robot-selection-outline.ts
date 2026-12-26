import * as T from 'three';

// The mask contains only the visible pixels of the selected meshes. Unselected
// meshes still write depth, so hidden parts cannot show through the robot.
export function createRobotSelectionOutline() {
  const mask = new T.WebGLRenderTarget(1, 1, {
    minFilter: T.LinearFilter,
    magFilter: T.LinearFilter,
  });
  const selected = new T.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const occluder = new T.MeshBasicMaterial({ color: 0x000000, toneMapped: false });
  const viewport = new T.Vector4(), clearColor = new T.Color();
  const geometry = new T.PlaneGeometry(2, 2);
  const material = new T.ShaderMaterial({
    uniforms: {
      mask: { value: mask.texture },
      pixel: { value: new T.Vector2() },
      strokeColor: { value: new T.Color('#c29bff') },
      glowColor: { value: new T.Color('#ac76ff') },
    },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform sampler2D mask;
      uniform vec2 pixel;
      uniform vec3 strokeColor;
      uniform vec3 glowColor;
      varying vec2 vUv;

      float spread(float radius) {
        vec2 d = radius * pixel;
        vec2 c = d * 0.70710678;
        float h = max(texture2D(mask, vUv + vec2(d.x, 0.0)).r,
                      texture2D(mask, vUv - vec2(d.x, 0.0)).r);
        float v = max(texture2D(mask, vUv + vec2(0.0, d.y)).r,
                      texture2D(mask, vUv - vec2(0.0, d.y)).r);
        float a = max(texture2D(mask, vUv + c).r, texture2D(mask, vUv - c).r);
        vec2 diagonal = vec2(c.x, -c.y);
        float b = max(texture2D(mask, vUv + diagonal).r,
                      texture2D(mask, vUv - diagonal).r);
        return max(max(h, v), max(a, b));
      }

      void main() {
        float exterior = 1.0 - texture2D(mask, vUv).r;
        if (exterior < 0.001) discard;
        float line = spread(2.2);
        float halo = max(line, spread(4.0)) * 0.23
                   + max(line, spread(7.0)) * 0.09;
        float alpha = line * 0.95 + halo * (1.0 - line);
        if (alpha < 0.001) discard;
        gl_FragColor = vec4(mix(glowColor, strokeColor, line), alpha * exterior);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new T.Mesh(geometry, material);
  quad.frustumCulled = false;
  const composite = new T.Scene();
  composite.add(quad);
  const screenCamera = new T.Camera();

  return {
    render(renderer: T.WebGLRenderer, scene: T.Scene, camera: T.Camera,
      meshes: readonly T.Mesh[], selection: ReadonlySet<string> | ((mesh:T.Mesh)=>boolean), excluded: readonly T.Object3D[]) {
      const matches = typeof selection==='function' ? selection : (mesh:T.Mesh)=>selection.has(mesh.name);
      if (!meshes.some(matches)) return;
      renderer.getViewport(viewport);
      renderer.getClearColor(clearColor);
      const target = renderer.getRenderTarget(), clearAlpha = renderer.getClearAlpha();
      const { z: width, w: height } = viewport;
      // CSS-pixel resolution keeps the line thickness independent of DPR.
      mask.setSize(width, height);
      material.uniforms.pixel.value.set(1 / width, 1 / height);
      const materials = meshes.map(mesh => mesh.material);
      const visibility = excluded.map(object => object.visible);
      try {
        for (const mesh of meshes) mesh.material = matches(mesh) ? selected : occluder;
        for (const object of excluded) object.visible = false;
        renderer.setRenderTarget(mask);
        renderer.setClearColor(0x000000, 1);
        renderer.render(scene, camera);
      } finally {
        meshes.forEach((mesh, i) => { mesh.material = materials[i]; });
        excluded.forEach((object, i) => { object.visible = visibility[i]; });
        renderer.setRenderTarget(target);
        renderer.setClearColor(clearColor, clearAlpha);
      }
      const autoClear = renderer.autoClear;
      try {
        renderer.autoClear = false;
        renderer.render(composite, screenCamera);
      } finally {
        renderer.autoClear = autoClear;
      }
    },
    dispose() {
      mask.dispose();
      selected.dispose();
      occluder.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
