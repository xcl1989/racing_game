import assert from 'node:assert/strict';
import { visualSession } from './visual-session.mjs';

await visualSession('p49', async ({ page, issues, layout, outDir }) => {
  await page.waitForFunction(() => !document.getElementById('loading'));
  const result = await page.evaluate(async () => {
    const { createRoamChallenges } = await import('/js/roam-challenges.js');
    const g = game, p = g.player;
    let checks = 0, roll = 0;
    const ok = (pass,msg) => { if (!pass) throw Error(msg); checks++; };
    const r = g.roam = createRoamChallenges(g, () => roll);
    const credits = g.credits;
    const money = () => g.saveMgr.read(g.slotId).credits - credits;
    const rival = g.traffic[0];
    const invite = (kind) => {
      r.reset(); roll = kind==='speed' ? .9 : 0;
      p.reset({x:1050,y:0,z:310},0); p.speed=30; p.offroad=false;
      for (const car of [...g.traffic,...g.ais]) car.speed=0;
      if (kind==='rival') {
        rival.pos.set(1053,0,340); rival.yaw=0; rival.speed=12; rival.turn=null;
      }
      for (let i=0;i<500 && r.phase==='idle';i++) r.update(.05,1.5,false);
      ok(r.phase==='offer' && r.kind===kind,`offer ${kind}`);
    };
    for(let i=0;i<600;i++) r.update(.05,0,false);
    ok(r.phase==='idle','stationary');
    invite('distance'); r.update(9,0,false); ok(r.phase==='idle','offer expiry');
    invite('distance'); r.join();
    g.togglePause(); const time = r.left;
    g.update(.05,{}); ok(r.left===time,'pause'); g.togglePause();
    g.openBigMap(); g.update(.05,{}); ok(r.left===time,'map'); g.closeBigMap();
    for(let i=0;i<270;i++) r.update(.05,1.5,false);
    ok(r.phase==='idle' && money()===12,'distance payout');
    for(let i=0;i<400;i++) r.update(.05,1.5,false);
    ok(r.phase==='idle' && money()===12,'cooldown');
    invite('speed'); r.join(); r.update(5,150,false); p.speed=24; r.update(.05,1,false); p.speed=30;
    r.update(2,60,false); ok(r.phase==='active','speed must be continuous');
    r.update(4,120,false); ok(money()===22,'speed payout');
    invite('rival'); r.join(); r.collision(); r.update(.05,0,false);
    ok(r.phase==='idle' && money()===22,'collision');
    invite('rival'); r.join(); rival.yaw=Math.PI; r.update(.05,0,false);
    ok(r.phase==='idle' && money()===22,'oncoming');
    invite('rival'); r.join();
    for(let i=0;i<40;i++) { p.pos.z+=1.5; rival.pos.z+=.6; r.update(.05,1.5,false); }
    ok(r.phase==='idle' && money()===37,'pass + five metres');
    invite('distance'); r.join(); r.update(20,0,false); ok(r.phase==='idle' && money()===37,'timeout');
    invite('distance'); r.join(); p.offroad=true; r.update(1,30,false); ok(r.phase==='idle','off road');
    invite('speed'); r.join(); g.recoverToRoad(); ok(r.phase==='idle','recovery');
    invite('speed'); r.join(); g.discovered.push(g.landmarks[0].id);
    ok(g.teleportTo(g.landmarks[0].id) && r.phase==='idle','teleport');
    invite('distance'); g.setPromptEvent(g.events[0]); r.update(.05,1,false);
    ok(r.phase==='idle' && g.promptEvent,'event priority'); g.setPromptEvent(null);
    invite('speed'); r.join(); g.startMode('drag'); ok(r.phase==='idle','race entry');
    // Real free-roam physics on the strip, cruise until invited.
    g.startMode('free'); roll=0;
    p.reset({x:520,y:.02,z:105},Math.PI);
    const drive={steer:0,brake:0,throttle:0};
    for(let i=0;i<550 && r.phase==='idle';i++) {
      drive.throttle=p.speed<14 ? 1 : 0;
      g.update(1/30,drive);
    }
    ok(r.phase==='offer' && r.kind==='distance','physical invitation');
    const start=p.pos.z;
    r.join(); drive.throttle=1;
    for(let i=0;i<610 && r.phase==='active';i++) g.update(1/30,drive);
    ok(r.phase==='idle' && start-p.pos.z>=400 && document.getElementById('toast').textContent.includes('+12'),'physical win');
    invite('distance');
    // Hold the simulation still for real browser input and layout checks.
    g.update=()=>0; document.getElementById('toast').style.display='none';
    return checks;
  });
  const mobile = layout==='mobile';
  if (mobile) {
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true,deviceScaleFactor:2});
    await page.screenshot({path:`${outDir}/portrait.png`});
    await page.setViewport({width:844,height:390,isMobile:true,hasTouch:true,deviceScaleFactor:2});
  }
  await page.screenshot({path:`${outDir}/${layout}.png`});
  if (mobile) await page.tap('#roam-accept'); else await page.keyboard.press('e');
  assert.equal(await page.evaluate(()=>game.roam.phase),'active');
  if (mobile) await page.tap('#roam-dismiss'); else await page.keyboard.press('x');
  assert.equal(await page.evaluate(()=>game.roam.phase),'idle');
  assert.deepEqual(issues,[]);
  console.log(layout,result,'checks + accept/cancel passed');
});
