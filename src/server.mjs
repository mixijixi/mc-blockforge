import { createServer as httpServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { realpath, stat, readFile, mkdir, readdir, open, unlink } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createBlueprintStore, validate } from './store.mjs'
import { createAssetManager } from './mc-assets.mjs'
import { decodeLitematic, encodeLitematic, generateMcfunction, safeName } from './exporters.mjs'

const root = resolve(import.meta.dirname, '..')
const limit = 16 * 1024 * 1024
const blueprintLimit = 32 * 1024 * 1024
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2'
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

async function readBytes(req, maxBytes = limit) {
  const parts = []
  let length = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    length += part.length
    if (length > maxBytes) {
      req.resume()
      fail(413, '请求体超过 ' + maxBytes / 1048576 + ' MB')
    }
    parts.push(part)
  }
  return Buffer.concat(parts, length)
}

function mediaType(req) {
  return req.headers['content-type']?.split(';')[0].trim().toLowerCase()
}

async function body(req, maxBytes = limit) {
  const type = mediaType(req)
  // Older local clients use fetch's default text/plain for JSON strings.
  if (type !== 'application/json' && !(type === 'text/plain' && req.headers.origin === undefined)) {
    fail(415, '请使用 application/json')
  }
  const bytes = await readBytes(req, maxBytes)
  let input
  try {
    input = JSON.parse(bytes.toString('utf8'))
  } catch {
    fail(400, 'JSON 格式错误')
  }
  validate(input && typeof input === 'object' && !Array.isArray(input), '请求体必须为对象')
  return input
}

async function importLitematic(req) {
  let filename = req.headers['x-filename']
  let bytes
  if (mediaType(req) === 'application/json') {
    const input = await body(req)
    filename = input.filename ?? filename
    const { base64 } = input
    validate(typeof base64 === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(base64), 'Base64 数据无效')
    bytes = Buffer.from(base64, 'base64')
    const canonical = bytes.toString('base64')
    validate(base64 === canonical || base64 === canonical.replace(/=+$/, ''), 'Base64 数据无效')
  } else {
    if (!['application/octet-stream', 'application/x-nbt'].includes(mediaType(req))) fail(415, '需要二进制投影文件')
    bytes = await readBytes(req)
    if (filename) {
      try {
        filename = decodeURIComponent(filename)
      } catch {
        // A literal percent sign is also valid in a filename.
      }
    }
  }
  const decoded = decodeLitematic(bytes)
  if (!decoded.name.trim()) {
    const leaf = typeof filename === 'string' ? filename.split(/[\\/]/).at(-1) : ''
    decoded.name = leaf.replace(/\.litematic$/i, '').trim() || 'BlockForge'
  }
  return decoded
}

function json(res, status, value) {
  const data = Buffer.from(JSON.stringify(value))
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length })
  res.end(data)
}

function downloadDisposition(name) {
  validate(typeof name === 'string', '蓝图名称必须是字符串')
  const fallback = safeName(name) + '.litematic'
  const title = name.toWellFormed().replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').trim() || 'BlockForge'
  const filename = Array.from(title).slice(0, 100).join('') + '.litematic'
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, char =>
    '%' + char.charCodeAt(0).toString(16).toUpperCase())
  return "attachment; filename=\"" + fallback + "\"; filename*=UTF-8''" + encoded
}

async function archiveProjection(dir, name, data) {
  await mkdir(dir, { recursive: true })
  let base = Array.from(name.toWellFormed().replace(/[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/\.litematic$/i, '').trim()).slice(0, 60).join('').replace(/[. ]+$/, '') || '方块工坊建筑'
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)) base = '_' + base
  for (let n = 1; ; n++) {
    const filename = base + (n === 1 ? '' : ' (' + n + ')') + '.litematic'
    const file = join(dir, filename)
    let handle
    try { handle = await open(file, 'wx') }
    catch (error) {
      if (error.code === 'EEXIST') continue
      throw error
    }
    try {
      try { await handle.writeFile(data) } finally { await handle.close() }
      return filename
    } catch (error) {
      await unlink(file).catch(() => {})
      throw error
    }
  }
}

