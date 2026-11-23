// Local deterministic provider used to exercise real chat, storage, permissions and canvas writes.
// The first director draft intentionally has an incorrect in-shot cue. No upstream provider is contacted.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const initialTasks = [
  { id: 'sound', role: 'sound', title: '声音卡', instruction: '首响在全片第 7.5 秒。' },
  { id: 'look', role: 'visual', title: '色彩卡', instruction: '用一句话确定港口的配色。' },
  { id: 'shots', role: 'director', title: '三镜分镜', instruction: '三个镜头各五秒，按声音卡标注全片和镜内时码。', dependsOn: ['sound'] },
];
const asText = message => typeof message.content === 'string' ? message.content :
  (message.content ?? []).map(part => part.text ?? '').join('\n');
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const answer = content => ({ content });
const tool = (name, args, id) => ({ tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

function specialist(request) {
  const { task, dependencies = [], output } = request;
  const sound = dependencies.find(item => item.id === 'sound')?.output || '';
  const cue = Number(sound.match(/全片\s*(\d+(?:\.\d+)?)/)?.[1] ?? 7.5);
  if (request.kind === 'review') {
    const approved = task.id !== 'shots' || output.includes('镜内 ' + (cue - 5) + ' 秒');
    return answer(JSON.stringify({ approved, feedback: approved ? '原稿与当前约束、上游版本一致。' :
      '镜二从第 5 秒开始。全片首响减去镜头起点，修正镜内时码。' }));
  }
  if (task.id === 'sound') return answer('潮铃首次响起：全片 ' + (task.instruction.includes('8.5') ? 8.5 : 7.5) + ' 秒。');
  if (task.id === 'look') return answer('雾蓝海面，琥珀色灯塔。');
  if (task.id !== 'shots' || !sound) throw Error('missing accepted upstream delivery');
  const offset = cue === 7.5 && !request.revision ? 0.5 : cue - 5;
  return answer('镜一 0–5 秒：港口起雾。\n镜二 5–10 秒：潮铃首响，全片 ' + cue + ' 秒，镜内 ' + offset + ' 秒。\n镜三 10–15 秒：灯塔亮起。');
}

function respond(messages, tools) {
  if (!tools?.length) return specialist(JSON.parse(asText(messages.at(-1))));
  const manualEdit = messages.some(m => m.role === 'user' && asText(m).includes('我已手动保存文本节点'));
  const userChanged = manualEdit || messages.some(m => m.role === 'user' && asText(m).includes('8.5'));
  const stage = manualEdit ? 'manual' : userChanged ? 'revised' : 'initial';
  const receipt = id => messages.find(m => m.role === 'tool' && m.tool_call_id === id);
  const teamId = 'team_' + stage, writeId = 'write_' + stage;
  if (!receipt(teamId)) {
    const args = userChanged ? { previousGoalTurnId: 'latest', reviseTaskIds: ['sound'],
      tasks: manualEdit ? [] : [{ ...initialTasks[0], instruction: '首响改为全片第 8.5 秒。' }] } : { tasks: initialTasks };
    return tool('goal_team_run', args, teamId);
  }
  const team = parse(asText(receipt(teamId)));
  if (team?.status !== 'completed') return answer('协作未验收，请检查协作卡。');
  const shots = team.tasks.find(t => t.id === 'shots');
  const sound = team.tasks.find(t => t.id === 'sound');
  const look = team.tasks.find(t => t.id === 'look');
  const readId = 'read_' + stage;
  if (!receipt(readId)) return tool('canvas_get', {}, readId);
  const canvasPayload = parse(asText(receipt(readId)));
  const canvas = (canvasPayload?.result ?? canvasPayload)?.canvas;
  if (!canvas) throw Error('local canvas read failed');
  if (!receipt(writeId)) {
    if (!userChanged) {
      return tool('canvas_nodes_create', { expectedRevision: canvas.revision, nodes: [
        { type: 'text', title: '声音卡', prompt: sound.output },
        { type: 'text', title: '三镜分镜', prompt: shots.output },
        { type: 'text', title: '港口色彩', prompt: look.output },
      ] }, writeId);
    }
    const node = canvas.nodes.find(n => n.title === '三镜分镜');
    const source = canvas.nodes.find(n => n.title === '声音卡');
    if (!node || !source) throw Error('original canvas nodes missing');
    const updateSourceId = 'write_sound_' + stage;
    let revision = canvas.revision;
    if (source.metadata?.content !== sound.output) {
      if (!receipt(updateSourceId)) return tool('canvas_node_update', { expectedRevision: revision,
        nodeId: source.id, patch: { content: sound.output } }, updateSourceId);
      const updated = parse(asText(receipt(updateSourceId)));
      revision = (updated?.result ?? updated)?.revision;
    }
    return tool('canvas_node_update', { expectedRevision: revision, nodeId: node.id, patch: { content: shots.output } }, writeId);
  }
  if (!asText(receipt(writeId)).includes('revision')) return answer('画布写入没有成功。');
  return answer(userChanged ? '分镜已按声音卡的最新时码复检并更新。' : '分镜与色彩卡已验收并写入画布。');
}

const server = createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const part of req) raw += part;
    const { messages, tools } = JSON.parse(raw);
    const delta = respond(messages, tools);
    const id = randomUUID();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const choice of [{ delta: { role: 'assistant', ...delta }, finish_reason: null },
      { delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }]) {
      res.write('data: ' + JSON.stringify({ id, model: 'local-verification', object: 'chat.completion.chunk',
        choices: [{ index: 0, ...choice }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  } catch (error) {
    console.error(error.message);
    res.writeHead(400).end('invalid local verification request');
  }
});
server.listen(Number(process.argv[2] || 0), '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port));
