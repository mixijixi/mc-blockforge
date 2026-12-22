import { MAX_BLOCKS, MAX_SIDE } from './modules/limits.js';
import {mountShowcase} from './modules/showcase.js';
import {mountPalette,blockCost,textureFidelity} from './modules/pixel-palette-ui.js';
import {thumbnail, clearThumbnails} from './modules/library-thumbnail.js';
import {fitSize, splitMaps, lockedSize} from './modules/map-art.js';
let paletteUI, mapTiles = [], savingMaps = false;
import { HIGHLIGHT_PRESETS, normalizeHexColor, pickContrastColor } from './modules/highlight-colors.js';
import { VoxelWorldEngine } from './engine/voxel-renderer.js';

import {
  BLOCKS,
  BLOCK_MAP,
  BLOCK_CATEGORIES,
  MC_ZH_NAMES,
  registerExternalZhNames,
  getAllKnownBlockEntries,
  getBlockMcId,
  normalizeBlockId,
  resolveBlockInfo,
  computeMaterialList,
  formatMaterialMarkdown,
} from './modules/blocks.js';
import {
  classifyBlockProperties,
  recommendReplacements,
  applyBlockReplacement,
} from './modules/block-recommender.js';
import {
  rotateVoxels,
  mirrorVoxels,
  sliceVoxelsByY,
  alignVoxelsToOrigin,
  transformSchematicRotate,
  transformSchematicMirror,
  transformSchematicSliceByY,
  transformSchematicAlignToOrigin,
  stripUtilityBlocks,
  hollowOutVoxels,
  diagnoseSchematic,
} from './modules/schematic-ops.js';
import {
  simulateFluids,
  clearFlowingFluids,
  isFluidBlock,
  isWaterlogged,
} from './modules/fluid-sim.js';
import {
  ENTITY_CATALOG,
  ENTITY_MAP,
  resolveEntityInfo,
  createEntity,
  getContainerSpec,
  summarizeContainerItems,
  computeEntityAndContainerMaterials,
} from './modules/entities.js';
import {
  convertNetherCoords,
  getStackBreakdown,
  optimizeAnvilOrder,
} from './modules/mc-tools.js';

const $ = (sel) => document.querySelector(sel);

const THEME_CHOICES = new Set(['liquid-dark', 'pearl-glass', 'graphite', 'aurora']);
const THEME_STORAGE_KEY = 'blockforge-ui-theme';

function getStoredTheme() {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return THEME_CHOICES.has(value) ? value : 'liquid-dark';
  } catch {
    return 'liquid-dark';
  }
}

function applyUiTheme(themeId, { persist = true } = {}) {
  const theme = THEME_CHOICES.has(themeId) ? themeId : 'liquid-dark';
  if (theme === 'liquid-dark') document.body.removeAttribute('data-theme');
  else document.body.dataset.theme = theme;

  document.querySelectorAll('.theme-option').forEach((option) => {
    const selected = option.dataset.themeChoice === theme;
    option.setAttribute('aria-checked', String(selected));
  });

  if (persist) {
    try { window.localStorage.setItem(THEME_STORAGE_KEY, theme); } catch { /* embedded views may deny storage */ }
  }
  return theme;
}

