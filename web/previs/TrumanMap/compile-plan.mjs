import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createServer } from 'vite'
import { validatePlan, reviewFrames } from '../trumanmap-director/scripts/director.mjs'

const [planPath, outputPath, stagePath, designPath] = process.argv.slice(2)
const readJSON = async name => JSON.parse(await readFile(resolve(name), 'utf8'))
async function main() {
  if (!planPath || !outputPath) throw Error('用法  node compile-plan.mjs 计划.json 新工程.json [纯布景.json [场景方案.json]]')
  const plan = await readJSON(planPath)
  const scene = stagePath ? await readJSON(stagePath) : undefined
  const blocking = designPath ? (await readJSON(designPath)).blocking : undefined
  const issues = validatePlan(plan, {props: scene?.objects?.map(o=>o.name) ?? []})
  if (issues.length) throw Error(issues.map(({path,message})=>path+' '+message).join('\n'))
  const server = await createServer({
    root: import.meta.dirname, logLevel: 'error',
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    optimizeDeps: {noDiscovery:true,include:[]},
  })
  try {
    const {compileDirectorPlan} = await server.ssrLoadModule('/src/compileDirectorPlan.ts')
    const {document,notes} = compileDirectorPlan(plan, {scene,blocking})
    const {parseSceneDocument} = await server.ssrLoadModule('/src/sceneValidation.ts')
    const text = JSON.stringify(document)
    const saved = parseSceneDocument(JSON.parse(text))
    const shots = (saved.cameras??[]).flatMap(c=>c.shots??[]).sort((a,b)=>a.start-b.start)
    if (shots.length!==plan.shots.length || shots.some((s,i) =>
      Math.abs(s.start-plan.shots[i].start)>0.001 ||
      Math.abs(s.end-plan.shots[i].start-plan.shots[i].seconds)>0.001 ||
      (s.note??'')!==(plan.shots[i].line??''))) throw Error('镜头数、时间或字幕与计划不符')
    await writeFile(resolve(outputPath),text,{flag:'wx'})
    console.log(JSON.stringify({file:outputPath, format:saved.film?.format, tracks:saved.life?.tracks?.length??0,
      shots:shots.length, duration:shots.at(-1)?.end, notes, samples24fps:reviewFrames(plan,24)}))
  } finally { await server.close() }
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
