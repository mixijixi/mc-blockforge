/**
 * 方块工坊 · Windows 64位免安装便携版一键打包脚本
 * 复用本机已缓存的 Electron win32-x64 运行时、rcedit-x64 与 7za，零外部 npm 安装即可构建独立桌面软件：
 *   1. release/方块工坊-便携版/方块工坊.exe（绿色免安装文件夹，双击直开原生窗口）
 *   2. release/方块工坊-便携版-win64.zip（跨电脑便携压缩包，解压即用）
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIcoBuffer } from '../desktop/generate-icon.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const projectRoot = resolve(__dirname, '..');
const runtimeFiles = [
  'desktop/main.mjs', 'desktop/preload.cjs',
  'src/exporters.mjs', 'src/mc-assets.mjs', 'src/mc-entity-models.mjs',
  'src/mc-icon-renderer.mjs', 'src/mc-mob-models.mjs', 'src/server.mjs', 'src/store.mjs',
  'public/index.html', 'public/app.js', 'public/styles/app.css', 'public/engine/voxel-renderer.js',
  'public/modules/block-recommender.js', 'public/modules/blocks.js', 'public/modules/entities.js',
  'public/modules/fluid-faces.js', 'public/modules/fluid-sim.js', 'public/modules/generators.js',
  'public/modules/highlight-colors.js', 'public/modules/mc-tools.js', 'public/modules/library-thumbnail.js',
  'public/modules/showcase.js', 'public/modules/map-art.js', 'public/modules/pixel-palette-ui.js',
  'public/modules/limits.js', 'public/modules/pixel-worker.js', 'public/modules/pixel-converter.js', 'public/modules/schematic-ops.js',
];

function findRecursive(dir, predicate, maxDepth = 4) {
  if (!dir || !existsSync(dir) || maxDepth < 0) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isFile() && predicate(entry.name, full)) found.push(full);
    else if (entry.isDirectory() && maxDepth > 0) found.push(...findRecursive(full, predicate, maxDepth - 1));
  }
  return found;
}

function locateBuildTools() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const elZips = findRecursive(
    join(localAppData, 'electron', 'Cache'),
    (name) => /^electron-v\d+\.\d+\.\d+-win32-x64\.zip$/i.test(name),
    3,
  );
  // Prefer Electron v35.x (Node 22, fast & lean), otherwise pick highest cached version
  const preferred = elZips.find((p) => /electron-v35\./i.test(basename(p)))
    || elZips.sort().at(-1);
  const electronDist = process.env.PORTABLE_ELECTRON_DIST;
  if (!preferred && !electronDist) {
    throw new Error('未找到 Electron 缓存 ZIP，请设置 PORTABLE_ELECTRON_DIST 指向解压的 Windows x64 Electron 运行时');
  }

  const rcedit = findRecursive(
    join(localAppData, 'electron-builder', 'Cache', 'winCodeSign'),
    (name) => name.toLowerCase() === 'rcedit-x64.exe',
    4,
  )[0];
  if (!rcedit) {
    throw new Error('未找到 rcedit-x64.exe');
  }

  const sevenZip = findRecursive(
    join(localAppData, 'electron-builder', 'Cache'),
    (name) => name.toLowerCase() === '7za.exe',
    5,
  )[0];
  if (!sevenZip) {
    throw new Error('未找到 7za.exe');
  }

  return { electronZip: preferred, electronDist, rcedit, sevenZip };
}

function stageRuntime(staged, { electronDist, electronZip, sevenZip }) {
  if (!electronDist) {
    execFileSync(sevenZip, ['x', '-y', `-o${staged}`, electronZip], { stdio: 'ignore' });
    return;
  }
  // An unpacked distribution may already contain another app or local user data.
  const files = [
    'electron.exe', 'version', 'LICENSE', 'LICENSES.chromium.html', 'chrome_100_percent.pak',
    'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'ffmpeg.dll', 'icudtl.dat', 'libEGL.dll',
    'libGLESv2.dll', 'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin',
    'vk_swiftshader_icd.json', 'vk_swiftshader.dll', 'vulkan-1.dll',
    'locales/zh-CN.pak', 'locales/en-US.pak',
  ];
  mkdirSync(join(staged, 'locales'));
  for (const file of files) cpSync(join(electronDist, file), join(staged, file));
}

export function copyAppFiles(targetAppDir) {
  mkdirSync(targetAppDir, { recursive: true });

  // Clean app manifest for packaged Electron runtime
  const appPkg = {
    name: 'fangkuai-gongfang',
    productName: '方块工坊',
    version: '2.0.0',
    type: 'module',
    main: 'desktop/main.mjs',
    description: '方块工坊 · 我的世界三维建筑与红石投影便携客户端',
  };
  writeFileSync(join(targetAppDir, 'package.json'), JSON.stringify(appPkg, null, 2) + '\n', 'utf8');

  for (const file of runtimeFiles) {
    const target = join(targetAppDir, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(projectRoot, file), target);
  }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function verifyAppFiles(appDir) {
  const allowed = new Set([...runtimeFiles, 'package.json', 'desktop/assets/icon.ico', 'desktop/assets/icon.png']);
  for (const file of readdirSync(appDir, { recursive: true })) {
    if (!allowed.has(file.replaceAll('\\', '/')) && !statSync(join(appDir, file)).isDirectory()) {
      throw new Error('便携版包含额外文件：' + file);
    }
  }
  for (const file of runtimeFiles) {
    if (sha256(join(projectRoot, file)) !== sha256(join(appDir, file))) {
      throw new Error('便携版文件与源码不一致：' + file);
    }
  }
}

function createPortableHelpers(portableDir) {
  mkdirSync(join(portableDir, '蓝图库'), { recursive: true });
  mkdirSync(join(portableDir, 'data'), { recursive: true });
  mkdirSync(join(portableDir, 'assets-packs'), { recursive: true });

  const readme = `方块工坊 · 我的世界三维建筑与红石投影便携版 (Windows 64位)
================================================================

1. 直接使用（无需安装 Node.js、无需浏览器标签页）
   - 双击「方块工坊.exe」即可在独立桌面窗口中运行。
   - 整个文件夹可直接拷贝到 U 盘或任意 Windows 10/11 电脑，解压即用。

2. 隐私与材质说明（绝不包含打包者本机文件）
   - 导出的 .litematic 默认保存在本目录的「蓝图库」文件夹，同名投影自动编号。
   - 软件本体不包含任何人的游戏 .jar、材质包或蓝图数据，data\\ 与 assets-packs\\ 默认完全为空。
   - 在目标电脑运行时，会自动实时扫描该电脑已安装的我的世界客户端（.jar）；
     若该电脑未安装我的世界，材质列表将保持空白，可直接点击软件内按钮手动导入 .jar 或 .zip，
     或将材质包放入 assets-packs\\ 目录。

3. 常用快捷键
   - 左键放置 / 右键破坏 / 拖拽旋转 / 滚轮缩放 / Shift+拖拽平移
   - Ctrl+Z 撤销 / Ctrl+Y 重做 / F11 全屏切换 / Esc 取消高亮或关闭弹窗
   - 支持直接将 .litematic 投影文件或图片（像素画）拖入 3D 视口导入。
`;
  writeFileSync(join(portableDir, '使用说明.txt'), readme, 'utf8');
}

function pruneUnusedLocales(portableDir) {
  const localesDir = join(portableDir, 'locales');
  if (!existsSync(localesDir)) return;
  const keep = new Set(['zh-CN.pak', 'en-US.pak']);
  for (const name of readdirSync(localesDir)) {
    if (!keep.has(name)) {
      rmSync(join(localesDir, name), { force: true });
    }
  }
}

const userFolders = ['data', 'assets-packs', '蓝图库'];
const portableArchivePattern = /\.(jar|zip|litematic|schem|schematic|nbt|bak|backup|old|orig)([._-]|$)|~$/i;
// 浏览器 profile / 旧蓝图 / 窗口状态缓存等绝不允许进入发布成品
const portableUserDataNames = new Set([
  'desktop-profile', 'blueprints.json', 'window-state.json',
  'cookies', 'preferences', 'local state', 'login data', 'web data', 'history',
  'cache', 'code cache', 'gpucache', 'local storage', 'session storage', 'network persistent state',
]);

function isForbiddenPortableName(name) {
  return portableUserDataNames.has(name.toLowerCase()) || portableArchivePattern.test(name);
}

export function auditPortable(directory) {
  if (!existsSync(directory) || !statSync(directory).isDirectory()) {
    throw new Error('隐私校验失败：便携目录不存在 ' + directory);
  }
  for (const name of userFolders) {
    const folder = join(directory, name);
    let info = null;
    try { info = lstatSync(folder); } catch { info = null; }
    if (!info || !info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('隐私校验失败：缺少 ' + name + ' 目录');
    }
    if (readdirSync(folder).length) throw new Error('隐私校验失败：' + name + ' 必须为空');
  }
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink() || isForbiddenPortableName(entry.name)) {
      throw new Error('隐私校验失败：' + entry.name);
    }
  }
}

/**
 * 直接审计跨电脑 ZIP：entry 名不含用户数据/禁止文件，data/ 与 assets-packs/ 为空。
 * 返回中央目录 entry 列表（供测试断言）。
 */
