/**
 * 方块工坊 · 原生便携桌面客户端主进程 (Electron ESM)
 * - 同进程嵌入核心 HTTP/NBT/材质引擎（动态空闲端口，无端口冲突、无残留进程）
 * - 100% 便携数据目录（data/ 与 assets-packs/ 紧贴 exe，不污染目标电脑 AppData）
 * - 单实例防重复启动、窗口尺寸记忆、原生另存为导出、无浏览器地址栏/标签页
 */
import { app, BrowserWindow, Menu, dialog, ipcMain, screen, shell } from 'electron';
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../src/server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const appRoot = resolve(__dirname, '..');

export function resolvePortableRoot() {
  if (process.env.BLOCKFORGE_PORTABLE_DIR) {
    return resolve(process.env.BLOCKFORGE_PORTABLE_DIR);
  }
  if (app.isPackaged) {
    return dirname(process.execPath);
  }
  return appRoot;
}

let portableRoot = resolvePortableRoot();
let readOnlyFallback = false;
try {
  mkdirSync(portableRoot, { recursive: true });
  rmdirSync(mkdtempSync(join(portableRoot, '.write-probe-')));
} catch {
  portableRoot = join(app.getPath('temp'), 'fangkuai-gongfang-portable-data');
  readOnlyFallback = true;
}
const dataDir = join(portableRoot, 'data');
const assetsPacksDir = join(portableRoot, 'assets-packs');
const profileDir = join(dataDir, 'desktop-profile');
const windowStateFile = join(dataDir, 'window-state.json');

mkdirSync(dataDir, { recursive: true });
mkdirSync(assetsPacksDir, { recursive: true });
mkdirSync(profileDir, { recursive: true });

// Keep Chromium cache & localStorage inside the portable folder so the app leaves zero footprint on host PCs.
app.setPath('userData', profileDir);
app.setName('方块工坊');

if (process.argv.includes('--ignore-gpu-blocklist')) {
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
}

const isSmokeTest = process.argv.includes('--smoke-test');
const smokeShotArg = process.argv.find((a) => a.startsWith('--smoke-shot='));
const smokeShotPath = smokeShotArg ? smokeShotArg.slice('--smoke-shot='.length) : null;

let mainWindow = null;
let backend = null;
let lastSaveDir = portableRoot;

function fitWindow(bounds) {
  const primary = screen.getPrimaryDisplay().workArea;
  const positioned = [bounds.x, bounds.y].every(value => Number.isInteger(value) && Math.abs(value) < 1e7);
  const width = Math.round(Math.max(960, Math.min(3840, Number(bounds.width) || 1420)));
  const height = Math.round(Math.max(640, Math.min(2160, Number(bounds.height) || 880)));
  const area = positioned ? screen.getDisplayMatching({ x: bounds.x, y: bounds.y, width, height }).workArea : primary;
  const visible = positioned && bounds.x < area.x + area.width && bounds.x + width > area.x &&
    bounds.y < area.y + area.height && bounds.y + height > area.y;
  const work = visible ? area : primary;
  const fittedWidth = Math.min(work.width, width);
  const fittedHeight = Math.min(work.height, height);
  const place = (value, start, space) => visible
    ? Math.max(start, Math.min(start + space, value)) : start + Math.floor(space / 2);
  return {
    width: fittedWidth, height: fittedHeight,
    x: place(bounds.x, work.x, work.width - fittedWidth),
    y: place(bounds.y, work.y, work.height - fittedHeight),
    minWidth: Math.min(960, work.width), minHeight: Math.min(640, work.height),
  };
}

function loadWindowState() {
  try {
    const raw = JSON.parse(readFileSync(windowStateFile, 'utf8'));
    return { ...fitWindow(raw), maximized: Boolean(raw.maximized) };
  } catch {
    return fitWindow({});
  }
}

