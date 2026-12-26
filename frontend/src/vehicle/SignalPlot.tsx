import {Box,Stack,Typography} from '@mui/material';
export interface Point {us:number;value:number}

/** Fixed number of recent observations, spaced by the capture clock. */
export default function SignalPlot({series,label,unit,digits}:{series:Point[];label:string;unit:string;digits:number}){
  if(!series.length)return null;
  const min=Math.min(...series.map(p=>p.value)),max=Math.max(...series.map(p=>p.value));
  const start=series[0].us,end=series.at(-1)!.us;
  const range=max-min;
  const points=series.map((p,i)=>{
    const x=end<=start?i/Math.max(series.length-1,1):(p.us-start)/(end-start);
    const y=range===0?0.5:(p.value-min)/range;
    return (x*300).toFixed(2)+','+(94-y*84).toFixed(2);
  }).join(' ');
  return <Box sx={{color:'primary.main',mt:1.5,fontVariantNumeric:'tabular-nums'}}>
    <Stack direction="row" sx={{alignItems:"center",justifyContent:"space-between"}}>
      <Typography color="text.primary">{label}</Typography>
      <Typography variant="h6">{series.at(-1)!.value.toFixed(digits)} {unit}</Typography>
    </Stack>
    <svg viewBox="0 0 300 104" width="100%" height="112" preserveAspectRatio="none" role="img" aria-label={label+'变化曲线'}>
      {[10,52,94].map(y=><line key={y} x1={0} x2={300} y1={y} y2={y} stroke="currentColor" strokeDasharray="3,4" opacity=".24"/>)}
      {series.length>1?<polyline stroke="currentColor" fill="none" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" points={points}/>:
        <circle cx={3} cy={52} r={3} fill="currentColor"/>}
    </svg>
    <Stack direction="row" sx={{typography:'body2',fontSize:12,color:'text.secondary',whiteSpace:'nowrap',flexWrap:'wrap',justifyContent:'space-between',gap:1}}>
      <span>最小 {min.toFixed(digits)}</span><span>最大 {max.toFixed(digits)}</span>
      <span>{end-start>=1e6?((end-start)/1e6).toFixed(2)+' s':Math.max(0,(end-start)/1000).toFixed(1)+' ms'}</span>
    </Stack>
  </Box>;
}
