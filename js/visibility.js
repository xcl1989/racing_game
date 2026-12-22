import * as THREE from 'three';

// World-space batches only. Keep the original layout on CPU and upload a compact
// prefix only when the camera changes cells. Near cells include off-screen casters.
function partition(mesh, range) {
  const stride = 96, cells = new Map();
  const matrices = mesh.instanceMatrix.array, colors = mesh.instanceColor?.array;
  for (let i=0; i<mesh.count; i++) {
    const x = Math.floor(matrices[16*i+12]/stride), z = Math.floor(matrices[16*i+14]/stride);
    const key = `${x}:${z}`;
    if (!cells.has(key)) cells.set(key, { x:(x+.5)*stride, z:(z+.5)*stride, indices:[] });
    cells.get(key).indices.push(i);
  }
  const tiles = [...cells.values()];
  // Allocate for the densest possible camera neighbourhood, not the entire map.
  const radius = range + stride*.71;
  // Bound every possible neighbourhood by its containing tile centre plus
  // half a tile diagonal. Only nonempty neighbours can contribute instances.
  const diameter = Math.ceil(radius/stride + .71);
  const counts = new Map();
  let capacity = 0;
  for (const tile of tiles) {
    const cx = Math.floor(tile.x/stride), cz = Math.floor(tile.z/stride);
    for (let x=-diameter;x<=diameter;x++) for (let z=-diameter;z<=diameter;z++) {
      if (x*x+z*z > (radius/stride+.71)**2) continue;
      const id = (cx+x)*1024 + cz+z;
      const sum = (counts.get(id)||0) + tile.indices.length;
      counts.set(id,sum);
      capacity = Math.max(capacity,sum);
    }
  }
  const attr = width => new THREE.InstancedBufferAttribute(new Float32Array(capacity*width),width)
    .setUsage(THREE.DynamicDrawUsage);
  mesh.instanceMatrix = attr(16);
  if (colors) mesh.instanceColor = attr(3);
  mesh.count = 0;
  mesh.frustumCulled = false;
  const upload = attribute => {
    attribute.clearUpdateRanges();
    if (mesh.count) attribute.addUpdateRange(0,mesh.count*attribute.itemSize);
    attribute.needsUpdate = true;
  };
  let lastX, lastZ, lastFar;
  return (pos, fogFar) => {
    const x = Math.round(pos.x/16)*16, z = Math.round(pos.z/16)*16;
    const far = Math.min(range,Math.ceil(fogFar/32)*32);
    if (x === lastX && z === lastZ && lastFar === far) return;
    lastX=x; lastZ=z; lastFar=far;
    const limit = (far + stride*.71)**2;
    let count = 0;
    for (let t=0;t<tiles.length;t++) {
      const tile = tiles[t];
      if ((tile.x-x)**2 + (tile.z-z)**2 > limit) continue;
      for (let j=0;j<tile.indices.length;j++) {
        const i = tile.indices[j];
        for (let k=0;k<16;k++) mesh.instanceMatrix.array[count*16+k] = matrices[i*16+k];
        if (colors) for (let k=0;k<3;k++) mesh.instanceColor.array[count*3+k] = colors[i*3+k];
        count++;
      }
    }
    mesh.count = count;
    if (!count) return;
    upload(mesh.instanceMatrix);
    if (colors) upload(mesh.instanceColor);
  };
}

// A single low-poly silhouette for cars that project to only a few pixels.
// The dark side windows and lower trim are vertex colors, not additional draws.
function trafficProxy(capacity) {
  const points=[], colors=[], indices=[];
  for (const [y,w,front,rear,light] of [[.10,.85,2,-2,.18],[.38,.94,2.18,-2.18,1],
    [.78,.89,2.08,-2.08,1],[.86,.84,1.05,-1.5,.42],[1.36,.68,.47,-1.05,.25],[1.4,.64,.44,-1,1]]) {
    const n = points.length/3;
    points.push(-w,y,rear,w,y,rear,w,y,front,-w,y,front);
    for (let j=0;j<4;j++) {
      colors.push(light,light,light);
      if (n) {
        const a=n+j, b=n+(j+1)%4;
        indices.push(a-4,a,b,b,b-4,a-4);
      }
    }
  }
  const n=points.length/3-4;
  indices.push(n,n+3,n+2,n,n+2,n+1);
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geo.setIndex(indices); geo.computeVertexNormals();
  const proxy=new THREE.InstancedMesh(geo,new THREE.MeshLambertMaterial({vertexColors:true}),capacity);
  proxy.name='distant-traffic'; proxy.frustumCulled=false; proxy.count=0;
  proxy.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return proxy;
}

export function installVisibility(scene, cars, mobile) {
  const update = [];
  for (const mesh of scene.children) {
    if (mesh.isInstancedMesh && mesh.userData.range) {
      update.push(partition(mesh,mesh.userData.range[mobile ? 1 : 0]));
    }
  }
  const proxy = trafficProxy(cars.length);
  scene.add(proxy);
  const distant = new Uint8Array(cars.length), hidden = [];
  const color = new THREE.Color(), frustum = new THREE.Frustum(), matrix = new THREE.Matrix4();
  const proxyMat = new THREE.Matrix4(), proxyScale = new THREE.Vector3();
  const bounds = new THREE.Sphere(new THREE.Vector3(),4);
  const previousBefore = scene.onBeforeRender, previousAfter = scene.onAfterRender;
  scene.onBeforeRender = function(renderer, root, camera, target) {
    previousBefore.call(this,renderer,root,camera,target);
    const pos = camera.position, far = Math.min(camera.far,scene.fog.far);
    if (!scene.overrideMaterial) {
      for (let i=0;i<update.length;i++) update[i](pos,far);
      proxy.count=0;
      frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
    }
    const distance = (mobile ? 135 : 185) * Math.max(1,camera.projectionMatrix.elements[5]/1.65);
    for (let i=0;i<cars.length;i++) {
      const car=cars[i], group=car.group;
      if (!group.visible) continue;
      const d2=group.position.distanceToSquared(pos);
      const limit=distance * (distant[i] ? .90 : 1);
      distant[i]=d2>limit*limit ? 1 : 0;
      if (!distant[i]) continue;
      // Only hide the original during render. The AI, map and collisions depend on visible.
      hidden.push(group); group.visible=false;
      if (scene.overrideMaterial || d2>(far+4)**2 || !frustum.intersectsSphere(bounds.set(group.position,4))) continue;
      if (group.userData.proxyScale) {
        const [sx, sy, sz] = group.userData.proxyScale;
        proxyMat.copy(group.matrixWorld).scale(proxyScale.set(sx, sy, sz));
        proxy.setMatrixAt(proxy.count, proxyMat);
      } else {
        proxy.setMatrixAt(proxy.count, group.matrixWorld);
      }
      proxy.setColorAt(proxy.count++,color.setHex(car.color));
    }
    if (!scene.overrideMaterial && proxy.count) {
      proxy.instanceMatrix.needsUpdate=true;
      proxy.instanceColor.needsUpdate=true;
    }
  };
  scene.onAfterRender = function(renderer,root,camera) {
    for (let i=0;i<hidden.length;i++) hidden[i].visible=true;
    hidden.length=0;
    previousAfter.call(this,renderer,root,camera);
  };
}
