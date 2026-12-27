import {createRoot} from 'react-dom/client';
import {Box, CssBaseline, Stack, ThemeProvider, Typography} from '@mui/material';
import {Axis3d, Unplug} from 'lucide-react';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import type {Group} from 'three';
import {makeTheme} from '../src/theme';
import ArmView, {type ArmViewProps} from '../src/teaching/ArmView';
import BenchEditor from '../src/vehicle/heavy/BenchEditor';

let cached:Promise<Group> | undefined;
function load(accept:(scene:Group)=>void,reject:()=>void) {
  let closed = false;
  const open = async () => {
    const node = document.querySelector<HTMLTemplateElement>('#model')!;
    const data = Uint8Array.from(atob(node.content.textContent!), c => c.charCodeAt(0));
    node.remove();
    return (await new GLTFLoader().parseAsync(data.buffer, '')).scene;
  };
  cached ??= open();
  cached.then(scene => { if (!closed) accept(scene); }).catch(() => { if (!closed) reject(); });
  return () => { closed = true; };
}
function Scene(props:ArmViewProps) {
  return <ArmView {...props} load={load}/>;
}
const theme=makeTheme(matchMedia('(prefers-reduced-motion: reduce)').matches);
createRoot(document.getElementById('root')!).render(
  <ThemeProvider theme={theme}>
    <CssBaseline/>
    <Box component="main" sx={{background:'#f1edf5',height:'100dvh',display:'grid',placeItems:'center',p:{xs:0,sm:2}}}>
      <Box sx={{width:'100%',height:'100%',maxWidth:1120,maxHeight:{xs:'100%',md:664},overflow:'hidden',minHeight:0,
        bgcolor:'background.paper',borderRadius:{xs:0,sm:'12px'},boxShadow:'0 2px 12px #51458012',
        containerType:'inline-size',fontVariantNumeric:'tabular-nums'}}>
        <BenchEditor draftKey="offline" embedded scene={Scene} releasing={false}>
          <Stack direction="row" sx={{alignItems:'center',gap:1.25,px:.5,flexWrap:'wrap'}}>
            <Box sx={{p:.8,bgcolor:'primary.light',color:'primary.main',borderRadius:'8px',display:'grid'}}><Axis3d size={20}/></Box>
            <Typography component="h1" sx={{fontWeight:600,fontSize:18,mr:'auto'}}>Heavy 左臂</Typography>
            <Stack direction="row" sx={{alignItems:'center',color:'text.secondary',gap:.75}}>
              <Unplug size={16}/><Typography variant="body2">离线预览</Typography>
            </Stack>
          </Stack>
        </BenchEditor>
      </Box>
    </Box>
  </ThemeProvider>,
);