function bindThemePicker() {
  const picker = $('#theme-picker');
  const button = $('#btn-theme');
  const menu = $('#theme-menu');
  if (!picker || !button || !menu) return;
  if (button.dataset.themeBound === 'true') return;
  button.dataset.themeBound = 'true';

  const placeMenu = () => {
    if (menu.hidden) return;
    const buttonRect = button.getBoundingClientRect();
    const menuWidth = menu.offsetWidth || 224;
    const gutter = 10;
    const left = Math.max(gutter, Math.min(window.innerWidth - menuWidth - gutter, buttonRect.right - menuWidth));
    const top = Math.min(window.innerHeight - menu.offsetHeight - gutter, buttonRect.bottom + gutter);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.max(gutter, Math.round(top))}px`;
  };

  const close = () => {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };

  applyUiTheme(getStoredTheme(), { persist: false });
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    menu.hidden = !menu.hidden;
    button.setAttribute('aria-expanded', String(!menu.hidden));
    placeMenu();
  });
  menu.addEventListener('click', (event) => {
    const option = event.target.closest('.theme-option');
    if (!option) return;
    applyUiTheme(option.dataset.themeChoice);
    close();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!picker.contains(event.target)) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
  window.addEventListener('resize', placeMenu, { passive: true });
  window.addEventListener('scroll', placeMenu, { passive: true, capture: true });
}

const state = {
  blueprints: [],
  currentBlueprintId: null,
  activeCategory: 'all',
  blockSearch: '',
  checkedMaterials: new Set(),
  lastMaterialList: null,
  lastMcfunction: null,
  replaceSourceBlock: null,
  highlights: new Map(),
  replaceMode: 'redstone',
  assetSources: [],
  activeAssetId: null,
  baseAssetId: null,
  overlayAssetId: null,
  catalogBlocks: [...BLOCKS],
  catalogFiltered: [...BLOCKS],
  catalogRendered: 0,
  switchingAssets: false,
  assetSyncSeq: 0,
  lastMaterialSig: '',
  dirty: false, // 画布有未保存修改
  dirtySig: null, // 上一次「干净」状态下的用料签名，用于自动识别放/拆/涂刷
  diagActive: false, // 施工体检面板是否处于激活跟随状态
  autoFluid: true, // 放置/破坏水附近时实时模拟原版水流
  simulatingFluid: false,
  selectedEntityType: null, // 当前选中的可放置实体 ID（如 hopper_minecart / armor_stand）
  inspectedEntityIndex: -1, // 当前检查器聚焦的实体索引
  inspectedTileKey: null, // 当前检查器聚焦的容器坐标 "x,y,z"
  pixelPalette: [], // Real JAR-sampled 150+ solid MC block RGBs
  pixelSource: null, // { name, width, height, rgba, img }
  lastPixelResult: null,
  anvilEnchants: [
    { name: '锋利 V', cost: 5 },
    { name: '抢夺 III', cost: 6 },
    { name: '耐久 III', cost: 3 },
    { name: '经验修补', cost: 2 },
    { name: '火焰附加 II', cost: 4 },
    { name: '横扫之刃 III', cost: 6 },
    { name: '击退 II', cost: 2 },
  ],
};

let engine = null;

function toast(msg) {
  const stack = $('#toast-stack');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 250);
  }, 2800);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// --- 未保存脏状态（state.dirty）---
function setDirty(next) {
  state.dirty = Boolean(next);
  const btn = $('#btn-save-bp');
  if (!btn) return;
  btn.classList.toggle('verdigris-on', state.dirty);
  btn.title = state.dirty ? '当前画布有未保存的修改 · 点击保存到本地仓库' : '保存蓝图到本地仓库';
  const label = btn.querySelector('span');
  if (label) label.textContent = state.dirty ? '保存 ·' : '保存';
}

function markDirty() {
  if (!state.dirty) setDirty(true);
}

function buildSceneSignature(mat) {
  const ents = engine?.getEntities?.() || [];
  const tes = engine?.getTileEntities?.() || [];
  const blockSig = mat.items.map((i) => `${i.id}:${i.count}:${i.name}`).join(',');
  const entSig = ents.map((e) => `${e.id}@${e.x.toFixed(2)},${e.y.toFixed(2)},${e.z.toFixed(2)}:${e.yaw || 0}`).join(';');
  const teSig = tes.map((t) => `${t.id}@${t.x},${t.y},${t.z}:${(t.items || []).length}`).join(';');
  return `${blockSig}|E:${entSig}|T:${teSig}`;
}

function clearDirty() {
  const mat = computeMaterialList(engine?.getVoxels?.() || []);
  state.dirtySig = buildSceneSignature(mat);
  setDirty(false);
}

function syncDirtyFromMaterials(mat) {
  const sig = buildSceneSignature(mat);
  if (state.dirtySig !== null && sig !== state.dirtySig) markDirty();
}

function cancelAutoFluid() {
  clearTimeout(autoFluidTimer);
  autoFluidTimer = null;
}

function performUnifiedUndo() {
  cancelAutoFluid();
  state.simulatingFluid = true;
  let ok = false;
  try {
    ok = engine.undo();
  } finally {
    state.simulatingFluid = false;
  }
  if (ok) {
    if (state.inspectedEntityIndex >= engine.getEntities().length) {
      state.inspectedEntityIndex = -1;
      engine.setSelectedEntityIndex(-1);
    }
    if (state.inspectedTileKey && !engine.getTileEntities().some((t) => `${t.x},${t.y},${t.z}` === state.inspectedTileKey)) {
      state.inspectedTileKey = null;
      engine.setSelectedBlockPos(null);
    }
    renderSceneExtras();
    renderReplacerPanel();
  }
  return ok;
}

function performUnifiedRedo() {
  cancelAutoFluid();
  state.simulatingFluid = true;
  let ok = false;
  try {
    ok = engine.redo();
  } finally {
    state.simulatingFluid = false;
  }
  if (ok) {
    if (state.inspectedEntityIndex >= engine.getEntities().length) {
      state.inspectedEntityIndex = -1;
      engine.setSelectedEntityIndex(-1);
    }
    renderSceneExtras();
    renderReplacerPanel();
  }
  return ok;
}

async function apiJson(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data.data;
}

function buildBlockMcIdMap() {
  return Object.fromEntries(BLOCKS.map((b) => [b.id, b.mcId || getBlockMcId(b.id)]));
}

function switchRightTab(tabId) {
  document.querySelectorAll('#right-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
  document.querySelectorAll('.right-sidebar .tab-pane').forEach((p) => p.classList.toggle('active', p.id === `pane-${tabId}`));
}

// --- Rendering ---
function renderBlockCategories() {
  const sel = $('#block-cat-select');
  if (sel) {
    sel.innerHTML = [
      { id: 'all', name: '全部分类' },
      { id: 'entity', name: '生物与实体' },
      ...BLOCK_CATEGORIES,
    ]
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
      .join('');
    sel.value = state.activeCategory;
  }
}

function renderBlockSwatchHtml(blockId, fallbackColor, extraClass = '') {
  const norm = normalizeBlockId(blockId);
  const q = state.activeAssetId ? `?pack=${encodeURIComponent(state.activeAssetId)}&v=3d3` : '?v=3d3';
  const src = `/api/assets/icon/${encodeURIComponent(norm)}.png${q}`;
  return `<span class="block-swatch ${extraClass}" style="color:${fallbackColor};"><img src="${src}" alt="" onerror="this.parentElement.style.background='${fallbackColor}';this.remove()" /></span>`;
}

let assetSyncTimer = null;
function scheduleRealAssetsSync() {
  clearTimeout(assetSyncTimer);
  assetSyncTimer = setTimeout(() => { syncRealAssetsForScene(); }, 100);
}

async function syncRealAssetsForScene({ force = false } = {}) {
  if (!engine || !state.activeAssetId) return;
  const allDescriptors = engine.getUniqueStateDescriptors();
  const seenKeys = new Set(allDescriptors.map((d) => d.key));
  const currentVoxels = engine.getVoxels();
  const hasWater = currentVoxels.some((v) => v.block === 'water' || isWaterlogged(v));
  const hasLava = currentVoxels.some((v) => v.block === 'lava');
  if (hasWater) {
    for (const d of [
      { key: 'water', block: 'water' },
      { key: 'water[level=1]', block: 'water', properties: { level: '1' } },
    ]) {
      if (!seenKeys.has(d.key)) { seenKeys.add(d.key); allDescriptors.push(d); }
    }
  }
  if (hasLava) {
    for (const d of [
      { key: 'lava', block: 'lava' },
      { key: 'lava[level=1]', block: 'lava', properties: { level: '1' } },
    ]) {
      if (!seenKeys.has(d.key)) { seenKeys.add(d.key); allDescriptors.push(d); }
    }
  }
  const descriptors = force
    ? allDescriptors
    : allDescriptors.filter((d) => !engine.modelCache.has(d.key));
  const allEntities = engine.getUniqueEntityDescriptors();
  const entities = force
    ? allEntities
    : allEntities.filter((e) => !engine.entityModelCache.has(e.key));
  if (!descriptors.length && !entities.length) return;
  const seq = ++state.assetSyncSeq;
  const resolveBatch = body => apiJson('/api/assets/resolve', { method: 'POST', body: JSON.stringify(body) });
  try {
    let resolved = null;
    try {
      // Full batch: states + entities. The server isolates bad mod-namespace entries.
      resolved = await resolveBatch({ states: descriptors, entities });
    } catch (err) {
      // Defensive fallback if an older server rejects the whole batch (e.g. a 400 on a
      // mod-namespace entity): drop entities first so all vanilla block models still load,
      // then retry states in chunks so a single bad state cannot blank the whole scene.
      console.warn('[Assets] full resolve failed, falling back:', err.message);
      if (entities.length) {
        try {
          resolved = await resolveBatch({ states: descriptors });
        } catch (stateErr) {
          console.warn('[Assets] states resolve failed, chunking:', stateErr.message);
        }
      }
      if (!resolved && descriptors.length) {
        resolved = { source: 'fallback', models: {}, entityModels: {}, textures: [] };
        const CHUNK = 128;
        for (let i = 0; i < descriptors.length; i += CHUNK) {
          try {
            const part = await resolveBatch({ states: descriptors.slice(i, i + CHUNK) });
            if (part?.models) Object.assign(resolved.models, part.models);
            if (part?.entityModels) Object.assign(resolved.entityModels, part.entityModels);
            if (Array.isArray(part?.textures)) {
              resolved.textures.push(...part.textures.filter(t => !resolved.textures.includes(t)));
            }
            if (part?.source) resolved.source = part.source;
          } catch (chunkErr) {
            console.warn('[Assets] chunk resolve failed:', i, chunkErr.message);
          }
        }
      }
    }
    if (seq !== state.assetSyncSeq) return;
    if (resolved) await engine.applyResolvedAssets(resolved);
  } catch (err) {
    console.warn('[Assets] resolve skipped:', err.message);
  }
}

async function loadBlockCatalog() {
  try {
    const data = await apiJson('/api/assets/catalog');
    if (Array.isArray(data?.blocks) && data.blocks.length > 0) {
      const seen = new Set();
      const merged = [];
      // Keep the 66 familiar staples first (preserving color/emissive metadata)
      for (const b of BLOCKS) {
        seen.add(b.id);
        merged.push(b);
      }
      for (const item of data.blocks) {
        if (!item?.id || seen.has(item.id)) continue;
        seen.add(item.id);
        const resolved = resolveBlockInfo(item.id);
        merged.push({
          id: item.id,
          mcId: item.mcId || `minecraft:${item.id}`,
          name: item.name || resolved.name || item.id,
          category: item.category || 'basic',
          color: resolved.color || '#7d8ba1',
          emissive: Boolean(resolved.emissive),
        });
      }
      state.catalogBlocks = merged;
      const cnt = $('#catalog-count');
      if (cnt) cnt.textContent = `${merged.length} 种`;
      renderBlockPalette();
      return;
    }
  } catch {
    // Fallback to built-in 66 BLOCKS
  }
  const cnt = $('#catalog-count');
  if (cnt) cnt.textContent = `${state.catalogBlocks.length} 种`;
}

function syncSandboxInputs(sb) {
  if (!sb) return;
  $('#sb-x').value = String(sb.x);
  $('#sb-y').value = String(sb.y);
  $('#sb-z').value = String(sb.z);
  $('#sandbox-size-label').textContent = `${sb.x}×${sb.y}×${sb.z}`;
}

async function loadOfficialZhNames() {
  try {
    const res = await fetch('/api/assets/zh-names');
    if (!res.ok) return;
    const json = await res.json().catch(() => null);
    const names = json?.data?.names || json?.names;
    if (names && typeof names === 'object') {
      registerExternalZhNames(names);
      cachedManualCatalog = null;
      renderManualReplaceSelect($('#rep-manual-search')?.value || '');
      if (state.lastMaterialList) {
        updateStatsAndMaterials(engine?.getVoxels() || []);
      }
    }
  } catch {
    // Offline fallback uses built-in MC_ZH_NAMES
  }
}

async function loadPixelPalette() {
  try {
    const data = await apiJson('/api/assets/pixel-palette');
    if (Array.isArray(data.blocks) && data.blocks.length >= 16) {
      state.pixelPalette = data.blocks;
      return;
    }
  } catch {
    // Fallback to built-in BLOCKS below
  }
  state.pixelPalette = BLOCKS.filter((b) => !b.transparent).map((b) => ({
    id: b.id,
    mcId: b.mcId,
    color: b.color,
    variance: 15,
    group: b.category === 'color' ? 'clean' : b.category === 'nature' ? 'wood' : 'stone',
  }));
}

let pxWorker, pxDebounce, pxFit, pxSource, pxPalette;
const pxCache = new Map();

function cancelPixelPreview() {
  clearTimeout(pxDebounce);
  pxWorker?.terminate();
  pxWorker = null;
}

function renderPixelStudioPreview(importAfterFit = false) {
  if (!state.pixelSource) return;
  cancelPixelPreview();
  pxFit = null;
  state.lastPixelResult = null;
  const apply = $('#btn-px-apply');
  apply.disabled = $('#map-save').disabled = true;
  $('#px-fit').hidden = true;
  apply.textContent = importAfterFit ? '正在缩放并准备导入…' : '正在配色…';
  $('#px-out-stats').textContent = '正在计算新预览…';
  pxDebounce = setTimeout(() => {
    try { startPixelPreview(importAfterFit); }
    catch (error) { pixelFailure(error.message); }
  }, 55);
}

function pixelFailure(message) {
  cancelPixelPreview();
  $('#px-out-stats').textContent = message;
  $('#btn-px-apply').textContent = '配色失败，点击重试';
  $('#btn-px-apply').disabled = false;
}

let pixelAxis = 'w';
function syncPixelSize(axis, commit = false) {
  pixelAxis = axis;
  $('#map-size').value = '';
  const field = $('#px-' + axis);
  const value = field.valueAsNumber;
  if (!commit && !(value >= 8)) return;
  const n = Number.isFinite(value) ? value : 64;
  if ($('#px-lock-ratio').checked && state.pixelSource) {
    const [w, h] = lockedSize(axis, n, state.pixelSource.aspect);
    $('#px-w').value = w;
    $('#px-h').value = h;
  } else if (commit) {
    field.value = Math.max(8, Math.min(MAX_SIDE, Math.round(n)));
  }
}

function startPixelPreview(importAfterFit) {
  if (['#px-w', '#px-h'].some(id => !$(id).value || !$(id).validity.valid)) {
    $('#px-out-stats').textContent = `请输入 8 到 ${MAX_SIDE} 之间的整数尺寸`;
    $('#btn-px-apply').textContent = '等待完整尺寸';
    return;
  }
  const w = Math.max(8, Math.min(MAX_SIDE, Math.round(Number($('#px-w').value) || 64)));
  const h = Math.max(8, Math.min(MAX_SIDE, Math.round(Number($('#px-h').value) || 64)));
  const d = Math.max(1, Math.min(16, Math.round(Number($('#px-d').value) || 1)));
  const orientation = $('#px-orient').value;
  const depthMode = $('#px-depth-mode').value;
  const paletteGroup = $('#px-palette-group').value;
  const ditherStrength = (Number($('#px-dither-strength').value) || 0) / 100;
  const sharpen = (Number($('#px-sharpen').value) || 0) / 100;

  $('#px-dither-val').textContent = `${Math.round(ditherStrength * 100)}%`;
  $('#px-sharpen-val').textContent = `${Math.round(sharpen * 100)}%`;

  const rawPalette = state.pixelPalette.length ? state.pixelPalette : BLOCKS.filter((b) => !b.transparent);
  // Avoid falling concrete powder in standing vertical pixel art
  const chosen = paletteUI.filter(rawPalette);
  const palette = orientation === 'vertical' ? chosen.filter(b => !b.gravity) : chosen;
  const canSplit = orientation === 'horizontal' && d === 1 && !(w%128 || h%128);
  const tile = $('#map-tile');
  const previous = tile.value;
  tile.replaceChildren();
  tile.hidden = $('#map-save').hidden = $('#px-fit').hidden = true;
  mapTiles = [];
  state.lastPixelResult = null;
  $('#btn-px-apply').disabled = true;
  if (!palette.length) {
    $('#px-preview-canvas').width = w;
    $('#btn-px-apply').textContent = '请先选择可用方块';
    $('#px-out-stats').textContent = '没有可用方块，请调整筛选或改为平铺';
    return;
  }
  if ($('#map-size').value !== w+'x'+h || !canSplit) $('#map-size').value = '';
  const mode = paletteUI.mode();
  const quality = mode === 'quality';
  // Express material preference as a penalty in colour-distance units.
  const weighted = palette.map(block => ({
    ...block,
    penalty: quality ? (100-textureFidelity(block)) * .015 :
      blockCost(block,mode) * (mode === 'cheap' ? .22 : .045),
  }));
  const options = {
    rgba: state.pixelSource.rgba,
    srcWidth: state.pixelSource.width,
    srcHeight: state.pixelSource.height,
    palette: weighted,
    width: w,
    height: h,
    depth: d,
    depthMode,
    orientation,
    ditherStrength,
    sharpen,
    paletteGroup,
    maxVariance: quality ? 999 : 42,
    largeCanvas: true,
    maxVoxels: MAX_BLOCKS,
  };
  if (pxSource !== state.pixelSource || pxPalette !== state.pixelPalette) {
    pxCache.clear();
    pxSource = state.pixelSource;
    pxPalette = state.pixelPalette;
  }
  const key = JSON.stringify([w,h,d,orientation,depthMode,paletteGroup,ditherStrength,sharpen,mode,palette.map(b=>b.id)]);
  const display = res => {
    showPixelResult(res, canSplit, previous);
    if (importAfterFit && !res.truncated && res.totalBlocks && !$('#pixel-modal').hidden)
      $('#btn-px-apply').click();
  };
  if (pxCache.has(key)) return display(pxCache.get(key));
  const worker = pxWorker = new Worker(new URL('./modules/pixel-worker.js', import.meta.url), {type:'module'});
  worker.onerror = worker.onmessageerror = () => {
    if (worker === pxWorker) pixelFailure('后台配色失败，请重试');
  };
  worker.onmessage = ({data}) => {
    if (worker !== pxWorker) return;
    cancelPixelPreview();
    if (data.error) return pixelFailure(data.error);
    if (pxCache.size >= 4) pxCache.delete(pxCache.keys().next().value);
    pxCache.set(key, data.result);
    try { display(data.result); } catch (error) { pixelFailure(error.message); }
  };
  worker.postMessage(options);
}

function showPixelResult(res, canSplit, previous) {
  const {width:w,height:h,depth:d} = res;
  const tile = $('#map-tile');
  const apply = $('#btn-px-apply');
  apply.textContent = res.totalBlocks ? '确认并导入 3D 沙盘' : '没有可导入的像素';
  state.lastPixelResult = res;
  const prevCanvas = $('#px-preview-canvas');
  prevCanvas.width = res.width;
  prevCanvas.height = res.height;
  const pCtx = prevCanvas.getContext('2d');
  pCtx.putImageData(new ImageData(res.previewRgba, res.width, res.height), 0, 0);

  if (res.truncated) {
    const aspect = $('#px-lock-ratio').checked ? state.pixelSource.aspect : null;
    const [x,y] = fitSize(w,h,d,aspect);
    const fit = $('#px-fit');
    fit.hidden = false;
    fit.textContent = '缩至 ' + x + '×' + y;
    pxFit = (andImport = false) => {
      $('#px-w').value = x;
      $('#px-h').value = y;
      renderPixelStudioPreview(andImport);
    };
    fit.onclick = () => pxFit();
    apply.disabled = false;
    apply.textContent = '缩至 ' + x + '×' + y + ' 并导入沙盘';
    state.lastPixelResult = null;
    $('#px-out-stats').textContent = `超过 ${MAX_BLOCKS} 块，建议缩至 ` + x + '×' + y;
    return;
  }
  if (canSplit && (w>128 || h>128)) {
    mapTiles = splitMaps(res);
    tile.hidden = $('#map-save').hidden = false;
    tile.add(new Option('整张导入 · '+res.totalBlocks+' 块','all'));
    mapTiles.forEach(({label,voxels},i) => {
      const opt = new Option(label+' · '+voxels.length+' 块',i);
      opt.disabled = !voxels.length;
      tile.add(opt);
    });
    tile.value = mapTiles[previous]?.voxels.length ? previous : 'all';
    pCtx.strokeStyle = '#fff';
    pCtx.setLineDash([3,2]);
    pCtx.beginPath();
    if (w>128) { pCtx.moveTo(128.5,0); pCtx.lineTo(128.5,h); }
    if (h>128) { pCtx.moveTo(0,128.5); pCtx.lineTo(w,128.5); }
    pCtx.stroke();
  }
  $('#map-save').disabled = savingMaps || !res.totalBlocks;
  $('#btn-px-apply').disabled = !res.totalBlocks;
  $('#px-out-stats').textContent = res.totalBlocks ? w+'×'+h+'×'+d+' · '+res.totalBlocks+' 块 · '+res.uniqueBlocks+' 种'+(mapTiles.length ? ' · 分为 '+mapTiles.length+' 张' : '') : '无有效像素或可用方块';

}

async function openPixelStudioWithFile(file) {
  if (!file) return;
  try {
    if (!state.pixelPalette.length) await loadPixelPalette();
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('无法解析该图片文件'));
      img.src = url;
    });
    URL.revokeObjectURL(url);

    // Cap working source buffer at 1024px max side for fast high-quality area resampling
    const maxSrc = 1024;
    const scale = Math.min(1, maxSrc / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const sw = Math.max(1, Math.round((img.naturalWidth || 64) * scale));
    const sh = Math.max(1, Math.round((img.naturalHeight || 64) * scale));

    const origCanvas = $('#px-orig-canvas');
    origCanvas.width = sw;
    origCanvas.height = sh;
    const oCtx = origCanvas.getContext('2d', { willReadFrequently: true });
    oCtx.clearRect(0, 0, sw, sh);
    oCtx.drawImage(img, 0, 0, sw, sh);
    const rgba = oCtx.getImageData(0, 0, sw, sh).data;

    state.pixelSource = {
      name: file.name.replace(/\.[^.]+$/, ''),
      width: sw,
      height: sh,
      aspect: img.naturalWidth / img.naturalHeight,
      rgba,
    };

    $('#px-src-dim').textContent = `${img.naturalWidth}×${img.naturalHeight}px`;
    // Preserve native pixel art up to the full sandbox size.
    const longest = Math.max(sw, sh);
    const targetLong = longest <= MAX_SIDE ? Math.max(8, longest) : 64;
    pixelAxis = sw >= sh ? 'w' : 'h';
    $('#map-size').value = '';
    const [initW, initH] = lockedSize(pixelAxis, targetLong, state.pixelSource.aspect);
    $('#px-w').value = initW;
    $('#px-h').value = initH;
    $('#btn-open-px-studio').hidden = false;
    $('#pixel-modal').hidden = false;
    renderPixelStudioPreview();
  } catch (err) {
    toast(`图片读取失败：${err.message}`);
  }
}

async function loadAssetSources() {
  try {
    const data = await apiJson('/api/assets/sources');
    state.assetSources = data.sources || [];
    state.activeAssetId = data.activeId || null;
    state.baseAssetId = data.baseId || data.activeId || null;
    state.overlayAssetId = data.overlayId || null;

    const base = state.assetSources.find((s) => s.id === state.baseAssetId);
    const overlay = state.assetSources.find((s) => s.id === state.overlayAssetId);
    const btn = $('#btn-assets-modal');
    const lbl = $('#assets-btn-label');
    const ovBar = $('#assets-overlay-bar');
    const ovText = $('#assets-overlay-text');

    if (overlay) {
      if (lbl) lbl.textContent = `材质包: ${overlay.name.replace(/\.(zip|jar)$/i, '').slice(0, 10)}`;
      btn.classList.add('active');
      btn.title = `基础原版：${base?.name || '无'} + 世界材质包叠加：${overlay.name}`;
      if (ovBar) ovBar.hidden = false;
      if (ovText) ovText.textContent = `当前叠加世界材质包：${overlay.name}（其余未覆盖方块沿用基础原版）`;
    } else if (base) {
      if (lbl) lbl.textContent = base.name.replace(/\.jar$/i, '').slice(0, 14);
      btn.classList.add('active');
      btn.title = `当前基础原版材质源：${base.path}（${base.textureCount} 张贴图）`;
      if (ovBar) ovBar.hidden = true;
    } else {
      if (lbl) lbl.textContent = '材质源';
      btn.classList.remove('active');
      if (ovBar) ovBar.hidden = true;
    }
    renderAssetsModalList();
  } catch {
    // Ignore if endpoint unavailable
  }
}

async function refreshAfterAssetChange(message) {
  engine.clearAssetCache();
  state.lastMaterialSig = '';
  await loadAssetSources();
  await loadOfficialZhNames();
  await loadBlockCatalog();
  await loadPixelPalette();
  // Only resolve the blockstates actually displayed in the current 3D scene!
  await syncRealAssetsForScene({ force: true });
  renderBlockPalette();
  renderReplacerPanel();
  if (message) toast(message);
}

function renderAssetsModalList() {
  const ul = $('#assets-source-list');
  if (!ul) return;
  ul.innerHTML = '';
  if (!state.assetSources.length) {
    const tip = window.blockforgeDesktop?.isDesktop
      ? '当前电脑未检测到我的世界客户端，请点击下方按钮导入 .jar / .zip，或把材质包放入便携版旁的 assets-packs 目录'
      : '未自动扫描到本机 Minecraft .jar，请点击下方按钮导入世界材质包 .zip 或客户端 .jar';
    ul.innerHTML = `<li class="sub-note" style="padding:10px;text-align:center;">${tip}</li>`;
    return;
  }
  for (const s of state.assetSources) {
    const isBase = s.id === state.baseAssetId;
    const isOverlay = s.id === state.overlayAssetId;
    const isActive = isBase || isOverlay;
    const isPack = s.kind === 'pack';
    const li = document.createElement('li');
    li.className = `bp-item${isActive ? ' active' : ''}`;
    const roleLabel = isOverlay ? '叠加中' : isBase ? '基础原版' : (isPack ? '叠加启用' : '设为原版');
    const kindTag = isPack ? '<span class="kind-tag pack">世界材质包</span>' : '<span class="kind-tag client">原版客户端</span>';
    const originTag = s.origin === 'imported'
      ? '<span class="kind-tag">手动导入</span>'
      : '<span class="kind-tag">本机自动检测</span>';
    // 叠加材质包时，允许再次点击当前基础客户端恢复纯原版（不再被 isActive 拦死）
    const canReselectBase = isBase && Boolean(state.overlayAssetId);
    const delBtn = s.origin === 'imported'
      ? `<button class="mini-danger" data-del-asset="${escapeHtml(s.id)}" title="删除此手动导入包">删</button>`
      : '';
    li.title = s.path || s.name;
    li.innerHTML = `
      <div style="min-width:0;flex:1;">
        <div class="bp-item-title">${escapeHtml(s.name)}${kindTag}${originTag}</div>
        <div class="bp-item-sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${s.textureCount} 张方块贴图 · ${s.sizeMB} MB · ${escapeHtml(s.origin === 'imported' ? '便携导入' : (s.path || '当前电脑'))}</div>
      </div>
      ${delBtn}
      <span class="tbtn compact-btn">${roleLabel}</span>
    `;
    li.querySelector('[data-del-asset]')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (state.switchingAssets) return;
      state.switchingAssets = true;
      try {
        await apiJson(`/api/assets/source/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
        await refreshAfterAssetChange('已删除导入材质包');
      } catch (err) {
        toast(`删除导入材质包失败：${err.message}`);
      } finally {
        state.switchingAssets = false;
      }
    });
    li.addEventListener('click', async () => {
      if (state.switchingAssets) return;
      if (canReselectBase) {
        state.switchingAssets = true;
        try {
          await apiJson('/api/assets/select', { method: 'POST', body: JSON.stringify({ clearOverlay: true }) });
          await refreshAfterAssetChange('已卸载世界材质包，恢复纯原版材质');
        } catch (err) {
          toast(`恢复纯原版失败：${err.message}`);
        } finally {
          state.switchingAssets = false;
        }
        return;
      }
      if (isActive) return;
      state.switchingAssets = true;
      try {
        await apiJson('/api/assets/select', { method: 'POST', body: JSON.stringify({ id: s.id }) });
        await refreshAfterAssetChange(isPack ? `已叠加世界材质包「${s.name}」（仅更新当前场景显示方块状态）` : `已切换基础原版客户端：${s.name}`);
      } catch (err) {
        toast(`切换材质源失败：${err.message}`);
      } finally {
        state.switchingAssets = false;
      }
    });
    ul.appendChild(li);
  }
}

const CATALOG_BATCH = 72;

