import {expect,onTestFinished,test,vi} from 'vitest';
import {run} from '@/core/tasks';
import {constraintsHex,issueAccess} from '@/vehicle/enrollment/certificates';
import {extractInvitation,invitationProfile,joinLink,joinPrefix,joinRoute,linkLimit,readInvitation} from '@/vehicle/enrollment/invitation';
import {temporaryNuc} from '../../fixtures/nuc.mjs';

const origin='https://arena.example';
const host='192.168.20.31';

test.each([host,'fd10::3','100.88.2.39'])('NUC automatic signer → browser import → OpenSSL verification for %s',async ip=>{
  const nuc=temporaryNuc(ip);
  onTestFinished(nuc.close);
  const fragment=nuc.invitation(constraintsHex(ip));
  const access=await run(readInvitation(fragment));
  expect(access.profile.host).toBe(ip);
  expect(access.expires-Date.now()).toBeGreaterThan(364*86400_000);
  expect(nuc.validate(access.profile,access.fingerprint)).toBe(access.fingerprint.replaceAll(':',''));
  const link=joinLink(origin,access);
  expect(link).toBe(origin+joinRoute+fragment);
  expect(link.length).toBeLessThan(linkLimit);
  expect(await run(readInvitation(link))).toEqual(access);
  expect(nuc.invitation(constraintsHex(ip))).not.toBe(fragment);
},15000);

test('public links retain only the canonical host and certificates, never fetch a pasted origin',async()=>{
  const nuc=temporaryNuc(host);
  onTestFinished(nuc.close);
  const access=await issueAccess(host,nuc.request());
  const extra={...access,profile:{...access.profile,id:'id-here',user:'user-here',password:'password-here'}};
  const link=joinLink(origin,extra);
  expect(link).not.toMatch(/id-here|user-here|password-here/);
  expect(new URL(link).search).toBe('?type=nuc');
  const fetch=vi.fn();
  vi.stubGlobal('fetch',fetch);
  onTestFinished(()=>{vi.unstubAllGlobals();});
  const local=joinLink('http://127.0.0.1:8080',access);
  expect(await run(readInvitation(local))).toEqual(access);
  expect(await run(readInvitation(link))).toEqual(access);
  await expect(run(readInvitation(link.replace(host,'192.168.20.32')))).rejects.toThrow();
  const second=joinLink(origin,await issueAccess(host,nuc.request()));
  const mismatch=link.slice(0,link.lastIndexOf('~'))+second.slice(second.lastIndexOf('~'));
  await expect(run(readInvitation(mismatch))).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

test('rejects credentials, non-Arena paths, mixed destinations, public IPs, oversized and extra values',()=>{
  const fragment=joinPrefix+host+'~'+'a'.repeat(64)+'~'+'b'.repeat(64);
  expect(extractInvitation(origin+joinRoute+fragment)).toBe(fragment);
  for(const prefix of ['https://arena.example:443','https://user@arena.example','http://arena.example',
    'https://arena.example/other','https://arena.example?a=b','file:','javascript:','https://arena.example/../'])
    expect(()=>invitationProfile(prefix+joinRoute+fragment)).toThrow();
  for(const change of [fragment+'~tail',fragment+'=',fragment+'?token=other',fragment.replace(host,'1.1.1.1'),
    fragment.replace(host,'192.168.020.31'),fragment.replace(host,'robot.local'),fragment.replace(host,''),
    fragment.replace(host,host+':22'),fragment+'x'.repeat(linkLimit),fragment.slice(1)])
    expect(()=>invitationProfile(change)).toThrow();
});
