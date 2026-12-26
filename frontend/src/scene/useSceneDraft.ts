import { useCallback, useEffect, useRef, useState } from "react";
import {
  request,
  write,
  type SceneDocument,
  type SceneDraft,
} from "../api";
import {useSceneHistory} from "./useSceneHistory";
import { useNotifications } from "../ui/notifications";
import { offlineEditor } from "../simulation/engine";
import {draftKey, projectPath, readWorkspace, type SceneSource} from './scene-source';

export function useSceneDraft(initial: SceneSource, onLoaded?: () => void) {
  const {scoped, workspace:{id:projectId}} = initial;
  const scenes = projectPath(projectId, scoped) + "/scenes/";
  const [workspace, setWorkspace] = useState(initial.workspace),
    [saved, setSaved] = useState(initial.saved),
    [working, setWorking] = useState(false);
  const {draft,setDraft,replaceDraft,undo,redo,canUndo,canRedo}=useSceneHistory(initial.draft);
  const notify = useNotifications(),
    sequence = useRef(0),
    pending = useRef(false);
  const dirty =
    !!draft &&
    (!saved?.revision ||
      JSON.stringify(draft) !== JSON.stringify(saved.document));
  const checkProject = useCallback(() => readWorkspace(projectId, scoped), [projectId, scoped]);
  // Recheck at admission time. A different browser can replace a shared
  // scene without changing the display name or the robot instance ids.
  const checkRuntime = async () => {
    const current = await checkProject();
    if (current.loaded_scene!==workspace.loaded_scene ||
      current.loaded_revision!==workspace.loaded_revision) {
      setWorkspace(current);
      onLoaded?.();
      throw Error('运行场景已变更，请核对加载版本后再操作。');
    }
  };
  const refresh = useCallback(async () => {
    const next = await checkProject();
    setWorkspace(next);
    return next;
  }, [checkProject]);
  useEffect(() => () => { sequence.current++; }, []);
  useEffect(() => {
    if (!draft) return;
    try {
      const key = draftKey(workspace);
      if ((scoped || offlineEditor) && saved.revision)
        window.sessionStorage.setItem(key+'.scene',saved.key);
      if (dirty)
        window.sessionStorage.setItem(key, JSON.stringify({ saved, draft }));
      else window.sessionStorage.removeItem(key);
    } catch {
      /* Browser draft recovery is optional. */
    }
  }, [workspace, saved, draft, dirty, scoped]);
  async function task(action: () => Promise<void>, verify=true) {
    if (pending.current) return;
    pending.current = true;
    setWorking(true);
    try {
      if(verify) await checkProject();
      await action();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally {
      pending.current = false;
      setWorking(false);
    }
  }
  async function retry() {
    await task(async () => { await refresh(); }, false);
  }
  async function open(key: string) {
    if (dirty) {
      notify("请先保存或放弃当前场景修改。", "warning");
      return;
    }
    await task(async () => {
      const ticket = ++sequence.current,
        doc = await request<SceneDocument>(
          scenes + encodeURIComponent(key),
        );
      if (ticket === sequence.current) {
        setSaved(doc);
        replaceDraft(doc.document);
      }
    });
  }
  async function save() {
    if (!saved || !draft) return;
    await task(async () => {
      const doc = await write<SceneDocument>(
        scenes + encodeURIComponent(saved.key),
        { revision: saved.revision || null, document: draft },
        "PUT",
      );
      setSaved(doc);
      setDraft(doc.document);
      await refresh();
      notify(offlineEditor ? "场景已保存在此浏览器。" : scoped ? "场景已保存。" : "场景已保存，加载后可启动。", "success");
    });
  }
  async function validate() {
    if (!saved || !draft) return;
    await task(async () => {
      await write(
        scenes + encodeURIComponent(saved.key) + "/validate",
        draft,
      );
      notify("场景校验通过。", "success");
    });
  }
  async function load() {
    if (!saved || dirty) {
      notify("请先保存场景。", "warning");
      return;
    }
    await task(async () => {
      await write(
        scenes + encodeURIComponent(saved.key) + "/load",
        {revision:saved.revision},
      );
      await refresh();
      onLoaded?.();
      notify("已加载保存的场景。", "success");
    });
  }
  async function loadScene(key:string){
    if(dirty){notify("请先保存或放弃当前场景修改。","warning");return;}
    await task(async()=>{
      const document=await request<SceneDocument>(scenes+encodeURIComponent(key));
      await write(scenes+encodeURIComponent(key)+"/load",{revision:document.revision});
      setSaved(document);replaceDraft(document.document);await refresh();onLoaded?.();notify("已加载保存的场景。","success");
    });
  }
  async function prepareDocument() {
    if (!saved || !draft || pending.current) return;
    let prepared: SceneDocument | undefined;
    await task(async () => {
      let doc = saved;
      if (dirty) {
        doc = await write<SceneDocument>(
          scenes + encodeURIComponent(saved.key),
          { revision: saved.revision || null, document: draft },
          "PUT",
        );
        setSaved(doc);
        setDraft(doc.document);
      }
      if (scoped) {
        const latest = await request<SceneDocument>(scenes + encodeURIComponent(doc.key));
        if (latest.revision !== doc.revision) throw Error("场景已更新，请刷新后再启动仿真。");
        prepared = latest;
        return;
      }
      // The backend may have restarted since this editor last fetched its workspace.
      const current = await checkProject();
      if (current.loaded_scene !== doc.key || current.loaded_revision !== doc.revision) {
        await write(scenes + encodeURIComponent(doc.key) + "/load", {revision:doc.revision});
        await refresh();
        onLoaded?.();
      }
      prepared = doc;
    });
    return prepared;
  }
  async function create(id: string, sourceKey?:string|null) {
    if(pending.current)return false;
    if (dirty) {
      notify("请先保存或放弃当前场景修改。", "warning");
      return false;
    }
    if (
      !/^[A-Za-z0-9_-]{1,64}$/.test(id) ||
      workspace.scenes.some((s) => s.key === id)
    ) {
      notify("场景标识需唯一，只能包含字母、数字、短横线和下划线。", "warning");
      return false;
    }
    let created=false;
    await task(async()=>{
      const source=sourceKey?await request<SceneDocument>(scenes+encodeURIComponent(sourceKey)):null;
      const document:SceneDraft=source?{...structuredClone(source.document),id}:{id,world:draft?.world??null,robots:[]};
      setSaved({key:id,revision:"",document});
      replaceDraft(document);
      created=true;
    });
    return created;
  }
  async function importScene(file:File) {
    if(!offlineEditor||pending.current||dirty)return false;
    let created=false;
    await task(async()=>{
      if(file.size>2*1024*1024)throw Error('场景文件需小于 2 MB。');
      let scene;
      try {scene=JSON.parse(await file.text());}
      catch {throw Error('无法读取场景 JSON 文件。');}
      if(scene?.format!=='arena.scene.v1'||!scene.document)throw Error('请选择从 Arena 导出的场景文件。');
      const input:SceneDraft=scene.document;
      // Resolve only templates and worlds bundled in this edition, before
      // any imported value can reach the renderer or the scene history.
      await write(scenes+'import/validate',input);
      const known=new Set(workspace.scenes.flatMap(s=>[s.key,s.id]));
      let id=input.id;
      for(let n=2;known.has(id);n++){
        const suffix='-'+n;
        id=input.id.slice(0,64-suffix.length)+suffix;
      }
      const document={...input,id};
      setSaved({key:id,revision:"",document});
      replaceDraft(document);
      created=true;
      notify('已导入 '+id+'，保存后会加入场景列表。','success');
    });
    return created;
  }
  function exportScene(){
    if(!draft)return;
    const blob=new Blob([JSON.stringify({format:'arena.scene.v1',document:draft},null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob);
    const anchor=document.createElement('a');
    anchor.href=url;
    anchor.download=draft.id+'.arena.json';
    anchor.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function discard() {
    await task(async () => {
      const key = saved.revision ? saved.key : workspace.loaded_scene;
      const doc = await request<SceneDocument>(
        scenes + encodeURIComponent(key),
      );
      setSaved(doc);
      replaceDraft(doc.document);
      await refresh();
      notify("已放弃未保存修改，并读取最新保存版本。");
    });
  }
  return {
    workspace,
    retry,
    saved,
    draft,
    setDraft,
    undo,redo,canUndo,canRedo,
    dirty,
    working,
    open,
    save,
    validate,
    load,
    prepareDocument,
    prepareRun: async () => !!await prepareDocument(),
    checkRuntime,
    loadScene,
    create,
    importScene,exportScene,
    discard,
    applied:
      !!saved &&
      !!saved.revision &&
      workspace?.loaded_scene === saved.key &&
      workspace.loaded_revision === saved.revision,
  };
}
