async () => {
 const THREE=await import('three');
 const {findRoute}=await import('/js/nav.js');
 const {angleDelta}=await import('/js/steering.js');
 const {roadOverlapsBox}=await import('/js/road-network.js');
 const g=game,w=g.world,p=g.player;
 const ok=(c,m)=>{if(!c)throw Error(m)};
 const signs=w.group.getObjectByName('world-wayfinding').children;
 ok(signs.filter(s=>s.name==='STOP').length===2&&signs.some(s=>s.name==='YIELD'),'missing junction sign');
 const marks=w.group.getObjectByName('regional-road-markings').geometry.attributes.position;
 for(let i=0;i<marks.count;i++)ok(w.surfaceAt({x:marks.getX(i),z:marks.getZ(i)})==='pave',`offroad marking ${i}`);
 ok(w.surfaceAt({x:887,z:358})===null,'old diagonal still paved');
 const route=findRoute(g.navGraph,1050,90,820,-376);
 ok(route&&!route.hops&&route.pts.some(p=>p.z<-125&&p.x>770&&p.x<834),'missing city/lake connection');
 const names=['eastConn','southConn','lakeRoad'];
 const checks=[];
 for(const name of names){
   const r=w[name];
   ok(!w.bldColliders.some(b=>roadOverlapsBox(r.samples,b.x,b.z,b.hw,b.hd,1)),`building on ${name}`);
   for(let i=2;i<r.samples.length-2;i++){
     const {pos,tan,side,w:width}=r.samples[i];
     ok(tan.dot(r.samples[i+1].tan)>.99,`${name} abrupt turn ${i}`);
     for(const offset of [-width/2+.25,0,width/2-.25]){
       const q=pos.clone().addScaledVector(side,offset);
       ok(w.surfaceAt(q)==='pave'&&Math.abs(w.heightAt(q)-pos.y)<.11,`${name} incorrect surface/deck ${i}`);
     }
   }
   if(name!=='lakeRoad'){
     const j=w.highway.samples.find(s=>s.pos.distanceTo(r.samples.at(-1).pos)<.02);
     ok(j&&Math.abs(j.tan.dot(r.samples.at(-1).tan))<.02,`${name} junction not perpendicular`);
   }
   for(const dir of [1,-1]) for(const wet of [0,.7]){
     g.startMode('free'); g.traffic.forEach(c=>{c.group.visible=false;c.pos.set(-2500,0,-2500);});
     const start=dir===1?8:r.length-14, finish=dir===1?r.length-(name==='lakeRoad'?10:12):8;
     const at=s=>r.curve.getPointAt(Math.max(0,Math.min(1,s/r.length)));
     const lane=s=>{const q=at(s),t=r.curve.getTangentAt(s/r.length);return q.add(new THREE.Vector3(-t.z,0,t.x).multiplyScalar(2.15*dir));};
     const pt=lane(start),t=r.curve.getTangentAt(start/r.length);pt.y=g.heightAt(pt);
     p.reset(pt,Math.atan2(t.x*dir,t.z*dir));p.wet=wet;p.speed=5;
     let best=start,maxError=0,steps=0;
     for(;steps<4800&&dir*(finish-best)>2.8;steps++){
       let d2=Infinity;
       const old=best;
       for(let s=Math.max(0,old-4);s<=Math.min(r.length,old+4);s+=.5){const q=lane(s);const d=(q.x-p.pos.x)**2+(q.z-p.pos.z)**2;if(d<d2){d2=d;best=s;}}
       maxError=Math.max(maxError,Math.sqrt(d2));
       const aim=lane(Math.min(r.length-.1,Math.max(.1,best+dir*(6+p.speed*.38))));
       const err=angleDelta(p.yaw,Math.atan2(aim.x-p.pos.x,aim.z-p.pos.z));
       const speed=Math.min(name==='lakeRoad'?16:19,Math.sqrt(5*Math.max(9,dir*(finish-best))));
       g.update(1/60,{steer:Math.max(-1,Math.min(1,-err*2.6)), throttle:Math.max(0,Math.min(1,(speed-p.speed)*.28)),brake:p.speed>speed+.9,handbrake:false});
       for(const c of g.traffic){c.group.visible=false;c.pos.set(-2500,0,-2500);}
       ok(!p.offroad&&d2<9,`${name}/${dir}/${wet} left lane at ${best}: ${d2}`);
     }
     ok(steps<4800,`${name}/${dir}/${wet} did not finish`);
     checks.push([name,dir,wet,+(steps/60).toFixed(2),+maxError.toFixed(2)]);
   }
 }
 g.toMenu(); return {signs: signs.filter(s=>s.isMesh).map(s=>s.name), marks:marks.count,checks};
}
