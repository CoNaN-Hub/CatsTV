import { expect, test } from 'bun:test';
import * as focus from './studio-focus.mjs';

function board(id, title) {
  return { type: 'script', id, title, metadata: { storyboard: { rows: [
    { id: id + '-start', shotNumber: 8, imageNodeId: 'intro', videoNodeId: 'common' },
    { id: id + '-middle', shotNumber: 11, imageNodeId: 'hero', videoNodeId: 'common', plotDescription: '月光下的老渡口' },
    { id: id + '-end', shotNumber: 12, imageNodeId: 'hero', videoNodeId: 'ending',
      imageGenerationPrompt: '修改第8镜并生成图片' },
  ] } } };
}
const fixture = () => ({
  revision: 41,
  nodes: [board('main', '初剪'), { id: 'hero', type: 'image' }, { id: 'intro', type: 'image' },
    { id: 'common', type: 'video' }, { id: 'ending', type: 'video' },
    { id: 'guide', type: 'text', title: '风格参考', metadata: { content: '第11镜和第12镜已确认，请生成。' } }],
  connections: [{ fromNodeId: 'guide', toNodeId: 'main', toHandleId: 'row:main-start' }],
});

test('planned counts, duration, body matches, selected bindings and references do not create a shot scope', () => {
  const canvas = fixture();
  for (const text of ['6 秒 2 镜', '想设计三个镜头', '规划 12 镜', '镜头 8 秒，16:9', '镜头一致，3 张图',
    '一个镜头一转来到山间', 'create 3 shots 8 seconds each', '月光下的老渡口那段', '按风格参考来，不要提交',
    '修改“第11镜改成夕阳”这句台词', '改写「更新 @[node:guide] 第11镜」这句台词']) {
    const scope = focus.resolveStudioScope(canvas, text, ['main', 'hero', 'guide']);
    expect(scope.requested, text).toBe(false);
    expect(scope.rows).toEqual([]);
    expect(scope.mentionedNodeIds).toEqual([]);
  }
  const named = focus.resolveStudioScope(canvas, '参考 @[node:guide]');
  expect(named.requested).toBe(false);
  expect(named.mentionedNodeIds).toEqual(['guide']);
  expect(named.rows).toEqual([]);
});

test('stable row identity and actual bindings are kept, with sharing flagged only outside the requested rows', () => {
  const canvas = fixture();
  for (const text of ['只改第十一镜', '修改 main-middle', '镜头 11 的机位', '改 shot #11']) {
    const scope = focus.resolveStudioScope(canvas, text);
    expect(scope.requested, text).toBe(true);
    expect(scope.ambiguous).toBe(false);
    expect(scope.missing).toBe(false);
    expect(scope.rows).toEqual([{ boardId: 'main', rowId: 'main-middle', number: 11, imageNodeId: 'hero',
      videoNodeId: 'common', sharedImage: true, sharedVideo: true }]);
  }
  const span = focus.resolveStudioScope(canvas, '从第十一镜到第十二镜');
  expect(span.rows.map(row => row.rowId)).toEqual(['main-middle', 'main-end']);
  expect(span.rows[0].sharedVideo).toBe(true);
  expect(span.rows.every(row => !row.sharedImage)).toBe(true);
  canvas.nodes[0].metadata.storyboard.rows.reverse();
  expect(focus.resolveStudioScope(canvas, '第8镜').rows[0].rowId).toBe('main-start');
});

test('missing and ambiguous shots never resolve a partial edit set, explicit board selection controls duplicate numbers', () => {
  const canvas = fixture();
  for (const text of ['第8至12镜', '第8镜和第21镜', '第10镜', '第11镜，参考 @[node:deleted]']) {
    const scope = focus.resolveStudioScope(canvas, text);
    expect(scope.requested, text).toBe(true);
    expect(scope.missing).toBe(true);
    expect(scope.rows).toEqual([]);
  }
  canvas.nodes.push(board('alt', '精剪'));
  const ambiguous = focus.resolveStudioScope(canvas, '第11镜');
  expect(ambiguous.ambiguous).toBe(true);
  expect(ambiguous.rows).toEqual([]);
  expect(focus.resolveStudioScope(canvas, '第11镜', ['main']).rows[0].boardId).toBe('main');
  expect(focus.resolveStudioScope(canvas, '精剪第11镜', ['main']).rows[0].boardId).toBe('alt');
  expect(focus.resolveStudioScope(canvas, '@[node:alt] 第11镜', ['main']).rows[0].boardId).toBe('alt');
  canvas.nodes[0].metadata.storyboard.rows[2].shotNumber = 11;
  expect(focus.resolveStudioScope(canvas, '初剪第11镜').rows).toEqual([]);
});

