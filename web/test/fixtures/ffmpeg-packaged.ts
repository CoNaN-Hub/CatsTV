import { withFFmpegLease } from "../../src/lib/canvas/canvas-ffmpeg-session";

document.title = "loading";
withFFmpegLease(async ({ ffmpeg }) => {
    const rc = await ffmpeg.exec(["-f","lavfi","-i","color=red:s=64x32:d=0.1","-frames:v","1","-c:v","png","frame.png"]);
    if (rc !== 0) throw new Error("encode " + rc);
    const image = await ffmpeg.readFile("frame.png");
    if (!(image instanceof Uint8Array)) throw new Error("empty frame");
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(image)],{type:"image/png"}));
    document.title = bitmap.width + "x" + bitmap.height;
    bitmap.close();
}).catch(error => { document.title = String(error); });