function appendCatalogBatch() {
  const grid = $('#block-grid');
  if (!grid) return;
  grid.querySelector('.catalog-more-btn')?.remove();

  const start = state.catalogRendered;
  const end = Math.min(state.catalogFiltered.length, start + CATALOG_BATCH);
  if (start >= end) return;

  const frag = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    const b = state.catalogFiltered[i];
    const btn = document.createElement('button');
    if (b.isEntity) {
      const entBadge = b.entityCategory === 'hostile' ? '敌对'
        : b.entityCategory === 'boss' ? 'Boss'
        : b.entityCategory === 'passive' ? '友好'
        : b.entityCategory === 'neutral' ? '中立'
        : b.entityCategory === 'vehicle' ? '载具'
        : b.entityCategory === 'display' ? '展示'
        : '实体';
      btn.className = `block-item entity-item${state.selectedEntityType === b.id ? ' active' : ''}`;
      btn.dataset.entityId = b.id;
      btn.title = `${b.name} (${b.mcId}) — 点击后在 3D 铁轨或方块表面左键生成`;
      btn.innerHTML = `
        <span class="entity-badge">${entBadge}</span>
        ${renderBlockSwatchHtml(b.iconItem || b.id, b.color || '#8c96a4')}
        <span class="block-label">${escapeHtml(b.name)}</span>
      `;
      btn.addEventListener('click', () => selectEntityForPlacement(b.id));
    } else {
      btn.className = `block-item${!state.selectedEntityType && engine?.selectedBlock === b.id ? ' active' : ''}`;
      btn.dataset.blockId = b.id;
      btn.title = `${b.name} (${b.mcId})`;
      btn.innerHTML = `
        ${renderBlockSwatchHtml(b.id, b.color || '#7d8ba1', b.emissive ? 'emissive' : '')}
        <span class="block-label">${escapeHtml(b.name)}</span>
      `;
      btn.addEventListener('click', () => selectBlock(b.id));
    }
    frag.appendChild(btn);
  }
  state.catalogRendered = end;
  grid.appendChild(frag);

  const remain = state.catalogFiltered.length - end;
  if (remain > 0) {
    const more = document.createElement('button');
    more.className = 'tbtn catalog-more-btn';
    more.textContent = `继续加载（剩余 ${remain} 种方块）`;
    more.addEventListener('click', appendCatalogBatch);
    grid.appendChild(more);
  }
}

function renderBlockPalette() {
  const grid = $('#block-grid');
  if (!grid) return;
  const q = state.blockSearch.trim().toLowerCase();
  const entityEntries = ENTITY_CATALOG.map((e) => ({
    id: e.id,
    mcId: e.mcId,
    name: e.name,
    category: 'entity',
    entityCategory: e.category || 'entity',
    iconItem: e.iconItem || e.id,
    color: '#9ba3ad',
    isEntity: true,
  }));
  const pool = state.activeCategory === 'entity'
    ? entityEntries
    : state.activeCategory === 'all'
      ? [...state.catalogBlocks, ...entityEntries]
      : state.catalogBlocks;
  state.catalogFiltered = pool.filter((b) => {
    if (state.activeCategory !== 'all' && state.activeCategory !== 'entity' && b.category !== state.activeCategory) return false;
    if (!q) return true;
    return b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q);
  });
  state.catalogRendered = 0;
  grid.innerHTML = '';
  grid.scrollTop = 0;
  const cnt = $('#catalog-count');
  const totalCount = state.catalogBlocks.length + entityEntries.length;
  if (cnt) {
    cnt.textContent = q || state.activeCategory !== 'all'
      ? `${state.catalogFiltered.length} / ${totalCount} 种`
      : `${totalCount} 种`;
  }
  if (!state.catalogFiltered.length) {
    grid.innerHTML = '<div class="sub-note" style="grid-column:1/-1;text-align:center;padding:18px;">未找到匹配的方块或实体</div>';
    return;
  }
  appendCatalogBatch();
}

let cachedManualCatalog = null;
function getManualReplaceCatalog() {
  if (cachedManualCatalog) return cachedManualCatalog;
  cachedManualCatalog = getAllKnownBlockEntries();
  return cachedManualCatalog;
}

