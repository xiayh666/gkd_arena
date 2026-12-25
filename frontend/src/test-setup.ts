import {configure} from "@testing-library/react";
configure({asyncUtilTimeout: 4000});
import "@testing-library/jest-dom/vitest";

// Docking uses container geometry and ResizeObserver; jsdom has neither.
class TestResizeObserver {observe(){} unobserve(){} disconnect(){}}
globalThis.ResizeObserver=TestResizeObserver;
Object.defineProperty(HTMLElement.prototype,'getBoundingClientRect',{configurable:true,value(){return {x:0,y:0,top:0,left:0,right:1200,bottom:800,width:1200,height:800,toJSON(){return {};}};}});
