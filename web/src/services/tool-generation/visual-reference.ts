import { harmonizeMargins } from "./outpaint-blend";
import type { ImageEdit } from "../../lib/canvas/image-edit";
import { numericAspect } from "./visual-routing";

function canvas(w: number, h: number) {
    if (![w,h].every(n => Number.isSafeInteger(n) && n > 0 && n <= 16384) || w * h > 16777216)
        throw Error("图片过大，请将画幅调整至 1600 万像素以内。");
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", {willReadFrequently:true});
    if (!ctx) throw Error("无法创建图片画布。");
    ctx.imageSmoothingQuality = "high";
    return ctx;
}

function save(ctx: CanvasRenderingContext2D) {
    return new Promise<Blob>((resolve, reject) => ctx.canvas.toBlob(b => b ? resolve(b) : reject(Error("图片导出失败。")), "image/png"));
}

function layout(img: ImageBitmap, edit: ImageEdit) {
    const { width:w, height:h } = img;
    const { left, top, width, height } = edit.action === "expand" ? edit : {left:0,top:0,width:w,height:h};
    if (![left,top,width,height].every(n => Number.isSafeInteger(n) && n >= 0) ||
        w + left > width || h + top > height || (edit.action === "expand" && width === w && height === h))
        throw Error("请扩大画幅，使原图完整保留。");
    const ratio = numericAspect(edit.route?.ratio) ?? width / height;
    const W = Math.max(width,Math.round(height*ratio));
    const H = Math.max(height,Math.round(width/ratio));
    return { width, height, left, top, W, H, x:Math.floor((W-width)/2), y:Math.floor((H-height)/2) };
}

async function loadMask(mask: Blob | undefined, w: number, h: number) {
    if (!mask) throw Error("没有找到本次编辑的选区，已停止处理。");
    const stencil = await createImageBitmap(mask);
    try {
        if (stencil.width !== w || stencil.height !== h) throw Error("选区与原图尺寸不符。");
        const ctx = canvas(w,h);
        ctx.drawImage(stencil,0,0);
        const pixels = ctx.getImageData(0,0,w,h).data;
        if (!pixels.some((v,i) => i%4 === 3 && v < 128)) throw Error("请先涂抹需要修改的区域。");
        return ctx.canvas;
    } finally {
        stencil.close();
    }
}

// Preserve a 1:1 transform between the source pixels and the target. Pad only
// the working copy when the provider takes a discrete set of aspect ratios.
export async function visualReference(source: Blob, edit: ImageEdit, mask?: Blob) {
    const img = await createImageBitmap(source);
    try {
        const { width,height,left,top,W,H,x,y } = layout(img,edit);
        const ctx = canvas(W,H);
        const protectedPixels = canvas(W,H);
        const native = !!edit.route?.nativeMask;
        const expand = edit.action === "expand";
        const ox = x+left, oy = y+top;
        if (!native) {
            ctx.fillStyle = "#81838a";
            ctx.fillRect(0,0,W,H);
        }
        ctx.drawImage(img,ox,oy);
        if (expand) {
            protectedPixels.fillStyle = "white";
            protectedPixels.fillRect(ox,oy,img.width,img.height);
        } else {
            const selection = await loadMask(mask,width,height);
            protectedPixels.fillStyle = "white";
            protectedPixels.fillRect(0,0,W,H);
            protectedPixels.clearRect(x,y,width,height);
            protectedPixels.drawImage(selection,x,y);
            if (!native) {
                const overlay = canvas(width,height);
                overlay.fillStyle = "rgba(255,0,186,0.48)";
                overlay.fillRect(0,0,width,height);
                overlay.globalCompositeOperation = "destination-out";
                overlay.drawImage(selection,0,0);
                ctx.drawImage(overlay.canvas,x,y);
            }
        }
        const image = await save(ctx);
        const prompt = expand ? [
            "Uncrop the supplied image to the entire provided canvas. Fill only the " + (native ? "transparent masked margins." : "flat neutral gray padding (#81838a)."),
            "The original occupies x="+ox+" to "+(ox+img.width)+", y="+oy+" to "+(oy+img.height)+" of "+W+" by "+H+". Keep its placement and scale exact.",
            "Continue visible lines, horizon, perspective, material edges and partly visible objects through the boundary.",
            "Match lens, depth of field, light direction, local contrast, grain and color. One coherent scene.",
            "Do not duplicate subjects, reframe the shot, mirror, smear or leave a border. Remove all padding.",
        ] : [
            native ? "Edit only the masked region." : "The translucent magenta overlay indicates the selection. Remove the tint and edit only that region.",
            "Keep the exact canvas, framing and object positions. Match the surroundings, perspective, material, texture and lighting at the boundary.",
        ];
        return { image, mask: native ? await save(protectedPixels) : undefined, width:W, height:H, prompt:[...prompt, edit.prompt].filter(Boolean).join(" ") };
    } finally {
        img.close();
    }
}

