async () => {
  const { createAdaptiveQuality, ADAPTIVE_SCALES } = await import('/js/adaptive-quality.js');
  const ok = (cond, msg) => { if (!cond) throw new Error(`adaptive-quality: ${msg}`); };
  let checks = 0;
  const check = (cond, msg) => { ok(cond, msg); checks++; };

  // 1. Unit / state-machine verification (zero live-scene side effects)
  let appliedCount = 0;
  let fakeDpr = 2;
  const ctrl = createAdaptiveQuality({
    manualHigh: true,
    enabled: true,
    getDevicePixelRatio: () => fakeDpr,
    onApply: () => { appliedCount++; },
  });
  check(ctrl.capPixelRatio() === 2 && ctrl.pixelRatio() === 2 && ctrl.allowGTAO() === true, 'initial high ceiling');

  // Warmup ignores slow frames
  for (let i = 0; i < 40; i++) ctrl.recordFrame(35, true);
  check(ctrl.level === 0 && ctrl.stats().shifts === 0, 'warmup prevents immediate downscale');

  // Feed 60 smooth frames, then a short 10-frame stutter (55 ms = 550 ms) + recovery -> 0 shifts
  for (let i = 0; i < 60; i++) ctrl.recordFrame(16.6, true);
  for (let i = 0; i < 10; i++) ctrl.recordFrame(55, true);
  for (let i = 0; i < 60; i++) ctrl.recordFrame(16.6, true);
  check(ctrl.level === 0 && ctrl.stats().shifts === 0, 'short stutter does not shift');

  // Periodic isolated spikes (1 spike every 10 frames) -> 0 shifts
  for (let i = 0; i < 200; i++) ctrl.recordFrame(i % 10 === 0 ? 75 : 16.6, true);
  check(ctrl.level === 0 && ctrl.stats().shifts === 0, 'periodic single-frame spikes ignored');

  // Outlier (>250ms tab hitch) ignored
  for (let i = 0; i < 15; i++) ctrl.recordFrame(420, true);
  check(ctrl.level === 0 && ctrl.stats().shifts === 0, 'outlier hitch ignored');

  // Sustained slow frames (28 ms) step down one tier after sustain buffer
  for (let i = 0; i < 110; i++) ctrl.recordFrame(28, true);
  check(ctrl.level === 1 && ctrl.stats().downShifts === 1, `expected level 1 after sustained load, got ${ctrl.level}`);
  check(ctrl.pixelRatio() < ctrl.capPixelRatio() && ctrl.pixelRatio() === 1.7, `tier 1 dpr=${ctrl.pixelRatio()}`);

  // Hysteresis deadband (19.5 ms between 17.5 and 22.0) for 15 s -> 0 shifts (no oscillation)
  const shiftsBeforeDeadband = ctrl.stats().shifts;
  for (let i = 0; i < 750; i++) ctrl.recordFrame(19.5, true);
  check(ctrl.level === 1 && ctrl.stats().shifts === shiftsBeforeDeadband, 'deadband prevents hunting');

  // Continue sustained heavy load down to max level -> suspends GTAO, still <= manual cap
  for (let i = 0; i < 600; i++) ctrl.recordFrame(32, true);
  check(ctrl.level === ADAPTIVE_SCALES.length - 1, `expected max level, got ${ctrl.level}`);
  check(ctrl.allowGTAO() === false && ctrl.pixelRatio() <= ctrl.capPixelRatio(), 'max level suspends GTAO within cap');

  // Photo mode suspension temporarily restores full ceiling without changing stored level
  ctrl.setSuspended(true);
  check(ctrl.level === 0 && ctrl.pixelRatio() === 2 && ctrl.allowGTAO() === true, 'suspended restores ceiling');
  ctrl.setSuspended(false);
  check(ctrl.level === ADAPTIVE_SCALES.length - 1, 'unsuspended restores adaptive level');

  // Sustained smooth recovery (16 ms) steps back up gradually to level 0
  for (let i = 0; i < 2400; i++) ctrl.recordFrame(16.0, true);
  check(ctrl.level === 0 && ctrl.stats().upShifts === ADAPTIVE_SCALES.length - 1, `expected recovery to 0, got ${ctrl.level}`);

  // Manual low tier ceiling: never exceeds 1.25 even on dpr=3
  fakeDpr = 3;
  ctrl.setManualHigh(false);
  check(ctrl.capPixelRatio() === 1.25 && ctrl.pixelRatio() === 1.25 && ctrl.allowGTAO() === false, 'low manual ceiling 1.25');

  // Disabled adaptive stays locked at manual ceiling under sustained load
  ctrl.setEnabled(false);
  for (let i = 0; i < 500; i++) ctrl.recordFrame(40, true);
  check(ctrl.level === 0 && ctrl.pixelRatio() === 1.25 && appliedCount > 0, 'disabled stays locked at ceiling');

  // 2. Live UI and renderer integration checks
  const live = window.adaptiveQuality;
  check(Boolean(live), 'window.adaptiveQuality exposed');
  const prevEnabled = live.enabled;
  const prevManual = live.manualHigh;
  const prevStored = localStorage.getItem('rg_adaptive');
  const prevSlot0 = localStorage.getItem('rg_save_slot0');

  const btnMenu = document.getElementById('btn-adaptive');
  const btnPause = document.getElementById('btn-pause-adaptive');
  check(Boolean(btnMenu && btnPause), 'menu and pause adaptive buttons exist');
  check(btnMenu.textContent === btnPause.textContent, 'adaptive labels start synchronized');

  btnMenu.click();
  check(live.enabled === !prevEnabled, 'menu button toggles adaptive');
  check(btnMenu.textContent === btnPause.textContent, 'pause button syncs with menu toggle');
  check(btnMenu.getAttribute('aria-pressed') === String(live.enabled), 'aria-pressed matches state');
  check(localStorage.getItem('rg_adaptive') === (live.enabled ? 'on' : 'off'), 'rg_adaptive persisted');
  check(localStorage.getItem('rg_save_slot0') === prevSlot0, 'adaptive toggle does not touch save slot');

  btnPause.click();
  check(live.enabled === prevEnabled, 'pause button toggles adaptive back');
  check(renderer.getPixelRatio() <= live.capPixelRatio() + 1e-4, 'renderer DPR never exceeds manual cap');

  // Restore exact initial state
  live.setManualHigh(prevManual);
  live.setEnabled(prevEnabled);
  if (prevStored === null) localStorage.removeItem('rg_adaptive');
  else localStorage.setItem('rg_adaptive', prevStored);

  return { checks, live: live.stats() };
}
