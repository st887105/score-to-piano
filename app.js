(function () {
  'use strict';
  const CFG = window.APP_CONFIG;
  const CHANGELOG = [
    'v0.1（2026-12-18）第一版：內建快樂頌、小星星、瑪莉有隻小綿羊；即時合成鋼琴聲、落鍵畫面、即時數字面板；pCloud 影片清單與播放。'
  ];
  const $ = (id) => document.getElementById(id);
  const isMobile = () => !window.matchMedia('(min-width: 900px)').matches;

  // ---------- 狀態 ----------
  const state = {
    song: null, playing: false, posBeat: 0, speed: 1,
    labelMode: 0, // 0=C D E, 1=Do Re Mi, 2=簡譜 1 2 3, 3=關
    leftOn: true, startCtxTime: 0, startBeat: 0, scheduledTo: 0, voices: []
  };
  const LABEL_NAMES = ['C D E', 'Do Re Mi', '簡譜 1 2 3', '關'];
  const LETTER = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const SOLFEGE = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
  const JIANPU = ['1', '#1', '2', '#2', '3', '4', '#4', '5', '#5', '6', '#6', '7'];
  const isBlack = (m) => [1, 3, 6, 8, 10].indexOf(m % 12) >= 0;
  const freq = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const fullName = (m) => LETTER[m % 12] + (Math.floor(m / 12) - 1);
  function label(m) {
    if (state.labelMode === 1) return SOLFEGE[m % 12];
    if (state.labelMode === 2) return JIANPU[m % 12];
    if (state.labelMode === 3) return '';
    return LETTER[m % 12];
  }

  // ---------- 聲音（Web Audio 即時合成） ----------
  let ctx = null, master = null, wave = null;
  function ensureAudio() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    // iPhone：要求以「播放」模式出聲，降低靜音鍵造成無聲的機會（Safari 16.4+）
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* 不支援就略過 */ }
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4;
    master = ctx.createGain(); master.gain.value = 0.7;
    master.connect(comp); comp.connect(ctx.destination);
    // 鋼琴感的泛音組成
    const real = new Float32Array([0, 1, 0.55, 0.3, 0.18, 0.1, 0.06, 0.035, 0.02]);
    wave = ctx.createPeriodicWave(real, new Float32Array(real.length));
    unlockIOS();
  }
  // 舊版 iPhone：先播一段無聲音檔，讓頁面進入媒體播放模式
  function unlockIOS() {
    try {
      const a = new Audio('data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=');
      a.setAttribute('playsinline', ''); a.play().catch(function () {});
    } catch (e) { /* ignore */ }
  }
  function playNote(m, when, dur, vel) {
    const f = freq(m);
    const osc = ctx.createOscillator(); osc.setPeriodicWave(wave); osc.frequency.value = f;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(f * 8, 12000), when);
    lp.frequency.setTargetAtTime(Math.min(f * 3, 6000), when, 0.25);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(vel, when + 0.006);
    g.gain.setTargetAtTime(vel * 0.35, when + 0.006, 0.35);
    const end = when + Math.max(dur, 0.08);
    g.gain.setTargetAtTime(0, end, 0.09);
    osc.connect(lp); lp.connect(g); g.connect(master);
    osc.start(when); osc.stop(end + 0.6);
    const v = { osc: osc, g: g };
    state.voices.push(v);
    osc.onended = function () { const i = state.voices.indexOf(v); if (i >= 0) state.voices.splice(i, 1); };
  }
  function stopAllVoices() {
    state.voices.slice().forEach(function (v) {
      try { v.g.gain.cancelScheduledValues(ctx.currentTime); v.g.gain.setTargetAtTime(0, ctx.currentTime, 0.02); v.osc.stop(ctx.currentTime + 0.1); } catch (e) { /* ignore */ }
    });
    state.voices = [];
  }

  // ---------- 播放時間軸 ----------
  const spb = () => 60 / (state.song.bpm * state.speed); // 每拍秒數
  function currentBeat() {
    if (!state.playing) return state.posBeat;
    return state.startBeat + (ctx.currentTime - state.startCtxTime) / spb();
  }
  function scheduler() {
    if (!state.playing) return;
    const horizon = currentBeat() + 0.2 / spb();
    state.song.notes.forEach(function (n) {
      if (n.s >= state.scheduledTo && n.s < horizon) {
        if (n.h === 'L' && !state.leftOn) return;
        const when = state.startCtxTime + (n.s - state.startBeat) * spb();
        playNote(n.m, Math.max(when, ctx.currentTime), n.d * spb() * 0.95, n.h === 'L' ? 0.22 : 0.4);
      }
    });
    state.scheduledTo = Math.max(state.scheduledTo, horizon);
    if (currentBeat() >= state.song.totalBeats + 0.5) {
      pause(); state.posBeat = 0; toast('演奏結束，再按 ▶ 可以重來');
    }
  }
  function play() {
    ensureAudio();
    if (state.posBeat >= state.song.totalBeats) state.posBeat = 0;
    state.playing = true;
    state.startCtxTime = ctx.currentTime + 0.08;
    state.startBeat = state.posBeat;
    state.scheduledTo = state.posBeat - 0.0001;
    $('btnPlay').textContent = '❚❚'; $('tapHint').hidden = true;
  }
  function pause() {
    if (state.playing) state.posBeat = Math.max(0, currentBeat());
    state.playing = false;
    if (ctx) stopAllVoices();
    $('btnPlay').textContent = '▶';
  }
  function seekTo(beat) {
    const was = state.playing;
    if (was) pause();
    state.posBeat = Math.max(0, Math.min(beat, state.song.totalBeats));
    if (was) play();
  }
  function setSpeed(v) {
    const was = state.playing;
    if (was) pause();
    state.speed = v;
    $('speedVal').textContent = v.toFixed(2) + '×';
    if (was) play();
    updateSongInfo();
  }
  setInterval(scheduler, 25);

  // ---------- 載入曲子 ----------
  function loadSong(song) {
    pause();
    state.song = song; state.posBeat = 0;
    $('songTitle').textContent = song.title;
    $('songSub').textContent = song.composer + '・' + song.key + '・' + song.meter;
    $('seek').max = song.totalBeats;
    document.querySelectorAll('#songList .drawer-item').forEach(function (b) { b.classList.toggle('active', b.dataset.id === song.id); });
    computeRange();
    updateSongInfo();
    $('tapHint').hidden = false;
    try { localStorage.setItem('piano.song', song.id); } catch (e) { /* ignore */ }
  }
  function updateSongInfo() {
    const s = state.song; if (!s) return;
    const secs = s.totalBeats * spb();
    const r = s.notes.filter(function (n) { return n.h === 'R'; }).length;
    $('songInfo').innerHTML =
      '<div>作曲：' + s.composer + '</div><div>調性：' + s.key + '　拍號：' + s.meter + '</div>' +
      '<div>原速：' + s.bpm + ' BPM（一拍 ' + (60 / s.bpm).toFixed(2) + ' 秒）</div>' +
      '<div>長度：' + s.totalBeats + ' 拍，目前速度約 ' + fmtTime(secs) + '</div>' +
      '<div>音數：右手 ' + r + '、左手 ' + (s.notes.length - r) + '</div>';
  }
  const fmtTime = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

  // ---------- 落鍵畫面 ----------
  const canvas = $('roll'); const g2 = canvas.getContext('2d');
  let range = { lo: 48, hi: 71 }, keys = [], W = 0, H = 0, kbH = 0;
  function computeRange() {
    const ms = state.song.notes.map(function (n) { return n.m; });
    let lo = Math.min.apply(null, ms), hi = Math.max.apply(null, ms);
    lo = lo - (lo % 12); hi = hi - (hi % 12) + 11; // 從 C 到 B
    while (hi - lo < 23) { if (lo >= 36) lo -= 12; else hi += 12; }
    range = { lo: lo, hi: hi };
    layoutKeys();
  }
  function layoutKeys() {
    const whites = [];
    for (let m = range.lo; m <= range.hi; m++) if (!isBlack(m)) whites.push(m);
    const ww = W / whites.length;
    keys = [];
    let wi = 0;
    for (let m = range.lo; m <= range.hi; m++) {
      if (!isBlack(m)) { keys[m] = { x: wi * ww, w: ww, black: false }; wi++; }
      else keys[m] = { x: wi * ww - ww * 0.32, w: ww * 0.64, black: true };
    }
  }
  function resize() {
    const r = canvas.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1;
    W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    g2.setTransform(dpr, 0, 0, dpr, 0, 0);
    kbH = Math.min(Math.max(H * 0.22, 70), 150);
    if (state.song) layoutKeys();
  }
  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    g2.beginPath(); g2.moveTo(x + r, y); g2.arcTo(x + w, y, x + w, y + h, r); g2.arcTo(x + w, y + h, x, y + h, r);
    g2.arcTo(x, y + h, x, y, r); g2.arcTo(x, y, x + w, y, r); g2.closePath();
  }
  function draw() {
    requestAnimationFrame(draw);
    if (!state.song || !W) return;
    const pos = currentBeat();
    const top = H - kbH;
    const showBeats = 6; const ppb = top / showBeats;
    g2.clearRect(0, 0, W, H);
    // 小節線
    g2.strokeStyle = '#ffffff14'; g2.lineWidth = 1;
    for (let b = Math.ceil(pos / 4) * 4; b < pos + showBeats; b += 4) {
      const y = top - (b - pos) * ppb; g2.beginPath(); g2.moveTo(0, y); g2.lineTo(W, y); g2.stroke();
    }
    const active = {};
    let current = null;
    state.song.notes.forEach(function (n) {
      if (n.h === 'L' && !state.leftOn) return;
      const on = n.s <= pos && pos < n.s + n.d;
      if (on) { active[n.m] = n.h; if (n.h === 'R' || !current) current = n; }
      if (n.s + n.d < pos || n.s > pos + showBeats) return;
      const k = keys[n.m]; if (!k) return;
      const y1 = top - (n.s + n.d - pos) * ppb, y2 = Math.min(top - (n.s - pos) * ppb, top);
      g2.fillStyle = n.h === 'L' ? (on ? '#ffc078' : '#ff9f43') : (on ? '#8ff5c6' : '#3ddc97');
      roundRect(k.x + 2, y1 + 1, k.w - 4, Math.max(y2 - y1 - 2, 2), 5); g2.fill();
      const t = label(n.m);
      if (t && y2 - y1 > 18 && k.w > 14) {
        g2.fillStyle = '#06281a'; g2.font = '600 ' + Math.min(13, k.w * 0.5) + 'px system-ui';
        g2.textAlign = 'center'; g2.fillText(t, k.x + k.w / 2, y2 - 6);
      }
    });
    // 琴鍵
    g2.fillStyle = '#0b0f18'; g2.fillRect(0, top, W, kbH);
    for (let m = range.lo; m <= range.hi; m++) {
      const k = keys[m]; if (!k || k.black) continue;
      g2.fillStyle = active[m] ? (active[m] === 'L' ? '#ff9f43' : '#3ddc97') : '#f4f6fb';
      roundRect(k.x + 1, top + 2, k.w - 2, kbH - 4, 4); g2.fill();
      const t = label(m);
      if (t && k.w > 12) { g2.fillStyle = '#556'; g2.font = Math.min(12, k.w * 0.45) + 'px system-ui'; g2.textAlign = 'center'; g2.fillText(t, k.x + k.w / 2, top + kbH - 10); }
      if (m % 12 === 0 && k.w > 12) { g2.fillStyle = '#99a'; g2.font = '10px system-ui'; g2.fillText(fullName(m), k.x + k.w / 2, top + kbH - 24); }
    }
    for (let m = range.lo; m <= range.hi; m++) {
      const k = keys[m]; if (!k || !k.black) continue;
      g2.fillStyle = active[m] ? (active[m] === 'L' ? '#ff9f43' : '#3ddc97') : '#1b2030';
      roundRect(k.x, top + 2, k.w, kbH * 0.6, 3); g2.fill();
    }
    g2.fillStyle = '#ff6b6b'; g2.fillRect(0, top - 2, W, 2); // 落鍵線
    updatePanel(pos, current);
  }

  let lastPanel = '';
  function updatePanel(pos, n) {
    const done = state.song.notes.filter(function (x) { return x.s + x.d <= pos && (x.h === 'R' || state.leftOn); }).length;
    const total = state.song.notes.filter(function (x) { return x.h === 'R' || state.leftOn; }).length;
    const key = (n ? n.m + ':' + n.s : '-') + '|' + done + '|' + state.speed;
    $('seek').value = pos;
    $('timeText').textContent = fmtTime(pos * spb()) + ' / ' + fmtTime(state.song.totalBeats * spb());
    if (key === lastPanel) return; lastPanel = key;
    if (n) {
      $('nowName').textContent = fullName(n.m) + '・' + SOLFEGE[n.m % 12] + '・' + JIANPU[n.m % 12];
      $('nowHz').textContent = freq(n.m).toFixed(1) + ' Hz';
      $('nowDur').textContent = n.d + ' 拍＝' + (n.d * spb()).toFixed(2) + ' 秒';
    } else { $('nowName').textContent = '—'; $('nowHz').textContent = '—'; $('nowDur').textContent = '—'; }
    $('nowBpm').textContent = Math.round(state.song.bpm * state.speed) + ' BPM';
    $('nowCount').textContent = done + ' / ' + total + ' 音';
  }

  // ---------- 元件：Toast ----------
  let toastTimer = null;
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 2600);
  }

  // ---------- 元件：Tooltip（電腦滑過、手機點 ? 圖示） ----------
  const tip = $('tooltip');
  function showTip(el) {
    tip.textContent = el.dataset.tip; tip.hidden = false;
    const r = el.getBoundingClientRect(); const tr = tip.getBoundingClientRect();
    let x = r.left + r.width / 2 - tr.width / 2; x = Math.max(8, Math.min(x, window.innerWidth - tr.width - 8));
    let y = r.top - tr.height - 8; if (y < 8) y = r.bottom + 8;
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  const hideTip = () => { tip.hidden = true; };
  document.addEventListener('mouseover', function (e) {
    if (matchMedia('(hover: none)').matches) return;
    const el = e.target.closest('[data-tip]'); if (el) showTip(el); else hideTip();
  });
  document.addEventListener('click', function (e) {
    const el = e.target.closest('.tip-icon');
    if (el) { e.stopPropagation(); if (tip.hidden) showTip(el); else hideTip(); return; }
    hideTip();
  }, true);

  // ---------- 元件：漢堡選單（抽屜） ----------
  function openDrawer(open) {
    $('drawer').classList.toggle('open', open); $('drawer').setAttribute('aria-hidden', String(!open));
    $('scrim').hidden = !open;
  }
  $('btnMenu').onclick = function () { openDrawer(true); };
  $('scrim').onclick = function () { openDrawer(false); };

  // ---------- 元件：三點選單 ----------
  $('btnKebab').onclick = function (e) { e.stopPropagation(); $('kebabMenu').hidden = !$('kebabMenu').hidden; };
  document.addEventListener('click', function (e) { if (!e.target.closest('#kebabMenu')) $('kebabMenu').hidden = true; });
  $('optLabel').onclick = function () {
    state.labelMode = (state.labelMode + 1) % 4; $('optLabelVal').textContent = LABEL_NAMES[state.labelMode];
    toast('音名顯示：' + LABEL_NAMES[state.labelMode]);
  };
  $('optLeft').onclick = function () {
    state.leftOn = !state.leftOn; $('optLeftVal').textContent = state.leftOn ? '開' : '關'; lastPanel = '';
    toast(state.leftOn ? '左手伴奏已開' : '只播右手旋律');
  };
  $('optSound').onclick = function () {
    ensureAudio(); const t = ctx.currentTime + 0.05;
    playNote(60, t, 0.4, 0.4); playNote(64, t + 0.25, 0.4, 0.4); playNote(67, t + 0.5, 0.6, 0.4);
    toast('聽到 Do Mi Sol 就正常；iPhone 沒聲音請先關掉側邊靜音鍵', 4200);
  };
  $('optRestart').onclick = function () { seekTo(0); toast('從頭開始'); $('kebabMenu').hidden = true; };

  // ---------- 元件：底部面板（手機） ----------
  $('sheetHandle').onclick = function () { $('sheet').classList.toggle('open'); };

  // ---------- 頁面切換 ----------
  function showView(v) {
    $('viewPlay').hidden = v !== 'play'; $('viewVideos').hidden = v !== 'videos'; $('viewAbout').hidden = v !== 'about';
    if (v !== 'play') pause();
    openDrawer(false);
    if (v === 'videos' && !videosLoaded) loadVideos();
    if (v === 'play') setTimeout(resize, 0);
  }
  document.querySelectorAll('[data-view]').forEach(function (b) { b.addEventListener('click', function () { showView(b.dataset.view); }); });

  // ---------- 影片（pCloud） ----------
  let videosLoaded = false;
  async function loadVideos() {
    const st = $('videoStatus'); const ul = $('videoList');
    st.textContent = '正在向 pCloud 讀取清單…'; ul.innerHTML = '';
    try {
      const list = await PCloud.listVideos(CFG.pcloudCode);
      videosLoaded = true;
      if (!list.length) { st.textContent = '資料夾裡還沒有影片。把影片放進 pCloud 資料夾後，按「重新讀取清單」。'; return; }
      st.textContent = '共 ' + list.length + ' 支影片（' + PCloud.host() + '）';
      list.forEach(function (v) {
        const li = document.createElement('li');
        const info = document.createElement('div');
        info.innerHTML = '<div></div><small class="muted"></small>';
        info.firstChild.textContent = v.path; info.lastChild.textContent = PCloud.fmtSize(v.size);
        const btn = document.createElement('button'); btn.className = 'btn'; btn.textContent = '▶ 播放';
        btn.onclick = function () { playVideo(v); };
        li.appendChild(info); li.appendChild(btn); ul.appendChild(li);
      });
    } catch (e) {
      st.textContent = '讀取失敗：' + e.message;
      toast('影片清單讀取失敗', 3000);
    }
  }
  async function playVideo(v) {
    const vp = $('videoPlayer');
    toast('向 pCloud 取得播放連結…');
    try {
      const url = await PCloud.getLink(CFG.pcloudCode, v.fileid);
      vp.hidden = false; vp.src = url; vp.play().catch(function () {});
      vp.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (/\.(mov|mkv)$/i.test(v.name)) toast('這個格式有些瀏覽器不能播，建議轉成 MP4', 4000);
    } catch (e) { toast('播放失敗：' + e.message, 4000); }
  }
  $('btnReloadVideos').onclick = function () { videosLoaded = false; loadVideos(); };

  // ---------- 控制列 ----------
  $('btnPlay').onclick = function () { state.playing ? pause() : play(); };
  $('seek').addEventListener('input', function () { seekTo(parseFloat(this.value)); });
  $('speed').addEventListener('input', function () { setSpeed(parseFloat(this.value)); });
  document.addEventListener('keydown', function (e) {
    if (e.code === 'Space' && !$('viewPlay').hidden && e.target.tagName !== 'INPUT') { e.preventDefault(); $('btnPlay').click(); }
  });
  canvas.addEventListener('click', function () { $('btnPlay').click(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) pause(); });

  // ---------- 初始化 ----------
  function init() {
    $('verTag').textContent = CFG.version;
    $('changelog').innerHTML = CHANGELOG.map(function (c) { return '<li>' + c + '</li>'; }).join('');
    const sl = $('songList');
    SongLib.songs.forEach(function (s) {
      const b = document.createElement('button'); b.className = 'drawer-item'; b.dataset.id = s.id;
      b.innerHTML = '🎵 <span></span><small></small>';
      b.querySelector('span').textContent = s.title; b.querySelector('small').textContent = s.composer;
      b.onclick = function () { showView('play'); loadSong(s); toast('已載入〈' + s.title + '〉'); };
      sl.appendChild(b);
    });
    let saved = null; try { saved = localStorage.getItem('piano.song'); } catch (e) { /* ignore */ }
    const first = SongLib.songs.find(function (s) { return s.id === saved; }) || SongLib.songs[0];
    document.body.classList.toggle('mobile', isMobile());
    resize(); loadSong(first);
    window.addEventListener('resize', function () { document.body.classList.toggle('mobile', isMobile()); resize(); });
    requestAnimationFrame(draw);
    if (/iPhone|iPad|iPod/.test(navigator.userAgent)) setTimeout(function () { toast('iPhone 沒聲音時，請先關掉側邊靜音鍵', 4000); }, 800);
  }
  init();
})();
