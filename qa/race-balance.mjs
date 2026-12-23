import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { visualSession } from './visual-session.mjs';

await visualSession('p47', async ({page,issues,outDir,layout}) => {
  const {rows,shopping,rate} = await page.evaluate(async () => {
    const { CAR_SPECS } = await import('/js/cars.js');
    const { paceProfile } = await import('/js/race-rules.js');
    const { eventReward } = await import('/js/economy.js');
    const { SaveManager } = await import('/js/save.js');
    const { RACE_REWARDS } = await import('/js/economy.js');
    const rows = [], g = game, car = g.player;
    // Fixed step pursuit driver. No pose injection, gate skips or collision overrides.
    for (const id of ['su7','ferrari','jeep392']) {
      car.applySpec(CAR_SPECS.find(s=>s.id===id));
      for (const ev of g.events.filter(e=>e.mode!=='collect')) {
        const key = ev.key || ev.mode;
        g.startMode(ev.mode,ev); g.state='running';
        car.wet = car.snow = 0;
        const route = ev.route || g.track;
        const cap = paceProfile(route,ev.mode==='offroad'?5:8);
        const input = {throttle:1,brake:0,steer:0};
        for (let i=0;i<15000 && g.state==='running';i++) {
          if (key!=='drag') {
            const d = g.raceProgress, v = Math.max(0,car.speed);
            const look = 6+v*.42;
            const t = (d+look)/route.length;
            const target = route.curve.getPointAt(route.closed?t%1:Math.min(1,t));
            const angle = Math.atan2(target.x-car.pos.x,target.z-car.pos.z)-car.yaw;
            input.steer = -Math.max(-1,Math.min(1,Math.sin(angle)*(2.5+v*.16)));
            const desired = Math.min(ev.mode==='offroad'?34:48,cap(d+2));
            input.throttle = Math.min(1,Math.max(0,(desired-v)*.6));
            input.brake = Math.min(1,Math.max(0,(v-desired)*.35));
          }
          g.update(1/30,input);
        }
        const seconds = +g.elapsed.toFixed(2), rank = g.rank;
        const points = eventReward(key,rank,false,{[key]:{win:true}});
        const gapM = rank ? Math.round(g.raceProgress - Math.max(...g.ais.map(ai=>ai.total))) : null;
        rows.push({id,key,seconds,rank,gapM,points,perMin:Math.round(points*60/(seconds+g.program.countdown)),state:g.state});
      }
    }
    // Steady-state budget excludes one-off awards, distance, menus and travel.
    const minutes = rows.filter(r=>r.rank<=1).map(r=>r.perMin).sort((a,b)=>a-b);
    const rate = minutes[Math.floor(minutes.length/2)];
    const shopping = CAR_SPECS.map(({id,price})=>({id,price,minutes:+(price/rate).toFixed(1)}));
    // Disposable visualSession profile only. Exercise real settlement and slot writes.
    const save = new SaveManager(), check = (pass,msg)=>{ if (!pass) throw Error(msg); };
    const lake = g.events.find(e=>e.key==='sprint_lakeside');
    const cfg = RACE_REWARDS[lake.key];
    for (const [i,legacy] of [{wins:1},{bestRank:1},{}].entries()) {
      check(save.write(i,{v:1,car:'ferrari',credits:i*60,raceLog:{[lake.key]:legacy},_migrated:1}), 'write slot');
    }
    const attach = i=>g.attachSave(i,save.read(i),save);
    const preview = ev=>{
      g.setPromptEvent(null); g.setPromptEvent(ev);
      return document.getElementById('ep-desc').textContent;
    };
    const settle = (ev,time,rank,points)=>{
      g.startMode(ev.mode,ev); g.state='running'; g.elapsed=time; g.race.rank=rank;
      g.finish();
      check(document.getElementById('res-line').textContent.includes(`+${points} 积分`),'reward breakdown');
      const before = save.exportSlot(g.slotId), balance = g.credits;
      g.finish();
      check(balance===g.credits && save.exportSlot(g.slotId)===before,'duplicate settlement');
    };
    for (const i of [0,1,2]) {
      attach(i);
      check(g.credits===i*60 && preview(lake).includes('首胜')===(i===2),'legacy or slot isolation');
      if (i===2) {
        const spec = CAR_SPECS.find(s=>s.id==='su7');
        check(g.buy(spec) && !g.buy(spec) && !g.buy(CAR_SPECS.find(s=>s.id==='concept')),'purchase');
        attach(i); check(g.owns(spec.id) && g.credits<spec.price,'purchase saved');
      }
      settle(lake,24,1,cfg.base+(i===2?cfg.firstWin:0));
      attach(i); check(!preview(lake).includes('首胜'),'first win shown twice');
      settle(lake,25,1,cfg.base);
    }
    const drag = g.events.find(e=>e.mode==='drag');
    for (const [time,mult] of [[17,2],[17,1],[18,1],[16,2]]) settle(drag,time,0,RACE_REWARDS.drag.base*mult);
    for (const i of [0,1,2]) {
      attach(i);
      check(g.owns('su7')===(i===2) && g.raceLog[lake.key].wins===(i===2?2:3) &&
        (g.raceLog.drag?.plays ?? 0)===(i===2?4:0),'cross-slot leak');
    }
    return {rows,shopping,rate};
  });
  console.table(rows);
  console.log(`Median repeat credits/min: ${rate}`);
  console.table(shopping);
  await writeFile(`${outDir}/${layout}.json`,JSON.stringify(rows,null,2));
  assert.equal(rows.length,27);
  assert.ok(rows.every(row=>row.state==='finished'));
  assert.ok(rows.filter(r=>r.rank<=1).every(r=>r.perMin>=40 && r.perMin<=75),'repeat payout outside target');
  assert.deepEqual(issues,[]);
});
