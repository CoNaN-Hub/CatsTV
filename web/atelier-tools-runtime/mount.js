import { r as React, c as reactDOM } from "./runtime/assets/react-vendor-Zy2M2TkC.js";
import { WorkbenchHeader, updateHeader } from "./workbench-header.js";
import { tools } from "./tools.js";
import { attachAtelierGeneration } from "./generation.js";
import { installScriptGeneration, loadScriptModels, scriptFiles } from "./script-generation.js";

const query = new URLSearchParams(location.search);
const host = document.querySelector("#host");
const id = query.get("tool");
const manifest = Object.hasOwn(tools, id) ? tools[id] : undefined;
function setTheme(value) {
  const theme = value === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  document.body.classList.toggle("dark", theme === "dark");
  host.dataset.studioContent = theme;
  window.dispatchEvent(new Event("beeftv-theme"));
}
function listenTheme(notify) {
  window.addEventListener("beeftv-theme", notify);
  return () => window.removeEventListener("beeftv-theme", notify);
}
if (manifest) document.documentElement.dataset.tool = id;
host.classList.add("studio-main");
setTheme(query.get("theme"));

const standalone = window.parent === window;
const referrerOrigin = document.referrer ? new URL(document.referrer).origin : null;
const waiting = new Map();
let connection;
let initialSource;
let ready = false;
let startupError = false;
let latestOutputs = [];
let savingLatest = false;

function setLatestOutputs(outputs) {
  latestOutputs = outputs;
  updateHeader({ exportable: outputs.length > 0 });
}

window.addEventListener("beeftv-atelier-exportable", ({ detail }) => {
  if (id === "file-convert" && Array.isArray(detail?.outputs)) {
    setLatestOutputs(detail.outputs.filter(file => file instanceof File));
  }
});

async function saveLatest() {
  if (savingLatest || !latestOutputs.length) return;
  savingLatest = true;
  updateHeader({ saving: true });
  try {
    await request("save", { files: await filesFromOutputs(latestOutputs) });
    notify("save-result", { ok: true });
  } catch (error) {
    notify("save-result", { ok: false, error: error instanceof Error ? error.message : "无法保存结果。" });
  } finally {
    savingLatest = false;
    updateHeader({ saving: false });
  }
}
const generation = attachAtelierGeneration({
  toolId: id,
  request,
  async resolveOwnedMedia(media, entry) {
    const { m7: { assetStore } } = await import("./runtime/assets/main-Br84OTV5.js");
    await assetStore.init();
    await assetStore.saveBlobAsset(entry.id, media.blob, "file://beeftv-atelier/" + entry.id);
    const url = await assetStore.getAssetUrl(entry.id);
    return { url, _assetId: entry.id };
  },
});
globalThis.__beeftvAtelierGeneration = generation;

function notify(type, details = {}) {
  connection?.postMessage({ type, ...details });
}

async function reportLocalModelStatus(models) {
  if (id === "image-upscale" && (models.includes("realesrgan") || models.includes("flux-klein"))) {
    const response = await fetch("/atelier-tools/image-upscale", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    if (!response.ok) return;
    const status = await response.json();
    notify("local-model-status", { payload: { realesrgan: status.ready, "flux-klein": status.creativeReady } });
  }
  if (models.includes("isnet")) {
    const response = await fetch("/atelier-tools/models/imgly-1.7.0/resources.json", { method: "HEAD" });
    notify("local-model-status", { payload: { isnet: response.ok } });
  }
}

function request(action, payload = {}) {
  if (!connection) {
    return Promise.reject(new Error("请从 Cat‘s TV 打开工具。"));
  }
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(requestId);
      reject(new Error("Cat‘s TV 操作超时。"));
    }, 180_000);
    waiting.set(requestId, { resolve, reject, timer });
    try {
      notify("request", { id: requestId, action, payload });
    } catch (error) {
      clearTimeout(timer);
      waiting.delete(requestId);
      reject(error);
    }
  });
}

