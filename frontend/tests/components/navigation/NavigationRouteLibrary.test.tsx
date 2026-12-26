import {afterEach,beforeEach,expect,test,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within,waitFor} from '@testing-library/react';
import NavigationRouteLibrary from '@/navigation/NavigationRouteLibrary';
import type {NavigationResult} from '@/navigation/navigation-view';

beforeEach(()=>{const data=new Map<string,string>();Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>data.set(key,value),clear:()=>data.clear()}});});
afterEach(()=>{cleanup();vi.restoreAllMocks();});
const value={available:true,snapshot:{state:'tracking',generation:[1],source_epoch:5,resets:0}} as unknown as NavigationResult;
const props={storageKey:'场景一',robot:'robot',value,route:[[0,0],[1,1]] as [number,number][],setRoute:vi.fn()};
test('saves multiple routes across remount, loads, and deletes the selected route',async()=>{
 const view=render(<NavigationRouteLibrary {...props}/>);
 fireEvent.change(screen.getByLabelText('新路线名称'),{target:{value:'路线一'}});fireEvent.click(screen.getByRole('button',{name:'保存'}));
 view.rerender(<NavigationRouteLibrary {...props} route={[[2,2],[3,3]]}/>);
 fireEvent.change(screen.getByLabelText('新路线名称'),{target:{value:'路线二'}});fireEvent.click(screen.getByRole('button',{name:'保存'}));
 view.unmount();render(<NavigationRouteLibrary {...props}/>);
 fireEvent.mouseDown(screen.getByRole('combobox',{name:'选择路线'}));fireEvent.click(screen.getByRole('option',{name:'路线一'}));
 fireEvent.click(screen.getByRole('button',{name:'载入'}));expect(props.setRoute).toHaveBeenCalledWith([[0,0],[1,1]]);
 fireEvent.click(screen.getByRole('button',{name:'删除'}));fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'删除'}));await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 fireEvent.mouseDown(screen.getByRole('combobox',{name:'选择路线'}));expect(screen.queryByRole('option',{name:'路线一'})).not.toBeInTheDocument();expect(screen.getByRole('option',{name:'路线二'})).toBeInTheDocument();
});
test('warns for a changed localization session and keeps robot libraries separate',()=>{
 const view=render(<NavigationRouteLibrary {...props}/>);fireEvent.change(screen.getByLabelText('新路线名称'),{target:{value:'旧路线'}});fireEvent.click(screen.getByRole('button',{name:'保存'}));
 view.rerender(<NavigationRouteLibrary {...props} value={{...value,snapshot:{...value.snapshot!,source_epoch:6}} as NavigationResult}/>);
 expect(screen.getByText(/路线来自其他或未知定位会话/)).toBeVisible();
 view.rerender(<NavigationRouteLibrary {...props} robot="other"/>);fireEvent.mouseDown(screen.getByRole('combobox',{name:'选择路线'}));expect(screen.queryByRole('option',{name:'旧路线'})).not.toBeInTheDocument();
});
