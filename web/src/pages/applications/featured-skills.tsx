import { App, Button } from "antd";
import { ArrowUpRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { WorkspaceState } from "@/components/layout/workspace-state";
import waterTower from "../../../../assets/readme/beeftv-agent-drama-scene-water-tower.webp";
import laodao from "../../../../assets/readme/beeftv-agent-drama-role-laodao.webp";
import xiaoman from "../../../../assets/readme/beeftv-agent-drama-role-xiaoman.webp";
import seedanceFrame from "../../../../assets/readme/beeftv-agent-drama-shot-4-poster.webp";
import { skillsSearch } from "./navigation";

const production = { id: "14811816970252", title: "剧本资产视频一条龙创作", summary: "从一句创意，到有分镜、声音与字幕的可编辑短片。" };
const templates = [
    { kind: "storyboard", cover: laodao, title: "水塔下的重逢", summary: "从故事和画风出发，编辑两段分镜和对白。" },
    { kind: "character", cover: xiaoman, title: "角色三视图", summary: "先设定角色，再用参考图统一正面、侧面和背面。" },
    { kind: "video", cover: seedanceFrame, title: "光影特写", summary: "从一张首帧图开始，编排视频运镜和动作。" },
] as const;

export function FeaturedSkills({ query, search }: { query: string; search: ReactNode }) {
    const [params] = useSearchParams();
    const { state } = useLocation();
    const navigate = useNavigate();
    const { message } = App.useApp();
    const [creating, setCreating] = useState("");
    const matches = ({ title, summary }: { title: string; summary: string }) =>
        (title + summary).toLowerCase().includes(query.trim().toLowerCase());
    const results = templates.filter(matches);
    const start = async ({ kind, title }: typeof templates[number]) => {
        if (creating) return;
        setCreating(kind);
        try {
            const { createFromTemplate } = await import("./canvas-templates");
            const { id } = await createFromTemplate(kind, title);
            navigate(`/canvas/${encodeURIComponent(id)}`);
        } catch (error) {
            void message.error(error instanceof Error ? error.message : "无法创建画布，请重试");
            setCreating("");
        }
    };

    return <>
        <div className="applications-toolbar"><h2>创作灵感</h2>{search}</div>
        {matches(production) && <section className="applications-feature" aria-labelledby="applications-feature-title">
            <div className="applications-feature-copy">
                <h2 id="applications-feature-title">{production.title}</h2>
                <p>{production.summary}</p>
                <Link className="applications-feature-action" to={{ search: skillsSearch(params, "mine", { localSkillId: production.id, q: "" }).toString() }} state={state}>
                    查看技能<ArrowUpRight aria-hidden />
                </Link>
            </div>
            <img className="applications-feature-image" src={waterTower} alt="" width={720} height={1282} />
        </section>}
        {results.length ? <section aria-labelledby="applications-templates">
            <h2 id="applications-templates">画布模板</h2>
            <div className="applications-discovery-grid">
                {results.map(item => <article className="applications-template" key={item.kind}>
                    <img src={item.cover} alt="" data-cover={item.kind} />
                    <h3>{item.title}</h3>
                    <p>{item.summary}</p>
                    <Button loading={creating === item.kind} disabled={!!creating} onClick={() => void start(item)}>用模板新建画布</Button>
                </article>)}
            </div>
        </section> : !matches(production) && <WorkspaceState title="没有匹配的灵感" />}
    </>;
}
