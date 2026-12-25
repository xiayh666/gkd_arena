// Infantry's existing RC protocol: channel magnitude is bounded to the physical stick range.
export const RC_LIMIT=660;
export function controlValues(pressed:Iterable<string>,scale=1){
 const held=new Set(pressed),values=[0,0,0,0,0,2,2,0,0,0,0,0,0];
 if(held.has('brake'))return values;
 const gain=held.has('slow')?.2:held.has('fast')?1:scale;
 const axis=(positive:string,negative:string)=>Number(held.has(positive))-Number(held.has(negative));
 const x=axis('d','a'),y=axis('w','s'),length=Math.max(1,Math.hypot(x,y));
 values[2]=Math.round(RC_LIMIT*gain*y/length);values[3]=Math.round(RC_LIMIT*gain*x/length);
 values[0]=Math.round(RC_LIMIT*gain*axis('ArrowRight','ArrowLeft'));
 // RC pitch is an absolute angle target, not a speed: retain its complete range at every gain.
 values[1]=RC_LIMIT*axis('ArrowUp','ArrowDown');
 return values;
}
