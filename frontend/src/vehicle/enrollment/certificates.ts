import 'reflect-metadata';
import {AsnConvert} from '@peculiar/asn1-schema';
import {GeneralName,GeneralSubtree,GeneralSubtrees,id_ce_nameConstraints,NameConstraints} from '@peculiar/asn1-x509';
import {
  AuthorityKeyIdentifierExtension, BasicConstraintsExtension, ExtendedKeyUsage, ExtendedKeyUsageExtension,
  Extension, KeyUsageFlags, KeyUsagesExtension, Pkcs10CertificateRequest, SubjectAlternativeNameExtension,
  SubjectKeyIdentifierExtension, X509Certificate, X509CertificateGenerator, type PublicKeyType,
} from '@peculiar/x509';
import {lanIP,parseProfile,publicProfile,requestLimit,type VerifiedAccess} from './profile';

const day=86_400_000;
const signingAlgorithm={name:'ECDSA',hash:'SHA-256'};
const subject='O=GKD Arena NUC';
const limits={berOptions:{maxDepth:20,maxNodes:256,maxContentLength:8192}};

class CertificateError extends Error {}
function requireValid(ok:unknown,message:string):asserts ok {
  if(!ok)throw new CertificateError(message);
}

function pem(text:string,tag:string){
  const lines=text.trim().split(/\r?\n/);
  requireValid(lines.shift()==='-----BEGIN '+tag+'-----'&&lines.pop()==='-----END '+tag+'-----'&&
    lines.length>0&&lines.every(line=>/^[a-zA-Z0-9+/]+={0,2}$/.test(line)),'仅接受一份完整的 PEM 文件，请勿粘贴私钥或其他内容。');
  const body=lines.join('');
  const raw=atob(body);
  requireValid(btoa(raw)===body,'请检查 PEM 文件是否完整。');
  return Uint8Array.from(raw,c=>c.charCodeAt(0)).buffer;
}

function equal(a:ArrayBuffer,b:ArrayBuffer){
  const second=new Uint8Array(b);
  return a.byteLength===b.byteLength&&new Uint8Array(a).every((v,i)=>v===second[i]);
}
function checkAlgorithms(cert:X509Certificate|Pkcs10CertificateRequest){
  const key=cert.publicKey.algorithm as EcKeyAlgorithm;
  requireValid(key.name==='ECDSA'&&key.namedCurve==='P-256'&&cert.signatureAlgorithm.name==='ECDSA'&&
    cert.signatureAlgorithm.hash.name==='SHA-256','请使用车端工具生成的 P-256 请求或证书。');
}
function constraints(ip:string){
  const v6=ip.includes(':');
  const subtree=(base:GeneralName)=>new GeneralSubtree({base});
  const value=new NameConstraints({
    permittedSubtrees:new GeneralSubtrees([subtree(new GeneralName({iPAddress:ip+(v6?'/128':'/32')}))]),
    excludedSubtrees:new GeneralSubtrees([
      subtree(new GeneralName({dNSName:''})),subtree(new GeneralName({iPAddress:v6?'0.0.0.0/0':'::/0'})),
    ]),
  });
  return new Extension(id_ce_nameConstraints,true,AsnConvert.serialize(value));
}

// One profile for the Web Crypto signer and the one-step NUC installer.
// OpenSSL accepts a DER extension even with an empty DNS exclusion.
export function constraintsHex(host:string){
  const ip=lanIP(host);
  requireValid(ip,'请填写 NUC 的局域网 IP。');
  return Array.from(new Uint8Array(constraints(ip).value),v=>v.toString(16).padStart(2,'0')).join(':');
}

const san=(ip:string)=>new SubjectAlternativeNameExtension([{type:'ip',value:ip}],true);
async function extensions(ip:string,ca:boolean,key:PublicKeyType,issuer:PublicKeyType){
  return [
    new BasicConstraintsExtension(ca,ca?0:undefined,true),
    new KeyUsagesExtension(ca?KeyUsageFlags.keyCertSign|KeyUsageFlags.cRLSign:KeyUsageFlags.digitalSignature,true),
    new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
    ca?constraints(ip):san(ip),
    await SubjectKeyIdentifierExtension.create(key,false,crypto),
    await AuthorityKeyIdentifierExtension.create(issuer,false,crypto),
  ];
}