async function api(req, res, path, store, assetManager, libraryDir) {
  const ok = (data, status = 200) => json(res, status, { ok: true, data })
  const method = req.method
  if (method === 'GET' && path === '/api/assets/sources') return ok(assetManager.listSources())
  if (method === 'POST' && path === '/api/assets/refresh') {
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'])) await body(req)
    return ok(assetManager.refreshSources())
  }
  const source = path.match(/^\/api\/assets\/source\/([^/]+)$/)
  if (source && method === 'DELETE') return ok(assetManager.deleteUploadedSource(source[1]))
  if (method === 'GET' && path === '/api/assets/catalog') return ok(assetManager.getBlockCatalog())
  if (method === 'GET' && path === '/api/assets/zh-names') {
    return json(res, 200, { ok: true, ...assetManager.getOfficialZhNames() })
  }
  if (method === 'GET' && path === '/api/assets/pixel-palette') return ok(assetManager.getPixelPalette())
  if (method === 'POST' && path === '/api/assets/select') {
    if (mediaType(req) === 'application/octet-stream') {
      const filename = req.headers['x-filename'] || 'pack.zip'
      let decoded
      try {
        decoded = decodeURIComponent(filename)
      } catch {
        decoded = filename
      }
      const bytes = await readBytes(req, 128 * 1024 * 1024)
      return ok(assetManager.loadUploadedPack(decoded, bytes))
    }
    const input = await body(req)
    if (input.clearOverlay === true) return ok(assetManager.selectSource(null, { clearOverlay: true }))
    return ok(assetManager.selectSource(input.id ?? input.path, { allowExternalPath: false }))
  }
  if (method === 'POST' && path === '/api/assets/resolve') {
    const input = await body(req)
    validate(input && typeof input === 'object' && !Array.isArray(input), '无效的资源请求')
    return ok(assetManager.resolveStates(input.states, input.entities, { isolateFailures: true }))
  }
  const iconPrefix = '/api/assets/icon/'
  const texturePrefix = '/api/assets/texture/'
  const isIcon = path.startsWith(iconPrefix)
  if (method === 'GET' && (isIcon || path.startsWith(texturePrefix))) {
    const png = isIcon ? assetManager.getBlockIconPng(path.slice(iconPrefix.length))
      : assetManager.getTexturePng(path.slice(texturePrefix.length))
    if (!png) fail(404, isIcon ? '未找到方块图标' : '未找到贴图')
    // Composite versions use "+" as a separator. Accept both raw and escaped URLs.
    const pack = new URL(req.url, 'http://localhost').searchParams.get('pack')?.replaceAll(' ', '+')
    const current = pack && pack === assetManager.listSources().activeId
    res.writeHead(200, {
      'Content-Type': 'image/png', 'Content-Length': png.length,
      'Cache-Control': current ? 'public, max-age=3600' : 'no-cache'
    })
    return res.end(png)
  }
  if (path === '/api/health' && method === 'GET') {
    return ok({ app: 'BlockForge Studio', status: 'ok', version: 1, uptimeSec: process.uptime() })
  }
  if (path === '/api/blueprints') {
    if (method === 'GET') return ok(await store.listBlueprints())
    if (method === 'POST') return ok(await store.createBlueprint(await body(req, blueprintLimit)), 201)
  }
  const match = path.match(/^\/api\/blueprints\/([^/]+)$/)
  if (match) {
    const id = match[1]
    if (method === 'GET') return ok(await store.getBlueprint(id))
    if (method === 'PUT') return ok(await store.updateBlueprint(id, await body(req, blueprintLimit)))
    if (method === 'DELETE') return ok(await store.deleteBlueprint(id))
  }
  if (method === 'POST' && path === '/api/import/litematic') {
    return ok(await importLitematic(req))
  }
  if (method === 'POST' && path === '/api/export/mcfunction') {
    return ok(generateMcfunction(await body(req, blueprintLimit)))
  }
  if (method === 'GET' && path === '/api/projections') {
    await mkdir(libraryDir, { recursive: true })
    const entries = await readdir(libraryDir, { withFileTypes: true })
    return ok(entries.filter(e => e.isFile() && /\.litematic$/i.test(e.name)).map(e => e.name)
      .sort((a,b) => a.localeCompare(b, 'zh-CN', {numeric:true})))
  }
  if (method === 'GET' && path.startsWith('/api/projections/')) {
    const name = path.slice('/api/projections/'.length)
    validate(/^[^/\\:]+\.litematic$/i.test(name), '投影文件名无效')
    const file = await realpath(join(libraryDir, name))
    validate(relative(await realpath(libraryDir), file) === name, '投影不在蓝图库内')
    validate((await stat(file)).size <= limit, '投影文件过大')
    return ok(decodeLitematic(await readFile(file)))
  }
  if (method === 'POST' && path === '/api/export/litematic') {
    const input = await body(req, blueprintLimit)
    const disposition = downloadDisposition(input.name === undefined ? 'BlockForge' : input.name)
    const data = encodeLitematic(input)
    if (input.archive === true) {
      try {
        const filename = await archiveProjection(libraryDir, input.name ?? 'BlockForge', data)
        return ok({ filename, bytes: data.length }, 201)
      } catch (error) {
        fail(500, '无法写入蓝图库，请检查文件夹权限或磁盘空间（' + error.code + '）')
      }
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream', 'Content-Length': data.length,
      'Content-Disposition': disposition
    })
    return res.end(data)
  }
  fail(404, '接口不存在')
}

