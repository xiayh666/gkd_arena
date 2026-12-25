import {firefox} from '@playwright/test';
const browser=await firefox.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 // Isolate docking from the 2M-triangle renderer during the interaction check.
 await page.route('**/*.glb',route=>route.abort());
 await page.goto('http://127.0.0.1:15173/robots');
 await page.getByRole('button',{name:/infantry/}).click();
 const workspace=page.getByLabel('机器人可停靠工作区');
 const tabs=workspace.locator('.flexlayout__tab_button');
 await tabs.filter({hasText:'属性'}).waitFor();
 await page.waitForTimeout(650);
 await page.getByRole('treeitem',{name:'电机 left_front_motor',exact:true}).click();
 await page.getByRole('region',{name:'模块配置'}).getByRole('heading',{name:'left_front_motor'}).waitFor();
 const splitters=workspace.locator('.flexlayout__splitter');
 const rects=[];for(let i=0;i<await splitters.count();i++){rects.push(await splitters.nth(i).boundingBox());}
 const splitter=rects.find(r=>r.height>r.width);
 const before=await page.locator('[data-robot-surface]').boundingBox();
 await page.mouse.move(splitter.x+splitter.width/2,splitter.y+splitter.height/2);
 await page.mouse.down();await page.mouse.move(splitter.x-90,splitter.y+splitter.height/2,{steps:10});await page.mouse.up();
 const after=await page.locator('[data-robot-surface]').boundingBox();
 if(Math.abs(before.width-after.width)<40)throw Error('resize did not change model width');
 const moduleTab=tabs.filter({hasText:'模块'}),propertyTab=tabs.filter({hasText:'属性'});
 const a=await moduleTab.boundingBox(),b=await propertyTab.boundingBox();
 await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:20});await page.mouse.up();
 const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('arena.robot.layout.v1')));
 console.log(JSON.stringify({before:before.width,after:after.width,saved:!!saved,tabCount:await tabs.count()}));
 const findParent=(node,id)=>{if(node.children?.some(n=>n.id===id))return node;for(const child of node.children||[]){const found=findParent(child,id);if(found)return found;}};
 if(findParent(saved.layout,'modules')!==findParent(saved.layout,'properties'))throw Error('tabs did not merge');
 await page.reload();await page.getByLabel('机器人可停靠工作区').waitFor();
 console.log('persisted after reload',await page.locator('.flexlayout__tab_button').count());
 await page.screenshot({path:'/tmp/arena-robot-dock-firefox.png'});
}finally{await browser.close();}
