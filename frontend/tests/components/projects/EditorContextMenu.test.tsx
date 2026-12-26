import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import EditorContextMenu from '@/projects/EditorContextMenu';
import {sceneCreationEntries} from '@/scene/SceneAddMenu';
afterEach(cleanup);
test('robot creation cascades to exact current PROTO and closes before action',async()=>{
 const robot=vi.fn(),close=vi.fn(),object=vi.fn();
 const children=sceneCreationEntries([
  {key:'a',definition_id:'infantry',version:'1',programs:[],variant_name:'sentry'},
  {key:'b',definition_id:'infantry',version:'1',programs:[],variant_name:'old',is_current:false},
 ],false,robot,object);
 render(<EditorContextMenu label="层级" position={{left:20,top:20}} onClose={close} entries={[{id:'create',label:'创建',children}]}/>);
 fireEvent.mouseEnter(screen.getByRole('menuitem',{name:'创建'}));
 fireEvent.mouseEnter(await screen.findByRole('menuitem',{name:'机器人'}));
 fireEvent.mouseEnter(await screen.findByRole('menuitem',{name:'infantry · 1'}));
 fireEvent.click(await screen.findByRole('menuitem',{name:'sentry'}));
 expect(robot).toHaveBeenCalledWith('a');expect(close).toHaveBeenCalledOnce();expect(screen.queryByText('old')).not.toBeInTheDocument();
});
test('keyboard opens submenu, left returns, disabled commands never execute',async()=>{
 const action=vi.fn();
 render(<EditorContextMenu label="菜单" position={{left:20,top:20}} onClose={()=>{}} entries={[{id:'object',label:'物体',children:[{id:'box',label:'箱体',action},{id:'locked',label:'锁定',disabled:true,action}]}]}/>);
 const parent=screen.getByRole('menuitem',{name:'物体'});
 fireEvent.keyDown(parent,{key:'ArrowRight'});
 const box=await screen.findByRole('menuitem',{name:'箱体'});
 expect(screen.getByRole('menuitem',{name:'锁定'})).toHaveAttribute('aria-disabled','true');
 fireEvent.click(screen.getByRole('menuitem',{name:'锁定'}));expect(action).not.toHaveBeenCalled();
 fireEvent.keyDown(box,{key:'ArrowLeft'});
 await waitFor(()=>expect(screen.queryByRole('menuitem',{name:'箱体'})).not.toBeInTheDocument());
 expect(parent).toHaveFocus();
});
