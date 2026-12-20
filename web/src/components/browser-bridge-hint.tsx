import { useState } from "react";
import type { BrowserImageIssue } from "@/services/tool-generation/tool-channels";
import { getDesktopAppBinding } from "@/services/desktop-runtime";

export const extensionLocationError = "无法定位扩展，请使用包含浏览器扩展的桌面安装包。";

export function BrowserBridgeHint({ issue }: { issue: BrowserImageIssue }) {
    const [failed, setFailed] = useState(false);
    const reveal = getDesktopAppBinding()?.RevealBrowserExtension;
    if (issue === "offline") return <>浏览器桥接已配对，当前未连接。打开已绑定的浏览器，仍未恢复时到「设置 → CLI 接入 → Google Flow」点「一键绑定」。</>;
    if (issue === "catalog") return <>浏览器已连接，部分图片模型列表还没返回。请到「设置 → CLI 接入」选择对应网页渠道，点「检查网页」。</>;
    return <>
        Flow 还不能接收原图。请重新加载 0.1.42 或更新版的 Cat’s TV 浏览器桥接。若之前选了旧文件夹，请用「加载已解压的扩展」选择新版目录。
        {reveal && <button type="button" onClick={async () => {
            try { await reveal(); setFailed(false); }
            catch { setFailed(true); }
        }}>定位扩展</button>}
        {failed && extensionLocationError}
    </>;
}
