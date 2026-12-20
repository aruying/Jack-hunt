/* 3Dワールド: 建物・扉・キャラクター・当たり判定・経路探索 */
var World = (function () {
  'use strict';
  var M = MapData, X = M.X, Z = M.Z;
  var scene, camera, renderer, canvas;
  var statics = [];            /* 静的な当たり判定 {x1,x2,z1,z2} */
  var doors = [];              /* 扉オブジェクト */
  var avatars = {};
  var matCache = {};
  var unit;
  var pathMesh = null, PATH_MAX = 160;
  var labelSprites = [];
  var tableCanvas = null, tableTex = null, tableList = [], rangeDisc = null, rangeRing = null;

  function lam(c) { return matCache[c] || (matCache[c] = new THREE.MeshLambertMaterial({ color: c })); }
  function blk(x1, z1, x2, z2, y0, y1, color, solid) {
    var m = new THREE.Mesh(unit, lam(color));
    m.scale.set(x2 - x1, y1 - y0, z2 - z1);
    m.position.set((x1 + x2) / 2, (y0 + y1) / 2, (z1 + z2) / 2);
    scene.add(m);
    if (solid) statics.push({ x1: x1, x2: x2, z1: z1, z2: z2 });
    return m;
  }
  /* ピクセル座標で書いた家具(縮小済みのメートルへ変換) */
  function fb(px1, py1, px2, py2, h, color, solid, y0) {
    y0 = y0 || 0;
    return blk(X(px1), Z(py1), X(px2), Z(py2), y0, y0 + h, color, solid !== false);
  }
  function cyl(px, py, rpx, h, color, solid) {
    var r = rpx * M.SX;
    var m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 18), lam(color));
    m.position.set(X(px), h / 2, Z(py)); scene.add(m);
    if (solid !== false) statics.push({ x1: X(px) - r, x2: X(px) + r, z1: Z(py) - r, z2: Z(py) + r });
    return m;
  }

  var tileTex = null;
  function makeTileTex() {
    var c = document.createElement('canvas'); c.width = c.height = 64;
    var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 64);
    g.strokeStyle = '#cfcfcf'; g.lineWidth = 2; g.strokeRect(1, 1, 62, 62);
    var t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
  }
  function floorM(x1, z1, x2, z2, color, layer, tile) {
    var w = x2 - x1, d = z2 - z1;
    var opts = { color: color, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -layer };
    if (tile) { var t = tileTex.clone(); t.needsUpdate = true; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(w / 3, d / 3); opts.map = t; }
    var m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial(opts));
    m.scale.set(w, 1, d); m.position.set((x1 + x2) / 2, 0.02 * layer, (z1 + z2) / 2); scene.add(m); return m;
  }
  var lightMat, ceilMat;
  function ceilingM(x1, z1, x2, z2) {
    var w = x2 - x1, d = z2 - z1;
    var m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2), ceilMat);
    m.scale.set(w, 1, d); m.position.set((x1 + x2) / 2, 3.22, (z1 + z2) / 2); scene.add(m);
    var nx = Math.max(1, Math.round(w / 9)), nz = Math.max(1, Math.round(d / 7));
    for (var i = 0; i < nx; i++) for (var j = 0; j < nz; j++) {
      var l = new THREE.Mesh(unit, lightMat);
      l.scale.set(1.4, 0.06, 0.6);
      l.position.set(x1 + (i + 0.5) * w / nx, 3.18, z1 + (j + 0.5) * d / nz); scene.add(l);
    }
  }

  function drawTable() {
    if (!tableCanvas) return;
    var g = tableCanvas.getContext('2d'), W = tableCanvas.width, H = tableCanvas.height, list = tableList, n = list.length;
    g.fillStyle = '#5e3c21'; g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(230,220,200,.35)'; g.lineWidth = 6; g.strokeRect(10, 10, W - 20, H - 20);
    if (n) {
      var cols = n > 8 ? 4 : (n > 3 ? 2 : 1), rows = Math.ceil(n / cols);
      var cw = (W - 60) / cols, ch = (H - 60) / rows, fs = Math.max(20, Math.min(58, ch * 0.5));
      g.font = '700 ' + fs + 'px "Noto Sans JP","Hiragino Kaku Gothic ProN","Yu Gothic",Meiryo,sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      list.forEach(function (p, i) {
        var cx = 30 + (i % cols + 0.5) * cw, cy = 30 + (Math.floor(i / cols) + 0.5) * ch;
        var maxW = cw - 24;
        g.fillStyle = p.dead ? '#8b7360' : '#f1ead8';
        g.fillText(p.name, cx, cy, maxW);
        if (p.dead) {
          var tw = Math.min(maxW, g.measureText(p.name).width) / 2 + 10, th = fs * 0.62;
          g.strokeStyle = '#e02a2a'; g.lineWidth = Math.max(5, fs / 7); g.lineCap = 'round';
          g.beginPath(); g.moveTo(cx - tw, cy - th); g.lineTo(cx + tw, cy + th); g.moveTo(cx + tw, cy - th); g.lineTo(cx - tw, cy + th); g.stroke();
        }
      });
    }
    tableTex.needsUpdate = true;
  }
  function setTableNames(list) { tableList = list || []; drawTable(); }
  /* 自分の声が届く範囲(半径20m)を床に薄い黄色で表示 */
  function buildRange() {
    var col = 0xffe27a;
    rangeDisc = new THREE.Mesh(new THREE.CircleGeometry(20, 80).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.11, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
    rangeRing = new THREE.Mesh(new THREE.RingGeometry(19.6, 20, 96).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.38, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -7, polygonOffsetUnits: -7 }));
    rangeDisc.position.y = 0.11; rangeRing.position.y = 0.115; rangeDisc.visible = rangeRing.visible = false;
    scene.add(rangeDisc); scene.add(rangeRing);
  }
  function setRange(x, z, show) {
    if (!rangeDisc) return;
    rangeDisc.visible = rangeRing.visible = !!show;
    if (show) { rangeDisc.position.x = rangeRing.position.x = x; rangeDisc.position.z = rangeRing.position.z = z; }
  }

  /* ---------------- 看板 ---------------- */
  function label(text, x, y, z, sc, color) {
    var c = document.createElement('canvas'); c.width = 512; c.height = 128;
    var g = c.getContext('2d');
    g.font = '700 60px "Noto Sans JP","Hiragino Kaku Gothic ProN","Yu Gothic",Meiryo,sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    var w = Math.min(500, g.measureText(text).width + 60);
    g.fillStyle = 'rgba(18,21,26,.84)'; g.fillRect(256 - w / 2, 14, w, 100);
    g.fillStyle = color || '#ffffff'; g.fillText(text, 256, 68);
    var t = new THREE.CanvasTexture(c);
    var s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, fog: false }));
    s.position.set(x, y, z); s.scale.set(sc * 4, sc, 1); scene.add(s);
    labelSprites.push(s);
    return s;
  }

  /* ---------------- 構築 ---------------- */
  function build() {
    unit = new THREE.BoxGeometry(1, 1, 1);
    lightMat = new THREE.MeshBasicMaterial({ color: 0xffe6b0 });
    ceilMat = new THREE.MeshBasicMaterial({ color: 0x3b3a38 });
    tileTex = makeTileTex();

    var grass = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x2c4326 }));
    grass.position.set(75, -0.03, 45); scene.add(grass);
    floorM(X(105), Z(70), X(1515), Z(865), 0x8c908b, 1);
    floorM(X(120), Z(75), X(1500), Z(255), 0xc79a5a, 2);
    floorM(X(780), Z(865), X(840), Z(1270), 0x575c63, 2);
    floorM(X(745), Z(650), X(870), Z(865), 0xa3a49f, 2, true);

    M.rooms.forEach(function (r) {
      floorM(r.x1, r.z1, r.x2, r.z2, r.col, 3, r.tile);
      if (r.roof) ceilingM(r.x1, r.z1, r.x2, r.z2);
    });

    /* 運動広場以外は全て屋根で覆う */
    var roof = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2c2b2a }));
    roof.scale.set(X(1515) - X(105), 1, Z(865) - Z(258) + 0.4); roof.position.set((X(105) + X(1515)) / 2, 3.25, (Z(258) - 0.2 + Z(865) + 0.2) / 2); scene.add(roof);

    /* 壁 */
    M.boxes.forEach(function (b) { blk(b.x1, b.z1, b.x2, b.z2, b.y0, b.y1, b.color, b.solid); });

    buildCells();
    buildFurniture();
    buildYard();
    buildTowers();
    buildTrees();
    buildLabels();
    buildDoors();
    buildPathDots();
    buildRange();
  }

  function buildCells() {
    M.cells.forEach(function (c) {
      var cx = (c.x1 + c.x2) / 2, zb = c.z2 - 0.2;
      blk(cx - 2.6, zb - 1.0, cx - 0.6, zb, 0, 0.5, 0x4d6f9c, true);
      blk(cx - 2.6, zb - 1.0, cx - 1.7, zb - 0.2, 0.5, 0.62, 0xe8ecef, false);
      blk(cx + 0.9, zb - 0.7, cx + 2.4, zb, 0, 0.75, 0x9b8a73, true);
      var t = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.22, 0.45, 12), lam(0xf1f3f4));
      t.position.set(cx + 2.8, 0.22, zb - 1.1); scene.add(t);
      statics.push({ x1: cx + 2.5, x2: cx + 3.1, z1: zb - 1.4, z2: zb - 0.8 });
    });
  }

  function buildFurniture() {
    /* 倉庫 */
    for (var i = 0; i < 5; i++) fb(140 + i * 52, 275, 152 + i * 52, 365, 2.2, 0xa5763a);
    fb(200, 372, 214, 382, 1.0, 0xb88a4e); fb(300, 372, 318, 383, 0.8, 0xb88a4e); fb(350, 366, 366, 380, 1.2, 0xa27034);
    /* 作業室 */
    [[430, 285, 500, 300], [430, 322, 500, 337], [550, 285, 620, 300], [550, 322, 620, 337]].forEach(function (r) {
      fb(r[0], r[1], r[2], r[3], 0.9, 0x6b6f76); fb(r[0] + 6, r[1] + 2, r[0] + 18, r[1] + 8, 0.25, 0xc6a24a, false, 0.9);
    });
    /* 食堂 */
    [[130, 220, [400, 427, 500]], [290, 420, [400, 427, 500]], [440, 500, [400, 427]], [560, 640, [400, 427]]].forEach(function (c) {
      c[2].forEach(function (y) {
        fb(c[0], y, c[1], y + 8, 0.8, 0x7a5c3b);
        fb(c[0], y - 7, c[1], y - 2, 0.45, 0x5a5149, false); fb(c[0], y + 10, c[1], y + 15, 0.45, 0x5a5149, false);
      });
    });
    /* 設備室 */
    [[150, 565], [190, 565], [150, 615], [190, 615]].forEach(function (p) { cyl(p[0], p[1], 14, 3.0, 0x7d8a86); });
    cyl(320, 572, 18, 2.8, 0x6b7a76); cyl(320, 622, 18, 2.8, 0x6b7a76);
    fb(250, 590, 290, 625, 1.5, 0x4e5f57);
    /* 控室 */
    [[395, 560, 425, 572], [395, 600, 425, 612], [470, 570, 500, 582], [470, 610, 500, 622], [515, 570, 545, 582], [515, 610, 545, 622], [600, 570, 640, 582], [600, 610, 640, 622]].forEach(function (r) {
      fb(r[0], r[1], r[2], r[3], 0.75, 0x9b7a4e); fb(r[0] + 10, r[1] + 3, r[0] + 18, r[1] + 8, 0.35, 0x23272d, false, 0.75);
    });
    /* 会議場のテーブルと椅子 */
    var h = M.hall;
    var tb = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.8, 40), lam(0x7a4f2a));
    tb.scale.set(h.tableA, 1, h.tableB); tb.position.set(h.cx, 0.4, h.cz); scene.add(tb);
    statics.push({ x1: h.cx - h.tableA + 0.5, x2: h.cx + h.tableA - 0.5, z1: h.cz - h.tableB + 0.3, z2: h.cz + h.tableB - 0.3 });
    /* 机の上に参加者の名前(死亡した人は赤い×で消される) */
    tableCanvas = document.createElement('canvas'); tableCanvas.width = 1024; tableCanvas.height = 530;
    tableTex = new THREE.CanvasTexture(tableCanvas);
    var tp = new THREE.Mesh(new THREE.PlaneGeometry(h.tableA * 1.4, h.tableB * 1.4).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tableTex, color: 0xd8d2c4 }));
    tp.position.set(h.cx, 0.815, h.cz); scene.add(tp);
    drawTable();
    for (var k = 0; k < 24; k++) {
      var an = k / 24 * Math.PI * 2, ex = h.cx + Math.cos(an) * (h.tableA + 1.1), ez = h.cz + Math.sin(an) * (h.tableB + 1.1);
      blk(ex - 0.25, ez - 0.25, ex + 0.25, ez + 0.25, 0, 0.9, 0x40444c, false);
    }
    [[690, 525], [930, 525], [690, 365], [930, 365]].forEach(function (p) {
      var pot = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.45, 0.55, 12), lam(0x8a5b3c));
      pot.position.set(X(p[0]), 0.28, Z(p[1])); scene.add(pot);
      var bush = new THREE.Mesh(new THREE.SphereGeometry(0.8, 12, 10), lam(0x3f7a3a));
      bush.position.set(X(p[0]), 1.2, Z(p[1])); scene.add(bush);
      statics.push({ x1: X(p[0]) - 0.6, x2: X(p[0]) + 0.6, z1: Z(p[1]) - 0.6, z2: Z(p[1]) + 0.6 });
    });
    [[685, 262, 780, 312], [835, 262, 930, 312], [680, 592, 780, 645], [850, 592, 930, 645]].forEach(function (r) {
      fb(r[0], r[1], r[2], r[3], 3.0, 0x666b72); fb(r[0] - 3, r[1] - 3, r[2] + 3, r[3] + 3, 0.25, 0x42464c, false, 3.0);
    });
    /* 医務室 */
    [1030, 1070, 1110, 1150, 1190].forEach(function (x) { fb(x, 275, x + 14, 282, 0.55, 0xeef2f3); });
    [1160, 1195].forEach(function (x) { fb(x, 352, x + 14, 359, 0.55, 0xeef2f3); });
    fb(1215, 300, 1226, 340, 1.8, 0xbfc7cc);
    var zc = Z(268);
    blk(X(1112), zc - 0.1, X(1126), zc + 0.1, 1.8, 2.1, 0xc63b3b, false);
    blk(X(1116), zc - 0.1, X(1122), zc + 0.1, 1.5, 2.4, 0xc63b3b, false);
    /* 図書室 */
    for (var s = 0; s < 6; s++) fb(1250 + s * 45, 270, 1262 + s * 45, 340, 2.4, 0x6b4a2b);
    fb(1260, 362, 1310, 370, 0.8, 0x8c6a43); fb(1410, 362, 1470, 370, 0.8, 0x8c6a43);
    /* 調理室 */
    fb(1020, 430, 1120, 440, 0.95, 0xb9c0c6); fb(1180, 430, 1290, 440, 0.95, 0xb9c0c6);
    fb(1050, 465, 1250, 480, 0.95, 0xb9c0c6);
    /* 洗濯室 */
    for (var w = 0; w < 13; w++) { var wx = 1315 + w * 14; if (wx + 10 > 1395 && wx < 1445) continue; fb(wx, 430, wx + 10, 444, 0.95, 0xeef1f3); }
    fb(1320, 490, 1390, 498, 0.85, 0x8f9aa3);
    /* 事務室 */
    [570, 615].forEach(function (y) { for (var d = 0; d < 7; d++) { var x = 1050 + d * 70; fb(x, y, x + 40, y + 9, 0.75, 0xa07844); fb(x + 14, y + 2, x + 24, y + 7, 0.35, 0x23272d, false, 0.75); } });
  }

  function buildYard() {
    var x1 = X(1105), x2 = X(1415), z1 = Z(120), z2 = Z(240);
    var W = x2 - x1, D = z2 - z1, ppm = 20;
    var c = document.createElement('canvas'); c.width = Math.round(W * ppm); c.height = Math.round(D * ppm);
    var g = c.getContext('2d');
    for (var i = 0; i < 12; i++) { g.fillStyle = i % 2 ? '#3f9a3f' : '#46a644'; g.fillRect(i * c.width / 12, 0, c.width / 12 + 1, c.height); }
    g.strokeStyle = '#f3f6f0'; g.lineWidth = 4;
    var m = 8; g.strokeRect(m, m, c.width - 2 * m, c.height - 2 * m);
    g.beginPath(); g.moveTo(c.width / 2, m); g.lineTo(c.width / 2, c.height - m); g.stroke();
    g.beginPath(); g.arc(c.width / 2, c.height / 2, 3 * ppm, 0, Math.PI * 2); g.stroke();
    var bd = 5 * ppm, bh = 9 * ppm;
    g.strokeRect(m, c.height / 2 - bh / 2, bd, bh); g.strokeRect(c.width - m - bd, c.height / 2 - bh / 2, bd, bh);
    var t = new THREE.CanvasTexture(c);
    var p = new THREE.Mesh(new THREE.PlaneGeometry(W, D).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ map: t, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    p.position.set((x1 + x2) / 2, 0.07, (z1 + z2) / 2); scene.add(p);
    var zc = (z1 + z2) / 2;
    [x1 + 0.3, x2 - 0.3].forEach(function (gx) {
      blk(gx - 0.06, zc - 3.72, gx + 0.06, zc - 3.6, 0, 2.44, 0xf2f2f2, true);
      blk(gx - 0.06, zc + 3.6, gx + 0.06, zc + 3.72, 0, 2.44, 0xf2f2f2, true);
      blk(gx - 0.06, zc - 3.66, gx + 0.06, zc + 3.66, 2.38, 2.44, 0xf2f2f2, false);
    });
    function pullup(px, py) { fb(px, py, px + 2, py + 3, 2.4, 0x8b8f96); fb(px + 16, py, px + 18, py + 3, 2.4, 0x8b8f96); fb(px, py, px + 18, py + 3, 0.1, 0x8b8f96, false, 2.3); }
    [[410, 150], [440, 150], [490, 210], [900, 210]].forEach(function (q) { pullup(q[0], q[1]); });
    [[565, 148], [610, 215], [655, 215], [928, 138], [1018, 172], [1082, 230]].forEach(function (q) { fb(q[0], q[1], q[0] + 30, q[1] + 5, 0.5, 0x6a5a46); });
    fb(228, 152, 345, 228, 3.6, 0x5d626a); fb(224, 148, 349, 232, 0.3, 0x3a3e44, false, 3.6);
  }

  function buildTowers() {
    [[132, 96], [1488, 96], [132, 842], [1488, 842]].forEach(function (p) {
      var cx = X(p[0]), cz = Z(p[1]);
      blk(cx - 2.2, cz - 2.2, cx + 2.2, cz + 2.2, 0, 7.5, 0x6d7078, true);
      blk(cx - 3.0, cz - 3.0, cx + 3.0, cz + 3.0, 7.5, 10.2, 0x3d4045, true);
      blk(cx - 2.9, cz - 2.9, cx + 2.9, cz + 2.9, 8.3, 9.3, 0xffe7a0, false);
      blk(cx - 3.4, cz - 3.4, cx + 3.4, cz + 3.4, 10.2, 10.7, 0x2a2d31, false);
    });
  }

  function buildTrees() {
    var seed = 7; function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
    var N = 420;
    var trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.35, 0.5, 1, 6), lam(0x5b4630), N);
    var tops = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 7), new THREE.MeshLambertMaterial({ color: 0xffffff }), N);
    var d = new THREE.Object3D(), col = new THREE.Color(), n = 0;
    var b = M.bounds;
    while (n < N) {
      var x = -70 + rnd() * 290, z = -60 + rnd() * 220;
      if (x > b.x1 - 5 && x < b.x2 + 5 && z > b.z1 - 5 && z < b.z2 + 5) continue;
      if (x > 66 && x < 84 && z > 80) continue;
      var h = 6 + rnd() * 7, r = 2 + rnd() * 1.8;
      d.position.set(x, h * 0.18, z); d.scale.set(1, h * 0.36, 1); d.rotation.set(0, 0, 0); d.updateMatrix(); trunks.setMatrixAt(n, d.matrix);
      d.position.set(x, h * 0.36 + h * 0.5, z); d.scale.set(r, h, r); d.updateMatrix(); tops.setMatrixAt(n, d.matrix);
      col.setHSL(0.27 + rnd() * 0.06, 0.45, 0.2 + rnd() * 0.1); tops.setColorAt(n, col);
      n++;
    }
    scene.add(trunks); scene.add(tops);
  }

  function buildLabels() {
    M.rooms.forEach(function (r) { if (r.lab) label(r.n, (r.x1 + r.x2) / 2, 2.6, (r.z1 + r.z2) / 2, 1.0); });
    label('会議場', M.hall.cx, 4.2, M.hall.cz, 1.3);
    label('運動広場', X(800), 6.2, Z(175), 2.0);
    label('正門', X(810), 6.6, Z(865), 1.5, '#f2c15c');
  }

  /* ---------------- 扉 ---------------- */
  var doorTex = null;
  function makeDoorTex() {
    var c = document.createElement('canvas'); c.width = 128; c.height = 128;
    var g = c.getContext('2d');
    g.fillStyle = '#3d434b'; g.fillRect(0, 0, 128, 128);
    g.fillStyle = '#5a626c';
    for (var i = 6; i < 128; i += 14) g.fillRect(i, 0, 5, 128);
    g.fillStyle = '#272b31'; g.fillRect(0, 56, 128, 12);
    g.fillStyle = '#c9a641'; g.fillRect(100, 60, 14, 5);
    var t = new THREE.CanvasTexture(c); return t;
  }
  function buildDoors() {
    doorTex = makeDoorTex();
    M.cells.forEach(function (c) {
      var mat = new THREE.MeshLambertMaterial({ map: doorTex });
      var panel = new THREE.Mesh(new THREE.BoxGeometry(c.w, 2.5, 0.12), mat);
      panel.position.set(c.cx, 1.25, c.cz); scene.add(panel);
      var lampMat = new THREE.MeshBasicMaterial({ color: 0x3fbf5a });
      var lamp = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.16, 0.1), lampMat);
      lamp.position.set(c.cx, 2.78, c.cz - 0.2); scene.add(lamp);
      label(c.name, c.cx, 3.0 + 0.0, c.cz - 0.3, 0.5);
      var col = { x1: c.cx - c.w / 2, x2: c.cx + c.w / 2, z1: c.cz - 0.12, z2: c.cz + 0.12 };
      var d = { cell: c, panel: panel, lamp: lamp, lampMat: lampMat, t: 0, open: true, locked: false, owner: 0, col: col, active: false };
      panel.userData.doorIndex = c.id;
      doors.push(d);
    });
    applyDoors(M.cells.map(function () { return [1, 0, 0]; }), true);
  }
  function applyDoors(arr, instant) {
    arr.forEach(function (a, i) {
      var d = doors[i]; if (!d) return;
      d.open = !!a[0]; d.locked = !!a[1]; d.owner = a[2] || 0;
      d.active = !d.open;
      d.lampMat.color.setHex(d.locked ? 0xe0413a : (d.open ? 0x3fbf5a : 0xe0a33a));
      if (instant) { d.t = d.open ? 1 : 0; d.panel.position.x = d.cell.cx + d.t * 2.3; }
    });
  }
  function updateDoors(dt) {
    doors.forEach(function (d) {
      var target = d.open ? 1 : 0;
      if (d.t !== target) {
        var step = dt * 3;
        d.t = d.t < target ? Math.min(target, d.t + step) : Math.max(target, d.t - step);
        d.panel.position.x = d.cell.cx + d.t * 2.3;
      }
    });
  }

  /* ---------------- 当たり判定 ---------------- */
  function hit(c, x, z, r) {
    var cx = x < c.x1 ? c.x1 : (x > c.x2 ? c.x2 : x), cz = z < c.z1 ? c.z1 : (z > c.z2 ? c.z2 : z);
    var dx = x - cx, dz = z - cz; return dx * dx + dz * dz < r * r;
  }
  function collidesStatic(x, z, r) {
    for (var i = 0; i < statics.length; i++) if (hit(statics[i], x, z, r)) return true;
    return false;
  }
  function collides(x, z, r, ghost) {
    if (collidesStatic(x, z, r)) return true;
    if (!ghost) for (var i = 0; i < doors.length; i++) if (doors[i].active && hit(doors[i].col, x, z, r)) return true;
    return false;
  }

  /* ---------------- 経路探索(独房までの黄色い点) ---------------- */
  var NAV = { s: 0.75, x0: -3, z0: -3, nx: 0, nz: 0, blocked: null, fields: {} };
  function buildNav() {
    var b = M.bounds;
    NAV.nx = Math.ceil((b.x2 - b.x1 + 6) / NAV.s); NAV.nz = Math.ceil((b.z2 - b.z1 + 6) / NAV.s);
    NAV.x0 = b.x1 - 3; NAV.z0 = b.z1 - 3;
    NAV.blocked = new Uint8Array(NAV.nx * NAV.nz);
    for (var j = 0; j < NAV.nz; j++) for (var i = 0; i < NAV.nx; i++) {
      var x = NAV.x0 + (i + 0.5) * NAV.s, z = NAV.z0 + (j + 0.5) * NAV.s;
      NAV.blocked[j * NAV.nx + i] = collidesStatic(x, z, 0.5) ? 1 : 0;
    }
  }
  function nodeOf(x, z) {
    return { i: Math.max(0, Math.min(NAV.nx - 1, Math.floor((x - NAV.x0) / NAV.s))), j: Math.max(0, Math.min(NAV.nz - 1, Math.floor((z - NAV.z0) / NAV.s))) };
  }
  function freeNear(i, j) {
    if (!NAV.blocked[j * NAV.nx + i]) return { i: i, j: j };
    for (var r = 1; r < 6; r++) for (var dj = -r; dj <= r; dj++) for (var di = -r; di <= r; di++) {
      var a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= NAV.nx || b >= NAV.nz) continue;
      if (!NAV.blocked[b * NAV.nx + a]) return { i: a, j: b };
    }
    return { i: i, j: j };
  }
  function field(cellIdx) {
    if (NAV.fields[cellIdx]) return NAV.fields[cellIdx];
    var c = M.cells[cellIdx];
    var st = nodeOf((c.x1 + c.x2) / 2, c.z1 + 2.2);
    st = freeNear(st.i, st.j);
    var nx = NAV.nx, nz = NAV.nz, dist = new Int32Array(nx * nz).fill(-1);
    var q = new Int32Array(nx * nz), qh = 0, qt = 0;
    dist[st.j * nx + st.i] = 0; q[qt++] = st.j * nx + st.i;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    while (qh < qt) {
      var cur = q[qh++], ci = cur % nx, cj = (cur - ci) / nx, cd = dist[cur];
      for (var k = 0; k < 8; k++) {
        var ni = ci + dirs[k][0], nj = cj + dirs[k][1];
        if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
        var n = nj * nx + ni;
        if (dist[n] >= 0 || NAV.blocked[n]) continue;
        if (k >= 4 && (NAV.blocked[cj * nx + ni] || NAV.blocked[nj * nx + ci])) continue;
        dist[n] = cd + 1; q[qt++] = n;
      }
    }
    NAV.fields[cellIdx] = dist;
    return dist;
  }
  /* 現在地から独房の中までの経路(ワールド座標の配列) */
  function pathTo(x, z, cellIdx) {
    var dist = field(cellIdx), nx = NAV.nx, nz = NAV.nz;
    var s = nodeOf(x, z), i = s.i, j = s.j;
    if (dist[j * nx + i] < 0) { var f = freeNear(i, j); i = f.i; j = f.j; }
    if (dist[j * nx + i] < 0) return [];
    var pts = [{ x: x, z: z }];
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    var guard = 2000;
    while (dist[j * nx + i] > 0 && guard-- > 0) {
      var best = -1, bi = i, bj = j, bd = dist[j * nx + i];
      for (var k = 0; k < 8; k++) {
        var ni = i + dirs[k][0], nj = j + dirs[k][1];
        if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
        var d = dist[nj * nx + ni];
        if (d >= 0 && d < bd) { bd = d; bi = ni; bj = nj; best = k; }
      }
      if (best < 0) break;
      i = bi; j = bj;
      pts.push({ x: NAV.x0 + (i + 0.5) * NAV.s, z: NAV.z0 + (j + 0.5) * NAV.s });
    }
    return pts;
  }
  function buildPathDots() {
    var geo = new THREE.CylinderGeometry(0.22, 0.22, 0.03, 12);
    pathMesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: 0xffd23a }), PATH_MAX);
    pathMesh.count = 0; pathMesh.frustumCulled = false; scene.add(pathMesh);
  }
  /* 経路を一定間隔の点にして床に表示。点の配列を返す(ミニマップ用) */
  function setPath(pts) {
    var dots = [], acc = 0, spacing = 1.7;
    if (pts && pts.length > 1) {
      var carry = spacing * 0.5;
      for (var i = 1; i < pts.length; i++) {
        var ax = pts[i - 1].x, az = pts[i - 1].z, bx = pts[i].x, bz = pts[i].z;
        var seg = Math.hypot(bx - ax, bz - az);
        while (carry <= seg) {
          var t = carry / seg; dots.push({ x: ax + (bx - ax) * t, z: az + (bz - az) * t }); carry += spacing;
        }
        carry -= seg;
      }
    }
    var d = new THREE.Object3D(), n = Math.min(dots.length, PATH_MAX);
    for (var k = 0; k < n; k++) { d.position.set(dots[k].x, 0.1, dots[k].z); d.updateMatrix(); pathMesh.setMatrixAt(k, d.matrix); }
    pathMesh.count = n; pathMesh.instanceMatrix.needsUpdate = true;
    return dots;
  }

  /* ---------------- キャラクター ---------------- */
  var suitTex = {}, suitGeo, boxGeo, headGeo, torusGeo;
  var SUIT_CH = { H: '\u2665', S: '\u2660', C: '\u2663', D: '\u2666' };
  var SUIT_COL = { H: '#d6262f', D: '#d6262f', S: '#15171a', C: '#15171a' };
  function makeSuitTextures() {
    ['H', 'S', 'C', 'D'].forEach(function (s) {
      var c = document.createElement('canvas'); c.width = c.height = 128;
      var g = c.getContext('2d');
      g.fillStyle = '#f4f1e8'; g.fillRect(0, 0, 128, 128);
      g.strokeStyle = '#2a2a2a'; g.lineWidth = 6; g.strokeRect(3, 3, 122, 122);
      g.fillStyle = SUIT_COL[s]; g.font = '100px serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(SUIT_CH[s], 64, 70);
      suitTex[s] = new THREE.CanvasTexture(c);
    });
    suitGeo = new THREE.PlaneGeometry(0.42, 0.42);
    boxGeo = unit; headGeo = new THREE.SphereGeometry(0.28, 20, 16);
    torusGeo = new THREE.TorusGeometry(0.095, 0.013, 6, 16, Math.PI);
  }
  function nameTexture(text) {
    var c = document.createElement('canvas'); c.width = 320; c.height = 64;
    var g = c.getContext('2d');
    g.font = '700 34px "Noto Sans JP","Hiragino Kaku Gothic ProN","Yu Gothic",Meiryo,sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    var w = Math.min(310, g.measureText(text).width + 36);
    g.fillStyle = 'rgba(10,12,15,.72)';
    g.beginPath(); if (g.roundRect) g.roundRect(160 - w / 2, 8, w, 48, 12); else g.rect(160 - w / 2, 8, w, 48); g.fill();
    g.fillStyle = '#fff'; g.fillText(text, 160, 33, 290);
    return new THREE.CanvasTexture(c);
  }
  function createAvatar(id, name) {
    var root = new THREE.Group(), body = new THREE.Group();
    root.add(body);
    var mats = [];
    function dark() { var m = new THREE.MeshLambertMaterial({ color: 0x1b1b1f }); mats.push(m); return m; }
    function white() { var m = new THREE.MeshBasicMaterial({ color: 0xffffff }); mats.push(m); return m; }
    function part(geo, mat, sx, sy, sz, x, y, z, parent) {
      var m = new THREE.Mesh(geo, mat); m.scale.set(sx, sy, sz); m.position.set(x, y, z); (parent || body).add(m); return m;
    }
    var dm = dark();
    var legL = new THREE.Group(), legR = new THREE.Group();
    legL.position.set(-0.12, 0.6, 0); legR.position.set(0.12, 0.6, 0); body.add(legL); body.add(legR);
    part(boxGeo, dm, 0.21, 0.6, 0.22, 0, -0.3, 0, legL); part(boxGeo, dm, 0.21, 0.6, 0.22, 0, -0.3, 0, legR);
    part(boxGeo, dm, 0.5, 0.62, 0.26, 0, 0.91, 0);
    var armL = new THREE.Group(), armR = new THREE.Group();
    armL.position.set(-0.34, 1.19, 0); armR.position.set(0.34, 1.19, 0); body.add(armL); body.add(armR);
    part(boxGeo, dm, 0.14, 0.56, 0.2, 0, -0.27, 0, armL); part(boxGeo, dm, 0.14, 0.56, 0.2, 0, -0.27, 0, armR);
    var head = new THREE.Mesh(headGeo, dm); head.position.set(0, 1.5, 0); body.add(head);
    var wm = white();
    part(boxGeo, wm, 0.045, 0.13, 0.02, -0.1, 1.55, -0.262);
    part(boxGeo, wm, 0.045, 0.13, 0.02, 0.1, 1.55, -0.262);
    var mouth = new THREE.Mesh(torusGeo, wm); mouth.rotation.z = Math.PI; mouth.position.set(0, 1.5, -0.262); body.add(mouth);
    /* 背中のスート */
    var suitMat = new THREE.MeshBasicMaterial({ map: suitTex.H }); mats.push(suitMat);
    var suit = new THREE.Mesh(suitGeo, suitMat); suit.position.set(0, 0.93, 0.137); suit.visible = false; body.add(suit);
    var sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: nameTexture(name), transparent: true }));
    sprite.scale.set(1.5, 0.3, 1); sprite.position.set(0, 2.15, 0); root.add(sprite);
    scene.add(root);
    var av = {
      id: id, name: name, root: root, body: body, legL: legL, legR: legR, armL: armL, armR: armR, suit: suit, suitMat: suitMat,
      sprite: sprite, mats: mats, x: 0, z: 0, yaw: 0, tx: 0, tz: 0, tyaw: 0, moving: false, run: false, phase: Math.random() * 6, dead: false, ghost: false, glow: false
    };
    return av;
  }
  function setSuit(av, s) {
    if (!s) { av.suit.visible = false; return; }
    av.suitMat.map = suitTex[s]; av.suitMat.needsUpdate = true; av.suit.visible = !av.dead;
  }
  function setDead(av, dead) {
    av.dead = dead;
    if (dead) { av.body.rotation.x = Math.PI / 2; av.body.position.y = 0.3; av.suit.visible = false; av.legL.rotation.x = av.legR.rotation.x = av.armL.rotation.x = av.armR.rotation.x = 0; }
    else { av.body.rotation.x = 0; av.body.position.y = 0; }
  }
  function setGhost(av, ghost) {
    av.ghost = ghost;
    av.mats.forEach(function (m) { m.transparent = ghost; m.opacity = ghost ? 0.3 : 1; m.needsUpdate = true; });
    av.sprite.material.opacity = ghost ? 0.45 : 1;
  }
  function setGlow(av, on) {
    if (av.glow === on) return; av.glow = on;
    av.mats.forEach(function (m) { if (m.emissive) m.emissive.setHex(on ? 0xffe066 : 0x000000); });
  }
  function setName(av, name) { av.name = name; av.sprite.material.map = nameTexture(name); av.sprite.material.needsUpdate = true; }
  function stepAvatar(av, dt, t) {
    var k = 1 - Math.exp(-14 * dt);
    av.x += (av.tx - av.x) * k; av.z += (av.tz - av.z) * k;
    var dy = av.tyaw - av.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); av.yaw += dy * k;
    av.root.position.set(av.x, 0, av.z); av.root.rotation.y = av.yaw;
    if (av.dead) return;
    if (av.moving) {
      av.phase += dt * (av.run ? 11 : 7.5);
      var sw = Math.sin(av.phase) * (av.run ? 0.9 : 0.65);
      av.legL.rotation.x = sw; av.legR.rotation.x = -sw; av.armL.rotation.x = -sw; av.armR.rotation.x = sw;
    } else {
      av.legL.rotation.x *= 0.8; av.legR.rotation.x *= 0.8; av.armL.rotation.x *= 0.8; av.armR.rotation.x *= 0.8;
    }
  }
  function addAvatar(id, name) { if (avatars[id]) return avatars[id]; avatars[id] = createAvatar(id, name); return avatars[id]; }
  function removeAvatar(id) { var a = avatars[id]; if (!a) return; scene.remove(a.root); delete avatars[id]; }
  function clearAvatars() { Object.keys(avatars).forEach(removeAvatar); }

  /* ---------------- 現在地の名前 ---------------- */
  function roomAt(x, z) {
    for (var i = 0; i < M.rooms.length; i++) { var r = M.rooms[i]; if (x >= r.x1 && x < r.x2 && z >= r.z1 && z < r.z2) return r.n; }
    var b = M.bounds;
    if (x < 0 || x > b.x2 - 3 || z < 0) return '敷地外';
    if (z > b.z2 - 3) return '正門前';
    if (z < Z(255) && x > X(120) && x < X(1500)) return '運動広場';
    if (x > X(745) && x < X(870) && z > Z(650)) return '中央通路';
    return '屋外';
  }

  /* ---------------- 初期化 ---------------- */
  var SKY = 0x090c11;
  function init(cv) {
    canvas = cv;
    renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    scene = new THREE.Scene();
    scene.background = new THREE.Color(SKY);
    scene.fog = new THREE.Fog(SKY, 18, 120);
    camera = new THREE.PerspectiveCamera(72, 1, 0.15, 700);
    camera.rotation.order = 'YXZ';
    scene.add(new THREE.HemisphereLight(0x9aa6c0, 0x2a2e33, 0.5));
    var moon = new THREE.DirectionalLight(0x8a9bc4, 0.16); moon.position.set(-40, 90, 30); scene.add(moon);
    /* 手元を照らす弱い明かり(視点に付いてくる) */
    scene.add(camera);
    var torch = new THREE.PointLight(0xffe2b0, 0.9, 17, 1.6); torch.position.set(0, 0.1, 0.2); camera.add(torch);
    unit = new THREE.BoxGeometry(1, 1, 1);
    makeSuitTextures();
    build();
    buildNav();
    resize();
  }
  function resize() {
    if (!renderer) return;
    var w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  function render() { renderer.render(scene, camera); }
  function raycastDoors(ndcX, ndcY) {
    var rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    var hits = rc.intersectObjects(doors.map(function (d) { return d.panel; }), false);
    return hits.length ? { cell: hits[0].object.userData.doorIndex, dist: hits[0].distance } : null;
  }

  return {
    init: init, resize: resize, render: render, camera: function () { return camera; },
    collides: collides, applyDoors: applyDoors, updateDoors: updateDoors, doors: function () { return doors; },
    addAvatar: addAvatar, removeAvatar: removeAvatar, clearAvatars: clearAvatars, avatars: avatars,
    stepAvatar: stepAvatar, setSuit: setSuit, setDead: setDead, setGhost: setGhost, setGlow: setGlow, setName: setName,
    setTableNames: setTableNames, setRange: setRange,
    pathTo: pathTo, setPath: setPath, roomAt: roomAt, raycastDoors: raycastDoors
  };
})();
