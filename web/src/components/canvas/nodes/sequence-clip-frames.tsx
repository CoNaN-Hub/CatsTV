import { useResourceVideoPlayback } from "@/hooks/use-resource-video-playback";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineClip } from "@/types/timeline";
import { AudioWaveform } from "../audio-waveform";
import { useAudioWaveform } from "../use-audio-waveform";
import { useVideoFilmstrip } from "../use-video-filmstrip";
import { SequenceThumb } from "./sequence-assets";

type Props = { source: CanvasNodeData; clip: TimelineClip; visibleMs: number; timeline: boolean; zoom: number };

function ClipAudio({ source, clip, visibleMs, timeline, zoom }: Props) {
    const { decoded } = useAudioWaveform(source);
    if (!decoded || !visibleMs) return <SequenceThumb source={source} />;
    const points = timeline ? Math.min(1024, Math.max(8, Math.ceil((visibleMs * zoom * 0.08) / 4))) : 96;
    return (
        <span className="seq-wave">
            <AudioWaveform decoded={decoded} startMs={clip.sourceStartMs} lengthMs={visibleMs} points={points} />
        </span>
    );
}

function ClipFilm({ source, clip, visibleMs, zoom }: Props) {
    const playback = useResourceVideoPlayback(source.metadata?.storageKey || "", source.metadata?.content || "", true);
    const { frames, measuredMs } = useVideoFilmstrip(playback.url || "", clip.sourceDurationMs);
    if (!measuredMs || !frames.length) return <SequenceThumb source={source} />;
    const count = Math.max(1, Math.min(80, Math.ceil((visibleMs * zoom * 0.08) / 110)));
    return (
        <span className="seq-film">
            {Array.from({ length: count }, (_, i) => {
                const t = (clip.sourceStartMs || 0) + (visibleMs * (i + 0.5)) / count;
                const index = Math.min(frames.length - 1, Math.floor((t * frames.length) / measuredMs));
                return <img key={i} src={frames[index]} alt="" />;
            })}
        </span>
    );
}

export function SequenceClipFrames(props: Props) {
    if (props.clip.kind === "audio") return <ClipAudio {...props} />;
    if (props.timeline && props.clip.kind === "video") return <ClipFilm {...props} />;
    if (props.clip.kind === "image")
        return (
            <span className="seq-film">
                {Array.from({ length: props.timeline ? Math.max(1, Math.min(32, Math.ceil((props.visibleMs * props.zoom * 0.08) / 110))) : 2 }, (_, i) => (
                    <SequenceThumb key={i} source={props.source} />
                ))}
            </span>
        );
    return <SequenceThumb source={props.source} />;
}
