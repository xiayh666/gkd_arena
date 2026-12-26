import {expect, test} from 'vitest';
import {historyOf, revise} from '@/scene/history';

test('edits are pure, bounded and invalidate redo only on a real change', () => {
  const first = historyOf({id:'a',robots:[]});
  const next = revise(first, {type:'edit',value:d => d ? {...d,id:'b'} : d});
  expect(first.present?.id).toBe('a');
  const undone = revise(next, {type:'undo'});
  expect(undone.present?.id).toBe('a');
  expect(revise(undone, {type:'edit', value:{id:'a',robots:[]}})).toBe(undone);
  expect(revise(undone, {type:'redo'}).present?.id).toBe('b');
  let branch = revise(undone, {type:'edit', value:{id:'c',robots:[]}});
  expect(branch.future).toEqual([]);
  for (let i = 0; i < 60; i++) branch = revise(branch, {type:'edit',value:{id:String(i),robots:[]}});
  expect(branch.past).toHaveLength(50);
  expect(branch.past[0].id).toBe('9');
  expect(historyOf({id:'new',robots:[]}).past).toEqual([]);
});
