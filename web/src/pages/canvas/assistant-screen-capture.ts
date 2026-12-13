type CaptureOptions = {
    signal: AbortSignal;
    onRecording?: (stop: () => void) => void;
    onLimit: (reason: string) => void;
};

const MAX_RECORDING_MS = 5 * 60_000;
const MAX_RECORDING_BYTES = 100 * 1024 * 1024;

export function screenRecordingFormat() {
    if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
    return ["video/webm;codecs=vp8", "video/webm", "video/mp4"].find(type => MediaRecorder.isTypeSupported(type)) ?? "";
}

async function screenshot(stream: MediaStream, track: MediaStreamTrack, signal: AbortSignal) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    const listeners = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
        await new Promise<void>((resolve, reject) => {
            const options = { signal: listeners.signal, once: true };
            timeout = setTimeout(() => reject(new Error("未能及时读取共享画面，请重试")), 8000);
            signal.addEventListener("abort", () => reject(signal.reason), options);
            track.addEventListener("ended", () => reject(new Error("截图前屏幕共享已停止")), options);
            video.addEventListener("error", () => reject(new Error("无法读取共享画面")), options);
            video.addEventListener("loadeddata", () => resolve(), options);
            video.srcObject = stream;
            void video.play().catch(reject);
        });

        signal.throwIfAborted();
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx || !canvas.width || !canvas.height || track.readyState === "ended") throw new Error("未读取到共享画面，请重新截图");
        ctx.drawImage(video, 0, 0);
        return new Promise<Blob>((resolve, reject) => {
            canvas.toBlob(data => data?.size ? resolve(data) : reject(new Error("截图编码失败，请重试")), "image/png");
        });
    } finally {
        clearTimeout(timeout);
        listeners.abort();
        video.pause();
        video.srcObject = null;
        if (track.readyState !== "ended") track.stop();
    }
}

async function record(stream: MediaStream, track: MediaStreamTrack, { signal, onRecording, onLimit }: CaptureOptions) {
    const mimeType = screenRecordingFormat();
    if (!mimeType) throw new Error("当前浏览器不支持录屏");
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000 });
    const chunks: Blob[] = [];
    let total = 0;
    let stopping = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const started = performance.now();
    const listeners = new AbortController();
    try {
        await new Promise<void>((resolve, reject) => {
            const stop = (limit?: string) => {
                if (stopping) return;
                stopping = true;
                clearTimeout(timeout);
                timeout = setTimeout(() => reject(new Error("录屏未能正常结束，请重试")), 8000);
                if (recorder.state !== "inactive") recorder.stop();
                if (track.readyState !== "ended") track.stop();
                if (limit) onLimit(limit);
            };
            const options = { signal: listeners.signal, once: true };
            signal.addEventListener("abort", () => reject(signal.reason), options);
            track.addEventListener("ended", () => stop(), options);
            recorder.ondataavailable = ({ data }) => {
                if (!data.size) return;
                chunks.push(data);
                total += data.size;
                if (total >= MAX_RECORDING_BYTES) stop("录屏文件已达 100 MB，已自动停止");
            };
            recorder.onerror = () => reject(new Error("录屏中断，未能生成视频"));
            recorder.onstop = () => resolve();
            recorder.start(1000);
            timeout = setTimeout(() => stop("录屏已满 5 分钟，已自动停止"), MAX_RECORDING_MS);
            onRecording?.(() => stop());
        });
    } finally {
        clearTimeout(timeout);
        listeners.abort();
        recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
        if (recorder.state !== "inactive") recorder.stop();
        if (track.readyState !== "ended") track.stop();
    }
    signal.throwIfAborted();
    if (!chunks.length) throw new Error("没有录到画面，请重新录屏");
    const type = (recorder.mimeType || chunks[0].type || mimeType).split(";")[0];
    const blob = new Blob(chunks, { type });
    if (type !== "video/webm") return blob;
    // Chromium may omit Duration in MediaRecorder WebM files, disabling attachment range selection.
    const duration = Math.max(1, performance.now() - started);
    const { fixWebmDuration } = await import("@fix-webm-duration/fix");
    return fixWebmDuration(blob, duration, { logger: false });
}

export async function captureAssistantScreen(options: CaptureOptions) {
    const stream = await navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: options.onRecording ? { frameRate: { ideal: 24 }, width: { ideal: 1920 }, height: { ideal: 1080 } } : true,
    });
    try {
        // The system picker can resolve after a canvas switch or unmount.
        options.signal.throwIfAborted();
        const [track] = stream.getVideoTracks();
        if (!track || track.readyState === "ended") throw new Error("未读取到共享画面");
        const data = options.onRecording ? await record(stream, track, options) : await screenshot(stream, track, options.signal);
        options.signal.throwIfAborted();
        const name = options.onRecording ? "录屏" : "截图";
        return new File([data], name + "-" + Date.now() + "." + data.type.split("/")[1], { type: data.type });
    } finally {
        for (const track of stream.getTracks()) if (track.readyState !== "ended") track.stop();
    }
}
