import { Button } from "antd";
import { Copy } from "lucide-react";
import { useCopyText } from "@/hooks/use-copy-text";
import { PRODUCT_NAME } from "@/lib/product-brand";
import type { AgentClientRegistration } from "@/services/api/agent-clients";
import { agentClientSetupBlock } from "./agent-client-presentation";

export function AgentConnectPanel({ registration, onClose, verified }: {
    registration: Pick<AgentClientRegistration, "client" | "setup">;
    onClose: () => void;
    verified: boolean;
}) {
    const copyText = useCopyText();
    const setup = agentClientSetupBlock(registration.setup);
    return (
        <div className="agent-connect-panel">
            {setup ? (
                <div className="flex flex-col gap-3 py-1">
                    <p role="status" className="text-sm">{verified ? `已检测到该工具访问 ${PRODUCT_NAME}，连接验证成功。` : `等待工具连接。请运行下方命令或添加配置，再在工具中启用 ${PRODUCT_NAME}。`}</p>
                    <p className="text-xs leading-5 text-muted-foreground">{setup.instruction}</p>
                    <pre>{setup.text}</pre>
                    <div className="flex items-center justify-between gap-3">
                        <p className="min-w-0 text-xs leading-5 text-muted-foreground">这段内容只显示一次，关掉后需要重新连接。</p>
                        <Button size="small" icon={<Copy className="size-3.5" />} onClick={() => copyText(setup.text)}>复制</Button>
                    </div>
                </div>
            ) : (
                <p className="py-2 text-xs text-muted-foreground">没有拿到接入内容，请断开后重新连接。</p>
            )}
            <div className="mt-4 flex justify-end">
                <Button autoInsertSpace={false} onClick={onClose}>完成</Button>
            </div>
        </div>
    );
}
