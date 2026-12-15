import { App } from "antd";
import { deleteSkill, uninstallSkill, type Skill } from "@/services/api/skills";

export type Cleanup = "uninstall" | "delete";

export function cleanupOptions(skill: Skill): Cleanup[] {
    if (skill.sourceType === "plugin") return [];
    const options: Cleanup[] = [];
    if (skill.isInstalled !== false) options.push("uninstall");
    if (skill.isOwner) options.push("delete");
    return options;
}

export const cleanupLabel = { uninstall: "取消安装", delete: "删除" };

export function useSkillCleanup(after: (skill: Skill, operation: Cleanup) => void | Promise<void>) {
    const { modal, message } = App.useApp();
    return (skill: Skill, operation: Cleanup) => {
        const deleting = operation === "delete";
        modal.confirm({
            title: cleanupLabel[operation] + "「" + skill.skillName + "」？",
            content: deleting ? "将删除本机副本、参考文件和全部历史版本，无法撤销。不会删除来源网站的内容。"
                : skill.isOwner ? "助手将不再使用此技能。本机文件和历史版本会保留，可在「我的 Skill」重新安装。"
                    : "将从「我的 Skill」移除，助手不再使用此技能。原始技能不受影响。",
            okText: deleting ? "确认删除" : "确认取消安装",
            cancelText: "返回", okButtonProps: { danger: deleting },
            onOk: async () => {
                try {
                    await (deleting ? deleteSkill : uninstallSkill)(skill.skillId);
                } catch (error) {
                    message.error(error instanceof Error ? error.message : "操作失败，请重试");
                    return;
                }
                await after(skill, operation);
                message.success(deleting ? "已删除本机副本" : "已取消安装");
            },
        });
    };
}