async function checkCertificate(cert:X509Certificate,root:X509Certificate,ip:string,now:Date){
  checkAlgorithms(cert);
  const ca=cert===root;
  requireValid(cert.notBefore<=now&&cert.notAfter>now,'证书已过期或尚未生效，请核对本机时间或联系管理员换证。');
  requireValid(cert.notBefore>=root.notBefore&&cert.notAfter<=root.notAfter&&
    cert.notAfter.getTime()-cert.notBefore.getTime()<=(ca?397:366)*day,'证书有效期不符合 Arena 签发规则。');
  requireValid(cert.issuer===root.subject&&await cert.verify({publicKey:root.publicKey,date:now},crypto),
    '证书链签名无效，请向管理员重新索取接入文件。');
  const expected=await extensions(ip,ca,cert.publicKey,root.publicKey);
  // Compare DER including critical bits, masks and empty DNS exclusion.
  // No unknown extension or second SAN may be silently accepted.
  requireValid(cert.extensions.length===expected.length&&expected.every(ext=>{
    const actual=cert.getExtension(ext.type);
    return actual&&equal(actual.rawData,ext.rawData);
  }),'证书必须只允许这台 NUC 的一个 IP 和指定的 TLS 用途。');
}

async function checked<T>(operation:()=>Promise<T>,message:string){
  requireValid(globalThis.crypto?.subtle,'当前环境无法使用 Web Crypto，请用新版浏览器通过 HTTPS 打开 Arena。');
  try{return await operation();}
  catch(error){if(error instanceof CertificateError)throw error;throw new CertificateError(message);}
}

export function inspectAccess(text:string,now=new Date()):Promise<VerifiedAccess>{
  return checked(async()=>{
    const profile=parseProfile(text);
    const root=new X509Certificate(pem(profile.root,'CERTIFICATE'),limits);
    const leaf=new X509Certificate(pem(profile.certificate,'CERTIFICATE'),limits);
    const host=profile.host;
    const authority=root.subject;
    requireValid(/^CN=Arena (Agent )?NUC [0-9a-f:.]+ [0-9a-fA-F]{8}$/.test(authority)&&
      authority.includes(' '+host+' ')&&leaf.subject===subject&&!equal(root.publicKey.rawData,leaf.publicKey.rawData),
      '接入文件和 NUC 地址或证书身份不一致。');
    await checkCertificate(root,root,host,now);
    await checkCertificate(leaf,root,host,now);
    const bytes=await root.getThumbprint('SHA-256',crypto);
    const fingerprint=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join(':').toUpperCase();
    return {
      profile:publicProfile({host,root:root.toString('pem')+'\n',certificate:leaf.toString('pem')+'\n'}),
      fingerprint,expires:leaf.notAfter.getTime(),authority:authority.slice(3),
    };
  },'接入文件无效。请使用 Arena 导出的 .arena-nuc.json 文件，勿上传密钥。');
}

export function issueAccess(address:string,request:string,now=new Date()):Promise<VerifiedAccess>{
  return checked(async()=>{
    const host=lanIP(address);
    requireValid(host,'请填写 NUC 的局域网 IP。');
    requireValid(request.length<=requestLimit&&!request.includes('PRIVATE KEY'),'请仅粘贴 NUC 生成的证书请求，切勿粘贴私钥。');
    const csr=new Pkcs10CertificateRequest(pem(request,'CERTIFICATE REQUEST'),limits);
    checkAlgorithms(csr);
    const [name]=csr.extensions;
    requireValid(csr.attributes.length===1&&csr.extensions.length===1&&name instanceof SubjectAlternativeNameExtension&&
      equal(name.value,san(host).value),'请求中的地址与 NUC 不一致，或含有多余的名称或权限。');
    requireValid(await csr.verify(crypto),'请求签名无效。请从 NUC 重新复制完整请求。');

    // The leaf key never leaves the vehicle. Only this invocation can use
    // the ephemeral root key, which Web Crypto will not export.
    const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const notBefore=new Date(now.getTime()-15*60_000);
    const expires=(days:number)=>new Date(now.getTime()+days*day);
    const root=await X509CertificateGenerator.createSelfSigned({
      name:'CN=Arena NUC '+host+' '+crypto.randomUUID().slice(0,8),keys,notBefore,notAfter:expires(396),
      signingAlgorithm,extensions:await extensions(host,true,keys.publicKey,keys.publicKey),
    },crypto);
    const leaf=await X509CertificateGenerator.create({
      subject,issuer:root.subjectName,publicKey:csr.publicKey,signingKey:keys.privateKey,notBefore,notAfter:expires(365),
      signingAlgorithm,extensions:await extensions(host,false,csr.publicKey,keys.publicKey),
    },crypto);
    return inspectAccess(JSON.stringify(publicProfile({host,root:root.toString('pem'),certificate:leaf.toString('pem')})),now);
  },'签发失败。请确认使用了车端工具生成的完整请求，并检查浏览器是否支持 Web Crypto。');
}
