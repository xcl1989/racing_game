import assert from 'node:assert/strict';
import { visualSession } from './visual-session.mjs';

await visualSession('p52', async ({ page, layout, issues }) => {
  await page.waitForFunction(() => !document.getElementById('loading'));
  const results = await page.evaluate(async () => {
    const { CAR_SPECS } = await import('/js/cars.js');
    const { carTone } = await import('/js/strings.js');
    const p = game.player, original = p.spec;
    const check = (value, msg) => { if (!value) throw Error(msg); };
    // Use the real player integrator on a uniform surface, independent of traffic and road edges.
    const ground = { off: false, hint: 0, surf: 'pave' };
    const track = { isOffroad: () => ground, samples: game.track.samples,
      distToStrip: () => Infinity, strip: game.track.strip };
    const origin = p.pos.clone().set(0,0,0);
    function run(spec, wet, steer = 0, snow = 0, surface = 'pave', hz = 60) {
      p.spec = spec; p.reset(origin, 0); p.wet = wet; p.snow = snow;
      ground.off = surface === 'grass'; ground.surf = surface;
      p.speed = steer ? 18 : 0;
      const ctrl = { steer, throttle: 1, brake: 0, handbrake: false };
      let peak = 0;
      for (let i=0; i<hz*(steer ? 1 : 2); i++) {
        p.update(1/hz,ctrl,track);
        peak = Math.max(peak,Math.abs(p.slip));
        check(p.drive.accel >= 0 && p.drive.accel <= spec.accel*.4+.001 && p.drive.align>0,'force envelope');
      }
      check(Number.isFinite(p.yaw+p.speed+peak) && p.speed>0,`${spec.id} invalid state`);
      return { speed:p.speed, yaw:Math.abs(p.yaw), slip:peak };
    }
    const counts = { FWD:0, RWD:0, AWD:0 };
    for (const spec of CAR_SPECS) {
      const {frontShare:f,diffLock:l} = spec;
      check(f>=0 && f<=1 && l>=0 && l<=1, spec.id);
      counts[f===1?'FWD':f===0?'RWD':'AWD']++;
      check(carTone(spec.tone,200,f).includes(f===1?'前驱':f===0?'后驱':'四驱'),'shop');
      for (const surface of ['pave','dirt','grass']) {
        for (const [wet,snow] of [[0,0],[1,0],[.45,1]]) {
          const left = run(spec,wet,-.5,snow,surface), right = run(spec,wet,.5,snow,surface);
          check(Math.abs(left.yaw-right.yaw)<1e-6 && left.slip<.4,'symmetry or slip');
        }
      }
    }
    // Hold acceleration, tires, chassis and diff constant; vary the split only.
    const base = { ...CAR_SPECS[0], accel:38, grip:1, diffLock:.5 };
    const rows = [1,0,.5].map(frontShare => {
      const spec = { ...base, frontShare };
      const dry = run(spec,0), wet = run(spec,1), turn = run(spec,1,.5);
      check(wet.speed<=dry.speed && wet.yaw===0,'straight grip');
      for (const hz of [30,120]) check(Math.abs(run(spec,1,.5,0,'pave',hz).yaw/turn.yaw-1)<.05,'frame rate');
      return {frontShare, dry:dry.speed*3.6, wet:wet.speed*3.6, yaw:turn.yaw, slip:turn.slip};
    });
    const [f,r,a] = rows;
    check(f.wet < r.wet && r.wet < a.wet,'launch ordering');
    check(f.yaw < a.yaw && a.yaw < r.yaw && f.slip < a.slip && a.slip < r.slip,JSON.stringify(rows));
    const locked = run({...base,frontShare:0,diffLock:1},1,.5);
    const open = run({...base,frontShare:0,diffLock:0},1,.5);
    check(locked.speed>open.speed+.2,'limited slip exit traction');
    p.reset(origin,0); p.speed=18;
    p.update(1/60,{steer:.5,throttle:0,brake:0},track);
    check(p.drive.turn===1 && p.drive.align===1 && p.drive.accel===0,'coast neutral');
    for (let i=0;i<60;i++) p.update(1/60,{steer:.1,throttle:1,brake:0},track);
    check(p.drive.turn===1 && p.drive.align===1,'small steering stability');
    p.reset(origin,0); p.speed=-5;
    p.update(1/60,{steer:.6,throttle:1,brake:0},track);
    check(p.drive.turn===1 && p.drive.align===1,'reverse neutral');
    p.spec = original;
    return { counts, rows, diffGain:locked.speed-open.speed };
  });
  assert.deepEqual(issues, []);
  console.log(layout, results);
});
