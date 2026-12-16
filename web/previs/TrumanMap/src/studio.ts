import { compile } from "./studioCompile";
import type { DirectorPlan } from "./compileDirectorPlan";
import { createApp, h, nextTick, ref, shallowRef, type App } from "vue";
import "element-plus/dist/index.css";
import "element-plus/theme-chalk/dark/css-vars.css";
import SceneStudio from "./sceneStudio.vue";
import "./local.css";
import { createSceneDocument, type SceneAsset, type SceneDocument } from "./sceneDocument";
import { parseSceneDocument } from "./sceneValidation";
import { loadModel as nativeLoadModel } from "./storage";
import { downloadAsset, validateModel } from "./assetLibrary";
import { filmFormats, type FilmFormat } from "./cameraDocument";
import type { CanvasExportBundle, ExportItem } from "./exportBundle";
import { matchSetTemplate } from "./setTemplates";
import stages from "../../scene-designer/references/stages.json";

type Host = {
  projectTitle?: string;
  upstreamText?: string;
  prepareAsset(asset: SceneAsset, signal: AbortSignal): Promise<SceneAsset>;
  loadModel(asset: SceneAsset): Promise<ArrayBuffer>;
  importModel(file: File, signal: AbortSignal): Promise<SceneAsset>;
  exportCanvas: {
    check(needs: { image: boolean; video: boolean }): void;
    deliver(bundle: CanvasExportBundle, signal: AbortSignal, onNode?: () => void): Promise<number>;
  };
  beforeExport?(document: SceneDocument): void | Promise<void>;
  onSave(document: SceneDocument): void | Promise<void>;
  onClose(): void;
};

let app: App | undefined;
let host: Host | undefined;
const editor = shallowRef<InstanceType<typeof SceneStudio>>();
const scene = shallowRef<SceneDocument>(createSceneDocument());
const saving = ref(false), status = ref(""), error = ref("");
const serialize = (doc: SceneDocument) => parseSceneDocument(JSON.parse(JSON.stringify(doc)));
const bytesHere = (value: ArrayBuffer) => value instanceof ArrayBuffer ? value : new Uint8Array(new Uint8Array(value)).buffer;

function dispose() {
  app?.unmount();
  app = undefined;
  editor.value = undefined;
  host = undefined;
}

async function ready() {
  const instance = editor.value;
  if (!instance) throw new Error("请先打开白模预演");
  await instance.hostReady();
  if (instance !== editor.value) throw new Error("白模工程已切换");
  return instance;
}

async function snapshot() {
  const instance = await ready();
  instance.flushView();
  await nextTick();
  return serialize(instance.authoredDocument());
}

async function open(document: unknown, callbacks: Host) {
  const initial = document ? parseSceneDocument(document) : createSceneDocument();
  dispose();
  host = callbacks;
  scene.value = initial;
  saving.value = false;
  status.value = error.value = "";
  const session = createApp({
    render: () => h(SceneStudio, {
      ref: editor,
      modelValue: scene.value,
      // Only explicit edits belong in durable revisions. The simulation's current
      // hour, playhead and actor poses must not overwrite the initial placement.
      canSnapshotRuntime: () => false,
      "onUpdate:modelValue": (doc: SceneDocument) => { scene.value = doc; status.value = ""; },
      projectTitle: callbacks.projectTitle, upstreamText: callbacks.upstreamText,
      prepareAsset: callbacks.prepareAsset, importModel: callbacks.importModel,
      loadModel: async (asset: SceneAsset) => bytesHere(await callbacks.loadModel(asset)),
      beforeCanvasExport: async (doc: SceneDocument) => {
        await (callbacks.beforeExport ?? callbacks.onSave)(serialize(editor.value?.authoredDocument(doc) ?? doc));
      },
      exportCanvas: callbacks.exportCanvas, onClose: callbacks.onClose,
      saving: saving.value, error: error.value, statusMessage: status.value,
      onSave: async () => {
        if (saving.value) return;
        saving.value = true;
        error.value = "";
        try {
          await callbacks.onSave(serialize(editor.value?.authoredDocument() ?? scene.value));
          if (app === session) status.value = "已保存";
        } catch (e) {
          if (app === session) error.value = String(e);
        } finally {
          if (app === session) saving.value = false;
        }
      },
    }),
  });
  app = session;
  session.mount("#app");
  await nextTick();
  await ready();
}

async function local(script: string, format: FilmFormat, duration?: number) {
  if (!host || !script.trim() || !Object.hasOwn(filmFormats, format)) throw new Error("请先打开编辑器，选择画幅并填写剧本");
  await open({ ...createSceneDocument(), film: { format } }, host);
  await (await ready()).previsFromScript(script);
  const document = await snapshot();
  const notes = [(await ready()).hostStatus().notice].filter((s): s is string => !!s);
  if (!document.cameras?.length) throw new Error(notes.join("、") || "未能拆分镜头，请提供场景或角色对白");
  if (duration) notes.push("本地按对白节奏安排时长，实际切点以时间轴为准。");
  const current = (await ready()).hostPlan();
  return { document, notes: notes.concat(current.notes), plan:current.plan };
}

const studio = {
  get live(){
    if(!editor.value) throw new Error("请先打开白模工程");
    return editor.value.live;
  },
  open, snapshot, local, dispose, compile,
  async sample(plan?: DirectorPlan, signal?: AbortSignal) {
    return (await ready()).hostSample(plan, signal);
  },
  nativeLoadModel, downloadAsset,
  validateModel: (content: ArrayBuffer) => validateModel(bytesHere(content)),
  stages(script: string) {
    const template = matchSetTemplate(script);
    const candidates: typeof stages = template ? [{ id: template.id, label: template.name, props: [], marks: [] }] : [];
    if (/车站|站台|火车|铁路|候车|train station/i.test(script)) {
      candidates.unshift(...stages.filter(stage => stage.id === "station" && stage.id !== template?.id));
    }
    return candidates;
  },
  async seek(shot: number, frame?: number) {
    const instance = await ready();
    await instance.runHostEvent("editorPlayback", { action: "pause" });
    await instance.runHostEvent("editorPlayback", { action: "seek", ...(frame === undefined ? { shot } : { seconds: frame / 24 }) });
  },
  async export(items: ExportItem[], longEdge: 1280 | 1920 = 1280, signal?: AbortSignal) {
    const instance = await ready();
    signal?.throwIfAborted();
    const abort = () => instance.cancelExport();
    signal?.addEventListener("abort", abort, { once:true });
    try {
      return await instance.runHostEvent("editorExport", { items, longEdge, to: "canvas" });
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  },
};
Object.assign(window, { catstvStudio: studio });
window.addEventListener("pagehide", dispose, { once: true });