window.addEventListener("message", (event) => {
  if (standalone || connection || event.source !== window.parent || event.origin !== referrerOrigin) {
    return;
  }
  if (event.data?.type !== "beeftv:atelier:connect" || event.data.toolId !== id || event.ports.length !== 1) {
    return;
  }
  connection = event.ports[0];
  if (event.data.theme) setTheme(event.data.theme);
  initialSource = event.data.initialSource instanceof File ? event.data.initialSource : undefined;
  connection.addEventListener("message", ({ data }) => {
    if (data?.type === "theme") { setTheme(data.theme); return; }
    if (data?.type === "models-changed") { window.dispatchEvent(new Event("beeftv-models-changed")); return; }
    if (data?.type === "source") {
      if (!(data.file instanceof File)) {
        notify("source-unavailable");
        return;
      }
      initialSource = data.file;
      if (ready) loadInitialSource();
      return;
    }
    if (data?.type !== "response") return;
    const pending = waiting.get(data.id);
    if (!pending) return;
    waiting.delete(data.id);
    clearTimeout(pending.timer);
    if (data.ok === true) {
      pending.resolve(data.value);
    } else {
      pending.reject(new Error(String(data.error || "Cat‘s TV 操作失败。")));
    }
  });
  connection.start();
  if (Array.isArray(event.data.localModels) && event.data.localModels.length) {
    // Only probe availability. The tool loads weights when the user runs the relevant operation.
    void reportLocalModelStatus(event.data.localModels).catch(() => {});
  }
  if (startupError) notify("load-error");
  updateHeader({
    canPick: event.data.canPick, hasCanvas: event.data.hasCanvas,
    models: Boolean(event.data.localModels?.length),
  });
  window.dispatchEvent(new Event("beeftv-atelier-connected"));
  if (ready) {
    notify("ready");
    loadInitialSource();
  }
});

function back() {
  if (standalone) {
    document.title = "Returned";
  } else {
    notify("back");
  }
}

function loadInitialSource() {
  const source = initialSource;
  initialSource = undefined;
  if (!source) return;
  void importSource(source).catch(() => notify("source-unavailable"));
}

