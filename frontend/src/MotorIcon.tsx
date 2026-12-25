import {SvgIcon} from '@mui/material';
// Electric motor housing, cooling fins, end cap and output shaft.
export default function MotorIcon({size=20}:{size?:number|string}){
 return <SvgIcon aria-hidden="true" viewBox="0 0 24 24" sx={{fontSize:size}}>
  <g fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
   <rect x="4" y="6" width="13" height="12" rx="2"/>
   <path d="M17 9h2v6h-2M19 12h3M1 9h3M1 15h3M7 9v6M10 9v6M13 9v6M7 18v2h8v-2"/>
  </g>
 </SvgIcon>;
}
