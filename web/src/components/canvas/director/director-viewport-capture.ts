import { Color, MeshBasicMaterial, MeshDepthMaterial, MeshNormalMaterial, PerspectiveCamera, SRGBColorSpace, WebGLRenderTarget } from "three";

import { cropDirectorCanvas, resolveDirectorPixelCrop, type DirectorAspectRatio } from "@/lib/canvas/director/director-aspect-ratio";
import { applyClaySceneMaterials } from "@/lib/canvas/director/director-clay-materials";
import { suspendDirectorEditorOverlays } from "@/lib/canvas/director/director-editor-overlays";
import { suspendDirectorPanoramaSphere } from "@/lib/canvas/director/director-panorama-sphere";
import { selectDirectorRecordingMimeType, waitForDirectorDecodedFrame } from "@/lib/canvas/director/director-recording-format";
import { resolveDirectorViewFraming, type DirectorViewFraming } from "@/lib/canvas/director/director-view-modes";
import type { DirectorRenderMode, DirectorScene } from "@/types/director";
import type { CaptureContext, DirectorMountedFrame } from "./director-viewport-types";

export async function captureFrame(context: CaptureContext | null, mode: DirectorRenderMode, aspectRatio: DirectorAspectRatio) {
    if (!context) throw new Error("3D 视口尚未就绪");
    const { gl, scene, camera } = context;
    const resumeDisplayMaterialOverride = context.suspendDisplayMaterialOverride();
    const previous = scene.overrideMaterial;
    const override = mode === "depth" ? new MeshDepthMaterial() : mode === "normal" ? new MeshNormalMaterial() : mode === "pose" ? new MeshBasicMaterial({ color: "#ffffff", wireframe: true }) : null;
    const restoreClayMaterials = mode === "clay" ? applyClaySceneMaterials(scene) : null;
    const resumeEditorOverlays = suspendDirectorEditorOverlays(scene);
    const resumePanoramaSphere = mode === "beauty" ? null : suspendDirectorPanoramaSphere(scene);
    try {
        scene.overrideMaterial = override;
        gl.render(scene, camera);
        return await canvasToBlob(cropDirectorCanvas(gl.domElement, aspectRatio));
    } finally {
        scene.overrideMaterial = previous;
        restoreClayMaterials?.();
        override?.dispose();
        resumeDisplayMaterialOverride();
        resumeEditorOverlays();
        resumePanoramaSphere?.();
        gl.render(scene, camera);
    }
}

type CameraCaptureMode = "thumbnail" | "review" | "shot";

/** 审片、缩略图和镜头封面共用主视口裁切，缩放只影响像素数。 */
export function directorCameraCapture(
    source: Pick<HTMLCanvasElement, "width" | "height" | "clientWidth" | "clientHeight">,
    framing: DirectorViewFraming, aspectRatio: DirectorAspectRatio, mode: CameraCaptureMode,
) {
    if (!source.width || !source.height) throw new Error("3D 视口尚未就绪");
    const crop = resolveDirectorPixelCrop(source.width, source.height, aspectRatio, { width: source.clientWidth, height: source.clientHeight });
    const camera = new PerspectiveCamera(framing.fov, source.width / source.height, framing.near, framing.far);
    camera.position.fromArray(framing.position);
    camera.up.fromArray(framing.up);
    camera.lookAt(...framing.target);
    camera.setViewOffset(source.width, source.height, crop.x, crop.y, crop.width, crop.height);
    camera.updateMatrixWorld(true);
    const scale = mode === "shot" ? 1 : Math.min(1, (mode === "review" ? 900 : 384) / Math.max(crop.width, crop.height));
    return { camera, width: Math.max(1, Math.round(crop.width * scale)), height: Math.max(1, Math.round(crop.height * scale)) };
}

