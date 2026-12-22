import test from 'node:test';
import {
  auditPortable, auditPortableZip, buildPortable, copyAppFiles, publishPortable, verifyAppFiles,
} from '../scripts/build-portable.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildIcoBuffer } from '../desktop/generate-icon.mjs';

const projectRoot = resolve(fileURLToPath(import.meta.url), '..', '..');

function makeCleanStaged(dir, marker = 'new-app') {
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, '蓝图库'), { recursive: true });
  mkdirSync(join(dir, 'assets-packs'), { recursive: true });
  writeFileSync(join(dir, '方块工坊.exe'), marker);
  return dir;
}

function seedDirtyPortable(dir) {
  mkdirSync(join(dir, 'data', 'desktop-profile', 'Cache'), { recursive: true });
  writeFileSync(join(dir, 'data', 'blueprints.json'), '{"old":"blueprint"}');
  writeFileSync(join(dir, 'data', 'window-state.json'), '{"old":true}');
  writeFileSync(join(dir, 'data', 'desktop-profile', 'Cache', 'data_0'), 'chromium-cache');
  mkdirSync(join(dir, '蓝图库'), { recursive: true });
  mkdirSync(join(dir, 'assets-packs'), { recursive: true });
  writeFileSync(join(dir, '蓝图库', '桥.litematic'), 'old-bridge');
  writeFileSync(join(dir, 'assets-packs', 'old-pack.zip'), 'legacy-pack');
  writeFileSync(join(dir, '旧版残留.txt'), 'legacy-app');
  mkdirSync(join(dir, 'locales'), { recursive: true });
  writeFileSync(join(dir, 'locales', 'zh-CN.pak'), 'old-runtime');
}

test('portable icon generator outputs valid multi-resolution ICO & 256px PNG', () => {
  const { ico, png256 } = buildIcoBuffer([16, 32, 48, 256]);
  // ICO header: reserved=0, type=1, count=4
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 4);
  // PNG signature on 256px icon
  assert.deepEqual([...png256.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png256.readUInt32BE(16), 256);
  assert.equal(png256.readUInt32BE(20), 256);
});


