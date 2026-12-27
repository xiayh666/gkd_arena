import {useId} from 'react';

// Shared silhouette for the library and its first-use view.
export default function NucIllustration({small=false}:{small?:boolean}){
  const id=useId();
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 240 164" width={small?50:204} style={{maxWidth:'100%'}}>
    <defs>
      <linearGradient id={id+'-lid'} x2=".75" y2="1">
        <stop stopColor="#f7f5ff"/><stop offset="1" stopColor="#d4cbea"/>
      </linearGradient>
      <linearGradient id={id+'-case'}>
        <stop stopColor="#514963"/><stop offset=".61" stopColor="#393349"/>
        <stop offset=".66" stopColor="#282237"/><stop offset="1" stopColor="#514668"/>
      </linearGradient>
    </defs>
    <path d="M19 95Q9 90 20 85L91 54Q98 51 108 54L226 87Q242 92 228 100L156 153Q149 158 138 154Z" fill="#eee9f8"/>
    <path d="M24 94L105 61L219 92L152 144Q147 148 136 145L24 103Z" fill="#dbd3ec"/>
    <path d="M22 55L216 50V87Q216 91 211 95L153 137Q145 143 132 139L31 104Q22 101 22 94Z" fill={'url(#'+id+'-case)'}/>
    <path d="M23 65L135 100Q145 103 153 98L215 57" fill="none" stroke="#201b31" strokeWidth="2"/>
    <path d="M22 55Q22 50 29 47L93 20Q100 17 109 19L207 43Q216 45 216 50V56Q216 59 211 62L153 101Q145 106 134 103L31 70Q22 67 22 62Z" fill="#a396c2"/>
    <path d="M27 50L93 20Q100 17 109 19L208 43Q220 46 211 53L152 92Q145 97 134 94L30 62Q16 57 27 50Z" fill={'url(#'+id+'-lid)'} stroke="#c8bddf" strokeWidth="1.5"/>
    <path d="M24 56Q25 59 31 61L134 93Q145 96 152 91L211 53" stroke="#fcfaff" strokeWidth="2" fill="none"/>
    <g fill="none" stroke="#79649f" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M101 51L115 44L135 49L121 57Z" fill="#806da7"/>
      <path d="M101 55L121 61L135 53M101 59L121 65L135 57"/>
    </g>
    <g transform="matrix(1 .332 0 1 32 73)">
      <circle cx="10" cy="13" r="8" fill="#282337" stroke="#8d80ad" strokeWidth="1.5"/>
      <path d="M10 8V12M7 10a4.5 4.5 0 1 0 6 0" fill="none" stroke="#dbccff" strokeWidth="1.5" strokeLinecap="round"/>
      <rect x="33" y="9" width="13" height="7" rx="3.5" fill="#1d192b" stroke="#978cad"/>
      {[56,78].map(x=><g key={x}>
        <rect x={x} y="8" width="17" height="10" rx="1.6" fill="#171422" stroke="#aca0c5"/>
        <rect x={x+2} y="10" width="13" height="3" rx=".5" fill="#ae96f2"/>
      </g>)}
    </g>
    <g transform="matrix(1 -.69 0 1 159 104)">
      {Array.from({length:11},(_,i)=><rect key={i} x={4.5*i} y="1" width="2.5" height="19" rx="1.2" fill="#201b2f"/>)}
    </g>
  </svg>;
}