export function auditPortableZip(zipPath) {
  const buffer = readFileSync(zipPath);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP 隐私校验失败：找不到中央目录');
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (entryCount === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('ZIP 隐私校验失败：不支持 ZIP64 校验');
  }
  const entries = [];
  let offset = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('ZIP 隐私校验失败：中央目录损坏');
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const externalAttrs = buffer.readUInt32LE(offset + 38);
    const name = buffer.toString(flags & 0x800 ? 'utf8' : 'latin1', offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;
    if (name.includes('\\') || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.split('/').includes('..')) {
      throw new Error('ZIP 隐私校验失败：非法路径 ' + name);
    }
    if (((externalAttrs >>> 16) & 0o170000) === 0o120000) {
      throw new Error('ZIP 隐私校验失败：符号链接 ' + name);
    }
    entries.push({ name, isDir: name.endsWith('/') });
  }
  const roots = new Set(entries.map(entry => entry.name.split('/')[0]));
  if (entries.length && roots.size !== 1) throw new Error('ZIP 隐私校验失败：应只有一个顶层目录');
  for (const { name, isDir } of entries) {
    const segments = name.replace(/\/$/, '').split('/').filter(Boolean);
    const base = segments.at(-1) || name;
    if (!isDir && portableArchivePattern.test(base)) throw new Error('ZIP 隐私校验失败：' + name);
    for (const segment of segments) {
      if (portableUserDataNames.has(segment.toLowerCase())) throw new Error('ZIP 隐私校验失败：' + name);
    }
    const relative = segments.slice(1);
    if (userFolders.includes(relative[0])) {
      if (!(isDir && relative.length === 1)) {
        throw new Error('ZIP 隐私校验失败：' + relative[0] + ' 必须为空（发现 ' + name + '）');
      }
    }
  }
  return entries;
}

