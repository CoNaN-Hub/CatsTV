import { cleanupLabel, cleanupOptions, useSkillCleanup } from "./use-skill-cleanup";
import { formatCatalogCopy, PRODUCT_NAME } from "@/lib/product-brand";
import { App, Alert, Button, Dropdown, Select, Skeleton, Tooltip, type MenuProps } from "antd";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router";
import { PaginationBar } from "@/components/layout/workspace-page";
import { AppModal } from "@/components/ui/product/app-modal";
import { CatalogToolbar } from "@/pages/applications/catalog-controls";
import { skillsSearch, type SkillTab } from "@/pages/applications/navigation";
import { addSkill, listLocalSkills, getSkill, installGitHubSkill, likeSkill, listSkills, removeSkill, syncSkill, unlikeSkill, type Skill } from "@/services/api/skills";
import { forkSkill, getInstalledVersions, getMarketRelease, getPublicSkillsAbout, installMarketRelease, rollbackSkill, searchPublicSkillMarket, searchSkillMarket, type InstalledVersion, type MarketItem, type MarketRelease, type PublicMarketSkill } from "@/services/api/skill-market";
import { PublicSkillCard, SkillCard } from "./skill-market-cards";
import { SkillEditorDrawer } from "./skill-editor-drawer";
import { SkillInstallModal } from "./skill-install-modal";
import { SkillDetailModal } from "./skill-detail-drawer";
import { SkillMarketInstallConfirmModal, isOfficialBuiltinMarketSkill, type SkillMarketInstallConfirmRequest } from "./skill-market-install-confirm-modal";
import { SkillPublishingPanel } from "./publishing-panel";
import { MarketFilePreview } from "./market-file-preview";
import { SkillFileDetails } from "./skill-file-details";
import { skillFailureMessage } from "./skill-feedback";
import { canInstallMarketRelease, groupPublicSkills, isPublicMarketSkillInstalled, marketInstallationState, releaseUnsupportedReasons, requirementLabel } from "./market-copy";
import { BookOpen, ChevronDown, ExternalLink, MoreHorizontal, Plus, RefreshCw, Store } from "lucide-react";
import { Switch } from "@/components/ui/base/switch";
import { fallbackSkillCategories, formatSkillCount, skillOrigin } from "./skill-catalog";
import "./marketplace.css";

const SKILL_PAGE_SIZE = 20;
type InstallTarget = MarketItem | MarketRelease | PublicMarketSkill;

