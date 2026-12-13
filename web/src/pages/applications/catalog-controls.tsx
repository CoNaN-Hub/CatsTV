import type { ReactNode } from "react";

export function CatalogToolbar<Value extends string>({ label, choices, current, onChange, actions, filters }: {
    label: string;
    choices: Array<{ value: Value; label: string; count?: number }>;
    current: Value;
    onChange: (value: Value) => void;
    actions?: ReactNode;
    filters?: ReactNode;
}) {
    return <div className="applications-toolbar">
        <nav className="applications-toolbar-choices" aria-label={label}>
            {choices.map(({ value, label, count }) => <button key={value} type="button" aria-pressed={value === current} onClick={() => onChange(value)}>
                {label}{count === undefined ? null : <span>{count}</span>}
            </button>)}
        </nav>
        {filters || actions ? <div className="applications-toolbar-actions">{filters}{actions}</div> : null}
    </div>;
}