function normalizePublishOptions(options) {
  if (options && typeof options === 'object') {
    return {
      preserveData: Boolean(options.preserveData ?? options.keepData ?? options.preserveUserData ?? false),
      backupRoot: options.backupRoot ?? null,
    };
  }
  // 兼容旧布尔参数：只有显式的 cleanData=true 语义，默认从不复制旧用户数据
  return { preserveData: false, backupRoot: null };
}

// 旧版脚本曾在 release 根目录留下 .portable-backup-*；构建时把它们迁到明确的本机备份目录，
// 保证对外 release 根目录只保留最终便携目录与 ZIP。
function relocateLegacyBackups(releaseRootDir, backupParent) {
  if (!existsSync(releaseRootDir)) return [];
  const moved = [];
  for (const entry of readdirSync(releaseRootDir, { withFileTypes: true })) {
    if (!entry.name.startsWith('.portable-backup-')) continue;
    const from = join(releaseRootDir, entry.name);
    mkdirSync(backupParent, { recursive: true });
    let target = join(backupParent, entry.name);
    if (existsSync(target)) target = `${target}-${Date.now()}`;
    try {
      renameSync(from, target);
    } catch {
      cpSync(from, target, { recursive: true, verbatimSymlinks: true });
      rmSync(from, { recursive: true, force: true, maxRetries: 3 });
    }
    moved.push(target);
  }
  return moved;
}

