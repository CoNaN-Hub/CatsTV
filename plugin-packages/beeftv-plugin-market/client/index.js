// Cat‘s TV 预装的插件市场：通过 pluginCenter.section 插槽在插件中心挂一栏「插件市场」。
// 插件目录同时用于已安装包的更新校验，展示规则只应用于市场，保留用户已安装的插件。

const REGISTRY_MIRRORS = [
  { value: "https://registry.npmmirror.com", label: "国内镜像（npmmirror，默认）" },
  { value: "https://registry.npmjs.org", label: "npm 官方源（npmjs.org）" },
];

const FEATURED_IDS = ["beeftv-plugin-eagle-asset-connector"];
const HIDDEN_IDS = new Set([
  "comfyui",
  "runninghub",
  "media-conversion",
  "character-replacement",
  "prompt-optimizer",
  "ai-art-critique",
  // 社区搜索也会返回本机安装的系统组件。
  "infistar",
  "ll2",
  "ysdui",
  "editor-shell",
  "market",
]);
const catalogCache = new Map();

function hiddenPlugin(value) {
  const id = String(value || "").trim().toLowerCase()
    .replace(/^(?:@beeftv\/|beeftv-)plugin-/, "").replace(/@[^/]+$/, "");
  return HIDDEN_IDS.has(id);
}

// 缓存、在线目录和社区搜索共用同一份展示规则，远端的 recommended 不改变本地精选。
export function marketCatalog(items) {
  const visible = new Map();
  for (const item of items) {
    const id = item?.id || item?.packageName;
    if (!id || hiddenPlugin(id) || hiddenPlugin(item.packageName) || visible.has(id)) continue;
    visible.set(id, item);
  }
  const featured = FEATURED_IDS.map(id => visible.get(id)).filter(Boolean);
  for (const id of FEATURED_IDS) visible.delete(id);
  return { featured, community: [...visible.values()] };
}

function searchFeatured(items, query) {
  if (!query) return items;
  const term = query.toLowerCase();
  return items.filter(item => [item.name, item.id, item.packageName, item.description, ...(item.tags || [])]
    .some(value => value?.toLowerCase().includes(term)));
}

async function fetchCatalog(endpoint, params, signal) {
  const response = await fetch(`/api/plugins/market/${endpoint}?${new URLSearchParams(params)}`, { signal });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.code !== 0) throw new Error(body?.msg || `插件市场暂时打不开（HTTP ${response.status}）`);
  const items = Array.isArray(body.data?.items) ? body.data.items : [];
  return marketCatalog(items);
}

