// economy.js — 积分经济（v2.32）：比赛奖励表 + 里程积分常数
// 定价见 cars.js CAR_SPECS.price；P47 校准脚本：qa/race-balance.mjs（计入 3 秒倒计时，不含首胜、纪录和目标奖励）
// 名次系数：第1名 1.0 / 第2名 0.6 / 第3名 0.4 / 完赛 0.2

export const RANK_MULT = [1.0, 0.6, 0.4, 0.2];

// 每事件基础分；firstWin = 首次夺冠额外加成；recordDouble = 破纪录奖励翻倍
export const RACE_REWARDS = {
  race:              { base: 190, firstWin: 40 },
  time:              { base: 60, recordDouble: true },
  drag:              { base: 16, recordDouble: true },
  collect:           { base: 35 },
  sprint_highway:    { base: 55, firstWin: 30 },
  sprint_canyon:     { base: 60, firstWin: 45 },
  sprint_lakeside:   { base: 24, firstWin: 40 },
  offroad_stampede:  { base: 58, firstWin: 60 },
  sprint_summit:     { base: 45, firstWin: 50 },
  race_city:         { base: 90, firstWin: 45 },
};

// Older saves may store only the win count or best rank.
export function hasWon(entry) {
  return entry?.win === true || (Number.isFinite(entry?.wins) && entry.wins >= 1) || entry?.bestRank === 1;
}

export function rewardPreview(key, raceLog) {
  const cfg = RACE_REWARDS[key];
  if (!cfg) return '';
  if (cfg.firstWin) return `冠军 ${cfg.base}💎` + (hasWon(raceLog?.[key]) ? '' : ` · 首胜 +${cfg.firstWin}💎`);
  return `完赛 ${cfg.base}💎` + (cfg.recordDouble ? ' · 破纪录翻倍' : '');
}

// 事件结算 → 积分。rank 为名次（time/drag/collect 传 0 表示无名次制）
export function eventReward(key, rank, isRecord, raceLog) {
  const cfg = RACE_REWARDS[key];
  if (!cfg) return 0;
  let pts = cfg.base;
  if (rank >= 1) pts *= RANK_MULT[Math.min(rank - 1, RANK_MULT.length - 1)];
  if (cfg.recordDouble && isRecord) pts *= 2;
  if (cfg.firstWin && rank === 1 && !hasWon(raceLog?.[key])) pts += cfg.firstWin;
  return Math.round(pts);
}

// 首胜标记（结算后由 game 写入 raceLog）
export function markRaceResult(key, rank, raceLog) {
  if (!key) return;
  const e = raceLog[key] || (raceLog[key] = { plays: 0, wins: 0, bestRank: 99 });
  e.plays++;
  if (rank === 1) { e.wins++; e.win = true; }
  if (rank >= 1 && rank < e.bestRank) e.bestRank = rank;
}

// 每满 1 km 发放 2 分；存档零头仍以米计，不从累计里程追溯补发。
export const ODO_STEP = 1000;     // 米/次
export const ODO_REWARD = 2;      // 积分/次
export const ODO_MIN_SPEED = 1.5; // 低于此速度(m/s)不攒（静止挪车不刷分）
export const ODO_FRAME_CAP = 30;  // 单帧里程钳位（m）：吸收帧尖峰，防大 dt 刷分
