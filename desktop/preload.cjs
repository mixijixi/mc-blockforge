/**
 * 方块工坊 · 安全隔离预加载桥接 (CommonJS 兼容所有 Electron 版本)
 */
const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('blockforgeDesktop', {
    isDesktop: true,
    getInfo: () => ipcRenderer.invoke('desktop:get-info'),
    openFolder: (target = 'data') => ipcRenderer.invoke('desktop:open-folder', target),
    pickAssetFile: () => ipcRenderer.invoke('desktop:pick-asset-file'),
  });
}
