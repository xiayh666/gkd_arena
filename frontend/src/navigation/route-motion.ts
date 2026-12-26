import * as Effect from 'effect/Effect';
import {PreviewFrames} from '../models/previews';
import {captureRobotPreview,croppedFrameBounds} from '../robots/robot-preview-frame';
interface Surface {element:HTMLElement;rect:DOMRect;poster:string}
function surface(id:string):Surface|null{
 const element=document.querySelector<HTMLElement>(`[data-robot-surface="${CSS.escape(id)}"]`);
 if(!element)return null;
 return {element,rect:element.getBoundingClientRect(),poster:element.dataset.robotPoster||''};
}
function imageBounds(element:HTMLElement){
 const image=element.querySelector('canvas[data-ready="true"]')||element.querySelector('img');
 if(!image)return {left:'0%',top:'0%',width:'100%',height:'100%'};
 const box=element.getBoundingClientRect(),rect=image.getBoundingClientRect();
 return {left:(rect.left-box.left)/box.width*100+'%',top:(rect.top-box.top)/box.height*100+'%',width:rect.width/box.width*100+'%',height:rect.height/box.height*100+'%'};
}
function captionCopy(element:HTMLElement){
 const clone=element.cloneNode(true) as HTMLElement;
 const originals=[element,...element.querySelectorAll<HTMLElement>('*')],copies=[clone,...clone.querySelectorAll<HTMLElement>('*')];
 originals.forEach((node,index)=>{
  const style=getComputedStyle(node),copy=copies[index];
  for(const property of style)copy.style.setProperty(property,style.getPropertyValue(property));
  copy.style.visibility='visible';copy.style.viewTransitionName='none';
 });
 const rect=element.getBoundingClientRect();
 Object.assign(clone.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px',right:'auto',bottom:'auto',margin:'0',pointerEvents:'none'});
 return clone;
}
const closing=new WeakSet<HTMLCanvasElement>();
// One Material timeline drives the camera, crop, shared surface and destination.
export function robotRouteMotion(update: () => void, id: string) {
  return Effect.flatMap(PreviewFrames, frames => Effect.callback<void>(resume => {
    const cancel = startMotion(update, id, frames, () => resume(Effect.void));
    return cancel ? Effect.sync(cancel) : undefined;
  }));
}

function startMotion(update: () => void, id: string, frames: PreviewFrames['Service'], done: () => void) {
 const source=surface(id);if(!source||typeof HTMLElement.prototype.animate!=='function'){update();done();return;}
 const prepared=document.querySelector<HTMLCanvasElement>('[data-robot-preparing] canvas[data-ready="true"]');
 const live=prepared||source.element.querySelector<HTMLCanvasElement>('canvas[data-ready="true"]');
 if(live&&closing.has(live)){done();return;}
 if(!live&&id.startsWith("device:")){update();done();return;}
 const forward=!!prepared;
 if(!forward){document.dispatchEvent(new Event('robot-clear-selection'));live?.dispatchEvent(new Event('robot-clear-selection'));}
 let frame=live?captureRobotPreview(frames,id,live):null;
 const flight:{forward:boolean;prepare:()=>void;update?:(progress:number)=>void;finish?:()=>void}={forward,prepare:()=>{if(live)frame=captureRobotPreview(frames,id,live);}};
 if(live){closing.add(live);live.dispatchEvent(new CustomEvent('robot-camera-flight',{cancelable:true,detail:flight}));}
 if(!forward&&live){
  document.dispatchEvent(new CustomEvent('robot-motion-retain',{detail:{id,active:true}}));
 }
 const overlay=document.createElement('div');overlay.dataset.robotMotion='true';overlay.dataset.robotMotionSource=live?'prepared-render':'poster';overlay.dataset.robotMotionDirection=forward?'open':'close';
 const clip=(rect:DOMRect,radius:number)=>`inset(${rect.top}px ${window.innerWidth-rect.right}px ${window.innerHeight-rect.bottom}px ${rect.left}px round ${radius}px)`;
 overlay.style.cssText=`position:fixed;inset:0;z-index:1500;pointer-events:none;background:#fffbff;clip-path:${clip(source.rect,forward?16:0)};`;
 const globalBounds=(bounds:ReturnType<typeof imageBounds>,rect:DOMRect)=>({left:rect.left+parseFloat(bounds.left)/100*rect.width+'px',top:rect.top+parseFloat(bounds.top)/100*rect.height+'px',width:parseFloat(bounds.width)/100*rect.width+'px',height:parseFloat(bounds.height)/100*rect.height+'px'});
 // Copy the live GPU frame during the short transition. The retained renderer
 // keeps its original dimensions and is released after the final card handoff.
 const image=live?document.createElement('canvas'):document.createElement('img');
 image.draggable=false;overlay.addEventListener('dragstart',event=>event.preventDefault(),true);
 let draw=()=>{};
 if(image instanceof HTMLCanvasElement&&live){image.width=live.width;image.height=live.height;const context=image.getContext('2d');draw=()=>{context?.drawImage(live,0,0,image.width,image.height);};draw();}
 else if(image instanceof HTMLImageElement)image.src=source.poster;
 const initial=globalBounds(forward&&frame?croppedFrameBounds(frame,source.rect.width,source.rect.height):imageBounds(source.element),source.rect);
 Object.assign(image.style,{position:'absolute',objectFit:'fill',display:'block',...initial});overlay.appendChild(image);
 const sourceCaption=source.element.querySelector<HTMLElement>('[data-robot-caption]');
 const outgoing=sourceCaption?captionCopy(sourceCaption):null;
 if(outgoing){outgoing.dataset.robotMotionCaption='outgoing';overlay.appendChild(outgoing);}
 overlay.setAttribute('aria-hidden','true');
 document.documentElement.dataset.robotMotionActive='true';
 const conceal=document.createElement('style');conceal.textContent=`[data-robot-surface="${CSS.escape(id)}"]{visibility:hidden!important}`;document.head.appendChild(conceal);
 let closed = false, tick = 0;
 let retry: ReturnType<typeof setTimeout> | undefined;
 let animation: Animation | undefined;
 let restore = () => {};
 const cleanup = () => {
   if (closed) return;
   closed = true;
   clearTimeout(retry);
   if (tick) cancelAnimationFrame(tick);
   animation?.cancel();
   restore();
   if (live) closing.delete(live);
   overlay.remove();
   conceal.remove();
   delete document.documentElement.dataset.robotMotionActive;
   document.dispatchEvent(new CustomEvent('robot-motion-retain',{detail:{id,active:false}}));
   try { flight.finish?.(); } finally { done(); }
 };
 document.body.appendChild(overlay);
 try { update(); } catch (error) { cleanup(); throw error; }
 let attempts=0;
 const finish=()=>{
  const destination=surface(id)?.element;
  if((!destination||destination===source.element)&&attempts++<30){retry=setTimeout(finish,16);return;}
  if(!destination||destination===source.element){cleanup();return;}
  const opacity = destination.style.opacity;
  restore = () => { destination.style.opacity = opacity; };
  destination.style.opacity='0';
  const targetCaption=destination.querySelector<HTMLElement>('[data-robot-caption]');
  const incoming=targetCaption?captionCopy(targetCaption):null;
  if(incoming){incoming.dataset.robotMotionCaption='incoming';incoming.style.opacity='0';overlay.appendChild(incoming);}
  const captionStart=sourceCaption?.getBoundingClientRect();
  const captions=(progress:number)=>{
   const end=targetCaption?.getBoundingClientRect();
   if(!end||!captionStart)return;
   const left=captionStart.left+(end.left-captionStart.left)*progress,top=captionStart.top+(end.top-captionStart.top)*progress;
   for(const caption of [outgoing,incoming])if(caption){caption.style.left=left+'px';caption.style.top=top+'px';}
   if(outgoing)outgoing.style.opacity=String(Math.max(0,1-progress/.4));
   if(incoming)incoming.style.opacity=String(Math.max(0,Math.min(1,(progress-.25)/.75)));
  };
  captions(0);
  const endpoint=()=>{const bounds=destination.getBoundingClientRect();return globalBounds(!forward&&frame?croppedFrameBounds(frame,bounds.width,bounds.height):imageBounds(destination),bounds);};
  const target=()=>({clipPath:clip(destination.getBoundingClientRect(),forward?0:16)});
  const options={duration:500,easing:'cubic-bezier(.2,0,0,1)',fill:'forwards' as const};
  const finalImage=endpoint();
  const origin={clipPath:clip(source.rect,forward?16:0)};
  animation=overlay.animate([origin,target()],options);
  overlay.dataset.robotMotionCamera='perspective';
  overlay.dataset.robotMotionPhases='single-path';
  const follow=()=>{
   const progress=animation?.effect?.getComputedTiming().progress;
   if(typeof progress==='number'){
    for(const property of ['left','top','width','height'] as const){const from=parseFloat(initial[property]),to=parseFloat(finalImage[property]);image.style[property]=from+(to-from)*progress+'px';}
    flight.update?.(progress);captions(progress);
   }
   draw();tick=requestAnimationFrame(follow);
  };tick=requestAnimationFrame(follow);
  void animation.finished.then(cleanup, cleanup);
 };
 finish();
 return cleanup;
}
