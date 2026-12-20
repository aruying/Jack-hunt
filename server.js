'use strict';
/* 独房 — ゲームサーバー(依存ライブラリなし / Node.js 18 以上)
   静的ファイル配信 + 自前の WebSocket 実装 + ゲーム進行 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const MapData = require('./public/js/map.js');

const PORT = process.env.PORT || 3000;
const TS = Number(process.env.GAME_TIME_SCALE) || 1; /* テスト用: 時間を短縮 */
const PUBLIC = path.join(__dirname, 'public');

const SUITS = ['H', 'S', 'C', 'D'];
const ITEM_KEYS = ['mirror', 'crystal', 'choice', 'hypno'];
const MAX_PLAYERS = 16, MIN_PLAYERS = 3;
const ROLE_TEXT = {
  joker: {
    name: 'ジョーカー',
    win: 'ハンターが全滅したら勝利',
    rules: ['スパイが死んだ2日後に、あなたも死亡する(例: 2日目にスパイが死亡 → 4日目の回答時間が終わると死亡)', '特殊アイテムを所持している', '他のプレイヤーが死ぬたびに、アイテムをランダムで1つ獲得する']
  },
  hunter: {
    name: 'ハンター',
    win: 'ジョーカーが死亡したら勝利',
    rules: ['特になし']
  },
  spy: {
    name: 'スパイ',
    win: 'ハンターが全滅したら勝利',
    rules: ['自分のスートではないものが1つわかる', '3ラウンドにつき1人、ハンターが誰かわかる']
  }
};

/* ------------------------------------------------------------------ */
/* 静的ファイル                                                         */
/* ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8'
};
const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent(req.url.split('?')[0]); } catch (e) { res.writeHead(400); return res.end(); }
  if (urlPath === '/ice') {
    let ice = [{ urls: 'stun:stun.l.google.com:19302' }];
    try { if (process.env.ICE_SERVERS_JSON) ice = JSON.parse(process.env.ICE_SERVERS_JSON); } catch (e) { /* 既定のSTUNを使う */ }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(ice));
  }
  if (urlPath === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.normalize(path.join(PUBLIC, urlPath));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
});

/* ------------------------------------------------------------------ */
/* WebSocket(RFC 6455 の必要部分のみ)                                  */
/* ------------------------------------------------------------------ */
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function makeFrame(op, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | op, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}
class Conn {
  constructor(socket) {
    this.socket = socket; this.buf = Buffer.alloc(0); this.frag = null; this.alive = true;
    this.onmessage = null; this.onclose = null;
    socket.on('data', (d) => this.feed(d));
    socket.on('close', () => this.closed());
    socket.on('error', () => this.closed());
    socket.setNoDelay(true);
  }
  closed() { if (!this.alive) return; this.alive = false; if (this.onclose) this.onclose(); }
  send(obj) {
    if (!this.alive || this.socket.destroyed) return;
    try { this.socket.write(makeFrame(0x1, Buffer.from(JSON.stringify(obj)))); } catch (e) { /* ignore */ }
  }
  ping() { if (this.alive && !this.socket.destroyed) { try { this.socket.write(makeFrame(0x9, Buffer.alloc(0))); } catch (e) { /* */ } } }
  close() { try { this.socket.write(makeFrame(0x8, Buffer.alloc(0))); } catch (e) { /* */ } this.socket.destroy(); this.closed(); }
  feed(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = !!(b[0] & 0x80), op = b[0] & 0x0f, masked = !!(b[1] & 0x80);
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (len > (1 << 20)) { this.close(); return; }
      const need = off + (masked ? 4 : 0) + len;
      if (b.length < need) return;
      let payload = b.subarray(off + (masked ? 4 : 0), need);
      if (masked) {
        const mask = b.subarray(off, off + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      this.buf = b.subarray(need);
      if (op === 0x8) { this.close(); return; }
      if (op === 0x9) { try { this.socket.write(makeFrame(0xA, payload)); } catch (e) { /* */ } continue; }
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2) {
        if (fin) this.emit(payload); else this.frag = [payload];
      } else if (op === 0x0 && this.frag) {
        this.frag.push(payload);
        if (fin) { const all = Buffer.concat(this.frag); this.frag = null; this.emit(all); }
      }
    }
  }
  emit(payload) {
    if (!this.onmessage) return;
    let msg;
    try { msg = JSON.parse(payload.toString('utf8')); } catch (e) { return; }
    if (msg && typeof msg === 'object') this.onmessage(msg);
  }
}
const conns = new Set();
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const conn = new Conn(socket);
  conns.add(conn);
  attach(conn);
  conn.onclose = ((prev) => () => { conns.delete(conn); if (prev) prev(); })(conn.onclose);
});
setInterval(() => conns.forEach((c) => c.ping()), 20000);

