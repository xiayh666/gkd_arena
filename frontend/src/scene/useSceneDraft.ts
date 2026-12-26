import { useCallback, useEffect, useRef, useState } from "react";
import {
  request,
  write,
  type SceneDocument,
  type SceneDraft,
  type Workspace,
} from "../api";
import {useSceneHistory} from "./useSceneHistory";
import { useNotifications } from "../ui/notifications";
import { offlineEditor } from "../simulation/engine";

function draftKey(project:Workspace) {
  const key = 'arena.scene.draft.v1.'+project.id;
  if (!offlineEditor) return key;
  return key+'.offline.'+project.templates.map(t=>[t.key,t.model_revision,...t.programs].join(':')).sort().join('/');
}
export function useSceneDraft(onLoaded?: () => void,onLoadError?:(message:string)=>void,projectId?:string, scoped=false) {
  const project = scoped && projectId ? "projects/" + encodeURIComponent(projectId) : "project";
  const scenes = project + "/scenes/";
  const errorCallback=useRef(onLoadError);errorCallback.current=onLoadError;
  const [workspace, setWorkspace] = useState<Workspace | null>(null),
    [saved, setSaved] = useState<SceneDocument | null>(null),
    [working, setWorking] = useState(false);
  const {draft,setDraft,replaceDraft,undo,redo,canUndo,canRedo}=useSceneHistory();
  const notify = useNotifications(),
    sequence = useRef(0),
    pending = useRef(false);
  const dirty =
    !!draft &&
    (!saved?.revision ||
      JSON.stringify(draft) !== JSON.stringify(saved.document));
  const checkProject = useCallback(async () => {
    const current = await request<Workspace>(project);
    if (projectId && current.id !== projectId)
      throw Error('运行环境已经切换到 '+current.id+'，请返回项目列表刷新。当前草稿保留在本机。');
    return current;
  },[projectId, project]);
  // Recheck at admission time. A different browser can replace a shared
  // scene without changing the display name or the robot instance ids.
  const checkRuntime = async () => {
    const current = await checkProject();
    if (!workspace || current.loaded_scene!==workspace.loaded_scene ||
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
  useEffect(() => {
    let active = true;
    void checkProject()
      .then(async (next) => {
        let selected = next.loaded_scene;
        // The simulation belongs to this tab. Reload the selected document
        // without restoring commands or changing the server's active project.
        if (scoped || offlineEditor) {
          try {
            const last = window.sessionStorage.getItem(draftKey(next)+'.scene');
            if (last && next.scenes.some(scene=>scene.key===last)) selected = last;
          } catch { /* Storage may be disabled. */ }
        }
        const doc = await request<SceneDocument>(
          scenes + encodeURIComponent(selected),
        );
        if (active) {
          setWorkspace(next);
          let restored = false;
          try {
            const cached = JSON.parse(
              window.sessionStorage.getItem(
                draftKey(next),
              ) || "null",
            );
            if (cached?.saved?.key && cached?.draft?.robots) {
              setSaved(cached.saved);
              replaceDraft({...cached.draft, world: cached.draft.world === undefined ? doc.document.world : cached.draft.world});
              restored = true;
            }
          } catch {
            /* Ignore corrupt browser drafts. */
          }
          if (!restored) {
            setSaved(doc);
            replaceDraft(doc.document);
          }
        }
      })
      .catch((e) => {
        if (active){notify("项目加载失败：" + e.message, "error");errorCallback.current?.(e.message);}
      });
    return () => {
      active = false;
      sequence.current++;
    };
  }, [notify,checkProject,scenes,scoped]);
  useEffect(() => {
    if (!workspace || !saved || !draft) return;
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
      if(verify&&workspace) await checkProject();
      await action();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally {
      pending.current = false;
      setWorking(false);
    }
  }
  async function retry() {
    await task(async () => {
      const next = await refresh();
      if (!saved) {
        const doc = await request<SceneDocument>(
          scenes + encodeURIComponent(next.loaded_scene),
        );
        setSaved(doc);
        replaceDraft(doc.document);
      }
    },false);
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
    if (!workspace) return false;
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
    if(!offlineEditor||!workspace||pending.current||dirty)return false;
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
    if (!saved || !workspace) return;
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
