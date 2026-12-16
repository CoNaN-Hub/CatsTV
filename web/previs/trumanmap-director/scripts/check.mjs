import {readFile} from 'node:fs/promises'
import {validatePlan,reviewFrames} from './director.mjs'
try {
  if (!process.argv[2]) throw Error('用法  node scripts/check.mjs 计划.json [帧率]')
  const plan=JSON.parse(await readFile(process.argv[2],'utf8'))
  const issues=validatePlan(plan)
  const samples=issues.length?[]:reviewFrames(plan,Number(process.argv[3]??24))
  console.log(JSON.stringify({ok:!issues.length,issues,samples},null,2))
  if (issues.length) process.exitCode=1
} catch(e) {
  console.error(e.message)
  process.exitCode=1
}
