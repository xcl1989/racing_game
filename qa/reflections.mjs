// Optional: point THREE_DIR at the full three@0.160.0 package to include SSRPass.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { visualSession } from './visual-session.mjs';

await visualSession('p45', async ({page, issues, outDir}) => {
  page.on('console', msg => { if (/GL_INVALID/.test(msg.text())) issues.push(msg.text()); });
  await page.evaluate(async compare => {
    const T = await import('three');
    const { createPlanar } = await import('/js/planar.js');
    const reflect = createPlanar(scene, renderer, camera);
    const opts = { renderer, scene, camera, width:480, height:270 };
    const ssr = compare ? new (await import('three/addons/postprocessing/SSRPass.js')).SSRPass(opts) : null;
    const target = new T.WebGLRenderTarget(480,270,{type:T.HalfFloatType});
    const gl = renderer.getContext(), ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const lake = scene.children.find(o => o.material?.userData.wu?.uShoreR.value > 100 && !o.material.userData.wu.uShoreMode.value);
    adaptiveQuality.setEnabled(false);
    game.update = () => 0;
    weather.setLighting('night'); weather.force('rain');
    for (let i=0;i<950;i++) weather.update(1/30,camera.position);
    if (weather.night < .99 || weather.wet < .99) throw Error('night rain');
    const render = composer.render.bind(composer);
    composer.render = () => {};
    window.sample = async city => {
      const {x,z} = lake.position, r = lake.material.userData.wu.uShoreR.value;
      game.player.reset({x:1050,y:game.heightAt({x:1050,z:310}),z:310},0);
      const pose = () => {
        if (city) { camera.position.set(1054,3.6,299); camera.lookAt(1050,1,324); }
        else { camera.position.set(x+r+6,4,z); camera.lookAt(x+r-32,0,z); }
        camera.updateMatrixWorld();
      };
      const update = weather.update;
      weather.update = function(...args){ pose(); update.apply(this,args); };
      await new Promise(done => requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
      weather.update = update;
      pose();
      const images = {}, rows = [], pixel = new Uint8Array(4);
      for (const on of [false,true]) {
        reflect(1,on); render(0);
        images[on?'on':'off'] = renderer.domElement.toDataURL().split(',')[1];
      }
      const modes = ssr ? ['off','plane','ssr'] : ['off','plane'];
      for (let i=0;i<8;i++) for (const mode of modes.reverse()) {
        renderer.setRenderTarget(target);
        const q = ext && gl.createQuery();
        if (q) gl.beginQuery(ext.TIME_ELAPSED_EXT,q);
        const t = performance.now();
        reflect(1,mode==='plane');
        if (mode==='ssr') ssr.render(renderer,target);
        else renderer.render(scene,camera);
        if (q) gl.endQuery(ext.TIME_ELAPSED_EXT);
        renderer.setRenderTarget(null);
        gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        rows.push({mode,ms:performance.now()-t,q});
      }
      const stats = {};
      if (ext) {
        for (let i=0;i<60 && !gl.getQueryParameter(rows.at(-1).q,gl.QUERY_RESULT_AVAILABLE);i++) await new Promise(d=>setTimeout(d,10));
      }
      const valid = ext && rows.every(v=>gl.getQueryParameter(v.q,gl.QUERY_RESULT_AVAILABLE)) && !gl.getParameter(ext.GPU_DISJOINT_EXT);
      for (const mode of modes) {
        const list = rows.filter(v=>v.mode===mode).slice(2);
        const median = a => { a.sort((a,b)=>a-b); return a.length ? +((a[2]+a[3])/2).toFixed(3) : null; };
        stats[mode] = {syncMs:median(list.map(v=>v.ms)),gpuMs:null};
        if (valid) {
          stats[mode].gpuMs = median(list.map(v=>gl.getQueryParameter(v.q,gl.QUERY_RESULT)/1e6));
        }
      }
      if (ext) for (const v of rows) gl.deleteQuery(v.q);
      return {stats,images};
    };
  }, Boolean(process.env.THREE_DIR));
  for (const name of ['city','lake']) {
    const {stats,images} = await page.evaluate(city=>window.sample(city),name==='city');
    console.log(name,stats);
    for (const [key,data] of Object.entries(images)) await writeFile(`${outDir}/${name}-${key}.png`,Buffer.from(data,'base64'));
    assert.notEqual(images.on,images.off,name);
  }
  assert.deepEqual(issues,[]);
});