function renderManualReplaceSelect(query = '') {
  const sel = $('#rep-manual-select');
  if (!sel) return;
  const q = query.trim().toLowerCase();
  const prev = sel.value;
  const catalog = getManualReplaceCatalog();
  const list = q
    ? catalog.filter((b) => b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q))
    : catalog;
  if (!list.length) {
    sel.innerHTML = '<option value="">无匹配方块</option>';
    return;
  }
  const MAX_OPTS = 250;
  const sliced = list.slice(0, MAX_OPTS);
  const moreOpt = list.length > MAX_OPTS
    ? `<option value="" disabled>── 仅显示前 ${MAX_OPTS} 项（共 ${list.length} 种，继续输入可精确筛选）──</option>`
    : '';
  sel.innerHTML = sliced.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)} (${escapeHtml(b.id)})</option>`).join('') + moreOpt;
  if (prev && sliced.some((b) => b.id === prev)) sel.value = prev;
}

function selectBlock(blockId) {
  const norm = normalizeBlockId(blockId);
  const b = resolveBlockInfo(norm);
  state.selectedEntityType = null;
  engine?.setSelectedEntityType(null);
  engine?.setSelectedBlock(norm);
  $('#selected-block-name').textContent = b.name;
  // Toggle active highlight in-place without resetting scroll position on 1,000+ catalog!
  document.querySelectorAll('#block-grid .block-item').forEach((btn) => {
    btn.classList.toggle('active', !btn.dataset.entityId && btn.dataset.blockId === norm);
  });
}

function selectEntityForPlacement(entityId) {
  const info = resolveEntityInfo(entityId);
  state.selectedEntityType = info.id;
  engine?.setSelectedEntityType(info.id);
  setActiveTool('place');
  $('#selected-block-name').textContent = `${info.name} · 实体`;
  document.querySelectorAll('#block-grid .block-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.entityId === info.id);
  });
  toast(`已选择实体「${info.name}」，点击 3D 铁轨或方块表面生成`);
}

function runFluidSimulation({ silent = false, recordUndo = true, mergeWithLast = false } = {}) {
  if (!engine || state.simulatingFluid) return null;
  const current = engine.getVoxels();
  if (!current.length) return null;
  const hasFluid = current.some((v) => isFluidBlock(v.block) || isWaterlogged(v));
  if (!hasFluid) {
    if (!silent) toast('当前沙盘中没有水源、岩浆源或含水方块');
    return null;
  }
  state.simulatingFluid = true;
  try {
    const res = simulateFluids(current, { bounds: engine.getSandboxBounds(), includeLava: true });
    const changed = res.addedCount + res.updatedCount + res.removedCount;
    if (changed > 0) {
      engine.applySceneMutation({
        voxels: res.voxels,
        mergeWithLast,
        pushUndo: recordUndo && !mergeWithLast,
      });
      markDirty();
      scheduleRealAssetsSync();
      if (!silent) toast(`水流模拟完成：${res.sourceCount} 处水源 → ${res.flowingCount} 格流动水（Ctrl+Z 可撤销）`);
    } else if (!silent) {
      toast('当前水流已达稳定状态，无新增流动格');
    }
    return res;
  } finally {
    state.simulatingFluid = false;
  }
}

function applySpatialOp(resultOrVoxels, successMsg) {
  if (!engine.getVoxels().length && !engine.getEntities().length) {
    toast('当前画布为空，请先放置方块或导入投影');
    return;
  }
  cancelAutoFluid();
  const isFull = resultOrVoxels && !Array.isArray(resultOrVoxels) && Array.isArray(resultOrVoxels.voxels);
  const nextVoxels = isFull ? resultOrVoxels.voxels : resultOrVoxels;
  const nextEntities = isFull && Array.isArray(resultOrVoxels.entities) ? resultOrVoxels.entities : undefined;
  const nextTileEntities = isFull && Array.isArray(resultOrVoxels.tileEntities) ? resultOrVoxels.tileEntities : undefined;

  state.simulatingFluid = true;
  let changed = 0;
  try {
    // 先恢复全层显示，避免旧的 Y 切片把贴地/裁切后的结果遮住
    engine.setMaxLayerY(null);
    changed = engine.applySceneMutation({
      voxels: nextVoxels,
      entities: nextEntities,
      tileEntities: nextTileEntities,
      pushUndo: true,
    });
  } finally {
    state.simulatingFluid = false;
  }
  syncSandboxInputs(engine.ensureSandboxFitsBounds());
  scheduleRealAssetsSync();
  updateHighlightHud();
  renderSceneExtras();
  renderReplacerPanel();
  if (changed > 0) {
    markDirty();
    toast(`${successMsg}（Ctrl+Z 可撤销）`);
  } else {
    toast('当前投影未发生改动');
  }
}

const DIAG_PLACEHOLDER = '<div class="sub-note" style="margin:0;">点击「立即体检」检测悬空重力块、火源引燃风险、红石元件统计与可刷怪顶面。</div>';

function resetDiagnosticsPanel() {
  state.diagActive = false;
  const box = $('#op-diag-list');
  if (box) box.innerHTML = DIAG_PLACEHOLDER;
}

let diagTimer = null;
function scheduleDiagnosticsRefresh() {
  if (!state.diagActive) return;
  clearTimeout(diagTimer);
  diagTimer = setTimeout(() => {
    if (state.diagActive) renderDiagnostics();
  }, 120);
}

// 把当前模型的 Y 范围同步进裁切区间输入框，避免出现「过时区间」
function syncSliceRangeFromBounds() {
  const voxels = engine?.getVoxels?.() || [];
  if (!voxels.length) return;
  const b = engine.getBounds();
  const minEl = $('#op-slice-min');
  const maxEl = $('#op-slice-max');
  if (minEl) minEl.value = String(b.minY);
  if (maxEl) maxEl.value = String(b.maxY);
}

function renderDiagnostics() {
  const box = $('#op-diag-list');
  if (!box) return;
  const voxels = engine.getVoxels();
  if (!voxels.length) {
    box.innerHTML = '<div class="sub-note" style="margin:0;">当前画布为空，请先导入投影或放置方块后再体检。</div>';
    return;
  }
  const entities = engine.getEntities();
  const tileEntities = engine.getTileEntities();
  const rep = diagnoseSchematic(voxels, { entities, tileEntities });
  const items = [];

  if (rep.entitySummary && rep.entitySummary.total > 0) {
    const parts = [];
    if (rep.entitySummary.minecartCount) parts.push(`矿车×${rep.entitySummary.minecartCount}`);
    if (rep.entitySummary.armorStandCount) parts.push(`盔甲架×${rep.entitySummary.armorStandCount}`);
    items.push({
      cls: 'ok',
      title: '已识别蓝图实体',
      meta: parts.length ? `${parts.join(' · ')}（可在右侧「实体与容器」定位检查）` : '导入与导出将完整保留实体坐标与物品',
      val: `${rep.entitySummary.total} 个`,
    });
  }

  if (rep.containerSummary && rep.containerSummary.nonEmptyContainers > 0) {
    items.push({
      cls: 'ok',
      title: '含物品容器统计',
      meta: `共 ${rep.containerSummary.nonEmptyContainers} 个非空容器，含 ${rep.containerSummary.totalStoredItems} 件预装物品`,
      val: `${rep.containerSummary.nonEmptyContainers} 处`,
    });
  }

  if (rep.fluidSummary && (rep.fluidSummary.sourceCount > 0 || rep.fluidSummary.waterloggedCount > 0)) {
    items.push({
      cls: 'ok',
      title: '流体与含水结构',
      meta: `源头 ${rep.fluidSummary.sourceCount} · 流动 ${rep.fluidSummary.flowingCount} · 含水块 ${rep.fluidSummary.waterloggedCount}`,
      val: `${rep.fluidSummary.sourceCount + rep.fluidSummary.flowingCount} 格`,
    });
  }

  // 1. Floating gravity blocks
  if (rep.floatingGravity.count > 0) {
    const firstBlk = rep.floatingGravity.blocks[0] || '';
    const names = rep.floatingGravity.blocks.slice(0, 3).map((id) => resolveBlockInfo(id).name).join('、');
    items.push({
      cls: 'warn clickable',
      blockId: firstBlk,
      title: '悬空重力块警告',
      meta: `${names || '重力块'}下方悬空，放置时可能掉落（点击高亮）`,
      val: `${rep.floatingGravity.count} 块`,
    });
  } else {
    items.push({ cls: 'ok', title: '重力块支撑安全', meta: '未发现悬空的沙子/沙砾/混凝土粉末', val: '正常' });
  }

  // 2. Fire hazard near lava/fire
  if (rep.fireHazards.count > 0) {
    const firstBlk = rep.fireHazards.blocks[0] || '';
    const names = rep.fireHazards.blocks.slice(0, 3).map((id) => resolveBlockInfo(id).name).join('、');
    items.push({
      cls: 'danger clickable',
      blockId: firstBlk,
      title: '火源引燃风险',
      meta: `${names || '易燃块'}紧邻岩浆或火焰，生存建造易起火（点击高亮）`,
      val: `${rep.fireHazards.count} 处`,
    });
  }

  // 3. Redstone overview
  const topRs = (rep.redstoneSummary.byType || []).slice(0, 3)
    .map((x) => `${resolveBlockInfo(x.id).name}×${x.count}`).join(' · ');
  items.push({
    cls: rep.redstoneSummary.total > 0 ? 'clickable' : '',
    blockId: rep.redstoneSummary.byType?.[0]?.id || '',
    title: '红石与生电元件',
    meta: rep.redstoneSummary.total > 0 ? `${topRs}（点击定位主元件）` : '纯建筑结构，无红石元件',
    val: `${rep.redstoneSummary.total} 个`,
  });

  // 4. Spawnable top surfaces
  items.push({
    cls: rep.spawnableTopCount > 0 ? 'warn' : 'ok',
    title: '可刷怪实体顶面估算',
    meta: rep.spawnableTopCount > 0 ? '建议铺半砖、地毯或插火把防止夜间刷怪' : '无裸露可刷怪顶面',
    val: `${rep.spawnableTopCount} 格`,
  });

  // 5. Utility scaffolding/barrier blocks
  if (rep.utilityBlockCount > 0) {
    items.push({
      cls: 'warn',
      title: '检测到施工辅助块',
      meta: '含脚手架/屏障/结构空位，可用上方按钮一键清理',
      val: `${rep.utilityBlockCount} 块`,
    });
  }

  box.innerHTML = '';
  for (const it of items) {
    const row = document.createElement('div');
    row.className = `diag-item ${it.cls}`;
    row.innerHTML = `
      <div style="min-width:0;flex:1;">
        <div style="font-weight:600;">${escapeHtml(it.title)}</div>
        <div class="diag-meta">${escapeHtml(it.meta)}</div>
      </div>
      <span class="diag-val">${escapeHtml(it.val)}</span>
    `;
    if (it.blockId) {
      row.addEventListener('click', () => {
        focusBlockInReplacer(it.blockId);
        toast(`已在 3D 中高亮定位：${resolveBlockInfo(it.blockId).name}`);
      });
    }
    box.appendChild(row);
  }
}

function buildInitialBlueprintVoxels(sandbox, floorMode) {
  const voxels = [];
  const minX = -Math.floor(sandbox.x / 2);
  const maxX = minX + sandbox.x - 1;
  const minZ = -Math.floor(sandbox.z / 2);
  const maxZ = minZ + sandbox.z - 1;
  if (floorMode === 'markers') {
    for (const [x, z] of [[minX, minZ], [maxX, minZ], [minX, maxZ], [maxX, maxZ]]) {
      voxels.push({ x, y: 0, z, block: 'sea_lantern' });
    }
  } else if (floorMode === 'floor') {
    const fx0 = sandbox.x <= 64 ? minX : -32;
    const fx1 = sandbox.x <= 64 ? maxX : 31;
    const fz0 = sandbox.z <= 64 ? minZ : -32;
    const fz1 = sandbox.z <= 64 ? maxZ : 31;
    for (let x = fx0; x <= fx1; x++) {
      for (let z = fz0; z <= fz1; z++) {
        voxels.push({ x, y: 0, z, block: 'smooth_stone' });
      }
    }
  }
  return voxels;
}

let creatingBlueprint = false;

async function createCustomBlueprint() {
  // 互斥锁：防止双击重复创建两份完全相同的蓝图
  if (creatingBlueprint) return;
  creatingBlueprint = true;
  const clamp = (v, fb) => {
    const raw = String(v ?? '').trim();
    const n = raw === '' ? fb : Number(raw);
    return Math.max(8, Math.min(MAX_SIDE, Math.round(Number.isFinite(n) ? n : fb)));
  };
  const name = $('#new-bp-name').value.trim() || '新建自定义蓝图';
  const sandbox = {
    x: clamp($('#new-bp-x').value, 32),
    y: clamp($('#new-bp-y').value, 32),
    z: clamp($('#new-bp-z').value, 32),
  };
  const floorMode = $('#new-bp-floor').value || 'empty';
  const voxels = buildInitialBlueprintVoxels(sandbox, floorMode);

  try {
    const created = await apiJson('/api/blueprints', {
      method: 'POST',
      body: JSON.stringify({
        name,
        author: 'Player',
        description: `自定义沙盘 ${sandbox.x}×${sandbox.y}×${sandbox.z}`,
        sandbox,
        voxels,
      }),
    });
    cancelAutoFluid();
    state.currentBlueprintId = created.id;
    state.replaceSourceBlock = null;
    state.inspectedEntityIndex = -1;
    state.inspectedTileKey = null;
    $('#bp-name-input').value = created.name;
    const applied = engine.setSandboxSize(sandbox, { fitCamera: true });
    syncSandboxInputs(applied);
    engine.setVoxels(voxels, { fitCamera: voxels.length > 0, resetHistory: true, entities: [], tileEntities: [] });
    clearAllHighlights();
    $('#new-bp-panel').hidden = true;
    resetDiagnosticsPanel();
    syncSliceRangeFromBounds();
    clearDirty();
    renderSceneExtras();
    await refreshBlueprintList();
    toast(`已创建蓝图「${created.name}」（沙盘 ${sandbox.x}×${sandbox.y}×${sandbox.z}）`);
  } catch (err) {
    toast(`创建蓝图失败：${err.message}`);
  } finally {
    creatingBlueprint = false;
  }
}

function renderBlueprintList() {
  const ul = $('#bp-list');
  clearThumbnails(ul);
  ul.innerHTML = '';
  if (!state.blueprints.length) {
    ul.innerHTML = '<li class="sub-note" style="text-align:center;padding:12px;">暂无已保存蓝图，点击上方「新建自定义蓝图」或顶部「保存」存入本地</li>';
    return;
  }

  for (const bp of state.blueprints) {
    const li = document.createElement('li');
    li.className = `bp-item${bp.id === state.currentBlueprintId ? ' active' : ''}`;
    const b = bp.bounds;
    const dim = b ? `${b.max.x - b.min.x + 1}×${b.max.y - b.min.y + 1}×${b.max.z - b.min.z + 1}` : '0×0×0';
    const sbInfo = bp.sandbox ? ` · 沙盘 ${bp.sandbox.x}×${bp.sandbox.y}×${bp.sandbox.z}` : ` · ${dim}`;
    li.innerHTML = `
      <div style="min-width:0;flex:1;">
        <div class="bp-item-title" style="display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(bp.name)}</div>
        <div class="bp-item-sub">${bp.blockCount} 块${sbInfo}</div>
      </div>
      <button class="mini-danger" title="删除蓝图">删</button>
    `;
    li.prepend(thumbnail('/api/blueprints/' + encodeURIComponent(bp.id), apiJson, bp.updatedAt));
    li.addEventListener('click', () => loadBlueprintById(bp.id));
    li.querySelector('.mini-danger').addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await apiJson(`/api/blueprints/${encodeURIComponent(bp.id)}`, { method: 'DELETE' });
        state.blueprints = state.blueprints.filter((x) => x.id !== bp.id);
        if (state.currentBlueprintId === bp.id) state.currentBlueprintId = null;
        renderBlueprintList();
        toast(`已删除蓝图「${bp.name}」`);
      } catch (err) {
        toast(`删除失败：${err.message}`);
      }
    });
    ul.appendChild(li);
  }
}

function updateHighlightHud() {
  const pill = $('#hud-highlight-pill');
  const count = state.highlights.size;
  pill.hidden = !count;
  pill.replaceChildren();
  if (!count) return;

  const dots = document.createElement('span');
  dots.className = 'hl-dots';
  for (const [block, color] of state.highlights) {
    const dot = document.createElement('span');
    dot.className = 'hl-dot';
    dot.dataset.highlight = block;
    dot.style.setProperty('--hl-color', color);
    dots.append(dot);
    if (dots.childElementCount === 5) break;
  }
  const label = document.createElement('span');
  label.textContent = count === 1
    ? `高亮：${resolveBlockInfo(state.highlights.keys().next().value).name} · 全部退出`
    : `同时高亮 ${count} 种材质 · 全部退出`;
  pill.append(dots, label);
}

function renderHighlightControls() {
  const count = state.highlights.size;
  $('#highlight-bar-section').hidden = !count;
  $('#highlight-count').textContent = `${count} 种`;
  const active = state.inspectedEntityIndex < 0 && !state.inspectedTileKey ? state.replaceSourceBlock : null;
  const chips = $('#highlight-chips');
  const scrollTop = chips.scrollTop;
  const currentKeys = [...chips.children].map((chip) => chip.dataset.highlight).filter(Boolean);
  const nextKeys = [...state.highlights.keys()];
  const sameStructure = currentKeys.length === nextKeys.length && currentKeys.every((key, index) => key === nextKeys[index]);

  if (!sameStructure) {
    const fragment = document.createDocumentFragment();
    for (const [block, color] of state.highlights) fragment.append(createHighlightChip(block, color, active));
    chips.replaceChildren(fragment);
  }
  for (const chip of chips.children) {
    const block = chip.dataset.highlight;
    const color = state.highlights.get(block);
    if (!color) continue;
    updateHighlightChip(chip, block, color, block === active);
  }
  chips.scrollTop = scrollTop;

  const palette = $('#highlight-palette');
  const color = state.highlights.get(active);
  palette.hidden = !color;
  if (!color) {
    palette.removeAttribute('data-highlight');
    palette.style.removeProperty('--hl-color');
    const picker = palette.querySelector('input');
    if (picker) picker.value = '#00e5ff';
    updatePresetSelection(null);
    return;
  }
  palette.dataset.highlight = active;
  palette.style.setProperty('--hl-color', color);
  const picker = palette.querySelector('input');
  if (picker) picker.value = color;
  updatePresetSelection(color);
}

function createHighlightChip(block, color, active) {
  const name = escapeHtml(resolveBlockInfo(block).name);
  const safeColor = escapeHtml(color);
  const chip = document.createElement('div');
  chip.className = 'hl-chip';
  chip.dataset.highlight = block;
  chip.style.setProperty('--hl-color', color);
  chip.innerHTML = `
    <label class="hl-picker" title="自定义${name}的高亮色" data-hl-id="${escapeHtml(block)}">
      <input type="color" class="hl-color-input" value="${safeColor}" aria-label="自定义${name}的高亮色">
    </label>
    <button class="hl-name" title="检查${name}，保留全部高亮" data-hl-id="${escapeHtml(block)}">${name}</button>
    <button class="hl-remove" aria-label="取消${name}的高亮" title="取消此材质高亮" data-hl-id="${escapeHtml(block)}">×</button>`;
  chip.querySelector('.hl-name').onclick = () => addOrFocusHighlight(block);
  chip.querySelector('.hl-remove').onclick = () => removeHighlight(block);
  chip.querySelector('input').oninput = (event) => setHighlightColor(block, event.target.value);
  updateHighlightChip(chip, block, color, block === active);
  return chip;
}

function updateHighlightChip(chip, block, color, active) {
  const name = escapeHtml(resolveBlockInfo(block).name);
  const input = chip.querySelector('input');
  if (chip.style.getPropertyValue('--hl-color') !== color) chip.style.setProperty('--hl-color', color);
  if (input && input.value.toLowerCase() !== color) input.value = color;
  const picker = chip.querySelector('.hl-picker');
  if (picker) picker.title = `自定义${name}的高亮色`;
  const nameButton = chip.querySelector('.hl-name');
  if (nameButton) {
    if (nameButton.textContent !== name) nameButton.textContent = name;
    nameButton.setAttribute('aria-pressed', String(active));
    nameButton.title = `检查${name}，保留全部高亮`;
  }
  const removeButton = chip.querySelector('.hl-remove');
  if (removeButton) {
    removeButton.setAttribute('aria-label', `取消${name}的高亮`);
    removeButton.title = '取消此材质高亮';
  }
  chip.classList.toggle('active', active);
}

function updatePresetSelection(color) {
  for (const button of $('#highlight-palette').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.value === color));
  }
}

function syncHighlightsToEngine() {
  if (state.highlights.size) engine.setHighlights(state.highlights);
  else engine.clearHighlights();
  updateHighlightHud();
  renderReplacerPanel();
}

function contrastColorFor(block) {
  return pickContrastColor(resolveBlockInfo(block).color || '#888888', [...state.highlights.values()]);
}

function addOrFocusHighlight(blockId, { toggle = false, customColor = null } = {}) {
  const block = normalizeBlockId(blockId);
  if (customColor) state.highlights.set(block, normalizeHexColor(customColor));
  else if (!state.highlights.has(block)) state.highlights.set(block, contrastColorFor(block));
  else if (toggle) return removeHighlight(block);

  state.replaceSourceBlock = block;
  state.inspectedEntityIndex = -1;
  state.inspectedTileKey = null;
  engine.setSelectedEntityIndex(-1);
  engine.setSelectedBlockPos(null);
  renderSceneExtras();
  syncHighlightsToEngine();
}

function removeHighlight(blockId) {
  if (state.highlights.delete(normalizeBlockId(blockId))) syncHighlightsToEngine();
}

function setHighlightColor(blockId, hexColor) {
  const block = normalizeBlockId(blockId);
  if (!state.highlights.has(block)) return;
  const color = normalizeHexColor(hexColor);
  if (state.highlights.get(block) === color) return;
  state.highlights.set(block, color);
  if (typeof engine.setHighlightColor === 'function') engine.setHighlightColor(block, color);
  else engine.setHighlights(state.highlights);
  // Keep the native picker mounted throughout a drag.
  for (const element of document.querySelectorAll(`[data-highlight="${CSS.escape(block)}"]`)) {
    element.style.setProperty('--hl-color', color);
    const input = element.querySelector('.hl-color-input');
    if (input && input.value.toLowerCase() !== color) input.value = color;
  }
  if ($('#highlight-palette').dataset.highlight === block) updatePresetSelection(color);
}

function clearAllHighlights() {
  state.highlights.clear();
  syncHighlightsToEngine();
}

function recolorAllHighlights() {
  const blocks = [...state.highlights.keys()];
  state.highlights.clear();
  for (const block of blocks) state.highlights.set(block, contrastColorFor(block));
  syncHighlightsToEngine();
}

function focusBlockInReplacer(blockId) {
  switchRightTab('replacer');
  addOrFocusHighlight(blockId);
  syncRealAssetsForScene();
}

function performBatchReplace(fromBlock, toBlock, preserveCompatibleProperties = true) {
  const currentVoxels = engine.getVoxels();
  const { voxels: nextVoxels, replacedCount } = applyBlockReplacement(currentVoxels, {
    fromBlock,
    toBlock,
    preserveCompatibleProperties,
  });
  if (replacedCount <= 0) {
    toast('当前蓝图中没有可替换的目标方块');
    return;
  }
  const fromInfo = resolveBlockInfo(fromBlock);
  const toInfo = resolveBlockInfo(toBlock);

  const source = normalizeBlockId(fromBlock);
  const target = normalizeBlockId(toBlock);
  const wasHighlighted = state.highlights.has(source);
  const hadTargetHighlight = state.highlights.has(target);
  engine.applyReplacedVoxels(nextVoxels);
  markDirty();
  if (source === target) {
    state.replaceSourceBlock = target;
    renderReplacerPanel();
  } else if (wasHighlighted && !hadTargetHighlight) {
    const color = state.highlights.get(source);
    state.highlights.delete(source);
    addOrFocusHighlight(target, { customColor: color });
  } else {
    if (wasHighlighted) state.highlights.delete(source);
    state.replaceSourceBlock = target;
    if (wasHighlighted) syncHighlightsToEngine();
    else renderReplacerPanel();
  }
  toast(`已替换 ${replacedCount} 块「${fromInfo.name}」为「${toInfo.name}」（Ctrl+Z 可撤销）`);
}

function getSlotLabel(containerId, slot) {
  const s = String(slot ?? '');
  const equipNames = { head: '头盔', chest: '胸甲', legs: '护腿', feet: '靴子', mainhand: '主手', offhand: '副手', item: '展示' };
  if (equipNames[s]) return equipNames[s];
  const cid = normalizeBlockId(containerId || '');
  if (cid === 'furnace' || cid === 'blast_furnace' || cid === 'smoker') {
    if (s === '0') return '输入';
    if (s === '1') return '燃料';
    if (s === '2') return '输出';
  }
  return `#${s}`;
}

function renderItemGridHtml(containerId, items = [], title = '容器物品') {
  const summary = summarizeContainerItems(items);
  if (!items || !items.length) {
    return `<div class="inv-wrap"><div class="inv-head"><span>${escapeHtml(title)}</span><span>空</span></div></div>`;
  }
  const q = state.activeAssetId ? `?pack=${encodeURIComponent(state.activeAssetId)}&v=3d3` : '?v=3d3';
  const slotsHtml = items.map((it) => {
    const norm = normalizeBlockId(it.id || 'stone');
    const info = resolveBlockInfo(norm);
    const displayName = it.customName || info.name || norm;
    const tag = getSlotLabel(containerId, it.slot);
    const src = `/api/assets/icon/${encodeURIComponent(norm)}.png${q}`;
    return `
      <div class="inv-slot" title="${escapeHtml(displayName)} ×${it.count || 1}（槽位 ${escapeHtml(tag)}）">
        <span class="inv-slot-tag">${escapeHtml(tag)}</span>
        <span class="inv-slot-qty">${it.count || 1}</span>
        <img src="${src}" alt="" onerror="this.remove()" />
        <span class="inv-slot-name">${escapeHtml(displayName)}</span>
      </div>
    `;
  }).join('');
  return `
    <div class="inv-wrap">
      <div class="inv-head">
        <span>${escapeHtml(title)}</span>
        <span>${summary.totalItems} 件 · ${summary.uniqueTypes} 种</span>
      </div>
      <div class="inv-grid">${slotsHtml}</div>
    </div>
  `;
}

function renderSceneExtras() {
  const sec = $('#scene-extras-section');
  const list = $('#scene-extras-list');
  const cnt = $('#scene-extras-count');
  if (!sec || !list) return;
  const entities = engine?.getEntities?.() || [];
  const tileEntities = (engine?.getTileEntities?.() || []).filter((te) =>
    (Array.isArray(te.items) && te.items.length > 0) ||
    (Array.isArray(te.signText) && te.signText.some((t) => String(t || '').trim())) ||
    Boolean(te.command),
  );
  const total = entities.length + tileEntities.length;
  sec.hidden = total === 0;
  if (!total) {
    list.innerHTML = '';
    if (cnt) cnt.textContent = '0 项';
    return;
  }
  if (cnt) cnt.textContent = `${entities.length} 实体 · ${tileEntities.length} 容器`;
  list.innerHTML = '';

  entities.forEach((ent, idx) => {
    const info = resolveEntityInfo(ent.id);
    const itemSum = summarizeContainerItems(ent.items || []);
    const sub = itemSum.totalItems > 0 ? `${itemSum.totalItems}件` : `${Math.round(ent.yaw || 0)}°`;
    const btn = document.createElement('button');
    btn.className = `extra-chip${state.inspectedEntityIndex === idx ? ' active' : ''}`;
    btn.title = `${info.name} (${ent.x.toFixed(1)}, ${ent.y.toFixed(1)}, ${ent.z.toFixed(1)}) — 点击定位检查`;
    btn.innerHTML = `<span>${escapeHtml(ent.customName || info.name)}</span><span class="extra-sub">${escapeHtml(sub)}</span>`;
    btn.addEventListener('click', () => inspectEntity(idx, { focus: true }));
    list.appendChild(btn);
  });

  for (const te of tileEntities) {
    const teKey = `${te.x},${te.y},${te.z}`;
    const voxel = engine.voxels.get(teKey);
    const info = resolveBlockInfo(voxel?.block || te.id || 'chest', voxel?.properties);
    const itemSum = summarizeContainerItems(te.items || []);
    const sub = itemSum.totalItems > 0
      ? `${itemSum.totalItems}件`
      : te.signText?.length ? '告示牌' : '指令';
    const btn = document.createElement('button');
    btn.className = `extra-chip${state.inspectedTileKey === teKey ? ' active' : ''}`;
    btn.title = `${info.name} (${te.x}, ${te.y}, ${te.z}) — 点击定位并查看容器物品`;
    btn.innerHTML = `<span>${escapeHtml(te.customName || info.name)}</span><span class="extra-sub">${escapeHtml(sub)}</span>`;
    btn.addEventListener('click', () => inspectTileEntity(te, { focus: true }));
    list.appendChild(btn);
  }
}