export function publishPortable(staged, destination, options = {}) {
  const { preserveData, backupRoot } = normalizePublishOptions(options);
  const releaseRootDir = dirname(resolve(destination));
  // 旧版临时备份绝不留在对外 release 根目录：默认放 release 同级父目录下的 .portable-backups，
  // 与 release 同卷以保证原子 rename；成功后清理（若原本为空且由本次创建则一并移除）。
  const backupParent = backupRoot
    ? resolve(backupRoot)
    : join(dirname(releaseRootDir), '.portable-backups');
  relocateLegacyBackups(releaseRootDir, backupParent);
  if (!existsSync(destination)) {
    renameSync(staged, destination);
    return;
  }
  const createdBackupParent = !existsSync(backupParent);
  mkdirSync(backupParent, { recursive: true });
  const backup = mkdtempSync(join(backupParent, '.portable-backup-'));
  const previous = join(backup, basename(destination));
  const cleanupBackup = () => {
    rmSync(backup, { recursive: true, force: true, maxRetries: 3 });
    if (createdBackupParent) {
      try { if (!readdirSync(backupParent).length) rmSync(backupParent, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  };
  renameSync(destination, previous);
  try {
    if (preserveData) {
      for (const name of userFolders) {
        const old = join(previous, name);
        if (!existsSync(old)) continue;
        const target = join(staged, name);
        rmSync(target, { recursive: true, force: true });
        mkdirSync(target, { recursive: true });
        cpSync(old, target, { recursive: true, verbatimSymlinks: true });
      }
    }
    renameSync(staged, destination);
  } catch (error) {
    rmSync(destination, { recursive: true, force: true, maxRetries: 3 });
    if (existsSync(previous)) renameSync(previous, destination);
    cleanupBackup();
    throw error;
  }
  cleanupBackup();
  if (preserveData) console.log('已按显式 opt-in 保留旧便携目录的 data/、assets-packs/ 和蓝图库/');
}

export function buildPortable({
  makeZip = true,
  keepData = false,
  preserveData = false,
  releaseRoot = join(projectRoot, 'release'),
  backupRoot = null,
} = {}) {
  const preserve = Boolean(keepData || preserveData);
  mkdirSync(releaseRoot, { recursive: true });
  const staging = mkdtempSync(join(releaseRoot, '.staging-portable-'));
  try {
    return assemble(staging, makeZip, { preserveData: preserve, backupRoot });
  } finally {
    rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}

function assemble(staging, makeZip, { preserveData, backupRoot }) {
  const portableDir = join(dirname(staging), '方块工坊-便携版');
  const zipOutputPath = join(dirname(staging), '方块工坊-便携版-win64.zip');
  const staged = join(staging, basename(portableDir));
  const t0 = Date.now();
  const tools = locateBuildTools();
  const { rcedit, sevenZip } = tools;
  console.log(`[1/6] 使用 Electron 运行时: ${basename(tools.electronDist || tools.electronZip)}`);

  console.log('[2/6] 写入独立暂存目录...');
  mkdirSync(staged);
  stageRuntime(staged, tools);
  const assetsDir = join(staged, 'resources', 'app', 'desktop', 'assets');
  mkdirSync(assetsDir, { recursive: true });
  const { ico, png256 } = buildIcoBuffer([16, 32, 48, 256]);
  writeFileSync(join(assetsDir, 'icon.ico'), ico);
  writeFileSync(join(assetsDir, 'icon.png'), png256);

  // Remove default sample app & prune non-zh/en locale files (~30 MB saved)
  rmSync(join(staged, 'resources', 'default_app.asar'), { force: true });
  pruneUnusedLocales(staged);

  console.log('[3/6] 写入独立可执行文件「方块工坊.exe」与图标元数据...');
  const stagedExe = join(staged, '方块工坊.exe');
  renameSync(join(staged, 'electron.exe'), stagedExe);
  execFileSync(rcedit, [
    stagedExe,
    '--set-icon', join(assetsDir, 'icon.ico'),
    '--set-version-string', 'ProductName', '方块工坊',
    '--set-version-string', 'FileDescription', '方块工坊 · 我的世界三维建筑与红石投影便携客户端',
    '--set-version-string', 'CompanyName', '方块工坊',
    '--set-version-string', 'OriginalFilename', '方块工坊.exe',
    '--set-file-version', '2.0.0.0',
    '--set-product-version', '2.0.0.0',
  ]);

  console.log('[4/6] 拷贝核心引擎与毛玻璃前端到 resources/app...');
  copyAppFiles(join(staged, 'resources', 'app'));

  console.log('[5/6] 生成便携目录结构与辅助脚本（严格隐私自检）...');
  createPortableHelpers(staged);
  auditPortable(staged);
  verifyAppFiles(join(staged, 'resources', 'app'));

  let zipSizeMB = null;
  if (makeZip) {
    console.log('[6/6] 打包跨电脑绿色压缩包...');
    const archive = join(staging, basename(zipOutputPath));
    execFileSync(sevenZip, ['a', '-tzip', '-mcu=on', '-mx=5', archive, basename(staged)], { cwd: staging, stdio: 'ignore' });
    execFileSync(sevenZip, ['t', archive], { stdio: 'ignore' });
    // Compression can take long enough for a concurrent source edit to stale the build.
    verifyAppFiles(join(staged, 'resources', 'app'));
    rmSync(zipOutputPath, { force: true });
    renameSync(archive, zipOutputPath);
    auditPortableZip(zipOutputPath);
    zipSizeMB = Number((statSync(zipOutputPath).size / 1048576).toFixed(1));
  }
  publishPortable(staged, portableDir, { preserveData, backupRoot });
  verifyAppFiles(join(portableDir, 'resources', 'app'));
  if (!preserveData) auditPortable(portableDir);
  const exePath = join(portableDir, '方块工坊.exe');
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`BUILD_OK: ${exePath} (${elapsed}s${zipSizeMB ? `, zip=${zipSizeMB} MB` : ''})`);
  return { portableDir, exePath, zipOutputPath: makeZip ? zipOutputPath : null, zipSizeMB };
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] || '')) {
  // 默认发布构建强制干净；只有用户显式传 --keep-data / --preserve-data 才保留现有便携目录数据
  buildPortable({
    makeZip: !process.argv.includes('--no-zip'),
    keepData: process.argv.includes('--keep-data') || process.argv.includes('--preserve-data'),
  });
}
