import {chromium} from '@playwright/test';
const b=await chromium.launch({channel:'chromium',headless:true});
try{
 const p=await b.newPage({viewport:{width:1440,height:900}});
 await p.goto('http://127.0.0.1:15173/robots');
 await p.evaluate(()=>{const original=document.startViewTransition.bind(document);document.startViewTransition=fn=>{const t=original(fn);window.testTransition=t;return t;};});
 await p.getByRole('button',{name:/infantry/}).click();
 const result=await p.evaluate(async()=>{await window.testTransition.ready;return document.getAnimations().filter(a=>a.effect.pseudoElement?.includes('group')).map(a=>({pseudo:a.effect.pseudoElement,frames:a.effect.getKeyframes()}));});
 console.log(JSON.stringify(result));
 await p.evaluate(()=>window.testTransition.finished);
}finally{await b.close();}
