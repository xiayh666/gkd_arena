import * as Effect from 'effect/Effect';
import {expect, test, vi} from 'vitest';
import {assets, packs} from '@/accounts/library';
import {ResourceLink, connectionFor} from '@/downloads/connection';
import {ResourcePeer} from '@/downloads/peer';

const pack = {
  id:'motor', name:'电机', series:'motor', version:'1', size:42, file_count:1,
  category:'设备', icon:'', description:'',
  files_url:'/api/v1/resources/motor/files?revision=r1',
  download_url:'/api/v1/resources/motor/download?revision=r1',
};
const file = {
  name:'文件', filename:'外观 + 1.glb', format:'GLB', size:42, group:'外观',
  sha256:'a'.repeat(64),
  download_url:'/api/v1/resources/motor/files/%E5%A4%96%E8%A7%82%20+%201.glb?revision=r1',
};
const page = {revision:'r1', total:1, offset:0, limit:20, facets:{formats:[]}};
const root = '/api/library/resources?revision=r1&limit=20';
const detail = '/api/library/resources/motor/files?revision=r1&limit=20';

function execute<A, E>(task: Effect.Effect<A, E, ResourceLink>, reply: unknown) {
  const json = vi.fn(() => Effect.succeed(reply));
  return Effect.runPromise(Effect.provideService(task, ResourceLink, {...connectionFor(new ResourcePeer()), json}));
}

test('catalog admits percent-escaped names and Go PathEscape preserves literal plus signs', async () => {
  await expect(execute(assets(detail), {...page, items:[file]})).resolves.toMatchObject({items:[file]});
  await expect(execute(packs(root), {...page, items:[pack]})).resolves.toMatchObject({items:[pack]});
});

test('an empty installation can display the store with no revision', async () => {
  await expect(execute(packs('/api/library/resources?limit=20'), {...page, items:[], revision:'', total:0}))
    .resolves.toMatchObject({items:[], total:0});
});

test('a page cannot switch the selected package, revision or offset', async () => {
  const original = {...page, items:[pack]};
  for (const invalid of [
    {...original, revision:'r2'}, {...original, offset:20}, {...original, total:2},
    {...original, items:[{...pack, download_url:pack.download_url.replace('r1', 'r2')}]},
  ]) await expect(execute(packs(root), invalid)).rejects.toMatchObject({_tag:'InvalidResponse'});
  for (const download_url of [
    file.download_url.replace('/motor/', '/other/'), file.download_url.replace('r1', 'r2'),
    file.download_url.replace('1.glb', '2.glb'), file.download_url.replace('%20', '%zz'),
  ]) await expect(execute(assets(detail), {...page, items:[{...file, download_url}]}))
    .rejects.toMatchObject({_tag:'InvalidResponse'});
});
