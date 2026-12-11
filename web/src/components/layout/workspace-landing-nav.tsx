import { NavLink } from "react-router";

import "./workspace-landing-nav.css";

export function WorkspaceLandingNav() {
    return <nav className="beeftv-space-nav" aria-label="创作空间">
        <NavLink end to="/" title="返回 Canvas 首页">Canvas</NavLink>
        <NavLink end to="/create">创作工作区</NavLink>
    </nav>;
}
