import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { appQueryClient } from "@/lib/query-client";
import { setActiveUserScope } from "@/lib/user-scope";
import { defaultImageCapabilityConfig } from "@/lib/model-capabilities";
import { createModelChannel, useConfigStore } from "@/stores/use-config-store";
import { SmartImageEditor } from "@/components/canvas/smart-image-editor";
import { useReferenceEditModel } from "@/components/canvas/reference-edit-model";
import { referenceDraft } from "@/services/tool-generation/reference-draft";
import { placeEditResults, storeEditOutput } from "@/pages/canvas/canvas-image-edit-results";
import { runVisualEdit } from "@/services/tool-generation/visual-edit";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { useState } from "react";

setActiveUserScope("visual-pack-qa");
const page = new URLSearchParams(location.search).get("tool");
const apiChannel = createModelChannel({
    id:"qa",name:"QA Image",baseUrl:"https://fixture.invalid/v1",apiKey:"fixture",
    models:["gpt-image-1","only-text"],
    modelProfiles:["gpt-image-1","only-text"].map(model => {
        const image=defaultImageCapabilityConfig("openai-image","gpt-image-1");
        if (model === "only-text") image.references.maxImages=0;
        return { model, capability:"image" as const,protocol:"openai-image" as const,capabilityConfig:{version:1 as const,image} };
    }),
});
useConfigStore.setState(({config}) => ({config:{...config,channels:page==="api-motion" ? [apiChannel] : []}}));
const canvas = document.createElement("canvas");
canvas.width = 160;
canvas.height = 90;
const ctx = canvas.getContext("2d")!;
ctx.fillStyle = "#579183";
ctx.fillRect(0,0,160,90);
const node: CanvasNodeData = {
    id:"a",type:CanvasNodeType.Image,position:{x:0,y:0},width:160,height:90,
    metadata:{content:canvas.toDataURL(),creationModelSelection:{provider:"pippit",settings:{model:"textonly"}}},
};
function Draft() {
    const { current, picker } = useReferenceEditModel();
    return <>{picker}<output>{current && JSON.stringify(referenceDraft(current,node,useConfigStore.getState().config).selection)}</output></>;
}
function Screen() {
    const [result, save] = useState("");
    if (page === "draft") return <Draft/>;
    return <>
        <SmartImageEditor node={node} tool={page === "motion" || page === "api-motion" || page === "preview" ? "动点做图" : page === "expand" ? "AI 扩图" : "智能抠图"}
            back={() => {}} close={() => {}} render={(_preview, panel) => panel}
            run={async (_node, edit, progress) => {
                const source = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
                const signal = new AbortController().signal;
                const [out] = await runVisualEdit({source,edit,progress,signal});
                if (edit.action === "animate") {
                    const image = await storeEditOutput(out,signal);
                    const {results,connections} = placeEditResults(node,[node],edit,[{label:out.label,image}]);
                    const result = results[0];
                    if (result.metadata?.storageKey !== "resource:animation" || result.metadata.mimeType !== "image/gif" ||
                        result.metadata.generatedFromNodeId !== node.id || connections[0]?.toNodeId !== result.id) {
                        throw Error("动图结果未独立保存并连接到原图");
                    }
                }
                save(out.label+" | "+out.blob.type);
                return [];
            }}/>
        <output>{result}</output>
    </>;
}
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={appQueryClient}><Screen/></QueryClientProvider>);