function inspectEntity(index, { focus = false } = {}) {
  const entities = engine?.getEntities?.() || [];
  if (index < 0 || index >= entities.length) {
    state.inspectedEntityIndex = -1;
    engine?.setSelectedEntityIndex(-1);
    renderSceneExtras();
    renderReplacerPanel();
    return;
  }
  state.inspectedEntityIndex = index;
  state.inspectedTileKey = null;
  engine.setSelectedEntityIndex(index);
  engine.setSelectedBlockPos(null);
  const ent = entities[index];
  if (focus) engine.focusOnPoint(ent.x, ent.y + 0.5, ent.z, 11);
  switchRightTab('replacer');
  renderSceneExtras();
  renderReplacerPanel();
}

function inspectTileEntity(te, { focus = false } = {}) {
  if (!te) return;
  state.inspectedEntityIndex = -1;
  state.inspectedTileKey = `${te.x},${te.y},${te.z}`;
  engine.setSelectedEntityIndex(-1);
  engine.setSelectedBlockPos([te.x, te.y, te.z]);
  if (focus) engine.focusOnPoint(te.x + 0.5, te.y + 0.5, te.z + 0.5, 11);
  switchRightTab('replacer');
  renderSceneExtras();
  renderReplacerPanel();
}

function renderReplacerPanel() {
  const mat = state.lastMaterialList;
  const srcList = $('#rep-source-list');
  const inspectBox = $('#prop-inspect-box');
  const recList = $('#rep-rec-list');
  const typesCount = $('#rep-types-count');
  const matchesCount = $('#rep-matches-count');
  const entities = engine?.getEntities?.() || [];

  // Priority 1: Selected Entity Inspector (Minecart / Armor Stand / Item Frame ...)
  const inspectedEnt = state.inspectedEntityIndex >= 0 ? entities[state.inspectedEntityIndex] : null;
  if (inspectedEnt) {
    const einfo = resolveEntityInfo(inspectedEnt.id);
    const q = state.activeAssetId ? `?pack=${encodeURIComponent(state.activeAssetId)}&v=3d3` : '?v=3d3';
    const iconSrc = `/api/assets/icon/${encodeURIComponent(einfo.iconItem || einfo.id)}.png${q}`;
    const flags = [];
    flags.push(`朝向 ${Math.round(inspectedEnt.yaw || 0)}°`);
    if (inspectedEnt.armorStand) {
      flags.push(inspectedEnt.armorStand.showArms ? '带双臂' : '无双臂');
      flags.push(inspectedEnt.armorStand.small ? '小型' : '标准体型');
    } else if (einfo.hasInventory) {
      flags.push(`容器 ${einfo.slots || 27} 格`);
      flags.push(`${(inspectedEnt.items || []).length} 非空槽`);
    } else {
      const catLabel = einfo.category === 'vehicle' ? '载具实体'
        : einfo.category === 'hostile' ? '敌对生物'
        : einfo.category === 'passive' ? '友好生物'
        : einfo.category === 'neutral' ? '中立生物'
        : einfo.category === 'boss' ? 'Boss 生物'
        : einfo.category === 'display' ? '展示实体'
        : '实体';
      flags.push(catLabel);
      flags.push('导出自动生成');
    }
    const extraHtml = (inspectedEnt.items?.length || einfo.hasInventory || einfo.hasEquipment || einfo.hasItem)
      ? renderItemGridHtml(inspectedEnt.id, inspectedEnt.items || [], einfo.hasEquipment ? '穿戴装备' : '实体携带物品')
      : '';
    inspectBox.innerHTML = `
      <div class="portrait-head">
        <div class="portrait-icon"><img src="${iconSrc}" alt="" onerror="this.remove()" /></div>
        <div class="portrait-meta">
          <div class="portrait-title-row">
            <span class="portrait-name">${escapeHtml(inspectedEnt.customName || einfo.name)}</span>
            <span class="portrait-qty">实体</span>
          </div>
          <code class="portrait-id">${escapeHtml(einfo.mcId)} · (${inspectedEnt.x.toFixed(2)}, ${inspectedEnt.y.toFixed(2)}, ${inspectedEnt.z.toFixed(2)})</code>
        </div>
      </div>
      <div class="prop-flags">${flags.slice(0, 3).map((f) => `<span class="prop-flag">${escapeHtml(f)}</span>`).join('')}</div>
      ${extraHtml}
      <div class="entity-actions">
        <button class="tbtn compact-btn" id="btn-ent-rot90">旋转 90°</button>
        <button class="tbtn compact-btn" id="btn-ent-back">返回方块</button>
        <button class="mini-danger" id="btn-ent-del">删除实体</button>
      </div>
    `;
    $('#btn-ent-rot90')?.addEventListener('click', () => {
      const next = engine.getEntities();
      const target = next[state.inspectedEntityIndex];
      if (!target) return;
      let y = ((Number(target.yaw) || 0) + 90) % 360;
      if (y >= 180) y -= 360;
      if (y < -180) y += 360;
      target.yaw = y;
      engine.applySceneMutation({ entities: next, pushUndo: true });
      markDirty();
      renderSceneExtras();
      renderReplacerPanel();
    });
    $('#btn-ent-back')?.addEventListener('click', () => {
      state.inspectedEntityIndex = -1;
      engine.setSelectedEntityIndex(-1);
      renderSceneExtras();
      renderReplacerPanel();
    });
    $('#btn-ent-del')?.addEventListener('click', () => {
      const idx = state.inspectedEntityIndex;
      const next = engine.getEntities();
      const removed = next.splice(idx, 1)[0];
      state.inspectedEntityIndex = -1;
      engine.setSelectedEntityIndex(-1);
      engine.applySceneMutation({ entities: next, pushUndo: true });
      markDirty();
      renderSceneExtras();
      renderReplacerPanel();
      toast(`已删除实体「${resolveEntityInfo(removed?.id).name}」（Ctrl+Z 可撤销）`);
    });
  }

  const scrollLeft = srcList.scrollLeft;
  srcList.innerHTML = '';
  if (!mat || !mat.items.length) {
    renderHighlightControls();
    if (typesCount) typesCount.textContent = '0 种';
    if (matchesCount) matchesCount.textContent = '0 候选';
    srcList.innerHTML = '<li class="sub-note" style="padding:8px 4px;">请先导入 .litematic 投影或生成建筑</li>';
    if (!inspectedEnt) inspectBox.innerHTML = '<div class="sub-note">当前画布为空</div>';
    recList.innerHTML = '';
    return;
  }

  if (typesCount) typesCount.textContent = `${mat.items.length} 种`;

  // Keep selected source block valid
  const existingIds = new Set(mat.items.map((i) => normalizeBlockId(i.id)));
  if (!state.replaceSourceBlock || !existingIds.has(state.replaceSourceBlock)) {
    state.replaceSourceBlock = normalizeBlockId(mat.items[0].id);
  }

  renderHighlightControls();

  // Horizontal Blueprint Material Strip
  for (const item of mat.items) {
    const normId = normalizeBlockId(item.id);
    const li = document.createElement('li');
    li.className = `rep-src-item${!inspectedEnt && !state.inspectedTileKey && state.replaceSourceBlock === normId ? ' active' : ''}`;
    const color = state.highlights.get(normId);
    if (color) {
      li.classList.add('highlighted');
      li.dataset.highlight = normId;
      li.style.setProperty('--hl-color', color);
    }
    const action = color ? '点击取消此高亮，点击高亮材质名称可保留高亮并检查' : '点击加入高亮并检查，再次点击取消';
    li.title = `${item.name} (${item.count} 块) — ${action}`;
    li.innerHTML = `
      ${renderBlockSwatchHtml(normId, item.color)}
      ${color ? '<span class="hl-dot"></span>' : ''}
      <span class="rep-src-qty">${item.count}</span>
    `;
    li.addEventListener('click', () => addOrFocusHighlight(normId, { toggle: true }));
    srcList.appendChild(li);
  }
  srcList.scrollLeft = scrollLeft;

  // Priority 2: Selected TileEntity Container / Sign / CommandBlock Inspector
  const inspectedTe = !inspectedEnt && state.inspectedTileKey
    ? engine.getTileEntities().find((t) => `${t.x},${t.y},${t.z}` === state.inspectedTileKey)
    : null;
  if (!inspectedEnt && inspectedTe) {
    const voxel = engine.voxels.get(state.inspectedTileKey);
    const tid = normalizeBlockId(voxel?.block || inspectedTe.id || 'chest');
    const tinfo = resolveBlockInfo(tid, voxel?.properties);
    const spec = getContainerSpec(tid);
    const q = state.activeAssetId ? `?pack=${encodeURIComponent(state.activeAssetId)}&v=3d3` : '?v=3d3';
    const portraitSrc = `/api/assets/icon/${encodeURIComponent(tid)}.png${q}`;
    let contentHtml = '';
    if (Array.isArray(inspectedTe.items) && inspectedTe.items.length > 0) {
      contentHtml += renderItemGridHtml(tid, inspectedTe.items, `${spec?.name || tinfo.name}内物品`);
    }
    if (Array.isArray(inspectedTe.signText) && inspectedTe.signText.some((s) => String(s || '').trim())) {
      contentHtml += `<div class="inv-wrap"><div class="inv-head"><span>告示牌文本</span></div><div class="inv-text-box">${escapeHtml(inspectedTe.signText.join('\n'))}</div></div>`;
    }
    if (inspectedTe.command) {
      contentHtml += `<div class="inv-wrap"><div class="inv-head"><span>命令方块指令</span></div><div class="inv-text-box">${escapeHtml(inspectedTe.command)}</div></div>`;
    }
    inspectBox.innerHTML = `
      <div class="portrait-head">
        <div class="portrait-icon"><img src="${portraitSrc}" alt="" /></div>
        <div class="portrait-meta">
          <div class="portrait-title-row">
            <span class="portrait-name">${escapeHtml(inspectedTe.customName || tinfo.name)}</span>
            <span class="portrait-qty">容器</span>
          </div>
          <code class="portrait-id">${escapeHtml(tinfo.mcId)} · (${inspectedTe.x}, ${inspectedTe.y}, ${inspectedTe.z})</code>
        </div>
      </div>
      ${contentHtml}
      <div class="entity-actions">
        <button class="tbtn compact-btn" id="btn-te-back">返回方块属性</button>
      </div>
    `;
    $('#btn-te-back')?.addEventListener('click', () => {
      state.inspectedTileKey = null;
      engine.setSelectedBlockPos(null);
      renderSceneExtras();
      renderReplacerPanel();
    });
  } else if (!inspectedEnt) {
    // 56x56 Hero Block Portrait & Physics Traits
    const activeId = state.replaceSourceBlock;
    const activeItem = mat.items.find((i) => normalizeBlockId(i.id) === activeId);
    const meta = classifyBlockProperties(activeId);
    const q = state.activeAssetId ? `?pack=${encodeURIComponent(state.activeAssetId)}&v=3d3` : '?v=3d3';
    const portraitSrc = `/api/assets/icon/${encodeURIComponent(activeId)}.png${q}`;

    inspectBox.innerHTML = `
      <div class="portrait-head">
        <div class="portrait-icon"><img src="${portraitSrc}" alt="" /></div>
        <div class="portrait-meta">
          <div class="portrait-title-row">
            <span class="portrait-name">${escapeHtml(activeItem?.name || meta.name)}</span>
            <span class="portrait-qty">×${activeItem ? activeItem.count : 0}</span>
          </div>
          <code class="portrait-id">${escapeHtml(meta.mcId)}</code>
        </div>
      </div>
      <div class="prop-flags">
        <span class="prop-flag">${meta.conductive ? '可充能' : '非充能'}</span>
        <span class="prop-flag">${meta.movable ? '可推动' : '不可推动'}</span>
        <span class="prop-flag">${meta.transparent ? '透明 / 非完整' : '不透明实体'}</span>
      </div>
      <div class="portrait-note">${escapeHtml(meta.redstoneNote)}</div>
    `;
  }

  const activeId = state.replaceSourceBlock;
  const recs = recommendReplacements(activeId, { mode: state.replaceMode, limit: 24 });
  if (matchesCount) matchesCount.textContent = `${recs.length} 候选`;
  recList.innerHTML = '';
  if (!recs.length) {
    recList.innerHTML = '<div class="sub-note" style="grid-column:1/-1;padding:12px;text-align:center;">该特殊方块暂无自动等价推荐，可在下方搜索任意原版方块手动替换</div>';
    return;
  }

  // 2-Column Tactile Replacement Workbench
  for (const r of recs) {
    const card = document.createElement('div');
    card.className = 'rec-card';
    card.title = r.reason;
    const isSafe = r.safety === 'safe';
    card.innerHTML = `
      <div class="rec-card-top">
        ${renderBlockSwatchHtml(r.id, r.color)}
        <div class="rec-info">
          <div class="rec-name">${escapeHtml(r.name)}</div>
          <div class="rec-status${isSafe ? ' safe' : ''}">
            <span>${r.preserveProperties ? (isSafe ? '安全' : '注意') : (isSafe ? '安全等价' : '注意差异')}</span>
            ${r.preserveProperties ? '<span class="rec-prop-dot">· 保状态</span>' : ''}
          </div>
        </div>
      </div>
      <button class="tbtn">一键替换</button>
    `;
    card.querySelector('button').addEventListener('click', () => {
      performBatchReplace(activeId, r.id, r.preserveProperties !== false);
    });
    recList.appendChild(card);
  }
}

