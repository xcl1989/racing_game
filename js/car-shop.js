import { shopText, carTone, missingCredits, buyCarLabel, boughtDecal, newGarage, switchedCar, drivingCar } from './strings.js';
import { CAR_SPECS } from './cars.js';
import { DECALS } from './decals.js';

const $ = id => document.getElementById(id);

// Own the preview lifecycle. The caller retains the renderer and free-roam spawn policy.
export function createCarShop({ game, models, saveMgr, specFor, scene, showroomScene, view,
  syncRenderProfile, enterFree }) {
  const { player, track } = game;
  const { getTemplate } = models;
  let showroom = false;
  let carIdx = 0;

  function renderCarInfo(spec) {
    // v2.20 属性条动态归一：分母不再硬编码（旧 norm 随参数上调溢出失真），
    // 改为按全库 min~max 拉开映射到 12%~100% —— 以后调参永远自适应
    const stats = [[shopText.speed, 'topSpeed'], [shopText.accel, 'accel'], [shopText.brake, 'brake'], [shopText.grip, 'grip'], [shopText.offroadLabel, 'offroad']];
    const bar = (label, key) => {
      const vs = CAR_SPECS.map((s) => s[key]);
      const lo = Math.min(...vs), hi = Math.max(...vs);
      const ratio = key === 'offroad' ? (spec.offroad ?? .25) : (spec[key] - lo) / (hi - lo);
      const w = Math.round(12 + 88 * ratio);
      return `
      <div class="stat"><span class="k">${label}</span>
        <span class="track"><span class="fill" style="width:${w}%"></span></span>
      </div>`;
    };
    const kmh = Math.round(spec.topSpeed * 3.6);
    $('carName').innerHTML = `${spec.name}<i id="carChip" style="background:#${spec.color.toString(16).padStart(6, '0')}"></i>`;
    $('carTone').textContent = carTone(spec.tone, kmh, spec.frontShare);
    // v2.32 车店价格行：new 模式隐藏；shop 模式按 所拥有/买得起/买不起 三态
    const priceEl = $('carPrice');
    if (selectPurpose === 'shop') {
      priceEl.style.display = 'block';
      if (game.owns(spec.id)) { priceEl.textContent = shopText.owned; priceEl.className = 'owned'; }
      else if (game.credits >= spec.price) { priceEl.textContent = `🛒 ${spec.price} 💎`; priceEl.className = ''; }
      else { priceEl.textContent = missingCredits(spec.price, spec.price - game.credits); priceEl.className = 'locked'; }
    } else priceEl.style.display = 'none';
    $('carStats').innerHTML = stats.map(([l, k]) => bar(l, k)).join('');
    const dots = $('carDots').children;
    for (let i = 0; i < dots.length; i++) dots[i].classList.toggle('on', i === carIdx);
    // 确认按钮三态（同价格行语义）
    const go = $('btn-carGo');
    if (spec.useGLB && !models.isSettled(spec.id)) { go.textContent = shopText.loading; go.disabled = true; }
    else if (selectPurpose === 'new' || game.owns(spec.id)) { go.textContent = selectPurpose === 'new' ? shopText.start : shopText.switchCar; go.disabled = false; }
    else if (game.credits >= spec.price) { go.textContent = buyCarLabel(spec.price); go.disabled = false; }
    else { go.textContent = `🔒 ${spec.price} 💎`; go.disabled = true; }
  }

  const paints = [
    [shopText.red, '#8f1420'], [shopText.blue, '#2f5f7d'], [shopText.white, '#f4f6f8'],
    [shopText.black, '#24282d'], [shopText.orange, '#c2621a'], [shopText.yellow, '#f0a80a'], [shopText.factory, null],
  ];
  let paintDraft;
  let decalDraft;
  let garagePose = null;

  function renderDecals() {
    const box = $('carDecals'), car = player.spec.id;
    box.hidden = selectPurpose !== 'shop';
    box.style.display = box.hidden ? 'none' : 'flex';
    player.setDecal(decalDraft[car]);
    if (box.hidden) return;
    box.replaceChildren();
    for (const decal of [{ id: '', label: shopText.none, price: 0 }, ...DECALS]) {
      const button = document.createElement('button');
      const owned = !decal.id || game.decalOwned.includes(decal.id);
      button.textContent = owned ? decal.label : `${decal.label} · ${decal.price} 💎`;
      button.disabled = !owned && game.credits < decal.price;
      button.setAttribute('aria-pressed', String(decal.id === (decalDraft[car] ?? '')));
      button.onclick = () => {
        if (!owned && !game.buyDecal(decal.id)) return;
        if (!owned) game.toast(boughtDecal(decal.label));
        if (decal.id) decalDraft[car] = decal.id;
        else delete decalDraft[car];
        renderDecals();
        renderCarInfo(player.spec);
        box.querySelector('[aria-pressed="true"]')?.focus();
      };
      box.append(button);
    }
  }

  function renderPaint() {
    const id = player.spec.id;
    const choice = paintDraft[id] ?? null;
    const color = player.setPaint(choice) ? choice : null;
    $('carChip').style.background = color || '#' + player.spec.color.toString(16).padStart(6, '0');
    [...$('carPaints').children].forEach((button, i) => {
      button.setAttribute('aria-pressed', String(paints[i][1] === color));
    });
  }

  for (const [name, color] of paints) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = name;
    button.setAttribute('aria-label', name);
    if (color) button.style.setProperty('--paint', color);
    else button.textContent = name;
    button.onclick = () => {
      if (!player.setPaint(color)) { game.toast(shopText.fixedPaint); return; }
      paintDraft[player.spec.id] = color;
      renderPaint();
    };
    $('carPaints').appendChild(button);
  }

  let previewRequest = 0;
  function showCar(idx) {
    carIdx = (idx + CAR_SPECS.length) % CAR_SPECS.length;
    const spec = CAR_SPECS[carIdx];
    const epoch = ++previewRequest;
    const template = spec.useGLB ? getTemplate(spec.id) : null;
    player.applySpec(spec, template);
    renderCarInfo(spec);
    renderPaint();
    renderDecals();
    if (!spec.useGLB || models.isSettled(spec.id)) return;
    return models.request(spec.id).then((loaded) => {
      if (!showroom || epoch !== previewRequest) return;
      if (loaded) player.applySpec(spec, loaded);
      if (!player.setPaint(paintDraft[spec.id])) delete paintDraft[spec.id];
      renderCarInfo(spec);
      renderPaint();
      renderDecals();
    });
  }

  // ---- v2.32 展厅用途：'new'=新存档选首车（免费入库） / 'shop'=车店（购买+换车）----
  let selectPurpose = 'new';
  let garageReturn = null; // 'pause'=从暂停菜单进店，关店回暂停；null=主菜单进店，关店回菜单

  function closeSelectUI() {
    previewRequest++;
    $('carSelect').style.display = 'none';
    showroomExit();
  }

  function confirmCar() {
    const spec = CAR_SPECS[carIdx];
    if (!showroom || (spec.useGLB && !models.isSettled(spec.id))) return;
    if (selectPurpose === 'new') {
      // 新存档：首车免费入库 → 建槽 → 出发
      const slotId = saveMgr.createSlot(spec.id, paintDraft[spec.id]);
      if (slotId < 0) { game.toast(shopText.full, 3200); return; }
      game.attachSave(slotId, saveMgr.read(slotId), saveMgr);
      closeSelectUI();
      enterFree(spec, newGarage(spec.name));
      return;
    }
    // 车店：未拥有先购（余额不足由按钮置灰兜底，这里双保险），再换驾
    if (!game.owns(spec.id) && !game.buy(spec)) return;
    game.carId = spec.id;
    if (paintDraft[spec.id]) game.paint[spec.id] = paintDraft[spec.id];
    else delete game.paint[spec.id];
    if (decalDraft[spec.id]) game.decals[spec.id] = decalDraft[spec.id];
    else delete game.decals[spec.id];
    game.syncPowertrain();
    game.save();
    closeSelectUI();
    if (garageReturn === 'pause') {
      restoreGaragePose();
      garageReturn = null;
      $('pauseMenu').style.display = 'flex';
      game.toast(switchedCar(spec.name, game.credits), 2400);
    } else {
      enterFree(spec, drivingCar(spec.name));
    }
  }

  // 退出展厅：车模移回主场景 + RenderPass 切回（位置由 startMode/toMenu 的 reset 处理）
  function showroomExit() {
    showroom = false;
    view.frameShowroom();
    player.group.visible = true;
    scene.add(player.group);
    syncRenderProfile();
  }

  function buildCarCards() { // 兼容层：隐藏卡片，onclick 走确认逻辑（测试点击入口）
    const box = $('carCards');
    box.innerHTML = '';
    CAR_SPECS.forEach((spec, i) => {
      const card = document.createElement('button');
      card.className = 'car-card';
      card.textContent = spec.name;
      card.onclick = async () => {
        const pending = showCar(i);
        const epoch = previewRequest;
        if (pending) await pending;
        if (epoch === previewRequest) confirmCar();
      };
      box.appendChild(card);
    });
    const dots = $('carDots');
    dots.innerHTML = '';
    CAR_SPECS.forEach(() => dots.appendChild(document.createElement('i')));
  }

  function restoreGaragePose() {
    if (!garagePose) return;
    Object.assign(player, garagePose.motion);
    player.pos.copy(garagePose.pos);
    player.syncMesh();
    garagePose = null;
  }

  function openCarSelect(purpose = 'new') {
    if (showroom) return;
    selectPurpose = purpose;
    if (purpose === 'shop' && garageReturn !== 'pause' && game.slotId !== saveMgr.lastSlot) {
      const last = saveMgr.read(saveMgr.lastSlot);
      if (!last) return;
      game.attachSave(saveMgr.lastSlot, last, saveMgr);
    }
    paintDraft = purpose === 'shop' ? { ...game.paint } : {};
    decalDraft = purpose === 'shop' ? { ...game.decals } : {};
    if (purpose === 'shop') carIdx = CAR_SPECS.indexOf(specFor(game.carId));
    if (garageReturn === 'pause') {
      const fields = ['yaw', 'travelYaw', 'slip', 'speed', 'driftYaw', 'steerSm', 'throttleSm',
        'bodyRoll', 'bodyPitch', 'bodyRollVel', 'bodyPitchVel', 'latGSm', 'accelSm', 'yawRate', 'hint', 'offroad', 'surf'];
      garagePose = { pos: player.pos.clone(), motion: Object.fromEntries(fields.map((key) => [key, player[key]])) };
    }
    buildCarCards();
    $('menu').style.display = 'none';
    $('saveSlots').style.display = 'none';
    $('pauseMenu').style.display = 'none'; // 从暂停进车店时收起暂停面板
    $('carSelect').style.display = 'flex';
    showroom = true;
    view.frameShowroom();
    view.orbit(0); // 展厅视角回正
    // 车模挂进展厅场景、落座展台；RenderPass 热切渲染目标（真实车库 bloom 调弱）
    showroomScene.add(player.group);
    player.group.visible = true;
    player.reset({ x: 0, y: 0.17, z: 0 }, Math.PI / 2);
    syncRenderProfile();
    showCar(carIdx);
  }
  $('btn-start').onclick = () => openCarSelect('new');
  $('btn-carBack').onclick = () => {
    closeSelectUI();
    const spec = specFor(game.carId);
    player.applySpec(spec, getTemplate(spec.id));
    player.setPaint(game.paint[spec.id]);
    player.setDecal(game.decals[spec.id]);
    if (garageReturn === 'pause') {
      restoreGaragePose();
      garageReturn = null;
      $('pauseMenu').style.display = 'flex';
    } else {
      // The preview is at the showroom origin, never a free-roam save point.
      $('menu').style.display = 'flex';
      player.reset(track.startPos, track.startYaw);
    }
  };
  $('btn-carPrev').onclick = () => showCar(carIdx - 1);
  $('btn-carNext').onclick = () => showCar(carIdx + 1);
  // v2.16 调试钩子：自动化验收切车 / 展厅环绕视角（只读上层状态，不改玩法）
  window.carDebug = {
    specs: CAR_SPECS,
    get templates() { return Object.fromEntries(CAR_SPECS.map(({ id }) => [id, getTemplate(id)])); },
    getTemplate,
    open: () => openCarSelect(),
    show: (i) => showCar(i),
    close: closeSelectUI,
    orbit: view.orbit, // 展厅环绕角：0=车尾, π=车头
    wheels: () => player.wheels,
    idx: () => carIdx,
  };
  $('btn-carGo').onclick = confirmCar;
  // 键盘左右切换（展厅内）
  window.addEventListener('keydown', (e) => {
    if (!showroom || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowLeft') showCar(carIdx - 1);
    else if (e.key === 'ArrowRight') showCar(carIdx + 1);
    else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) confirmCar();
  });


  $('btn-garage').onclick = () => { garageReturn = null; openCarSelect('shop'); };
  $('btn-pause-garage').onclick = () => { garageReturn = 'pause'; openCarSelect('shop'); };

  return { open: openCarSelect, get active() { return showroom; } };
}
