/* クライアント本体: 画面遷移・通信・操作・HUD */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var M = MapData;
  var SUIT_CH = { H: '\u2665', S: '\u2660', C: '\u2663', D: '\u2666' };
  var SUIT_NAME = { H: 'ハート', S: 'スペード', C: 'クラブ', D: 'ダイヤ' };
  var ROLE_NAME = { joker: 'ジョーカー', hunter: 'ハンター', spy: 'スパイ' };
  var ITEMS = {
    mirror: { name: '鏡', img: 'img/mirror.png', desc: '自分のスートがわかる。' },
    crystal: { name: '水晶', img: 'img/crystal.png', desc: '自分のスートではないものが2つ、ランダムでわかる。' },
    choice: { name: 'チョイス', img: 'img/choice.png', desc: 'スートを1つ選ぶと、それが自分のスートかどうかがわかる。' },
    hypno: { name: '催眠薬', img: 'img/hypno.png', desc: '使うと催眠状態になる。8m以内のプレイヤーを狙って左クリック(スマホは「催眠をかける」ボタン)で、その人を催眠にかける。かけられた人は次の日、他のプレイヤーのスートが違うスートに見える。かけられるのは1人だけ。' }
  };
  var ITEM_KEYS = ['mirror', 'crystal', 'choice', 'hypno'];
  var PHASE_LABEL = { roles: '役職確認', countdown: 'スタートまで', free: '自由時間', move: '移動時間', answer: '回答時間', reveal: '結果発表まで', result: '結果' };
  var IS_TOUCH = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0 && window.matchMedia('(pointer:coarse)').matches);
  if (IS_TOUCH) document.body.classList.add('touch');

  var G = {
    ws: null, id: 0, name: '', code: '', host: false, roster: [], settings: null, screen: 'home',
    players: {}, role: null, alive: true, spawned: false, x: 0, z: 0, yaw: 0, pitch: 0, bob: 0,
    phase: { name: 'lobby', end: 0, total: 1, day: 0 }, doors: M.cells.map(function () { return [1, 0, 0]; }),
    assign: -1, pathDots: [], pathTimer: 0, items: null, hypnoMode: false, hypnoTarget: 0,
    spy: { hint: null, hunters: [] }, answered: null, myResult: null, itemSel: null, itemLog: [],
    keys: {}, joy: { x: 0, y: 0 }, dash: false, sendTimer: 0, worldReady: false, locked: false, lastNearDoor: -1
  };

  /* ---------------- ユーティリティ ---------------- */
  function show(name) {
    ['home', 'join', 'lobby', 'game'].forEach(function (n) { $('screen-' + n).classList.toggle('active', n === name); });
    G.screen = name;
  }
  function overlay(name, on) { $('screen-' + name).classList.toggle('active', on); }
  function toast(text, bad, ms) {
    var d = document.createElement('div'); d.className = 'toast' + (bad ? ' bad' : ''); d.textContent = text;
    $('toasts').appendChild(d); setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, ms || 3500);
  }
  function suitHTML(s) { return '<span class="suit ' + s + '">' + SUIT_CH[s] + '</span>'; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function send(o) { if (G.ws && G.ws.readyState === 1) G.ws.send(JSON.stringify(o)); }
  function nameOf(id) { var p = G.players[id]; if (p) return p.name; for (var i = 0; i < G.roster.length; i++) if (G.roster[i].id === id) return G.roster[i].name; return '?'; }
  function banner(text, ms) {
    var b = $('banner'); b.className = ''; b.textContent = text; void b.offsetWidth; b.classList.add('show');
  }
  function bigResult(html, cls) {
    var b = $('bigresult'); b.className = ''; b.innerHTML = html; void b.offsetWidth; b.classList.add('show', cls);
  }
  /* 回答中(PC)は視点操作をやめてカーソルを出す */
  function freeCursorPhase() { return !IS_TOUCH && G.alive && G.phase.name === 'answer' && !G.answered; }
  function speakPhase(n) { return n === 'countdown' || n === 'free'; }

  /* ---------------- 通信 ---------------- */
  function connect() {
    var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/';
    var ws = new WebSocket(url); G.ws = ws;
    ws.onmessage = function (e) { var m; try { m = JSON.parse(e.data); } catch (x) { return; } onMsg(m); };
    ws.onclose = function () { var c = $('conn-lost'); c.hidden = false; c.classList.add('active'); };
  }
  function onMsg(m) {
    switch (m.t) {
      case 'hello': G.id = m.id; Voice.init(m.id, function (to, data) { send({ t: 'rtc', to: to, data: data }); }); break;
      case 'error': $('home-msg').textContent = m.msg; $('join-msg').textContent = m.msg; toast(m.msg, true); break;
      case 'room': onRoom(m); break;
      case 'left': onLeft(m); break;
      case 'rtc': Voice.onSignal(m.from, m.data); break;
      case 'role': onRole(m); break;
      case 'spawn': G.x = m.x; G.z = m.z; G.yaw = m.yaw; G.pitch = 0; G.spawned = true; break;
      case 'phase': onPhase(m); break;
      case 'doors': G.doors = m.doors; World.applyDoors(m.doors, false); break;
      case 'suits': onSuits(m); break;
      case 'state': onState(m); break;
      case 'spydead': toast('スパイが死亡しました', true, 9000); break;
      case 'assign': G.assign = m.cell; G.pathTimer = 0; break;
      case 'teleport': G.x = m.x; G.z = m.z; G.yaw = m.yaw; G.pitch = 0; toast('同じ独房に入ったため、廊下に戻された', true, 4000); break;
      case 'dead': onDead(m); break;
      case 'answered': G.answered = m.suit; renderAnswer(); break;
      case 'myresult': G.myResult = m; break;
      case 'items': G.items = m.items; if (m.gained) toast('アイテムを ' + m.gained + ' 個手に入れた'); renderItems(); break;
      case 'itemres': onItemRes(m); break;
      case 'gameover': onGameOver(m); break;
    }
  }

  /* ---------------- ロビー ---------------- */
  function onRoom(m) {
    G.code = m.code; G.host = m.host; G.roster = m.players; G.settings = m.settings; G.id = m.you;
    if (G.screen === 'home' || G.screen === 'join') { show('lobby'); G.phase.name = 'lobby'; }
    renderLobby(); renderSettings();
    Voice.sync(m.players.map(function (p) { return p.id; }));
  }
  function onLeft(m) {
    Voice.removePeer(m.id);
    G.roster = G.roster.filter(function (p) { return p.id !== m.id; });
    if (G.screen === 'lobby') renderLobby();
  }
  function renderLobby() {
    $('room-code').textContent = G.code;
    $('count').textContent = G.roster.length;
    var ul = $('plist'); ul.innerHTML = '';
    G.roster.forEach(function (p, i) {
      var li = document.createElement('li');
      if (p.id === G.id) li.className = 'me';
      li.innerHTML = '<span class="nm">' + esc(p.name) + '</span>' + (i === 0 ? '<span class="tag">ホスト</span>' : (p.id === G.id ? '<span class="tag">あなた</span>' : ''));
      ul.appendChild(li);
    });
    var btn = $('btn-start'), n = G.roster.length;
    btn.disabled = !(G.host && n >= 3);
    $('start-note').textContent = !G.host ? 'ホストの開始を待っています' : (n < 3 ? 'あと ' + (3 - n) + ' 人集まるとスタートできます' : '準備ができました');
    var spyNeed = G.settings && G.settings.spy ? 2 : 1;
    updateMicBtn();
  }
  function updateMicBtn() {
    var s = Voice.micState(), b = $('btn-mic');
    b.textContent = s === 'on' ? (Voice.isUserMuted() ? 'マイク: ミュート中(タップで解除)' : 'マイク: オン(タップでミュート)') : (s === 'denied' ? 'マイクが許可されていません' : (s === 'unsupported' ? 'この端末ではマイクを使えません' : 'マイクをオンにする'));
  }
  $('btn-mic').addEventListener('click', function () {
    if (Voice.micState() === 'on') { Voice.setUserMuted(!Voice.isUserMuted()); updateMicBtn(); return; }
    Voice.enableMic().then(updateMicBtn);
  });
  function toggleMute() {
    if (Voice.micState() === 'on') {
      Voice.setUserMuted(!Voice.isUserMuted());
      toast(Voice.isUserMuted() ? 'マイクをミュートした' : 'ミュートを解除した', false, 1500);
    } else Voice.enableMic().then(function (ok) { if (!ok) toast('マイクを使えません(ブラウザの許可を確認してください)', true, 4000); updateMicBtn(); });
    updateMicBtn();
  }
  $('mic-chip').addEventListener('click', toggleMute);
  $('btn-mute').addEventListener('click', toggleMute);

  function getName() { return ($('name').value || '').trim(); }
  $('btn-create').addEventListener('click', function () {
    var n = getName(); if (!n) { $('home-msg').textContent = 'プレイヤー名を入力してください'; $('name').focus(); return; }
    try { localStorage.setItem('suit-name', n); } catch (e) { /* */ }
    Voice.unlock(); Voice.enableMic().then(updateMicBtn);
    G.name = n; send({ t: 'create', name: n });
  });
  $('btn-join').addEventListener('click', function () {
    var n = getName(); if (!n) { $('home-msg').textContent = 'プレイヤー名を入力してください'; $('name').focus(); return; }
    try { localStorage.setItem('suit-name', n); } catch (e) { /* */ }
    G.name = n; $('home-msg').textContent = ''; $('join-msg').textContent = ''; show('join'); $('code').focus();
  });
  $('btn-join-back').addEventListener('click', function () { show('home'); });
  $('btn-enter').addEventListener('click', function () {
    var c = $('code').value.trim();
    if (!/^\d{4}$/.test(c)) { $('join-msg').textContent = '4桁の数字を入力してください'; return; }
    Voice.unlock(); Voice.enableMic().then(updateMicBtn);
    send({ t: 'join', name: G.name, code: c });
  });
  $('code').addEventListener('input', function () { this.value = this.value.replace(/\D/g, '').slice(0, 4); });
  $('code').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('btn-enter').click(); });
  $('name').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('btn-create').click(); });
  $('btn-leave').addEventListener('click', function () {
    send({ t: 'leave' }); Voice.closeAll(); G.roster = []; show('home');
    /* 同じ接続を使い続けるため、再入室できるようにサーバー側の状態は leave で解除される */
  });
  $('btn-start').addEventListener('click', function () { send({ t: 'start' }); });
  try { var sv = localStorage.getItem('suit-name'); if (sv) $('name').value = sv; } catch (e) { /* */ }

  /* ---------------- ゲーム設定 ---------------- */
  var setItemsBuilt = false;
  function buildSettingsUI() {
    if (setItemsBuilt) return; setItemsBuilt = true;
    var box = $('set-items');
    ITEM_KEYS.forEach(function (k) {
      var row = document.createElement('div'); row.className = 'item-set';
      row.innerHTML = '<img src="' + ITEMS[k].img + '" alt=""><b>' + ITEMS[k].name + '</b>' +
        '<div class="stepper"><button type="button" data-k="' + k + '" data-d="-1" aria-label="' + ITEMS[k].name + 'を減らす">&minus;</button><output id="iv-' + k + '">0</output><button type="button" data-k="' + k + '" data-d="1" aria-label="' + ITEMS[k].name + 'を増やす">+</button></div>';
      box.appendChild(row);
    });
    box.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-k]'); if (!b || !G.host) return;
      var k = b.getAttribute('data-k'), d = Number(b.getAttribute('data-d'));
      var items = Object.assign({}, G.settings.items); items[k] = Math.max(0, Math.min(10, items[k] + d));
      send({ t: 'settings', settings: { items: items } });
    });
    $('seg-spy').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || !G.host) return;
      send({ t: 'settings', settings: { spy: b.getAttribute('data-v') === '1' } });
    });
    var r = $('free-range');
    r.addEventListener('input', function () { $('free-val').textContent = fmtFree(Number(r.value)); });
    r.addEventListener('change', function () { if (G.host) send({ t: 'settings', settings: { freeTime: Number(r.value) } }); });
  }
  function fmtFree(s) { var m = Math.floor(s / 60); return s + '秒' + (m ? '(' + m + '分' + (s % 60) + '秒)' : ''); }
  function renderSettings() {
    buildSettingsUI();
    var s = G.settings; if (!s) return;
    var segs = $('seg-spy').querySelectorAll('button');
    Array.prototype.forEach.call(segs, function (b) { b.classList.toggle('on', (b.getAttribute('data-v') === '1') === s.spy); b.disabled = !G.host; });
    var r = $('free-range'); r.value = s.freeTime; r.disabled = !G.host; $('free-val').textContent = fmtFree(s.freeTime);
    ITEM_KEYS.forEach(function (k) { $('iv-' + k).textContent = s.items[k]; });
    Array.prototype.forEach.call($('set-items').querySelectorAll('button'), function (b) { b.disabled = !G.host; });
    $('set-note').textContent = G.host ? 'ホストだけが変更できます(変更はすぐ全員に反映されます)' : '設定はホストだけが変更できます';
  }
  $('btn-settings').addEventListener('click', function () { renderSettings(); $('modal-settings').hidden = false; });
  $('set-close').addEventListener('click', function () { $('modal-settings').hidden = true; });
  $('modal-settings').addEventListener('click', function (e) { if (e.target === this) this.hidden = true; });

  /* ---------------- 役職配布〜ゲーム開始 ---------------- */
  function onRole(m) {
    G.role = m.role; G.alive = true; G.spawned = false; G.answered = null; G.myResult = null; G.items = null;
    G.hypnoMode = false; G.spy = { hint: null, hunters: [] }; G.itemLog = []; G.assign = -1; G.pathDots = [];
    G.doors = M.cells.map(function () { return [1, 0, 0]; });
    $('modal-settings').hidden = true;
    $('role-name').textContent = m.roleName; $('role-name').className = m.role;
    $('role-win').textContent = m.win;
    $('role-rules').innerHTML = m.rules.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('');
    show('game'); overlay('over', false); overlay('role', true);
    if (!G.worldReady) {
      try { World.init($('c')); G.worldReady = true; } catch (e) { console.error(e); toast('3D表示を開始できませんでした', true, 8000); }
    }
    if (G.worldReady) {
      World.resize(); World.clearAvatars(); World.applyDoors(G.doors, true);
      G.players = {};
      m.players.forEach(function (p) {
        G.players[p.id] = { id: p.id, name: p.name, alive: true, px: 0, pz: 0, av: null, gav: null };
        if (p.id !== G.id) G.players[p.id].av = World.addAvatar(p.id, p.name);
      });
      G.fx = null; $('redfx').style.opacity = 0;
    }
    G.roster = m.players; refreshTable();
    $('role-chip').innerHTML = 'あなた: <span style="color:' + { joker: '#c77dff', hunter: '#ff7b5a', spy: '#5ad1ff' }[m.role] + '">' + m.roleName + '</span>';
    $('spy-panel').hidden = m.role !== 'spy';
    $('status-chip').hidden = true;
    $('btn-item').hidden = m.role !== 'joker';
    $('item-panel').hidden = true; $('bigmap').hidden = true; $('answer-panel').hidden = true; $('confirm').hidden = true; $('item-result').hidden = true;
    $('btn-hypno').hidden = true;
    updateSpyPanel();
  }

  function onPhase(m) {
    G.phase = { name: m.name, end: Date.now() + m.dur, total: m.dur, day: m.day };
    var n = m.name;
    if (n === 'roles') { overlay('role', true); }
    else { overlay('role', false); }
    if (n === 'countdown') { $('banner').className = 'count'; }
    if (n === 'free') {
      $('banner').className = ''; banner(m.banner || (m.day + '日目'));
      G.answered = null; G.myResult = null; G.assign = -1; G.itemLog = []; renderItemLog();
      $('item-result').hidden = true; $('answer-panel').hidden = true; $('confirm').hidden = true;
      if (G.worldReady) { World.setPath(null); G.pathDots = []; }
    }
    if (n === 'move') { toast(G.alive ? '独房に入れ! 扉の前で「F」(スマホはタップ)で開ける' : '観戦中', false, 4500); }
    if (n === 'answer') {
      $('banner').className = '';
      if (G.alive) { G.answered = null; renderAnswer(); $('answer-panel').hidden = false; releasePointer(); }
      if (G.worldReady) { World.setPath(null); G.pathDots = []; }
    } else { $('answer-panel').hidden = true; $('confirm').hidden = true; }
    if (n === 'reveal') { $('banner').className = 'count'; }
    if (n === 'result') {
      $('banner').className = ''; $('banner').textContent = '';
      if (G.myResult && G.myResult.ok) bigResult('\u3007<small>正解!</small>', 'ok');
    }
    if (n !== 'free' && n !== 'move' && n !== 'answer') { closeItemPanel(); }
  }

  function onSuits(m) {
    G.suitsToday = m.suits;
    Object.keys(G.players).forEach(function (id) {
      var p = G.players[id]; if (!p.av) return;
      var s = m.suits[id];
      World.setSuit(p.av, p.alive || !G.alive ? s : null);
      if (!p.alive) World.setSuit(p.av, null);
    });
    if (m.spy) { G.spy = m.spy; updateSpyPanel(); }
    if (m.items) { G.items = m.items; renderItems(); }
    G.hypnoMode = false; updateHypnoUI();
  }
  function updateSpyPanel() {
    if (G.role !== 'spy') return;
    $('spy-hint').className = 'suit ' + (G.spy.hint || '');
    $('spy-hint').innerHTML = G.spy.hint ? SUIT_CH[G.spy.hint] : '−';
    $('spy-hunters').textContent = G.spy.hunters.length ? G.spy.hunters.join('、') : 'まだ不明';
  }

  function onState(m) {
    for (var i = 0; i < m.p.length; i++) {
      var e = m.p[i], p = G.players[e[0]]; if (!p) continue;
      var ghost = e[5] === 1;
      p.px = e[1]; p.pz = e[2];
      var av;
      if (ghost) {
        if (!p.gav) { p.gav = World.addAvatar('g' + p.id, p.name); World.setGhost(p.gav, true); p.gav.tx = p.gav.x = e[1]; p.gav.tz = p.gav.z = e[2]; }
        av = p.gav;
      } else { av = p.av; }
      if (!av) continue;
      av.tx = e[1]; av.tz = e[2]; av.tyaw = e[3]; av.moving = !!e[4]; av.run = !!e[6];
    }
  }
  function refreshTable() {
    if (!G.worldReady) return;
    World.setTableNames(G.roster.map(function (p) { var q = G.players[p.id]; return { name: p.name, dead: !!q && !q.alive }; }));
  }
  /* 死亡ログは出さない。自分が死んだときは赤い画面でゆっくり倒れる */
  function onDead(m) {
    m.list.forEach(function (d) {
      var p = G.players[d.id];
      if (p) {
        p.alive = false;
        if (p.av) { p.av.x = p.av.tx = d.x; p.av.z = p.av.tz = d.z; p.av.yaw = p.av.tyaw = d.yaw; World.setDead(p.av, true); World.setSuit(p.av, null); }
      }
      if (d.id === G.id) {
        G.alive = false; G.assign = -1; World.setPath(null); G.pathDots = [];
        $('status-chip').hidden = false; $('status-chip').textContent = '死亡(観戦中)';
        $('answer-panel').hidden = true; $('confirm').hidden = true; closeItemPanel(); $('btn-item').hidden = true;
        $('btn-hypno').hidden = true; G.hypnoMode = false; $('banner').className = ''; $('banner').textContent = '';
        G.fx = { t0: performance.now() };
      }
    });
    refreshTable();
  }

  function onGameOver(m) {
    $('over-title').textContent = m.text;
    var rl = $('over-roles'); rl.innerHTML = '';
    m.roles.forEach(function (r) {
      var li = document.createElement('li'); if (!r.alive) li.className = 'dead';
      li.innerHTML = '<span class="nm">' + esc(r.name) + '</span><b class="' + r.role + '">' + ROLE_NAME[r.role] + '</b>';
      rl.appendChild(li);
    });
    G.phase = { name: 'over', end: 0, total: 1, day: 0 };
    closeItemPanel(); $('answer-panel').hidden = true; $('confirm').hidden = true;
    overlay('role', false); overlay('over', true);
  }
  $('btn-back').addEventListener('click', function () {
    overlay('over', false); show('lobby'); G.phase.name = 'lobby';
    if (G.worldReady) World.clearAvatars();
    G.players = {}; G.spawned = false;
    document.exitPointerLock && document.exitPointerLock();
    renderLobby(); renderSettings();
  });

  /* ---------------- 回答 ---------------- */
  var pendingSuit = null;
  Array.prototype.forEach.call(document.querySelectorAll('.suit-btn[data-suit]'), function (b) {
    b.addEventListener('click', function () {
      if (G.answered || G.phase.name !== 'answer' || !G.alive) return;
      pendingSuit = b.getAttribute('data-suit');
      $('confirm-suit').className = 'suit ' + pendingSuit; $('confirm-suit').textContent = SUIT_CH[pendingSuit];
      $('confirm').hidden = false;
    });
  });
  $('confirm-no').addEventListener('click', function () { $('confirm').hidden = true; pendingSuit = null; });
  $('confirm-yes').addEventListener('click', function () {
    $('confirm').hidden = true;
    if (pendingSuit && !G.answered && G.phase.name === 'answer') {
      send({ t: 'answer', suit: pendingSuit });
      G.answered = pendingSuit; renderAnswer();
      /* 選択が終わったら自動で視点操作に戻す(この「はい」のクリックが操作として扱われる) */
      if (!IS_TOUCH && canvasEl.requestPointerLock) { try { canvasEl.requestPointerLock(); } catch (e) { /* */ } }
    }
    pendingSuit = null;
  });
  function renderAnswer() {
    Array.prototype.forEach.call(document.querySelectorAll('.suit-btn[data-suit]'), function (b) {
      var s = b.getAttribute('data-suit');
      b.disabled = !!G.answered; b.classList.toggle('chosen', G.answered === s);
    });
    $('answer-state').textContent = G.answered ? SUIT_NAME[G.answered] + ' で回答しました(変更できません)' : '背中のスートを1つ選んでください';
  }

  /* ---------------- アイテム ---------------- */
  function canUseItems() { return G.role === 'joker' && G.alive && ['free', 'move', 'answer'].indexOf(G.phase.name) >= 0; }
  function renderItems() {
    var grid = $('item-grid'); grid.innerHTML = '';
    if (!G.items) return;
    ITEM_KEYS.forEach(function (k) {
      var b = document.createElement('button'); b.type = 'button';
      b.className = 'item-btn' + (G.items[k] > 0 ? '' : ' empty') + (G.itemSel === k ? ' sel' : '');
      b.innerHTML = '<img src="' + ITEMS[k].img + '" alt="' + ITEMS[k].name + '"><b>' + (G.items[k] || 0) + '</b>';
      b.addEventListener('click', function () { G.itemSel = k; renderItems(); renderItemDetail(); });
      grid.appendChild(b);
    });
    renderItemDetail();
  }
  function renderItemDetail() {
    var d = $('item-detail'), k = G.itemSel;
    if (!k) { d.hidden = true; return; }
    d.hidden = false;
    var it = ITEMS[k], n = G.items ? G.items[k] : 0;
    var html = '<h3>' + it.name + ' <small style="color:var(--muted)">所持 ' + n + ' 個</small></h3><p>' + esc(it.desc) + '</p>';
    if (k === 'choice') {
      html += '<div class="mini-suits" id="choice-suits">' + ['H', 'S', 'C', 'D'].map(function (s) {
        return '<button type="button" class="suit-btn' + (s === 'H' || s === 'D' ? ' red' : '') + '" data-s="' + s + '"' + (canUseItems() && n > 0 ? '' : ' disabled') + '>' + SUIT_CH[s] + '</button>';
      }).join('') + '</div><p>調べたいスートを選ぶと、すぐに使います。</p>';
    } else {
      var dis = !canUseItems() || n <= 0 || (k === 'hypno' && G.hypnoMode);
      html += '<button type="button" id="item-use" class="btn primary"' + (dis ? ' disabled' : '') + '>使用する</button>';
      if (!canUseItems()) html += '<p>自由時間・移動時間・回答時間にだけ使えます。</p>';
    }
    d.innerHTML = html;
    var use = $('item-use');
    if (use) use.addEventListener('click', function () { send({ t: 'item', kind: k }); closeItemPanel(); });
    var cs = $('choice-suits');
    if (cs) cs.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-s]'); if (!b) return;
      send({ t: 'item', kind: 'choice', arg: b.getAttribute('data-s') }); closeItemPanel();
    });
  }
  function renderItemLog() {
    $('item-log').innerHTML = G.itemLog.map(function (l) { return '<li>' + l + '</li>'; }).join('');
  }
  function openItemPanel() { if (G.role !== 'joker' || !G.alive) return; renderItems(); renderItemLog(); $('item-panel').hidden = false; releasePointer(); }
  function closeItemPanel() { $('item-panel').hidden = true; }
  function toggleItemPanel() { if ($('item-panel').hidden) openItemPanel(); else closeItemPanel(); }
  $('btn-item').addEventListener('click', toggleItemPanel);
  $('item-close').addEventListener('click', closeItemPanel);
  $('item-panel').addEventListener('click', function (e) { if (e.target === this) closeItemPanel(); });

  var itemResTimer = 0;
  function onItemRes(m) {
    var html = '', log = '';
    if (m.kind === 'mirror') { html = '鏡: あなたのスートは ' + suitHTML(m.suit) + ' です'; log = '<b>鏡</b> 自分は ' + suitHTML(m.suit); }
    else if (m.kind === 'crystal') { html = '水晶: あなたのスートではないのは ' + suitHTML(m.suits[0]) + suitHTML(m.suits[1]); log = '<b>水晶</b> 自分ではない: ' + suitHTML(m.suits[0]) + suitHTML(m.suits[1]); }
    else if (m.kind === 'choice') { html = 'チョイス: ' + suitHTML(m.suit) + ' は' + (m.same ? ' <b style="color:#5df08a">あなたのスートです</b>' : ' <b style="color:var(--red)">あなたのスートではありません</b>'); log = '<b>チョイス</b> ' + suitHTML(m.suit) + (m.same ? ' は自分' : ' は自分ではない'); }
    else if (m.kind === 'hypno') {
      G.hypnoMode = true; updateHypnoUI();
      html = '催眠状態になった。近くのプレイヤーを狙って' + (IS_TOUCH ? '「催眠をかける」ボタン' : '左クリック'); log = '<b>催眠薬</b> 使用(今日のうちに1人にかける)';
    } else if (m.kind === 'hypnoDone') {
      G.hypnoMode = false; updateHypnoUI();
      html = esc(m.name) + ' に催眠をかけた。次の日から効果が出る'; log = '<b>催眠薬</b> ' + esc(m.name) + ' にかけた';
    }
    var box = $('item-result'); box.innerHTML = html; box.hidden = false;
    clearTimeout(itemResTimer); itemResTimer = setTimeout(function () { box.hidden = true; }, 9000);
    G.itemLog.push(log); renderItemLog();
  }
  function updateHypnoUI() { if (!G.hypnoMode) { $('btn-hypno').hidden = true; clearGlow(); } }
  function clearGlow() { Object.keys(G.players).forEach(function (id) { var p = G.players[id]; if (p.av) World.setGlow(p.av, false); }); G.hypnoTarget = 0; }
  function updateHypnoAim() {
    if (!G.hypnoMode || !G.alive) { if (G.hypnoTarget) clearGlow(); return; }
    var best = 0, bd = 0.2;
    Object.keys(G.players).forEach(function (id) {
      var p = G.players[id]; if (!p.av || !p.alive) return;
      var dx = p.av.x - G.x, dz = p.av.z - G.z, dist = Math.hypot(dx, dz);
      if (dist > 8 || dist < 0.3) return;
      var ang = Math.atan2(-dx, -dz), diff = Math.abs(Math.atan2(Math.sin(ang - G.yaw), Math.cos(ang - G.yaw)));
      if (diff < bd) { bd = diff; best = Number(id); }
    });
    if (best !== G.hypnoTarget) {
      Object.keys(G.players).forEach(function (id) { var p = G.players[id]; if (p.av) World.setGlow(p.av, Number(id) === best); });
      G.hypnoTarget = best;
    }
    if (IS_TOUCH) $('btn-hypno').hidden = !best;
  }
  function doHypno() { if (G.hypnoMode && G.hypnoTarget) send({ t: 'hypno', target: G.hypnoTarget }); }
  $('btn-hypno').addEventListener('click', doHypno);

  /* ---------------- 入力 ---------------- */
  function gameActive() { return G.screen === 'game' && G.worldReady && G.phase.name !== 'roles' && !$('screen-over').classList.contains('active'); }
  function typing(e) { var t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'); }
  window.addEventListener('keydown', function (e) {
    if (typing(e)) return;
    if (e.code === 'KeyV' && !e.repeat && (G.screen === 'game' || G.screen === 'lobby')) { toggleMute(); return; }
    if (!gameActive()) return;
    G.keys[e.code] = true;
    if (e.code === 'KeyF') interact();
    else if (e.code === 'KeyM') toggleBigMap();
    else if (e.code === 'KeyE') toggleItemPanel();
    else if (e.code === 'Escape') { closeItemPanel(); $('bigmap').hidden = true; $('confirm').hidden = true; }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.code) >= 0) e.preventDefault();
  });
  window.addEventListener('keyup', function (e) { G.keys[e.code] = false; });
  window.addEventListener('blur', function () { G.keys = {}; });

  var canvasEl = $('c');
  function releasePointer() { if (document.pointerLockElement) document.exitPointerLock(); }
  canvasEl.addEventListener('click', function () {
    if (IS_TOUCH || !gameActive() || freeCursorPhase()) return;
    if (!document.pointerLockElement && canvasEl.requestPointerLock) { try { canvasEl.requestPointerLock(); } catch (e) { /* */ } }
  });
  document.addEventListener('pointerlockchange', function () { G.locked = document.pointerLockElement === canvasEl; $('lock-hint').hidden = G.locked || IS_TOUCH; });
  window.addEventListener('mousemove', function (e) {
    if (!G.locked || !gameActive()) return;
    G.yaw -= e.movementX * 0.0022; G.pitch -= e.movementY * 0.0022;
    G.pitch = Math.max(-1.35, Math.min(1.35, G.pitch));
  });
  window.addEventListener('mousedown', function (e) {
    if (e.button === 0 && G.locked && G.hypnoMode) { doHypno(); }
  });
  canvasEl.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  /* タッチ: 視点移動(画面ドラッグ)・タップで扉・ジョイスティック */
  var look = null, joyTouch = null;
  canvasEl.addEventListener('touchstart', function (e) {
    if (!gameActive()) return;
    var t = e.changedTouches[0];
    if (!look) look = { id: t.identifier, x: t.clientX, y: t.clientY, sx: t.clientX, sy: t.clientY, t: Date.now() };
    e.preventDefault();
  }, { passive: false });
  canvasEl.addEventListener('touchmove', function (e) {
    if (!look) return;
    for (var i = 0; i < e.changedTouches.length; i++) {
      var t = e.changedTouches[i]; if (t.identifier !== look.id) continue;
      G.yaw -= (t.clientX - look.x) * 0.0055; G.pitch -= (t.clientY - look.y) * 0.0055;
      G.pitch = Math.max(-1.35, Math.min(1.35, G.pitch));
      look.x = t.clientX; look.y = t.clientY;
    }
    e.preventDefault();
  }, { passive: false });
  function endLook(e) {
    if (!look) return;
    for (var i = 0; i < e.changedTouches.length; i++) {
      var t = e.changedTouches[i]; if (t.identifier !== look.id) continue;
      var moved = Math.hypot(t.clientX - look.sx, t.clientY - look.sy);
      if (moved < 12 && Date.now() - look.t < 450) tapAt(t.clientX, t.clientY);
      look = null;
    }
  }
  canvasEl.addEventListener('touchend', endLook); canvasEl.addEventListener('touchcancel', endLook);
  function tapAt(cx, cy) {
    if (!G.alive || !(G.phase.name === 'free' || G.phase.name === 'move')) return;
    var r = canvasEl.getBoundingClientRect();
    var hit = World.raycastDoors(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    if (hit && hit.dist < 4.5) send({ t: 'door', cell: hit.cell });
  }
  var joy = $('joy'), knob = $('joy-knob');
  function joyMove(t) {
    var r = joy.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var dx = t.clientX - cx, dy = t.clientY - cy, max = r.width / 2, len = Math.hypot(dx, dy);
    if (len > max) { dx = dx / len * max; dy = dy / len * max; }
    G.joy.x = dx / max; G.joy.y = dy / max;
    knob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
  }
  joy.addEventListener('touchstart', function (e) { var t = e.changedTouches[0]; joyTouch = t.identifier; joyMove(t); e.preventDefault(); }, { passive: false });
  joy.addEventListener('touchmove', function (e) {
    for (var i = 0; i < e.changedTouches.length; i++) if (e.changedTouches[i].identifier === joyTouch) joyMove(e.changedTouches[i]);
    e.preventDefault();
  }, { passive: false });
  function joyEnd(e) {
    for (var i = 0; i < e.changedTouches.length; i++) if (e.changedTouches[i].identifier === joyTouch) {
      joyTouch = null; G.joy.x = G.joy.y = 0; knob.style.transform = '';
    }
  }
  joy.addEventListener('touchend', joyEnd); joy.addEventListener('touchcancel', joyEnd);
  var dashBtn = $('btn-dash');
  function dashSet(on) { G.dash = on; dashBtn.classList.toggle('on', on); }
  dashBtn.addEventListener('touchstart', function (e) { dashSet(true); e.preventDefault(); }, { passive: false });
  dashBtn.addEventListener('touchend', function () { dashSet(false); });
  dashBtn.addEventListener('touchcancel', function () { dashSet(false); });

  /* ---------------- 扉 ---------------- */
  function nearestDoor() {
    var best = -1, bd = 3.2;
    var fx = -Math.sin(G.yaw), fz = -Math.cos(G.yaw);
    M.cells.forEach(function (c, i) {
      var dx = c.cx - G.x, dz = c.cz - G.z, d = Math.hypot(dx, dz);
      if (d > bd) return;
      if ((dx * fx + dz * fz) / (d || 1) < 0.35) return;
      bd = d; best = i;
    });
    return best;
  }
  function interact() {
    if (!G.alive || !(G.phase.name === 'free' || G.phase.name === 'move')) return;
    var i = nearestDoor(); if (i < 0) return;
    if (G.doors[i][1]) { toast('この扉はロックされている', true, 1500); return; }
    send({ t: 'door', cell: i });
  }

  /* ---------------- マップ ---------------- */
  var mmCanvas = $('mm'), mmCtx = mmCanvas.getContext('2d');
  var MM_SCALE = 1.2, MM_PAD = 4;
  mmCanvas.width = Math.round((150 + MM_PAD * 2 + 4) * MM_SCALE); mmCanvas.height = Math.round((90 + MM_PAD * 2 + 4) * MM_SCALE);
  function css(c) { return '#' + ('000000' + c.toString(16)).slice(-6); }
  function renderMapBase(scale, pad, labels) {
    var W = Math.round((150 + pad * 2) * scale), H = Math.round((90 + pad * 2 + 4) * scale);
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var g = c.getContext('2d');
    var tx = function (x) { return (x + pad) * scale; }, tz = function (z) { return (z + pad) * scale; };
    g.fillStyle = '#1c2a20'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#4a4f55'; g.fillRect(tx(0), tz(0), 150 * scale, 90 * scale);
    g.fillStyle = '#8a6d42'; g.fillRect(tx(M.X(120)), tz(M.Z(75)), (M.X(1500) - M.X(120)) * scale, (M.Z(255) - M.Z(75)) * scale);
    g.fillStyle = '#3f8a3f'; g.fillRect(tx(M.X(1105)), tz(M.Z(120)), (M.X(1415) - M.X(1105)) * scale, (M.Z(240) - M.Z(120)) * scale);
    M.rooms.forEach(function (r) { g.globalAlpha = 0.6; g.fillStyle = css(r.col); g.fillRect(tx(r.x1), tz(r.z1), (r.x2 - r.x1) * scale, (r.z2 - r.z1) * scale); g.globalAlpha = 1; });
    g.fillStyle = '#e6e9ed';
    M.boxes.forEach(function (b) { if (!b.solid || !b.wall) return; g.fillRect(tx(b.x1), tz(b.z1), Math.max(1, (b.x2 - b.x1) * scale), Math.max(1, (b.z2 - b.z1) * scale)); });
    if (labels) {
      g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '700 ' + Math.round(scale * 2.3) + 'px "Noto Sans JP",sans-serif';
      M.rooms.forEach(function (r) { if (r.lab) g.fillText(r.n, tx((r.x1 + r.x2) / 2), tz((r.z1 + r.z2) / 2)); });
      g.fillText('会議場', tx(M.hall.cx), tz(M.hall.cz + 9));
      g.font = '700 ' + Math.round(scale * 1.7) + 'px "Noto Sans JP",sans-serif';
      M.cells.forEach(function (c2) { g.fillText(String(c2.id + 1), tx((c2.x1 + c2.x2) / 2), tz(c2.z2 - 1.6)); });
    }
    return { canvas: c, tx: tx, tz: tz, scale: scale };
  }
  var mmBase = renderMapBase(MM_SCALE, MM_PAD, false), bigBase = null;
  function drawMapDynamic(ctx, base, big) {
    var s = base.scale;
    /* 扉の状態 */
    M.cells.forEach(function (c, i) {
      var d = G.doors[i]; ctx.fillStyle = d[1] ? '#e0413a' : (d[0] ? '#3fbf5a' : '#e0a33a');
      ctx.fillRect(base.tx(c.cx - 1.1), base.tz(c.cz) - s * 0.5, 2.2 * s, Math.max(2, s * 0.9));
    });
    /* 経路(黄色い点) */
    ctx.fillStyle = '#ffd23a';
    G.pathDots.forEach(function (d) { ctx.beginPath(); ctx.arc(base.tx(d.x), base.tz(d.z), big ? 3 : 1.8, 0, Math.PI * 2); ctx.fill(); });
    /* 目的の独房 */
    if (G.assign >= 0) {
      var c = M.cells[G.assign]; ctx.strokeStyle = '#ffd23a'; ctx.lineWidth = big ? 3 : 1.5;
      ctx.strokeRect(base.tx(c.x1) + 1, base.tz(c.z1) + 1, (c.x2 - c.x1) * s - 2, (c.z2 - c.z1) * s - 2);
    }
    /* 自分 */
    ctx.save(); ctx.translate(base.tx(G.x), base.tz(G.z)); ctx.rotate(-G.yaw);
    var k = big ? 1.7 : 1;
    ctx.fillStyle = '#4fd1ff'; ctx.strokeStyle = '#0b0e12'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, -7 * k); ctx.lineTo(5 * k, 5 * k); ctx.lineTo(0, 2.5 * k); ctx.lineTo(-5 * k, 5 * k); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  function drawMinimap() {
    mmCtx.drawImage(mmBase.canvas, 0, 0); drawMapDynamic(mmCtx, mmBase, false);
  }
  function toggleBigMap() {
    var bm = $('bigmap');
    if (!bm.hidden) { bm.hidden = true; return; }
    var w = window.innerWidth - 24, h = window.innerHeight - 60;
    var sc = Math.max(3, Math.min(w / 158, h / 102));
    bigBase = renderMapBase(sc, 4, true);
    var cv = $('bigmap-c'); cv.width = bigBase.canvas.width; cv.height = bigBase.canvas.height;
    bm.hidden = false; releasePointer();
  }
  $('mm-wrap').addEventListener('click', toggleBigMap);
  $('bigmap').addEventListener('click', function () { this.hidden = true; });
  function drawBigMap() {
    if ($('bigmap').hidden || !bigBase) return;
    var cv = $('bigmap-c'), ctx = cv.getContext('2d');
    ctx.drawImage(bigBase.canvas, 0, 0); drawMapDynamic(ctx, bigBase, true);
  }

  /* ---------------- 毎フレームの更新 ---------------- */
  var WALK = 4.2, RUN = 7.4, R = 0.4;
  function fxTime() { return G.fx ? (performance.now() - G.fx.t0) / 1000 : -1; }
  function canMoveNow() {
    var n = G.phase.name;
    if (G.fx && fxTime() < 3.2) return false;
    if (!G.alive) return n !== 'roles';
    return n === 'free' || n === 'move' || n === 'answer' || n === 'reveal' || n === 'result';
  }
  function tryMove(dx, dz) {
    var ghost = !G.alive;
    if (dx && !World.collides(G.x + dx, G.z, R, ghost)) G.x += dx;
    if (dz && !World.collides(G.x, G.z + dz, R, ghost)) G.z += dz;
  }
  function unstick() {
    if (!World.collides(G.x, G.z, R, !G.alive)) return;
    for (var r = 0.3; r < 3; r += 0.3) for (var a = 0; a < 12; a++) {
      var x = G.x + Math.cos(a / 12 * 6.283) * r, z = G.z + Math.sin(a / 12 * 6.283) * r;
      if (!World.collides(x, z, R, !G.alive)) { G.x = x; G.z = z; return; }
    }
  }
  var moving = false, running = false;
  function updateMove(dt) {
    var f = 0, s = 0;
    if (G.keys.KeyW) f += 1; if (G.keys.KeyS) f -= 1; if (G.keys.KeyD) s += 1; if (G.keys.KeyA) s -= 1;
    if (G.joy.x || G.joy.y) { s += G.joy.x; f -= G.joy.y; }
    var turn = (G.keys.ArrowLeft ? 1 : 0) - (G.keys.ArrowRight ? 1 : 0);
    G.yaw += turn * 1.9 * dt;
    moving = false;
    if (!canMoveNow() || (f === 0 && s === 0)) { running = false; return; }
    var len = Math.hypot(f, s); if (len > 1) { f /= len; s /= len; }
    running = !!(G.keys.ShiftLeft || G.keys.ShiftRight || G.dash);
    var sp = (running ? RUN : WALK), sn = Math.sin(G.yaw), cs = Math.cos(G.yaw);
    tryMove((-sn * f + cs * s) * sp * dt, (-cs * f - sn * s) * sp * dt);
    moving = true; G.bob += dt * sp * 1.6;
  }

  var HUD = { label: '', time: '', cls: '', where: '' };
  function updateHUD() {
    var ph = G.phase, rem = Math.max(0, ph.end - Date.now()), secs = Math.ceil(rem / 1000);
    var label = PHASE_LABEL[ph.name] || '';
    if (label !== HUD.label) { $('hud-label').textContent = label; HUD.label = label; }
    var day = ph.day ? ph.day + '日目' : ''; if ($('hud-day').textContent !== day) $('hud-day').textContent = day;
    var tm = ph.name === 'free' && secs >= 60 ? Math.floor(secs / 60) + ':' + ('0' + (secs % 60)).slice(-2) : String(secs);
    if (tm !== HUD.time) { $('hud-time').textContent = tm; HUD.time = tm; }
    var frac = ph.total ? rem / ph.total : 0;
    $('gauge-fill').style.transform = 'scaleX(' + Math.max(0, Math.min(1, frac)).toFixed(3) + ')';
    var cls = frac < 0.2 ? 'low' : (frac < 0.5 ? 'mid' : '');
    if (cls !== HUD.cls) { $('gauge').className = cls; HUD.cls = cls; }
    if (ph.name === 'countdown' || ph.name === 'reveal') {
      var b = $('banner'); if (b.className !== 'count') b.className = 'count';
      if (b.textContent !== String(secs)) b.textContent = secs > 0 ? String(secs) : '';
    }
    var w = World.roomAt(G.x, G.z); if (w !== HUD.where) { $('where').textContent = w; HUD.where = w; }
    /* 扉の案内 */
    var pr = $('prompt');
    var fc = freeCursorPhase();
    $('lock-hint').hidden = G.locked || IS_TOUCH || fc;
    document.body.classList.toggle('cursor-free', fc);
    if (G.hypnoMode && G.hypnoTarget && !IS_TOUCH && G.alive) {
      pr.textContent = '左クリックで ' + nameOf(G.hypnoTarget) + ' に催眠をかける'; pr.hidden = false;
    } else if (G.alive && (ph.name === 'free' || ph.name === 'move')) {
      var i = nearestDoor();
      if (i >= 0) {
        var d = G.doors[i];
        pr.textContent = d[1] ? M.cells[i].name + ': ロック中' : (IS_TOUCH ? '扉をタップ: ' : '[F] ') + (d[0] ? '扉を閉める' : '扉を開ける');
        pr.hidden = false;
      } else pr.hidden = true;
    } else pr.hidden = true;
    /* マイク表示 */
    var mc = $('mic-chip'), st = Voice.micState();
    var txt = st === 'on' ? (Voice.isUserMuted() ? 'マイク: ミュート中(Vで解除)' : (Voice.transmitting() ? 'マイク: 送信中(Vでミュート)' : 'マイク: 自動ミュート中')) : 'マイク: オフ(タップで許可)';
    if (mc.textContent !== txt) mc.textContent = txt;
    mc.className = 'chip ' + (st === 'on' ? (Voice.transmitting() ? 'on talk' : 'on') : 'off');
    var mb = $('btn-mute'), muted = st !== 'on' || Voice.isUserMuted();
    var mt = st !== 'on' ? 'マイク許可' : (muted ? 'ミュート中' : 'マイクON');
    if (mb.textContent !== mt) mb.textContent = mt;
    mb.classList.toggle('muted', muted);
  }

  /* 声の聞こえ方(距離20mで完全に聞こえなくなる) */
  function voiceGain(id) {
    var ph = G.phase.name;
    if (ph === 'lobby' || ph === 'over') return 1;
    if (ph === 'roles') return 0;
    var p = G.players[id]; if (!p) return 0;
    if (G.alive) { if (!p.alive || !speakPhase(ph)) return 0; }
    else if (p.alive && !speakPhase(ph)) return 0;
    var d = Math.hypot((p.px || 0) - G.x, (p.pz || 0) - G.z);
    if (d >= 20) return 0;
    return Math.pow(1 - d / 20, 1.4);
  }
  Voice.setGainFn(voiceGain);
  function updateVoiceTx() {
    var ph = G.phase.name, tx;
    if (ph === 'lobby' || ph === 'over') tx = true;
    else if (ph === 'roles') tx = false;
    else tx = G.alive ? speakPhase(ph) : true;
    Voice.setTransmit(tx);
  }

  var last = performance.now(), pathT = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.06, (now - last) / 1000); last = now;
    if (G.screen === 'lobby' || G.screen === 'home' || G.screen === 'join') { Voice.tick(); updateVoiceTx(); return; }
    if (G.screen !== 'game' || !G.worldReady) return;
    if (G.spawned) { updateMove(dt); unstick(); }
    var cam = World.camera();
    var drop = 0, roll = 0, tilt = 0;
    if (G.fx) {
      var ft = fxTime(), fall = Math.min(1, ft / 2.6); fall = fall * fall * (3 - 2 * fall);
      var rec = ft > 3.0 ? Math.min(1, (ft - 3.0) / 1.3) : 0, f = fall * (1 - rec);
      drop = 1.25 * f; roll = 1.4 * f; tilt = -0.3 * f;
      var op = ft < 0.25 ? ft / 0.25 * 0.8 : (ft < 3.2 ? 0.8 : Math.max(0, 0.8 - (ft - 3.2) / 1.8 * 0.8));
      $('redfx').style.opacity = op.toFixed(3);
      if (ft > 5.2) { G.fx = null; $('redfx').style.opacity = 0; }
    }
    cam.position.set(G.x, 1.6 + (moving ? Math.sin(G.bob) * 0.04 : 0) - drop, G.z);
    cam.rotation.set(G.pitch + tilt, G.yaw, roll);
    var ph0 = G.phase.name;
    World.setRange(G.x, G.z, G.spawned && ph0 !== 'roles' && (G.alive ? speakPhase(ph0) : true));
    World.updateDoors(dt);
    var t = now / 1000;
    Object.keys(G.players).forEach(function (id) {
      var p = G.players[id];
      if (p.av) { World.stepAvatar(p.av, dt, t); p.av.root.visible = true; }
      if (p.gav) { World.stepAvatar(p.gav, dt, t); p.gav.root.visible = !G.alive; }
    });
    /* 経路の更新 */
    pathT -= dt;
    if (pathT <= 0) {
      pathT = 0.35;
      var mine = G.doors.some(function (d) { return d[2] === G.id; });
      if (G.phase.name === 'move' && G.alive && G.assign >= 0 && !mine) G.pathDots = World.setPath(World.pathTo(G.x, G.z, G.assign));
      else if (G.pathDots.length) { World.setPath(null); G.pathDots = []; }
    }
    updateHypnoAim();
    /* 位置の送信 */
    G.sendTimer -= dt;
    if (G.sendTimer <= 0 && G.spawned && G.phase.name !== 'roles') {
      G.sendTimer = 0.066;
      send({ t: 'pos', x: +G.x.toFixed(2), z: +G.z.toFixed(2), yaw: +G.yaw.toFixed(3), m: moving ? 1 : 0, r: running ? 1 : 0 });
    }
    updateHUD(); drawMinimap(); drawBigMap();
    updateVoiceTx(); Voice.tick();
    World.render();
  }

  window.addEventListener('resize', function () { if (G.worldReady) World.resize(); });
  window.addEventListener('orientationchange', function () { setTimeout(function () { if (G.worldReady) World.resize(); }, 200); });
  document.addEventListener('pointerdown', function () { Voice.unlock(); }, { passive: true });
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

  /* role-timer */
  setInterval(function () {
    if ($('screen-role').classList.contains('active') && G.phase.name === 'roles') {
      $('role-timer').textContent = Math.max(0, Math.ceil((G.phase.end - Date.now()) / 1000));
    }
  }, 200);

  connect();
  requestAnimationFrame(frame);

  window.__G = G; /* デバッグ用 */
})();
