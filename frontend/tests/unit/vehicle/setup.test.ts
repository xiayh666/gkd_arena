import {strFromU8,unzipSync} from 'fflate';
import {expect,onTestFinished,test} from 'vitest';
import {issueAccess} from '@/vehicle/enrollment/certificates';
import {buildSetup,officialSite,safeSetup,type SetupInput} from '@/vehicle/enrollment/setup';
import {temporaryNuc} from '../../fixtures/nuc.mjs';

const settings:SetupInput={host:'192.168.56.31',user:'operator',arch:'amd64',action:'install',
  origin:'http://127.0.0.1:8080',allowOrigin:false,format:'ssh'};
const sha=async(data:ArrayBuffer)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),
  b=>b.toString(16).padStart(2,'0')).join('');

async function archive(){
  const data=new Uint8Array(27008).fill(17).buffer;
  return {data,info:{arch:settings.arch,size:data.byteLength,sha256:await sha(data),binary:'a'.repeat(64),source:'fixture'}};
}

test('the single SSH download carries an intact digest-checked zipapp and only explicit options',async()=>{
  const nuc=temporaryNuc(settings.host);
  onTestFinished(nuc.close);
  const pack=await archive();
  const result=await buildSetup({...settings,password:'never-export'} as SetupInput,pack);
  expect(result.filename).toMatch(/^arena-install-[a-f0-9]{8}\.sh$/);
  expect(result.command).toBe('bash '+result.filename);
  expect(result.digest).toBe(await sha(await result.blob.arrayBuffer()));
  const shell=await result.blob.text();
  expect(nuc.checkShell(shell)).toBe('');
  expect(shell).toContain("target='operator@192.168.56.31'");
  expect(shell).toContain("origin='http://127.0.0.1:8080'");
  expect(shell).toContain('sudo python3 -I setup.pyz --session \\"\\$SSH_CONNECTION\\" --fragment');
  expect(shell).not.toMatch(/@(USER|HOST|ORIGIN|DIGEST|PAYLOAD)@|never-export|StrictHostKeyChecking=no/);
  const raw=shell.split("<<'ARENA_PACKAGE'\n")[1].split('\nARENA_PACKAGE\n')[0];
  const payload=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
  expect(shell).toContain("digest='"+await sha(payload.buffer)+"'");
  expect(nuc.help(payload)).toContain('--session');
  const files=unzipSync(payload);
  expect(Object.keys(files).sort()).toEqual(['__main__.py','agent.tar.gz','lan.py','setup.json']);
  expect(await sha(Uint8Array.from(files['agent.tar.gz']).buffer)).toBe(pack.info.sha256);
  const config=JSON.parse(strFromU8(files['setup.json']));
  expect(config).toEqual({host:settings.host,user:settings.user,origin:settings.origin,action:'install',
    allowOrigin:false,constraints:expect.stringMatching(/^[0-9a-f:]+$/),package:pack.info});
});

test('direct NUC maintenance carries no installer or additional web origins',async()=>{
  for(const action of ['renew','allow'] as const){
    const result=await buildSetup({...settings,format:'nuc',action,allowOrigin:true});
    expect(result.command).toBe('sudo python3 -I '+result.filename+' --session "$SSH_CONNECTION"');
    expect(result.filename).toMatch(/^arena-(allow|renew)-[a-f0-9]{8}\.pyz$/);
    const files=unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(['__main__.py','lan.py','setup.json']);
    expect(JSON.parse(strFromU8(files['setup.json']))).toMatchObject({action,allowOrigin:false});
    await expect(buildSetup({...settings,action},await archive())).rejects.toThrow(/维护/);
  }
  expect(safeSetup({...settings,allowOrigin:true}).allowOrigin).toBe(true);
  expect(safeSetup({...settings,origin:officialSite,allowOrigin:true}).allowOrigin).toBe(false);
});

test('only a matching verified public record can accompany an older grant',async()=>{
  const nuc=temporaryNuc(settings.host);
  onTestFinished(nuc.close);
  const existing=await issueAccess(settings.host,nuc.request());
  const grant={...settings,format:'nuc',action:'allow',existing} as const;
  const {blob}=await buildSetup(grant);
  const files=unzipSync(new Uint8Array(await blob.arrayBuffer()));
  expect(JSON.parse(strFromU8(files['public.json']))).toEqual(existing.profile);
  expect(strFromU8(files['setup.json'])).not.toContain('certificate');
  await expect(buildSetup({...grant,host:'192.168.56.32'})).rejects.toThrow(/不符/);
  await expect(buildSetup({...grant,existing:{...existing,fingerprint:'other'}})).rejects.toThrow(/不符/);
  const renew=await buildSetup({...grant,action:'renew'});
  expect(unzipSync(new Uint8Array(await renew.blob.arrayBuffer()))['public.json']).toBeUndefined();
});

test('only canonical private addresses, exact web origins and ordinary usernames reach shell placeholders',()=>{
  expect(safeSetup({...settings,host:'[FD10:0::2]'}).host).toBe('fd10::2');
  for(const user of ['','root','two words','a\nid','--user','u@host','u;id','u$()',"u'"])
    expect(()=>safeSetup({...settings,user})).toThrow();
  for(const origin of ['http://example.org','https://server/','https://user@server','http://127.0.0.1:0',
    'https://server?next=1','https://server#frag','https://a;cmd','https://a\nevil','https://a\'b'])
    expect(()=>safeSetup({...settings,origin})).toThrow();
  for(const host of ['1.1.1.1','localhost','192.168.1.20/24','10.0.0.1;exit','10.0.0.1\nid'])
    expect(()=>safeSetup({...settings,host})).toThrow();
});

test('a different archive, size, CPU or missing program cannot produce a download',async()=>{
  const pack=await archive();
  await expect(buildSetup(settings)).rejects.toThrow(/校验/);
  for(const info of [{size:1},{arch:'arm64' as const},{sha256:'b'.repeat(64)},{binary:''}]){
    await expect(buildSetup(settings,{...pack,info:{...pack.info,...info}})).rejects.toThrow(/校验/);
  }
});
