/* 共有マップデータ(サーバーとクライアントの両方で使う)
   元の平面図(ピクセル)を 0.75 倍に縮小してメートルに変換する。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MapData = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  var K = 0.75;
  var SX = 200 / 1410 * K, SZ = 120 / 795 * K, OX = 105, OY = 70;
  function X(p) { return (p - OX) * SX; }
  function Z(p) { return (p - OY) * SZ; }
  function PX(x) { return x / SX + OX; }
  function PY(z) { return z / SZ + OY; }

  var boxes = [];
  function box(x1, z1, x2, z2, y0, y1, color, solid, wall) {
    boxes.push({ x1: x1, z1: z1, x2: x2, z2: z2, y0: y0, y1: y1, color: color, solid: !!solid, wall: !!wall });
  }
  function wallH(py, a, b, gaps, o) {
    gaps = gaps || []; o = o || {};
    var h = o.h || 3.2, t = o.t || 0.35, col = o.c || 0x8d9097, dh = o.dh || 2.5;
    var z = Z(py), cur = a;
    var gs = gaps.slice().sort(function (p, q) { return p[0] - q[0]; });
    function seg(s, e, e1, e2) { box(X(s) - (e1 ? t / 2 : 0), z - t / 2, X(e) + (e2 ? t / 2 : 0), z + t / 2, 0, h, col, true, true); }
    gs.forEach(function (g) {
      if (g[0] > cur) seg(cur, g[0], cur === a, false);
      if (h > dh + 0.2) box(X(g[0]), z - t / 2, X(g[1]), z + t / 2, dh, h, col, false, false);
      cur = g[1];
    });
    if (b > cur) seg(cur, b, cur === a, true);
  }
  function wallV(px, a, b, gaps, o) {
    gaps = gaps || []; o = o || {};
    var h = o.h || 3.2, t = o.t || 0.35, col = o.c || 0x8d9097, dh = o.dh || 2.5;
    var x = X(px), cur = a;
    var gs = gaps.slice().sort(function (p, q) { return p[0] - q[0]; });
    function seg(s, e, e1, e2) { box(x - t / 2, Z(s) - (e1 ? t / 2 : 0), x + t / 2, Z(e) + (e2 ? t / 2 : 0), 0, h, col, true, true); }
    gs.forEach(function (g) {
      if (g[0] > cur) seg(cur, g[0], cur === a, false);
      if (h > dh + 0.2) box(x - t / 2, Z(g[0]), x + t / 2, Z(g[1]), dh, h, col, false, false);
      cur = g[1];
    });
    if (b > cur) seg(cur, b, cur === a, true);
  }

  /* ---- 部屋(メートル) ---- */
  var rooms = [];
  function room(n, x1, y1, x2, y2, col, roof, lab, tile) {
    rooms.push({ n: n, x1: X(x1), z1: Z(y1), x2: X(x2), z2: Z(y2), col: col, roof: !!roof, lab: !!lab, tile: !!tile });
  }
  room('倉庫', 120, 258, 405, 385, 0x8d7656, true, true);
  room('作業室', 405, 258, 650, 385, 0x7d8187, true, true);
  room('食堂', 120, 385, 650, 525, 0xb9ae96, true, true, true);
  room('設備室', 120, 525, 385, 650, 0x6b7277, true, true);
  room('控室A', 385, 525, 505, 650, 0xa5a095, true, false);
  room('控室B', 505, 525, 650, 650, 0xa5a095, true, false);
  room('会議場', 650, 258, 970, 650, 0xb6b3aa, false, false, true);
  room('廊下', 970, 258, 1010, 650, 0x9d9b94, true, false, true);
  room('医務室', 1010, 258, 1230, 390, 0xd2dadd, true, true, true);
  room('図書室', 1230, 258, 1535, 390, 0x9c7e5d, true, true);
  room('廊下', 1010, 390, 1535, 420, 0x9d9b94, true, false, true);
  room('調理室', 1010, 420, 1295, 520, 0xd9dcdd, true, true, true);
  room('洗濯室', 1295, 420, 1535, 520, 0xc6d0d7, true, true, true);
  room('廊下', 1010, 520, 1535, 545, 0x9d9b94, true, false, true);
  room('事務室', 1010, 545, 1535, 650, 0xb8b3a7, true, true, true);
  room('独房棟 廊下', 265, 650, 745, 690, 0x9a9a96, true, false, true);
  room('独房棟 廊下', 870, 650, 1350, 690, 0x9a9a96, true, false, true);

  /* ---- 独房(16室) ---- */
  var DOOR_W = 2.2;
  var cells = [];
  for (var i = 0; i < 16; i++) {
    var bank = i < 8 ? 0 : 1, k = i % 8;
    var x0 = (bank ? 870 : 265) + 60 * k;
    var cc = x0 + 30;
    cells.push({
      id: i, name: '独房 ' + (i + 1), cx: X(cc), cz: Z(690), w: DOOR_W,
      x1: X(x0), x2: X(x0 + 60), z1: Z(690), z2: Z(810),
      inside: { x1: X(x0) + 0.35, x2: X(x0 + 60) - 0.35, z1: Z(690) + 0.9, z2: Z(810) - 0.3 },
      _cc: cc
    });
    rooms.push({ n: '独房 ' + (i + 1), x1: X(x0), z1: Z(690), x2: X(x0 + 60), z2: Z(810), col: 0x8f8e88, roof: true, lab: false, tile: false });
  }

  /* ---- 外周 ---- */
  var P = { h: 5.2, t: 0.8, c: 0x6b6f75, dh: 3.8 };
  wallH(70, 105, 1515, [], P);
  wallH(865, 105, 780, [], P); wallH(865, 840, 1515, [], P);
  wallV(105, 70, 865, [], P);
  wallV(1515, 70, 865, [], P);
  /* 正門(閉鎖) */
  box(X(780), Z(865) - 0.15, X(840), Z(865) + 0.15, 0, 3.6, 0x3a3e44, true, true);

  /* ---- 建物外壁 ---- */
  var EX = { c: 0x7b7e85 };
  wallH(258, 120, 650, [], EX);
  wallH(258, 970, 1535, [], EX);
  wallH(258, 650, 970, [[780, 840]], EX);
  wallV(120, 258, 650, [], EX);
  wallV(1535, 258, 650, [], EX);
  wallH(650, 120, 745, [], EX);
  wallH(650, 870, 1535, [], EX);
  /* 左棟 */
  wallV(650, 258, 650, [[450, 490]]);
  wallH(385, 120, 650, [[230, 280], [510, 550]]);
  wallH(525, 120, 650, [[230, 270], [430, 470], [550, 590]]);
  wallV(405, 258, 385, []);
  wallV(385, 525, 650, []);
  wallV(505, 525, 650, []);
  /* 右棟 */
  wallV(970, 258, 650, [[440, 480]]);
  wallV(1010, 258, 650, [[300, 340], [390, 420], [520, 545], [590, 630]]);
  wallV(1230, 258, 390, []);
  wallH(390, 1010, 1535, [[1100, 1140], [1340, 1380]]);
  wallH(420, 1010, 1535, [[1130, 1170], [1400, 1440]]);
  wallV(1295, 420, 520, []);
  wallH(520, 1010, 1535, [[1130, 1170], [1400, 1440]]);
  wallH(545, 1010, 1535, [[1200, 1260]]);
  /* 中庭の低い壁 */
  var LOW = { h: 1.0, t: 0.4, c: 0x7d8a6c };
  wallH(340, 685, 780, [], LOW); wallH(340, 840, 935, [], LOW);
  wallH(548, 685, 780, [], LOW); wallH(548, 840, 935, [], LOW);

  /* ---- 独房棟 ---- */
  wallV(265, 650, 810, []);
  wallH(810, 265, 745, []);
  wallH(810, 870, 1350, []);
  wallV(1350, 650, 810, []);
  for (var a = 1; a <= 8; a++) wallV(265 + 60 * a, 690, 810, []);
  for (var b = 0; b < 8; b++) wallV(870 + 60 * b, 690, 810, []);
  var halfPx = (DOOR_W / 2) / SX;
  var gl = [], gr = [];
  for (var c1 = 0; c1 < 8; c1++) { var m1 = 265 + 60 * c1 + 30; gl.push([m1 - halfPx, m1 + halfPx]); }
  for (var c2 = 0; c2 < 8; c2++) { var m2 = 870 + 60 * c2 + 30; gr.push([m2 - halfPx, m2 + halfPx]); }
  wallH(690, 265, 745, gl);
  wallH(690, 870, 1350, gr);

  /* ---- 会議場 ---- */
  var hall = { cx: X(810), cz: Z(452), tableA: 5.6, tableB: 2.9 };
  var spawns = [];
  for (var s = 0; s < 16; s++) {
    var an = s / 16 * Math.PI * 2;
    var dx = Math.cos(an) * 9.4, dz = Math.sin(an) * 6.8;
    spawns.push({ x: hall.cx + dx, z: hall.cz + dz, yaw: Math.atan2(dx, dz) });
  }

  return {
    K: K, SX: SX, SZ: SZ, X: X, Z: Z, PX: PX, PY: PY,
    boxes: boxes, rooms: rooms, cells: cells, spawns: spawns, hall: hall,
    DOOR_W: DOOR_W,
    bounds: { x1: -3, z1: -3, x2: X(1515) + 3, z2: Z(865) + 3 },
    gate: { x1: X(780), x2: X(840), z: Z(865) }
  };
});