function rgbDelta(a: Uint8ClampedArray, i:number,b: Uint8ClampedArray,j:number) {
    return (Math.abs(a[i]-b[j])+Math.abs(a[i+1]-b[j+1])+Math.abs(a[i+2]-b[j+2]))/3;
}

// Reject obvious unfilled sides before compositing. Reduce minor biases only
// outside the original using the model's overlap as a colour reference.
function finishMargins(output: ImageData, input: ImageData, left: number, top: number) {
    const a = output.data, b = input.data;
    const W = output.width, H = output.height, w = input.width, h = input.height;
    const right = left+w-1, bottom = top+h-1;
    const sample = [0,0,0,0], empty = [0,0,0,0];
    const seam = [0,0,0,0], n = [0,0,0,0];
    for (let y = 0; y < H; y++) {
        const v = Math.min(bottom,Math.max(top,y));
        for (let x = 0; x < W; x++) {
            if (x>=left && x<=right && y>=top && y<=bottom) { x=right; continue; }
            const u = Math.min(right,Math.max(left,x));
            const i = (y*W+x)*4;
            const side = x<left ? 0 : x>right ? 1 : y<top ? 2 : 3;
            sample[side]++;
            if (a[i+3]<220 || (Math.abs(a[i]-129)+Math.abs(a[i+1]-131)+Math.abs(a[i+2]-138) < 8)) empty[side]++;
            const dist = Math.max(Math.abs(x-u), Math.abs(y-v));
            if (dist>1) continue;
            const j = ((v-top)*w+u-left)*4;
            if (b[j+3]<245) continue;
            seam[side]+=rgbDelta(a,i,b,j); n[side]++;
        }
    }
    if (empty.some((count,i) => sample[i] && count/sample[i]>0.32) || seam.some((total,i) => n[i] && total/n[i]>42))
        throw Error("扩展区域仍有空白或边缘明显错位，未写入画布。请调整扩展范围或更换模型。");
}

// The provider may redraw the protected subject. Replace those pixels locally,
// never trust an alpha mask alone to enforce the edit boundary.
export async function restoreReference(source: Blob, generated: Blob, edit: ImageEdit, mask?: Blob) {
    const img = await createImageBitmap(source);
    try {
        const {width,height,left,top,W,H,x,y} = layout(img,edit);
        const ctx = canvas(width,height);
        const result = await createImageBitmap(generated);
        try {
            if (Math.abs(Math.log((result.width/result.height)/(W/H))) > 0.046)
                throw Error("返回的画面比例与目标不符，已保留原图。请换用支持该比例的模型。");
            ctx.drawImage(result,-x,-y,W,H);
        } finally { result.close(); }
        const original = canvas(img.width,img.height);
        original.drawImage(img,0,0);
        const input = original.getImageData(0,0,img.width,img.height);
        const output = ctx.getImageData(0,0,width,height);
        if (edit.action === "expand") {
            finishMargins(output,input,left,top);
            harmonizeMargins(output,input,left,top);
            ctx.putImageData(output,0,0);
            ctx.putImageData(input,left,top);
        } else {
            const stencil = await loadMask(mask,width,height);
            const protectedArea = stencil.getContext("2d")!.getImageData(0,0,width,height).data;
            let changed = 0, count = 0, echoed = 0;
            for (let i=0; i<input.data.length;i+=4) {
                if (protectedArea[i+3] >= 128) continue;
                if (rgbDelta(output.data,i,input.data,i)>4 || Math.abs(output.data[i+3]-input.data[i+3])>4) changed++;
                if (!edit.route?.nativeMask && input.data[i+3] === 255) {
                    // Detect a channel returning the coloured selection instead of an edit.
                    const opacity = 0.48 * (1-protectedArea[i+3]/255);
                    const error = Math.abs(output.data[i] - (input.data[i]*(1-opacity)+255*opacity)) +
                        Math.abs(output.data[i+1] - input.data[i+1]*(1-opacity)) +
                        Math.abs(output.data[i+2] - (input.data[i+2]*(1-opacity)+186*opacity));
                    if (error < 20) echoed++;
                }
                count++;
                for(let c=0;c<4;c++) input.data[i+c]=output.data[i+c];
            }
            if (echoed/count>0.8) throw Error("模型保留了选区标记，原图已保留。请调整指令或切换模型。");
            if (!changed || changed/count<0.005) throw Error("选区没有可见变化，原图已保留。");
            ctx.putImageData(input,0,0);
        }
        return await save(ctx);
    } finally {
        img.close();
    }
}
