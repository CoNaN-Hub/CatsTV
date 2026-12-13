import { r as React, a as ReactDOM } from "./runtime/assets/react-vendor-Zy2M2TkC.js";

const h = React.createElement;
let state = {};
const listeners = new Set();
function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updateHeader(changes) {
  state = { ...state, ...changes };
  for (const listener of listeners) listener();
}

// Use the editor's existing row so its history, undo and export controls stay
// in place. Editors with no navigation get the same controls above the stage.
const editorRow = `#host :is(header.ed-header, header.cr-header, header.le-header,
  header.da-header, header.fc-header, header.iu-header, header.iw-header,
  header.sg-header, header.md-header, header.motion-header, header.sc-header,
  header.pt-header, header.tb-stage-head, .ie-nav-bar), #mount header.sw-header`;

function useHeaderRow() {
  const [row, setRow] = React.useState(null);
  React.useLayoutEffect(() => {
    const fallback = document.getElementById("tool-heading");
    let current;
    const attach = (mutations) => {
      if (current?.isConnected && current !== fallback) return;
      if (current === fallback && !mutations.some(({ addedNodes }) =>
        [...addedNodes].some(node => node.nodeType === 1 && (node.matches(editorRow) || node.querySelector(editorRow))))) return;
      const next = document.querySelector(editorRow) || fallback;
      if (current === next) return;
      current?.removeAttribute("data-workbench");
      current = next;
      current.setAttribute("data-workbench", "");
      setRow(current);
    };
    attach();
    // Script and image editors can mount or replace their toolbar asynchronously.
    const observer = new MutationObserver(attach);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      current.removeAttribute("data-workbench");
    };
  }, []);
  return row;
}

const icons = {
  back: "M19 12H5m7 7-7-7 7-7",
  library: "M3 18V6a2 2 0 0 1 2-2h5l2 3h6a2 2 0 0 1 2 2v2M3 19l3-8h16l-3 8H3Z",
  models: "M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
  save: "M4 4h12l4 4v12H4zM8 4v6h7V4M8 20v-6h8v6",
  canvas: "M3 4h18v16H3zM3 9h18M9 9v11",
};

function action(icon, label, onClick, disabled = false) {
  return h("button", {
    className: "workbench-action", type: "button", title: label, "aria-label": label, onClick, disabled,
  }, h("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
  h("path", { d: icons[icon] })));
}

export function WorkbenchHeader({ title, onBack, notify, saveLatest }) {
  const row = useHeaderRow();
  const { models, canPick, exportable, saving, hasCanvas } = React.useSyncExternalStore(subscribe, () => state);
  if (!row) return null;
  const goBack = () => {
    // Keep the editor's own leave handler (history navigation, drafts).
    const original = row.querySelector(":scope > button:first-child, .sg-heading .ls-back, .ie-header-left button");
    if (original) original.click();
    else onBack();
  };
  return ReactDOM.createPortal(h(React.Fragment, null,
    h("div", { className: "workbench-name" },
      action("back", "返回工具列表", goBack), h("h1", null, title)),
    h("div", { className: "workbench-actions" },
      models && action("models", "本地模型", () => notify("model-info")),
      canPick && action("library", "从素材库选取", () => notify("pick-asset")),
      exportable && action("save", "保存到素材库", saveLatest, saving),
      hasCanvas && action("canvas", "返回画布", () => notify("return-canvas"))),
  ), row);
}
