async () => {
const { findRoute }=await import('/js/nav.js');
const { crossingFraction, raceFinishDistance }=await import('/js/race-rules.js');
const { trafficTargets }=await import('/js/traffic.js');
const g=game, w=g.world, graph=g.navGraph, V=(x,y,z)=>g.player.pos.clone().set(x,y,z);
const ok=(cond,msg)=>{if(!cond)throw Error(msg)};
const s=g.world.roads.map(r=>[r.id,r.samples.length]);
const comp=[];const visited=new Set();
for(let i=0;i<graph.size;i++)if(!visited.has(i)){
 const q=[i], names=new Set(); visited.add(i);
 for(let j=0;j<q.length;j++){names.add(graph.roadOf[q[j]]);for(const e of graph.adj[q[j]])if(!visited.has(e.to)){visited.add(e.to);q.push(e.to)}}
 comp.push({size:q.length,names:[...names]});
}
let checked=0, bad=[];
for(let i=0;i<graph.size;i++)for(const e of graph.adj[i]){
 if(['strip','circuit'].includes(graph.roadOf[i]))continue;
 const j=e.to;
 for(let k=0;k<=8;k++){
  const t=k/8,x=graph.px[i]+(graph.px[j]-graph.px[i])*t,z=graph.pz[i]+(graph.pz[j]-graph.pz[i])*t;
  checked++;
  if(!w.surfaceAt({x,z}))bad.push([graph.roadOf[i],graph.roadOf[j],x,z]);
 }
}
ok(comp.length===3 && comp[0].names.length===33 && comp[0].names.includes('relay'),'island topology');
ok(graph.rejected.length===0 && !bad.length,'junction or unpaved edge');
const directed=['ramp0','ramp1','roundabout','summitRing'];
for(let i=0;i<graph.size;i++)for(const e of graph.adj[i]){
 if(directed.includes(graph.roadOf[i]) && graph.roadOf[i]===graph.roadOf[e.to])
  ok(!graph.adj[e.to].some(back=>back.to===i),'one-way edge');
}
ok(!findRoute(graph,g.track.startPos.x,g.track.startPos.z,1050,350),'isolated venue route');
const deckChecks=w.country.samples.filter(({pos})=>Math.abs(pos.x+900)<33);
ok(deckChecks.length>8 && deckChecks.every(({pos})=>Math.abs(w.heightAt(pos)-pos.y)<.24),'two river bridges follow deck');
ok(g.heightAt(V(520,0,-600))>=.02,'drag strip height');
const routes=w.guide.filter(r=>r.target).map(({name,target})=>[name,findRoute(graph,1050,310,target.x,target.z)?.pts.length||null]);
ok(routes.every(r=>r[1]>0),'regional route');
const old=g.player.update, drive={steer:0,throttle:1,brake:0};
const tick=(dt=1/30)=>g.update(dt,drive);
// Run the actual event state machine against sub-frame pose samples of each route.
let p1;
g.player.update=function(){this.pos.copy(p1);this.speed=90;this.offroad=false;return {};};
const advance=p=>{p1=p;tick()};
let events=[];
for(const ev of g.events){
 if(ev.mode==='collect')continue;
 g.startMode(ev.mode,ev);g.state='running';
 const R=g.sprint?.R||g.track;
 if(ev.mode==='drag'){
   const y=g.dragGate.pos.z;
   g.player.pos.set(540,0,y+1);advance(V(540,0,y-1));ok(g.state==='running','drag off lane');
   g.player.pos.set(520,0,y-1);advance(V(520,0,y+1));ok(g.state==='running','drag reverse');
   const collide=g.carVsBuildings;
   g.carVsBuildings=()=>{g.player.pos.z=y-1};
   g.player.pos.z=y+1;advance(V(520,0,y+.2));ok(g.state==='running','collision pushed through gate');
   g.carVsBuildings=()=>{g.player.pos.z=y+1};
   g.player.pos.z=y+1;advance(V(520,0,y-1));ok(g.state==='finished','driven finish followed by collision');
   g.carVsBuildings=collide;
 }else{
  const gate=(g.sprint?.cps||g.track.raceGates)[0];
  const pos=gate.pos, tan=gate.tan, side=V(tan.z,0,-tan.x);
  ok(crossingFraction(pos.clone().addScaledVector(tan,3),pos.clone().addScaledVector(tan,-3),gate)===null,'reverse gate');
  ok(crossingFraction(pos.clone().addScaledVector(tan,-3).addScaledVector(side,12),pos.clone().addScaledVector(tan,3).addScaledVector(side,12),gate)===null,'outside gate');
  g.player.pos.copy(pos).addScaledVector(tan,10);advance(pos.clone().addScaledVector(tan,12));ok(g.nextGate===0,'missed gate');
  const pre=R.curve.getPointAt(0.68 * gate.distance/R.length);
  g.player.pos.copy(pre);advance(pre);ok(g.raceProgress>gate.distance*.6,'reacquire progress inside checkpoint sector');
  g.player.pos.copy(R.curve.getPointAt(10/R.length));
  g.ais.forEach(ai=>{ai.reaction=999;ai.group.visible=false});
  const laps=g.program.laps||1;
  let sawSecondLap=false;
  for(let d=11;d<=R.length*laps+5&&g.state==='running';d+=3){
   advance(R.curve.getPointAt(R.closed?(d%R.length)/R.length:Math.min(1,d/R.length)));
   if(ev.key==='race_city'&&g.lap===2&&!sawSecondLap){
    ok(g.state==='running'&&g.nextGate===0&&g.sprint.nextCp===0,'city lap 1 resets checkpoint without finishing');
    ok(document.querySelector('#lap-val').textContent==='2 / 2'&&document.querySelector('#lap-box').style.display==='block','city lap HUD');
    ok(document.querySelector('#collect-val').textContent==='0 / 4','city lap checkpoint HUD');
    sawSecondLap=true;
   }
  }
  if(ev.key==='race_city')ok(sawSecondLap&&g.lap===2&&g.raceProgress===2*R.length,'city player completes exactly two laps');
  ok(g.state==='finished',`${ev.key||ev.mode} finish lap ${g.lap} gate ${g.nextGate}`);
 }
 events.push([ev.key||ev.mode,Math.round(g.elapsed*10)/10,g.rank]);
}
g.startMode('collect');g.state='running';
for(const ring of g.rings)advance(ring.position.clone().setY(0));
ok(g.state==='finished' && g.collected===14,'collection finish');
g.startMode('collect');ok(g.rings.every(r=>r.visible&&!r.userData.done),'collection reset');
events.push(['collect',14]);
g.player.update=old;
g.startMode('drag');g.state='running';for(let i=0;i<2400&&g.state==='running';i++)tick();
ok(g.state==='finished','real physics drag finish');events.push(['physical drag',g.elapsed,g.topSpeed*3.6]);
// AI field simulation with the same controller and route geometry as the game.
const aiResults=[];
for(const ev of g.events.filter(e=>e.mode==='race'||e.route)){
 g.startMode(ev.mode,ev);
 const R=ev.route||g.track, finish=raceFinishDistance(R,g.program,g.sprint?.cps.at(-1).distance);
 if(ev.key==='race_city')ok(finish===2*R.length,'city AI must complete two laps');
 if(ev.key==='sprint_summit')ok(g.sprint.cps.length===6&&!R.closed,'summit is a six-gate point-to-point event');
 let n=0, roadMiss=0, colliderMiss=0, waterMiss=0, minGap=999;
 while(g.ais.some(a=>a.finishTime==null)&&n<15000){
   n++;const snapshot=g.ais.map(a=>({total:a.total,speed:a.speed,lane:a.lane,finishTime:a.finishTime}));
   g.ais.forEach((a,i)=>a.updateRace(1/30,R,snapshot.filter((_,j)=>i!==j),0.65,n/30,finish));
   if(n%8===0) for(const a of g.ais){
    if(ev.key&&ev.mode!=='offroad'&&!w.surfaceAt(a.pos))roadMiss++;
    if(w.heightAt(a.pos)<-1.2&&!w.surfaceAt(a.pos))waterMiss++;
    if(w.bldColliders.some(b=>Math.abs(a.pos.x-b.x)<b.hw+1&&Math.abs(a.pos.z-b.z)<b.hd+1))colliderMiss++;
   }
   for(let i=0;i<g.ais.length;i++)for(let j=i+1;j<g.ais.length;j++)if(g.ais[i].finishTime==null&&g.ais[j].finishTime==null)minGap=Math.min(minGap,g.ais[i].pos.distanceTo(g.ais[j].pos));
 }
 ok(g.ais.every(a=>Number.isFinite(a.finishTime)),`AI DNF ${ev.key||ev.mode}`);
 ok(!roadMiss && !colliderMiss && !waterMiss && minGap>2.6,`AI clearance ${ev.key||ev.mode} road=${roadMiss} col=${colliderMiss} water=${waterMiss} gap=${minGap.toFixed(2)} n=${n} fin=${g.ais.map(a=>a.finishTime?.toFixed(1))} tot=${g.ais.map(a=>a.total.toFixed(0))} lanes=${g.ais.map(a=>a.lane.toFixed(1))} finish=${finish.toFixed(0)} len=${R.length.toFixed(0)}`);
 aiResults.push([ev.key||ev.mode,g.ais.map(a=>+a.finishTime.toFixed(2)),roadMiss,colliderMiss,waterMiss,+minGap.toFixed(2)]);
}
g.startMode('free');g.player.reset(V(1050,0,310),0);
const fleet=[...g.traffic,...g.ais], routeStats={};
let maxJump=0, jumpInfo, redConflict=0;
for(let k=0;k<18000;k++){
 w.update(1/30);
 trafficTargets(fleet,w.lights,w.signalAt,0.5);
 for(const l of w.lights)if(w.signalAt(l,'x')!==0&&w.signalAt(l,'z')!==0)redConflict++;
 for(const c of fleet){
   const old=c.pos.clone(),dir=c.dir;c.updateTraffic(1/30,c.route);
   const jump=c.pos.distanceTo(old);
   let {id}=c.route;id||=w.roads.find(r=>r.curve===c.route.curve)?.id|| (c.route===g.track?'circuit':c.route===w.cityRoute?'city':'commute');
   if(jump>maxJump){maxJump=jump;jumpInfo=[id,k,old.toArray(),c.pos.toArray(),dir,c.dir,c.turn];}
   const stats=routeStats[id]||={off:0,checked:0,turns:0,wall:0};
   if(dir!==c.dir)stats.turns++;
   if(k%30)continue;
   stats.checked++;
   if(id!=='circuit'&&!w.surfaceAt(c.pos))stats.off++;
   if(w.bldColliders.some(b=>Math.abs(c.pos.x-b.x)<b.hw&&Math.abs(c.pos.z-b.z)<b.hd))stats.wall++;
 }
}
ok(redConflict===0,'conflicting greens');
ok(maxJump<2.5,'unexpected traffic jump');
ok(Object.values(routeStats).every(s=>s.off===0 && s.wall===0),'traffic path intrusion');
g.toMenu();
return {s,comp,junctions:graph.junctions.length,rejected:graph.rejected,checked,deckChecks:deckChecks.length,badCount:bad.length,bad:bad.slice(0,8),routes,events,aiResults,traffic:{cars:fleet.length,maxJump,jumpInfo,routeStats,redConflict}};
}