/* ------------------------------------------------------------------ */
/* ルーム管理                                                           */
/* ------------------------------------------------------------------ */
const rooms = new Map();
let nextId = 1;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function defaultSettings() {
  return { spy: true, freeTime: 180, items: { mirror: 1, crystal: 2, choice: 2, hypno: 2 } };
}
function sanitizeSettings(s, cur) {
  const out = JSON.parse(JSON.stringify(cur));
  if (!s || typeof s !== 'object') return out;
  if (typeof s.spy === 'boolean') out.spy = s.spy;
  if (s.freeTime !== undefined) { const f = Math.round(Number(s.freeTime)); if (isFinite(f)) out.freeTime = clamp(f, 30, 600); }
  if (s.items && typeof s.items === 'object') {
    ITEM_KEYS.forEach((k) => { if (s.items[k] !== undefined) { const n = Math.round(Number(s.items[k])); if (isFinite(n)) out.items[k] = clamp(n, 0, 10); } });
  }
  return out;
}
function genCode() {
  for (let i = 0; i < 200; i++) {
    const c = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
    if (!rooms.has(c)) return c;
  }
  return null;
}
function cleanName(n, fallback) {
  n = String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 10);
  return n || fallback;
}
function sendTo(p, obj) { if (p.conn) p.conn.send(obj); }
function broadcast(room, obj, filter) {
  room.players.forEach((p) => { if (p.connected && (!filter || filter(p))) sendTo(p, obj); });
}
function roomInfoFor(room, p) {
  return {
    t: 'room', code: room.code, you: p.id, host: room.hostId === p.id,
    players: [...room.players.values()].map((q) => ({ id: q.id, name: q.name })),
    settings: room.settings, playing: !!room.game
  };
}
function sendRoom(room) { room.players.forEach((p) => { if (p.connected) sendTo(p, roomInfoFor(room, p)); }); }

function attach(conn) {
  const p = { id: nextId++, name: '', conn, room: null, connected: true };
  conn.onmessage = (m) => { try { handle(p, m); } catch (e) { console.error('handler error', e); } };
  conn.onclose = () => leave(p);
  sendTo(p, { t: 'hello', id: p.id });
}

function handle(p, m) {
  switch (m.t) {
    case 'create': {
      if (p.room) return;
      const code = genCode();
      if (!code) return sendTo(p, { t: 'error', msg: '部屋を作成できませんでした' });
      p.name = cleanName(m.name, 'プレイヤー' + p.id);
      const room = { code, hostId: p.id, players: new Map(), settings: defaultSettings(), game: null };
      room.players.set(p.id, p); p.room = room; rooms.set(code, room);
      sendRoom(room);
      return;
    }
    case 'join': {
      if (p.room) return;
      const room = rooms.get(String(m.code || ''));
      if (!room) return sendTo(p, { t: 'error', msg: 'その番号の部屋は見つかりません' });
      if (room.game) return sendTo(p, { t: 'error', msg: 'この部屋はゲーム中です' });
      if (room.players.size >= MAX_PLAYERS) return sendTo(p, { t: 'error', msg: '部屋が満員です(最大16人)' });
      p.name = cleanName(m.name, 'プレイヤー' + p.id);
      room.players.set(p.id, p); p.room = room;
      sendRoom(room);
      return;
    }
    case 'leave': return leave(p, true);
    case 'rtc': {
      if (!p.room) return;
      const to = p.room.players.get(Number(m.to));
      if (to && to.connected) sendTo(to, { t: 'rtc', from: p.id, data: m.data });
      return;
    }
  }
  const room = p.room;
  if (!room) return;
  switch (m.t) {
    case 'settings':
      if (room.hostId !== p.id || room.game) return;
      room.settings = sanitizeSettings(m.settings, room.settings);
      sendRoom(room);
      return;
    case 'start': return startGame(room, p);
    case 'pos': return onPos(room, p, m);
    case 'door': return onDoor(room, p, m);
    case 'answer': return onAnswer(room, p, m);
    case 'item': return onItem(room, p, m);
    case 'hypno': return onHypno(room, p, m);
  }
}

