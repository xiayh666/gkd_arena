import {expect, test} from 'vitest';
import {findSettings, settingPath} from '@/settings/search';

const workspace = {workspace:true, storage:true, library:true, server:false};
const search = (term:string, grants = workspace) => findSettings(term, grants).map(settingPath);

test('settings results deep-link to the corresponding resource tab', () => {
  expect(search('下载中心')).toEqual(['/settings/resources?tab=local']);
  expect(search('资源库')).toEqual(['/settings/resources?tab=library']);
  expect(search('日志 WARN')).toEqual(['/settings/console']);
  expect(search('缓存')).toEqual(['/settings']);
  expect(search('仿真主机')).toEqual([]);
});

test('search exposes only the controls available to the signed-in user or local installer', () => {
  const viewer = {...workspace, workspace:false, storage:false};
  expect(search('资源', viewer)).toEqual(['/settings/resources?tab=library']);
  expect(search('日志', viewer)).toEqual([]);
  expect(search('存储', viewer)).toEqual([]);
  expect(search('资源', {...workspace, library:false, server:true}))
    .toEqual(['/settings/resources?tab=local', '/settings/resources?target=server']);
  expect(search('本机', {...viewer, storage:true})).toEqual(['/settings/resources?tab=local']);
});
