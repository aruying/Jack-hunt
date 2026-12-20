'use strict';
/* ルールの単体テスト: スパイ死亡の2日後にジョーカーが死ぬ / 全員同時死亡はジョーカーの勝ち */
process.env.PORT = '0';
const { _t, server } = require('../server.js');
const assert = require('assert');

function mkRoom(day) {
  const players = new Map();
  const add = (id, name, role) => players.set(id, { id, name, role, alive: true, suit: 'H', answer: 'H', items: role === 'joker' ? { mirror: 1, crystal: 0, choice: 0, hypno: 0 } : null, connected: false, conn: null, x: 0, z: 0, yaw: 0 });
  add(1, 'J', 'joker'); add(2, 'S', 'spy'); add(3, 'H1', 'hunter'); add(4, 'H2', 'hunter');
  return { code: '0000', hostId: 1, players, settings: {}, game: { day, phase: 'reveal', doors: [], hypnoNext: new Set(), revealedHunters: [], timer: null, moveTimer: null, spyDeathDay: null } };
}
const P = (r, id) => r.players.get(id);
function answerAll(r, correct) { r.players.forEach((p) => { if (p.alive) p.answer = correct.includes(p.id) ? p.suit : 'S'; }); }

/* 2日目にスパイが死亡 */
let r = mkRoom(2);
_t.killMany(r, [2], 'wrong');
assert.strictEqual(r.game.spyDeathDay, 2);
assert.ok(P(r, 1).alive, 'ジョーカーはその場では死なない');
/* 2日目の回答(スパイ以外が正解) */
answerAll(r, [1, 3, 4]); _t.resolveAnswers(r);
assert.ok(P(r, 1).alive && !r.game.pendingWin, '2日目終了時点で生存');
/* 3日目 */
r.game.day = 3; answerAll(r, [1, 3, 4]); _t.resolveAnswers(r);
assert.ok(P(r, 1).alive && !r.game.pendingWin, '3日目の選択時間が終わってもまだ生きている');
/* 4日目の選択時間が終わると死亡 */
r.game.day = 4; answerAll(r, [1, 3, 4]); _t.resolveAnswers(r);
assert.ok(!P(r, 1).alive, '4日目の選択時間が終わるとジョーカーが死亡');
assert.strictEqual(r.game.pendingWin.winner, 'hunter');

/* 死亡の2日後に、ハンターが全滅してもジョーカーも同時に死んだ場合はジョーカーの勝ち */
r = mkRoom(2); _t.killMany(r, [2], 'wrong');
r.game.day = 4; answerAll(r, [1]); _t.resolveAnswers(r);
assert.ok(!P(r, 1).alive && !P(r, 3).alive && !P(r, 4).alive);
assert.strictEqual(r.game.pendingWin.winner, 'joker', '全員同時死亡はジョーカーの勝利');

/* 通常の勝敗 */
r = mkRoom(1); _t.killMany(r, [3, 4], 'wrong');
assert.strictEqual(_t.checkWinResult(r).winner, 'joker');
r = mkRoom(1); _t.killMany(r, [1], 'wrong');
assert.strictEqual(_t.checkWinResult(r).winner, 'hunter');
r = mkRoom(1); _t.killMany(r, [1, 3, 4], 'wrong');
assert.strictEqual(_t.checkWinResult(r).winner, 'joker');
r = mkRoom(1); assert.strictEqual(_t.checkWinResult(r), null);
/* 1日目にスパイが死んでも、ジョーカーは3日目の終わりまで生きる */
r = mkRoom(1); _t.killMany(r, [2], 'timeout');
r.game.day = 2; answerAll(r, [1, 3, 4]); _t.resolveAnswers(r); assert.ok(P(r, 1).alive);
r.game.day = 3; answerAll(r, [1, 3, 4]); _t.resolveAnswers(r); assert.ok(!P(r, 1).alive);
console.log('rules PASS');
server.close(); process.exit(0);
