import { App, Button } from "antd";
import { BookOpen, Download } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { getSkillBundle } from "@/services/api/skills";
import { reportOwnedMediaSave, saveOwnedOrBrowserBlob } from "@/services/desktop-media-save";
import { buildSkillPackageZip, skillPackageDownloadName, skillPackageFiles } from "@/pages/skills/skill-package-files";

export function AssistantSkillDraftCard({ draft, canvasId, onEdit }: { draft: { skillId: string; skillName: string }; canvasId?: string; onEdit?: (skillId: string) => void }) {
    const { message } = App.useApp();
    const [exporting, setExporting] = useState(false);
    const params = new URLSearchParams({ tab: "skills", skillTab: "mine", localSkillId: draft.skillId });

    const exportSkill = async () => {
        setExporting(true);
        try {
            const { bundle } = await getSkillBundle(draft.skillId);
            const archive = await buildSkillPackageZip(bundle, await skillPackageFiles(bundle));
            await reportOwnedMediaSave(message, saveOwnedOrBrowserBlob(skillPackageDownloadName(bundle.name), archive));
        } catch (error) {
            message.error(error instanceof Error ? error.message : "无法导出技能包");
        } finally {
            setExporting(false);
        }
    };

    return <section className="canvas-assistant-card canvas-assistant-skill-draft" aria-label="已保存为私人技能">
        <strong><BookOpen size={15} aria-hidden />{draft.skillName}</strong>
        <span className="canvas-assistant-meta">已保存为私人技能</span>
        <div className="canvas-assistant-skill-draft-actions">
            <Link to={`/tools?${params}`} state={{ originCanvasId: canvasId }}>查看或编辑技能</Link>
            {onEdit && <Button size="small" onClick={() => onEdit(draft.skillId)}>编辑技能包</Button>}
            <Button size="small" type="text" icon={<Download size={14} />} loading={exporting} onClick={() => void exportSkill()}>导出技能包</Button>
        </div>
    </section>;
}
