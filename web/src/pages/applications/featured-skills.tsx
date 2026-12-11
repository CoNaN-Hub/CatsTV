import { Alert, Button, Skeleton } from "antd";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { getSkill, type Skill } from "@/services/api/skills";
import waterTower from "../../../../assets/readme/beeftv-agent-drama-scene-water-tower.webp";
import laodao from "../../../../assets/readme/beeftv-agent-drama-role-laodao.webp";
import xiaoman from "../../../../assets/readme/beeftv-agent-drama-role-xiaoman.webp";
import seedanceFrame from "../../../../assets/readme/beeftv-agent-drama-shot-4-poster.webp";
import { CatalogSectionHeading } from "./catalog-controls";
import { skillsSearch } from "./navigation";

const productionSkillId = "14811816970252";
const featuredTemplates = [
    { id: "novel-to-manju-agent", cover: laodao, category: "小说改编 · 漫剧", summary: "从原文对白、角色弧光到漫剧分镜与资产设定。" },
    { id: "ai-drama-reference-art", cover: xiaoman, category: "短剧 · 视觉设定", summary: "为短剧编写角色四面板与场景九宫格参考图提示词。" },
    { id: "seedance-clip-writer", cover: seedanceFrame, category: "Seedance · 视频", summary: "把镜头、动作和声音转为 Seedance 视频提示词。" },
] as const;

export function FeaturedSkills({ query }: { query: string }) {
    const [params] = useSearchParams();
    const { state } = useLocation();
    const [skills, setSkills] = useState<Skill[]>([]);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [revision, setRevision] = useState(0);

    useEffect(() => {
        let stale = false;
        setLoading(true);
        const ids = [productionSkillId, ...featuredTemplates.map(({ id }) => id)];
        void Promise.allSettled(ids.map((id) => getSkill(id))).then((results) => {
            if (stale) return;
            setSkills(results.flatMap((result) => result.status === "fulfilled" ? [result.value.skill] : []));
            setFailed(results.some((result) => result.status === "rejected"));
            setLoading(false);
        });
        return () => { stale = true; };
    }, [revision]);

    const featured = skills.find(({ skillId }) => skillId === productionSkillId);
    const keyword = query.trim().toLocaleLowerCase();
    const matchedFeature = featured && (!keyword || [featured.skillName, featured.description].some((text) => text.toLocaleLowerCase().includes(keyword)));
    const openSkill = (localSkillId: string) => ({ search: skillsSearch(params, "market", { localSkillId }).toString() });

    return <>
        {matchedFeature ? <section className="applications-feature" aria-labelledby="applications-feature-title">
            <div className="applications-feature-copy">
                <p className="applications-feature-label">{featured.effectiveUser.name} / 短片制作</p>
                <h2 id="applications-feature-title">{featured.skillName}</h2>
                <p>从一句创意，到有分镜、声音与字幕的可编辑短片。</p>
                <Link className="applications-feature-action" to={openSkill(featured.skillId)} state={state}>查看技能<ArrowUpRight aria-hidden /></Link>
            </div>
            <img className="applications-feature-image" src={waterTower} alt="" width={720} height={1282} />
        </section> : loading && !keyword ? <Skeleton.Button className="applications-feature-skeleton" block active /> : null}

        {!keyword ? <section className="applications-discovery-section" aria-labelledby="applications-featured-templates">
            <CatalogSectionHeading id="applications-featured-templates" title="推荐技能" tab="skills" linkLabel="查看全部技能" />
            {failed ? <Alert type="warning" showIcon title="有些精选技能暂时无法读取" action={<Button size="small" disabled={loading} onClick={() => setRevision((value) => value + 1)}>重试</Button>} /> : null}
            {loading && !skills.length ? <Skeleton active paragraph={{ rows: 2 }} /> : <div className="applications-discovery-grid">
                {featuredTemplates.map(({ id, cover, category, summary }) => {
                    const skill = skills.find(({ skillId }) => skillId === id);
                    if (!skill) return null;
                    return <Link className="applications-skill-card" to={openSkill(skill.skillId)} state={state} key={id} aria-label={`查看${skill.skillName}`}>
                        <img src={cover} alt="" className="applications-skill-cover" data-cover={id} />
                        <div className="applications-skill-copy">
                            <p className="applications-skill-kind">{category}</p>
                            <h3 title={skill.skillName}>{skill.skillName}</h3>
                            <p>{summary}</p>
                        </div>
                    </Link>;
                })}
            </div>}
        </section> : null}
    </>;
}