test('portable runtime matches source and serves the packaged renderer and entity models', async t => {
  const work = mkdtempSync(join(tmpdir(), 'fangkuai-portable-'));
  t.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 3 }));
  const fullBuild = process.env.PORTABLE_FULL_BUILD === '1';
  const portable = join(work, '方块工坊-便携版');
  // 已有脏 release 目录场景：旧 data/、desktop-profile 缓存、窗口状态、蓝图、材质包与旧 ZIP
  seedDirtyPortable(portable);
  writeFileSync(join(work, '方块工坊-便携版-win64.zip'), 'stale-zip-from-previous-release');

  let built = null;
  if (fullBuild) {
    built = buildPortable({ releaseRoot: work });
    assert.equal(built.portableDir, portable);
    assert.equal(built.zipOutputPath, join(work, '方块工坊-便携版-win64.zip'));
    // 默认发布构建必须完全干净：目录与 ZIP 均通过严格审计，且不残留旧版备份/暂存目录
    auditPortable(portable);
    auditPortableZip(built.zipOutputPath);
    assert.equal(existsSync(join(portable, '旧版残留.txt')), false);
    assert.equal(existsSync(join(portable, 'data', 'blueprints.json')), false);
    assert.equal(existsSync(join(portable, 'data', 'window-state.json')), false);
    assert.equal(existsSync(join(portable, 'data', 'desktop-profile')), false);
    assert.equal(existsSync(join(portable, 'assets-packs', 'old-pack.zip')), false);
    assert.deepEqual(readdirSync(portable).filter(name => name.startsWith('.')), []);
    assert.deepEqual(readdirSync(work).sort(), ['方块工坊-便携版', '方块工坊-便携版-win64.zip'].sort());
  } else {
    // 非全量环境：同样从脏 release 目录出发，走 publishPortable 的真实发布路径验证默认清理
    const staged = makeCleanStaged(join(work, '.clean-staging', '方块工坊-便携版'));
    copyAppFiles(join(staged, 'resources', 'app'));
    auditPortable(staged);
    publishPortable(staged, portable);
    auditPortable(portable);
    assert.equal(existsSync(join(portable, '旧版残留.txt')), false);
    assert.equal(existsSync(join(portable, 'data', 'blueprints.json')), false);
    assert.equal(readFileSync(join(portable, '方块工坊.exe'), 'utf8'), 'new-app');
    assert.deepEqual(readdirSync(work).filter(name => name.startsWith('.portable-backup')), []);
  }

  const app = join(portable, 'resources', 'app');
  const dataDir = join(portable, 'data');
  const assetsPacks = join(portable, 'assets-packs');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(assetsPacks, { recursive: true });
  auditPortable(portable);
  verifyAppFiles(app);
  for (const file of ['src/mc-entity-models.mjs', 'src/mc-mob-models.mjs', 'public/engine/voxel-renderer.js']) {
    assert.deepEqual(readFileSync(join(app, file)), readFileSync(join(projectRoot, file)), file);
  }
  const { createServer } = await import(pathToFileURL(join(app, 'src/server.mjs')));
  const { VoxelWorldEngine } = await import(pathToFileURL(join(app, 'public/engine/voxel-renderer.js')));

  const srv = createServer({
    dataDir,
    publicDir: join(app, 'public'),
    port: 0,
    host: '127.0.0.1',
    extraPaths: [assetsPacks],
  });
  try {
    const { port } = await srv.start();
    assert.ok(port > 0);
    const base = `http://127.0.0.1:${port}`;
    const renderer = await fetch(base + '/engine/voxel-renderer.js');
    assert.equal(renderer.status, 200);
    assert.deepEqual(Buffer.from(await renderer.arrayBuffer()), readFileSync(join(app, 'public/engine/voxel-renderer.js')));

    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    // Index HTML serves Chinese brand name cleanly
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(html, /方块工坊/);

    // Creating a blueprint persists inside portable dataDir only
    const createRes = await fetch(`http://127.0.0.1:${port}/api/blueprints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '便携测试塔',
        voxels: [{ x: 0, y: 0, z: 0, block: 'stone_bricks' }],
      }),
    });
    assert.equal(createRes.status, 201);
    assert.equal(existsSync(join(dataDir, 'blueprints.json')), true);

    // Every discovered asset source reports its origin ('detected' or 'imported')
    const srcRes = await fetch(`http://127.0.0.1:${port}/api/assets/sources`);
    assert.equal(srcRes.status, 200);
    const srcJson = await srcRes.json();
    for (const s of srcJson.data?.sources || []) {
      assert.ok(s.origin === 'detected' || s.origin === 'imported');
    }
    async function resolveEntities(entities) {
      const response = await fetch(base + '/api/assets/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entities }),
      });
      const result = await response.json();
      assert.equal(response.status, 200, result.error);
      for (const { key } of entities) {
        const model = result.data.entityModels?.[key];
        assert.ok(model?.parts.length, key);
        for (const part of model.parts) {
          assert.ok(part.elements.length, key);
          for (const element of part.elements) {
            assert.ok([...element.from, ...element.to].every(Number.isFinite), key);
            const faces = Object.values(element.faces);
            assert.ok(faces.length, key);
            for (const face of faces) assert.ok(result.data.textures.includes(face.texture), key);
          }
        }
      }
      return result.data;
    }
    const zombie = await resolveEntities([{ id: 'minecraft:zombie', key: 'zombie' }]);
    assert.ok(zombie.entityModels.zombie.parts.length >= 6);
    const texture = 'entity/zombie/zombie';
    assert.ok(zombie.textures.includes(texture));
    const folder = process.env.PORTABLE_SCHEMATICS;
    if (srcJson.data.baseId || folder) {
      const png = await fetch(base + '/api/assets/texture/' + texture);
      assert.equal(png.status, 200);
      assert.equal(Buffer.from(await png.arrayBuffer()).toString('hex', 0, 8), '89504e470d0a1a0a');
    }
    if (folder) {
      const files = readdirSync(folder).filter(file => /\.litematic$/i.test(file));
      assert.ok(files.length > 0);
      const engine = Object.create(VoxelWorldEngine.prototype);
      engine.entities = [];
      for (const file of files) {
        const response = await fetch(base + '/api/import/litematic', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: readFileSync(join(folder, file)),
        });
        assert.equal(response.status, 200, file);
        const { data } = await response.json();
        assert.ok(data.voxels.length > 0, file);
        engine.entities.push(...data.entities);
      }
      const entities = engine.getUniqueEntityDescriptors();
      assert.ok(entities.length > 0);
      await resolveEntities(entities);
      t.diagnostic(`${files.length} schematics, ${engine.entities.length} entities, ${entities.length} descriptors`);
    }
  } finally {
    await srv.close();
  }
  writeFileSync(join(app, 'public/engine/voxel-renderer.js'), 'stale');
  assert.throws(() => verifyAppFiles(app), /不一致.*voxel-renderer/);

  if (fullBuild) {
    // 显式 opt-in：--keep-data / preserveData 只复制旧 data/ 与 assets-packs/，不放回旧程序文件、不残留备份
    writeFileSync(join(dataDir, 'blueprints.json'), '{"mine":"kept"}');
    writeFileSync(join(dataDir, 'window-state.json'), '{"w":1}');
    mkdirSync(join(dataDir, 'desktop-profile', 'Cache'), { recursive: true });
    writeFileSync(join(dataDir, 'desktop-profile', 'Cache', 'data_0'), 'user-profile');
    writeFileSync(join(assetsPacks, 'my-pack.txt'), 'user-pack');
    const preservedBackupRoot = join(work, '..', 'preserve-backups-unused');
    const preserved = buildPortable({ releaseRoot: work, makeZip: false, keepData: true, backupRoot: preservedBackupRoot });
    assert.equal(readFileSync(join(preserved.portableDir, 'data', 'blueprints.json'), 'utf8'), '{"mine":"kept"}');
    assert.equal(readFileSync(join(preserved.portableDir, 'data', 'window-state.json'), 'utf8'), '{"w":1}');
    assert.equal(readFileSync(join(preserved.portableDir, 'data', 'desktop-profile', 'Cache', 'data_0'), 'utf8'), 'user-profile');
    assert.equal(readFileSync(join(preserved.portableDir, 'assets-packs', 'my-pack.txt'), 'utf8'), 'user-pack');
    assert.equal(existsSync(join(preserved.portableDir, '旧版残留.txt')), false);
    // 应用本体已替换为新构建（先前测试写入的 stale 内容被清除）
    assert.deepEqual(
      readFileSync(join(preserved.portableDir, 'resources', 'app', 'public/engine/voxel-renderer.js')),
      readFileSync(join(projectRoot, 'public/engine/voxel-renderer.js')),
    );
    verifyAppFiles(join(preserved.portableDir, 'resources', 'app'));
    // opt-in 保留数据后的目录有意包含用户数据（audit 必须拒绝），但 ZIP 仍来自干净暂存目录
    assert.throws(() => auditPortable(preserved.portableDir), /必须为空/);
    auditPortableZip(built.zipOutputPath);
    assert.deepEqual(readdirSync(work).sort(), ['方块工坊-便携版', '方块工坊-便携版-win64.zip'].sort());
    rmSync(preservedBackupRoot, { recursive: true, force: true });
  }
});

