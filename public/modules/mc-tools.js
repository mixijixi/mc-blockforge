/**
 * BlockForge Studio · Minecraft 生存工具箱
 * ---------------------------------------------------------------------------
 * 纯 ESM 模块（无 window / document / 第三方依赖）。
 * 契约来源：ARCHITECTURE.md 第 3 节（mc-tools.js）。
 *
 *  1. convertNetherCoords —— 主世界 ↔ 下界 8:1 坐标换算、区块与区域文件定位
 *  2. getStackBreakdown   —— 潜影盒 / 组 / 个 的精确拆分
 *  3. optimizeAnvilOrder  —— 基于惩罚二叉树的铁砧最优附魔合并顺序
 */

/** 1 组 = 64 个 */
export const STACK_SIZE = 64;
/** 1 潜影盒 = 27 组 = 1728 个 */
export const SHULKER_SIZE = 27 * STACK_SIZE;
/** 1 区块 = 16 × 16 方块 */
export const CHUNK_SIZE = 16;
/** 1 区域文件（.mca）= 32 × 32 区块 */
export const REGION_CHUNKS = 32;
/** 铁砧“过于昂贵”阈值 */
export const ANVIL_TOO_EXPENSIVE = 39;

/** 安全取整（保留符号的向下取整；非有限数回退到默认值） */
function safeNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** 向下取整到整数，非有限数回退 */
function floorSafe(value, fallback = 0) {
  return Math.floor(safeNumber(value, fallback));
}

/** 构造“简洁中文传送门配对建议”文本 */
function buildPortalLinkTip(from, targetDimension, input, output) {
  const fromLabel = from === 'nether' ? '下界' : '主世界';
  const targetLabel = targetDimension === 'nether' ? '下界' : '主世界';
  return (
    `在${fromLabel} (${input.x}, ${input.y}, ${input.z}) 建造传送门，` +
    `进入后将在${targetLabel} (${output.x}, ${output.y}, ${output.z}) 出口；` +
    `目标${targetLabel}坐标为 (${output.x}, ${output.y}, ${output.z})，建议先在下界按 1:8 建门再进入主世界以精准回传。`
  );
}

/**
 * 主世界 ↔ 下界 坐标换算。
 *
 * - `from === 'overworld'` → 下界：`(floor(x / 8), y, floor(z / 8))`
 * - `from === 'nether'`    → 主世界：`(x * 8, y, z * 8)`
 *
 * 同时返回输入坐标所在区块、对应的 `.mca` 区域文件名与中文传送门配对建议。
 *
 * @param {{ x?: number, y?: number, z?: number, from?: 'overworld' | 'nether' }} [opts]
 * @returns {{
 *   from: string, targetDimension: string,
 *   input: { x: number, y: number, z: number },
 *   output: { x: number, y: number, z: number },
 *   chunk: { x: number, z: number },
 *   regionFile: string, portalLinkTip: string
 * }}
 */
export function convertNetherCoords({ x = 0, y = 64, z = 0, from = 'overworld' } = {}) {
  const side = from === 'nether' ? 'nether' : 'overworld';
  const targetDimension = side === 'overworld' ? 'nether' : 'overworld';
  const inputX = floorSafe(x, 0);
  const inputY = floorSafe(y, 64);
  const inputZ = floorSafe(z, 0);

  const output =
    side === 'overworld'
      ? { x: Math.floor(inputX / 8), y: inputY, z: Math.floor(inputZ / 8) }
      : { x: inputX * 8, y: inputY, z: inputZ * 8 };

  // 输入坐标所在的区块（主世界坐标体系）
  const chunk = { x: Math.floor(inputX / CHUNK_SIZE), z: Math.floor(inputZ / CHUNK_SIZE) };
  const regionX = Math.floor(chunk.x / REGION_CHUNKS);
  const regionZ = Math.floor(chunk.z / REGION_CHUNKS);
  const regionFile = `r.${regionX}.${regionZ}.mca`;

  const input = { x: inputX, y: inputY, z: inputZ };
  return {
    from: side,
    targetDimension,
    input,
    output,
    chunk,
    regionFile,
    portalLinkTip: buildPortalLinkTip(side, targetDimension, input, output),
  };
}

/**
 * 将总数精确拆分为 潜影盒 / 组 / 个，并生成中文可读文本。
 *
 * @param {number} count
 * @returns {{ total: number, shulkers: number, stacks: number, items: number, text: string }}
 */
export function getStackBreakdown(count) {
  const n = Math.max(0, floorSafe(count, 0));
  const shulkers = Math.floor(n / SHULKER_SIZE);
  const afterShulker = n - shulkers * SHULKER_SIZE;
  const stacks = Math.floor(afterShulker / STACK_SIZE);
  const items = afterShulker - stacks * STACK_SIZE;

  const parts = [];
  if (shulkers > 0) parts.push(`${shulkers} 盒`);
  if (stacks > 0) parts.push(`${stacks} 组`);
  if (items > 0) parts.push(`${items} 个`);
  const text = parts.length ? parts.join(' ') : '0 个';

  return { total: n, shulkers, stacks, items, text };
}

