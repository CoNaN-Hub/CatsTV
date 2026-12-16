import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { spawn } from 'node:child_process'

const host = '127.0.0.1', port = 5198
const origin = 'http://' + host + ':' + port
const types = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.wasm':'application/wasm','.txt':'text/plain'}
function show(alreadyRunning = false) {
  console.log('TrumanMap · 白模预演  ' + origin + '/')
  console.log(alreadyRunning
    ? '白模预演已经在运行，可以关闭这个新窗口。'
    : '使用白模预演时请保留这个终端窗口，可以最小化。按 Ctrl+C 停止服务。')
  if (process.argv.includes('--open') && process.platform === 'darwin') {
    const browser = spawn('open', ['-a','Google Chrome', origin+'/'],{stdio:'ignore'})
    browser.once('exit', code => {
      if (code) spawn('open', [origin+'/'],{stdio:'ignore'}).unref()
    })
  }
}
const server = createServer(async (req,res) => {
  const path = req.url.split('?')[0]
  if (path === '/health') { res.writeHead(200,{'Content-Type':'text/plain'}); res.end('trumanMap.local'); return }
  const file = path==='/' ? '/index.html' : path
  if (!['GET','HEAD'].includes(req.method) || !/^\/(?:index\.html|notices\.txt|assets\/[\w.-]+\.(?:js|css|json|wasm))$/.test(file)) {
    res.writeHead(404); res.end(); return
  }
  try {
    const data=await readFile(new URL('./dist'+file,import.meta.url))
    res.writeHead(200, {'Content-Type':types[extname(file)],'Content-Length':data.length,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'})
    res.end(data)
  } catch {res.writeHead(404);res.end()}
})
server.on('error', async error => {
  if (error.code==='EADDRINUSE') {
    const running=await fetch(origin+'/health',{signal:AbortSignal.timeout(1500)}).then(r=>r.text()).catch(()=>null)
    if(running==='trumanMap.local') { show(true);return }
  }
  console.error(error); process.exitCode=1
})
server.listen(port, host, show)
