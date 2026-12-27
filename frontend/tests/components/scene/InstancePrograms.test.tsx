import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import InstancePrograms from '@/scene/InstancePrograms';
import {sceneObjects} from '@/scene/scene-objects';
import type {RunActions} from '@/scene/SceneRuntime';
import {infantryScene} from '../../fixtures/simulation';

afterEach(cleanup);

function fixture() {
  const {editor, catalog} = infantryScene('practice', ['roboctrl','observer']);
  const run:RunActions = {
    online:true, disabled:false, response:vi.fn(), operate:vi.fn(), checkRuntime:vi.fn(),
    scene:{id:'practice', phase:'running', competition_enabled:false, physics_running:true, robots:[{
      instance_id:'infantry-1', definition_id:'infantry', phase:'running', environment_running:true, devices_ready:true,
      programs:[{id:'roboctrl', phase:'running', restart_count:0, error:null},
        {id:'observer', phase:'stopped', restart_count:0, error:null}],
    }]},
  };
  const target = sceneObjects({...editor, catalog, live:run.scene, applied:true, dirty:false}).robots[0];
  return {target, run, apply:vi.fn(), disabled:false};
}

test('a single row per program switches between inherited and explicit startup selection', () => {
  const props = fixture();
  const {rerender} = render(<InstancePrograms {...props}/>);
  const all = screen.getByRole('button',{name:'使用定义中的全部程序'});
  expect(all).toHaveAttribute('aria-pressed','true');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'自选启动程序'}));
  expect(props.apply).toHaveBeenCalledWith({type:'programs', id:'infantry-1', all:false});
  props.target.instance.programs = ['roboctrl'];
  rerender(<InstancePrograms {...props}/>);
  expect(screen.getByRole('checkbox',{name:'roboctrl'})).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox',{name:'observer'}));
  expect(props.apply).toHaveBeenCalledWith({type:'program', id:'infantry-1', program:'observer', enabled:true});
  fireEvent.click(all);
  expect(props.apply).toHaveBeenCalledWith({type:'programs', id:'infantry-1', all:true});
});

test('locking scene edits leaves live controls available until pause or disconnect', () => {
  const props = fixture();
  props.target.instance.programs = ['roboctrl'];
  const {rerender} = render(<InstancePrograms {...props} disabled/>);
  expect(screen.getByRole('checkbox',{name:'observer'})).toBeDisabled();
  expect(screen.getByRole('button',{name:'使用定义中的全部程序'})).toBeDisabled();
  for (const [program, action, label] of [['roboctrl','stop','停止'],['roboctrl','restart','重启'],['observer','start','启动']]) {
    const name = 'infantry-1 的 '+program+' 程序 '+label;
    fireEvent.click(screen.getByRole('button',{name}));
    expect(props.run.operate).toHaveBeenLastCalledWith('robots/infantry-1/programs/'+program+'/'+action, name);
  }
  expect(screen.getByRole('button',{name:/observer 程序 重启/})).toBeDisabled();
  props.run.scene.physics_running = false;
  rerender(<InstancePrograms {...props} disabled/>);
  expect(screen.getByRole('button',{name:/roboctrl 程序 停止/})).toBeDisabled();
  props.run.scene.physics_running = true;
  Object.assign(props.run.scene.robots[0].programs[0], {phase:'failed', error:'进程异常'});
  rerender(<InstancePrograms {...props} disabled/>);
  expect(screen.getByText('进程异常')).toBeVisible();
  rerender(<InstancePrograms {...props} run={{...props.run, online:false}} disabled/>);
  expect(screen.queryByText('进程异常')).toBeNull();
  expect(screen.getByRole('button',{name:/roboctrl 程序 启动/})).toBeDisabled();
});
