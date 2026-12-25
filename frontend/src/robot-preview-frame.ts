import {useSyncExternalStore} from 'react';
interface Frame {image:string;model:string;crop:{x:number;y:number;size:number};width:number;height:number}
const frames=new Map<string,Frame>();
const listeners=new Set<()=>void>();
export function useRobotPreviewFrame(key:string){return useSyncExternalStore(callback=>{listeners.add(callback);return()=>{listeners.delete(callback);}},()=>frames.get(key));}
export function captureRobotPreview(key:string,canvas:HTMLCanvasElement):Frame|null{
 try{
  const bounds=canvas.getBoundingClientRect(),region=JSON.parse(canvas.dataset.silhouette||'null');
  if(!region||!bounds.width||!bounds.height)return null;
  const size=Math.max(region.right-region.left,region.bottom-region.top)*1.3;
  const x=(region.left+region.right)/2-size/2,y=(region.top+region.bottom)/2+size*.07-size/2;
  const output=document.createElement('canvas');output.width=800;output.height=800;
  const context=output.getContext('2d');if(!context)return null;
  context.fillStyle='#fffbff';context.fillRect(0,0,800,800);
  context.drawImage(canvas,x*canvas.width/bounds.width,y*canvas.height/bounds.height,size*canvas.width/bounds.width,size*canvas.height/bounds.height,0,0,800,800);
  const frame={image:output.toDataURL('image/png'),model:canvas.dataset.modelSource||'',crop:{x,y,size},width:bounds.width,height:bounds.height};
  frames.set(key,frame);listeners.forEach(listener=>listener());return frame;
 }catch{return null;}
}
export function croppedFrameBounds(frame:Frame,width:number,height:number){
 const scale=Math.min(width,height)/frame.crop.size;
 return {left:((width-frame.crop.size*scale)/2-frame.crop.x*scale)/width*100+'%',top:((height-frame.crop.size*scale)/2-frame.crop.y*scale)/height*100+'%',width:frame.width*scale/width*100+'%',height:frame.height*scale/height*100+'%'};
}
