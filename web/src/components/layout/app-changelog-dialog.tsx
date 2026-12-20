import { motion, useReducedMotion } from "motion/react";
import { ChevronDown } from "lucide-react";

import { appChangelogZh } from "@/components/layout/app-changelog.zh";
import { AppModal } from "@/components/ui/product/app-modal/app-modal";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { PRODUCT_NAME, productVersionLabel } from "@/lib/product-brand";

export function AppChangelogDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const reducedMotion = useReducedMotion();
    const version = `v${__APP_VERSION__.replace(/^v/, "")}`;
    const publishedNotes = appChangelogZh.filter((entry) => entry.version.localeCompare(version, undefined, { numeric: true }) <= 0);
    const notes = publishedNotes[0]?.version === version
        ? publishedNotes
        : [{ version, changes: [] }, ...publishedNotes];

    return (
        <AppModal
            rootClassName="app-spatial-modal app-changelog-modal"
            title={<div className="app-changelog-heading"><span>{PRODUCT_NAME} 更新日志</span><span className="app-changelog-heading-version">{productVersionLabel(version)}</span></div>}
            open={open}
            width={680}
            flush
            footer={null}
            onCancel={onClose}
            modalRender={(node) => (
                <motion.div initial={reducedMotion ? false : { opacity: 0, y: 14, scale: 0.975 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: aceternityMotion.duration.panel, ease: aceternityMotion.easing.enter }}>
                    {node}
                </motion.div>
            )}
        >
            <div className="app-changelog-scroll thin-scrollbar">
                {notes.map((entry, index) => (
                    <details className="app-changelog-release" key={entry.version} open={index === 0 ? true : undefined}>
                        <summary className="app-changelog-release-summary">
                            <span>{index === 0 ? "本次更新" : productVersionLabel(entry.version)}</span>
                            <ChevronDown className="app-changelog-chevron" aria-hidden="true" />
                        </summary>
                        <ul className="app-changelog-list">
                            {entry.changes.length === 0 && <li>当前版本的更新内容将在发布后提供。</li>}
                            {entry.changes.map(({ title, text }) => (
                                <li key={title}><strong>{title}</strong>{text}</li>
                            ))}
                        </ul>
                    </details>
                ))}
            </div>
        </AppModal>
    );
}
