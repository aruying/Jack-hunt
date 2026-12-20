'use strict';
/* クライアントの煙テスト: three.js を偽物に差し替え、ヘッドレス Chromium 3 画面で
   ルーム作成→参加→開始→役職→昼夜の進行→回答までを通し、実行時エラーが出ないか確認する */
const { spawn } = require('child_process');
const path = require('path');
const { chromium } = require('playwright');
const MapData = require('../public/js/map.js');

const PORT = 3998;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: Object.assign({}, process.env, { PORT, GAME_TIME_SCALE: '6' }), stdio: ['ignore', 'pipe', 'inherit']
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const fail = (m) => { console.error('FAIL:', m); errors.forEach((e) => console.error('  err:', e)); srv.kill(); process.exit(1); };

const STUB = `
(function(){
  function mk(){
    var cache = {};
    var f = function(){};
    return new Proxy(f, {
      get: function(t,k){
        if (k === Symbol.toPrimitive) return function(){ return 0; };
        if (k === 'then') return undefined;
        if (k === 'length') return 0;
        if (!(k in cache)) cache[k] = mk();
        return cache[k];
      },
      set: function(t,k,v){ cache[k] = v; return true; },
      apply: function(){ return mk(); },
      construct: function(){ return mk(); }
    });
  }
  window.THREE = mk();
})();`;

(async () => {
  await sleep(500);
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--no-sandbox'] });
  const pages = [];
  for (let i = 0; i < 3; i++) {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 600 } });
    await ctx.grantPermissions(['microphone']);
    await ctx.route(/cdnjs\.cloudflare\.com\/.*three/, (r) => r.fulfill({ contentType: 'application/javascript', body: STUB }));
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push('P' + i + ' pageerror: ' + e.message + ' @ ' + (e.stack || '').split('\n')[1]));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('P' + i + ' console: ' + m.text()); });
    await p.goto('http://127.0.0.1:' + PORT + '/');
    pages.push(p);
  }
  const [a, b, c] = pages;
  /* 作成 */
  await a.fill('#name', 'アリス'); await a.click('#btn-create');
  await a.waitForSelector('#screen-lobby.active');
  const code = await a.textContent('#room-code');
  if (!/^\d{4}$/.test(code)) fail('code ' + code);
  console.log('room code', code);
  if (!(await a.isDisabled('#btn-start'))) fail('start should be disabled with 1 player');
  /* 参加 */
  for (const [pg, nm] of [[b, 'ボブ'], [c, 'キャロル']]) {
    await pg.fill('#name', nm); await pg.click('#btn-join');
    await pg.waitForSelector('#screen-join.active');
    await pg.fill('#code', code); await pg.click('#btn-enter');
    await pg.waitForSelector('#screen-lobby.active');
  }
  await sleep(300);
  if ((await a.textContent('#count')) !== '3') fail('count should be 3');
  if (!(await a.isEnabled('#btn-start'))) fail('start should be enabled with 3');
  if (!(await b.isDisabled('#btn-start'))) fail('guest cannot start');
  /* 設定(ホストのみ) */
  await a.click('#btn-settings'); await a.click('#seg-spy button[data-v="0"]');
  await a.evaluate(() => { const r = document.getElementById('free-range'); r.value = 30; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); });
  await a.click('#set-items button[data-k="mirror"][data-d="1"]');
  await sleep(300);
  const spyOn = await b.evaluate(() => window.__G.settings.spy);
  const mirror = await b.evaluate(() => window.__G.settings.items.mirror);
  if (spyOn !== false || mirror !== 2) fail('settings not propagated ' + spyOn + ' ' + mirror);
  await a.click('#seg-spy button[data-v="1"]'); await a.click('#set-close');
  await sleep(200);

  /* 開始 */
  await a.click('#btn-start');
  await a.waitForSelector('#screen-role.active', { timeout: 3000 });
  const roleName = await a.textContent('#role-name');
  console.log('role on A:', roleName);
  if (!roleName) fail('no role');
  /* 全員の役職 */
  await sleep(2500);
  const roles = [];
  for (const p of pages) roles.push(await p.evaluate(() => window.__G.role));
  console.log('roles', roles.join(','));
  if (roles.slice().sort().join() !== 'hunter,joker,spy') fail('roles should be hunter,joker,spy');
  const spyIdx = roles.indexOf('spy'), jokerIdx = roles.indexOf('joker');
  if (await pages[spyIdx].isHidden('#spy-panel')) fail('spy panel hidden for spy');
  if (!(await pages[(spyIdx + 1) % 3].isHidden('#spy-panel')) && roles[(spyIdx + 1) % 3] !== 'spy') fail('spy panel visible for non-spy');
  if (await pages[jokerIdx].isHidden('#btn-item')) fail('item button hidden for joker');
  if (!(await pages[(jokerIdx + 1) % 3].isHidden('#btn-item'))) fail('item button visible for non-joker');

  /* 自由時間→移動時間: 2人は独房へ、1人は怠ける */
  const t0 = Date.now(); let seen = {};
  async function phaseOf(p) { return p.evaluate(() => window.__G.phase.name); }
  while (Date.now() - t0 < 40000) {
    const ph = await phaseOf(a); seen[ph] = true;
    if (ph === 'move') {
      for (let i = 0; i < 2; i++) {
        await pages[i].evaluate((cells) => {
          const G = window.__G; if (G.assign < 0) return;
          const c = cells[G.assign]; G.x = (c.inside.x1 + c.inside.x2) / 2; G.z = (c.inside.z1 + c.inside.z2) / 2;
        }, MapData.cells);
      }
    }
    if (ph === 'answer') {
      for (let i = 0; i < 2; i++) {
        const alive = await pages[i].evaluate(() => window.__G.alive);
        if (alive && !(await pages[i].isHidden('#answer-panel'))) {
          await pages[i].click('.suit-btn[data-suit="H"]'); await pages[i].click('#confirm-yes').catch(() => { });
        }
      }
    }
    if (await a.evaluate(() => document.getElementById('screen-over').classList.contains('active'))) break;
    await sleep(60);
  }
  console.log('phases seen:', Object.keys(seen).join(','));
  for (const need of ['free', 'move']) if (!seen[need]) fail('phase not seen: ' + need);
  const over = await a.evaluate(() => document.getElementById('screen-over').classList.contains('active'));
  if (!over) fail('game over screen never appeared');
  console.log('over title:', await a.textContent('#over-title'));
  try { await a.evaluate(() => document.getElementById('btn-back').click()); } catch (e) {
    const info = await a.evaluate(() => {
      const b = document.getElementById('btn-back'), r = b.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { over: document.getElementById('screen-over').className, role: document.getElementById('screen-role').className, rect: [r.left, r.top, r.width, r.height], top: top && (top.id || top.className || top.tagName), scrollH: document.getElementById('screen-over').scrollHeight, innerH: innerHeight, G: { screen: window.__G.screen, phase: window.__G.phase.name } };
    });
    fail('btn-back not clickable: ' + JSON.stringify(info));
  }
  await a.waitForSelector('#screen-lobby.active');
  if (errors.length) fail('runtime errors found');
  console.log('PASS');
  await browser.close(); srv.kill(); process.exit(0);
})().catch((e) => fail(e.stack || e));
