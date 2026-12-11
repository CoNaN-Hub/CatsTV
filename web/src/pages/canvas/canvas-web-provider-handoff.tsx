import { Button, Input } from "antd";
import { Copy, ExternalLink, FolderOpen } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { webCreationProviders, type CanvasWebProvider } from "@/lib/creation-channels";

import "./canvas-web-provider-handoff.css";

export type { CanvasWebProvider } from "@/lib/creation-channels";

export function OpenProviderPage({ url, children }: { url: string; children: ReactNode }) {
    return <Button icon={<ExternalLink size={15} aria-hidden />} href={url} target="_blank" rel="noopener noreferrer"
        onClick={event => {
            if (!window.runtime?.BrowserOpenURL) return;
            event.preventDefault();
            window.runtime.BrowserOpenURL(url);
        }}>{children}</Button>;
}

type CanvasWebProviderHandoffProps = {
    provider: CanvasWebProvider;
    canvasId: string;
    canvasTitle: string;
    prompt: string;
    onImportFiles: (files: File[], provider: CanvasWebProvider) => Promise<void>;
    onImportText: (text: string, provider: CanvasWebProvider) => void | Promise<void>;
};

export function CanvasWebProviderHandoff(props: CanvasWebProviderHandoffProps) {
    return <WebProviderPanel key={`${props.canvasId}:${props.provider}`} {...props} />;
}

type ImportKind = "files" | "text";

function WebProviderPanel({ provider, canvasTitle, prompt, onImportFiles, onImportText }: CanvasWebProviderHandoffProps) {
    const site = webCreationProviders[provider];
    const [draft, setDraft] = useState(prompt);
    const [files, setFiles] = useState<File[]>([]);
    const [text, setText] = useState("");
    const [status, setStatus] = useState<{ text: string; error?: boolean }>();
    const [busy, setBusy] = useState<ImportKind>();
    const pendingImport = useRef(false);
    const fileInput = useRef<HTMLInputElement>(null);
    const promptField = useRef<HTMLTextAreaElement>(null);

    async function copyPrompt() {
        if (!draft.trim()) return;
        try {
            await navigator.clipboard.writeText(draft);
            setStatus({ text: "提示词已复制" });
        } catch {
            promptField.current?.focus();
            promptField.current?.select();
            setStatus({ text: "提示词已选中，请手动复制" });
        }
    }

    async function importResult(kind: ImportKind) {
        if (pendingImport.current || (kind === "files" ? !files.length : !text.trim())) return;
        pendingImport.current = true;
        setBusy(kind);
        setStatus(undefined);
        try {
            if (kind === "files") {
                await onImportFiles(files, provider);
                setFiles([]);
                setStatus({ text: "已导入素材" });
            } else {
                await onImportText(text, provider);
                setText("");
                setStatus({ text: "已导入文本" });
            }
        } catch (error) {
            setStatus({ text: error instanceof Error && error.message ? error.message : "导入失败，请重试", error: true });
        } finally {
            pendingImport.current = false;
            setBusy(undefined);
        }
    }

    return <div className="canvas-web-provider-handoff" data-canvas-keyboard-scope>
        <div className="canvas-web-provider-handoff-launch">
            <p>在浏览器打开渠道，粘贴提示词并生成结果。</p>
            <div className="canvas-web-provider-handoff-actions">
                <OpenProviderPage url={site.url}>打开 {site.name}</OpenProviderPage>
                <Button disabled={!draft.trim()} icon={<Copy size={15} aria-hidden />} onClick={() => void copyPrompt()}>复制提示词</Button>
            </div>
            <textarea ref={promptField} aria-label="当前提示词" placeholder="在这里写提示词，复制到网页生成" className="canvas-web-provider-handoff-prompt"
                rows={2} value={draft} onChange={event => setDraft(event.currentTarget.value)} />
        </div>
        <section className="canvas-web-provider-handoff-results" aria-label="导入结果">
            <h3>导入到{canvasTitle || "当前画布"}</h3>
            <div className="canvas-web-provider-handoff-actions">
                <input ref={fileInput} hidden type="file" multiple accept="image/*,video/*,audio/*" aria-label="选择结果文件" disabled={Boolean(busy)}
                    onChange={event => {
                        const selected = Array.from(event.currentTarget.files || []);
                        if (selected.length) setFiles(selected);
                        event.currentTarget.value = "";
                    }} />
                <Button icon={<FolderOpen size={15} aria-hidden />} disabled={Boolean(busy)} onClick={() => fileInput.current?.click()}>选择已下载的素材</Button>
                <Button disabled={Boolean(busy) || !files.length} loading={busy === "files"} onClick={() => void importResult("files")}>导入素材</Button>
            </div>
            {files.length ? <ul aria-label="待导入素材">{files.map((file, index) => <li key={`${file.name}:${index}`}>{file.name}</li>)}</ul> : null}
            <Input.TextArea aria-label="粘贴文本结果" placeholder="粘贴文本结果" value={text} disabled={Boolean(busy)} rows={3} onChange={event => setText(event.target.value)} />
            <div className="canvas-web-provider-handoff-actions">
                <Button disabled={Boolean(busy) || !text.trim()} loading={busy === "text"} onClick={() => void importResult("text")}>导入文本</Button>
            </div>
        </section>
        {status ? <p role={status.error ? "alert" : "status"}>{status.text}</p> : null}
    </div>;
}
