import { ArrowLeft, ArrowRight, PanelLeft } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import "./mac-navigation.css";

export function MacNavigation({ collapsed, toggle, english }: { collapsed: boolean; toggle: () => void; english: boolean }) {
    const navigate = useNavigate();
    useLocation(); // Refresh the history bounds on push, replace and pop.
    const index = window.history.state?.idx ?? 0;
    const label = collapsed ? (english ? "Expand sidebar" : "展开侧栏菜单") : (english ? "Collapse sidebar" : "收起侧栏");
    const back = english ? "Back" : "后退";
    const forward = english ? "Forward" : "前进";
    return <div className="mac-navigation">
        <button type="button" aria-label={label} title={label} onClick={toggle}><PanelLeft size={16} /></button>
        <button type="button" aria-label={back} title={back} disabled={index <= 0} onClick={() => navigate(-1)}><ArrowLeft size={17} /></button>
        <button type="button" aria-label={forward} title={forward} disabled={index >= window.history.length - 1} onClick={() => navigate(1)}><ArrowRight size={17} /></button>
    </div>;
}
