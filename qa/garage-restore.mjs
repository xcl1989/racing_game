import assert from 'node:assert/strict';
import { visualSession } from './visual-session.mjs';

await visualSession('p48', async ({ page, issues, layout }) => {
  const saved = await page.evaluate(() => {
    game.player.reset({ x: 1050, y: 0, z: 310 }, .45);
    game.togglePause();
    const snapshot = [game.slotId, game.carId, game.credits];
    document.getElementById('btn-pause-garage').click();
    document.getElementById('btn-carNext').click();
    if (game.player.pos.x !== 0) throw Error('not in showroom');
    history.replaceState(null, '', '/'); // reload to menu, not #autotest
    return snapshot;
  });
  assert.ok(saved[0] >= 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#btn-continue', { visible: true, timeout: 60000 });
  const restored = await page.evaluate(() => {
    const click = id => document.getElementById(id).click();
    click('btn-continue');
    game.togglePause();
    click('btn-pause-garage');
    click('btn-carNext');
    click('btn-carBack');
    const p = game.player;
    return [game.slotId, p.spec.id, game.credits, p.pos.x, p.pos.z, p.yaw, game.state, p.group.parent === scene];
  });
  assert.deepEqual(restored, [...saved, 1050, 310, .45, 'paused', true]);
  assert.deepEqual(issues, []);
  console.log(layout, 'garage reload and cancellation passed');
});
