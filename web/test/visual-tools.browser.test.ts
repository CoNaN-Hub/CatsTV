import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright";

// A four-frame 24×16 loop with a moving square.
const animation = "R0lGODlhGAAQAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQADAAAACwAAAAAGAAQAIAAAAD///8CGISPqcvtD6Oc9IUb6sFZA+59WEiW5ommBQAh+QQADAAAACwAAAAAGAAQAIAAAAD///8CGISPqcvtD6OcVIYb6sFZA+59WEiW5omaBQAh+QQADAAAACwAAAAAGAAQAIAAAAD///8CGISPqcvtD6OctIYb6sFZA+59WEiW5omGBQAh+QQADAAAACwAAAAAGAAQAIAAAAD///8CGISPqcvtD6OcVIYb6sFZA+59WEiW5omaBQA7";
let browser: Browser;
let script: string;
beforeAll(async () => {
    const build = await Bun.build({
        entrypoints: [import.meta.dir + "/fixtures/visual-tools-harness.tsx"],
        target: "browser",
        define: { "import.meta.env": "{}", "import.meta.glob": "globalThis.toolTestGlob", "process.env.NODE_ENV": '"production"' },
        plugins: [{ name: "source-alias", setup(builder) {
            builder.onResolve({ filter: /^@\// }, (args) => ({path:Bun.resolveSync("../src/"+args.path.slice(2),import.meta.dir)}));
        }}],
    });
    if (!build.success) throw Error(build.logs.join("\n"));
    script = await build.outputs.find(output => output.path.endsWith(".js"))!.text();
    browser = await chromium.launch({headless:true});
});
afterAll(async () => {await browser?.close();});

async function scenario(tool: string, check: (page: import("playwright").Page, requests: Record<string, unknown>[]) => Promise<void>) {
    const delayed = tool === "expand-slow";
    const imageOnly = tool === "image-motion";
    const api = tool.startsWith("api-motion");
    const pictures: Record<string,string> = { codex:"image_gen","gemini-web":"Nano Banana 3","google-flow":"🍌 Nano Banana 3" };
    const gate = Promise.withResolvers<void>();
    let stage = "missing";
    let reads = 0;
    const submitted: Record<string, unknown>[] = [];
    const server = Bun.serve({port:0, async fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname.replace("/api/assistant/local-creation","");
        const reply = (data:unknown) => Response.json({code:0,data});
        if(path === "/release") { gate.resolve(); return reply({}); }
        if(path === "/harness.js") return new Response(script,{headers:{"Content-Type":"text/javascript"}});
        if(path === "/api/assistant/ui-session") return reply({ token:"test", expiresAt:new Date(Date.now()+60000).toISOString() });
        if(path === "/image-tools" && tool === "motion-slow") await gate.promise;
        if(path === "/image-tools") return reply({engines:stage==="ready" ? ["birefnet"] : ["flux","sheet"]});
        if(path.startsWith("/tool-packs/cutout")) {
            if (req.method==="POST") {
                submitted.push({path});
                stage=path.endsWith("/cancel") ? "missing" : "installing";
            } else if (stage==="installing" && submitted.length>1) stage="ready";
            return reply({id:"cutout",state:stage,stage:"下载组件",total:42000000,received:16000000});
        }
        if (api && path.startsWith("/providers/")) return reply({connected:false});
        if (api && (path==="/api/tasks" || path==="/api/tasks/qa-task")) {
            if (req.method === "POST") submitted.push(await req.json() as Record<string,unknown>);
            const input = submitted[0].input as {metadata:{clientOperationId:string}};
            return reply({id:"qa-task",clientOperationId:input.metadata.clientOperationId,status:"succeeded",type:"canvas_image",
                resultJson:JSON.stringify({images:[tool.endsWith("stored") ? {storageKey:"resource:edited"} : {dataUrl:"data:image/png;base64,cG9zZQ=="}]})});
        }
        if (path === "/bridge-online") { stage="installing"; return reply({}); }
        if ((tool==="motion-old-flow" || tool==="motion-bridge") && path==="/providers/google-flow") {
            if (tool==="motion-bridge" && stage==="missing") return reply({connected:false,browserOffline:true});
            if (tool==="motion-bridge" && stage==="installing") return reply({connected:true,flowSettings:true,flowImageEdit:true});
            return reply({connected:true,flowSettings:true,imageModels:["Nano Banana 3"],
                ...(stage==="ready" ? {flowImageEdit:true,toolReferences:[{kind:"image",model:"Nano Banana 3",maxImages:1}]} : {})});
        }
        if (path === "/reload-bridge") { stage="ready"; return reply({}); }
        if (imageOnly && path.startsWith("/providers/")) {
            const provider = path.slice("/providers/".length);
            const model = pictures[provider];
            return reply(model ? { connected:true, imageModels:[model,"prompt-only"], toolReferences:[
                { kind:"image", model, maxImages:1, ratios: provider === "google-flow" ? ["3:4","16:9"] : [] },
            ] } : { connected:false });
        }
        if(path === "/providers/codex") return reply({connected:true,models:["vision"],toolReferences:[{kind:"text",model:"vision",maxImages:10}]});
        if(path === "/providers/pippit") return reply({
            connected:true,imageModels:["textonly","quality"],referenceImageModels:["textonly","quality"],
            videoModels:["video","silent",...(tool==="preview"?["economy"]:[])],toolReferences:[
                ...(delayed ? [{kind:"image",model:"better",maxImages:10,inspect:true,priority:5}] : []),
                {kind:"image",model:"textonly",maxImages:10,inspect:true,priority:4},
                {kind:"image",model:"quality",maxImages:10,inspect:true,priority:4},
                {kind:"video",model:"video",maxImages:1,inspect:true,priority:4},
                {kind:"video",model:"silent",maxImages:1,inspect:true,priority:4},
                ...(tool==="preview"?[{kind:"video",model:"economy",maxImages:1,inspect:true,previewOnly:true,priority:1}]:[]),
            ],
        });
        if(path === "/providers/pippit/video-options") {
            const key=url.searchParams.get("model");
            if(key==="better") { await gate.promise; return reply({maxImages:5}); }
            if(key==="quality") return reply({maxImages:8,ratios:["1:1","16:9"],resolutions:["1K","2K"],extra:[{key:"effort",values:["low","high"]}]});
            if(key==="economy") return reply({maxImages:9,loopFrames:true,ratios:["adaptive","16:9"],resolutions:["480p","720p"],durations:[4,5,6]});
            if(key==="video") return reply({maxImages:1,loopFrames:true,ratios:["16:9","adaptive"],loopRatios:["adaptive"],resolutions:["720p","1080p"],durations:[5,10]});
            return reply({maxImages:key==="silent"?1:0});
        }
        if (path==="/providers/pippit/credit-estimate") {
            const q=url.searchParams;
            const verified=q.get("model")==="economy" && q.get("loopFrames")==="true" &&
                q.get("kind")==="video" && q.get("hasReference")==="true" && q.get("resolution")==="480p" &&
                q.get("ratio")==="16:9" && q.get("durationSeconds")==="5" && !q.has("prompt");
            const picture=q.get("model")==="quality" && q.get("kind")==="image" && q.get("hasReference")==="true" &&
                q.get("resolution")==="1K" && q.get("ratio")==="16:9" && !q.has("loopFrames") && q.get("durationSeconds")==="0" && q.get("effort")==="high";
            if (picture) return reply({credits:{low:4,high:4},sourceUrl:"https://example.org/",checkedOn:"2026-12-20",detail:"参考图"});
            return reply(verified ? {credits:{low:15,high:15},sourceUrl:"https://example.org/",checkedOn:"2026-12-20",detail:"同图首尾帧"} : {detail:"当前条件无报价"});
        }
        if(path.startsWith("/providers/")) return reply({connected:false});
        if(path==="/api/resources" && req.method==="POST") {
            const file = (await req.formData()).get("file") as File;
            if (file.type === "image/gif") {
                const stored = Buffer.from(await file.arrayBuffer()).toString("base64");
                if (!file.name.endsWith(".gif") || stored !== animation) return new Response(null,{status:400});
                return reply({resource:{id:"animation",kind:"image",mimeType:file.type}});
            }
            return reply({resource:{id:"reference",kind:"image",mimeType:file.type}});
        }
        if(path.startsWith("/tools/")) {
            if(req.method==="POST") submitted.push(await req.json() as Record<string,unknown>);
            else if (++reads===1) return Response.json({code:503,msg:"transient"},{status:503});
            if(path.includes("/motion-plan/")) return reply({id:path.split("/").at(-1), provider:"codex", state:"completed",kind:"text",text:"草茎根部固定，穗尖随风向右弯曲并回弹，回到原位。"});
            const item = submitted.at(-1);
            return reply({id:path.split("/").at(-1),provider:item?.provider,state:"completed",kind:item?.kind,resourceId:"edited"});
        }
        if(path.startsWith("/api/resources/edited") && (api || submitted.at(-1)?.kind==="image")) return new Response("pose",{headers:{"Content-Type":"image/png"}});
        if(path === "/image-loop") {
            const input=await req.formData();
            submitted.push({source:(input.get("source") as File).type,pose:await (input.get("pose") as File).text()});
            return reply({gif:animation});

        }
        if(path.startsWith("/api/resources/edited")) return new Response("clip",{headers:{"Content-Type":"video/mp4"}});
        if(path === "/video-loop") {
            const clip=(await req.formData()).get("video") as File;
            submitted.push({clip:await clip.text()});
            return reply({gif:animation});
        }
        if(path.startsWith("/api/")) return reply([]);
        return new Response('<!doctype html><meta charset=utf-8><div id="root"></div><script>globalThis.toolTestGlob=()=>({});</script><script type=module src="/harness.js"></script>',{headers:{"Content-Type":"text/html"}});
    }});
    const page = await browser.newPage();
    page.setDefaultTimeout(6500);
    page.on("pageerror",err=>console.error(err.message));
    try {
        await page.goto(server.url.toString()+"?tool="+(delayed ? "expand" : tool === "motion-slow" || tool === "motion-old-flow" || tool === "motion-bridge" || imageOnly ? "motion" : api ? "api-motion" : tool));
        await check(page,submitted);
    } catch(error) {
        console.error((await page.locator("body").innerText()).slice(0,350));
        throw error;
    } finally {gate.resolve();await page.close();server.stop(true);}
}
test("首次使用只检测，安装可取消，再次安装后自动启用并保留原图", async () => {
    await scenario("cutout",async(page,submitted)=>{
        const button=page.getByRole("button",{name:/一键安装.*42 MB/});
        await button.waitFor();
        expect(submitted).toHaveLength(0);
        await button.click();
        await page.getByText("下载组件 16 MB / 42 MB").waitFor();
        await page.getByRole("button",{name:"取消安装"}).click();
        await button.click();
        await page.getByText("本机处理，不消耗积分。").waitFor();
        expect(await page.getByLabel("处理方式").inputValue()).toBe("birefnet");
        expect(await page.getByRole("button",{name:"一键抠图"}).isEnabled()).toBe(true);
        expect(submitted).toHaveLength(3);
    });
},10000);

test("打光和多角度节点不复用原图的纯文生图模型，创建阶段不提交任务",async()=>{
    await scenario("draft",async(page,submitted)=>{
        await page.waitForFunction(()=>document.querySelector("output")?.textContent?.includes("quality"));
        expect(JSON.parse((await page.locator("output").textContent())!)).toEqual({
            provider:"pippit",settings:{model:"quality",ratio:"16:9",resolution:"2K",modelParams:{effort:"high"}},
        });
        expect(await page.locator("select option").allTextContents()).toHaveLength(1);
        expect(submitted).toHaveLength(0);
    });
});

test("扩图只列出可编辑原图的模型，旧离线模型与纯文本模型不参与选择",async()=>{
    await scenario("expand",async(page,submitted)=>{
        await page.getByRole("option",{name:/quality/}).waitFor({state:"attached"});
        expect(await page.getByLabel("处理方式").inputValue()).toBe("tool-local:pippit:image:quality");
        expect(await page.getByLabel("处理方式").locator("option").count()).toBe(1);
        expect(await page.getByRole("button",{name:"开始扩图"}).isEnabled()).toBeTrue();
        expect(submitted).toHaveLength(0);
    });
});

test("动点做图读进度短暂中断，只提交一次带原图的视频任务，原视频进入循环检测",async()=>{
    await scenario("motion",async(page,submitted)=>{
        await page.getByRole("option",{name:/video/}).waitFor({state:"attached"});
        const picker=page.getByLabel("处理方式");
        await picker.locator('optgroup[label="图片生成 GIF"] option').waitFor({state:"attached"});
        expect(await picker.locator('optgroup[label="视频生成 GIF"] option').count()).toBe(1);
        expect(await picker.locator("option").count()).toBe(2);
        await page.getByPlaceholder(/微风吹过/).fill("草尖迎风摇摆");
        await page.getByRole("button",{name:"生成 GIF"}).click();
        await page.getByText("动点做图 GIF | image/gif").waitFor();
        expect(submitted).toHaveLength(2);
        expect(submitted[0]).toMatchObject({provider:"pippit",kind:"video",images:["reference"],model:"video",ratio:"adaptive",resolution:"1080p",durationSeconds:5});
        expect(submitted[0].prompt).toContain("草尖迎风摇摆");
        expect(submitted[1]).toEqual({clip:"clip"});
    });
},10000);

test("动效设计需明确触发，视觉模型收到原图和已填要求，采用后才影响后续生成",async()=>{
    await scenario("motion",async(page,submitted)=>{
        const text=page.getByPlaceholder(/微风吹过/);
        await text.fill("主体只动一点");
        await page.getByText("看图设计动作",{exact:true}).click();
        const plan=page.getByRole("button",{name:"生成动作建议"});
        await plan.waitFor();
        expect(submitted).toHaveLength(0);
        await plan.click();
        await page.getByText(/草茎根部固定/).waitFor();
        expect(await text.inputValue()).toBe("主体只动一点");
        expect(submitted).toHaveLength(1);
        expect(submitted[0]).toMatchObject({provider:"codex",kind:"text",model:"vision",images:["reference"]});
        expect(submitted[0].prompt).toContain("主体只动一点");
        await page.getByRole("button",{name:"采用建议"}).click();
        expect(await text.inputValue()).toContain("草茎根部固定");
        await page.getByRole("button",{name:"生成 GIF"}).click();
        await page.getByText("动点做图 GIF | image/gif").waitFor();
        expect(submitted).toHaveLength(3);
        expect(submitted[1].prompt).toContain("草茎根部固定");
    });
},16000);

test("视频预览档仅可手动指定，确认只提交一次 5 秒 480p，常规默认不受影响",async()=>{
    await scenario("preview",async(page,submitted)=>{
        await page.getByRole("option",{name:/economy/}).waitFor({state:"attached"});
        const picker=page.getByLabel("处理方式");
        expect(await picker.inputValue()).toBe("tool-local:pippit:video:video");
        await picker.selectOption("tool-local:pippit:video:economy");
        const resolution=page.getByLabel("视频清晰度");
        await resolution.selectOption("480p");
        await page.getByText(/预计消耗 15 积分/).waitFor();
        await resolution.selectOption("720p");
        await page.getByText(/积分无法估算/).waitFor();
        expect(await page.getByText(/预计消耗 15 积分/).count()).toBe(0);
        await resolution.selectOption("480p");
        await page.getByText(/预计消耗 15 积分/).waitFor();
        expect(submitted).toHaveLength(0);
        await page.getByRole("button",{name:"生成 GIF"}).click();
        await page.getByText("动点做图 GIF | image/gif").waitFor();
        expect(submitted).toHaveLength(2);
        expect(submitted[0]).toMatchObject({provider:"pippit",kind:"video",images:["reference"],model:"economy",ratio:"16:9",resolution:"480p",durationSeconds:5});
        await page.reload();
        await page.getByRole("option",{name:/video/}).waitFor({state:"attached"});
        expect(await picker.inputValue()).toBe("tool-local:pippit:video:video");
    });
},17000);

test("检测较慢的优先模型时不抢选先返回的渠道，手动选择不会被后到的结果覆盖",async()=>{
    for (const manual of [false,true]) await scenario("expand-slow",async(page,submitted)=>{
        const picker = page.getByLabel("处理方式");
        await picker.getByRole("option",{name:/quality/}).waitFor({state:"attached"});
        expect(await picker.inputValue()).toBe("");
        expect(await page.getByRole("button",{name:"开始扩图"}).isEnabled()).toBeFalse();
        if (manual) await picker.selectOption("tool-local:pippit:image:quality");
        await page.evaluate(()=>fetch("/release").then(r=>r.ok));
        await picker.getByRole("option",{name:/better/}).waitFor({state:"attached"});
        expect(await picker.inputValue()).toBe("tool-local:pippit:image:"+(manual?"quality":"better"));
        expect(await page.getByRole("button",{name:"开始扩图"}).isEnabled()).toBeTrue();
        expect(submitted).toHaveLength(0);
    });
},15000);

test("本机主体识别还在检测时，视频模型和圈选可用，迟到的检测结果不影响手动选择",async()=>{
    await scenario("motion-slow", async(page,submitted)=>{
        const picker = page.getByLabel("处理方式");
        await page.getByRole("option",{name:/video/}).waitFor({state:"attached"});
        await page.getByLabel("视频清晰度").waitFor({timeout:1800});
        const selected=await picker.inputValue();
        expect(selected).toContain("video");
        expect(await page.getByRole("button",{name:"主体",exact:true}).isDisabled()).toBe(true);
        await page.getByRole("button",{name:"圈选",exact:true}).click();
        await page.getByPlaceholder(/微风吹过/).fill("只动草尖");
        expect(await page.getByRole("button",{name:"生成 GIF"}).isEnabled()).toBe(true);
        await page.evaluate(()=>fetch("/release").then(r=>r.json()));
        await page.getByText("正在检查本机主体识别…").waitFor({state:"detached"});
        expect(await picker.inputValue()).toBe(selected);
        expect(await page.getByRole("button",{name:"圈选",exact:true}).getAttribute("aria-pressed")).toBe("true");
        expect(submitted).toHaveLength(0);
    });
},10000);

test("未接视频时，Codex、Gemini 网页和 Flow 均可带一张原图生成 GIF，忽略纯文生图，查询重试不重复生成", async () => {
    for (const provider of ["codex","gemini-web","google-flow"]) {
        await scenario("image-motion", async (page,submitted) => {
            const picker=page.getByLabel("处理方式");
            const model=provider==="codex" ? "image_gen" : provider==="google-flow" ? "🍌 Nano Banana 3" : "Nano Banana 3";
            const choice="tool-local:"+provider+":image:"+model;
            await picker.locator('option[value="'+choice+'"]').waitFor({state:"attached"});
            await picker.selectOption(choice);
            expect(await picker.locator('optgroup[label="图片生成 GIF"] option').count()).toBe(3);
            expect(await page.getByLabel("视频清晰度").count()).toBe(0);
            await page.getByPlaceholder(/微风吹过/).fill("只让草尖向右摆");
            await page.getByRole("button",{name:"生成 GIF"}).click();
            await page.getByText("动点做图 GIF | image/gif").waitFor();
            expect(submitted).toHaveLength(2);
            expect(submitted[0]).toMatchObject({provider,kind:"image",images:["reference"],model});
            if (provider==="google-flow") expect(submitted[0].ratio).toBe("16:9");
            expect(submitted[0].prompt).toContain("只让草尖向右摆");
            expect(submitted[0].prompt).toContain("ONE full-size still");
            expect(submitted[0].durationSeconds).toBeUndefined();
            expect(submitted[0].generateAudio).toBeUndefined();
            expect(submitted[1]).toEqual({source:"image/png",pose:"pose"});
        });
    }
},30000);

test("从视频切换为关键帧，清晰度与报价仅按所选图片模型计算", async()=>{
    await scenario("motion",async(page,submitted)=>{
        const picker=page.getByLabel("处理方式");
        await page.getByLabel("视频清晰度").waitFor();
        const imageChoice="tool-local:pippit:image:quality";
        await picker.selectOption(imageChoice);
        await page.getByLabel("关键帧分辨率").selectOption("1K");
        await page.getByText(/预计消耗 4 积分/).waitFor();
        expect(await page.getByLabel("视频清晰度").count()).toBe(0);
        await page.getByRole("button",{name:"生成 GIF"}).click();
        await page.getByText("动点做图 GIF | image/gif").waitFor();
        expect(submitted).toHaveLength(2);
        expect(submitted[0]).toMatchObject({provider:"pippit",kind:"image",images:["reference"],model:"quality",ratio:"16:9",resolution:"1K"});
        expect(submitted[1]).toEqual({source:"image/png",pose:"pose"});
        await page.reload();
        await page.getByLabel("关键帧分辨率").waitFor();
        expect(await picker.inputValue()).toBe(imageChoice);
    });
},16000);

test("仅有 API 渠道时只展示支持参考图的图片模型，按图片任务提交一次再用原图和关键帧合成",async()=>{
    for(const mode of ["api-motion","api-motion-stored"]) await scenario(mode,async(page,submitted)=>{
        const picker=page.getByLabel("处理方式");
        await picker.locator('optgroup[label="图片生成 GIF"] option').waitFor({state:"attached"});
        await picker.locator('option[value=""]').waitFor({state:"detached"});
        expect(await picker.locator("option").count()).toBe(1);
        expect(await picker.inputValue()).toBe("motion-image:qa::gpt-image-1");
        await page.getByRole("button",{name:"生成 GIF"}).click();
        await page.getByText("动点做图 GIF | image/gif").waitFor();
        expect(submitted).toHaveLength(2);
        expect(submitted[0]).toMatchObject({model:"qa::gpt-image-1",type:"canvas_image",operation:"image"});
        const payload = submitted[0].input as {referenceImages: unknown[];referenceVideos:unknown[]};
        expect(payload.referenceImages).toHaveLength(1);
        expect(payload.referenceVideos).toHaveLength(0);
        expect(submitted[1]).toEqual({source:"image/png",pose:"pose"});
    });
},12000);

test("图片动效的看图建议只描述关键姿态，切换视频后清掉旧建议",async()=>{
    await scenario("motion",async(page,submitted)=>{
        const picker=page.getByLabel("处理方式");
        await page.getByLabel("视频清晰度").waitFor();
        const video=await picker.inputValue();
        await picker.selectOption("tool-local:pippit:image:quality");
        await page.getByText("看图设计动作",{exact:true}).click();
        await page.getByRole("button",{name:"生成动作建议"}).click();
        await page.getByText(/草茎根部固定/).waitFor();
        expect(submitted[0].prompt).toContain("单一姿态");
        expect(submitted[0].prompt).toContain("ONE full-size still");
        expect(submitted[0].prompt).not.toContain("seamless looping shot");
        await picker.selectOption(video);
        await page.getByRole("button",{name:"采用建议"}).waitFor({state:"detached"});
        expect(submitted).toHaveLength(1);
    });
},15000);

test("Flow 旧扩展没有参考图能力时提示重载，不阻塞其他渠道，检测到新扩展可直接选择",async()=>{
    await scenario("motion-old-flow",async(page,submitted)=>{
        const picker = page.getByLabel("处理方式");
        await page.getByText(/Flow 还不能接收原图/).waitFor();
        const flow = picker.locator('option[value="tool-local:google-flow:image:Nano Banana 3"]');
        expect(await flow.count()).toBe(0);
        expect(await picker.isEnabled()).toBe(true);
        await page.request.get(new URL("/reload-bridge",page.url()).href);
        await page.getByRole("button",{name:"重新检测"}).click();
        await flow.waitFor({state:"attached"});
        await page.getByText(/Flow 还不能接收原图/).waitFor({state:"detached"});
        expect(submitted).toHaveLength(0);
    });
},15000);

test("已配对离线、模型未返回和可选三种状态分别提示，不需要切换面板",async()=>{
    await scenario("motion-bridge",async(page,submitted)=>{
        const picker = page.getByLabel("处理方式");
        await page.getByText(/浏览器桥接已配对/).waitFor();
        const flow = picker.locator('option[value="tool-local:google-flow:image:Nano Banana 3"]');
        expect(await flow.count()).toBe(0);
        expect(await picker.isEnabled()).toBe(true);
        await page.request.get(new URL("/bridge-online",page.url()).href);
        await page.getByRole("button",{name:"重新检测"}).click();
        await page.getByText(/部分图片模型列表还没返回/).waitFor();
        expect(await page.getByText(/Flow 还不能接收原图|浏览器桥接已配对/).count()).toBe(0);
        expect(await flow.count()).toBe(0);
        await page.request.get(new URL("/reload-bridge",page.url()).href);
        await page.getByRole("button",{name:"重新检测"}).click();
        await flow.waitFor({state:"attached"});
        await page.getByText(/部分图片模型列表还没返回/).waitFor({state:"detached"});
        expect(submitted).toHaveLength(0);
    });
},15000);
