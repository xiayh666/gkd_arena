import {afterEach, expect, test, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '../../fixtures/render';
import {SceneIdentifier} from '@/scene/SceneObjectProperties';
import type {SceneDraft} from '@/api';

afterEach(cleanup);

test('incomplete or duplicate names stay local until a valid ID is typed', () => {
  const draft: SceneDraft = {
    id:'demo', robots:['bot', 'robot-2'].map(id => ({id, template:'base', translation_m:[0,0,0], yaw_rad:0, programs:null})),
  };
  const apply = vi.fn();
  render(<SceneIdentifier draft={draft} id="bot" label="实例标识" disabled={false} apply={apply}/>);
  const input = screen.getByLabelText('实例标识');
  fireEvent.change(input, {target:{value:''}});
  expect(input).toHaveValue('');
  fireEvent.change(input, {target:{value:'robot-2'}});
  expect(input).toHaveValue('robot-2');
  expect(screen.getByText('实例标识已存在。')).toBeVisible();
  expect(apply).not.toHaveBeenCalled();
  fireEvent.change(input, {target:{value:'robot-21'}});
  expect(apply).toHaveBeenCalledExactlyOnceWith({type:'rename', id:'bot', name:'robot-21'});
  fireEvent.change(input, {target:{value:'#'}});
  fireEvent.blur(input);
  expect(input).toHaveValue('bot');
});
