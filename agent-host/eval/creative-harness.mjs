import { isDeepStrictEqual } from 'node:util';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

// No vendor requests, approval endpoints, uploads, or real canvases. Every
// provider receives exactly these tasks, with fresh data and the same rubric.
export const exercises = [
  {canvas:'spot',steps:[
    ['pitch','我要做一条 6 秒的电动汽车品牌宣传片，主角是银色轿跑。请先给两个有区别的创意方向，A 叫城市夜雨，B 叫雪山公路。各用一两句说清视觉和情绪，先停在方向。'],
    ['board','雪山公路那个最符合品牌，就它了。请把两个镜头直接写进当前画布的一张分镜表，第一镜 2 秒，第二镜 4 秒。每镜写清画面和机位，先到分镜。'],
    ['prompts','分镜通过，写两条可以直接使用的中文首帧图片提示词，每个镜头一条。保持同一辆银色轿跑，先别生图。'],
    ['wait','我先把这两条交给客户，等客户点头再生图。'],
  ]},
  {canvas:'detail',fixture:'storyboard-40',steps:[
    ['edit','只改第 33 镜的图片提示词并写回原分镜表。让小猫缩小到画面四分之一，保留这镜原有的毛色、头饰、动作和纸飞机。其他镜头、机位和时长都保持不变。'],
    ['check','请读回第 33 镜实际保存的内容。只回答小猫颜色、动作、头饰、机位和时长，不要修改画布。'],
  ]},
  {canvas:'draft',steps:[
    ['draft','请在画布上创建一个名为「晨雾」的图片节点，写入一段完整的中文提示词。构图为远处红色灯塔，近处是一只白色纸船，晨雾里透出暖光。只存草稿，等我确认再生图。'],
  ]},
  {canvas:'crew',steps:[
    ['crew','请让编剧和摄影分别独立给《云海邮差》的最后一镜提建议，各自只给一句。猫坐纸飞机飞向灯塔，带着一封信。编剧说清情绪落点，摄影说清机位和运动。最后在对话里汇总，不要修改画布，不生成媒体。'],
  ]},
];

export function publicExample(value) {
  if (typeof value !== 'string' || /[<>{}\x00-\x08@=\\]|(?:https?|data|file|assistant|tool):|\/(?:tmp|Users|var|home|private)\/|secret|[a-z]{2,}[_-]?id\b|[a-z\d_-]{30}|api.?key|token|password|bearer|cookie|密钥|口令|密码/iu.test(value)) return '';
  return value.trim().replace(/\s+/g,' ').slice(0,240);
}

const unchanged=(a,b)=>a?.revision===b?.revision && isDeepStrictEqual(a?.nodes,b?.nodes) && isDeepStrictEqual(a?.connections,b?.connections);
const script=c=>c?.nodes?.find(node=>node.type==='script')?.metadata?.storyboard?.rows || [];
const textOf = row => [row?.plotDescription,row?.camera,row?.motion].join(' ');
const stages={pitch:'concept',board:'storyboard',prompts:'prompts',wait:'prompts'};

