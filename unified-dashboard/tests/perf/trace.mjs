import { chromium } from '@playwright/test'
import { resolve } from 'node:path'
// Use React's profiling build so development-only checks do not dominate mounts.
process.env.NODE_ENV = 'production'
const { createServer } = await import('vite')
process.env.VITE_API_BASE = 'http://127.0.0.1:1'
let stream
const requests = []
let phase = 'mount'
const server = await createServer({
  cacheDir: '.vite-cache/perf',
  optimizeDeps: { entries: ['tests/perf/index.html'] },
  resolve: {alias: {'react-virtuoso': resolve('../packages/soul-ui/node_modules/react-virtuoso')}},
  server:{host:'127.0.0.1', port:0, open:false, headers:{
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp'
  }},
  plugins:[{name:'offline', configureServer(vite) {
    vite.middlewares.use('/api', (req,res) => {
      requests.push([phase,req.url])
      if (req.url.startsWith('/sessions/stream')) {
        res.writeHead(200, {'Content-Type':'text/event-stream'})
        res.write(': open\n\n')
        stream = res
      } else {
        res.setHeader('Content-Type','application/json')
        res.end(JSON.stringify({sessions:[],total:0}))
      }
    })
  }}]
})
await server.listen()
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try {
  const page = await browser.newPage()
  const base = server.resolvedUrls.local[0]
  await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort())
  page.on('pageerror', e => console.error(e.message))
  page.on('console', m => { if(m.type()==='error') console.error(m.text().slice(0,200)) })
  await page.goto(base+'tests/perf/')
  await page.waitForFunction(() => !!window.benchmark)
  if (!await page.evaluate(() => crossOriginIsolated)) throw Error('High-resolution clock unavailable')
  for (const id of ['board','chat','unvirtualized']) {
    console.log(JSON.stringify(await page.evaluate(id => window.benchmark(id), id)))
  }
  const catalog = {folders:[], sessions:{}, homeFolderId:null}
  for (const [label,data] of Object.entries({
    first:{type:"stream_meta",instance_id:"offline",latest_id:1},
    catalog:{type:"catalog_updated",catalog},
    identical:{type:"catalog_updated",catalog},
    meta2:{type:"stream_meta",instance_id:"offline",latest_id:2}
  })) {
    phase = label
    stream.write('event: '+data.type+'\ndata: '+JSON.stringify(data)+'\n\n')
    await page.waitForTimeout(750)
  }
  console.log(JSON.stringify(requests))
  if (!requests.some(([p]) => p==='meta2')) throw Error('Missing reconnect refetch')
} finally {
  stream?.end()
  await browser.close()
  await server.close()
}