function leave(p, voluntary) {
  const room = p.room;
  if (!room) return;
  const g = room.game;
  if (g) {
    /* ゲーム中の退出: 部屋には「切断した人」として残し、この接続は新しい部屋に入れるようにする */
    let member = p;
    if (voluntary) {
      member = Object.assign({}, p, { connected: false, conn: null });
      room.players.set(p.id, member);
      p.room = null;
    } else {
      p.connected = false;
    }
    if (member.alive) {
      const dead = killMany(room, [p.id], 'disconnect');
      announceDead(room, dead);
    }
    broadcast(room, { t: 'left', id: p.id });
    const anyone = [...room.players.values()].some((q) => q.connected);
    if (!anyone) { destroyRoom(room); return; }
    afterChange(room);
  } else {
    room.players.delete(p.id);
    p.room = null;
    if (!voluntary) p.connected = false; /* 自分から退出しただけなら接続は生きている */
    broadcast(room, { t: 'left', id: p.id });
    if (room.players.size === 0) { destroyRoom(room); return; }
    if (room.hostId === p.id) room.hostId = room.players.keys().next().value;
    sendRoom(room);
  }
}
function destroyRoom(room) {
  const g = room.game;
  if (g) { clearTimeout(g.timer); clearInterval(g.moveTimer); }
  rooms.delete(room.code);
}

/* ------------------------------------------------------------------ */
/* ゲーム進行                                                           */
/* ------------------------------------------------------------------ */
const sec = (s) => Math.round(s * 1000 / TS);
const livingPlayers = (room) => [...room.players.values()].filter((p) => p.alive);

function startGame(room, host) {
  if (room.game) return;
  if (room.hostId !== host.id) return;
  const plist = [...room.players.values()].filter((p) => p.connected);
  if (plist.length < MIN_PLAYERS) return sendTo(host, { t: 'error', msg: '3人以上で開始できます' });
  const order = shuffle(plist);
  const useSpy = !!room.settings.spy;
  const g = {
    day: 0, phase: 'roles', phaseEnd: 0, timer: null, moveTimer: null,
    doors: MapData.cells.map(() => ({ open: true, locked: false, owner: 0 })),
    hypnoNext: new Set(), revealedHunters: [], over: false
  };
  room.game = g;
  room.players.forEach((p) => {
    if (!p.connected) { room.players.delete(p.id); return; }
  });
  order.forEach((p, i) => {
    p.role = i === 0 ? 'joker' : (useSpy && i === 1 ? 'spy' : 'hunter');
    p.alive = true; p.suit = null; p.items = null; p.hypnoMode = false; p.hypnoToday = false;
    p.answer = null; p.cell = -1; p.assign = -1; p.x = 0; p.z = 0; p.yaw = 0; p.moving = 0; p.run = 0;
    p.fake = null; p.deathCause = null;
    if (p.role === 'joker') p.items = Object.assign({}, room.settings.items);
  });
  const list = [...room.players.values()].map((q) => ({ id: q.id, name: q.name }));
  room.players.forEach((p) => {
    const rt = ROLE_TEXT[p.role];
    sendTo(p, { t: 'role', role: p.role, roleName: rt.name, win: rt.win, rules: rt.rules, players: list });
  });
  setPhase(room, 'roles', sec(10));
}