async function importSource(source) {
  if (id === "edit" && source.type.startsWith("image/")) {
    const studio = await import("./runtime/assets/StudioRoot-CM1rLxTZ.js");
    studio.a_(URL.createObjectURL(source));
    return;
  }
  const input = [...document.querySelectorAll('input[type="file"]:not([disabled])')].find((field) =>
    field.accept.split(",").map((entry) => entry.trim()).filter(Boolean).some((entry) =>
      entry.startsWith(".") ? source.name.toLowerCase().endsWith(entry.toLowerCase()) :
        entry.endsWith("/*") ? source.type.startsWith(entry.slice(0, -1)) :
          entry === source.type,
    ),
  );
  const transfer = new DataTransfer();
  transfer.items.add(source);
  if (input) {
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  const dropArea = id === "file-convert" && host.querySelector("[data-chat-file-drop-zone='file-convert']");
  if (!dropArea) {
    notify("source-unavailable");
    return;
  }
  dropArea.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
}

async function filesFromOutputs(outputs) {
  const { m7: { assetStore } } = await import("./runtime/assets/main-Br84OTV5.js");
  return Promise.all(outputs.map(async (output, index) => {
    if (output instanceof File) return output;
    if (output?.file instanceof File) return output.file;
    const assetId = output?._assetId || output?.assetId || output?.settings?._assetId;
    let blob = output instanceof Blob ? output : assetId ? await assetStore.getAssetBlob(assetId) : null;
    const url = output?.originalUrl || output?.url || output?.content || output?.settings?._blobUrl;
    if (!blob && typeof url === "string" && (url.startsWith("blob:") || url.startsWith("data:"))) {
      blob = await fetch(url).then(response => response.blob());
    }
    if (!blob || !blob.size) throw new Error("当前结果没有可发送的原始文件。");
    const name = output?.name || output?.filename || output?.fileName;
    const extension = {
      "image/gif": "gif", "image/jpeg": "jpg", "image/png": "png", "image/svg+xml": "svg",
      "image/webp": "webp", "video/mp4": "mp4", "video/webm": "webm", "model/gltf-binary": "glb",
      "application/zip": "zip", "application/pdf": "pdf", "image/vnd.adobe.photoshop": "psd",
    }[blob.type] || "bin";
    return new File([blob], name || `${id}-${index + 1}.${extension}`, { type: blob.type });
  }));
}

async function send(outputs) {
  const files = await filesFromOutputs(Array.isArray(outputs) ? outputs : [outputs]);
  // An optimized GLB is a Director model asset in Cat‘s TV.
  return request(id === "hd2d-optimize" ? "save" : "send", { files });
}

function isExportableEntry(entry) {
  if (entry?.status !== "completed") return false;
  if (entry.file instanceof File || entry._assetId || entry.assetId || entry.settings?._assetId) return true;
  const url = entry.originalUrl || entry.url || entry.content || entry.settings?._blobUrl;
  return typeof url === "string" && /^(blob:|data:)/.test(url);
}

function originalMaterialNode(asset) {
  if (!asset || typeof asset.id !== "string" || typeof asset.name !== "string" ||
      !["image", "video", "audio"].includes(asset.kind)) return null;
  const thumbnail = typeof asset.thumbnail === "string" && asset.thumbnail.length < 480_000 &&
    /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(asset.thumbnail) ? asset.thumbnail : "";
  return {
    id: "beeftv-material-" + asset.id,
    type: asset.kind === "image" ? "input-image" : "gen-" + asset.kind,
    title: asset.name,
    name: asset.name,
    content: thumbnail,
    thumbnailUrl: thumbnail,
    previewType: asset.kind,
    settings: { mediaType: asset.kind },
    _beeftvSource: { id: asset.id, kind: asset.kind, name: asset.name },
  };
}

globalThis.__beeftvAtelierReadAsset = async (assetId) => {
  const file = await request("asset", { id: assetId });
  if (!(file instanceof File) || !file.size) throw new Error("素材库没有返回可读取的原文件。");
  return file;
};

function sendScript(entries) {
  return request("send", { files: scriptFiles(entries) });
}

async function start() {
  if (!manifest) {
    host.textContent = "未找到工具。";
    return;
  }
  document.title = manifest.label + " · Cat‘s TV";
  for (const file of manifest.styles) {
    const url = "./runtime/assets/" + file;
    if (document.querySelector(`link[href="${url}"]`)) continue;
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = url;
    document.head.append(style);
  }
  for (const style of document.querySelectorAll('link[href$="/frame.css"],link[href$="/workbench-header.css"]')) {
    document.head.append(style);
  }
  if (id === "script") installScriptGeneration(request);
  // Some workspaces cache the available models during their first render.
  // Start with an empty host catalogue, even if the port is late or unavailable.
  const { m: apiManager } = await import("./runtime/assets/api.manager-DmRLoYT9.js");
  generation.installModelCatalog(apiManager, []);
  const entry = await import("./runtime/assets/" + manifest.module);
  const Workspace = id === "script" ? entry.ScriptWriterHost : entry.default;
  if (id === "edit") {
    const studio = await import("./runtime/assets/StudioRoot-CM1rLxTZ.js");
    studio.by("edit", manifest.label);
    studio.c3();
    let entered = false;
    const observer = new MutationObserver(() => {
      if (host.dataset.toolboxScreen === "edit") entered = true;
      if (entered && host.dataset.toolboxScreen === "home") {
        observer.disconnect();
        back();
      }
    });
    observer.observe(host, { attributes: true, attributeFilter: ["data-toolbox-screen"] });
  }

  function Workbench() {
    const isDark = React.useSyncExternalStore(listenTheme, () => host.dataset.studioContent === "dark");
    const [history, setHistory] = React.useState([]);
    const [apiConfigs, setApiConfigs] = React.useState([]);
    const [materialNodes, setMaterialNodes] = React.useState([]);
    const getCanvasNodes = React.useCallback(() => materialNodes, [materialNodes]);
    React.useEffect(() => {
      let mounted = true;
      const syncMaterials = async () => {
        try {
          const assets = await request("assets");
          if (mounted && Array.isArray(assets)) setMaterialNodes(assets.map(originalMaterialNode).filter(Boolean));
        } catch (error) {
          if (mounted) console.warn("无法读取 Cat‘s TV 素材目录。", error);
        }
      };
      if (connection) void syncMaterials();
      window.addEventListener("beeftv-atelier-connected", syncMaterials);
      return () => {
        mounted = false;
        window.removeEventListener("beeftv-atelier-connected", syncMaterials);
      };
    }, []);
    React.useEffect(() => {
      if (id === "file-convert") return;
      const latest = history.find(isExportableEntry);
      setLatestOutputs(latest ? [latest] : []);
    }, [history]);
    React.useEffect(() => {
      let active = true;
      let syncing = false;
      let pending = false;
      const syncModels = async () => {
        pending = true;
        if (syncing) return;
        syncing = true;
        try {
          while (active && pending) {
            pending = false;
            let models = [];
            try {
              models = id === "script" ? await loadScriptModels(request) : await generation.listModels();
            } catch (error) {
              if (active) console.warn("无法读取 Cat‘s TV 模型。", error);
            }
            if (!active || pending) continue;
            generation.installModelCatalog(apiManager, models);
            setApiConfigs(models);
          }
        } finally {
          syncing = false;
        }
      };
      if (connection) void syncModels();
      window.addEventListener("beeftv-atelier-connected", syncModels);
      window.addEventListener("beeftv-models-changed", syncModels);
      return () => {
        active = false;
        window.removeEventListener("beeftv-atelier-connected", syncModels);
        window.removeEventListener("beeftv-models-changed", syncModels);
      };
    }, []);
    const [nodes, setNodes] = React.useState([]);
    const [openedPsd, setOpenedPsd] = React.useState(null);
    React.useEffect(() => {
      if (document.querySelector("#host > *, #mount > *, body > .sw-backdrop")) {
        ready = true;
        notify("ready");
        loadInitialSource();
      } else {
        const observer = new MutationObserver(() => {
          if (!document.querySelector("#host > *, #mount > *, body > .sw-backdrop")) return;
          observer.disconnect();
          ready = true;
          notify("ready");
          loadInitialSource();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return () => observer.disconnect();
      }
    }, [openedPsd]);

    const Component = openedPsd ? openedPsd.Component : Workspace;
    const onOpenPsd = async (path) => {
      const { default: Component } = await import("./runtime/assets/" + tools["psd-ui"].module);
      setOpenedPsd({ Component, path });
    };
    const onBack = openedPsd ? () => setOpenedPsd(null) : back;
    const workspace = React.createElement(Component, {
      active: true,
      apiConfigs,
      scriptApiConfigs: apiConfigs,
      globalApiKey: "",
      isDark,
      projectId: "beeftv-tool-" + id,
      host,
      history,
      setHistory,
      setHistoryFromStorage: setHistory,
      incoming: openedPsd ? { path: openedPsd.path } : null,
      nodes,
      setNodes,
      getCanvasNodes,
      onBack,
      onClose: onBack,
      onHistoryCleared: (ids) => setHistory(history => history.filter(entry => !ids.includes(entry.id))),
      onOpenPsd,
      onSendToCanvas: id === "script" ? sendScript : send,
      onSendMediaToCanvas: send,
      onSendScriptToCanvas: sendScript,
      generate: node => generation.generate(node, { setNodes, setHistory }),
      runEditImage: generation.runEditImage,
      run: generation.run,
    });
    const title = openedPsd ? tools["psd-ui"].label : manifest.label;
    return React.createElement(React.Fragment, null, workspace,
      React.createElement(WorkbenchHeader, { key: title, title, onBack, notify, saveLatest }));
  }

  reactDOM.createRoot(document.querySelector("#mount")).render(React.createElement(Workbench));
}

start().catch(error => {
  startupError = true;
  notify("load-error");
  host.textContent = "工具加载失败。";
  console.error(error);
});