/** 铁砧累计惩罚：workCount 为物品被铁砧加工过的次数 */
function penaltyOf(workCount) {
  return (1 << workCount) - 1;
}

/** 把附魔数组规整为内部工作项 */
function normalizeEnchantments(enchantments) {
  if (!Array.isArray(enchantments)) return [];
  const out = [];
  for (const item of enchantments) {
    if (!item || typeof item !== 'object') continue;
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '未知附魔';
    const rawCost = Number(item.cost);
    const cost = Number.isFinite(rawCost) ? Math.max(0, Math.trunc(rawCost)) : 1;
    out.push({ name, cost });
  }
  return out;
}

/** 生成“线性顺序合并”的总代价，用于与最优解对比 */
function linearMergeTotalLeaves(enchants) {
  // 依次把附魔书 1..n 直接敲到同一件物品上：
  //   物品始终是左项（workCount 累加），每本书是右项（workCount = 0，penalty = 0）
  let total = 0;
  let workCount = 0;
  for (let i = 0; i < enchants.length; i++) {
    const right = enchants[i];
    const cost = penaltyOf(workCount) + 0 + right.cost;
    total += cost;
    workCount = workCount + 1;
  }
  return total;
}

/**
 * 铁砧最优附魔合并顺序。
 *
 * 规则：
 *  - 每件物品累计惩罚 `penalty(w) = 2^w - 1`，初始 `workCount = 0`。
 *  - 两件物品合并（目标在左、牺牲在右）：
 *      `cost = penalty(left.workCount) + penalty(right.workCount) + right.enchantCost`
 *      `result.workCount = max(left.workCount, right.workCount) + 1`
 *    结果保留合并后的附魔总代价（作为其之后充当右侧牺牲品时的 `enchantCost`）。
 *  - 策略：每轮取当前惩罚最低的两个“节点”合并（Huffman 式配对），
 *    使最终合并树深度最小；同深度时优先让高代价附魔更早作为右项支付（低价先合并），
 *    从而把昂贵的附魔留到更浅层。
 *
 * @param {string} baseItemName
 * @param {Array<{ name: string, cost: number }>} [enchantments]
 * @returns {{
 *   baseItem: string, totalLevels: number, maxStepCost: number, tooExpensive: boolean,
 *   linearTotalLevels: number, savedLevels: number,
 *   steps: Array<{ step: number, left: string, right: string, cost: number, resultingWorkCount: number }>
 * }}
 */
export function optimizeAnvilOrder(baseItemName, enchantments = []) {
  const baseItem = typeof baseItemName === 'string' && baseItemName.trim() ? baseItemName.trim() : '物品';
  const list = normalizeEnchantments(enchantments);

  // 每次“合并”都需要一件基础物品。若只有一本书，则无合并动作。
  if (list.length < 2) {
    const only = list[0];
    return {
      baseItem,
      totalLevels: only ? only.cost : 0,
      maxStepCost: only ? only.cost : 0,
      tooExpensive: (only ? only.cost : 0) > ANVIL_TOO_EXPENSIVE,
      linearTotalLevels: only ? only.cost : 0,
      savedLevels: 0,
      steps: [],
    };
  }

  // 节点：基础物品 + 每本附魔书
  /** @type {Array<{ label: string, cost: number, workCount: number }>} */
  let pool = [
    { label: baseItem, cost: 0, workCount: 0, isBase: true },
    ...list.map((e) => ({ label: e.name, cost: e.cost, workCount: 0, isBase: false })),
  ];

  const steps = [];
  let totalLevels = 0;
  let maxStepCost = 0;
  let stepNo = 0;

  while (pool.length > 1) {
    // 1) 选出惩罚最低的两件物品；同惩罚时优先“目标物品/低代价”在左、高代价在右
    pool.sort((a, b) => {
      const pa = penaltyOf(a.workCount);
      const pb = penaltyOf(b.workCount);
      if (pa !== pb) return pa - pb; // 惩罚低者优先合并
      const ca = a.isBase ? -1 : a.cost;
      const cb = b.isBase ? -1 : b.cost;
      if (ca !== cb) return ca - cb; // 低代价先合并，高代价后作右项更省
      return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
    });

    const left = pool.shift();
    const right = pool.shift();

    const cost = penaltyOf(left.workCount) + penaltyOf(right.workCount) + right.cost;
    const nextWorkCount = Math.max(left.workCount, right.workCount) + 1;

    totalLevels += cost;
    if (cost > maxStepCost) maxStepCost = cost;

    steps.push({
      step: ++stepNo,
      left: left.label,
      right: right.label,
      cost,
      resultingWorkCount: nextWorkCount,
    });

    pool.push({
      label: `${left.label} + ${right.label}`,
      cost: left.cost + right.cost,
      workCount: nextWorkCount,
      isBase: false,
    });
  }

  const linearTotalLevels = linearMergeTotalLeaves(list);
  return {
    baseItem,
    totalLevels,
    maxStepCost,
    tooExpensive: maxStepCost > ANVIL_TOO_EXPENSIVE,
    linearTotalLevels,
    savedLevels: linearTotalLevels - totalLevels,
    steps,
  };
}

export default { convertNetherCoords, getStackBreakdown, optimizeAnvilOrder };