function setPhase(room, name, dur, extra) {
  const g = room.game;
  g.phase = name; g.phaseEnd = Date.now() + dur;
  clearTimeout(g.timer);
  broadcast(room, Object.assign({ t: 'phase', name, day: g.day, dur }, extra || {}));
  g.timer = setTimeout(() => onPhaseEnd(room, name), dur);
}
function onPhaseEnd(room, name) {
  const g = room.game;
  if (!g || g.over || g.phase !== name) return;
  switch (name) {
    case 'roles': return startMatch(room);
    case 'countdown': return beginDay(room, 1);
    case 'free': return startMove(room);
    case 'move': return endMove(room);
    case 'answer': return startReveal(room);
    case 'reveal': return resolveAnswers(room);
    case 'result': return afterResult(room);
  }
}

function startMatch(room) {
  const g = room.game;
  const sp = shuffle(MapData.spawns);
  [...room.players.values()].forEach((p, i) => {
    const s = sp[i % sp.length];
    p.x = s.x; p.z = s.z; p.yaw = s.yaw;
    sendTo(p, { t: 'spawn', x: s.x, z: s.z, yaw: s.yaw });
  });
  g.doors.forEach((d) => { d.open = true; d.locked = false; d.owner = 0; });
  broadcastDoors(room);
  setPhase(room, 'countdown', sec(3));
}

function broadcastDoors(room) {
  broadcast(room, { t: 'doors', doors: room.game.doors.map((d) => [d.open ? 1 : 0, d.locked ? 1 : 0, d.owner]) });
}

function beginDay(room, day) {
  const g = room.game;
  g.day = day;
  const alive = livingPlayers(room);
  alive.forEach((p) => {
    p.suit = pick(SUITS); p.answer = null; p.cell = -1; p.assign = -1;
    p.hypnoToday = g.hypnoNext.has(p.id); p.hypnoMode = false;
    p.fake = null;
  });
  alive.forEach((p) => {
    if (p.hypnoToday) {
      p.fake = {};
      alive.forEach((q) => { if (q.id !== p.id) p.fake[q.id] = pick(SUITS.filter((s) => s !== q.suit)); });
    }
  });
  g.hypnoNext.clear();
  g.doors.forEach((d) => { d.open = true; d.locked = false; d.owner = 0; });
  broadcastDoors(room);
  /* ハンター公開(スパイ) */
  if (day > 1 && (day - 1) % 3 === 0) {
    const hunters = [...room.players.values()].filter((p) => p.role === 'hunter' && !g.revealedHunters.includes(p.id));
    if (hunters.length) g.revealedHunters.push(pick(hunters).id);
  }
  /* スートの通知(自分のスートは送らない) */
  room.players.forEach((viewer) => {
    if (!viewer.connected) return;
    const suits = {};
    alive.forEach((u) => {
      if (u.id === viewer.id) return;
      suits[u.id] = viewer.fake && viewer.fake[u.id] ? viewer.fake[u.id] : u.suit;
    });
    const msg = { t: 'suits', day, suits };
    if (viewer.alive && viewer.role === 'spy') {
      msg.spy = {
        hint: pick(SUITS.filter((s) => s !== viewer.suit)),
        hunters: g.revealedHunters.map((id) => room.players.get(id).name)
      };
    }
    if (viewer.alive && viewer.role === 'joker') msg.items = viewer.items;
    sendTo(viewer, msg);
  });
  setPhase(room, 'free', sec(room.settings.freeTime), { banner: day + '日目' });
}

