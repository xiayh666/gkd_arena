import {StrictMode} from 'react';
import {act,renderHook} from '@testing-library/react';
import {expect,test} from 'vitest';
import {useSceneHistory} from '@/scene/useSceneHistory';
test('scene edits undo and redo safely under StrictMode; a new edit drops redo',()=>{
 const {result}=renderHook(()=>useSceneHistory(),{wrapper:StrictMode});
 act(()=>result.current.replaceDraft({id:'a',robots:[]}));
 act(()=>result.current.setDraft(d=>d?{...d,id:'b'}:d));
 expect(result.current.canUndo).toBe(true);
 act(()=>result.current.undo());expect(result.current.draft?.id).toBe('a');expect(result.current.canRedo).toBe(true);
 act(()=>result.current.redo());expect(result.current.draft?.id).toBe('b');
 act(()=>result.current.undo());act(()=>result.current.setDraft(d=>d?{...d,id:'c'}:d));expect(result.current.canRedo).toBe(false);
 act(()=>result.current.replaceDraft({id:'new-scene',robots:[]}));expect(result.current.canUndo).toBe(false);
});
