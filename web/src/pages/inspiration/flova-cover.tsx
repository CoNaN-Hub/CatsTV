import { useEffect, useState } from "react";
import { http } from "@/services/api/request";
import type { Attribution } from "./catalog";

type Media = { id?: string; poster?: string; video?: string };
const cache = new Map<string, Promise<Media>>();

function refresh(key: string, media: Media, title: string, author: string) {
    const pending = cache.get(key);
    if (pending) return pending;
    const request = http.post<Media>("/skills/discover/flova-preview", { id: media.id, title, author }, { timeout: 25000 });
    cache.set(key, request);
    request.catch(() => cache.delete(key));
    return request;
}

export function FlovaCover({ title, credit, badge, fallback, custom }: { custom?: string; fallback: React.ReactElement; title: string; credit: Attribution; badge?: boolean }) {
    const key = credit.flovaId || JSON.stringify([title, credit.author]);
    const [media, setMedia] = useState<Media | undefined>(() => cache.has(key) ? undefined :
        { id: credit.flovaId, poster: credit.poster, video: credit.video });
    const [failed, setFailed] = useState(false);
    const [retry, setRetry] = useState(false);
    const { flovaId, author } = credit;
    useEffect(() => {
        if (!retry && flovaId && (credit.poster || credit.video) && !cache.has(key)) return;
        let live = true;
        refresh(key, { id: flovaId }, title, author).then(result => {
            if (live) setMedia(result);
        }).catch(() => { if (live) setFailed(true); });
        return () => { live = false; };
    }, [key, flovaId, retry, title, author, credit.poster, credit.video]);

    function onError() {
        cache.delete(key);
        if (retry) setFailed(true);
        else { setMedia(undefined); setRetry(true); }
    }
    if (failed || (!media?.poster && !media?.video) || (custom && !media?.video)) return fallback;
    return <span className="idea-cover">
        {media.video && (!badge || !media.poster)
            ? <video key={media.video} src={media.video} poster={custom || media.poster || undefined} aria-label="示例视频"
                controls={!badge} autoPlay={!badge && !custom} muted playsInline preload="metadata" onError={onError}/>
            : <img key={media.poster} src={media.poster} alt="" referrerPolicy="no-referrer" loading={badge ? "lazy" : "eager"} onError={onError}/>}
        {badge && <span>Skill</span>}
    </span>;
}