function startMove(room) {
  const g = room.game;
  /* 全ての扉を閉める(ロックなし)。ただし扉の前に人がいる場合は開けたまま */
  g.doors.forEach((d, i) => {
    d.locked = false; d.owner = 0;
    d.open = playersNearDoor(room, i);
  });
  broadcastDoors(room);
  setPhase(room, 'move', sec(30));
  assignCells(room);
  clearInterval(g.moveTimer);
  g.moveTimer = setInterval(() => moveTick(room), 150);
}
function playersNearDoor(room, i) {
  const c = MapData.cells[i];
  return [...room.players.values()].some((p) => p.alive && Math.abs(p.x - c.cx) < 1.8 && Math.abs(p.z - c.cz) < 1.1);
}
function assignCells(room) {
  const g = room.game;
  const free = g.doors.map((d, i) => (d.locked ? -1 : i)).filter((i) => i >= 0);
  const need = livingPlayers(room).filter((p) => p.cell < 0);
  const taken = new Set();
  const pairs = [];
  need.forEach((p) => free.forEach((i) => {
    const c = MapData.cells[i];
    pairs.push({ p, i, d: Math.hypot(p.x - c.cx, p.z - (c.z1 + c.z2) / 2) });
  }));
  pairs.sort((a, b) => a.d - b.d);
  const done = new Set();
  need.forEach((p) => { p.assign = -1; });
  pairs.forEach((pr) => {
    if (done.has(pr.p.id) || taken.has(pr.i)) return;
    done.add(pr.p.id); taken.add(pr.i); pr.p.assign = pr.i;
  });
  need.forEach((p) => sendTo(p, { t: 'assign', cell: p.assign }));
}
function teleportToCorridor(p, cellIdx) {
  const c = MapData.cells[cellIdx];
  p.x = c.cx + (Math.random() - 0.5) * 1.6; p.z = c.cz - 1.7; p.yaw = Math.PI;
  p.tpUntil = Date.now() + 500; /* 直前の古い位置情報で上書きされないようにする */
  sendTo(p, { t: 'teleport', x: p.x, z: p.z, yaw: p.yaw });
}
function moveTick(room) {
  const g = room.game;
  if (!g || g.phase !== 'move') return;
  let changed = false;
  const waiting = livingPlayers(room).filter((p) => p.cell < 0);
  for (let i = 0; i < MapData.cells.length; i++) {
    const d = g.doors[i], r = MapData.cells[i].inside;
    const inside = waiting.filter((p) => p.cell < 0 && p.x >= r.x1 && p.x <= r.x2 && p.z >= r.z1 && p.z <= r.z2);
    if (!inside.length) continue;
    if (d.locked) { /* すでに別の人が入っている独房: 全員を廊下へ戻す */
      inside.forEach((q) => teleportToCorridor(q, i)); changed = true; continue;
    }
    /* 2人以上が同時に入ったらランダムで1人だけ残す */
    const winner = pick(inside);
    d.locked = true; d.open = false; d.owner = winner.id; winner.cell = i; changed = true;
    sendTo(winner, { t: 'assign', cell: -1 });
    inside.forEach((q) => { if (q !== winner) teleportToCorridor(q, i); });
  }
  if (changed) {
    broadcastDoors(room);
    assignCells(room);
    if (livingPlayers(room).every((p) => p.cell >= 0)) endMove(room);
  }
}
function endMove(room) {
  const g = room.game;
  if (g.phase !== 'move') return;
  clearInterval(g.moveTimer); clearTimeout(g.timer);
  const late = livingPlayers(room).filter((p) => p.cell < 0).map((p) => p.id);
  /* 入れなかった人の扉は全てロック */
  g.doors.forEach((d) => { if (!d.locked) { d.locked = true; d.open = false; } });
  broadcastDoors(room);
  if (late.length) announceDead(room, killMany(room, late, 'timeout'));
  if (checkWin(room)) return;
  startAnswer(room);
}

function startAnswer(room) {
  const g = room.game;
  livingPlayers(room).forEach((p) => { p.answer = null; });
  setPhase(room, 'answer', sec(20));
}
function onAnswer(room, p, m) {
  const g = room.game;
  if (!g || g.phase !== 'answer' || !p.alive || p.answer) return;
  if (!SUITS.includes(m.suit)) return;
  p.answer = m.suit;
  sendTo(p, { t: 'answered', suit: m.suit });
  if (livingPlayers(room).every((q) => q.answer)) startReveal(room);
}
function startReveal(room) {
  const g = room.game;
  if (g.phase !== 'answer') return;
  setPhase(room, 'reveal', sec(3));
}
function resolveAnswers(room) {
  const g = room.game;
  const alive = livingPlayers(room);
  const wrong = [];
  alive.forEach((p) => {
    const ok = p.answer === p.suit;
    sendTo(p, { t: 'myresult', ok, answered: !!p.answer, suit: p.suit });
    if (!ok) wrong.push(p.id);
  });
  const dead = killMany(room, wrong, 'wrong');
  announceDead(room, dead);
  /* スパイの死亡から2日後の回答時間が終わったら、ジョーカーも死ぬ */
  const jk = [...room.players.values()].find((p) => p.role === 'joker');
  if (g.spyDeathDay != null && g.day >= g.spyDeathDay + 2 && jk && jk.alive) announceDead(room, killMany(room, [jk.id], 'spy'));
  g.pendingWin = checkWinResult(room);
  setPhase(room, 'result', sec(3));
}
function afterResult(room) {
  const g = room.game;
  const r = g.pendingWin || checkWinResult(room);
  if (r) return finishGame(room, r);
  beginDay(room, g.day + 1);
}