/** DOM 和 R3F 分别提交。等同一份草稿和资源就绪，读取和离屏渲染之间不让出控制权。 */
export async function captureReviewFrame(
    read: () => { context: CaptureContext | null; frame: DirectorMountedFrame | null; loads: ReadonlyMap<string, "loading" | "error"> },
    scene: DirectorScene, cameraId: string, signal?: AbortSignal, playhead = 0, mode: "review" | "shot" = "review",
) {
    if (!Number.isFinite(playhead) || playhead < 0) throw new Error("审片时间无效");
    const deadline = performance.now() + 15_000;
    while (true) {
        signal?.throwIfAborted();
        const { context, frame, loads } = read();
        const ready = context && frame?.scene === scene && frame.playhead === playhead;
        if (ready) {
            if ([...loads.values()].includes("error")) throw new Error("场景素材加载失败，请检查模型、立牌或全景图后重试审片");
            if (!loads.size) {
                const blob = await captureCameraPreviewFrame(context, scene, playhead, frame.aspectRatio, mode, cameraId);
                signal?.throwIfAborted();
                return blob;
            }
        }
        if (performance.now() >= deadline) throw new Error(ready ? "等待场景素材加载超时，请稍后重试审片" : `等待 3D 视口显示第 ${playhead.toFixed(2)} 秒画面超时，请重试审片`);
        await new Promise((resolve) => setTimeout(resolve, 16));
    }
}

export function captureCameraPreviewFrame(context: CaptureContext | null, directorScene: DirectorScene, playhead: number, aspectRatio: DirectorAspectRatio, mode: CameraCaptureMode, cameraId?: string) {
    if (!context) throw new Error("3D 视口尚未就绪");
    const framing = resolveDirectorViewFraming({ scene: directorScene, mode: "camera", playhead, cameraId });
    if (!framing) throw new Error(cameraId === undefined ? "当前场景没有可用机位" : "待审机位不存在或镜头参数无效");

    const { gl, scene, camera: activeCamera } = context;
    const { camera: previewCamera, width, height } = directorCameraCapture(gl.domElement, framing, aspectRatio, mode);
    const target = new WebGLRenderTarget(width, height, { depthBuffer: true, stencilBuffer: false });
    target.texture.colorSpace = SRGBColorSpace;

    const previousTarget = gl.getRenderTarget();
    const previousMaterial = scene.overrideMaterial;
    const previousClearColor = gl.getClearColor(new Color()).clone();
    const previousClearAlpha = gl.getClearAlpha();
    const resumeDisplayMaterialOverride = context.suspendDisplayMaterialOverride();
    const resumeEditorOverlays = suspendDirectorEditorOverlays(scene);
    const pixels = new Uint8Array(width * height * 4);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    try {
        if (mode === "review") scene.overrideMaterial = null;
        // 切换 target 已应用其物理像素视口与裁切状态。手动 setViewport 会再次乘屏幕 DPR。
        gl.setRenderTarget(target);
        gl.setClearColor("#060608", 1);
        gl.clear(true, true, true);
        gl.render(scene, previewCamera);
        gl.readRenderTargetPixels(target, 0, 0, width, height, pixels);

        const canvasContext = canvas.getContext("2d");
        if (!canvasContext) throw new Error("无法初始化摄影机预览画布");
        const imageData = canvasContext.createImageData(width, height);
        for (let row = 0; row < height; row += 1) {
            const sourceStart = (height - row - 1) * width * 4;
            const targetStart = row * width * 4;
            imageData.data.set(pixels.subarray(sourceStart, sourceStart + width * 4), targetStart);
        }
        canvasContext.putImageData(imageData, 0, 0);
    } finally {
        scene.overrideMaterial = previousMaterial;
        gl.setRenderTarget(previousTarget);
        gl.setClearColor(previousClearColor, previousClearAlpha);
        target.dispose();
        resumeDisplayMaterialOverride();
        resumeEditorOverlays();
        gl.render(scene, activeCamera);
    }

    return canvasToBlob(canvas);
}

