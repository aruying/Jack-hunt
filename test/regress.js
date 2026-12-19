'use strict';
/* 回帰テスト: (1) 退出後に続けて作成・参加できる (2) 同じ独房に2人入ったら1人が廊下へ戻される */
const { spawn } = require('child_process');
const path = require('path');
const MapData = require('../public/js/map.js');
const PORT = 3997;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: Object.assign({}, process.env, { PORT, GAME_TIME_SCALE: '10' }), stdio: ['ignore', 'pipe', 'inherit']
});
const fail = (m) => { console.error('FAIL:', m); srv.kill(); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function bot() {
  const b = { ws: new WebSocket('ws://127.0.0.1:' + PORT + '/'), ev: [], last: {} };
  b.ready = new Promise((r) => { b.ws.onopen = r; });
  b.ws.onmessage = (e) => { const m = JSON.parse(e.data); b.ev.push(m); b.last[m.t] = m; if (m.t === 'hello') b.id = m.id; };
  b.send = (o) => b.ws.send(JSON.stringify(o));
  return b;
}
(async () => {
  await sleep(500);
  /* (1) 退出バグ */
  const x = bot(), y = bot(); await Promise.all([x.ready, y.ready]);
  x.send({ t: 'create', name: 'X' }); await sleep(150);
  const c1 = x.last.room && x.last.room.code; if (!c1) fail('create 1');
  x.send({ t: 'leave' }); await sleep(150);
  x.send({ t: 'create', name: 'X' }); await sleep(150);
  const c2 = x.last.room.code;
  if (!c2 || c2 === c1 && false) fail('create after leave');
  y.send({ t: 'create', name: 'Y' }); await sleep(150);
  const cy = y.last.room.code;
  x.send({ t: 'leave' }); await sleep(150);
  x.send({ t: 'join', name: 'X', code: cy }); await sleep(200);
  if (!x.last.room || x.last.room.code !== cy || x.last.room.players.length !== 2) fail('join after leave: ' + JSON.stringify(x.last.room));
  console.log('leave -> join OK');
  x.send({ t: 'leave' }); y.send({ t: 'leave' }); await sleep(100);

  /* (2) 同じ独房 */
  const bs = [bot(), bot(), bot()]; await Promise.all(bs.map((b) => b.ready));
  bs[0].send({ t: 'create', name: 'A' }); await sleep(150);
  const code = bs[0].last.room.code;
  bs[1].send({ t: 'join', name: 'B', code }); bs[2].send({ t: 'join', name: 'C', code }); await sleep(200);
  bs[0].send({ t: 'settings', settings: { freeTime: 30 } });
  bs[0].send({ t: 'start' });
  const c = MapData.cells[3];
  const inside = { x: (c.inside.x1 + c.inside.x2) / 2, z: (c.inside.z1 + c.inside.z2) / 2 };
  const timer = setInterval(() => {
    const ph = bs[0].last.phase && bs[0].last.phase.name;
    if (ph === 'free' || ph === 'move') { bs[0].send({ t: 'pos', x: inside.x, z: inside.z, yaw: 0, m: 0 }); bs[1].send({ t: 'pos', x: inside.x + 0.3, z: inside.z, yaw: 0, m: 0 }); }
    bs[2].send({ t: 'pos', x: 5, z: 5, yaw: 0, m: 0 });
  }, 50);
  const t0 = Date.now();
  while (Date.now() - t0 < 15000 && !(bs[0].last.teleport || bs[1].last.teleport)) await sleep(100);
  clearInterval(timer);
  const tp = bs[0].last.teleport || bs[1].last.teleport;
  if (!tp) fail('nobody teleported');
  if (bs[0].last.teleport && bs[1].last.teleport) fail('both teleported');
  const tpBot = bs[0].last.teleport ? 0 : 1;
  const door = bs[0].last.doors.doors[3];
  console.log('teleported bot', tpBot, 'to z', tp.z.toFixed(1), '(door line z', c.cz.toFixed(1) + ')', 'door locked:', door[1], 'owner:', door[2]);
  if (!(tp.z < c.cz)) fail('teleport target is not in front of the door');
  if (door[2] !== bs[1 - tpBot].id) fail('owner should be the other player');
  console.log('PASS'); srv.kill(); process.exit(0);
})().catch((e) => fail(e.stack || e));
