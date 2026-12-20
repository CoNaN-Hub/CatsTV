import { LocalToolInstall } from "@/components/local-tool-install";
import { Button } from "antd";
import { useLocalImageTools } from "@/hooks/use-local-image-tools";
import { engines, type LocalResize } from "@/lib/canvas/image-edit";

export function LocalImageUpscale({ busy, run, count = 1 }: { busy: boolean; run: (engine: LocalResize) => void; count?: number }) {
    const local = useLocalImageTools();
    const ai = local.data?.engines?.includes("realesrgan");
    const suffix = count > 1 ? " · " + count + " 张" : "";
    return <>
        {ai && <Button block disabled={busy} onClick={() => run("realesrgan")}>{engines.realesrgan}{suffix}</Button>}
        {local.isFetching && !ai && <small role="status">正在检测本机超分模型…</small>}
        {!ai && !local.isFetching && <LocalToolInstall id="upscale" disabled={busy} />}
        <Button block disabled={busy} onClick={() => run("resize2x")}>本地放大 2×（插值）{suffix}</Button>
    </>;
}
