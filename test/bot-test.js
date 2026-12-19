'use strict';
/* サーバーの自動テスト: ボットを数体つなぎ、ルーム作成〜ゲーム終了まで通す */
const { spawn } = require('child_process');
const path = require('path');
const MapData = require('../public/js/map.js');

const PORT = 3999;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: Object.assign({}, process.env, { PORT, GAME_TIME_SCALE: '30' }), stdio: ['ignore', 'pipe', 'inherit']
});
const fail = (m) => { console.error('FAIL:', m); srv.kill(); process.exit(1); };
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOTAL = Number(process.env.BOTS || 5);

class Bot {
  constructor(name, behavior) {
    this.name = name; this.behavior = behavior || 'good'; this.msgs = []; this.events = {};
    this.ws = new WebSocket('ws://127.0.0.1:' + PORT + '/');
    this.ready = new Promise((res) => { this.ws.onopen = res; });
    this.ws.onmessage = (e) => this.onMsg(JSON.parse(e.data));
    this.alive = true; this.x = 0; this.z = 0;
    this.doors = null; this.assign = -1; this.phase = '';
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  onMsg(m) {
    (this.events[m.t] = this.events[m.t] || []).push(m);
    switch (m.t) {
      case 'hello': this.id = m.id; break;
      case 'room': this.room = m; break;
      case 'role': this.role = m.role; break;
      case 'spawn': this.x = m.x; this.z = m.z; break;
      case 'doors': this.doors = m.doors; break;
      case 'assign': this.assign = m.cell; break;
      case 'dead': m.list.forEach((d) => { if (d.id === this.id) this.alive = false; }); break;
      case 'phase': this.phase = m.name; this.onPhase(m); break;
      case 'error': this.error = m.msg; break;
    }
  }
  onPhase(m) {
    if (m.name === 'move' && this.behavior === 'good') {
      /* 割り当てが届くのを待ってから独房へ「歩いて」入る(位置を送る) */
      setTimeout(() => this.goCell(), 100);
    }
    if (m.name === 'answer' && this.alive) {
      const suits = ['H', 'S', 'C', 'D'];
      this.send({ t: 'answer', suit: suits[Math.floor(Math.random() * 4)] });
    }
  }
  goCell() {
    const target = this.assign >= 0 ? this.assign : 0;
    const c = MapData.cells[target];
    this.x = (c.inside.x1 + c.inside.x2) / 2; this.z = (c.inside.z1 + c.inside.z2) / 2;
    this.send({ t: 'pos', x: this.x, z: this.z, yaw: 0, m: 0 });
  }
  stream() { this.timer = setInterval(() => { if (this.phase !== 'move' || this.behavior === 'good') this.send({ t: 'pos', x: this.x, z: this.z, yaw: 0, m: 0 }); }, 80); }
}

(async () => {
  await sleep(600);
  const bots = [];
  for (let i = 0; i < TOTAL; i++) bots.push(new Bot('bot' + i, i === TOTAL - 1 ? 'lazy' : 'good'));
  await Promise.all(bots.map((b) => b.ready));
  const host = bots[0];
  host.send({ t: 'create', name: 'ホスト' });
  await sleep(200);
  if (!host.room || !/^\d{4}$/.test(host.room.code)) fail('room code');
  const code = host.room.code;
  log('room', code);
  /* 不正コード */
  const probe = bots[1];
  probe.send({ t: 'join', name: 'x', code: '0000x' });
  await sleep(100);
  if (!probe.error) fail('bad code should error');
  for (let i = 1; i < TOTAL; i++) { bots[i].send({ t: 'join', name: 'P' + i, code }); }
  await sleep(300);
  if (host.room.players.length !== TOTAL) fail('player count ' + host.room.players.length);
  /* 設定: 範囲外は丸められる */
  host.send({ t: 'settings', settings: { freeTime: 5, spy: true, items: { mirror: 99, crystal: 3, choice: 1, hypno: 2 } } });
  await sleep(150);
  const st = host.room.settings;
  if (st.freeTime !== 30 || st.items.mirror !== 10 || st.items.crystal !== 3) fail('settings clamp ' + JSON.stringify(st));
  /* 非ホストは開始できない */
  bots[1].send({ t: 'start' });
  await sleep(150);
  if (bots[1].role) fail('non-host started');
  host.send({ t: 'start' });
  bots.forEach((b) => b.stream());
  await sleep(500);
  const roles = bots.map((b) => b.role);
  log('roles', roles.join(','));
  if (roles.filter((r) => r === 'joker').length !== 1 || roles.filter((r) => r === 'spy').length !== 1) fail('role counts');
  if (roles.filter((r) => r === 'hunter').length !== TOTAL - 2) fail('hunter count');

  /* ゲーム終了まで待つ */
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    if (host.events.gameover) break;
    await sleep(200);
  }
  const go = host.events.gameover && host.events.gameover[0];
  if (!go) fail('game did not finish; phase=' + host.phase);
  log('gameover:', go.winner, go.text);
  /* suits メッセージ: 自分自身のスートは含まれない */
  bots.forEach((b) => {
    (b.events.suits || []).forEach((s) => { if (s.suits[b.id] !== undefined) fail('own suit leaked'); });
  });
  /* 怠けボットは移動時間切れで死亡しているはず */
  const lazy = bots[TOTAL - 1];
  const deadMsgs = (host.events.dead || []).flatMap((d) => d.list);
  const lazyDead = deadMsgs.find((d) => d.id === lazy.id);
  if (!lazyDead) fail('lazy bot should die');
  log('lazy bot death cause:', lazyDead.cause);
  log('days played:', Math.max.apply(null, (host.events.phase || []).map((p) => p.day)));
  log('all dead events:', deadMsgs.map((d) => d.name + ':' + d.cause).join(' '));
  /* 部屋はロビーに戻る */
  await sleep(300);
  if (host.room.playing) fail('room should be back to lobby');
  log('PASS');
  srv.kill(); process.exit(0);
})().catch((e) => fail(e.stack || e));
