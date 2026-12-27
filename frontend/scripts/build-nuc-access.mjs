// The same signing and import forms, independent of the deployed site and any NUC.
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {build} from 'esbuild';

const [output]=process.argv.slice(2);
if(!output?.endsWith('.html'))throw Error('Expected a new .html output');
const bundle=await build({
  absWorkingDir:fileURLToPath(new URL('..',import.meta.url)),entryPoints:['scripts/nuc-access.tsx'],
  bundle:true,minify:true,charset:'utf8',jsx:'automatic',platform:'browser',format:'iife',target:'es2022',
  loader:{'.py':'text'},define:{'process.env.NODE_ENV':'"production"'},write:false,metafile:true,
});
for(const path of Object.keys(bundle.metafile.inputs)){
  if(path.startsWith('src/vehicle/')&&!/^src\/vehicle\/(?:enrollment\/|registry\.ts$)/.test(path))
    throw Error('Unexpected vehicle port in offline page '+path);
}
const js=bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script');
const hash=createHash('sha256').update(js).digest('base64');
const csp="default-src 'none'; script-src 'sha256-"+hash+"'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
  '<meta http-equiv="Content-Security-Policy" content="'+csp+'">'+
  '<meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>NUC 局域网接入 · GKD Arena 离线工具</title><body><div id="root">正在打开接入工具…</div>'+
  '<script>'+js+'</script></body></html>';
await writeFile(resolve(output),html,{flag:'wx',mode:0o600});
console.log('Offline NUC access ('+Buffer.byteLength(html)+' bytes)');
