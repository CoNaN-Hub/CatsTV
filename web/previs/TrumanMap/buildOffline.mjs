// Run with node buildOffline.mjs. Vite builds in memory, leaving dist untouched.
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const root = import.meta.dirname
const target = process.argv[2] ? resolve(process.argv[2]) : resolve(root, '../白模预演-离线版.html')
const template = await readFile(resolve(root, 'index.html'), 'utf8')
const notices = await readFile(resolve(root, 'public/notices.txt'), 'utf8')
const entry = '<script type="module" src="/src/main.ts"></script>'
if (!template.includes(entry)) throw new Error('找不到白模编辑器入口')

const { output } = await build({
  root,
  configFile: false,
  plugins: [vue()],
  base: './',
  build: {
    target: 'es2022',
    write: false,
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: () => true,
    rolldownOptions: {
      input: resolve(root, 'src/main.ts'),
      output: { codeSplitting: false },
    },
  },
})

const js = output.find(file => file.type === 'chunk' && file.isEntry)
const css = output.find(file => file.type === 'asset' && file.fileName.endsWith('.css'))
// Rolldown may report its own chunk for a lazy import inlined into that chunk.
if (!js || !css || output.length !== 2 || js.imports.length || js.dynamicImports.some(name => name !== js.fileName)) {
  throw new Error('有文件未打包进离线版，请检查 ' + output.map(file => file.fileName).join(', '))
}

// Escape HTML end tags in bundled strings without altering their runtime values.
const script = js.code.replace(/<(?=\/script\b|script\b|!--)/gi, '\\x3c')
const style = css.source.toString().replace(/<(?=\/style\b)/gi, '\\3c ')
const credits = notices.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
const html = template
  .replace('</head>', () => `<style>${style}</style>\n</head>`)
  .replace(entry, () => `<pre hidden id="notices">${credits}</pre>\n<script type="module">\n${script}\n</script>`)
await writeFile(target, html)
console.log(target, Buffer.byteLength(html), 'bytes')