async function fetchReadme(item, registry) {
  const pluginId = String(item?.id || item?.packageName || "").trim();
  const remoteKey = String(item?.packageName || item?.id || "").trim();
  if (!pluginId && !remoteKey) return "";
  if (pluginId && (item?.installed || item?.bundled)) {
    const localResp = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/files/README.md`);
    if (localResp.ok) {
      const text = await localResp.text();
      if (text && text.trim()) return text;
    }
  }
  const reg = registry ? `&registry=${encodeURIComponent(String(registry).trim())}` : "";
  const response = await fetch(`/api/plugins/market/readme?id=${encodeURIComponent(remoteKey || pluginId)}${reg}`);
  if (!response.ok) return "";
  const body = await response.json().catch(() => null);
  return typeof body?.data?.readme === "string" ? body.data.readme : "";
}

export function createMarketView(React, fallbackInstall = undefined) {
  const h = React.createElement;

  function PluginMarketView(props) {
    const [activeTab, setActiveTab] = React.useState("curated");
    const [moreOpen, setMoreOpen] = React.useState(false);
    const [registryMirror, setRegistryMirror] = React.useState(REGISTRY_MIRRORS[0].value);
    const [catalog, setCatalog] = React.useState(() => catalogCache.get(registryMirror));
    const [loadingCurated, setLoadingCurated] = React.useState(!catalog);
    const [curatedError, setCuratedError] = React.useState("");

    const [searchQuery, setSearchQuery] = React.useState("");
    const community = activeTab === "npm";
    const query = (props.search?.value ?? (community ? searchQuery : "")).trim();
    const searchCommunity = community && Boolean(query);
    const [searchResults, setSearchResults] = React.useState([]);
    const [searching, setSearching] = React.useState(false);
    const [searchError, setSearchError] = React.useState("");

    const [selectedPlugin, setSelectedPlugin] = React.useState(null);
    const [detailReadme, setDetailReadme] = React.useState("");
    const [loadingReadme, setLoadingReadme] = React.useState(false);
    const readmeReqIdRef = React.useRef(0);

    const closeDetailModal = React.useCallback(() => {
      readmeReqIdRef.current += 1;
      setSelectedPlugin(null);
      setLoadingReadme(false);
    }, []);

    const installedMap = React.useMemo(() => {
      const map = new Map();
      for (const item of props.installedPlugins || []) {
        const id = item.id || item.manifest?.id || item.packageName;
        if (id) map.set(id, { id, version: item.version || item.manifest?.version });
      }
      return map;
    }, [props.installedPlugins]);

    React.useEffect(() => {
      const controller = new AbortController();
      const { signal } = controller;
      const previous = catalogCache.get(registryMirror);
      setCatalog(previous);
      setCuratedError("");
      setLoadingCurated(!previous);
      const refresh = async cached => {
        const items = await fetchCatalog("curated", { registry: registryMirror, cached }, signal);
        if (signal.aborted) return;
        if (items.featured.length || items.community.length) catalogCache.set(registryMirror, items);
        else if (cached === "1") return;
        else catalogCache.delete(registryMirror);
        setCatalog(items);
        setLoadingCurated(false);
      };
      const load = async () => {
        // 本地目录不可用时，继续尝试在线刷新。
        if (!previous) await refresh("1").catch(() => {});
        if (signal.aborted) return;
        try {
          await refresh("0");
        } catch (error) {
          if (!signal.aborted && !catalogCache.has(registryMirror)) {
            setCuratedError(error.message || "插件市场暂时打不开");
          }
        } finally {
          if (!signal.aborted) setLoadingCurated(false);
        }
      };
      void load();
      return () => controller.abort();
    }, [registryMirror]);

    React.useEffect(() => {
      if (!searchCommunity) return;
      setSearchResults([]);
      setSearchError("");
      setSearching(true);
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const items = await fetchCatalog("search", { q: query, registry: registryMirror }, controller.signal);
          if (!controller.signal.aborted) setSearchResults(items.community);
        } catch (err) {
          if (!controller.signal.aborted) setSearchError(err?.message || "连接 npm 搜索服务失败，请检查网络后重试。");
        } finally {
          if (!controller.signal.aborted) setSearching(false);
        }
      }, 200);
      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    }, [searchCommunity, query, registryMirror]);

    const handleOpenDetail = async item => {
      const requestId = ++readmeReqIdRef.current;
      setSelectedPlugin(item);
      setDetailReadme("");
      setLoadingReadme(true);
      const readme = await fetchReadme(item, registryMirror).catch(() => "使用说明暂时无法读取。");
      if (readmeReqIdRef.current !== requestId) return;
      setDetailReadme(props.pluginGuide?.(item.id || item.packageName, readme) ?? readme);
      setLoadingReadme(false);
    };

    const triggerInstall = (item, isUpdate = false) => {
      const install = props.requestInstallPlugin || fallbackInstall;
      install({
        source: item.packageName || item.id,
        name: item.name,
        version: item.version,
        description: item.description,
        author: item.author,
        registry: registryMirror,
        isUpdate,
      });
    };

    const pluginActions = (item, detail = false) => {
      const id = item.id || item.packageName;
      const installed = installedMap.get(id) || installedMap.get(item.packageName);
      const manage = installed && props.onManagePlugin;
      const action = manage ? "manage" : "install";
      const label = manage ? (detail ? "管理插件" : "管理") : installed ? "重新安装" : (detail ? "安装此插件" : "安装");
      const button = h(detail ? "button" : props.Button, {
        type: detail ? "button" : undefined,
        className: detail ? "plugin-market-button plugin-market-install" : "plugin-settings-button",
        "data-testid": detail ? `market-detail-${action}-btn` : `market-${action}-btn-${id}`,
        onClick: () => {
          if (detail) closeDetailModal();
          if (manage) manage(installed.id);
          else triggerInstall(item);
        },
      }, label);
      // 新版宿主在已安装页提供更新，独立市场保留原来的更新入口。
      if (manage || detail || !installed?.version || !item.version || installed.version === item.version) return button;
      return h(React.Fragment, null,
        h(props.Button, {
          className: "plugin-settings-button",
          "data-testid": `market-update-btn-${id}`,
          onClick: () => triggerInstall(item, true),
        }, "更新"),
        button,
      );
    };

    const items = community
      ? (searchCommunity ? searchResults : catalog?.community || [])
      : searchFeatured(catalog?.featured || [], query);
    const visibleList = props.formatCatalogCopy
      ? items.map(item => ({ ...item, description: props.formatCatalogCopy(item.description || "") }))
      : items;
    const visibleError = searchCommunity ? searchError : curatedError;

    const metadata = (label, value) => h("div", { key: label }, h("dt", null, label), h("dd", null, value));
    const loading = searchCommunity ? searching : loadingCurated;
    if (!props?.Card || !props?.Button || !props?.DetailsModal || !props?.Markdown || !props?.RegistrySelect) {
      return null;
    }

    return h("div", { className: "plugin-market", "data-testid": "beeftv-plugin-market-view" },
      h("div", { className: "plugin-market-toolbar" },
        moreOpen || community ? h("div", { className: "plugin-market-tabs", role: "group", "aria-label": "市场来源" },
          [["curated", "精选推荐"], ["npm", "社区插件"]].map(([value, label]) =>
            h("button", {
              key: value,
              type: "button",
              "aria-pressed": activeTab === value,
              "data-testid": `market-tab-${value}`,
              onClick: () => setActiveTab(value),
            }, label),
          ),
        ) : h("h2", { className: "plugin-market-title" }, "精选推荐"),
        h("div", { className: "plugin-market-actions" },
          h("button", {
            type: "button",
            className: "plugin-market-button",
            "aria-expanded": moreOpen,
            "data-testid": "market-more",
            onClick: () => setMoreOpen(open => !open),
          }, "更多"),
          props.actions,
        ),
      ),
      moreOpen ? h("div", { className: "plugin-market-options" },
        h("span", null, "安装下载源"),
        h(props.RegistrySelect, {
          className: "plugin-market-registry",
          "aria-label": "安装下载源",
          "data-testid": "market-registry-select",
          value: registryMirror,
          onChange: setRegistryMirror,
          options: REGISTRY_MIRRORS,
        }),
      ) : null,
      community && !props.search ? h("div", { className: "plugin-market-search" },
        h("input", {
          type: "search",
          "aria-label": "搜索社区插件",
          "data-testid": "market-npm-search-input",
          placeholder: "搜索社区插件",
          value: searchQuery,
          onChange: event => setSearchQuery(event.target.value),
        }),
      ) : null,
      visibleError ? h("p", { role: "alert", className: "plugin-market-error" }, visibleError) : null,
      loading ? h("p", { role: "status", className: "plugin-market-empty" }, "正在读取插件…") : null,
      !loading && !visibleError && !visibleList.length ? h("p", { className: "plugin-market-empty" }, community
        ? (query ? "没有匹配的社区插件" : "搜索社区插件，查找可安装的扩展。")
        : (query ? "没有匹配的精选插件" : "暂无推荐插件")) : null,
      h("div", { className: "plugins-grid", "data-testid": "market-plugin-grid" },
        visibleList.map(item => {
          const id = item.id || item.packageName;
          return h(props.Card, {
            key: id,
            pluginId: id,
            "data-testid": `market-plugin-card-${id}`,
            name: item.name || id,
            description: item.description || "暂无简介",
            sourceLabel: item.bundled ? "官方" : "第三方",
            onOpen: () => handleOpenDetail(item),
            actions: pluginActions(item),
          });
        }),
      ),
      h(props.DetailsModal, {
        flush: true,
        scrollBody: true,
        className: "plugin-details-modal",
        wrapClassName: "plugin-details-wrap",
        width: "min(760px, calc(100vw - 32px))",
        title: selectedPlugin?.name || selectedPlugin?.packageName,
        open: Boolean(selectedPlugin),
        onCancel: closeDetailModal,
        footer: selectedPlugin ? pluginActions(selectedPlugin, true) : null,
      }, selectedPlugin ? h("article", { className: "plugin-details-content", tabIndex: 0, "aria-label": "市场插件详情" },
        h("div", { className: "plugin-details-overview" },
          h("dl", { className: "plugin-details-metadata" }, metadata("版本", selectedPlugin.version || "未提供"), metadata("作者", props.formatCatalogCopy?.(selectedPlugin.author || "", "author") || selectedPlugin.author || "未提供")),
          h("p", null, selectedPlugin.description),
        ),
        h("div", { className: "plugin-details-sections" },
          h("details", null, h("summary", null, "使用说明"), loadingReadme
            ? h("p", { role: "status" }, "正在读取使用说明…")
            : h(props.Markdown, { className: "plugin-details-document", source: detailReadme || "此插件未提供独立的使用说明。" })),
          h("details", null, h("summary", null, "安装来源"),
            h("p", { className: "plugin-market-notice", "data-testid": "plugin-market-disclaimer" }, "被推荐列表收录不代表我们为它担保；请仅安装你信任来源的插件。"),
            h("dl", null, !/beeftv/i.test(selectedPlugin.packageName || selectedPlugin.id) && metadata("插件包", selectedPlugin.packageName || selectedPlugin.id), metadata("下载源", registryMirror)),
          ),
          h("details", null, h("summary", null, "插件与高级信息"),
            h("dl", null,
              metadata("分类", selectedPlugin.category || "扩展插件"),
              metadata("标签", (selectedPlugin.tags || []).join("、") || "未提供"),
              metadata("仓库 / 主页", /^https:\/\//i.test(selectedPlugin.repository || selectedPlugin.homepage)
                ? h("a", { href: selectedPlugin.repository || selectedPlugin.homepage, target: "_blank", rel: "noreferrer" }, "查看原始文档")
                : "未提供"),
            ),
          ),
        ),
      ) : null),
    );
  }

  PluginMarketView.marketCatalogVersion = 4;
  return PluginMarketView;
}

export function activate(host) {
  return host.contribute("pluginCenter.section", {
    id: "market",
    label: "插件市场",
    description: "发现推荐插件与社区扩展",
    render: createMarketView(host.React, host.ui?.requestInstallPlugin),
  });
}

export default activate;
