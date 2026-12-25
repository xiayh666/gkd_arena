import {firefox} from '@playwright/test';
const b=await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true}});
try{const p=await b.newPage({viewport:{width:1600,height:1000}});await p.goto('http://127.0.0.1:15173/projects');await p.getByRole('button',{name:/infantry/}).click();await p.waitForTimeout(6500);await p.screenshot({path:'doc/course-report/assets/scene-editor.png'});console.log(p.url());}finally{await b.close();}