async function serve(req, res, path, publicDir) {
  if (!['GET', 'HEAD'].includes(req.method)) fail(405, '不支持该请求方式')
  const base = await realpath(publicDir)
  const file = await realpath(join(base, path === '/' ? 'index.html' : path.slice(1)))
  const local = relative(base, file)
  if (local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) fail(403, '禁止访问')
  const info = await stat(file)
  if (!info.isFile()) fail(404, '文件不存在')
  const data = req.method === 'HEAD' ? undefined : await readFile(file)
  res.writeHead(200, {
    'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
    'Content-Length': data?.length ?? info.size
  })
  res.end(data)
}

async function runningStudio(port) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/api/health', {
      signal: AbortSignal.timeout(1500), redirect: 'error'
    })
    const health = await response.json()
    return health.ok && health.data?.app === 'BlockForge Studio' && health.data.status === 'ok'
  } catch {
    return false
  }
}

export function createServer({
  dataDir = join(root, 'data'), publicDir = join(root, 'public'), port = 3567, host = '127.0.0.1', extraPaths = []
} = {}) {
  const store = createBlueprintStore(dataDir)
  const assetManager = createAssetManager({ dataDir, extraPaths })
  const server = httpServer(async (req, res) => {
    try {
      const { host, origin } = req.headers
      if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(host)) fail(403, '非法 Host')
      if (!['GET', 'HEAD'].includes(req.method) && origin !== undefined &&
          !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(origin)) fail(403, '禁止跨站写入')
      let path
      try {
        path = decodeURIComponent(req.url.split('?')[0])
      } catch {
        fail(400, 'URL 编码无效')
      }
      if (!path.startsWith('/') || /[\\:\0]/.test(path) || path.split('/').includes('..')) {
        fail(403, '禁止访问')
      }
      if (path.startsWith('/api/')) await api(req, res, path, store, assetManager, resolve(dataDir, '..', '蓝图库'))
      else await serve(req, res, path, publicDir)
    } catch (error) {
      const missing = ['ENOENT', 'ENOTDIR'].includes(error.code)
      const status = error.status ?? (missing ? 404 : 500)
      if (status === 500) console.error(error)
      json(res, status, { ok: false, error: error.status ? error.message : missing ? '文件不存在' : '服务器错误' })
    }
  })
  async function start({ reuseExisting = false } = {}) {
    for (let offset = 0; ; offset++) {
      try {
        server.listen(port ? port + offset : 0, host)
        await once(server, 'listening')
        return server.address()
      } catch (error) {
        if (error.code !== 'EADDRINUSE' || !port) throw error
        // Another launcher may have bound the port just after the initial health check.
        if (reuseExisting && host === '127.0.0.1' && await runningStudio(port + offset)) {
          return { port: port + offset, reused: true }
        }
        if (offset === 20 || port + offset >= 65535) throw error
      }
    }
  }
  async function close() {
    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
        server.closeIdleConnections?.()
      })
    }
    await store.flush()
  }
  return { server, store, assetManager, start, close }
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] || '')) {
  const app = createServer({ port: Number(process.env.PORT || 3567) })
  const { port, reused } = await app.start({ reuseExisting: true })
  if (reused) console.log('方块工坊已在运行，直接打开 http://127.0.0.1:' + port)
  else console.log('BlockForge Studio running at http://127.0.0.1:' + port)
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    const browser = spawn('explorer.exe', ['http://127.0.0.1:' + port], { windowsHide: true, stdio: 'ignore' })
    browser.on('error', error => console.error(error.message))
    browser.unref()
  }
}
