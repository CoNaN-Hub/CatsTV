// Board-wide images, per-shot asset cells and manually wired row inputs
// all serve as references. Never propose these as missing shot outputs.
export function storyboardInputs(nodes, connections) {
  const inputs = new Map();
  const actors = new Map();
  const images = new Set();
  for (const { id, type, metadata } of nodes) {
    if (type === 'image') images.add(id);
    if (metadata?.workflowKind !== 'character' || !metadata.characterAssetId) continue;
    if (!actors.has(metadata.characterAssetId)) actors.set(metadata.characterAssetId, []);
    actors.get(metadata.characterAssetId).push(id);
  }
  for (const node of nodes) {
    const board = node.type === 'script' && node.metadata?.storyboard;
    if (!Array.isArray(board?.rows)) continue;
    const shared = Array.isArray(board.referenceNodeIds) ? board.referenceNodeIds.filter(id => images.has(id)) : [];
    const rows = new Map();
    for (const row of board.rows) {
      const ids = new Set(shared);
      if (Array.isArray(row.assetBindings)) {
        for (const binding of row.assetBindings) if (binding?.nodeId) ids.add(binding.nodeId);
      }
      if (Array.isArray(row.characters)) {
        for (const character of row.characters) {
          for (const id of actors.get(character?.characterAssetId) || []) ids.add(id);
        }
      }
      rows.set(row.id, ids);
    }
    inputs.set(node.id, rows);
  }
  for (const edge of connections) {
    const rows = inputs.get(edge.toNodeId);
    if (!rows) continue;
    if (typeof edge.toHandleId === 'string' && edge.toHandleId.startsWith('row:')) {
      rows.get(edge.toHandleId.slice(4))?.add(edge.fromNodeId);
    } else if ((!edge.toHandleId || edge.toHandleId === 'storyboard:context') && images.has(edge.fromNodeId)) {
      for (const refs of rows.values()) refs.add(edge.fromNodeId);
    }
  }
  return inputs;
}

export function storyboardReminder(canvas, turn, superAgent) {
  const nodes = Array.isArray(canvas?.nodes) ? canvas.nodes : [];
  const edges = Array.isArray(canvas?.connections) ? canvas.connections : [];
  const created = new Set(turn.createdNodeIds);
  const touched = new Set([...created, ...(turn.updatedNodeIds || [])]);
  const boards = nodes.filter(n => n.type === 'script' && Array.isArray(n.metadata?.storyboard?.rows) && n.metadata.storyboard.rows.length);
  if (!boards.some(board => !superAgent || touched.has(board.id))) return;
  const inputs = storyboardInputs(nodes, edges);
  const images = new Set(nodes.filter(n => n.type === 'image').map(n => n.id));
  const combined = new Set(nodes.filter(n => n.type === 'video' && n.metadata?.storyboardRowIds?.length > 1).map(n => n.id));
  const known = new Set();
  const missing = new Set();
  const checkLink = (from, to) => {
    if (from && created.has(to) && from !== to && !edges.some(e => e.fromNodeId === from && e.toNodeId === to)) {
      missing.add(`${from} → ${to}`);
    }
  };
  for (const board of boards) {
    for (const row of board.metadata.storyboard.rows) {
      const { imageNodeId: frame, videoNodeId: video } = row;
      for (const id of inputs.get(board.id).get(row.id)) {
        known.add(id);
        if (images.has(id)) checkLink(id, frame || (combined.has(video) && video));
      }
      if (frame) known.add(frame);
      if (video) known.add(video);
      checkLink(frame, video);
    }
  }
  const loose = nodes.filter(n => created.has(n.id) && (n.type === 'image' || n.type === 'video') && !known.has(n.id));
  const hints = [];
  if (loose.length) hints.push(`核对新媒体 ${loose.map(n => n.id).join('、')}，仅将确定属于镜头的产出用 canvas_script_row_update 的 imageNodeId/videoNodeId 写回对应行，独立素材不绑定`);
  if (missing.size) hints.push(`核对参考图、首帧和视频依赖 ${[...missing].join('、')}，需要时用 canvas_edge_create 补连线`);
  if (hints.length) return `[制作现场检查] ${hints.join('；')}（当前画布 expectedRevision=${canvas.revision}）。不要猜测镜号或重新生成。`;
}
