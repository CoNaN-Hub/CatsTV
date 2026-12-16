import { downloadAsset, validateModel } from "./assetLibrary";
import { resolveAssetModel } from "./assetModelResolver";
import { renderModel } from "./modelGeometry";
import type { SceneAsset, SceneDocument } from "./sceneDocument";
import { parseSceneDocument } from "./sceneValidation";

// 工程按宿主提供的 key 分开保存。模型按内容寻址，打开别的工程不会改写旧工程的模型。
const modelLimit = 50 * 1024 * 1024;
const bundleFormat = "trumanMap/1";

async function access(key: string, value?: string | ArrayBuffer): Promise<unknown> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("trumanMap.local", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const transaction = db.transaction("files", value === undefined ? "readonly" : "readwrite");
      const files = transaction.objectStore("files");
      const request = value === undefined ? files.get(key) : files.put(value, key);
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("本地存储操作中断"));
    });
  } finally {
    db.close();
  }
}

export async function saveScene(scene: SceneDocument, key = "current"): Promise<void> {
  await access(`scenes/${key}.json`, JSON.stringify(parseSceneDocument(scene)));
}

export async function loadScene(key = "current"): Promise<SceneDocument | undefined> {
  const saved = await access(`scenes/${key}.json`);
  return typeof saved === "string" ? parseSceneDocument(JSON.parse(saved)) : undefined;
}

function checkMetadata(asset: SceneAsset, size: number, hash: string) {
  if ((asset.bytes !== undefined && asset.bytes !== size) ||
      (asset.sha256 && hash !== asset.sha256) || (asset.kiln && hash !== asset.kiln.glbSha256)) {
    throw new Error(`「${asset.name}」模型与工程记录不一致`);
  }
}

async function verify(bytes: ArrayBuffer, asset: SceneAsset) {
  validateModel(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  checkMetadata(asset, bytes.byteLength, hash);
  return hash;
}

async function storeModel(asset: SceneAsset, bytes: ArrayBuffer, signal?: AbortSignal) {
  const sha256 = await verify(bytes, asset);
  const path = `assets/${sha256}.glb`;
  signal?.throwIfAborted();
  await access(path, bytes);
  signal?.throwIfAborted();
  const { url, ...metadata } = asset;
  return { ...metadata, path, sha256, bytes: bytes.byteLength };
}

export async function loadModel(asset: SceneAsset): Promise<ArrayBuffer> {
  if (asset.path) {
    const bytes = await access(asset.path);
    if (!(bytes instanceof ArrayBuffer)) throw new Error(`找不到「${asset.name}」的 GLB，请打开带模型的工程文件`);
    await verify(bytes, asset);
    return bytes;
  }
  const model = resolveAssetModel(asset);
  return model ? (await renderModel(model)).arrayBuffer() : downloadAsset(asset);
}

export async function prepareAsset(asset: SceneAsset, signal: AbortSignal): Promise<SceneAsset> {
  signal.throwIfAborted();
  // 视口原生支持模型定义、配方和蓝图，保留参数以便工程独立流转和几何复用。
  if (!asset.url) return { ...asset };
  return storeModel(asset, await downloadAsset(asset, signal), signal);
}

export async function importModel(file: File, signal: AbortSignal): Promise<SceneAsset> {
  signal.throwIfAborted();
  if (!/\.glb$/i.test(file.name) || file.size > modelLimit) throw new Error("请选择不超过 50 MB 的自包含 GLB 模型");
  const name = file.name.slice(0, -4).slice(0, 160) || "模型";
  return storeModel({ id: crypto.randomUUID(), name, category: "本地", kind: "model" }, await file.arrayBuffer(), signal);
}

function encode(bytes: ArrayBuffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]!);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes]));
  });
}

function decode(encoded: unknown, name: string): ArrayBuffer {
  if (typeof encoded !== "string" || encoded.length > Math.ceil(modelLimit / 3) * 4) {
    throw new Error(`「${name}」的模型缺失或超过 50 MB`);
  }
  const raw = atob(encoded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

// 纯白模直接导出上游 scene.json。含 GLB 时才增加外层封装，重复引用的模型只附一份。
export async function exportProject(document: SceneDocument): Promise<Blob> {
  const scene = parseSceneDocument(document);
  const models: Record<string, string> = {};
  for (const { asset } of scene.objects) {
    if (asset.path && !models[asset.path]) models[asset.path] = await encode(await loadModel(asset));
  }
  const data = Object.keys(models).length ? { format: bundleFormat, scene, models } : scene;
  return new Blob([JSON.stringify(data)], { type: "application/json" });
}

export async function importProject(file: File): Promise<SceneDocument> {
  const data = JSON.parse(await file.text());
  const bundled = data?.format === bundleFormat;
  const scene = parseSceneDocument(bundled ? data.scene : data);
  const restored = new Map<string, Awaited<ReturnType<typeof storeModel>>>();
  for (const { asset } of scene.objects) {
    const path = asset.path;
    if (!path) continue;
    if (!bundled) {
      // Toonflow 的独立 scene.json 可能只带模型配方，缺少原工作区的烘焙文件。
      if (asset.model || asset.recipe || asset.blueprint) delete asset.path;
      else await loadModel(asset);
      continue;
    }
    let stored = restored.get(path);
    if (!stored) {
      stored = await storeModel(asset, decode(data.models?.[path], asset.name));
      restored.set(path, stored);
    }
    checkMetadata(asset, stored.bytes, stored.sha256);
    asset.path = stored.path;
    asset.sha256 = stored.sha256;
    asset.bytes = stored.bytes;
  }
  return scene;
}
