import { afterEach, expect, test } from "bun:test";
import { captureAssistantScreen } from "../src/pages/canvas/assistant-screen-capture";

const restore: Array<() => void> = [];
function replaceGlobal(key: string, value: unknown) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restore.push(() => {
        if (original) Object.defineProperty(globalThis, key, original);
        else Reflect.deleteProperty(globalThis, key);
    });
}
afterEach(() => { for (const reset of restore.splice(0)) reset(); });

class Track extends EventTarget {
    readyState = "live";
    stop() { this.readyState = "ended"; }
    endFromSystem() {
        this.stop();
        this.dispatchEvent(new Event("ended"));
    }
}

function share() {
    const track = new Track();
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    replaceGlobal("navigator", { mediaDevices: { getDisplayMedia: async () => stream } });
    const controller = new AbortController();
    const options = { signal: controller.signal, onLimit: () => {} };
    return { track, controller, options };
}

class Recorder {
    static isTypeSupported(type: string) { return type === "video/mp4"; }
    mimeType = "video/mp4;codecs=avc1";
    state = "inactive";
    ondataavailable?: (e: { data: Blob }) => void;
    onstop?: () => void;
    start() {
        this.state = "recording";
        this.ondataavailable?.({ data: new Blob(["first"]) });
    }
    stop() {
        if (this.state === "inactive") throw new Error("double stop");
        this.state = "inactive";
        queueMicrotask(() => {
            this.ondataavailable?.({ data: new Blob(["last"]) });
            this.onstop?.();
        });
    }
}

test("ending screen share from the system still receives the final video chunk", async () => {
    const { track, options } = share();
    replaceGlobal("MediaRecorder", Recorder);
    const file = await captureAssistantScreen({ ...options, onRecording: () => track.endFromSystem() });
    expect(file.type).toBe("video/mp4");
    expect(file.name).toMatch(/^录屏-\d+\.mp4$/);
    expect(await file.text()).toBe("firstlast");
});

test("stopping twice releases the screen and finishes one recording", async () => {
    const { track, options } = share();
    replaceGlobal("MediaRecorder", Recorder);
    const file = await captureAssistantScreen({ ...options, onRecording: stop => { stop(); stop(); } });
    expect(await file.text()).toBe("firstlast");
    expect(track.readyState).toBe("ended");
});

test("leaving the canvas discards the recording and stops screen sharing", async () => {
    const { controller, track, options } = share();
    replaceGlobal("MediaRecorder", Recorder);
    const pending = captureAssistantScreen({ ...options, onRecording: () => controller.abort(new Error("left canvas")) });
    await expect(pending).rejects.toThrow("left canvas");
    expect(track.readyState).toBe("ended");
});

test("a stream returned after the picker outlives its canvas is immediately released", async () => {
    const { controller, track, options } = share();
    const pending = captureAssistantScreen(options);
    controller.abort(new Error("left canvas"));
    await expect(pending).rejects.toThrow("left canvas");
    expect(track.readyState).toBe("ended");
});

test("capture encodes a PNG at the shared resolution and detaches the player", async () => {
    const { track, options } = share();
    const video = Object.assign(new EventTarget(), {
        videoWidth: 1920, videoHeight: 1080, srcObject: null, pause() {},
        async play() { this.dispatchEvent(new Event("loadeddata")); },
    });
    const canvas = {
        width: 0, height: 0,
        getContext: () => ({ drawImage: (frame: unknown) => expect(frame).toBe(video) }),
        toBlob: (cb: (b: Blob) => void, type: string) => cb(new Blob(["frame"], { type })),
    };
    replaceGlobal("document", { createElement: (tag: string) => tag === "video" ? video : canvas });
    const file = await captureAssistantScreen(options);
    expect(file.type).toBe("image/png");
    expect(file.name).toMatch(/^截图-\d+\.png$/);
    expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
    expect(track.readyState).toBe("ended");
    expect(video.srcObject).toBeNull();
});
