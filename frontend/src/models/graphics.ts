import type {WebGLRenderer} from 'three';

export function softwareGraphics(renderer:WebGLRenderer) {
  const gl=renderer.getContext(), debug=gl.getExtension('WEBGL_debug_renderer_info');
  return !!debug && /swiftshader|llvmpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
}
