import {expect,onTestFinished,test,vi} from 'vitest';
import {run} from '@/core/tasks';
import {inspectAccess,issueAccess} from '@/vehicle/enrollment/certificates';
import {
  accessFile,activationCommand,clientCommand,fileLimit,lanIP,parseProfile,publicProfile,requestCommand,type VerifiedAccess,
} from '@/vehicle/enrollment/profile';
import {readAccess,signAccess} from '@/vehicle/enrollment/workflow';
import {sameAuthority,saveDevice,type Nuc} from '@/vehicle/registry';
import {temporaryNuc} from '../../fixtures/nuc.mjs';

const ip='192.168.20.31';
const client='192.168.20.12';
const sample=publicProfile({host:ip,root:'public root',certificate:'public leaf'});
const example:VerifiedAccess={profile:sample,authority:'fixture',expires:0,fingerprint:Array(32).fill('AB').join(':')};

test.each([ip,'fd10::3','100.70.1.42'])('NUC CSR → Web Crypto → strict OpenSSL verification for %s',async host=>{
  const nuc=temporaryNuc(host);
  onTestFinished(nuc.close);
  const request=nuc.request();
  expect(request).not.toContain('PRIVATE KEY');
  const access=await run(signAccess(host,request));
  const raw=JSON.stringify(access.profile);
  expect(Object.keys(access.profile).sort()).toEqual(['certificate','host','port','root','schema']);
  expect(raw).not.toMatch(/PRIVATE KEY|password|user|request/i);
  expect(access.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  expect(nuc.validate(access.profile,access.fingerprint)).toBe(access.fingerprint.replaceAll(':',''));
  expect(await run(readAccess(new File([raw],accessFile(host))))).toEqual(access);
  expect(access.expires-Date.now()).toBeGreaterThan(364*86400_000);
  const fresh=await issueAccess(host,nuc.request());
  expect(fresh.fingerprint).not.toBe(access.fingerprint);
  expect(nuc.validate(fresh.profile,fresh.fingerprint)).toHaveLength(64);
  await expect(inspectAccess(JSON.stringify({...fresh.profile,certificate:access.profile.certificate}))).rejects.toThrow();
  await expect(inspectAccess(raw,new Date(access.expires+1))).rejects.toThrow(/过期/);
  await expect(inspectAccess(raw,new Date(Date.now()-3600_000))).rejects.toThrow(/生效/);
},15000);

test('only the NUC holding the original pending key can load the issued leaf',async({onTestFinished})=>{
  const source=temporaryNuc(ip),another=temporaryNuc(ip);
  onTestFinished(source.close);
  onTestFinished(another.close);
  const {profile,fingerprint}=await issueAccess(ip,source.request());
  another.request();
  expect(()=>another.validate(profile,fingerprint)).toThrow();
  expect(()=>source.validate(profile,'00'.repeat(32))).toThrow();
  for(const change of [{host:client},{port:22},{password:'not portable'},{root:profile.root+profile.root},
    {certificate:profile.certificate+profile.root},{root:profile.certificate,certificate:profile.root}]){
    await expect(inspectAccess(JSON.stringify({...profile,...change}))).rejects.toThrow();
  }
});

test('rejects different, additional and non-IP SANs, a different curve, malformed PEM and a broken proof of possession',async({onTestFinished})=>{
  const source=temporaryNuc(ip);
  onTestFinished(source.close);
  const valid=source.request();
  const lines=valid.trim().split('\n');
  const body=atob(lines.slice(1,-1).join(''));
  const broken=[lines[0],btoa(body.slice(0,-1)+String.fromCharCode(body.charCodeAt(body.length-1)^1)),lines.at(-1)].join('\n');
  for(const csr of [valid+valid,broken,source.csr('IP:'+client),source.csr('IP:'+ip+',DNS:robot.invalid'),
    source.csr('DNS:robot.invalid'),source.csr('IP:'+ip,'P-384'),'-----BEGIN PRIVATE KEY-----\nfake\n',valid+'a'.repeat(5000)]){
    await expect(issueAccess(ip,csr)).rejects.toThrow();
  }
  await expect(issueAccess('8.8.8.8',valid)).rejects.toThrow(/局域网/);
});

test('only public fields survive serialization and a malformed file is rejected before reading or sharing',async()=>{
  const augmented={...sample,user:'local',password:'local',id:'local',revision:'local',token:'local'};
  expect(publicProfile(augmented)).toEqual(sample);
  expect(()=>parseProfile(JSON.stringify(augmented))).toThrow();
  expect(()=>parseProfile(JSON.stringify(sample).replace('{','{"host":"other",'))).toThrow();
  const text=vi.fn();
  await expect(run(readAccess({size:fileLimit+1,text} as unknown as File))).rejects.toThrow(/16 KiB/);
  expect(text).not.toHaveBeenCalled();
});

test('local and shared IPs are canonicalized and commands contain only single verified arguments',()=>{
  expect(lanIP('[FD00:0000::1]')).toBe('fd00::1');
  expect(requestCommand('[fd10::5]')).toBe('sudo python3 -I arena-lan.py request fd10::5');
  expect(accessFile('fd10::5')).toBe('fd10--5.arena-nuc.json');
  expect(clientCommand('allow',client)).toBe('sudo python3 -I arena-lan.py allow '+client);
  expect(clientCommand('revoke','fd00::4')).toBe('sudo python3 -I arena-lan.py revoke fd00::4');
  const command=activationCommand('install',example,'operator',client);
  expect(command).toBe('sudo python3 -I arena-lan.py install '+ip+'.arena-nuc.json --fingerprint '+'AB'.repeat(32)+' --user operator --client '+client);
  expect(activationCommand('renew',example,'','')).not.toContain('--user');
  for(const user of ['root','a b','operator; exit','--user','$(cmd)','user\nid',''])
    expect(activationCommand('install',example,user,client)).toBeUndefined();
  expect(activationCommand('install',example,'robot',ip)).toBeUndefined();
  for(const host of ['0.0.0.0','127.0.0.1','::1','fe80::2','::ffff:192.168.1.1','2001:db8::3','*.lan',
    '192.168.001.2','192.168.1.2:22','192.168.1.2/24','10.0.0.2\nid','100.63.1.1','100.128.1.1','8.8.8.8','robot.local']){
    expect(requestCommand(host)).toBeUndefined();
    expect(clientCommand('allow',host)).toBeUndefined();
    expect(activationCommand('install',example,'robot',host)).toBeUndefined();
  }
});

test('a changed trust root cannot inherit the stored SSH password, even when the endpoint stays constant',async()=>{
  const entry:Nuc={id:'n',name:'lab',host:ip,port:17904,user:'operator',revision:'1',access:example};
  const changed={...entry,access:{...example,profile:{...sample,root:'another'}}};
  expect(sameAuthority(entry,changed)).toBe(false);
  await expect(run(saveDevice('local',changed,'',entry))).rejects.toThrow(/密码/);
  await expect(run(saveDevice('local',{...entry,host:client},'input',entry))).rejects.toThrow(/证书/);
});
