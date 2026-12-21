import * as THREE from 'three';
import { boxBatch } from './scene-detail.js';

// Only dress the north/south walls; the existing P10 shops use east/west walls.
// Stack signs, canopies and shop counters in one atlas, not one texture per shop.
export function dressBlocks(world, mobile) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  const names = ['晨光花房   /   FLORA', '街角咖啡   /   ROAST', '城市书局   /   BOOKS', '沿途单车   /   CYCLE'];
  const palette = ['#286353','#a44f35','#244665','#a07230'];
  for (let i=0; i<4; i++) {
    const y = i*256;
    ctx.fillStyle = palette[i]; ctx.fillRect(0,y,1024,256);
    ctx.fillStyle = '#fff3cd'; ctx.font='bold 52px sans-serif'; ctx.textAlign='center';
    ctx.fillText(names[i],512,y+64);
    ctx.fillStyle = '#182931'; ctx.fillRect(0,y+82,1024,174);
    for (let j=0;j<8;j++) {
      const x = 10+j*127;
      const glow = ctx.createLinearGradient(0,y+88,0,y+220);
      glow.addColorStop(0,'#ffdf9e'); glow.addColorStop(1,'#543a2e');
      ctx.fillStyle = glow; ctx.fillRect(x,y+90,114,151);
      for (let k=0;k<5;k++) {
        const h = 14 + (j*7+k*13+i*11)%31;
        ctx.fillStyle = k%2 ? palette[i] : '#453929'; ctx.fillRect(x+6+k*21,y+206-h,16,h);
      }
      ctx.fillStyle='#2d2726';ctx.fillRect(x,y+206,114,9);
      ctx.fillRect(x+53,y+90,5,151);
    }
    // Recessed double doors, kick plates and pulls break the run of display bays.
    ctx.fillStyle='#202629'; ctx.fillRect(434,y+84,156,172);
    for (const x of [442,516]) {
      ctx.fillStyle='#415358'; ctx.fillRect(x,y+91,66,155);
      ctx.fillStyle='#b6a381'; ctx.fillRect(x,y+92,66,18);
      ctx.fillStyle='#eed9ab'; ctx.fillRect(x<500?x+53:x+9,y+157,4,32);
      ctx.fillStyle='#888478'; ctx.fillRect(x,y+230,66,15);
    }
  }
  const pos=[], uv=[], indices=[], boxes=[], colors=[];
  function box(row,color) { boxes.push(row); colors.push(color); }
  for (const [i,b] of world.bldColliders.entries()) {
    if (mobile && i%2) continue;
    const side = Math.sign(Math.round((b.z-90)/130)*130 + 90-b.z) || 1;
    const z = b.z + side*b.hd, w = Math.min(11,b.hw*1.27), x=b.x;
    if ([-.5,0,.5].some(k=>world.onAnyRoad({x:x+w*k,z:z+side*1.1}))) continue;
    const label = (i*3 + Math.floor(b.x)) & 3;
    const left=x-side*w/2, right=x+side*w/2, face=z+side*.075, n=pos.length/3;
    pos.push(left,.04,face,right,.04,face,right,3.2,face,left,3.2,face);
    const top=1-label*.25-.002, bottom=top-.246;
    uv.push(0,bottom,1,bottom,1,top,0,top);
    indices.push(n,n+1,n+2,n,n+2,n+3);
    box([x,.032,z+side*.59,w+.36,.064,1.18],0x938c80);
    box([x,2.28,z+side*.5,w+.18,.12,1],Number('0x'+palette[label].slice(1)));
    box([x,2.19,z+side*.99,w+.18,.12,.045],0xf0cda2);
    if (!mobile) for (const sign of [-1,1]) {
      const px = x+sign*(w*.5-.5);
      box([px,.24,z+side*.53,.86,.48,.64],0x836954);
      box([px,.63,z+side*.53,.91,.36,.69],0x496632);
    }
  }
  if (!indices.length) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geo.setIndex(indices); geo.computeVertexNormals();
  const map=new THREE.CanvasTexture(canvas); map.colorSpace=THREE.SRGBColorSpace; map.anisotropy=4;
  const mat=new THREE.MeshStandardMaterial({map,emissiveMap:map,emissive:0xffffff,roughness:.56});
  const shops=new THREE.Mesh(geo,mat); shops.name='neighbourhood-shops'; shops.receiveShadow=true;
  world.group.add(shops);
  const batch=boxBatch(world.group,'neighbourhood-awnings',new THREE.MeshStandardMaterial({roughness:.78}),boxes);
  const tint=new THREE.Color();
  colors.forEach((c,i)=>batch.setColorAt(i,tint.setHex(c)));
  return mat;
}

// One additive footprint batch instead of a point light per lamp. The depth test
// keeps the light behind cars and walls; no shadow maps or depth writes.
export function streetPools(parent, lamps) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const falloff = ctx.createRadialGradient(64,64,0,64,64,64);
  falloff.addColorStop(0,'rgba(255,255,255,.95)');
  falloff.addColorStop(.45,'rgba(255,255,255,.34)');
  falloff.addColorStop(1,'rgba(255,255,255,0)');
  ctx.fillStyle = falloff; ctx.fillRect(0,0,128,128);
  const mat = new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(c),color:0xffbf79,
    transparent:true, depthWrite:false, blending:THREE.AdditiveBlending, fog:false});
  const geo = new THREE.PlaneGeometry(15,15).rotateX(-Math.PI/2);
  const pools = new THREE.InstancedMesh(geo,mat,lamps.length);
  const matrix = new THREE.Matrix4();
  lamps.forEach(([x,z],i)=>pools.setMatrixAt(i,matrix.makeTranslation(x,.134,z)));
  pools.name = 'city-lamp-pools';
  pools.userData.skipGBuffer = true;
  pools.renderOrder = -1;
  parent.add(pools);
  return pools;
}
