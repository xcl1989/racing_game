// traffic-visuals.js — P15 多车型车流 / 比赛 AI 外观
// 只决定「每台车长什么样」，不碰位置、车速、路线与赛事规则：
//  - 车型池按路线类型分组，按固定种子轮转，保证同一存档每次启动车流一致；
//  - 优先用 draw call 低的 GLB（见 qa/render-budget.js 实测），超预算车型不进车流；
//  - 模板未就绪时先用程序化车占位，就绪后回到菜单时热替换（沿用 P14 的加载策略）。
import { buildCarModel } from './cars.js';

// 每种车型的 GLB 文件大小与单车 draw call 均需满足：≤ 3 MB 且 ≤ 60 批次。
// m2g87（1,201 批次）/ g63 / jeep392 / yu7 / su7ultra 等暂不进车流。
export const TRAFFIC_POOLS = {
  city: ['taxi', 'bus', 'su7', 'taxi', 'bus'], // P38 城区环线：固定配比保证双端均有公交与出租车
  road: ['tesla', 'su7', 'm4', 'sedan', 'porsche', 'ferrari'],
  rough: ['suv', 'suv', 'su7', 'ferrari'], // 乡道/野径/盘山：越野车为主
  raceRoad: ['porsche', 'm4', 'su7', 'ferrari'],
  raceRough: ['suv', 'su7', 'ferrari'],
};
export const PROCEDURAL_MODELS = new Set(['suv', 'bus', 'taxi']);

const ROUTE_CLASS = new Map([
  ['country', 'rough'], ['trail', 'rough'], ['mountainRoad', 'rough'],
  ['summitRing', 'rough'], ['roundabout', 'rough'], ['westLake', 'rough'],
  ['cityRoute', 'road'], ['highway', 'road'], ['national', 'road'],
]);

// 无模板时的程序化占位车 spec（cars.js buildCarModel 只认 tesla/porsche/ferrari，
// 其余 id 走 Ferrari 兜底轮廓；suv 由 buildCarModel 的 suv 分支绘制）。
const FALLBACK_SPEC = {
  sedan: { id: 'fallbackSedan', color: 0x8a929c },
  suv: { id: 'suv', color: 0x6b7a5a },
  bus: { id: 'bus', color: 0x2d6c7a },
  taxi: { id: 'taxi', color: 0xe5ad1c },
};

// 稳定的字符串哈希 → [0,1)，用于按路线+序号选车型，不消耗 Math.random。
function hash01(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619) >>> 0;
  return h / 4294967296;
}

export function createTrafficVisuals(getTemplate) {
  // 每台车记录：{ kind, modelId, applied }，kind 决定车型池。
  const entries = new Map();

  function pickModelId(kind, routeId, index) {
    const pool = TRAFFIC_POOLS[kind];
    // 城区环线按序号确定性轮转，保证桌面（5台）与手机（2台）均有公交和出租车
    if (kind === 'city') return pool[index % pool.length];
    const r = hash01(`${kind}:${routeId}:${index}`);
    return pool[Math.floor(r * pool.length) % pool.length];
  }

  function buildFallback(modelId) {
    if (PROCEDURAL_MODELS.has(modelId)) {
      return buildCarModel({ ...FALLBACK_SPEC[modelId], id: modelId });
    }
    const spec = modelId === 'sedan' || modelId === 'm2g87' ? FALLBACK_SPEC.sedan : { id: 'fallback', color: 0x8a929c };
    return buildCarModel(spec);
  }

  // 比赛 AI 当前已应用的车型组（避免每次 startMode 重复换模）
  let raceKindApplied = null;

  /** 把模板或程序化车装到 AICar 上（不看 entries 登记，直接装）。 */
  function mount(car, modelId, getTpl) {
    if (PROCEDURAL_MODELS.has(modelId)) { car.useBuilt(buildFallback(modelId)); return true; }
    const t = getTpl(modelId);
    if (!t) return false;
    car.useTemplate(t);
    return true;
  }

  return {
    /** 比赛 AI 按赛事选车：公路赛 → raceRoad 池，越野赛 → raceRough 池；冲刺赛按路线混编。
     *  同一组已应用时跳过；模板未就绪时保持原样（下次 startMode 再试）。 */
    applyRace(ais, kind, getTpl) {
      if (kind === raceKindApplied) return;
      let all = true;
      ais.forEach((car, i) => {
        const modelId = TRAFFIC_POOLS[kind][i % TRAFFIC_POOLS[kind].length];
        if (!mount(car, modelId, getTpl)) all = false;
      });
      if (all) raceKindApplied = kind;
    },
    /** 给每台车登记车型意图（只在启动时调用一次）。routeId 为可读路线名，只用于种子哈希。 */
    assign(car, kind, routeId, index) {
      const modelId = pickModelId(kind, routeId, index);
      car.trafficLength = modelId === 'bus' ? 7.0 : 4.8;
      entries.set(car, { kind, modelId, routeId, index, applied: false });
    },
    /** 返回当前可用的模板 id（无 GLB 时返回 null → 调用方用程序化占位）。 */
    templateIdFor(car) {
      const e = entries.get(car);
      return e?.modelId ?? null;
    },
    /** 模板就绪后热替换（只在菜单状态调用，避免行驶中途换模）。
     *  template === null 且 modelId === 'suv' → 用程序化 SUV 替换。 */
    upgrade(car, template) {
      const e = entries.get(car);
      if (!e || e.applied) return false;
      if (template) car.useTemplate(template);
      else if (PROCEDURAL_MODELS.has(e.modelId)) car.useBuilt(buildFallback(e.modelId));
      else return false;
      e.applied = true;
      return true;
    },
    /** 菜单回调：把所有已就绪的模板应用到车流。 */
    settle(getTpl) {
      let n = 0;
      for (const [car, e] of entries) {
        if (e.applied) continue;
        if (PROCEDURAL_MODELS.has(e.modelId)) continue; // 程序化车型无 GLB
        const t = getTpl(e.modelId);
        if (t && this.upgrade(car, t)) n++;
      }
      return n;
    },
    entries,
  };
}
