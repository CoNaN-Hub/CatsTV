import { useId } from "react";
import { Heart } from "lucide-react";
import type { Idea } from "./catalog";

const topics = {
    "short-drama-storyboard": "首尾帧",
    "character-turnaround-sheet": "三视图",
    "color-script": "色彩",
    "shotlist-and-visual-breakdown": "镜头表",
    "short-drama-assets": "场景",
    "cut-list": "转场",
    "prompt-iteration-and-diagnostics": "提示词",
    "short-drama-review": "连续性",
};

export function Byline({ item }: { item: Idea }) {
    return <span className="idea-byline">
        <span title={item.repo}>{item.credit?.author ? "@" + item.credit.author : item.commit ? "@" + item.repo.split("/")[0] : item.repo}</span>
    </span>;
}

export function Tags({ item, installed }: { item: Idea; installed?: boolean }) {
    const status = item.pack ? "已内置" : installed ? "已安装" : item.localId ? "已取消安装" : "未同步";
    return <span className="idea-tags">
        <span>{installed !== undefined && item.credit?.tags.find(t => t === "AI 重建" || t === "AI 补齐") || item.category}</span>
        {installed === undefined ? <>
            {item.pack && <span>{topics[item.pack]}</span>}
            {item.credit?.tags.map(tag => <span key={tag}>{tag}</span>)}
        </> : <span>{status}</span>}
    </span>;
}

export function Favorite({ saved }: { saved: boolean }) {
    const id = useId();
    return <Heart size={15} aria-hidden strokeWidth={saved ? 0 : 1.8} fill={saved ? "url(#" + id + ")" : "none"}>
        {saved && <defs><linearGradient id={id}>
            <stop stopColor="#ff3427"/><stop offset=".43" stopColor="#ffb331"/>
            <stop offset=".68" stopColor="#b4d66d"/><stop offset="1" stopColor="#14b6ac"/>
        </linearGradient></defs>}
    </Heart>;
}
