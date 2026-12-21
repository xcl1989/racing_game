async () => {
  let checks = 0;
  const ok = (value, msg) => { if (!value) throw Error(msg); checks++; };
  const tick = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  const mesh = name => scene.getObjectByName(name);
  const uniforms = mat => renderer.properties.get(mat).uniforms;
  const { player, world } = game;
  ok(!window.AudioContext && !window.webkitAudioContext, 'visual QA must not start audio');
  const shops = mesh('neighbourhood-shops'), awnings = mesh('neighbourhood-awnings');
  const pools = mesh('city-lamp-pools');
  ok(shops.geometry.index.count > 0 && awnings.count > 0, 'shop batches');
  ok(pools.count > 0 && !pools.visible, 'lamp pools off in daylight');
  const transform = awnings.matrix.clone();
  for (let i=0;i<awnings.count;i++) {
    awnings.getMatrixAt(i, transform);
    const e = transform.elements;
    for (const dx of [-.5,0,.5]) for (const dz of [-.5,0,.5]) {
      if (world.onAnyRoad({x:e[12]+dx*e[0], z:e[14]+dz*e[10]})) throw Error(`shop in road: ${i}`);
    }
  }
  ok(world.buildingVolumes.length === world.bldColliders.length && world.buildingVolumes.every(b=>b.height>0), 'facade proxies');
  const forest = mesh('forest-firs');
  if (forest) ok(forest.count > 138 && forest.count <= forest.instanceMatrix.count, 'understorey capacity');
  ok(mesh('broadleaf-trunks').geometry.index.count > 180, 'branch geometry');
  game.startMode('free');
  weather.setLighting('day');
  // Finish a real transition so the next automatic change is at least 80s away.
  for (const type of ['cloudy','sunny']) {
    weather.force(type);
    for (let i=0;i<430;i++) weather.update(1/30,player.pos);
  }
  ok(weather.type === 'sunny' && weather.snow === 0, 'clear daytime baseline');
  player.reset({x:1050,y:.05,z:310},0);
  await tick();
  const paint = uniforms(player.paint), ground = uniforms(scenery.ground.material);
  const sky = mesh('Atmosphere').material.uniforms;
  ok(paint.cloudDensity === sky.density && ground.cloudDensity === sky.density, 'shared cloud map');
  ok(paint.blockPos.value.some(b=>b.w>0) && paint.coatState.value.x === 1,'local reflections');
  const u = paint.cloudField.value.x;
  const leaves = uniforms(mesh('broadleaf-crowns').material);
  const t = leaves.treeTime.value;
  await tick();
  ok(leaves.treeTime.value>t && paint.cloudField.value.x>u, 'wind and shadow animation');
  // Exposure carries over from the previous drive and converges at a time-based rate.
  for (let i=0;i<40 && renderer.toneMappingExposure <= weather.exposure;i++) await tick();
  ok(renderer.toneMappingExposure > weather.exposure, `street exposure ${renderer.toneMappingExposure} vs ${weather.exposure}`);
  player.reset(game.track.startPos,game.track.startYaw);
  await tick();
  ok(paint.blockPos.value.every(b=>b.w === 0), 'no city reflection at circuit');
  for (const mode of ['night','day']) {
    weather.setLighting(mode);
    for (let i=0;i<900;i++) weather.update(1/30,player.pos);
    await tick();
    const dark = mode === 'night';
    ok(pools.visible === dark && (shops.material.emissiveIntensity>.8) === dark, `${mode} shops and lamps`);
    ok((paint.cloudField.value.w < .001) === dark, `${mode} cloud shadow`);
  }
  game.toMenu();
  return { checks, shops: shops.geometry.index.count/6, lamps: pools.count };
}
