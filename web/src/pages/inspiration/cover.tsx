import type { LibraryState } from "./use-library";
import { useEffect, useRef, useState } from "react";
import { resolveEmbeddedAssetUrl } from "@/lib/embedded-runtime";
import { listSkillFiles, skillFileRawURL, type Skill } from "@/services/api/skills";
import type { Idea } from "./catalog";
import { FlovaCover } from "./flova-cover";
import externalStills from "./external-stills.jpg";
import stills from "./film-stills.jpg";

// Each frame uses the same crop in both views, with extra space on the sides in the dialog.
const tapNowImages = import.meta.glob<string>("./tapnow-covers/*.jpg", { query: "?url&no-inline", import: "default", eager: true });
// Keep subjects visible when a landscape preview is cropped to a square card.
const cardFocus: Record<string, string> = {
    "animation-studio": "20%", "fish-audio-lab": "100%", "one-take-film": "100%",
    "primordia-character-asset-pack": "0%", "seed-audio-studio": "100%", "minimax-m4-studio": "0%",
};
const frames = [
    "2 2 586 328", "593 2 587 328",
    "2 335 586 327", "593 335 587 327",
    "2 667 586 328", "593 667 587 328",
    "2 1000 586 329", "593 1000 587 329",
];
const themes: [RegExp, number][] = [
    [/音频|audio|配音|播客/i, 15],
    [/AI 博主|舞蹈|MV |节拍/i, 12],
    [/一镜到底|白模|3D 场景/, 3],
    [/storyboard|分镜|追踪|悬疑/i, 0],
    [/character|角色|人设|人物|portrait|造型/i, 1],
    [/color|light(ing)?|色彩|调色|光影|灯光/i, 2],
    [/camera|shot|导演|镜头|运镜|摄影|拍摄/i, 3],
    [/asset|prop\b|道具|服饰|场景|设定|美术/i, 4],
    [/edit|cut|剪辑|声音|音频|音乐|字幕|后期|audio|music/i, 5],
    [/image|prompt|生图|绘画|提示词|插画|图像/i, 6],
    [/video|drama|review|影片|短剧|剧本|审稿|视频|剧集|连续性/i, 7],
];

function illustration(item: Idea) {
    if (item.still !== undefined) return item.still;
    for (const text of [item.title, item.description]) {
        const match = themes.find(([pattern]) => pattern.test(text));
        if (match) return match[1];
    }
    return 3;
}

function sourceImage(item: Idea) {
    if (!item.coverPath || !item.commit) return;
    const path = [item.path, item.coverPath].filter(Boolean).join("/").split("/").map(encodeURIComponent).join("/");
    return "https://raw.githubusercontent.com/" + item.repo + "/" + item.commit + "/" + path;
}

export function Cover({ item, skill, badge, custom }: { custom?: string; item: Idea; skill?: Skill; badge?: boolean }) {
    const [local, setLocal] = useState<string>();
    const [broken, setBroken] = useState<string[]>([]);
    const showcase = skill?.showcaseMedia?.find(m => m.type === "image" && m.showcaseUrl)?.showcaseUrl;
    const asset = item.tapNowId && tapNowImages["./tapnow-covers/" + item.tapNowId + ".jpg"];
    const tapImage = asset && resolveEmbeddedAssetUrl(asset);
    const id = !item.pack && !tapImage && skill && skill.fileCount > 1 ? skill.skillId : undefined;
    useEffect(() => {
        setLocal(undefined);
        if (!id || custom) return;
        let live = true;
        listSkillFiles(id).then(({ files }) => {
            const cover = files.find(file => file.isCover);
            if (live && cover) setLocal(skillFileRawURL(id, cover.path));
        }).catch(() => { /* Keep the repository preview or illustration when offline. */ });
        return () => { live = false; };
    }, [id, skill?.versionId, custom]);

    const url = [custom, showcase, local, tapImage, (item.credit?.provider === "Lovart" || item.credit?.provider === "即梦") && item.credit.poster || undefined, sourceImage(item)].find(src => src && !broken.includes(src));
    const focus = badge && item.tapNowId && url === tapImage ? cardFocus[item.tapNowId] : undefined;
    const frame = illustration(item);
    const turnaround = badge && !url && frame === 1;
    const external = frame >= frames.length;
    const viewBox = external
        ? [(frame % 4) * 418 + 3, Math.floor((frame - frames.length) / 4) * 235 + 3, 412, 229].join(" ")
        : turnaround ? "701 2 343 328" : frames[frame];
    const fallback = <span className="idea-cover">
        {url ? <img key={url} src={url} style={{ objectPosition: focus }} alt="" referrerPolicy="no-referrer" loading={badge ? "lazy" : "eager"}
            onError={() => setBroken(errors => [...errors, url])}/> :
            <svg viewBox={viewBox} preserveAspectRatio={turnaround ? "none" : "xMidYMid slice"} aria-hidden="true">
                <image href={resolveEmbeddedAssetUrl(external ? externalStills : stills)} width={external ? 1672 : 1182} height={external ? 941 : 1331}/>
            </svg>}
        {badge && <span className={turnaround ? "idea-low-badge" : undefined}>Skill</span>}
    </span>;
    const credit = item.credit;
    if ((credit?.provider === "即梦" || credit?.provider === "Lovart") && credit.video && !broken.includes(credit.video) && (!badge || !url)) {
        const video = credit.video;
        return <span className="idea-cover">
            <video key={video} src={video} poster={url} aria-label="示例视频" controls={!badge} muted playsInline preload="metadata"
                onError={() => setBroken(errors => [...errors, video])}/>
            {badge && <span>Skill</span>}
        </span>;
    }
    if (credit && !item.tapNowId && (!credit.provider || credit.provider === "flova") && (!custom || !badge))
        return <FlovaCover key={item.id} title={item.title} custom={custom} credit={credit} badge={badge} fallback={fallback}/>;
    return fallback;
}

export async function resizeCover(file: Blob, format: "image/webp" | "image/png" = "image/webp") {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 15 * 1024 * 1024)
        throw new Error("请选择 15 MB 以内的 PNG、JPG 或 WebP 图片");
    const image = await createImageBitmap(file).catch(() => { throw new Error("无法读取这张图片，请更换文件"); });
    try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法处理封面");
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL(format, 0.88);
    } finally { image.close(); }
}

export function CoverEditor({ state, item, skill }: { state: LibraryState; item: Idea; skill?: Skill }) {
    const input = useRef<HTMLInputElement>(null);
    const custom = state.library.covers?.[item.id];
    const label = custom || item.pack || item.tapNowId || item.credit || item.coverPath ? "更换封面" : "添加封面";
    return <div className="idea-cover-editor">
        <Cover item={item} skill={skill} custom={custom}/>
        <div>
            <input hidden type="file" ref={input} accept="image/jpeg,image/png,image/webp" onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void state.editCover(item.id, () => resizeCover(file));
            }}/>
            {custom && <button type="button" disabled={!!state.busy} onClick={() => state.editCover(item.id)}>恢复默认</button>}
            <button type="button" disabled={!!state.busy} onClick={() => input.current?.click()}>{label}</button>
        </div>
    </div>;
}
