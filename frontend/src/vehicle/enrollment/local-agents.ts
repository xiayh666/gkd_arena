import type {Arch} from '../agentUpdate';

// Like the optional simulation workers, developer packages never enter the
// site build. A local build with no supplied package can use an official file.
type Catalog=Partial<Record<Arch,{size:number;sha256:string;binary:string}>>;
const catalog=import.meta.glob<Catalog>('./generated/agents.json',{eager:true,import:'default'});
const assets=import.meta.glob<string>('./generated/arena-agent-linux-{amd64,arm64}.tar.gz',{
  eager:true,query:'?url',import:'default',
});
export function previewAgent(arch:Arch){
  const metadata=Object.values(catalog)[0]?.[arch];
  const url=assets['./generated/arena-agent-linux-'+arch+'.tar.gz'];
  return metadata&&url?{...metadata,url}:undefined;
}