export async function recordCanvas(context: CaptureContext | null, duration: number, fps: number, aspectRatio: DirectorAspectRatio) {
    if (!context) throw new Error("3D 视口尚未就绪");
    if (!context.gl.domElement.captureStream || typeof MediaRecorder === "undefined") throw new Error("当前浏览器不支持视频录制，请导出帧序列");
    const resumeDisplayMaterialOverride = context.suspendDisplayMaterialOverride();
    const previousMaterial = context.scene.overrideMaterial;
    const restoreClayMaterials = applyClaySceneMaterials(context.scene);
    let cropFrame = 0;
    let stream: MediaStream | null = null;
    let stopTimer: number | null = null;
    let onRenderError: (() => void) | null = null;
    const resumeEditorOverlays = suspendDirectorEditorOverlays(context.scene);
    const resumePanoramaSphere = suspendDirectorPanoramaSphere(context.scene);
    try {
        context.scene.overrideMaterial = null;
        context.gl.render(context.scene, context.camera);
        const sourceCanvas = context.gl.domElement;
        const outputCanvas = aspectRatio === "adaptive" ? sourceCanvas : cropDirectorCanvas(sourceCanvas, aspectRatio);
        const crop = aspectRatio === "adaptive" ? null : resolveDirectorPixelCrop(sourceCanvas.width, sourceCanvas.height, aspectRatio, { width: sourceCanvas.clientWidth, height: sourceCanvas.clientHeight });
        const outputContext = crop ? outputCanvas.getContext("2d") : null;
        if (crop && outputContext) {
            const draw = () => {
                outputContext.drawImage(sourceCanvas, crop.x, crop.y, crop.width, crop.height, 0, 0, outputCanvas.width, outputCanvas.height);
                cropFrame = window.requestAnimationFrame(draw);
            };
            cropFrame = window.requestAnimationFrame(draw);
        }
        stream = outputCanvas.captureStream(fps);
        const mimeType = selectDirectorRecordingMimeType((type) => MediaRecorder.isTypeSupported(type));
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        const chunks: Blob[] = [];
        // captureStream 依赖渲染循环持续产出新帧；异常立即停止，避免静默回写残缺视频。
        let renderError: Error | null = null;
        onRenderError = () => {
            renderError ??= new Error("白膜视频录制期间发生渲染错误，请重试");
            if (recorder.state !== "inactive") recorder.stop();
        };
        window.addEventListener("error", onRenderError);
        const result = new Promise<Blob>((resolve, reject) => {
            recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
            recorder.onerror = () => reject(new Error("白膜视频录制失败"));
            recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || "video/webm" }));
        });
        recorder.start(250);
        const recordingStartedAt = performance.now();
        stopTimer = window.setTimeout(() => { if (recorder.state !== "inactive") recorder.stop(); }, Math.max(250, duration * 1000 + 120));
        const rawBlob = await result;
        if (renderError) throw renderError;
        // Chrome's MediaRecorder WebM omits Duration; without it downloaded clips cannot seek reliably.
        const blob = rawBlob.type.includes("webm")
            ? await import("@fix-webm-duration/fix").then(({ fixWebmDuration }) => fixWebmDuration(rawBlob, Math.max(1, performance.now() - recordingStartedAt), { logger: false }))
            : rawBlob;
        const recorded = await probeRecordedDuration(blob);
        if (!Number.isFinite(recorded) || recorded < Math.max(0.25, duration * 0.5)) throw new Error("白膜视频时长异常，录制可能不完整，请重试");
        return blob;
    } finally {
        if (stopTimer !== null) window.clearTimeout(stopTimer);
        if (cropFrame) window.cancelAnimationFrame(cropFrame);
        if (onRenderError) window.removeEventListener("error", onRenderError);
        stream?.getTracks().forEach((track) => track.stop());
        restoreClayMaterials();
        context.scene.overrideMaterial = previousMaterial;
        resumeDisplayMaterialOverride();
        resumeEditorOverlays();
        resumePanoramaSphere();
        context.gl.render(context.scene, context.camera);
    }
}

async function probeRecordedDuration(blob: Blob) {
    // Some WebM files expose metadata yet fail to decode in desktop WebKit.
    // Only commit a clip after the first actual frame is available.
    const url = URL.createObjectURL(blob);
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.playsInline = true;
    try {
        const decoded = waitForDirectorDecodedFrame(video);
        video.src = url;
        video.load();
        await decoded;
        if (video.duration !== Infinity) return video.duration;
        await new Promise<void>((resolve) => {
            const finish = () => { video.removeEventListener("seeked", finish); resolve(); };
            video.addEventListener("seeked", finish);
            video.currentTime = 1e6;
            window.setTimeout(finish, 1000);
        });
        return video.duration;
    } finally {
        video.pause();
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(url);
    }
}

function canvasToBlob(canvas: HTMLCanvasElement) {
    return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("3D 预览图导出失败"))), "image/png"));
}
