// This build has no application, authentication, vehicle or download services.
// The private mesh stays in an explicitly generated local HTML file.
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {build} from 'esbuild';

const [input, output] = process.argv.slice(2);
if (!input?.endsWith('.glb') || !output?.endsWith('.html'))
  throw Error('Expected a Heavy teaching .glb and a new .html output');
const root = fileURLToPath(new URL('..', import.meta.url));
const model = await readFile(input);
if (model.readUInt32LE(0) !== 0x46546c67 || model.readUInt32LE(4) !== 2 ||
    model.readUInt32LE(8) !== model.length || model.readUInt32LE(16) !== 0x4e4f534a)
  throw Error('Invalid GLB');
const gltf = JSON.parse(model.subarray(20, 20 + model.readUInt32LE(12)));
if (gltf.buffers?.some(v => v.uri) || gltf.images?.length ||
    !['left','right'].every(side => ['base','shoulder','elbow','wrist'].every(axis =>
       gltf.nodes.some(node => node.name === 'arm_' + side + '_' + axis))))
  throw Error('A self-contained Heavy teaching model is required');

const result = await build({
  absWorkingDir:root,
  entryPoints:['scripts/heavy-preview.tsx'],
  bundle:true, minify:true, platform:'browser', target:'es2022', charset:'utf8',
  jsx:'automatic', format:'iife', metafile:true, write:false,
  define:{'process.env.NODE_ENV':'"production"'},
});
for (const path of Object.keys(result.metafile.inputs)) {
  if (path.startsWith('src/') &&
      !/^src\/(?:teaching\/|theme\.ts|models\/|robots\/robot-|ui\/material-menu|vehicle\/heavy\/(?:BenchEditor|PoseDiagram|preview|protocol)\.)/.test(path))
    throw Error('Unsupported application dependency in offline preview: ' + path);
}
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const hash = createHash('sha256').update(js).digest('base64');
const csp = "default-src 'none'; script-src 'sha256-"+hash+"'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
  '<meta http-equiv="Content-Security-Policy" content="'+csp+'">'+
  '<meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Heavy 左臂 · 离线示教预览</title><body><div id="root">正在打开左臂预览…</div>'+
  '<template id="model">'+model.toString('base64')+'</template>'+
  '<script>'+js+'</script></body></html>';
await writeFile(resolve(output),html,{flag:'wx', mode:0o600});
console.log('Heavy preview (' + Buffer.byteLength(html) + ' bytes)');
