/* ボイスチャット(WebRTC のフルメッシュ + 距離による音量調整) */
var Voice = (function () {
  'use strict';
  var ctx = null, micTrack = null, micState = 'off'; /* off | on | denied | unsupported */
  var peers = {}, myId = 0, signal = null, userMuted = false, transmit = true;
  var gainFn = function () { return 1; };
  var iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];

  function unlock() {
    try {
      if (!ctx) { var AC = window.AudioContext || window.webkitAudioContext; if (AC) ctx = new AC(); }
      if (ctx && ctx.state === 'suspended') ctx.resume();
    } catch (e) { /* ignore */ }
  }
  function loadIce() {
    return fetch('/ice').then(function (r) { return r.json(); }).then(function (j) { if (Array.isArray(j) && j.length) iceServers = j; }).catch(function () { });
  }
  function applyMic() { if (micTrack) micTrack.enabled = transmit && !userMuted; }

  function enableMic() {
    unlock();
    if (micState === 'on') return Promise.resolve(true);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { micState = 'unsupported'; return Promise.resolve(false); }
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
      .then(function (stream) {
        micTrack = stream.getAudioTracks()[0]; micState = 'on'; applyMic();
        Object.keys(peers).forEach(function (id) { var p = peers[id]; if (p.sender) p.sender.replaceTrack(micTrack).catch(function () { }); });
        return true;
      })
      .catch(function () { micState = 'denied'; return false; });
  }

  function send(to, data) { if (signal) signal(to, data); }

  function attachRemote(p, stream) {
    unlock();
    if (p.audioEl) return;
    var a = new Audio(); a.srcObject = stream; a.autoplay = true; p.audioEl = a;
    if (ctx) {
      try {
        a.muted = true; /* Chrome では要素にも接続しておかないと音が流れない */
        p.src = ctx.createMediaStreamSource(stream);
        p.gain = ctx.createGain(); p.gain.gain.value = 0;
        p.src.connect(p.gain); p.gain.connect(ctx.destination);
      } catch (e) { p.gain = null; a.muted = false; }
    }
    var pr = a.play(); if (pr && pr.catch) pr.catch(function () { });
  }

  function createPeer(id) {
    var pc = new RTCPeerConnection({ iceServers: iceServers });
    var p = { id: id, pc: pc, caller: myId < id, pending: [], sender: null, gain: null, src: null, audioEl: null };
    peers[id] = p;
    pc.onicecandidate = function (e) { if (e.candidate) send(id, { c: e.candidate }); };
    pc.ontrack = function (e) { attachRemote(p, e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track])); };
    if (p.caller) {
      pc.onnegotiationneeded = function () {
        pc.createOffer().then(function (o) { return pc.setLocalDescription(o); })
          .then(function () { send(id, { d: pc.localDescription }); }).catch(function () { });
      };
      var tr = pc.addTransceiver('audio', { direction: 'sendrecv' });
      p.sender = tr.sender;
      if (micTrack) tr.sender.replaceTrack(micTrack).catch(function () { });
    }
    return p;
  }
  function flush(p) {
    var q = p.pending; p.pending = [];
    q.forEach(function (c) { p.pc.addIceCandidate(c).catch(function () { }); });
  }
  function onSignal(from, data) {
    if (!data) return;
    var p = peers[from] || createPeer(from);
    var pc = p.pc;
    if (data.d) {
      var desc = data.d;
      if (desc.type === 'offer') {
        pc.setRemoteDescription(desc).then(function () {
          flush(p);
          var tr = pc.getTransceivers()[0];
          if (tr) { tr.direction = 'sendrecv'; p.sender = tr.sender; if (micTrack) tr.sender.replaceTrack(micTrack).catch(function () { }); }
          return pc.createAnswer();
        }).then(function (a) { return pc.setLocalDescription(a); })
          .then(function () { send(from, { d: pc.localDescription }); }).catch(function () { });
      } else {
        pc.setRemoteDescription(desc).then(function () { flush(p); }).catch(function () { });
      }
    } else if (data.c) {
      if (pc.remoteDescription && pc.remoteDescription.type) pc.addIceCandidate(data.c).catch(function () { });
      else p.pending.push(data.c);
    }
  }
  function removePeer(id) {
    var p = peers[id]; if (!p) return;
    try { p.pc.close(); } catch (e) { /* */ }
    if (p.audioEl) { p.audioEl.srcObject = null; }
    if (p.gain) { try { p.gain.disconnect(); } catch (e) { /* */ } }
    delete peers[id];
  }
  /* 部屋のメンバーが変わったら呼ぶ: 足りない接続を作り、いなくなった人を消す */
  function sync(ids) {
    Object.keys(peers).forEach(function (k) { if (ids.indexOf(Number(k)) < 0) removePeer(Number(k)); });
    ids.forEach(function (id) { if (id !== myId && !peers[id] && myId < id) createPeer(id); });
  }
  function closeAll() { Object.keys(peers).forEach(function (k) { removePeer(Number(k)); }); }
  function tick() {
    Object.keys(peers).forEach(function (k) {
      var p = peers[k], v = Math.max(0, Math.min(1, gainFn(Number(k))));
      if (p.gain && ctx) p.gain.gain.setTargetAtTime(v, ctx.currentTime, 0.06);
      else if (p.audioEl && !p.gain) { p.audioEl.volume = v; }
    });
  }

  return {
    init: function (id, sendFn) { myId = id; signal = sendFn; loadIce(); },
    unlock: unlock, enableMic: enableMic, onSignal: onSignal, sync: sync, removePeer: removePeer, closeAll: closeAll, tick: tick,
    setGainFn: function (f) { gainFn = f; },
    setTransmit: function (b) { transmit = b; applyMic(); },
    setUserMuted: function (b) { userMuted = b; applyMic(); },
    isUserMuted: function () { return userMuted; },
    micState: function () { return micState; },
    transmitting: function () { return micState === 'on' && transmit && !userMuted; }
  };
})();
