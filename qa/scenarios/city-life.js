async () => {
  let checks = 0;
  const ok = (value, msg) => { if (!value) throw Error(msg); checks++; };
  const tick = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const countDraws = (group) => {
    let d = 0;
    group.traverse((m) => { if (m.isMesh) d += Array.isArray(m.material) ? m.geometry.groups.length : 1; });
    return d;
  };
  const { world, traffic } = game;
  const desktop = /iPhone|Android|Mobi/i.test(navigator.userAgent) === false;

  // 1. 城区公交与出租车：双端均存在、批次低、且不改变车流总数与建筑碰撞体
  const buses = traffic.filter((c) => c.group.userData.trafficRole === 'bus');
  const taxis = traffic.filter((c) => c.group.userData.trafficRole === 'taxi');
  ok(buses.length >= (desktop ? 2 : 1), `expected city buses, got ${buses.length}`);
  ok(taxis.length >= (desktop ? 2 : 1), `expected city taxis, got ${taxis.length}`);
  ok(buses.every((c) => countDraws(c.group) <= 24 && Array.isArray(c.group.userData.proxyScale)), 'bus low draw count and proxyScale');
  ok(taxis.every((c) => countDraws(c.group) <= 24), 'taxi low draw count');

  // 2. 街道设施：4 类齐全、全部不占道路与建筑碰撞体
  const furnMesh = scene.getObjectByName('city-street-furniture');
  const items = furnMesh?.userData?.items ?? [];
  ok(furnMesh && items.length >= (desktop ? 40 : 18), `street furniture count: ${items.length}`);
  const kinds = new Set(items.map((it) => it.kind));
  for (const k of ['bench', 'bin', 'bikeRack', 'cafeSeat']) {
    ok(kinds.has(k), `missing street furniture kind: ${k}`);
  }
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    for (const dx of [-(it.hw + 0.45), 0, it.hw + 0.45]) {
      for (const dz of [-(it.hd + 0.45), 0, it.hd + 0.45]) {
        const p = { x: it.x + dx, z: it.z + dz };
        if (world.onAnyRoad(p) || world.surfaceAt(p) !== null) {
          throw Error(`furniture ${it.kind}#${i} intrudes road at (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`);
        }
      }
    }
    if (world.bldColliders.some((b) => Math.abs(it.x - b.x) < b.hw + it.hw - 0.05 && Math.abs(it.z - b.z) < b.hd + it.hd - 0.05)) {
      throw Error(`furniture ${it.kind}#${i} overlaps building`);
    }
  }
  checks += 2;

  // 3. 城市行人：城区内可见并持续移动、全程留在人行道不闯马路、出城隐藏
  const pedMesh = scene.getObjectByName('city-pedestrians');
  const { pedestrians } = window.cityLife;
  ok(pedMesh && pedestrians.count >= (desktop ? 24 : 12), `pedestrian count: ${pedestrians.count}`);
  game.startMode('free');
  game.state = 'running';
  game.player.reset({ x: 1050, y: 0.05, z: 310 }, 0);
  await tick();
  ok(pedMesh.visible === true, 'pedestrians visible in city');
  const before = pedestrians.positions();
  for (let step = 0; step < 30; step++) {
    pedestrians.update(0.1, { x: 1050, y: 4, z: 310 }, false);
    for (const p of pedestrians.positions()) {
      if (world.onAnyRoad(p) || world.surfaceAt(p) !== null) {
        throw Error(`pedestrian stepped on road at (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`);
      }
    }
  }
  const after = pedestrians.positions();
  const moved = after.filter((p, i) => Math.hypot(p.x - before[i].x, p.z - before[i].z) > 0.5).length;
  ok(moved === pedestrians.count, `all pedestrians moved: ${moved}/${pedestrians.count}`);
  pedestrians.update(0.05, game.track.startPos, false);
  ok(pedMesh.visible === false, 'pedestrians hidden outside city');

  // 4. 店铺分组亮度与招牌防过曝上限
  const shopMesh = scene.getObjectByName('neighbourhood-shops');
  const lightAttr = shopMesh.geometry.getAttribute('aShopLight');
  ok(lightAttr && lightAttr.count > 0, 'shop grouped light attribute present');
  const winLevels = new Set(), signLevels = [];
  for (let i = 0; i < lightAttr.count; i += 4) {
    winLevels.add(lightAttr.getX(i).toFixed(2));
    signLevels.push(lightAttr.getY(i));
  }
  ok(winLevels.size >= 3, `expected >=3 shop brightness groups, got ${winLevels.size}`);
  ok(Math.max(...signLevels) <= 0.52, `shop sign emissive gain capped <=0.52, got ${Math.max(...signLevels)}`);

  game.toMenu();
  return { checks, buses: buses.length, taxis: taxis.length, furniture: items.length, pedestrians: pedestrians.count, shopGroups: winLevels.size };
}
