import assert from 'node:assert/strict';
import {visualSession} from './visual-session.mjs';

await visualSession('p50',async ({page,layout,issues,outDir})=>{
  const stats = await page.evaluate(async ()=>{
    const {AICar} = await import('/js/car.js');
    const {trafficTargets} = await import('/js/traffic.js');
    const {citySignal,createTrafficSignals} = await import('/js/traffic-maneuvers.js');
    const {createCityTrafficRouting} = await import('/js/traffic-routing.js');
    const w=game.world, road=w.highway, dt=1/30;
    let checks=0;
    function ok(test,label) { if(!test) throw Error(label); checks++; }
    const fleet = Array.from({length:3},()=>new AICar(0x557788,-7.5,30,null,road,1,0));
    const [fast,slow,blocker] = fleet;
    function place(car,d,dir,v,lane=-7.5) {
      Object.assign(car,{total:d,dir,speed:v,baseSpeed:v,lane,changeWait:0,changeTo:0,changeFrom:0,indicator:0,reaction:0});
      car.placeOn(road); car.group.visible=true;
    }
    const zones=road.passingBlocked,n=zones.length;
    const safe = zones.findIndex((flag,i)=>!flag && i>0 && Array.from({length:120},(_,j)=>zones[(i+j)%n]).every(v=>!v));
    ok(safe>=0,'no safe stretch');
    const start=safe/n*road.length;
    const pair=[fast,slow];
    const run=(cars,wet=0,player=null)=>{
      trafficTargets(cars,w.lights,w.signalAt,wet,dt,player);
      for (const c of cars) c.updateTraffic(dt,c.route);
    };
    const setup=(d=start,dir=1)=>{place(fast,d,dir,33);place(slow,d+36*dir,dir,23);};
    setup(); place(blocker,start-31,1,42,-2.6); run(fleet);
    ok(!fast.changeTo,'fast rear car');
    setup(); place(blocker,start+10,1,25,-2.6); run(fleet);
    ok(!fast.changeTo,'occupied destination');
    setup();run(pair);ok(fast.indicator===1 && fast.lane===-7.5,'pre-signal');
    place(blocker,start+1,1,30,-2.6);run(pair,0,{pos:blocker.pos,yaw:blocker.yaw,speed:30});
    ok(!fast.changeTo && !fast.indicator && fast.lane===-7.5,'abort for player');
    setup(.125*road.length);run(pair);ok(!fast.changeTo,'ramp exclusion');
    setup();fast.patient=true;fast.baseSpeed=26;run(pair);ok(!fast.changeTo,'patient');fast.patient=false;
    const passes=[];
    for(const dir of [1,-1]) for(const wet of [0,.85]) {
      setup(start+(dir<0?450:0),dir);
      let out=false,back=false,min=Infinity,maxStep=0,finished=0;
      for(let i=0;i<900;i++) {
        const prev=fast.lane;
        run(pair,wet);
        if (i<24 && fast.lane!==-7.5) throw Error('premature lateral motion');
        maxStep=Math.max(maxStep,Math.abs(prev-fast.lane));
        min=Math.min(min,fast.pos.distanceTo(slow.pos));
        if(!w.surfaceAt(fast.pos) || fast.lane> -2.59 || fast.lane< -7.51) throw Error('off road');
        if(fast.lane===-2.6) out=true;
        if(fast.indicator===-1) back=true;
        if(out && back && fast.lane===-7.5 && (fast.total-slow.total)*dir>10){finished=(i+1)*dt;break;}
      }
      passes.push({dir,wet,min,maxStep,finished});
      ok(finished && min>4 && maxStep<.13 && !fast.indicator,JSON.stringify(passes));
    }
    const routes=createCityTrafficRouting(w,game.navGraph);
    for(const route of [w.cityRoute,...routes.alternatives.map(a=>a.route)]) {
      const ends=route.curve.getCurveLengths();
      for(let i=1;i<ends.length;i+=2) for(const dir of route.closed?[1,-1]:[1]) {
        const car={route,dir,speed:12,total:dir===1?ends[i-1]-10:ends[i]+10};
        ok(citySignal(car)===-dir,'turn lead');
        car.total=dir===1?ends[i]+2:ends[i-1]-2;
        ok(citySignal(car)===0,'turn end');
      }
    }
    const stage=scene.clone(false);
    const blink=createTrafficSignals(stage,pair,w), lights=stage.getObjectByName('traffic-indicators');
    setup();run(pair);camera.position.copy(fast.pos);blink(dt,camera);
    ok(lights.visible && lights.count===2,'two lamps');blink(.4,camera);ok(!lights.visible,'off interval');
    blink(.35,camera);ok(lights.visible,'next flash');camera.position.x+=110;blink(dt,camera);ok(!lights.visible,'culling');
    // Render real city vehicle and production batch in a fixed close chase view.
    const taxi=game.traffic.find(c=>c.route===w.cityRoute);
    taxi.total=w.cityRoute.curve.getCurveLengths()[0]-12; taxi.dir=1; taxi.speed=12; taxi.placeOn(w.cityRoute);
    taxi.blinkTime=0; game.update=()=>0;
    game.player.reset(taxi.pos.clone().addScaledVector(taxi._side,4),taxi.yaw);
    game.player.group.visible=false;
    document.getElementById('toast').style.display='none';
    const render=composer.render.bind(composer);
    composer.render=(...args)=>{
      game.player.group.visible=false;
      camera.position.copy(taxi.pos); camera.position.y+=1.7; camera.position.z+=6;
      camera.lookAt(taxi.pos.x,taxi.pos.y+.65,taxi.pos.z);
      taxi.blinkTime=0;
      render(...args);
    };
    return {checks,passes};
  });
  console.log(layout,stats);
  await page.waitForFunction(()=>scene.getObjectByName('traffic-indicators').visible);
  await page.screenshot({path:`${outDir}/${layout}.png`});
  assert.deepEqual(issues,[]);
});