export default function SkillMarketplace({ query = "", search }: { query?: string; search?: ReactNode }) {
    const { message } = App.useApp();
    const [params, setParams] = useSearchParams();
    const { state: navigationState } = useLocation();
    const listTab = params.get("skillTab");
    const releaseLink = params.get("skillId") && params.get("releaseId");
    const tab: SkillTab = listTab === "publish" ? "publish" : listTab === "market" || releaseLink ? "market" : "mine";
    const publicDirectory = tab === "market" && !releaseLink && params.get("skillSource") === "public";
    const marketSkillId = tab === "market" ? params.get("skillId") : null;
    const marketReleaseId = tab === "market" ? params.get("releaseId") : null;
    const localSkillId = tab !== "publish" ? params.get("localSkillId") : null;
    const createFromLink = params.get("create") === "1";
    const [items, setItems] = useState<MarketItem[]>([]);
    const [publicItems, setPublicItems] = useState<PublicMarketSkill[]>([]);
    const [marketNotice, setMarketNotice] = useState("");
    const [publicDetail, setPublicDetail] = useState<PublicMarketSkill | null>(null);
    const [installed, setInstalled] = useState<Skill[]>([]);
    const [installedLoading, setInstalledLoading] = useState(true);
    const [installedError, setInstalledError] = useState("");
    const [installingRelease, setInstallingRelease] = useState("");
    const installing = useRef(false);
    const [local, setLocal] = useState<Skill[]>([]);
    const pageContext = `${publicDirectory ? "public" : tab}:${query}`;
    const [pagination, setPagination] = useState({ context: pageContext, page: 1 });
    const page = pagination.context === pageContext ? pagination.page : 1;
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [revision, setRevision] = useState(0);
    const [mutating, setBusy] = useState(false);
    const [detailLoading, setDetailLoading] = useState(false);
    const busy = mutating || detailLoading;
    const [release, setRelease] = useState<MarketRelease | null>(null);
    const [detail, setDetail] = useState<Skill | null>(null);
    const [edit, setEdit] = useState<Skill | null>(null);
    const [editorOpen, setEditorOpen] = useState(false);
    const [installOpen, setInstallOpen] = useState(false);
    const [pendingInstall, setPendingInstall] = useState<{ request: SkillMarketInstallConfirmRequest; onRun: () => void } | null>(null);
    const [versions, setVersions] = useState<{ skill: Skill; items: InstalledVersion[] } | null>(null);
    const [versionId, setVersionId] = useState("");
    const listRef = useRef<HTMLDivElement>(null);
    const reload = useCallback(() => setRevision(n => n + 1), []);
    const changeTab = (next: SkillTab, details?: Record<string, string>) => {
        setParams((previous) => skillsSearch(previous, next, details), { state: navigationState });
        if (next !== tab || details?.q !== undefined || details?.skillSource || publicDirectory) {
            setPagination({ context: `${details?.skillSource ?? next}:${details?.q ?? query}`, page: 1 });
        }
    };
    useEffect(() => {
        if (tab === "publish") return;
        let stale = false;
        setLoading(true); setError("");
        const timer = setTimeout(() => {
            const clampPage = (nextTotal: number) => {
                setTotal(nextTotal);
                const maxPage = Math.max(1, Math.ceil(nextTotal / SKILL_PAGE_SIZE));
                if (page > maxPage) { setPagination({ context: pageContext, page: maxPage }); return false; }
                return true;
            };
            const load = async () => {
                if (tab === "mine") {
                    const result = await listSkills({ scope: "mine", page, pageSize: SKILL_PAGE_SIZE, search: query });
                    if (!stale && clampPage(result.totalCount)) setLocal(result.skills);
                } else if (publicDirectory) {
                    const result = await searchPublicSkillMarket(query);
                    if (stale) return;
                    setPublicItems(result.items || []);
                    setMarketNotice(result.notice || "");
                } else {
                    const result = await searchSkillMarket(query, page);
                    if (stale || !clampPage(result.total)) return;
                    setMarketNotice(result.offline ? "暂时无法连接在线市场，当前显示内置 Skill。可稍后刷新重试。" : "");
                    const entries = result.items || [];
                    setItems(query.trim() ? entries : entries.filter(item => item.skillId !== "official-interview-outline"));
                }
            };
            void load().catch(e => { if (!stale) setError(e.message || "暂时无法读取技能"); }).finally(() => { if (!stale) setLoading(false); });
        }, 200);
        return () => { stale = true; clearTimeout(timer); };
    }, [tab, publicDirectory, page, pageContext, query, revision]);
    useEffect(() => {
        if (tab !== "market") return;
        let stale = false;
        setInstalledLoading(true);
        setInstalledError("");
        void (async () => {
            const skills = await listLocalSkills();
            if (!stale) setInstalled(skills.filter(skill => skill.isInstalled !== false));
        })().catch(error => { if (!stale) setInstalledError(skillFailureMessage(error, "无法读取安装状态", "请刷新Skill 市场后重试。")); })
            .finally(() => { if (!stale) setInstalledLoading(false); });
        return () => { stale = true; };
    }, [tab, revision]);
    useEffect(() => {
        setRelease(null);
        setDetail(null);
        if (!localSkillId && !(marketSkillId && marketReleaseId)) {
            setDetailLoading(false);
            return;
        }
        let stale = false;
        setDetailLoading(true);
        const detailRequest = localSkillId
            ? getSkill(localSkillId).then(({ skill }) => { if (!stale) setDetail(skill); })
            : getMarketRelease(marketSkillId!, marketReleaseId!).then(value => { if (!stale) setRelease(value); });
        void detailRequest.catch(e => {
            if (!stale) message.error(skillFailureMessage(e, localSkillId ? "无法打开技能详情" : "无法打开技能版本", "请刷新技能目录后重新打开。"));
        }).finally(() => { if (!stale) setDetailLoading(false); });
        return () => { stale = true; };
    }, [localSkillId, marketSkillId, marketReleaseId, message, revision]);

    useEffect(() => {
        if (!createFromLink) return;
        setEdit(null);
        setEditorOpen(true);
        setParams((previous) => {
            const next = new URLSearchParams(previous);
            next.delete("create");
            return next;
        }, { replace: true, state: navigationState });
    }, [createFromLink, navigationState, setParams]);
    const action = async (work: () => Promise<unknown>, done?: string, failure = "操作未完成", nextStep = "请保留当前内容，稍后重试。") => {
        setBusy(true);
        try { await work(); if (done) { message.success(done); reload(); } } catch (e) { message.error(skillFailureMessage(e, failure, nextStep)); } finally { setBusy(false); }
    };
    const openLocal = (skill: Skill) => changeTab("mine", { localSkillId: skill.skillId });
    const closeLocal = () => { setDetail(null); changeTab(tab); };
    const openEditor = (skill?: Skill) => {
        if (localSkillId) closeLocal();
        setEdit(skill || null);
        setEditorOpen(true);
    };
    const openRelease = (skillId: string, releaseId: string) => changeTab("market", { skillId, releaseId });
    const cleanup = useSkillCleanup(() => {
        if (localSkillId) closeLocal();
        reload();
    });
    const showVersions = async (skill: Skill) => action(async () => { const value = await getInstalledVersions(skill.skillId); setVersions({ skill, items: value.versions }); setVersionId(skill.versionId); }, undefined, "无法读取历史版本", "请关闭版本窗口后重试。");
    const toggleSkill = (skill: Skill) => void action(async () => {
        const change = skill.isAdded ? removeSkill : addSkill;
        const result = await change(skill.skillId);
        if (localSkillId === skill.skillId) setDetail(result.skill);
    }, skill.isAdded ? "已停用，不再供助手选择" : "已启用");
    const requestInstall = (target: InstallTarget, showMine: boolean) => {
        const github = "source" in target;
        const install = () => {
            if (installing.current) return;
            installing.current = true;
            setInstallingRelease(github ? target.id : target.releaseId);
            void action(async () => {
                const { skill } = github ? await installGitHubSkill({
                    url: target.sourceUrl || `https://github.com/${target.source}`,
                    subdir: target.skillId,
                    tag: "others",
                    isPrivate: true,
                    autoUpdate: true,
                }) : await installMarketRelease(target.skillId, target.releaseId);
                setInstalled(previous => [skill, ...previous.filter(item => item.skillId !== skill.skillId)]);
                if (showMine) {
                    setPublicDetail(null);
                    setRelease(null);
                    changeTab("mine", { q: "" });
                }
            }, "已保存到「我的 Skill」", "安装未完成", github ? "请检查网络连接或仓库地址后重试。" : "请查看技能详情，检查使用条件后重试。")
                .finally(() => { installing.current = false; setInstallingRelease(""); });
        };
        if (!github && isOfficialBuiltinMarketSkill(target, installed)) {
            install();
            return;
        }
        setPendingInstall({
            onRun: install,
            request: github ? {
                skillId: target.skillId,
                name: target.name,
                sourceRepo: target.source,
                sourceLabel: "公共技能目录",
                description: target.description || `来自 GitHub 仓库 ${target.source}（${formatSkillCount(target.installs)} 次安装）`,
            } : { ...target, isUpdate: marketInstallationState(target, installed) === "update" },
        });
    };
    const openPublicSkill = (item: PublicMarketSkill) => {
        setPublicDetail(item);
        if (!item.description) {
            void getPublicSkillsAbout([item.id]).then((res) => {
                const desc = res.about?.[item.id];
                if (!desc) return;
                setPublicItems((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, description: desc } : entry)));
                setPublicDetail((prev) => (prev && prev.id === item.id ? { ...prev, description: desc } : prev));
            }).catch(() => {});
        }
    };
    const releaseInstallation = release ? marketInstallationState(release, installed) : "install";
    const releaseItem = release ? items.find(item => item.skillId === release.skillId && item.releaseId === release.releaseId) : undefined;
    const releaseUnsupported = release ? releaseUnsupportedReasons(release, releaseItem?.compatibility) : [];
    const publicDetailInstalled = publicDetail ? isPublicMarketSkillInstalled(publicDetail, installed) : false;
    const publicGroups = publicDirectory ? groupPublicSkills(publicItems) : [];
    const empty = tab === "mine" ? total === 0 : publicDirectory ? publicGroups.length === 0 : items.length === 0;
    const renderToolbar = ({ actions, createItems }: { actions: ReactNode; createItems: MenuProps["items"] }) => (
        <CatalogToolbar<SkillTab>
            label="技能分类" choices={[{ value: "mine", label: "我的 Skill" }, { value: "market", label: "Skill 市场" }]}
            current={tab} onChange={changeTab}
            filters={<>{search}{tab === "market" ? <Dropdown trigger={["click"]} menu={{
                selectable: true,
                selectedKeys: [publicDirectory ? "public" : "catstv"],
                items: [{ key: "catstv", label: `${PRODUCT_NAME} 市场` }, { key: "public", label: "公共技能目录" }],
                onClick: ({ key }) => changeTab("market", key === "public" ? { skillSource: "public" } : {}),
            }}><Button type="text">{publicDirectory ? "公共技能目录" : "更多来源"}<ChevronDown size={14} aria-hidden /></Button></Dropdown>
                : tab === "publish" ? <strong className="skill-publication-label">我的投稿</strong> : null}</>}
            actions={<>{actions}<Dropdown trigger={["click"]} menu={{ items: createItems }}>
                <Button type="primary" icon={<Plus className="size-4" />}>新建</Button>
            </Dropdown>
                {tab !== "publish" && <Dropdown trigger={["click"]} menu={{ items: [
                    { key: "publish", label: "我的投稿", onClick: () => changeTab("publish") },
                ] }}><button className="assets-header-compact-button" type="button" aria-label="更多技能操作" title="更多技能操作"><MoreHorizontal size={17} /></button></Dropdown>}
            </>}
        />
    );
    return <div className="skill-market-page">
        {tab === "publish" ? <SkillPublishingPanel query={query} planId={params.get("planId") || undefined} renderHeader={renderToolbar} /> : <>
            {renderToolbar({
                actions: <button type="button" className="assets-header-compact-button" aria-label="刷新技能" title="刷新技能" disabled={loading} aria-busy={loading} onClick={reload}><RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} /></button>,
                createItems: [
                    { key: "create", label: "创建技能", onClick: () => openEditor() },
                    { key: "import", label: "导入文件", onClick: () => setInstallOpen(true) },
                ],
            })}
            <div ref={listRef} className="skill-market-content">
            {tab === "market" && !loading && !error && marketNotice ? <Alert type="info" showIcon title={marketNotice} className="mb-3" /> : null}
            {error ? <Alert type="error" showIcon title={error} action={<Button size="small" onClick={reload}>重试</Button>} /> : loading ? <Skeleton active paragraph={{ rows: 6 }} /> : <>
                {tab === "market" && installedError ? <Alert type="warning" showIcon title={installedError} className="mb-4" action={<Button size="small" onClick={reload}>重试</Button>} /> : null}
                <div className="skill-market-cards">
                {publicDirectory ? publicGroups.map(sources => (
                    <PublicSkillCard key={sources[0].name} sources={sources} installed={installed}
                        disabled={busy || installedLoading || Boolean(installedError)} installing={installingRelease}
                        open={openPublicSkill} install={item => requestInstall(item, false)} />
                )) : tab === "market" ? items.map(item => {
                    const installation = marketInstallationState(item, installed);
                    const installLabel = installation === "installed" ? "已安装" : installation === "update" ? "更新" : "安装";
                    const itemUnsupported = releaseUnsupportedReasons(item);
                    const isOfficial = isOfficialBuiltinMarketSkill(item, installed);
                    return <SkillCard key={`${item.skillId}/${item.releaseId}`} name={item.name} icon={Store}
                        onOpen={() => openRelease(item.skillId, item.releaseId)}
                        origin={<Tooltip title={isOfficial ? `${PRODUCT_NAME} 官方内置技能` : `作者：${formatCatalogCopy(item.author || "未提供", "author")}`}><span className="skill-origin-label">{isOfficial ? "官方" : "市场"}</span></Tooltip>}>
                        <Button type="primary" size="small" aria-label={`${installLabel}${item.name}`} loading={installingRelease === item.releaseId}
                            disabled={!canInstallMarketRelease({ busy, installedLoading, installedError, installation, unsupportedReasons: itemUnsupported })}
                            onClick={() => requestInstall(item, false)}>{installLabel}</Button>
                    </SkillCard>;
                }) : local.map(skill => {
                    const origin = skillOrigin(skill);
                    return <SkillCard key={skill.skillId} name={skill.skillName} icon={BookOpen}
                        onOpen={() => openLocal(skill)}
                        origin={<Tooltip title={origin.hint}><span className="skill-origin-label">{origin.label}</span></Tooltip>}>
                        {skill.isInstalled === false ? <Button size="small" disabled={busy} onClick={() => toggleSkill(skill)}>重新安装</Button> :
                        <label className="skill-market-toggle"><span>{skill.isAdded ? "已启用" : "已停用"}</span><Switch size="sm" aria-label={`启用${skill.skillName}`} checked={skill.isAdded} disabled={busy} onChange={() => toggleSkill(skill)} /></label>}
                        <Dropdown trigger={["click"]} menu={{ items: [
                            ...(skill.sourceType === "market" ? [
                                { key: "updates", label: "检查更新", onClick: () => changeTab("market", { q: skill.skillName }) },
                                { key: "versions", label: "历史版本", onClick: () => void showVersions(skill) },
                                { key: "fork", label: "创建私人副本", onClick: () => void action(async () => openEditor((await forkSkill(skill.skillId)).skill), "已创建私人副本") },
                            ] : skill.sourceType === "builtin" && !skill.isOwner ? [
                                { key: "fork", label: "创建私人副本", onClick: () => void action(async () => openEditor((await forkSkill(skill.skillId)).skill), "已创建私人副本") },
                            ] : [
                                { key: "edit", label: "编辑技能", onClick: () => void action(async () => openEditor((await getSkill(skill.skillId)).skill), undefined, "无法打开技能编辑", "请刷新“我的 Skill”后重新打开。") },
                                { key: "publish", label: "分享投稿", onClick: () => changeTab("publish", { skillId: skill.skillId }) },
                            ]),
                            ...cleanupOptions(skill).map(key => ({ key, label: cleanupLabel[key], danger: key === "delete", onClick: () => cleanup(skill, key) })),
                        ] }}><Button type="text" size="small" aria-label={`管理${skill.skillName}`} disabled={busy} icon={<MoreHorizontal className="size-4" />} /></Dropdown>
                    </SkillCard>;
                })}
                </div>
                {empty ? <p className="skill-market-empty">{tab === "mine" && !query.trim() ? "还没有技能。可以从市场安装，或导入自己的 SKILL.md。" : "没有找到匹配的技能。"}</p> : null}
            </>}
            </div>
            {!publicDirectory && !loading && !error ? <PaginationBar current={page} pageSize={SKILL_PAGE_SIZE} total={total} pageSizeOptions={[SKILL_PAGE_SIZE]} itemLabel="项" onChange={(next) => {
                setPagination({ context: pageContext, page: next });
                listRef.current?.scrollIntoView({ block: "start" });
            }} /> : null}
        </>}
        <AppModal flush scrollBody className="skill-release-dialog" wrapClassName="skill-release-wrap" open={Boolean(release)} title={release?.name || "技能详情"} onCancel={() => { setRelease(null); changeTab("market"); }} footer={<Button type="primary" loading={busy} disabled={!canInstallMarketRelease({ busy, installedLoading, installedError, installation: releaseInstallation, unsupportedReasons: releaseUnsupported })} onClick={() => { if (release) requestInstall(release, true); }}>{releaseInstallation === "installed" ? "已安装" : releaseInstallation === "update" ? "更新此版本" : "安装此版本"}</Button>} width="min(760px, calc(100vw - 32px))">
            {release ? <div className="skill-market-preview" tabIndex={0} role="region" aria-label="技能详情内容">
                <div className="skill-release-overview">
                    <dl className="skill-release-metadata">
                        <div><dt>版本</dt><dd>{release.versionLabel}</dd></div>
                        <div><dt>作者</dt><dd>{formatCatalogCopy(release.author || "未提供", "author")}</dd></div>
                        <div><dt>许可</dt><dd>{release.license}</dd></div>
                    </dl>
                    <p className="skill-release-description">{formatCatalogCopy(release.description || "")}</p>
                </div>
                <div className="skill-release-sections">
                    <section className="skill-release-section" aria-label="使用条件">
                        <details open={releaseUnsupported.length > 0}><summary>使用条件</summary>
                            <p>{release.requirements.length ? release.requirements.map(requirementLabel).join("、") : "没有额外工具要求"}</p>
                            {release.requirementNotes ? <p>{release.requirementNotes}</p> : null}
                            {releaseUnsupported.length ? <p className="skill-market-warning">当前环境不满足：{releaseUnsupported.join("、")}</p> : null}
                            {release.requirements.some(value => value.startsWith("model.")) ? <Alert type="info" title="使用前需要在模型配置中选择支持所需理解能力的模型。安装不代表这些条件已满足。" /> : null}
                        </details>
                    </section>
                    <section className="skill-release-section">
                        <details className="skill-release-notes"><summary>安装与运行说明</summary>
                            <p>新安装的技能默认启用，可在「我的 Skill」里停用。</p><p>安装后不会自动运行，也不会替你切换模型。后续更新需要再次确认。</p>
                        </details>
                    </section>
                    <MarketFilePreview key={release.releaseId} skillId={release.skillId} releaseId={release.releaseId} />
                    <section className="skill-release-section" aria-label="技能文件与高级信息">
                        <SkillFileDetails files={release.files} info={[{ label: "内容哈希", value: release.contentHash }, { label: "压缩包 SHA-256", value: release.archiveSha256 }, { label: "压缩包大小（字节）", value: release.archiveBytes }, { label: "技能编号", value: release.skillId }, { label: "版本编号", value: release.releaseId }]} />
                    </section>
                </div>
            </div> : null}
        </AppModal>
        <AppModal flush scrollBody className="skill-release-dialog" wrapClassName="skill-release-wrap" open={Boolean(publicDetail)} title={publicDetail?.name || "技能详情"} onCancel={() => setPublicDetail(null)} footer={<Button type="primary" loading={busy || Boolean(publicDetail && installingRelease === publicDetail.id)} disabled={installedLoading || Boolean(installedError) || publicDetailInstalled} onClick={() => { if (publicDetail) requestInstall(publicDetail, true); }}>{publicDetailInstalled ? "已安装" : "安装此技能"}</Button>} width="min(760px, calc(100vw - 32px))">
            {publicDetail ? <div className="skill-market-preview" tabIndex={0} role="region" aria-label="公共技能详情内容">
                <div className="skill-release-overview">
                    <dl className="skill-release-metadata">
                        <div><dt>来源仓库</dt><dd><a href={publicDetail.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">{publicDetail.source}<ExternalLink className="size-3.5" /></a></dd></div>
                        <div><dt>技能标识</dt><dd>{publicDetail.skillId}</dd></div>
                        <div><dt>安装量</dt><dd>{formatSkillCount(publicDetail.installs)}</dd></div>
                    </dl>
                    <p className="skill-release-description">{publicDetail.description || `来自 GitHub 仓库 ${publicDetail.source} 的公开技能。安装后会从该仓库读取 SKILL.md 与附属参考文件。`}</p>
                </div>
                <div className="skill-release-sections">
                    <section className="skill-release-section">
                        <details className="skill-release-notes" open><summary>安装与运行说明</summary>
                            <p>安装时从 GitHub 仓库 {publicDetail.source} 下载技能文件。</p>
                            <p>安装后默认启用，定期从 GitHub 同步更新。可在「我的 Skill」里查看文件、手动同步或停用。</p>
                        </details>
                    </section>
                </div>
            </div> : null}
        </AppModal>
        <AppModal scrollBody open={Boolean(versions)} title="恢复本机历史版本" onCancel={() => setVersions(null)} onOk={() => { if (versions) void action(async () => { await rollbackSkill(versions.skill.skillId, versionId); setVersions(null); }, "已恢复指定版本"); }} okText="恢复此版本" okButtonProps={{ disabled: !versions || versionId === versions.skill.versionId, loading: busy }}>
            <p>恢复后新对话可选择此版本。已有对话保留原先选定的版本。</p><Select className="w-full" value={versionId} onChange={setVersionId} options={versions?.items.map(v => ({ value: v.id, label: `${v.versionLabel} · ${v.createdAt.slice(0, 10)}${v.id === versions.skill.versionId ? "（当前）" : ""}` }))} />
        </AppModal>
        <SkillDetailModal
            skill={detail}
            loading={false}
            mutating={busy}
            categories={fallbackSkillCategories}
            onClose={closeLocal}
            onEdit={openEditor}
            onAdd={toggleSkill}
            onCleanup={cleanup}
            onLike={(skill) => void action(async () => {
                const res = skill.isLike ? await unlikeSkill(skill.skillId) : await likeSkill(skill.skillId);
                setDetail(res.skill);
            })}
            onSync={(skill) => void action(async () => {
                const res = await syncSkill(skill.skillId);
                setDetail(res.skill);
            }, "已同步最新 GitHub 提交", "GitHub 技能同步失败")}
        />
        <SkillEditorDrawer open={editorOpen} skill={edit} onClose={() => setEditorOpen(false)} onSaved={() => { setEditorOpen(false); changeTab("mine"); reload(); }} />
        <SkillInstallModal open={installOpen} onClose={() => setInstallOpen(false)} onManualCreate={() => { setInstallOpen(false); openEditor(); }} onInstalled={() => { setInstallOpen(false); changeTab("mine"); reload(); }} />
        <SkillMarketInstallConfirmModal
            open={Boolean(pendingInstall)}
            request={pendingInstall?.request ?? null}
            loading={busy || Boolean(installingRelease)}
            onCancel={() => setPendingInstall(null)}
            onConfirm={() => {
                if (!pendingInstall) return;
                const { onRun } = pendingInstall;
                setPendingInstall(null);
                onRun();
            }}
        />
    </div>;
}
