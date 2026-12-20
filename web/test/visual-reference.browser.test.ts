import { expect, test } from "bun:test";
import { chromium } from "playwright";

test("扩图蒙版和拼合保持原图，拒绝空白扩区、失配和未改动的选区", async () => {
    const bundle = await Bun.build({ entrypoints: [import.meta.dir + "/../src/services/tool-generation/visual-reference.ts"], target: "browser" });
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        const result = await page.evaluate(async script => {
            const { visualReference, restoreReference } = await import(URL.createObjectURL(new Blob([script], {type:"text/javascript"})));
            async function blob(ref: HTMLCanvasElement) {
                return new Promise<Blob>(resolve => ref.toBlob(b => resolve(b!)));
            }
            function frame(w: number, h: number, color: string) {
                const c = document.createElement("canvas");
                c.width = w; c.height = h;
                const g = c.getContext("2d")!;
                g.fillStyle = color; g.fillRect(0,0,w,h);
                return g;
            }
            async function read(input: Blob) {
                const img = await createImageBitmap(input);
                const ctx = frame(img.width,img.height,"#777");
                ctx.clearRect(0,0,img.width,img.height);
                ctx.drawImage(img,0,0);
                return { width: img.width, height: img.height, at:(x: number,y: number)=>[...ctx.getImageData(x,y,1,1).data] };
            }
            const original = frame(80,64,"#7593dd");
            original.fillStyle = "#ff0";
            original.fillRect(32,0,8,64);
            const src = await blob(original.canvas);
            const task = {action:"expand",width:120,height:84,left:25,top:12,route:{ratio:"16:9",nativeMask:true}};
            const prepared = await visualReference(src,task);
            const protectedArea = await read(prepared.mask);
            const empty = await visualReference(src,{...task,route:{ratio:"16:9"}});
            const answer = frame(protectedArea.width, protectedArea.height,"#7694dd");
            answer.fillStyle="#fde600";
            answer.fillRect((protectedArea.width-120)/2+57,0,8,84);
            const output = await read(await restoreReference(src,await blob(answer.canvas),task));
            // A small colour cast across a sky is very visible even when the
            // first column matches. A one-pixel feather leaves a vertical stripe.
            const sky = frame(480,320,"#a7cdff");
            const skySource = await blob(frame(320,320,"#bbd7ff").canvas);
            const extended = await read(await restoreReference(skySource, await blob(sky.canvas),
                {action:"expand", width:480, height:320, left:80, top:0,route:{ratio:"3:2"}}));
            const stripe = Math.max(...Array.from({length:30},(_,k)=>Math.abs(extended.at(80-k,100)[0] - extended.at(79-k,100)[0])));
            const mask = frame(80,64,"white");
            mask.clearRect(22,20,10,10);
            const pick = await blob(mask.canvas);
            const masked = {action:"mask",route:{nativeMask:false}};
            const selection = await visualReference(src,masked,pick);
            const patch = await read(await restoreReference(src,await blob(frame(80,64,"red").canvas),masked,pick));
            const rejects = async (promise:Promise<unknown>)=>promise.then(()=>false,()=>true);
            answer.fillStyle="#f7f7f7";
            answer.fillRect(0,0,answer.canvas.width,12);
            const unfilledSide = await blob(answer.canvas);
            return {
                stripe, innerSky: extended.at(80,100),
                echo:await rejects(restoreReference(src,selection.image,masked,pick)),
                singleSeam:await rejects(restoreReference(src,unfilledSide,task)),
                selection: !!selection.mask, patchColor: patch.at(24,24), protectedColor: patch.at(35,20),
                w:output.width,h:output.height,inside:output.at(58,13), edge:output.at(25,12), outside:output.at(0,0),
                aspect: protectedArea.width / protectedArea.height, keep: protectedArea.at(65,25)[3], fill:protectedArea.at(6,3)[3],
                unchanged: await rejects(restoreReference(src,src,masked,pick)),
                placeholder: await rejects(restoreReference(src,empty.image,task)),
                wrong: await rejects(restoreReference(src,await blob(frame(100,100,"#ff0000").canvas),task)),
                invalid: await rejects(visualReference(src,{...task,left:-1})),
            };
        }, await bundle.outputs[0].text());
        expect(result).toMatchObject({ w:120,h:84, inside:[255,255,0,255],edge:[117,147,221,255],outside:[118,148,221,255],
            patchColor:[255,0,0,255],protectedColor:[255,255,0,255],keep:255,fill:0,
            echo:true, singleSeam:true, selection:false, unchanged:true, placeholder:true, wrong:true,invalid:true });
        expect(result.stripe).toBeLessThanOrEqual(2);
        expect(result.innerSky).toEqual([187,215,255,255]);
        expect(result.aspect).toBeCloseTo(16/9,1);
    } finally {
        await browser.close();
    }
}, 18000);