function updateStatsAndMaterials(voxels) {
  const entities = engine?.getEntities?.() || [];
  const tileEntities = engine?.getTileEntities?.() || [];
  const b = engine.getBounds();
  const hasAny = voxels.length > 0 || entities.length > 0;
  const sx = hasAny ? b.maxX - b.minX + 1 : 0;
  const sy = hasAny ? b.maxY - b.minY + 1 : 0;
  const sz = hasAny ? b.maxZ - b.minZ + 1 : 0;
  const entText = entities.length ? ` · ${entities.length} 实体` : '';
  const nonEmptyContainers = tileEntities.filter((te) => te.items?.length).length;
  const teText = ` · ${nonEmptyContainers} 容器`;
  $('#meta-stats').textContent = `${voxels.length} 块${entText}${teText} · ${sx}×${sy}×${sz}`;

  const slider = $('#layer-slice');
  const maxY = Math.max(0, b.maxY);
  slider.max = String(maxY);
  if (engine.maxLayerY === null) {
    slider.value = String(maxY);
    $('#slice-label').textContent = `全部 (0~${maxY}层)`;
  }

  const mat = computeMaterialList(voxels);
  state.lastMaterialList = mat;
  syncDirtyFromMaterials(mat);

  // 施工体检面板处于激活状态时，画布变更后自动重新体检，消除过时结论
  if (state.diagActive) {
    if (voxels.length) scheduleDiagnosticsRefresh();
    else resetDiagnosticsPanel();
  }

  // Keep 3D highlight synchronized with current scene after undo/redo/clear/replace
  const presentIds = new Set(mat.items.map((i) => normalizeBlockId(i.id)));
  const previousCount = state.highlights.size;
  for (const block of state.highlights.keys()) {
    if (!presentIds.has(block)) state.highlights.delete(block);
  }

  $('#mat-total').textContent = String(mat.totalBlocks);
  $('#mat-stacks').textContent = String(mat.totalStacks);
  $('#mat-shulkers').textContent = String(mat.totalShulkers);

  const extraMat = computeEntityAndContainerMaterials(entities, tileEntities);
  const matSig = `${state.activeAssetId || ''}|${mat.items.map((i) => `${i.id}:${i.count}:${i.name}`).join(',')}|E:${extraMat.entityItems.map((e) => `${e.id}:${e.count}`).join(',')}|C:${extraMat.storedItems.map((s) => `${s.id}:${s.count}`).join(',')}`;
  const materialsChanged = matSig !== state.lastMaterialSig;
  if (materialsChanged) {
    state.lastMaterialSig = matSig;
    const list = $('#mat-list');
    list.innerHTML = '';
    if (!mat.items.length && !extraMat.entityItems.length && !extraMat.storedItems.length) {
      list.innerHTML = '<li class="sub-note" style="text-align:center;padding:14px;">画布为空，点击 3D 网格放置方块或导入 .litematic 投影</li>';
    } else {
      for (const item of mat.items) {
        const li = document.createElement('li');
        const isChecked = state.checkedMaterials.has(item.id);
        li.className = `mat-row${isChecked ? ' checked' : ''}`;
        const bd = getStackBreakdown(item.count);
        li.innerHTML = `
          <input type="checkbox" ${isChecked ? 'checked' : ''} />
          ${renderBlockSwatchHtml(item.id, item.color)}
          <div class="mat-info">
            <div class="mat-name">${escapeHtml(item.name)}</div>
            <div class="mat-sub">${escapeHtml(bd.text)}</div>
          </div>
          <span class="mat-count">${item.count}</span>
          <button class="mat-rep-btn" title="高亮并查看同性质方块替换推荐">替换</button>
        `;
        li.querySelector('input').addEventListener('change', (e) => {
          if (e.target.checked) state.checkedMaterials.add(item.id);
          else state.checkedMaterials.delete(item.id);
          li.classList.toggle('checked', e.target.checked);
        });
        li.querySelector('.mat-rep-btn').addEventListener('click', () => focusBlockInReplacer(item.id));
        list.appendChild(li);
      }

      if (extraMat.entityItems.length > 0) {
        const head = document.createElement('li');
        head.className = 'mat-group-head';
        head.textContent = `实体清单（共 ${extraMat.totalEntities} 个）`;
        list.appendChild(head);
        for (const item of extraMat.entityItems) {
          const info = resolveEntityInfo(item.id);
          const key = `entity:${item.id}`;
          const isChecked = state.checkedMaterials.has(key);
          const li = document.createElement('li');
          li.className = `mat-row${isChecked ? ' checked' : ''}`;
          li.innerHTML = `
            <input type="checkbox" ${isChecked ? 'checked' : ''} />
            ${renderBlockSwatchHtml(info.iconItem || item.id, '#9ba3ad')}
            <div class="mat-info">
              <div class="mat-name">${escapeHtml(item.name || info.name)}</div>
              <div class="mat-sub">${escapeHtml(info.mcId)}</div>
            </div>
            <span class="mat-count">${item.count}</span>
          `;
          li.querySelector('input').addEventListener('change', (e) => {
            if (e.target.checked) state.checkedMaterials.add(key);
            else state.checkedMaterials.delete(key);
            li.classList.toggle('checked', e.target.checked);
          });
          list.appendChild(li);
        }
      }

      if (extraMat.storedItems.length > 0) {
        const head = document.createElement('li');
        head.className = 'mat-group-head';
        head.textContent = `容器与矿车预装物品（共 ${extraMat.totalStoredItems} 件）`;
        list.appendChild(head);
        for (const item of extraMat.storedItems) {
          const info = resolveBlockInfo(item.id);
          const key = `stored:${item.id}`;
          const isChecked = state.checkedMaterials.has(key);
          const bd = getStackBreakdown(item.count);
          const li = document.createElement('li');
          li.className = `mat-row${isChecked ? ' checked' : ''}`;
          li.innerHTML = `
            <input type="checkbox" ${isChecked ? 'checked' : ''} />
            ${renderBlockSwatchHtml(item.id, info.color || '#8c929c')}
            <div class="mat-info">
              <div class="mat-name">${escapeHtml(item.name || info.name)}</div>
              <div class="mat-sub">${escapeHtml(bd.text)}</div>
            </div>
            <span class="mat-count">${item.count}</span>
          `;
          li.querySelector('input').addEventListener('change', (e) => {
            if (e.target.checked) state.checkedMaterials.add(key);
            else state.checkedMaterials.delete(key);
            li.classList.toggle('checked', e.target.checked);
          });
          list.appendChild(li);
        }
      }
    }
  }
  // 告示牌、指令和实体位置的变化可能不影响材料汇总。
  renderSceneExtras();
  if (previousCount !== state.highlights.size) syncHighlightsToEngine();
  else if (materialsChanged) renderReplacerPanel();

  scheduleRealAssetsSync();
}

// --- Survival Tools ---
function renderNetherTool() {
  const from = $('#nether-from').value;
  const parseNum = (sel, fb) => {
    const raw = $(sel).value.trim();
    if (raw === '') return fb;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fb;
  };
  const x = parseNum('#coord-x', 0);
  const y = parseNum('#coord-y', 64);
  const z = parseNum('#coord-z', 0);
  const res = convertNetherCoords({ x, y, z, from });
  const targetLabel = res.targetDimension === 'nether' ? '下界对应坐标' : '主世界对应坐标';

  $('#nether-result').innerHTML = `
    <div><strong>${targetLabel}：</strong><span class="verdigris-text">X ${res.output.x} / Y ${res.output.y} / Z ${res.output.z}</span></div>
    <div>所在区块 Chunk：<code>(${res.chunk.x}, ${res.chunk.z})</code> · 区域文件 <code>${escapeHtml(res.regionFile)}</code></div>
    <div style="color:var(--text-muted);margin-top:4px;">${escapeHtml(res.portalLinkTip)}</div>
  `;
}

function renderAnvilTool() {
  const tags = $('#ench-tags');
  tags.innerHTML = '';
  state.anvilEnchants.forEach((e, idx) => {
    const span = document.createElement('span');
    span.className = 'ench-tag';
    span.innerHTML = `${escapeHtml(e.name)} (${e.cost}) <button title="移除">×</button>`;
    span.querySelector('button').addEventListener('click', () => {
      state.anvilEnchants.splice(idx, 1);
      renderAnvilTool();
    });
    tags.appendChild(span);
  });

  const res = optimizeAnvilOrder('下界合金剑', state.anvilEnchants);
  const statusBadge = res.tooExpensive
    ? '<span style="display:inline-block;padding:1px 7px;border:1px solid var(--line-strong);border-radius:4px;background:var(--glass-slot-hover);color:var(--text-main);font-weight:700;text-decoration:underline;text-underline-offset:2px;">触发「过于昂贵（超过 39 级）」</span>'
    : `<span style="color:var(--text-main);font-weight:700;">安全可行（最高单步 ${res.maxStepCost} 级）</span>`;

  const stepsHtml = res.steps.length
    ? res.steps.map((s) => `<div>${s.step}. <b>${escapeHtml(s.left)}</b> + <b>${escapeHtml(s.right)}</b> = <span class="verdigris-text">${s.cost} 级</span></div>`).join('')
    : '<div style="color:var(--text-dim);">请至少添加 1 本附魔书</div>';

  $('#anvil-result').innerHTML = `
    <div>${statusBadge}</div>
    <div>最优总耗费：<b>${res.totalLevels} 级</b>（线性顺序需 ${res.linearTotalLevels} 级，节省 <b class="verdigris-text">${res.savedLevels} 级</b>）</div>
    <div style="margin-top:6px;border-top:1px solid var(--line);padding-top:6px;">${stepsHtml}</div>
  `;
}

// --- Backend Sync, Import & Export ---
async function importLitematicFile(file) {
  if (!file) return;
  try {
    toast(`正在解析投影「${file.name}」...`);
    const buf = await file.arrayBuffer();
    const res = await fetch('/api/import/litematic', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name),
      },
      body: buf,
    });
    const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || !json.ok) throw new Error(json.error || '投影解析失败');

    loadProjection(json.data, file.name);
  } catch (err) {
    toast(`导入投影失败：${err.message}`);
  }
}

function loadProjection(decoded, filename) {
  cancelAutoFluid();
  state.currentBlueprintId = null;
  state.replaceSourceBlock = null;
  state.inspectedEntityIndex = -1;
  state.inspectedTileKey = null;
  $('#bp-name-input').value = decoded.name || filename.replace(/\.[^.]+$/, '');
  const importedEntities = Array.isArray(decoded.entities) ? decoded.entities : [];
  const importedTiles = Array.isArray(decoded.tileEntities) ? decoded.tileEntities : [];
  engine.setVoxels(decoded.voxels || [], {
    fitCamera: true,
    resetHistory: true,
    entities: importedEntities,
    tileEntities: importedTiles,
  });
  syncSandboxInputs(engine.ensureSandboxFitsBounds());
  clearAllHighlights();
  syncSliceRangeFromBounds();
  markDirty();
  renderBlueprintList();
  renderSceneExtras();
  switchRightTab('replacer');
  const entCount = importedEntities.length;
  const teCount = importedTiles.filter((te) => te.items?.length || te.signText?.length || te.command).length;
  const extraParts = [];
  if (entCount > 0) extraParts.push(`${entCount} 实体`);
  if (teCount > 0) extraParts.push(`${teCount} 含物品容器/告示牌`);
  const extraTip = extraParts.length ? ` · 已加载 ${extraParts.join('、')}` : '';
  toast(`导入成功「${decoded.name}」：${decoded.voxels.length} 块（${decoded.regionCount} 个区域）${extraTip}`);
}

async function refreshProjections() {
  const list = $('#projection-list');
  try {
    const files = await apiJson('/api/projections');
    clearThumbnails(list);
    list.replaceChildren();
    if (!files.length) list.textContent = '导出的 .litematic 将显示在这里';
    for (const name of files) {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.className = 'bp-item';
      button.title = '载入投影 · ' + name;
      const label = document.createElement('span');
      label.style.cssText = 'overflow:hidden;text-overflow:ellipsis';
      label.textContent = name;
      const url = '/api/projections/' + encodeURIComponent(name);
      button.append(thumbnail(url, apiJson), label);
      button.onclick = async () => {
        if (state.dirty && !confirm('当前蓝图有未保存的修改，仍要载入投影吗？')) return;
        try {
          loadProjection(await apiJson(url), name);
        } catch (err) { toast('载入失败：' + err.message); }
      };
      row.append(button);
      list.append(row);
    }
  } catch (err) { list.textContent = '读取蓝图库失败：' + err.message; }
}

async function refreshBlueprintList() {
  try {
    state.blueprints = await apiJson('/api/blueprints');
    renderBlueprintList();
  } catch (err) {
    toast(`蓝图库加载提示：${err.message}`);
  }
}

async function loadBlueprintById(id) {
  if (state.dirty && (engine?.getVoxels?.() || []).length > 0) {
    const ok = window.confirm('当前蓝图有未保存的修改，切换将丢失这些改动，确定继续吗？');
    if (!ok) return;
  }
  try {
    const bp = await apiJson(`/api/blueprints/${encodeURIComponent(id)}`);
    cancelAutoFluid();
    state.currentBlueprintId = bp.id;
    state.replaceSourceBlock = null;
    state.inspectedEntityIndex = -1;
    state.inspectedTileKey = null;
    $('#bp-name-input').value = bp.name;
    if (bp.sandbox) {
      syncSandboxInputs(engine.setSandboxSize(bp.sandbox, { fitCamera: false }));
    }
    engine.setVoxels(bp.voxels || [], {
      fitCamera: true,
      resetHistory: true,
      entities: Array.isArray(bp.entities) ? bp.entities : [],
      tileEntities: Array.isArray(bp.tileEntities) ? bp.tileEntities : [],
    });
    if (!bp.sandbox) {
      syncSandboxInputs(engine.ensureSandboxFitsBounds());
    }
    clearAllHighlights();
    syncSliceRangeFromBounds();
    resetDiagnosticsPanel();
    clearDirty();
    renderBlueprintList();
    renderSceneExtras();
    toast(`已加载蓝图「${bp.name}」`);
  } catch (err) {
    toast(`加载蓝图失败：${err.message}`);
  }
}

