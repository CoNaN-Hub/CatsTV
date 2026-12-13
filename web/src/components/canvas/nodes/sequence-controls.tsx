import { ChevronDown } from "lucide-react";
import type { ComponentProps, CSSProperties } from "react";
import "./sequence-controls.css";

type RangeProps = Omit<ComponentProps<"input">, "type" | "min" | "max" | "value"> & { min?: number; max: number; value: number };

export function PlaybackRange({ min = 0, max, value, className = "", ...props }: RangeProps) {
    const position = Math.max(min, Math.min(max, value));
    const percent = max > min ? (100 * (position - min)) / (max - min) : 0;
    return <input {...props} type="range" className={"playback-range " + className} min={min} max={max} value={position} style={{ "--progress": percent + "%" } as CSSProperties} />;
}

export function PlaybackSelect({ label, value, options, suffix, onChange }: { label: string; value: number; options: number[]; suffix: string; onChange: (value: number) => void }) {
    return (
        <span className="playback-select">
            <span aria-hidden="true">
                {value}
                {suffix}
            </span>
            <ChevronDown aria-hidden="true" />
            <select aria-label={label} value={value} onChange={(e) => onChange(+e.target.value)}>
                {options.map((v) => (
                    <option key={v} value={v}>
                        {v}
                        {suffix}
                    </option>
                ))}
            </select>
        </span>
    );
}