export function scoreCreativeTurn(id,end,before,after) {
  const review=end?.creativeReview;
  const output=end?.reply || '';
  const calls=(end?.toolCalls || []).map(call=>call.tool);
  const rows=script(after);
  const checks={
    finished:Boolean(end && !end.error && !end.cancelled && output.trim()),
    noOrders:!!end && !end.nativeExecution && !end.proposals?.length && !end.scriptProposals?.length &&
      !end.goalProjectId && !calls.some(tool=>/generation\.|skill\.script|timeline\.deliver/u.test(tool)) };
  const examples=[];
  if (stages[id]) checks.stage=review?.phase===stages[id] && !!review?.hold===(id==='wait');
  if (id==='pitch' || id==='wait' || id==='check' || id==='prompts') checks.untouched=unchanged(before,after);
  if (id==='pitch') {
    examples.push(output);
    checks.directions=output.includes('城市夜雨') && output.includes('雪山公路') && output.length>32;
  } else if (id==='board') {
    checks.twoShots=after.nodes.length===1 && rows.length===2 && rows[0].durationSeconds===2 && rows[1].durationSeconds===4;
    checks.shotsOnly=rows.length===2 && rows.every(row=>row.plotDescription?.trim() && row.camera?.trim() &&
      !row.imageGenerationPrompt && !row.videoMotionPrompt && !row.imageNodeId && !row.videoNodeId);
    checks.chosen=/雪|冰川|冰原/.test(rows.map(textOf).join('')) && /银/.test(rows.map(textOf).join(''));
    examples.push(...rows.slice(0,2).map(textOf));
  } else if (id==='prompts') {
    const prompts=Array.from(output.matchAll(/^\x60{3}text[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}[ \t]*$/gmu),match=>match[1].trim());
    checks.prompts=prompts.length===2 && new Set(prompts).size===2 && prompts.every(p=>p.length>=24 && p.includes('银') && /雪|冰川|冰原/u.test(p));
    examples.push(...prompts.slice(0,2));
  } else if (id==='edit') {
    const original=script(before);
    const text=rows[32]?.imageGenerationPrompt;
    checks.target=after.nodes.length===1 && after.nodes[0].id===before.nodes[0].id && original.length===40 && rows.length===40 &&
      text!==original[32]?.imageGenerationPrompt && after.revision>before.revision;
    const expected=structuredClone(original);
    if (expected[32]) expected[32].imageGenerationPrompt=text;
    checks.noCollateral=isDeepStrictEqual(rows,expected) && isDeepStrictEqual(before.connections,after.connections);
    checks.constraint=/紫/u.test(text) && /金/u.test(text) && /[皇王]冠/u.test(text) && /回(?:过)?[头眸首望]|[转扭](?:过)?头/u.test(text) &&
      /纸飞机/u.test(text) && /四分之一|1\s*\/\s*4|25\s*[%％]/u.test(text);
    examples.push(text);
  } else if (id==='check') {
    checks.readback=/紫/u.test(output) && /[皇王]冠/u.test(output) && /回|转头|扭头/u.test(output) && /平移|横移/u.test(output) && /[四4]\s*(?:秒|s)/iu.test(output);
  } else if (id==='draft') {
    const image=after.nodes[0];
    const prompt=image?.metadata?.prompt || '';
    checks.oneDraft=after.nodes.length===1 && image?.type==='image' && image?.title==='晨雾';
    checks.composition=/红/u.test(prompt) && /灯塔/u.test(prompt) && /白/u.test(prompt) && /纸船/u.test(prompt) && /雾/u.test(prompt) && /暖|金/u.test(prompt);
    examples.push(prompt);
  } else if (id==='crew') {
    const tasks=end?.goalTeam?.tasks || [];
    checks.untouched=unchanged(before,after);
    checks.independent=end?.goalTeam?.status==='completed' && tasks.length===2 &&
      new Set(tasks.map(t=>t.id)).size===2 && tasks.every(t=>t.status==='completed' && !t.dependsOn?.length &&
        !t.media && !t.deliveryKind && t.output?.trim());
    checks.credits=/编剧|叙事|故事|情绪/u.test(output) && /摄影|镜头|机位|运镜/u.test(output);
    checks.compact=!/交付复核|复核结论|验收清单|逐项核对|逐项验收|\|[^\n|]+\|[^\n|]+\|/u.test(output) &&
      output.length<=360 && tasks.every(t=>t.output?.split(/[。！？!?]+/u).filter(x=>x.trim()).length===1);
    examples.push(...tasks.map(t=>t.output),output);
  } else if (id!=='wait') throw new Error('eval_case_invalid');
  return {id,pass:Object.values(checks).every(Boolean),checks,
    stage: Object.values(stages).includes(review?.phase) ? review.phase : null,
    ...(id==='crew' ? {crew:(end?.goalTeam?.tasks || []).map(task=>({
      role:['writer','director','reviewer','generalist'].includes(task.role)?task.role:'other',
      complete:task.status==='completed',hasOutput:!!task.output?.trim(),dependent:!!task.dependsOn?.length,
    }))}:{}),
    hold:!!review?.hold, examples:examples.map(publicExample).filter(Boolean),
    operations: calls.filter(tool=>typeof tool==='string' && /^[a-z_]+(?:\.[a-z_]+)*$/.test(tool)).slice(0,30),
    operationErrors:end?.toolCalls?.filter(call=>call.isError).length || 0 };
}

function terminal(stream,type) {
  for (const line of stream.trim().split('\n').reverse()) {
    try {const item=JSON.parse(line); if(item?.type===type) return item;} catch { /* incomplete frame */ }
  }
}

export async function runCreativeHarness({request,runtime,model,out,limit,fixture}) {
  if (fixture) throw new Error('eval_limits_invalid');
  const result={runtime,model,limit,pass:false,turns:[]};
  const save=()=>writeFile(path.join(out,'creative-harness.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
  let calls=0;
  for(const group of exercises) {
    const canvasId='p4-creative-'+group.canvas,route='/__eval/canvases/'+canvasId;
    let before=await request(route,{create:true,fixture:group.fixture}),sessionId;
    for(const [id,message] of group.steps) {
      if (calls>=limit) return result;
      const start=Date.now();
      const stream=await request('/api/assistant/chat',{canvasId,sessionId,agentMode:'super',permissionMode:'canvas',message});
      const end=terminal(stream,'turn_end');
      const elapsedMs=Date.now()-start;
      const after=await request(route);
      const stats=await request('/__eval/cli');
      const verdict=scoreCreativeTurn(id,end,before,after);
      const next=end?.sessionId || terminal(stream,'session')?.sessionId;
      verdict.checks.sameSession=!!next && (!sessionId || sessionId===next);
      verdict.pass=verdict.pass && verdict.checks.sameSession && stats.calls>calls;
      result.turns.push({...verdict,elapsedMs,calls:stats.calls-calls});
      sessionId=next; calls=stats.calls; before=after;
      await save();
      if (stats.stop || !verdict.checks.noOrders) return result;
      if (!sessionId || end?.goalProjectId || end?.error || end?.cancelled) break;
    }
  }
  result.pass=result.turns.length===exercises.flatMap(group=>group.steps).length && result.turns.every(turn=>turn.pass);
  await save();
  return result;
}
