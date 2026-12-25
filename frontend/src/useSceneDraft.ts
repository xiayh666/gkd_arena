import { useCallback, useEffect, useRef, useState } from "react";
import {
  request,
  write,
  type SceneDocument,
  type SceneDraft,
  type Workspace,
} from "./api";
import {useSceneHistory} from "./useSceneHistory";
import { useNotifications } from "./notifications";
export function useSceneDraft(onLoaded?: () => void,onLoadError?:(message:string)=>void) {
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
  const refresh = useCallback(async () => {
    const next = await request<Workspace>("project");
    setWorkspace(next);
    return next;
  }, []);
  useEffect(() => {
    let active = true;
    void request<Workspace>("project")
      .then(async (next) => {
        const doc = await request<SceneDocument>(
          "project/scenes/" + encodeURIComponent(next.loaded_scene),
        );
        if (active) {
          setWorkspace(next);
          let restored = false;
          try {
            const cached = JSON.parse(
              window.sessionStorage.getItem(
                "arena.scene.draft.v1." + next.id,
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
  }, [notify]);
  useEffect(() => {
    if (!workspace || !saved || !draft) return;
    try {
      const key = "arena.scene.draft.v1." + workspace.id;
      if (dirty)
        window.sessionStorage.setItem(key, JSON.stringify({ saved, draft }));
      else window.sessionStorage.removeItem(key);
    } catch {
      /* Browser draft recovery is optional. */
    }
  }, [workspace, saved, draft, dirty]);
  async function task(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setWorking(true);
    try {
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
          "project/scenes/" + encodeURIComponent(next.loaded_scene),
        );
        setSaved(doc);
        replaceDraft(doc.document);
      }
    });
  }
  async function open(key: string) {
    if (dirty) {
      notify("请先保存或放弃当前场景修改。", "warning");
      return;
    }
    await task(async () => {
      const ticket = ++sequence.current,
        doc = await request<SceneDocument>(
          "project/scenes/" + encodeURIComponent(key),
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
        "project/scenes/" + encodeURIComponent(saved.key),
        { revision: saved.revision || null, document: draft },
        "PUT",
      );
      setSaved(doc);
      setDraft(doc.document);
      await refresh();
      notify("场景已保存，加载后可启动。", "success");
    });
  }
  async function validate() {
    if (!saved || !draft) return;
    await task(async () => {
      await write(
        "project/scenes/" + encodeURIComponent(saved.key) + "/validate",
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
        "project/scenes/" + encodeURIComponent(saved.key) + "/load",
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
      const document=await request<SceneDocument>("project/scenes/"+encodeURIComponent(key));
      await write("project/scenes/"+encodeURIComponent(key)+"/load",{revision:document.revision});
      setSaved(document);replaceDraft(document.document);await refresh();onLoaded?.();notify("已加载保存的场景。","success");
    });
  }
  async function prepareRun() {
    if (!saved || !draft || pending.current) return false;
    let prepared = false;
    await task(async () => {
      let doc = saved;
      if (dirty) {
        doc = await write<SceneDocument>(
          "project/scenes/" + encodeURIComponent(saved.key),
          { revision: saved.revision || null, document: draft },
          "PUT",
        );
        setSaved(doc);
        setDraft(doc.document);
      }
      // The backend may have restarted since this editor last fetched its workspace.
      const current = await request<Workspace>("project");
      if (current.loaded_scene !== doc.key || current.loaded_revision !== doc.revision) {
        await write("project/scenes/" + encodeURIComponent(doc.key) + "/load", {revision:doc.revision});
        await refresh();
        onLoaded?.();
      }
      prepared = true;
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
      const source=sourceKey?await request<SceneDocument>("project/scenes/"+encodeURIComponent(sourceKey)):null;
      const document:SceneDraft=source?{...structuredClone(source.document),id}:{id,world:draft?.world??null,robots:[]};
      setSaved({key:id,revision:"",document});
      replaceDraft(document);
      created=true;
    });
    return created;
  }
  async function discard() {
    if (!saved || !workspace) return;
    await task(async () => {
      const key = saved.revision ? saved.key : workspace.loaded_scene;
      const doc = await request<SceneDocument>(
        "project/scenes/" + encodeURIComponent(key),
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
    prepareRun,
    loadScene,
    create,
    discard,
    applied:
      !!saved &&
      !!saved.revision &&
      workspace?.loaded_scene === saved.key &&
      workspace.loaded_revision === saved.revision,
  };
}