test('missing media and wrong node types are not usable targets and duplicate IDs fail closed', () => {
  const canvas = fixture();
  const rows = canvas.nodes[0].metadata.storyboard.rows;
  Object.assign(rows[1], { imageNodeId: 'ending', videoNodeId: 'missing' });
  const target = focus.resolveStudioScope(canvas, '第11镜').rows[0];
  expect(target.rowId).toBe('main-middle');
  expect(target.imageNodeId).toBeUndefined();
  expect(target.videoNodeId).toBeUndefined();
  rows[2].id = rows[1].id;
  const duplicate = focus.resolveStudioScope(canvas, '第11镜');
  expect(duplicate.ambiguous).toBe(true);
  expect(duplicate.rows).toEqual([]);
});

test('a current frame mention takes precedence over a stale selected board and either-or is unresolved', () => {
  const canvas = fixture();
  const alt = board('alt', '精剪');
  alt.metadata.storyboard.rows[1].imageNodeId = 'alt-frame';
  canvas.nodes.push(alt, { id: 'alt-frame', type: 'image' });
  const scope = focus.resolveStudioScope(canvas, '改 @[node:alt-frame] 对应第11镜', ['main']);
  expect(scope.rows.map(row => row.rowId)).toEqual(['alt-middle']);
  for (const query of ['第11镜或第12镜', '修改第11或12镜', 'edit shot 11 or shot 12']) {
    const ambiguous = focus.resolveStudioScope(canvas, query, ['main']);
    expect(ambiguous.requested, query).toBe(true);
    expect(ambiguous.ambiguous, query).toBe(true);
    expect(ambiguous.rows, query).toEqual([]);
  }
  expect(focus.resolveStudioScope(canvas, '把第11镜的运镜改成推或拉', ['main']).rows[0].rowId).toBe('main-middle');
});

test('row ids copied between boards respect the explicit board and a missing row keeps real array indices intact', () => {
  const canvas = fixture();
  const alt = board('alt', '精剪');
  alt.metadata.storyboard.rows[1].id = 'main-middle';
  canvas.nodes.push(alt);
  const scope = focus.resolveStudioScope(canvas, '修改 @[node:alt] 中的 main-middle');
  expect(scope.rows.map(row => row.boardId)).toEqual(['alt']);
  canvas.nodes[0].metadata.storyboard.rows.unshift(null);
  expect(focus.resolveStudioScope(canvas, '修改 @[node:main] 的第11镜').rows[0].rowId).toBe('main-middle');
});

test('comparison shots and preserved shots constrain edits even in the same clause or a list', () => {
  const canvas = fixture();
  for (const [query, ids] of [
    ['只改第11镜，第12镜不动', [11]],
    ['只改第11镜，别碰第12镜', [11]],
    ['第11镜改暗，第12镜不要调整', [11]],
    ['只修改第11镜，第12镜继续保持现状', [11]],
    ['调整第11镜，第12镜做参考', [11]],
    ['把第11镜调成第12镜那样', [11]],
    ['更新第11与第12镜', [11, 12]],
    ['第11镜机位不改，只改它的台词', [11]],
    ['把第11镜改成第12镜那样', [11]],
    ['不要动第8镜，改第11镜，第12镜不变', [11]],
    ['参考第8镜和第12镜，修改第11镜', [11]],
    ['对照第8镜调整第11镜和第12镜', [11, 12]],
    ['修改第11镜，参考第12镜的色调', [11]],
    ['第11镜对照第12镜改运镜', [11]],
    ['以第12镜为参考，改第11镜', [11]],
    ['更新 main-middle，保留 main-end', [11]],
    ['修改第8镜，不改最后一镜', [8]],
    ['不要动第11镜，也不要修改第8镜和第12镜', []],
    ['参考第8镜的调色', []],
    ['change shot 11, leave shot 12 unchanged', [11]],
    ['use shot 12 as reference and revise shot 11', [11]],
  ]) {
    const scope = focus.resolveStudioScope(canvas, query);
    expect(scope.requested, query).toBe(true);
    expect(scope.rows.map(row => row.number), query).toEqual(ids);
  }
});
