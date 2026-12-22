import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createAssetManager } from '../src/mc-assets.mjs'

// Set ENTITY_WEBGL_BROWSER to a Chromium executable to run the full GL pipeline.
const browser = process.env.ENTITY_WEBGL_BROWSER

async function measureEyes() {
  const { VoxelWorldEngine } = await import('/engine/voxel-renderer.js')
  const canvas = document.querySelector('canvas')
  const engine = new VoxelWorldEngine(canvas, [])
  const gl = engine.gl
  const result = {}
  const ids = ['enderman', 'spider', 'phantom', 'creaking', 'ender_dragon']
  engine.setEntities(ids.map(id => ({ id })))
  const response = await fetch('/models', { method: 'POST', body: JSON.stringify(engine.getUniqueEntityDescriptors()) })
  await engine.applyResolvedAssets(await response.json())
  function frame(model, parts, strictDepth = false) {
    model.parts = parts
    engine._rebuildMesh()
    // Replay the old LESS pass with identical vertices and atlas.
    if (strictDepth) engine.eyeCount = 0
    engine.needsRender = true
    engine._render()
    if (gl.getParameter(gl.DEPTH_FUNC) !== gl.LESS || !gl.getParameter(gl.DEPTH_WRITEMASK)) throw Error('depth state')
    const pixels = new Uint8Array(canvas.width * canvas.height * 4)
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    if (gl.getError()) throw Error('WebGL error')
    return pixels
  }
  for (const id of ids) {
    engine.setEntities([{ id, x: 0, y: 0, z: 0 }])
    const model = engine._getModelForEntity({ id })
    const parts = model.parts
    const base = parts.filter(p => p.name !== 'eyes')
    const eyes = parts.find(p => p.name === 'eyes')
    const { from, to } = eyes.elements[0]
    const center = from.map((v, i) => ((v + to[i])/2 + eyes.offset[i])/16)
    engine.camera = { target: center, yaw: 0, pitch: 0, distance: Math.max(1, (to[0]-from[0])/8) }
    result[id] = []
    for (const night of [false, true]) {
      engine.nightMode = night
      engine.nightBlend = Number(night)
      const off = frame(model, base)
      const strict = frame(model, parts, true)
      const on = frame(model, parts)
      let brighter = 0
      for (let i = 0; i < on.length; i += 4) {
        if (off[i+3] !== 255 || strict[i] !== off[i] || strict[i+1] !== off[i+1] || strict[i+2] !== off[i+2]) continue
        if (on[i]+on[i+1]+on[i+2] > off[i]+off[i+1]+off[i+2]+20) brighter++
      }
      result[id].push(brighter)
    }
  }
  return result
}

test('WebGL2 eyes brighten opaque base pixels in day and night', { skip: !browser }, async t => {
  const profile = mkdtempSync(join(tmpdir(), 'blockforge-webgl-'))
  t.after(() => rmSync(profile, { recursive: true, force: true, maxRetries: 5 }))
  const manager = createAssetManager({ dataDir: profile, extraPaths: process.env.MINECRAFT_JAR ? [process.env.MINECRAFT_JAR] : [] })
  const scripts = ['/engine/voxel-renderer.js', '/modules/limits.js', '/modules/fluid-sim.js', '/modules/fluid-faces.js', '/modules/highlight-colors.js']
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname
    if (path === '/') {
      res.setHeader('Content-Type', 'text/html')
      res.end(`<canvas style="width:256px;height:256px"></canvas><script type="module">
        try { document.body.textContent = JSON.stringify(await (${measureEyes})()) }
        catch (err) { document.body.textContent = err.stack }
      </script>`)
    } else if (path === '/models') {
      let body = ''
      for await (const chunk of req) body += chunk
      res.end(JSON.stringify(manager.resolveStates([], JSON.parse(body))))
    } else if (scripts.includes(path)) {
      res.setHeader('Content-Type', 'text/javascript')
      res.end(readFileSync(join(import.meta.dirname, '../public', path)))
    } else if (path.startsWith('/api/assets/texture/')) {
      res.setHeader('Content-Type', 'image/png')
      res.end(manager.getTexturePng(path.slice('/api/assets/texture/'.length, -4)))
    } else res.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { stdout } = await promisify(execFile)(browser, [
    '--headless', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--no-first-run',
    '--user-data-dir=' + profile, '--virtual-time-budget=12000', '--dump-dom',
    'http://127.0.0.1:' + server.address().port
  ], { windowsHide: true, timeout: 45000 })
  const body = stdout.match(/<body>([\s\S]+)<\/body>/)?.[1]
  assert.ok(body?.startsWith('{'), stdout)
  t.diagnostic(body)
  const results = Object.values(JSON.parse(body))
  assert.equal(results.length, 5)
  for (const [day, night] of results) assert.ok(day > 0 && night > 0, body)
})
