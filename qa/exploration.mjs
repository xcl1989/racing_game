import assert from 'node:assert/strict';
import { visualSession } from './visual-session.mjs';

await visualSession('p51', async ({ page, layout, issues }) => {
  await page.waitForFunction(() => !document.getElementById('loading'));
  const result = await page.evaluate(async () => {
    const { angleDelta } = await import('/js/steering.js');
    const { findRoute } = await import('/js/nav.js');
    const g = game, w = g.world, r = w.relay, p = g.player, save = g.saveMgr;
    const lm = g.landmarks.find(l => l.id === 'valley_relay');
    const ok = (pass, label) => { if (!pass) throw Error(label); };
    const slot = g.slotId, other = save.createSlot('ferrari');
    ok(other >= 0 && other !== slot, 'fresh slot');
    const route = () => findRoute(g.navGraph, -1250,-120,lm.x,lm.z);
    const view = g.navigation.mapView;
    const map = () => {
      g.openBigMap();
      const pt = r.curve.getPointAt(.25), [x,y] = view.project(pt.x,pt.z);
      const pixels = view.bm.getImageData(x-6,y-6,12,12).data.join();
      g.closeBigMap();
      return pixels;
    };
    for (const {pos,side} of r.samples) for (const lateral of [-2.8,0,2.8]) {
      const q = pos.clone().addScaledVector(side,lateral);
      ok(w.surfaceAt(q)==='dirt' && Math.abs(w.heightAt(q)-pos.y)<.2,'dirt deck');
    }
    ok(!route() && !g.teleportTo(lm.id), 'locked routing');
    const hidden = map();
    p.reset(r.curve.getPointAt(.5),0);
    g.togglePause(); g.checkLandmarks(); g.togglePause();
    ok(!g.discovered.includes(lm.id),'paused');
    const lengths = [];
    for (const dir of [1,-1]) {
      const at = d => r.curve.getPointAt(Math.max(0,Math.min(1,d/r.length)));
      let d = dir===1 ? 0 : r.length;
      const t = r.curve.getTangentAt(d/r.length);
      p.reset(at(d),Math.atan2(dir*t.x,dir*t.z));
      p.wet = dir===1 ? 0 : .7;
      let steps=0;
      while ((dir===1 ? r.length-d : d)>4 && ++steps<6000) {
        const next = at(d+dir*8);
        const err = angleDelta(p.yaw,Math.atan2(next.x-p.pos.x,next.z-p.pos.z));
        g.update(1/60,{steer:Math.max(-1,Math.min(1,-err*2.6)),throttle:Math.max(0,Math.min(1,(15-p.speed)*.28)),brake:p.speed>16,handbrake:false});
        while (d+dir*.5>=0 && d+dir*.5<=r.length && at(d+dir*.5).distanceTo(p.pos)<at(d).distanceTo(p.pos)) d+=dir*.5;
        ok(!p.offroad && at(d).distanceTo(p.pos)<3,`left road at ${d} direction ${dir}`);
      }
      ok(steps<6000 && save.read(slot).discovered.includes(lm.id),'drive and persist');
      lengths.push(steps);
    }
    ok(route()?.pts.length>50 && map()!==hidden,'map and routing unlocked');
    ok(g.teleportTo(lm.id) && w.surfaceAt(p.pos)==='dirt' && !p.speed,'teleport');
    const credits = g.credits;
    g.checkLandmarks(); ok(g.credits===credits,'no double pay');
    p.reset({x:lm.x,y:0,z:lm.z-4},0); p.speed=10; g.carVsBuildings();
    ok(p.speed<10,'station collision');
    p.reset(r.samples[0].pos,0); g.computeRoute(lm,lm.name);
    g.attachSave(other,save.read(other),save);
    ok(!g.nav && !route() && map()===hidden,'slot isolation');
    const initial = g.credits;
    p.reset(r.curve.getPointAt(.5),0); g.checkLandmarks(); g.checkLandmarks();
    ok(save.read(other).credits===initial+35+15,'station plus first landmark');
    g.attachSave(slot,save.read(slot),save);
    ok(route() && g.credits===credits,'reload');
    return { metres:Math.round(r.length), samples:r.samples.length, steps:lengths };
  });
  assert.deepEqual(issues, []);
  console.log(layout, result);
});
