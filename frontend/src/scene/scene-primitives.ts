import {BoxGeometry,CylinderGeometry,SphereGeometry} from 'three';
import type {ObjectGeometry} from '../api';
// Scene and Webots use meters with Z up; Three cylinders start on Y.
export function primitiveGeometry(g:ObjectGeometry){
 if(g.kind==='box')return new BoxGeometry(...g.size_m);
 if(g.kind==='sphere')return new SphereGeometry(g.radius_m,32,24);
 const geometry=new CylinderGeometry(g.radius_m,g.radius_m,g.height_m,32);
 geometry.rotateX(Math.PI/2);
 return geometry;
}