async function saveCurrentBlueprint() {
  const name = $('#bp-name-input').value.trim() || '未命名建筑';
  const voxels = engine.getVoxels();
  const entities = engine.getEntities();
  const tileEntities = engine.getTileEntities();
  const sandbox = { ...engine.sandbox };
  const payload = {
    name,
    sandbox,
    voxels,
    ...(entities.length ? { entities } : { entities: [] }),
    ...(tileEntities.length ? { tileEntities } : { tileEntities: [] }),
  };
  try {
    if (state.currentBlueprintId) {
      await apiJson(`/api/blueprints/${encodeURIComponent(state.currentBlueprintId)}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      toast(`已更新保存蓝图「${name}」`);
    } else {
      const created = await apiJson('/api/blueprints', {
        method: 'POST',
        body: JSON.stringify({ ...payload, author: 'Player', description: '由方块工坊创作/修改' }),
      });
      state.currentBlueprintId = created.id;
      toast(`已保存新蓝图「${created.name}」`);
    }
    clearDirty();
    await refreshBlueprintList();
  } catch (err) {
    toast(`保存失败：${err.message}`);
  }
}

async function exportLitematicFile(event) {
  const archive = !event?.shiftKey;
  const name = $('#bp-name-input').value.trim() || '方块工坊建筑';
  const voxels = engine.getVoxels();
  const entities = engine.getEntities();
  const tileEntities = engine.getTileEntities();
  if (!voxels.length && !entities.length) {
    toast('当前画布为空，请先放置方块、实体或导入投影');
    return;
  }
  try {
    const res = await fetch('/api/export/litematic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        archive,
        name,
        author: '方块工坊',
        description: `共 ${voxels.length} 个方块、${entities.length} 个实体、${tileEntities.length} 个容器/方块实体`,
        voxels,
        entities,
        tileEntities,
        blockMap: buildBlockMcIdMap(),
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(err.error || '导出失败');
    }
    if (archive) {
      const {data} = await res.json();
      toast('投影已保存到 蓝图库/' + data.filename);
      await refreshProjections();
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name.replace(/[\\/:*?"<>|]/g, '_')}.litematic`;
    a.click();
    URL.revokeObjectURL(url);
    const extra = entities.length || tileEntities.length ? ` · 含 ${entities.length} 实体 / ${tileEntities.length} 方块实体` : '';
    toast(`已导出 .litematic 投影文件（${(blob.size / 1024).toFixed(1)} KB${extra}）`);
  } catch (err) {
    toast(`导出 .litematic 失败：${err.message}`);
  }
}

async function openMcfunctionModal() {
  const voxels = engine.getVoxels();
  const entities = engine.getEntities();
  if (!voxels.length && !entities.length) {
    toast('当前画布为空，请先放置方块或导入投影');
    return;
  }
  $('#mcfunc-modal').hidden = false;
  await generateMcfunctionPreview();
}

async function generateMcfunctionPreview() {
  const name = $('#bp-name-input').value.trim() || 'fangkuai_build';
  const voxels = engine.getVoxels();
  const entities = engine.getEntities();
  const tileEntities = engine.getTileEntities();
  const optimizeFill = $('#chk-optimize-fill').checked;
  try {
    const data = await apiJson('/api/export/mcfunction', {
      method: 'POST',
      body: JSON.stringify({ name, voxels, entities, tileEntities, optimizeFill, blockMap: buildBlockMcIdMap() }),
    });
    state.lastMcfunction = data;
    const savedPct = Math.round((data.compressionRatio ?? 0) * 100);
    const extraInfo = entities.length || tileEntities.length
      ? ` · 含 ${entities.length} 实体 summon / ${tileEntities.length} 容器 data merge`
      : '';
    $('#mcfunc-stats').textContent = `原始 ${data.originalBlockCount} 方块 → 生成 ${data.commandCount} 条指令（3D 贪心合并节省 ${Math.max(0, savedPct)}%${extraInfo}）`;
    $('#mcfunc-output').value = data.content;
  } catch (err) {
    toast(`生成指令失败：${err.message}`);
  }
}

function bindEvents() {
  const wireTabs = (barSel, panePrefix) => {
    document.querySelectorAll(`${barSel} .tab-btn`).forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll(`${barSel} .tab-btn`).forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const parent = btn.closest('.sidebar');
        parent.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
        if (btn.dataset.tab === 'library') refreshProjections();
        parent.querySelector(`#${panePrefix}${btn.dataset.tab}`)?.classList.add('active');
      });
    });
  };
  wireTabs('#left-tabs', 'pane-');
  wireTabs('#right-tabs', 'pane-');

  // Resource Pack / JAR modal
  $('#btn-assets-modal').addEventListener('click', () => { renderAssetsModalList(); $('#assets-modal').hidden = false; });
  $('#btn-close-assets').addEventListener('click', () => { $('#assets-modal').hidden = true; });
  $('#assets-modal').addEventListener('click', (e) => { if (e.target === $('#assets-modal')) $('#assets-modal').hidden = true; });
  async function uploadCustomPackFile(file) {
    if (!file || state.switchingAssets) return;
    state.switchingAssets = true;
    try {
      toast(`正在加载材质包「${file.name}」...`);
      const buf = await file.arrayBuffer();
      const res = await fetch('/api/assets/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) },
        body: buf,
      });
      const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
      if (!res.ok || !json.ok) throw new Error(json.error || '加载失败');
      $('#assets-modal').hidden = true;
      await refreshAfterAssetChange(`已导入材质源「${file.name}」（仅对当前场景显示的方块状态应用材质）`);
    } catch (err) {
      toast(`材质包加载失败：${err.message}`);
    } finally {
      state.switchingAssets = false;
    }
  }

  $('#btn-clear-overlay')?.addEventListener('click', async () => {
    if (state.switchingAssets) return;
    state.switchingAssets = true;
    try {
      await apiJson('/api/assets/select', { method: 'POST', body: JSON.stringify({ clearOverlay: true }) });
      await refreshAfterAssetChange('已卸载世界材质包，恢复纯原版材质');
    } catch (err) {
      toast(`恢复原版失败：${err.message}`);
    } finally {
      state.switchingAssets = false;
    }
  });

  $('#btn-upload-pack').addEventListener('click', () => $('#pack-file-input').click());
  $('#pack-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await uploadCustomPackFile(file);
    e.target.value = '';
  });

  $('#btn-refresh-assets')?.addEventListener('click', async () => {
    if (state.switchingAssets) return;
    state.switchingAssets = true;
    try {
      await apiJson('/api/assets/refresh', { method: 'POST' });
      await refreshAfterAssetChange('已重新扫描本机与便携材质目录');
    } catch (err) {
      toast(`重新检测材质源失败：${err.message}`);
    } finally {
      state.switchingAssets = false;
    }
  });

  // Import .litematic button + Drag & Drop
  $('#btn-import-litematic').addEventListener('click', () => $('#litematic-file-input').click());
  $('#litematic-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await importLitematicFile(file);
    e.target.value = '';
  });

  const dropzone = $('#viewport-dropzone');
  const overlay = $('#drop-overlay');
  let dragDepth = 0;
  dropzone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    overlay.hidden = false;
  });
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); });
  dropzone.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) overlay.hidden = true;
  });
  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (file.type?.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/.test(lower)) {
      await openPixelStudioWithFile(file);
    } else if (/\.(jar|zip)$/.test(lower)) {
      await uploadCustomPackFile(file);
    } else if (lower.endsWith('.litematic')) {
      await importLitematicFile(file);
    } else {
      toast('支持拖入 .litematic 投影、图片（PNG/JPG/WebP）或材质包（.jar/.zip）');
    }
  });

  // Replacer controls
  $('#btn-clear-highlight').addEventListener('click', clearAllHighlights);
  $('#hud-highlight-pill').addEventListener('click', clearAllHighlights);
  $('#btn-recolor-highlights').addEventListener('click', recolorAllHighlights);
  const palette = $('#highlight-palette');
  for (const preset of HIGHLIGHT_PRESETS.slice(0, 10)) {
    const button = document.createElement('button');
    button.className = 'hl-preset';
    button.value = normalizeHexColor(preset);
    button.title = '使用高亮色 ' + button.value;
    button.setAttribute('aria-label', button.title);
    button.style.setProperty('--hl-color', button.value);
    button.onclick = () => setHighlightColor(palette.dataset.highlight, button.value);
    palette.insertBefore(button, palette.lastElementChild);
  }
  palette.querySelector('input').oninput = (event) => setHighlightColor(palette.dataset.highlight, event.target.value);
  $('#rep-mode-redstone').addEventListener('click', () => {
    state.replaceMode = 'redstone';
    $('#rep-mode-redstone').classList.add('active');
    $('#rep-mode-aesthetic').classList.remove('active');
    renderReplacerPanel();
  });
  $('#rep-mode-aesthetic').addEventListener('click', () => {
    state.replaceMode = 'aesthetic';
    $('#rep-mode-aesthetic').classList.add('active');
    $('#rep-mode-redstone').classList.remove('active');
    renderReplacerPanel();
  });
  let manualSearchTimer = null;
  $('#rep-manual-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    clearTimeout(manualSearchTimer);
    manualSearchTimer = setTimeout(() => renderManualReplaceSelect(val), 120);
  });
  $('#btn-rep-manual-go').addEventListener('click', () => {
    if (!state.replaceSourceBlock) return;
    const targetId = $('#rep-manual-select').value;
    if (!targetId || targetId === state.replaceSourceBlock) {
      toast('请选择一个不同的目标方块');
      return;
    }
    performBatchReplace(state.replaceSourceBlock, targetId, true);
  });

  // Build tools
  document.querySelectorAll('#tool-grid .tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => setActiveTool(btn.dataset.tool));
  });
  $('#chk-mirror-x').addEventListener('change', (e) => { engine.setMirror({ x: e.target.checked }); updateMirrorBadge(); });
  $('#chk-mirror-z').addEventListener('change', (e) => { engine.setMirror({ z: e.target.checked }); updateMirrorBadge(); });
  $('#btn-clear-canvas').addEventListener('click', () => {
    const count = engine.getVoxels().length;
    if (count >= 200) {
      const ok = window.confirm(`当前画布有 ${count} 个方块，清空后需按 Ctrl+Z 才能撤销，确定清空吗？`);
      if (!ok) return;
    }
    cancelAutoFluid();
    const removed = engine.clearVoxelsUndoable();
    state.inspectedEntityIndex = -1;
    state.inspectedTileKey = null;
    // Detach currentBlueprintId so clicking "保存" never accidentally overwrites a saved blueprint with empty canvas!
    state.currentBlueprintId = null;
    state.replaceSourceBlock = null;
    $('#bp-name-input').value = '新建建筑蓝图';
    clearAllHighlights();
    resetDiagnosticsPanel();
    renderBlueprintList();
    renderSceneExtras();
    toast(removed ? `已清空 3D 画布（${removed} 块，Ctrl+Z 可撤销）` : '已清空 3D 画布（Ctrl+Z 可撤销）');
  });

  $('#layer-slice').addEventListener('input', (e) => {
    const y = Number(e.target.value);
    engine.setMaxLayerY(y);
    $('#slice-label').textContent = `仅显示 0 ~ ${y} 层`;
  });
  $('#btn-slice-all').addEventListener('click', () => {
    engine.setMaxLayerY(null);
    const maxY = Math.max(0, engine.getBounds().maxY);
    $('#layer-slice').value = String(maxY);
    $('#slice-label').textContent = `全部 (0~${maxY}层)`;
  });

  let catalogSearchTimer = null;
  $('#block-search').addEventListener('input', (e) => {
    state.blockSearch = e.target.value;
    clearTimeout(catalogSearchTimer);
    catalogSearchTimer = setTimeout(renderBlockPalette, 90);
  });
  $('#block-grid')?.addEventListener('scroll', (e) => {
    const el = e.currentTarget;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
      appendCatalogBatch();
    }
  });
  $('#block-cat-select')?.addEventListener('change', (e) => {
    state.activeCategory = e.target.value || 'all';
    renderBlockPalette();
  });
  document.querySelectorAll('[data-cam-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.camView;
      if (v === 'front') engine.animateCameraTo({ yaw: 0, pitch: 0.08 }, 420);
      else if (v === 'top') engine.animateCameraTo({ yaw: 0, pitch: 1.42 }, 420);
      else engine.animateCameraTo({ yaw: Math.PI * 0.24, pitch: 0.46 }, 420);
    });
  });
  // Schematic Spatial Transform & Repair Workbench (syncs voxels + entities + tileEntities!)
  const currentSchematic = () => ({
    voxels: engine.getVoxels(),
    entities: engine.getEntities(),
    tileEntities: engine.getTileEntities(),
  });
  $('#btn-op-rot-cw')?.addEventListener('click', () => {
    const s = currentSchematic();
    if (!s.voxels.length && !s.entities.length) return toast('当前画布为空');
    applySpatialOp(transformSchematicRotate(s, 1), '已顺时针旋转 90° 并同步方块、实体与容器朝向');
  });
  $('#btn-op-rot-ccw')?.addEventListener('click', () => {
    const s = currentSchematic();
    if (!s.voxels.length && !s.entities.length) return toast('当前画布为空');
    applySpatialOp(transformSchematicRotate(s, 3), '已逆时针旋转 90° 并同步方块、实体与容器朝向');
  });
  $('#btn-op-rot-180')?.addEventListener('click', () => {
    const s = currentSchematic();
    if (!s.voxels.length && !s.entities.length) return toast('当前画布为空');
    applySpatialOp(transformSchematicRotate(s, 2), '已水平旋转 180° 并同步方块、实体与容器朝向');
  });
  $('#btn-op-mirror-x')?.addEventListener('click', () => {
    const s = currentSchematic();
    if (!s.voxels.length && !s.entities.length) return toast('当前画布为空');
    applySpatialOp(transformSchematicMirror(s, 'x'), '已完成东西（X 轴）镜像并同步方块、实体与容器');
  });
  $('#btn-op-mirror-z')?.addEventListener('click', () => {
    const s = currentSchematic();
    if (!s.voxels.length && !s.entities.length) return toast('当前画布为空');
    applySpatialOp(transformSchematicMirror(s, 'z'), '已完成南北（Z 轴）镜像并同步方块、实体与容器');
  });
  $('#btn-op-sync-slice')?.addEventListener('click', () => {
    const b = engine.getBounds();
    $('#op-slice-min').value = String(b.minY);
    $('#op-slice-max').value = String(engine.maxLayerY !== null ? engine.maxLayerY : b.maxY);
    toast(`已填入当前切片区间：Y ${$('#op-slice-min').value} ~ ${$('#op-slice-max').value}`);
  });
  const runSlice = (mode) => {
    const s = currentSchematic();
    if (!s.voxels.length && !s.entities.length) return toast('当前画布为空');
    const a = Number($('#op-slice-min').value);
    const b = Number($('#op-slice-max').value);
    const minY = Math.min(Number.isFinite(a) ? a : 0, Number.isFinite(b) ? b : 0);
    const maxY = Math.max(Number.isFinite(a) ? a : 0, Number.isFinite(b) ? b : 0);
    const res = transformSchematicSliceByY(s, { minY, maxY, mode });
    applySpatialOp(res, mode === 'keep' ? `已保留 Y=${minY}~${maxY}（裁去 ${res.removedCount} 块）` : `已切除 Y=${minY}~${maxY}（移除 ${res.removedCount} 块）`);
  };
  $('#btn-op-slice-keep')?.addEventListener('click', () => runSlice('keep'));
  $('#btn-op-slice-remove')?.addEventListener('click', () => runSlice('remove'));
  $('#btn-op-align')?.addEventListener('click', () => {
    const s = currentSchematic();
    if (!s.voxels.length && !s.entities.length) return toast('当前画布为空');
    const res = transformSchematicAlignToOrigin(s);
    applySpatialOp(res, '已贴地居中归零（最低层 Y=0，同步实体与容器）');
    engine.fitCameraToBounds({ animate: true });
  });

  // Fluid Simulation controls
  $('#chk-auto-fluid')?.addEventListener('change', (e) => {
    state.autoFluid = Boolean(e.target.checked);
    toast(state.autoFluid ? '已开启实时水流模拟：放置水源或破坏挡水块时自动流动' : '已关闭实时水流模拟（仍可手动点击「模拟」）');
  });
  $('#btn-sim-fluid')?.addEventListener('click', () => runFluidSimulation({ silent: false, recordUndo: true }));
  $('#btn-clear-fluid')?.addEventListener('click', () => {
    const v = engine.getVoxels();
    if (!v.length) return toast('当前画布为空');
    const res = clearFlowingFluids(v);
    if (!res.removedCount) return toast('当前画布没有衍生流动水');
    state.simulatingFluid = true;
    try {
      engine.applyReplacedVoxels(res.voxels);
    } finally {
      state.simulatingFluid = false;
    }
    markDirty();
    scheduleRealAssetsSync();
    toast(`已清理 ${res.removedCount} 格衍生流动水，保留所有水源与含水方块（Ctrl+Z 可撤销）`);
  });
  $('#btn-op-strip')?.addEventListener('click', () => {
    const v = engine.getVoxels();
    if (!v.length) return toast('当前画布为空');
    const res = stripUtilityBlocks(v);
    if (!res.removedCount) return toast('未检测到脚手架、屏障或结构空位等辅助块');
    applySpatialOp(res.voxels, `已清理 ${res.removedCount} 个施工辅助方块`);
  });
  $('#btn-op-hollow')?.addEventListener('click', () => {
    const v = engine.getVoxels();
    if (!v.length) return toast('当前画布为空');
    const res = hollowOutVoxels(v);
    if (!res.removedCount) return toast('当前建筑已无可安全掏空的不可见实心内部块');
    applySpatialOp(res.voxels, `智能掏空完成，节省 ${res.removedCount} 块建筑材料`);
  });
  $('#btn-op-diagnose')?.addEventListener('click', () => {
    state.diagActive = true;
    renderDiagnostics();
    toast('已完成红石与生存施工体检');
  });

  // Custom Sandbox Size controls
  const applySandboxFromInputs = (fit = true) => {
    const sb = engine.setSandboxSize({
      x: Number($('#sb-x').value),
      y: Number($('#sb-y').value),
      z: Number($('#sb-z').value),
    }, { fitCamera: fit });
    syncSandboxInputs(sb);
    toast(`已调整沙盘尺寸为 ${sb.x} × ${sb.y} × ${sb.z}`);
  };
  $('#btn-apply-sandbox').addEventListener('click', () => applySandboxFromInputs(true));
  document.querySelectorAll('.sb-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [x, y, z] = btn.dataset.sb.split(',').map(Number);
      const sb = engine.setSandboxSize({ x, y, z }, { fitCamera: true });
      syncSandboxInputs(sb);
      toast(`已切换沙盘尺寸：${sb.x} × ${sb.y} × ${sb.z}`);
    });
  });

  // High-Fidelity Pixel Studio Modal controls
  $('#btn-upload-img').addEventListener('click', () => $('#px-file-input').click());
  $('#btn-px-reselect').addEventListener('click', () => $('#px-file-input').click());
  $('#btn-open-px-studio').addEventListener('click', () => {
    if (state.pixelSource) { $('#pixel-modal').hidden = false; renderPixelStudioPreview(); }
  });
  $('#btn-close-pixel').addEventListener('click', () => { cancelPixelPreview(); $('#pixel-modal').hidden = true; });
  $('#pixel-modal').addEventListener('click', (e) => { if (e.target === $('#pixel-modal')) { cancelPixelPreview(); $('#pixel-modal').hidden = true; } });

  $('#px-file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await openPixelStudioWithFile(file);
    e.target.value = '';
  });

  mountShowcase(engine, toast);
  paletteUI = mountPalette($('#px-range'), renderPixelStudioPreview);
  $('#map-size').onchange = e => {
    if (!e.target.value) return;
    const [w,h] = e.target.value.split('x');
    $('#px-w').value = w;
    $('#px-h').value = h;
    $('#px-d').value = 1;
    $('#px-orient').value = 'horizontal';
    pixelAxis = 'w';
    $('#px-lock-ratio').checked = false;
    renderPixelStudioPreview();
  };
  $('#map-save').onclick = async () => {
    if (savingMaps) return;
    savingMaps = true;
    $('#map-save').disabled = true;
    let count = 0;
    const base = state.pixelSource.name.slice(0,30);
    try {
      for (const {label,voxels} of mapTiles) {
        if (!voxels.length) continue;
        const body = JSON.stringify({name:base+' · '+label,voxels,sandbox:{x:128,y:8,z:128}});
        await apiJson('/api/blueprints',{method:'POST',body});
        count++;
      }
      toast('已保存 '+count+' 张地图画，空白分图已跳过');
    } catch (err) { toast('已保存 '+count+' 张，后续保存失败：'+err.message); }
    finally {
      savingMaps = false;
      $('#map-save').disabled = !state.lastPixelResult?.totalBlocks;
      await refreshBlueprintList();
    }
  };
  const schedulePxPreview = () => renderPixelStudioPreview();

  for (const axis of ['w', 'h']) {
    const field = $('#px-' + axis);
    field.addEventListener('input', () => {
      syncPixelSize(axis);
      schedulePxPreview();
    });
    field.addEventListener('change', () => {
      if (field.validity.valid && field.value !== '') return;
      const before = field.value;
      syncPixelSize(axis, true);
      if (field.value !== before) schedulePxPreview();
    });
  }
  $('#px-lock-ratio').addEventListener('change', e => {
    if (e.target.checked) {
      syncPixelSize(pixelAxis, true);
      schedulePxPreview();
    }
  });
  for (const id of ['#px-d', '#px-orient', '#px-depth-mode', '#px-palette-group', '#px-dither-strength', '#px-sharpen']) {
    $(id).addEventListener('input', schedulePxPreview);
    $(id).addEventListener('change', schedulePxPreview);
  }
  document.querySelectorAll('.px-size-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const w = Number(btn.dataset.w) || 64;
      $('#px-w').value = String(w);
      syncPixelSize('w', true);
      renderPixelStudioPreview();
    });
  });

  $('#btn-px-apply').addEventListener('click', async () => {
    if (pxFit) return pxFit(true);
    if (!state.lastPixelResult) return renderPixelStudioPreview();
    if (!state.pixelSource) {
      toast('请先选择一张图片');
      return;
    }
    if (!state.lastPixelResult || !state.lastPixelResult.voxels.length) {
      toast('图片完全透明或无有效像素，没有可转换的方块');
      return;
    }
    if (state.dirty && !window.confirm('当前画布有未保存修改，仍要导入并覆盖吗？')) return;
    const apply = $('#btn-px-apply');
    apply.disabled = true;
    apply.textContent = '正在构建 3D 沙盘…';
    const modal = $('#pixel-modal');
    modal.inert = true;
    try {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (modal.hidden) return;
      cancelAutoFluid();
      const part = mapTiles[$('#map-tile').value];
      const r = part ? {...state.lastPixelResult,width:128,height:128,voxels:part.voxels,totalBlocks:part.voxels.length,uniqueBlocks:new Set(part.voxels.map(v=>v.block)).size} : state.lastPixelResult;
      state.currentBlueprintId = null;
      state.replaceSourceBlock = null;
      state.inspectedEntityIndex = -1;
      state.inspectedTileKey = null;
      $('#bp-name-input').value = `像素画-${(state.pixelSource?.name || '作品').slice(0, 14)}` + (part ? ' · '+part.label : '');
      engine.setVoxels(r.voxels, { fitCamera: true, resetHistory: true, entities: [], tileEntities: [] });
      syncSandboxInputs(engine.ensureSandboxFitsBounds());
      clearAllHighlights();
      syncSliceRangeFromBounds();
      markDirty();
      renderBlueprintList();
      renderSceneExtras();
      cancelPixelPreview(); $('#pixel-modal').hidden = true;
      toast(`已导入 3D 沙盘：${r.width}×${r.height}×${r.depth}（共 ${r.totalBlocks} 块，${r.uniqueBlocks} 种原版方块）`);
    } catch (error) {
      $('#px-out-stats').textContent = '导入失败：' + error.message;
      toast('导入失败：' + error.message);
    } finally {
      modal.inert = false;
      apply.disabled = false;
      apply.textContent = '确认并导入 3D 沙盘';
    }
  });

  $('#btn-undo').addEventListener('click', () => { if (!performUnifiedUndo()) toast('没有可撤销的操作'); });
  $('#btn-redo').addEventListener('click', () => { if (!performUnifiedRedo()) toast('没有可重做的操作'); });
  $('#btn-night').addEventListener('click', (e) => {
    const next = !engine.nightMode;
    engine.setNightMode(next);
    document.body.classList.toggle('night-theme', next);
    e.currentTarget.classList.toggle('active', next);
  });
  $('#btn-rotate').addEventListener('click', (e) => {
    const next = !engine.autoRotate;
    engine.setAutoRotate(next);
    e.currentTarget.classList.toggle('active', next);
  });
  $('#btn-fit').addEventListener('click', () => engine.fitCameraToBounds({ animate: true }));
  $('#btn-save-bp').addEventListener('click', saveCurrentBlueprint);
  $('#btn-export-litematic').addEventListener('click', exportLitematicFile);
  $('#btn-export-mcfunc').addEventListener('click', openMcfunctionModal);

  $('#btn-new-bp').addEventListener('click', () => {
    const panel = $('#new-bp-panel');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      $('#new-bp-x').value = String(engine.sandbox.x);
      $('#new-bp-y').value = String(engine.sandbox.y);
      $('#new-bp-z').value = String(engine.sandbox.z);
      $('#new-bp-name').focus();
      $('#new-bp-name').select();
    }
  });
  $('#btn-cancel-new-bp')?.addEventListener('click', () => { $('#new-bp-panel').hidden = true; });
  document.querySelectorAll('.new-bp-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [x, y, z] = btn.dataset.size.split(',').map(Number);
      $('#new-bp-x').value = String(x);
      $('#new-bp-y').value = String(y);
      $('#new-bp-z').value = String(z);
    });
  });
  $('#btn-create-custom-bp')?.addEventListener('click', createCustomBlueprint);

  $('#btn-copy-md').addEventListener('click', async () => {
    if (!state.lastMaterialList) return;
    let md = formatMaterialMarkdown(state.lastMaterialList, $('#bp-name-input').value.trim() || '我的世界建筑');
    const extraMat = computeEntityAndContainerMaterials(engine.getEntities(), engine.getTileEntities());
    if (extraMat.entityItems.length > 0) {
      md += '\n### 实体清单\n| 实体 | ID | 数量 |\n| --- | --- | ---: |\n';
      md += extraMat.entityItems.map((e) => `| ${e.name} | \`minecraft:${e.id}\` | ${e.count} |`).join('\n') + '\n';
    }
    if (extraMat.storedItems.length > 0) {
      md += '\n### 容器与矿车预装物品\n| 物品 | ID | 数量 |\n| --- | --- | ---: |\n';
      md += extraMat.storedItems.map((s) => `| ${s.name} | \`minecraft:${s.id}\` | ${s.count} |`).join('\n') + '\n';
    }
    try { await navigator.clipboard.writeText(md); toast('已复制 Markdown 备料清单（含实体与容器物品）到剪贴板'); }
    catch { toast('复制失败，请检查剪贴板权限'); }
  });

  for (const id of ['#nether-from', '#coord-x', '#coord-y', '#coord-z']) {
    $(id).addEventListener('input', renderNetherTool);
    $(id).addEventListener('change', renderNetherTool);
  }
  $('#btn-ench-add').addEventListener('click', () => {
    const name = $('#ench-name').value.trim();
    const cost = Math.max(1, Math.min(30, Number($('#ench-cost').value) || 2));
    if (!name) return;
    state.anvilEnchants.push({ name, cost });
    $('#ench-name').value = '';
    renderAnvilTool();
  });
  $('#btn-anvil-sword').addEventListener('click', () => {
    state.anvilEnchants = [
      { name: '锋利 V', cost: 5 },
      { name: '抢夺 III', cost: 6 },
      { name: '耐久 III', cost: 3 },
      { name: '经验修补', cost: 2 },
      { name: '火焰附加 II', cost: 4 },
      { name: '横扫之刃 III', cost: 6 },
      { name: '击退 II', cost: 2 },
    ];
    renderAnvilTool();
    toast('已载入满附魔神剑 7 附魔配置');
  });

  $('#btn-close-mcfunc').addEventListener('click', () => { $('#mcfunc-modal').hidden = true; });
  $('#mcfunc-modal').addEventListener('click', (e) => { if (e.target === $('#mcfunc-modal')) $('#mcfunc-modal').hidden = true; });
  $('#btn-regen-mcfunc').addEventListener('click', generateMcfunctionPreview);
  $('#chk-optimize-fill').addEventListener('change', generateMcfunctionPreview);
  $('#btn-copy-mcfunc').addEventListener('click', async () => {
    if (!state.lastMcfunction) return;
    try { await navigator.clipboard.writeText(state.lastMcfunction.content); toast('已复制全部指令到剪贴板'); }
    catch { toast('复制失败'); }
  });
  $('#btn-dl-mcfunc').addEventListener('click', () => {
    if (!state.lastMcfunction) return;
    const blob = new Blob([state.lastMcfunction.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = state.lastMcfunction.filename || 'build.mcfunction';
    a.click();
    URL.revokeObjectURL(url);
    toast(`已下载 ${a.download}`);
  });

  window.addEventListener('keydown', (e) => {
    const openModals = ['#mcfunc-modal', '#pixel-modal', '#assets-modal'].filter((sel) => !$(sel)?.hidden);
    if (e.key === 'Escape') {
      if (openModals.includes('#pixel-modal')) cancelPixelPreview();
      for (const sel of openModals) $(sel).hidden = true;
      if (state.highlights.size) clearAllHighlights();
      return;
    }
    if (openModals.length) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); performUnifiedUndo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); performUnifiedRedo(); }
    else if (e.key === '1') setActiveTool('place');
    else if (e.key === '2') setActiveTool('break');
    else if (e.key === '3') setActiveTool('paint');
    else if (e.key === '4') setActiveTool('pick');
  });
}

