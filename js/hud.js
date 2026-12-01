// hud.js — P-engine: per-frame HUD writes lifted out of game.js (backlog §6 "先从 HUD 渲染抽离").
// Pure DOM, no game state ownership; game.js passes a read-only view each frame.
export const fmtTime = (s) => {
  const m = Math.floor(s), sec = s - m * 60;
  return `${m}:${sec < 10 ? '0' : ''}${sec.toFixed(1)}`;
};

const $ = (id) => document.getElementById(id);

export function renderHud(view) {
  const { speed, elapsed, credits, mode, lap, laps, collected, rings } = view;
  const kmh = Math.round(Math.abs(speed) * 3.6);
  $('speed-val').textContent = kmh;
  const sf = $('speed-fill');
  if (sf) sf.style.width = Math.min(100, (kmh / 180) * 100) + '%'; // 速度条 0~180km/h
  $('time-val').textContent = fmtTime(elapsed);
  if (mode === 'race' || mode === 'time' || laps > 1) $('lap-val').textContent = `${lap} / ${laps}`;
  if (mode === 'collect') $('collect-val').textContent = `${collected} / ${rings}`;
  $('credit-val').textContent = credits;
}
