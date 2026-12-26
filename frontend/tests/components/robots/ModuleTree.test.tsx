import {afterEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import ModuleTree from '@/robots/ModuleTree';
afterEach(cleanup);
// 分组折叠隐藏子项，键盘方向移动焦点并由Enter选择，外部选择可重新展开分组。
test('supports grouping keyboard selection and revealing external selection',()=>{
 const select=vi.fn(),groups=[{id:'motors',label:'电机',items:[{id:'yaw',label:'yaw',ariaLabel:'电机 yaw',icon:<span/>}]}];
 const view=render(<ModuleTree groups={groups} selected={null} onSelect={select}/>);
 const group=screen.getByRole('treeitem',{name:'电机'}),row=screen.getByRole('treeitem',{name:'电机 yaw'});
 fireEvent.keyDown(row,{key:'ArrowLeft'});
 expect(group.firstElementChild).toHaveFocus();
 fireEvent.keyDown(group.firstElementChild!,{key:'ArrowRight'});
 expect(row).toHaveFocus();fireEvent.keyDown(row,{key:'Enter'});expect(select).toHaveBeenCalledWith('yaw');
 fireEvent.click(group.firstElementChild!);expect(screen.queryByRole('treeitem',{name:'电机 yaw'})).not.toBeInTheDocument();
 view.rerender(<ModuleTree groups={groups} selected="yaw" onSelect={select}/>);
 expect(screen.getByRole('treeitem',{name:'电机 yaw'})).toHaveAttribute('aria-selected','true');
});