test('desktop main and preload configure the portable shell', () => {
  const mainSrc = readFileSync(join(projectRoot, 'desktop', 'main.mjs'), 'utf8');
  const preloadSrc = readFileSync(join(projectRoot, 'desktop', 'preload.cjs'), 'utf8');
  assert.match(mainSrc, /requestSingleInstanceLock/);
  assert.match(mainSrc, /app\.setPath\('userData'/);
  assert.match(mainSrc, /createServer\(/);
  assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\('blockforgeDesktop'/);
});

test('portable audit rejects archives, browser profiles, blueprints, window state and caches', t => {
  const root = mkdtempSync(join(tmpdir(), 'portable-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const staged = makeCleanStaged(join(root, 'staging'));
  auditPortable(staged);

  // 缺少 data/ 或 assets-packs/ 必须失败
  const missing = join(root, 'missing');
  mkdirSync(join(missing, 'data'), { recursive: true });
  assert.throws(() => auditPortable(missing), /缺少 assets-packs 目录/);

  const nested = join(staged, 'a/b/c/d/e/f/g/h');
  mkdirSync(nested, { recursive: true });
  for (const name of ['pack.ZIP', 'client.jar', 'secret.litematic', 'model.mjs.bak-lead-142900', 'old.js~', 'draft.schem']) {
    const file = join(nested, name);
    writeFileSync(file, 'private');
    assert.throws(() => auditPortable(staged), /隐私校验失败/);
    rmSync(file);
  }
  // profile / 蓝图 / 窗口状态 / Chromium 缓存即使不在 data/ 下也必须被拒绝
  for (const rel of [
    'desktop-profile/Cache/data_0',
    'some/nested/desktop-profile/Cache/data_1',
    'blueprints.json',
    'some/window-state.json',
    'other/Cache/data_2',
    'other/Local Storage/leveldb/000001.log',
    'other/Preferences',
  ]) {
    const file = join(staged, rel);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, 'private');
    assert.throws(() => auditPortable(staged), /隐私校验失败/, rel);
    rmSync(join(staged, rel.split('/')[0]), { recursive: true, force: true });
  }
  auditPortable(staged);
});

test('publishPortable defaults to clean release and keeps user data only via explicit opt-in', t => {
  const root = mkdtempSync(join(tmpdir(), 'portable-publish-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const releaseRoot = join(root, 'release');
  const destination = join(releaseRoot, '方块工坊-便携版');
  const backupRoot = join(root, 'local-backups');
  seedDirtyPortable(destination);
  // 旧脚本遗留在 release 根目录的备份也必须被迁出，不能留在发布根目录
  mkdirSync(join(releaseRoot, '.portable-backup-legacy', '方块工坊-便携版', 'data'), { recursive: true });
  writeFileSync(join(releaseRoot, '.portable-backup-legacy', '方块工坊-便携版', 'data', 'blueprints.json'), '{"legacy":"backup"}');

  // 默认发布：旧 data/、assets-packs/、profile、旧程序文件全部丢弃，旧备份不在 release 根目录残留
  const staged1 = makeCleanStaged(join(root, 'staged1'), 'app-v2');
  publishPortable(staged1, destination, { backupRoot });
  auditPortable(destination);
  for (const folder of ['data', 'assets-packs']) {
    assert.deepEqual(readdirSync(join(destination, folder)), [], `${folder} 为空`);
  }
  for (const gone of ['旧版残留.txt', join('data', 'blueprints.json'), join('data', 'desktop-profile'),
    join('data', 'window-state.json'), join('assets-packs', 'old-pack.zip')]) {
    assert.equal(existsSync(join(destination, gone)), false, `${gone} 不应进入发布目录`);
  }
  assert.equal(readFileSync(join(destination, '方块工坊.exe'), 'utf8'), 'app-v2');
  assert.deepEqual(readdirSync(releaseRoot), ['方块工坊-便携版']);
  assert.deepEqual(readdirSync(root).filter(name => name.startsWith('.portable-backup')), []);
  assert.equal(
    readFileSync(join(backupRoot, '.portable-backup-legacy', '方块工坊-便携版', 'data', 'blueprints.json'), 'utf8'),
    '{"legacy":"backup"}',
  );

  // 显式 opt-in 保留用户数据：旧 data/ 与 assets-packs/ 原样带过来，旧程序文件不保留
  seedDirtyPortable(destination);
  const staged2 = makeCleanStaged(join(root, 'staged2'), 'app-v3');
  publishPortable(staged2, destination, { preserveData: true, backupRoot });
  for (const [rel, content] of [
    [join('data', 'blueprints.json'), '{"old":"blueprint"}'],
    [join('data', 'window-state.json'), '{"old":true}'],
    [join('data', 'desktop-profile', 'Cache', 'data_0'), 'chromium-cache'],
    [join('蓝图库', '桥.litematic'), 'old-bridge'],
    [join('assets-packs', 'old-pack.zip'), 'legacy-pack'],
  ]) {
    assert.equal(readFileSync(join(destination, rel), 'utf8'), content, `${rel} 被保留`);
  }
  assert.equal(existsSync(join(destination, '旧版残留.txt')), false);
  assert.equal(readFileSync(join(destination, '方块工坊.exe'), 'utf8'), 'app-v3');
  assert.throws(() => auditPortable(destination), /必须为空/);
  assert.deepEqual(readdirSync(releaseRoot), ['方块工坊-便携版']);
  assert.deepEqual(readdirSync(releaseRoot).filter(name => name.startsWith('.portable-backup')), []);
});