function recoverWindow() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFullScreen()) return;
  const current = mainWindow.getNormalBounds();
  const { minWidth, minHeight, ...bounds } = fitWindow(current);
  mainWindow.setMinimumSize(minWidth, minHeight);
  if (Object.keys(bounds).every(key => bounds[key] === current[key])) return;
  const maximized = mainWindow.isMaximized();
  if (maximized) mainWindow.unmaximize();
  mainWindow.setBounds(bounds);
  if (maximized) mainWindow.maximize();
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    writeFileSync(
      windowStateFile,
      JSON.stringify({ ...bounds, maximized }, null, 2),
      'utf8',
    );
  } catch {
    // Non-fatal on read-only media
  }
}

const gotLock = isSmokeTest ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);

    // Start embedded BlockForge backend on a guaranteed-free localhost port
    backend = createServer({
      dataDir,
      publicDir: join(appRoot, 'public'),
      port: 0,
      host: '127.0.0.1',
      extraPaths: [assetsPacksDir, join(dataDir, 'assets-uploads')],
    });
    const { port } = await backend.start();
    const baseUrl = `http://127.0.0.1:${port}/`;

    const { maximized, ...winState } = loadWindowState();
    const iconPath = join(appRoot, 'desktop', 'assets', 'icon.png');

    mainWindow = new BrowserWindow({
      ...winState,
      title: '方块工坊 · 我的世界三维建筑与红石投影工坊',
      icon: existsSync(iconPath) ? iconPath : undefined,
      backgroundColor: '#0f0f0f',
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webgl: true,
      },
    });

    screen.on('display-removed', recoverWindow);
    screen.on('display-metrics-changed', recoverWindow);
    if (maximized && !isSmokeTest) {
      mainWindow.maximize();
    }

    mainWindow.once('ready-to-show', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.show();
    });

    // Open external http/https links in the host OS browser, never inside the desktop app window
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url) && !url.startsWith(baseUrl)) {
        shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    function restrictNavigation(event, url) {
      if (url.startsWith(baseUrl)) return;
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(console.error);
    }
    mainWindow.webContents.on('will-navigate', restrictNavigation);
    mainWindow.webContents.on('will-redirect', restrictNavigation);

    // Native Windows Save Dialog when exporting .litematic or .mcfunction
    mainWindow.webContents.session.on('will-download', (event, item, contents) => {
      const url = item.getURL();
      const filename = basename(item.getFilename().replaceAll('\\', '/'))
        .replace(/[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim();
      if (contents !== mainWindow?.webContents ||
          !(url.startsWith(baseUrl) || url.startsWith('blob:' + baseUrl)) ||
          !/^.+\.(?:litematic|mcfunction|json|md|png)$/i.test(filename) ||
          /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(filename)) {
        event.preventDefault();
        return;
      }
      const defaultPath = join(lastSaveDir, filename);
      item.setSaveDialogOptions({
        title: '保存方块工坊导出文件',
        defaultPath,
      });
      item.once('done', (_ev, state) => {
        if (state === 'completed' && item.getSavePath()) {
          lastSaveDir = dirname(item.getSavePath());
        }
      });
    });

    // Useful desktop shortcuts (F11 fullscreen, Ctrl+R reload, Ctrl+Shift+I devtools)
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (input.key === 'F11') {
        event.preventDefault();
        mainWindow.setFullScreen(!mainWindow.isFullScreen());
      } else if ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i') {
        event.preventDefault();
        mainWindow.webContents.toggleDevTools();
      } else if ((input.control || input.meta) && input.key.toLowerCase() === 'r') {
        event.preventDefault();
        mainWindow.webContents.reload();
      }
    });

    let saveTimer = null;
    const scheduleSave = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => saveWindowState(mainWindow), 300);
    };
    mainWindow.on('move', scheduleSave);
    mainWindow.on('resize', scheduleSave);
    mainWindow.on('maximize', scheduleSave);
    mainWindow.on('unmaximize', scheduleSave);
    mainWindow.on('close', () => saveWindowState(mainWindow));
    mainWindow.on('closed', () => { mainWindow = null; });

    function handleDesktop(channel, handler) {
      ipcMain.handle(channel, (ev, ...args) => {
        if (!ev.senderFrame || ev.senderFrame !== mainWindow?.webContents.mainFrame ||
            !ev.senderFrame.url.startsWith(baseUrl)) throw new Error('拒绝非主窗口请求');
        return handler(ev, ...args);
      });
    }
    handleDesktop('desktop:get-info', () => ({
      isDesktop: true,
      appName: '方块工坊',
      version: app.getVersion(),
      portableRoot,
      readOnlyFallback,
      dataDir,
      assetsPacksDir,
      port,
    }));

    handleDesktop('desktop:open-folder', async (_ev, target) => {
      const dir = target === 'library' ? join(portableRoot, '蓝图库') : target === 'assets' ? assetsPacksDir : target === 'root' ? portableRoot : dataDir;
      mkdirSync(dir, { recursive: true });
      const err = await shell.openPath(dir);
      return { ok: !err, path: dir, error: err || null };
    });

    handleDesktop('desktop:pick-asset-file', async () => {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '选择我的世界客户端 (.jar) 或材质包 (.zip)',
        properties: ['openFile'],
        filters: [{ name: 'Minecraft 材质包或客户端', extensions: ['zip', 'jar'] }],
      });
      return res.canceled ? null : res.filePaths[0] || null;
    });

    const pageErrors = [];
    if (isSmokeTest) {
      mainWindow.webContents.on('console-message', (event, level, message) => {
        if (level >= 3 || event.level === 'error') pageErrors.push(event.message ?? message);
      });
      mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
        pageErrors.push(code + ' ' + description);
      });
      mainWindow.webContents.on('render-process-gone', (_event, details) => {
        console.error('SMOKE_ERROR=' + details.reason);
        void cleanupAndExit(1);
      });
    }
    await mainWindow.loadURL(baseUrl);
    if (isSmokeTest) {
      setTimeout(async () => {
        try {
          const check = await mainWindow.webContents.executeJavaScript(`(() => {
            const c = document.querySelector('#mc-canvas');
            const gl = c ? !!c.getContext('webgl2') : false;
            return {
              title: document.title,
              isDesktop: !!window.blockforgeDesktop?.isDesktop,
              catalog: document.querySelector('#catalog-count')?.textContent?.trim(),
              stats: document.querySelector('#hud-stats')?.textContent?.trim(),
              canvasW: c?.width || 0,
              canvasH: c?.height || 0,
              webgl2: gl,
              overflowX: document.documentElement.scrollWidth > window.innerWidth,
            };
          })()`);
          if (smokeShotPath) {
            const img = await mainWindow.webContents.capturePage();
            mkdirSync(dirname(smokeShotPath), { recursive: true });
            writeFileSync(smokeShotPath, img.toPNG());
          }
          console.log('SMOKE_RESULT=' + JSON.stringify({ ...check, pageErrors }));
          const ok = check.isDesktop && check.webgl2 === true && check.canvasW > 0 && check.canvasH > 0 && !check.overflowX && pageErrors.length === 0;
          await cleanupAndExit(ok ? 0 : 1);
        } catch (err) {
          console.error('SMOKE_ERROR=' + err.message);
          await cleanupAndExit(1);
        }
      }, 3600);
    }
  }).catch(async (err) => {
    console.error('[方块工坊桌面端] 启动失败:', err);
    try {
      if (!isSmokeTest) dialog.showErrorBox('方块工坊启动失败', String(err?.message || err));
    } catch {}
    await cleanupAndExit(1);
  });

  let exiting = false;
  async function cleanupAndExit(code = 0) {
    if (exiting) return;
    exiting = true;
    const timeout = setTimeout(() => app.exit(code), 3000);
    try {
      await backend?.close();
    } catch (error) {
      console.error(error);
      code = 1;
    } finally {
      clearTimeout(timeout);
      app.exit(code);
    }
  }

  app.on('before-quit', event => {
    if (!exiting && backend) {
      event.preventDefault();
      saveWindowState(mainWindow);
      void cleanupAndExit();
    }
  });

  app.on('window-all-closed', async () => {
    await cleanupAndExit(0);
  });
}
