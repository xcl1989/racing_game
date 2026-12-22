async () => {
  let checks = 0;
  const ok = (value, msg) => { if (!value) throw Error(msg); checks++; };
  const tick = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const mesh = (name) => scene.getObjectByName(name);
  const desktop = /iPhone|Android|Mobi/i.test(navigator.userAgent) === false;
  const sky = mesh('Atmosphere');
  const shafts = mesh('volumetric-sun-shafts');
  const mist = mesh('volumetric-valley-mist');
  const cones = mesh('player-headlight-cones');

  ok(shafts && mist && cones, 'volumetric meshes present');
  ok(shafts.userData.skipGBuffer && mist.userData.skipGBuffer && cones.userData.skipGBuffer, 'volumetric meshes skip GTAO G-Buffer');
  ok(shafts.material.uniforms.lightDir === sky.material.uniforms.lightDir, 'sun shafts share sky lightDir');
  ok(shafts.material.uniforms.density === sky.material.uniforms.density, 'sun shafts share sky cloud map');
  ok(mist.material.uniforms.lightDir === sky.material.uniforms.lightDir, 'valley mist shares sky lightDir');
  ok(mist.material.uniforms.density === sky.material.uniforms.density, 'valley mist shares sky cloud map');
  ok(cones.material.uniforms.density === sky.material.uniforms.density, 'headlight cones share sky cloud map');

  game.startMode('free');
  game.state = 'running';

  // 1. 黄昏逆光城区：桌面光束开启，手机默认低特效关闭以省填充率；市区不渲染盆地薄雾
  weather.setLighting('dusk');
  weather.force('sunny');
  game.player.reset({ x: 892, y: 0.05, z: 350 }, Math.PI / 2);
  for (let i = 0; i < 950; i++) {
    weather.update(1 / 30, game.player.pos);
    if (weather.type === 'sunny' && weather.debug().mix >= 1 && Math.abs(weather.direction.y - 0.19) < 0.005) break;
  }
  await tick();
  const duskCity = volumetrics.debug();
  ok(duskCity.shaftsVisible === desktop, `dusk city shafts by device class: ${duskCity.shaftsVisible}`);
  ok(!duskCity.mistVisible, 'no valley mist draw call in downtown city');
  ok(nightDriving.debug().cones === false, 'headlight cones off at dusk');

  // 2. 黄昏河谷薄雾：桌面与手机均启用河谷薄雾
  game.player.reset({ x: -992, y: 0.5, z: 62 }, Math.PI / 2);
  await tick();
  const duskValley = volumetrics.debug();
  ok(duskValley.mistVisible && duskValley.mistDensity > 0.3, `valley mist active: ${duskValley.mistDensity.toFixed(2)}`);

  // 3. 晴夜 vs 夜雨：车灯体积光开启且雨夜散射高于晴夜，关闭车灯立即隐藏
  weather.setLighting('night');
  for (let i = 0; i < 950 && weather.night < 0.995; i++) weather.update(1 / 30, game.player.pos);
  game.player.reset({ x: 1050, y: 0.05, z: 444 }, 0);
  await tick();
  const clearNight = nightDriving.debug();
  ok(clearNight.cones === true && clearNight.coneGain > 0.06, `clear night cones active: ${clearNight.coneGain.toFixed(3)}`);
  ok(volumetrics.debug().shaftsVisible === false, 'sun shafts off at night');

  weather.force('rain');
  for (let i = 0; i < 500; i++) weather.update(1 / 30, game.player.pos);
  await tick();
  const rainNight = nightDriving.debug();
  ok(rainNight.cones === true && rainNight.coneGain > clearNight.coneGain * 1.4,
    `night rain intensifies cones: ${clearNight.coneGain.toFixed(3)} -> ${rainNight.coneGain.toFixed(3)}`);

  document.getElementById('btn-pause-headlights').click();
  await tick();
  ok(nightDriving.debug().cones === false, 'headlight toggle hides cones');
  document.getElementById('btn-pause-headlights').click();
  await tick();
  ok(nightDriving.debug().cones === true, 'headlight toggle restores cones');

  // 恢复白昼晴天，不干扰后续场景
  weather.setLighting('day');
  weather.force('sunny');
  for (let i = 0; i < 950; i++) {
    weather.update(1 / 30, game.player.pos);
    if (weather.type === 'sunny' && weather.debug().mix >= 1 && weather.night === 0) break;
  }
  await tick();
  ok(nightDriving.debug().cones === false, 'daylight turns cones off');
  game.toMenu();
  return { checks };
}