/* ---- 死亡・勝敗 ---- */
function killMany(room, ids, cause) {
  const g = room.game;
  const dead = [];
  const kill = (p, c) => {
    if (!p || !p.alive) return;
    p.alive = false; p.deathCause = c; p.hypnoMode = false;
    dead.push({ id: p.id, name: p.name, cause: c, x: p.x, z: p.z, yaw: p.yaw });
  };
  ids.forEach((id) => kill(room.players.get(id), cause));
  /* スパイが死んだら、その2日後にジョーカーが死ぬ(ここでは日付を記録してジョーカーに知らせるだけ) */
  const spy = [...room.players.values()].find((p) => p.role === 'spy');
  const joker = [...room.players.values()].find((p) => p.role === 'joker');
  if (spy && !spy.alive && g.spyDeathDay == null) {
    g.spyDeathDay = Math.max(1, g.day);
    if (joker && joker.alive) sendTo(joker, { t: 'spydead' });
  }
  /* ジョーカーはほかのプレイヤーが死ぬたびにアイテムを得る */
  if (joker && joker.alive) {
    let gained = 0;
    dead.forEach((d) => { if (d.id !== joker.id) { const k = pick(ITEM_KEYS); joker.items[k] = (joker.items[k] || 0) + 1; gained++; } });
    if (gained) sendTo(joker, { t: 'items', items: joker.items, gained });
  }
  return dead;
}
function announceDead(room, dead) {
  if (!dead.length) return;
  broadcast(room, { t: 'dead', list: dead });
}
function checkWinResult(room) {
  const all = [...room.players.values()];
  const joker = all.find((p) => p.role === 'joker');
  const hunters = all.filter((p) => p.role === 'hunter');
  const huntersGone = hunters.every((h) => !h.alive);
  /* ハンター全滅はジョーカー側の勝ち。ジョーカーが同時に死んでいても(全員同時に死亡しても)ジョーカーの勝利 */
  if (huntersGone) return { winner: 'joker', text: 'ハンターが全滅!ジョーカーとスパイの勝利' };
  if (!joker.alive) return { winner: 'hunter', text: 'ジョーカーが死亡!ハンターチームの勝利' };
  return null;
}
function checkWin(room) {
  const r = checkWinResult(room);
  if (r) { room.game.pendingWin = r; setPhase(room, 'result', sec(3)); return true; }
  return false;
}
function finishGame(room, r) {
  const g = room.game;
  g.over = true; clearTimeout(g.timer); clearInterval(g.moveTimer);
  const roles = [...room.players.values()].map((p) => ({ id: p.id, name: p.name, role: p.role, alive: p.alive }));
  broadcast(room, { t: 'gameover', winner: r.winner, text: r.text, roles });
  room.game = null;
  room.players.forEach((p) => { if (!p.connected) room.players.delete(p.id); });
  if (!room.players.has(room.hostId)) {
    const next = [...room.players.values()][0];
    if (next) room.hostId = next.id;
  }
  if (room.players.size === 0) destroyRoom(room); else sendRoom(room);
}
function afterChange(room) {
  const g = room.game;
  if (!g || g.over) return;
  if (g.phase === 'answer' && livingPlayers(room).length && livingPlayers(room).every((q) => q.answer)) return startReveal(room);
  if (g.phase === 'move' && livingPlayers(room).every((q) => q.cell >= 0)) return endMove(room);
  const r = checkWinResult(room);
  if (r && g.phase !== 'result' && g.phase !== 'roles') { g.pendingWin = r; setPhase(room, 'result', sec(3)); }
}

