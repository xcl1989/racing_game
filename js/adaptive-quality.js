// adaptive-quality.js — P42 动态分辨率与自适应画质控制器
// 以手动档位（高/低）为严格上限，依据持续帧时间在离散像素比档位间平滑升降，
// 通过 P75 滑动窗口 + 升降档缓冲 + 冷却时间防短时卡顿误切与来回抖动，支持随时关闭。

export const ADAPTIVE_SCALES = Object.freeze([1.0, 0.85, 0.72, 0.60]);

export const ADAPTIVE_DEFAULTS = Object.freeze({
  windowSize: 30,
  minSamples: 18,
  minDpr: 0.55,
  maxFrameMs: 250,
  downThresholdMs: 22.0,
  upThresholdMs: 17.5,
  downSustainMs: 1800,
  upSustainMs: 4500,
  warmupMs: 1500,
  downCooldownMs: 3000,
  upCooldownAfterDownMs: 6000,
  upCooldownMs: 4500,
  downCooldownAfterUpMs: 2000,
  evalStride: 3,
});

function quantizeDpr(value) {
  return Math.round(value * 100) / 100;
}

export function createAdaptiveQuality({
  manualHigh = true,
  enabled = true,
  getDevicePixelRatio = () => (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1),
  onApply = null,
  config = {},
} = {}) {
  const cfg = { ...ADAPTIVE_DEFAULTS, ...config };
  const maxLevel = ADAPTIVE_SCALES.length - 1;
  const ring = new Float64Array(cfg.windowSize);
  const scratch = new Float64Array(cfg.windowSize);

  let isManualHigh = Boolean(manualHigh);
  let isEnabled = Boolean(enabled);
  let isSuspended = false;
  let level = 0;

  let head = 0;
  let count = 0;
  let stride = 0;
  let metricMs = 16.67;

  let warmupLeftMs = cfg.warmupMs;
  let downCooldownLeftMs = 0;
  let upCooldownLeftMs = 0;
  let downAccumMs = 0;
  let upAccumMs = 0;

  let downShifts = 0;
  let upShifts = 0;
  let wasActive = false;

  function capPixelRatio() {
    const raw = Number(getDevicePixelRatio());
    const dpr = Number.isFinite(raw) && raw > 0 ? raw : 1;
    return quantizeDpr(Math.min(dpr, isManualHigh ? 2 : 1.25));
  }

  function effectiveLevel() {
    if (!isEnabled || isSuspended) return 0;
    return level;
  }

  function scale() {
    return ADAPTIVE_SCALES[effectiveLevel()];
  }

  function pixelRatio() {
    const cap = capPixelRatio();
    const s = scale();
    if (s >= 0.999) return cap;
    const floor = Math.min(cap, cfg.minDpr);
    return quantizeDpr(Math.min(cap, Math.max(floor, cap * s)));
  }

  function highEffects() {
    return isManualHigh && effectiveLevel() < maxLevel;
  }

  function allowGTAO() {
    return highEffects();
  }

  function clearSamples(graceMs = cfg.warmupMs) {
    head = 0;
    count = 0;
    stride = 0;
    downAccumMs = 0;
    upAccumMs = 0;
    warmupLeftMs = Math.max(warmupLeftMs, graceMs);
  }

  function emitApply() {
    if (onApply) onApply(state());
  }

  function computeP75() {
    for (let i = 0; i < count; i++) scratch[i] = ring[i];
    const view = scratch.subarray(0, count);
    view.sort();
    return view[Math.floor((count - 1) * 0.75)];
  }

  function stepTo(nextLevel) {
    const clamped = Math.max(0, Math.min(maxLevel, nextLevel));
    if (clamped === level) return false;
    const steppingDown = clamped > level;
    level = clamped;
    if (steppingDown) {
      downShifts++;
      downCooldownLeftMs = cfg.downCooldownMs;
      upCooldownLeftMs = cfg.upCooldownAfterDownMs;
    } else {
      upShifts++;
      upCooldownLeftMs = cfg.upCooldownMs;
      downCooldownLeftMs = cfg.downCooldownAfterUpMs;
    }
    clearSamples(0);
    emitApply();
    return true;
  }

  function recordFrame(frameMs, active = true) {
    if (!isEnabled || isSuspended) {
      wasActive = false;
      return false;
    }
    if (!active) {
      if (wasActive) clearSamples(cfg.warmupMs);
      wasActive = false;
      return false;
    }
    if (!wasActive) {
      wasActive = true;
      clearSamples(cfg.warmupMs);
      return false;
    }
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > cfg.maxFrameMs) {
      return false;
    }

    if (warmupLeftMs > 0) {
      warmupLeftMs = Math.max(0, warmupLeftMs - frameMs);
      return false;
    }
    if (downCooldownLeftMs > 0) downCooldownLeftMs = Math.max(0, downCooldownLeftMs - frameMs);
    if (upCooldownLeftMs > 0) upCooldownLeftMs = Math.max(0, upCooldownLeftMs - frameMs);

    ring[head] = frameMs;
    head = (head + 1) % cfg.windowSize;
    if (count < cfg.windowSize) count++;
    if (count < cfg.minSamples) return false;

    stride++;
    if (stride >= cfg.evalStride || count === cfg.minSamples) {
      stride = 0;
      metricMs = computeP75();
    }

    if (metricMs >= cfg.downThresholdMs && level < maxLevel && downCooldownLeftMs <= 0) {
      downAccumMs += frameMs;
      upAccumMs = 0;
      if (downAccumMs >= cfg.downSustainMs) {
        return stepTo(level + 1);
      }
    } else if (metricMs <= cfg.upThresholdMs && level > 0 && upCooldownLeftMs <= 0) {
      upAccumMs += frameMs;
      downAccumMs = Math.max(0, downAccumMs - frameMs * 2);
      if (upAccumMs >= cfg.upSustainMs) {
        return stepTo(level - 1);
      }
    } else {
      downAccumMs = Math.max(0, downAccumMs - frameMs * 2);
      upAccumMs = metricMs <= cfg.upThresholdMs ? upAccumMs : 0;
    }
    return false;
  }

  function setManualHigh(high) {
    const next = Boolean(high);
    isManualHigh = next;
    level = 0;
    downCooldownLeftMs = 0;
    upCooldownLeftMs = 0;
    clearSamples(cfg.warmupMs);
    emitApply();
  }

  function setEnabled(flag) {
    const next = Boolean(flag);
    if (isEnabled === next) return isEnabled;
    isEnabled = next;
    level = 0;
    downCooldownLeftMs = 0;
    upCooldownLeftMs = 0;
    clearSamples(cfg.warmupMs);
    emitApply();
    return isEnabled;
  }

  function setSuspended(flag) {
    const next = Boolean(flag);
    if (isSuspended === next) return;
    isSuspended = next;
    clearSamples(cfg.warmupMs);
    emitApply();
  }

  function notifyResize(apply = true) {
    clearSamples(cfg.warmupMs);
    if (apply) emitApply();
  }

  function resetStats() {
    downShifts = 0;
    upShifts = 0;
    level = 0;
    downCooldownLeftMs = 0;
    upCooldownLeftMs = 0;
    clearSamples(cfg.warmupMs);
    emitApply();
  }

  function state() {
    return {
      enabled: isEnabled,
      suspended: isSuspended,
      manualHigh: isManualHigh,
      level: effectiveLevel(),
      storedLevel: level,
      maxLevel,
      scale: scale(),
      capPixelRatio: capPixelRatio(),
      pixelRatio: pixelRatio(),
      allowGTAO: allowGTAO(),
      highEffects: highEffects(),
      metricMs: Math.round(metricMs * 100) / 100,
      downShifts,
      upShifts,
      shifts: downShifts + upShifts,
      warmupLeftMs: Math.round(warmupLeftMs),
      downCooldownLeftMs: Math.round(downCooldownLeftMs),
      upCooldownLeftMs: Math.round(upCooldownLeftMs),
    };
  }

  return {
    get enabled() { return isEnabled; },
    get suspended() { return isSuspended; },
    get manualHigh() { return isManualHigh; },
    get level() { return effectiveLevel(); },
    get maxLevel() { return maxLevel; },
    capPixelRatio,
    pixelRatio,
    scale,
    allowGTAO,
    highEffects,
    recordFrame,
    setManualHigh,
    setEnabled,
    setSuspended,
    notifyResize,
    resetStats,
    stats: state,
    config: cfg,
  };
}
