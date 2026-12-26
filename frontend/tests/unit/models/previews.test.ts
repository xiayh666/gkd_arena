import {expect, test, vi} from 'vitest';
import {PreviewFrames, previewLayer} from '@/models/previews';
import {startApplication} from '../../fixtures/application';

test('preview images are private to one workspace and a late camera frame cannot restore them after logout', async () => {
  const a = await startApplication(previewLayer);
  const b = await startApplication(previewLayer);
  const frame = {image:'png', model:'model', crop:{x:0,y:0,size:1}, width:2, height:2};
  const changed = vi.fn();
  const frames = a.app.read(PreviewFrames);
  try {
    const unsubscribe = frames.subscribe('robot', changed);
    frames.publish('device', frame);
    expect(changed).not.toHaveBeenCalled();
    frames.publish('robot', frame);
    expect(changed).toHaveBeenCalledOnce();
    expect(frames.get('robot')).toBe(frame);
    expect(b.app.read(PreviewFrames).get('robot')).toBeUndefined();
    unsubscribe();
    frames.publish('robot', frame);
    expect(changed).toHaveBeenCalledOnce();
    frames.subscribe('robot', changed);
  } finally { await Promise.all([a.close(), b.close()]); }
  expect(frames.get('robot')).toBeUndefined();
  frames.publish('robot', frame);
  expect(frames.get('robot')).toBeUndefined();
  expect(changed).toHaveBeenCalledOnce();
});
