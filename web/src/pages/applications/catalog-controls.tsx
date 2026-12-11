import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { applicationSearch, type ApplicationTab } from "./navigation";

export function CatalogSectionHeading({ id, title, tab, linkLabel }: { id: string; title: string; tab: ApplicationTab; linkLabel: string }) {
    const [params] = useSearchParams();
    const { state } = useLocation();
    return <header className="applications-section-heading">
        <h2 id={id}>{title}</h2>
        <Link to={{ search: applicationSearch(params, tab).toString() }} state={state}>{linkLabel}<ArrowRight aria-hidden /></Link>
    </header>;
}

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
