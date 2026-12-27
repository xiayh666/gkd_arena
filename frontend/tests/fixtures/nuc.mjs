// A throwaway NUC filesystem shared between the browser PKI code and the
// production Python/OpenSSL validator. No service, network or sudo calls.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const agent=fileURLToPath(new URL('../../../services/arena-agent/',import.meta.url));
export function temporaryNuc(host){
  const root=mkdtempSync(join(tmpdir(),'arena-enrollment-'));
  const python=(body,...args)=>execFileSync('python3',['-I','-c',
    'import sys, pathlib\nsys.path.insert(0,sys.argv[1])\nimport lan\nlan.TLS=pathlib.Path(sys.argv[2])\n'+body,
    agent,root,...args],{encoding:'utf8',timeout:6000});
  return {
    request:()=>python('sys.stdout.buffer.write(lan.request(lan.address(sys.argv[3])))',host),
    invitation:constraints=>python([
      'import enroll',
      'data=enroll.issue(lan.address(sys.argv[3]),sys.argv[4],lan.TLS)',
      'sys.stdout.write(enroll.fragment(data))',
    ].join('\n'),host,constraints),
    help:payload=>{
      const path=join(root,'installer.pyz');
      writeFileSync(path,payload);
      return execFileSync('python3',['-I',path,'--help'],{encoding:'utf8',timeout:6000});
    },
    checkShell:script=>execFileSync('bash',['-n'],{input:script,encoding:'utf8',timeout:6000}),
    csr:(extension,curve='P-256')=>execFileSync('openssl',['req','-new','-newkey','ec','-nodes',
      '-pkeyopt','ec_paramgen_curve:'+curve,'-keyout',join(root,'other.pem'),'-subj','/O=Fixture',
      '-addext','subjectAltName='+extension],{encoding:'utf8',stdio:['ignore','pipe','pipe']}),
    validate:(profile,fingerprint)=>python([
      'path=lan.TLS/"profile.json"',
      'path.write_text(sys.argv[3])',
      'data=lan.profile(path)',
      'lan.validate(data,sys.argv[4].replace(":",""),lan.TLS)',
      'print(lan.digest(data))',
    ].join('\n'),JSON.stringify(profile),fingerprint).trim(),
    close:()=>rmSync(root,{recursive:true,force:true}),
  };
}
