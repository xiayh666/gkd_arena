import {expect, test} from 'vitest';
import {render, screen} from '../../fixtures/render';
import SceneConsole from '@/scene/SceneConsole';

test('real output replaces the empty state and retains ANSI severity colors', () => {
  const {rerender} = render(<SceneConsole issues={[]} offline={false}/>);
  expect(screen.getByText('空空如也~')).toBeVisible();
  rerender(<SceneConsole issues={[]} offline={false} logs={[
    {id:1,robot:'infantry-1',stream:'stdout',text:'\x1b[31mNoForce\x1b[0m'},
  ]}/>);
  expect(screen.queryByText('空空如也~')).toBeNull();
  expect(screen.getByRole('log')).toHaveTextContent('[stdout · infantry-1] NoForce');
  expect(screen.getByText('NoForce')).toHaveStyle({color:'#b3261e'});
});