function setActiveTool(tool) {
  engine.setTool(tool);
  document.querySelectorAll('#tool-grid .tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
}

function updateMirrorBadge() {
  const badge = $('#hud-mirror-badge');
  const active = engine.mirrorX || engine.mirrorZ;
  badge.hidden = !active;
  if (active) {
    const axes = [engine.mirrorX ? 'X' : '', engine.mirrorZ ? 'Z' : ''].filter(Boolean).join('+');
    badge.textContent = `镜像对称 (${axes} 轴)`;
  }
}

let autoFluidTimer = null;
function scheduleAutoFluidCheck(voxels) {
  if (!state.autoFluid || state.simulatingFluid) return;
  if (!voxels.some((v) => isFluidBlock(v.block) || isWaterlogged(v))) return;
  clearTimeout(autoFluidTimer);
  autoFluidTimer = setTimeout(() => {
    autoFluidTimer = null;
    if (state.autoFluid && !state.simulatingFluid) {
      runFluidSimulation({ silent: true, recordUndo: true, mergeWithLast: true });
    }
  }, 80);
}

async function bootstrap() {
  bindThemePicker();
  engine = new VoxelWorldEngine($('#mc-canvas'), BLOCKS, {
    onChange: (voxels, meta = {}) => {
      updateStatsAndMaterials(voxels);
      if (engine && engine.undoStack.length > 0 && !state.simulatingFluid && !meta.fromHistory && !meta.merged) {
        scheduleAutoFluidCheck(voxels);
      }
    },
    onPickBlock: (id, hit) => {
      if (hit?.tileEntity && (hit.tileEntity.items?.length || hit.tileEntity.signText?.length || hit.tileEntity.command)) {
        inspectTileEntity(hit.tileEntity, { focus: false });
      }
      selectBlock(id);
      const info = resolveBlockInfo(id);
      toast(`已吸取方块：${info.name}`);
    },
    onInspectBlock: (hit) => {
      if (hit?.tileEntity) inspectTileEntity(hit.tileEntity, { focus: false });
    },
    onSelectEntity: (idx, ent) => {
      inspectEntity(idx, { focus: false });
      toast(`已选中实体：${ent?.customName || resolveEntityInfo(ent?.id).name}`);
    },
    onPlaceEntity: (hit, entityType) => {
      const info = resolveEntityInfo(entityType);
      const isRail = hit?.block && /rail/.test(hit.block);
      const basePos = isRail && hit.hit ? hit.hit : (hit.place || hit.hit);
      if (!basePos) return;
      cancelAutoFluid();
      // Align placed entity facing toward the camera under MC yaw convention (0=+Z, 90=-X, 180=-Z, -90=+X)
      const yawDeg = Math.round(((-engine.camera.yaw * 180) / Math.PI) / 90) * 90;
      const yOffset = info.yOffset ?? (entityType.includes('minecart') ? 0.0625 : 0);
      const ent = createEntity(entityType, {
        x: basePos[0] + 0.5,
        y: basePos[1] + yOffset,
        z: basePos[2] + 0.5,
        yaw: ((yawDeg + 180) % 360 + 360) % 360 - 180,
      });
      const next = engine.getEntities();
      next.push(ent);
      engine.applySceneMutation({ entities: next, pushUndo: true });
      markDirty();
      inspectEntity(next.length - 1, { focus: false });
      toast(`已放置实体「${info.name}」于 (${ent.x.toFixed(1)}, ${ent.y.toFixed(2)}, ${ent.z.toFixed(1)})`);
    },
    onBreakEntity: (idx, ent) => {
      cancelAutoFluid();
      const next = engine.getEntities();
      next.splice(idx, 1);
      if (state.inspectedEntityIndex === idx) state.inspectedEntityIndex = -1;
      else if (state.inspectedEntityIndex > idx) state.inspectedEntityIndex -= 1;
      engine.applySceneMutation({ entities: next, pushUndo: true });
      markDirty();
      renderSceneExtras();
      renderReplacerPanel();
      toast(`已移除实体「${ent?.customName || resolveEntityInfo(ent?.id).name}」（Ctrl+Z 可撤销）`);
    },
    onHoverChange: (hit) => {
      const el = $('#hud-hover-info');
      if (!hit) { el.textContent = '悬停网格、方块或实体查看坐标（支持拖入 .litematic 投影）'; return; }
      if (hit.hitEntity) {
        const ent = hit.hitEntity;
        const einfo = resolveEntityInfo(ent.id);
        const itemSum = summarizeContainerItems(ent.items || []);
        const itemTip = itemSum.totalItems > 0 ? ` · 含 ${itemSum.totalItems} 件物品（点击查看）` : '（点击选中）';
        el.textContent = `实体 · ${ent.customName || einfo.name} (${ent.x.toFixed(1)}, ${ent.y.toFixed(2)}, ${ent.z.toFixed(1)})${itemTip}`;
      } else if (hit.hit) {
        const [x, y, z] = hit.hit;
        const info = resolveBlockInfo(hit.block, hit.properties);
        const propText = hit.properties ? ` [${Object.entries(hit.properties).map(([k, v]) => `${k}=${v}`).join(',')}]` : '';
        const te = hit.tileEntity;
        const teSum = te?.items?.length
          ? ` · 含 ${summarizeContainerItems(te.items).totalItems} 件物品（中键/Alt+点击查看）`
          : (te?.signText?.length ? ' · 含告示牌文本（中键/Alt+点击查看）' : '');
        el.textContent = `命中 (${x}, ${y}, ${z}) · ${info.name}${propText}${teSum}`;
      } else if (hit.place) {
        const [x, y, z] = hit.place;
        el.textContent = `地面网格 (${x}, ${y}, ${z})`;
      }
    },
  });

  if (window.blockforgeDesktop?.isDesktop) {
    $('#open-projections').hidden = false;
    $('#open-projections').onclick = async () => {
      const result = await window.blockforgeDesktop.openFolder('library');
      if (!result.ok) toast('无法打开蓝图库：' + result.error);
    };
    const openAssetsBtn = $('#btn-open-assets-folder');
    if (openAssetsBtn) {
      openAssetsBtn.hidden = false;
      openAssetsBtn.addEventListener('click', () => window.blockforgeDesktop.openFolder('assets'));
    }
  }

  renderBlockCategories();
  renderBlockPalette();
  renderManualReplaceSelect();
  renderNetherTool();
  renderAnvilTool();
  bindEvents();

  await loadAssetSources();
  await loadOfficialZhNames();
  await loadBlockCatalog();
  await loadPixelPalette();
  await refreshBlueprintList();
  if (state.blueprints.length > 0) await loadBlueprintById(state.blueprints[0].id);
  clearDirty();
}

function bindGlassSheen() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const island = '.topbar, .sidebar, .hud-top-bar, .hud-bottom-dock, .modal-box';
  const control = '.tbtn, .tab-btn, .tool-btn, .block-item, .rep-src-item, .rec-card';
  let lit = [];
  let pointer;
  let frame;

  function clear() {
    cancelAnimationFrame(frame);
    frame = null;
    for (const element of lit) element.removeAttribute('data-sheen');
    lit = [];
  }

  function paint() {
    frame = null;
    const { target, clientX, clientY } = pointer;
    const next = [target.closest(island), target.closest(control)].filter(Boolean);
    const bounds = next.map(element => element.getBoundingClientRect());
    for (const element of lit) {
      if (!next.includes(element)) element.removeAttribute('data-sheen');
    }
    next.forEach((element, index) => {
      element.style.setProperty('--gx', (clientX - bounds[index].left) + 'px');
      element.style.setProperty('--gy', (clientY - bounds[index].top) + 'px');
      element.toggleAttribute('data-sheen', true);
    });
    lit = next;
  }

  document.addEventListener('pointermove', event => {
    if (reduced.matches || event.pointerType === 'touch') return;
    pointer = event;
    frame ??= requestAnimationFrame(paint);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', clear);
  window.addEventListener('blur', clear);
  reduced.addEventListener('change', clear);
}

bindGlassSheen();
bootstrap();
