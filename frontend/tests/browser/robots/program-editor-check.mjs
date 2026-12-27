import {firefox,expect} from '@playwright/test';
const backend='http://127.0.0.1:17901';
const browser=await firefox.launch({headless:true});
async function operation(action){const response=await fetch(backend+'/api/v1/scene/'+action,{method:'POST'});const op=await response.json();if(!response.ok)throw Error(JSON.stringify(op));for(let i=0;i<200;i++){const value=await (await fetch(backend+'/api/v1/operations/'+op.id)).json();if(value.state==='completed')return;if(value.state==='failed')throw Error(value.message);await new Promise(r=>setTimeout(r,50));}throw Error('operation timed out');}
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});
 await page.route('**/api/v1/**',async route=>{const url=new URL(route.request().url());const response=await route.fetch({url:backend+url.pathname+url.search});await route.fulfill({response});});
 await page.goto('http://127.0.0.1:15173/robots/'+encodeURIComponent('program-fixture:1.0.0'));
 await page.getByRole('tab',{name:'程序',exact:true}).click();
 const add=page.getByRole('button',{name:'添加程序',exact:true});
 await expect(add).toBeEnabled();
 await page.getByRole('treeitem',{name:'程序 control',exact:true}).click({button:'right'});
 await expect(page.getByRole('menuitem',{name:'删除程序',exact:true})).toBeVisible();
 await expect(page.getByRole('menuitem',{name:'添加程序',exact:true})).toHaveCount(0);
 await page.keyboard.press('Escape');
 await add.click();
 await page.getByLabel('程序标识').fill('navigation');
 await page.getByLabel('程序标识').press('Enter');
 if(await page.getByRole('dialog').count())throw Error('inline creation opened a dialog');
 await page.getByRole('combobox',{name:'用途',exact:true}).click();await page.getByRole('option',{name:'导航',exact:true}).click();
 await page.getByRole('combobox',{name:'运行环境',exact:true}).click();await page.getByRole('option',{name:'Docker 镜像',exact:true}).click();
 await page.getByLabel('本机镜像',{exact:true}).fill('alpine:3.21');
 await page.getByLabel('可执行文件',{exact:true}).fill('/bin/sh');await page.getByLabel('启动参数',{exact:true}).fill('-c\ntouch /work/navigation.ready; sleep 60');
 await page.getByRole('combobox',{name:'依赖程序',exact:true}).click();await page.getByRole('option',{name:'control',exact:true}).click();await page.keyboard.press('Escape');
 await page.getByRole('combobox',{name:'使用接口',exact:true}).click();await page.getByRole('option',{name:'can0',exact:true}).click();await page.keyboard.press('Escape');
 await page.getByRole('combobox',{name:'就绪条件',exact:true}).click();await page.getByRole('option',{name:'就绪文件',exact:true}).click();
 await expect.poll(async()=>{
  const document=await (await fetch(backend+'/api/v1/definitions/program-fixture:1.0.0/programs')).json();
  const navigation=document.programs.find(p=>p.id==='navigation');
  return navigation?.ready_file==='/work/navigation.ready'&&navigation?.depends_on[0]==='control'&&navigation?.interfaces[0]==='can0';
 },{timeout:10000}).toBe(true);
 await page.reload();await page.getByRole('tab',{name:'程序',exact:true}).click();await page.getByRole('treeitem',{name:'程序 navigation',exact:true}).click();
 if(await page.getByLabel('本机镜像',{exact:true}).inputValue()!=='alpine:3.21')throw Error('image was not persisted');
 const doc=await (await fetch(backend+'/api/v1/definitions/program-fixture:1.0.0/programs')).json();
 const program=doc.programs.find(p=>p.id==='navigation');if(program.purpose!=='navigation'||program.depends_on[0]!=='control'||program.interfaces[0]!=='can0')throw Error('incomplete program save');
 await operation('start');const status=await (await fetch(backend+'/api/v1/status')).json();
 console.log(JSON.stringify({persisted:true,programs:status.scene.robots[0].programs.map(p=>({id:p.id,phase:p.phase}))}));
 if(!status.scene.robots[0].programs.every(p=>p.phase==='running'))throw Error('not running');
 await operation('stop');
 await page.screenshot({path:'/tmp/arena-program-editor-firefox.png'});
}finally{await fetch(backend+'/api/v1/scene/stop',{method:'POST'}).catch(()=>{});await browser.close();}