/* ---- 位置・扉・アイテム ---- */
function onPos(room, p, m) {
  const g = room.game;
  if (!g) return;
  if (p.tpUntil && Date.now() < p.tpUntil) return;
  const x = Number(m.x), z = Number(m.z), yaw = Number(m.yaw);
  if (!isFinite(x) || !isFinite(z) || !isFinite(yaw)) return;
  const b = MapData.bounds;
  p.x = clamp(x, b.x1 - 5, b.x2 + 5); p.z = clamp(z, b.z1 - 5, b.z2 + 5); p.yaw = yaw;
  p.moving = m.m ? 1 : 0; p.run = m.r ? 1 : 0;
}
function onDoor(room, p, m) {
  const g = room.game;
  if (!g || !p.alive) return;
  if (g.phase !== 'free' && g.phase !== 'move' && g.phase !== 'countdown') return;
  const i = Number(m.cell);
  const d = g.doors[i];
  if (!d || d.locked) return;
  const c = MapData.cells[i];
  if (Math.hypot(p.x - c.cx, p.z - c.cz) > 5) return;
  if (d.open && playersNearDoor(room, i)) return; /* 扉の下に人がいる間は閉めない */
  d.open = !d.open;
  broadcastDoors(room);
}
function onItem(room, p, m) {
  const g = room.game;
  if (!g || !p.alive || p.role !== 'joker') return;
  if (!['free', 'move', 'answer'].includes(g.phase)) return;
  const k = m.kind;
  if (!ITEM_KEYS.includes(k) || !(p.items[k] > 0)) return;
  if (k === 'mirror') {
    p.items[k]--;
    sendTo(p, { t: 'itemres', kind: 'mirror', suit: p.suit });
  } else if (k === 'crystal') {
    p.items[k]--;
    sendTo(p, { t: 'itemres', kind: 'crystal', suits: shuffle(SUITS.filter((s) => s !== p.suit)).slice(0, 2) });
  } else if (k === 'choice') {
    if (!SUITS.includes(m.arg)) return;
    p.items[k]--;
    sendTo(p, { t: 'itemres', kind: 'choice', suit: m.arg, same: m.arg === p.suit });
  } else if (k === 'hypno') {
    if (p.hypnoMode) return;
    p.items[k]--; p.hypnoMode = true;
    sendTo(p, { t: 'itemres', kind: 'hypno', on: true });
  }
  sendTo(p, { t: 'items', items: p.items });
}
function onHypno(room, p, m) {
  const g = room.game;
  if (!g || !p.alive || p.role !== 'joker' || !p.hypnoMode) return;
  const t = room.players.get(Number(m.target));
  if (!t || !t.alive || t.id === p.id) return;
  if (Math.hypot(t.x - p.x, t.z - p.z) > 4.6) return; /* 狙える範囲は4m(通信の遅れ分だけ少し余裕を持たせる) */
  g.hypnoNext.add(t.id);
  p.hypnoMode = false;
  sendTo(p, { t: 'itemres', kind: 'hypnoDone', name: t.name });
}

/* ---- 位置の配信(約15Hz) ---- */
setInterval(() => {
  rooms.forEach((room) => {
    const g = room.game;
    if (!g) return;
    const all = [...room.players.values()];
    all.forEach((viewer) => {
      if (!viewer.connected) return;
      const arr = [];
      all.forEach((u) => {
        if (u.id === viewer.id) return;
        if (u.alive || !viewer.alive) arr.push([u.id, +u.x.toFixed(2), +u.z.toFixed(2), +u.yaw.toFixed(3), u.moving, u.alive ? 0 : 1, u.run]);
      });
      sendTo(viewer, { t: 'state', p: arr });
    });
  });
}, 66);

server.listen(PORT, () => console.log('listening on ' + PORT + (TS !== 1 ? ' (time scale x' + TS + ')' : '')));
module.exports = { server, _t: { killMany, checkWinResult, resolveAnswers } };
