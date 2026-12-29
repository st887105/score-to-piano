(function () {
  'use strict';
  const CFG = window.APP_CONFIG;
  const VERSION = 'v0.3 測試版';
  // 版本紀錄改放在 repo 的 CHANGELOG.md，不放頁面上
  const $ = (id) => document.getElementById(id);
  const isMobile = () => !window.matchMedia('(min-width: 900px)').matches;
  const EPS = 1e-6;

  // ---------- 狀態 ----------
  const state = {
    song: null, playing: false, posBeat: 0, speed: 1,
    labelMode: 1, // 0=C D E, 1=Do Re Mi, 2=簡譜數字, 3=關
    leftOn: true, startCtxTime: 0, startBeat: 0, scheduledTo: 0, voices: [],
    mode: 'jianpu', bpb: 4, tonic: 0, items: [], nBars: 0,
    video: null, sync: null, tapping: false, taps: [],
    offset: 0,          // 影片早晚微調（秒）：正數＝影片裡的音樂比譜晚開始
    loop: null,         // 循環練習 { a, b（小節）, s, e（拍）, count }
    pick: 0, pickBar: -1, barEls: []
  };
  const LABEL_NAMES = ['C D E', 'Do Re Mi', '簡譜數字', '關'];
  const LETTER = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const SOLFEGE = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
  const DEG = ['1', '#1', '2', '#2', '3', '4', '#4', '5', '#5', '6', '#6', '7'];
  const isBlack = (m) => [1, 3, 6, 8, 10].indexOf(m % 12) >= 0;
  const freq = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const fullName = (m) => LETTER[m % 12] + (Math.floor(m / 12) - 1);
  const fmtTime = (s) => { s = Math.max(0, s || 0); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };

  function tonicOf(key) {
    const m = /^([A-G])(#|b)?/.exec(key || 'C');
    const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]];
    return (base + (m[2] === '#' ? 1 : m[2] === 'b' ? 11 : 0)) % 12;
  }
  // 簡譜：以調號的 1 為準，中央那個八度不加點
  function jp(m) {
    const rel = m - (60 + state.tonic);
    return { deg: DEG[((rel % 12) + 12) % 12], oct: Math.floor(rel / 12) };
  }
  const solfege = (m) => SOLFEGE[(((m - state.tonic) % 12) + 12) % 12];
  function label(m) {
    if (state.labelMode === 0) return LETTER[m % 12];
    if (state.labelMode === 1) return solfege(m);
    if (state.labelMode === 2) return jp(m).deg;
    return '';
  }
  function digitText(m) { // 大字用：加上下點
    const j = jp(m);
    return j.deg + (j.oct > 0 ? '\u0307'.repeat(j.oct) : j.oct < 0 ? '\u0323'.repeat(-j.oct) : '');
  }

  // ---------- 聲音（Web Audio 即時合成） ----------
  let ctx = null, master = null, wave = null;
  function ensureAudio() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* 不支援就略過 */ }
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.ratio.value = 4;
    master = ctx.createGain(); master.gain.value = 0.7;
    master.connect(comp); comp.connect(ctx.destination);
    const real = new Float32Array([0, 1, 0.55, 0.3, 0.18, 0.1, 0.06, 0.035, 0.02]);
    wave = ctx.createPeriodicWave(real, new Float32Array(real.length));
    unlockIOS();
  }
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
    if (!ctx) return;
    state.voices.slice().forEach(function (v) {
      try { v.g.gain.cancelScheduledValues(ctx.currentTime); v.g.gain.setTargetAtTime(0, ctx.currentTime, 0.02); v.osc.stop(ctx.currentTime + 0.1); } catch (e) { /* ignore */ }
    });
    state.voices = [];
  }

  // ---------- 時間軸：合成鋼琴用時鐘，有影片時用影片時間 ----------
  const vid = $('mainVideo');
  const baseSpb = () => 60 / state.song.bpm;
  const spb = () => baseSpb() / state.speed;
  // 對拍資料 sync[i] = 第 i+1 小節開始的影片秒數；用相鄰兩小節換算
  function segIndex(t) {
    const k = state.sync; let i = 0;
    while (i < k.length - 2 && t >= k[i + 1]) i++;
    return i;
  }
  function timeToBeat(t) {
    const k = state.sync;
    if (!k || k.length < 2) return t / baseSpb();
    const i = segIndex(t), per = (k[i + 1] - k[i]) / state.bpb;
    return i * state.bpb + (t - k[i]) / per;
  }
  function beatToTime(b) {
    const k = state.sync;
    if (!k || k.length < 2) return b * baseSpb();
    const i = Math.max(0, Math.min(Math.floor(b / state.bpb), k.length - 2));
    const per = (k[i + 1] - k[i]) / state.bpb;
    return k[i] + (b - i * state.bpb) * per;
  }
  const vidT = () => (vid.currentTime || 0) - state.offset; // 扣掉早晚微調後的影片時間
  const beatToVid = (b) => Math.max(0, beatToTime(b) + state.offset);
  function currentBeat() {
    if (state.video) return timeToBeat(vidT());
    if (!state.playing) return state.posBeat;
    return state.startBeat + (ctx.currentTime - state.startCtxTime) / spb();
  }
  function curBpm() {
    if (state.video && state.sync && state.sync.length >= 2) {
      const k = state.sync, i = segIndex(vidT());
      return 60 / ((k[i + 1] - k[i]) / state.bpb) * state.speed;
    }
    return state.song.bpm * state.speed;
  }
  function scheduler() {
    if (!state.playing || state.video) return;
    let horizon = currentBeat() + 0.2 / spb();
    if (state.loop) horizon = Math.min(horizon, state.loop.e - EPS); // 循環時不要排到範圍外的音
    state.song.notes.forEach(function (n) {
      if (n.s >= state.scheduledTo && n.s < horizon) {
        if (n.h === 'L' && !state.leftOn) return;
        const when = state.startCtxTime + (n.s - state.startBeat) * spb();
        playNote(n.m, Math.max(when, ctx.currentTime), n.d * spb() * 0.95, n.h === 'L' ? 0.22 : 0.4);
      }
    });
    state.scheduledTo = Math.max(state.scheduledTo, horizon);
    if (state.loop && currentBeat() >= state.loop.e - EPS) { loopBack(); return; }
    if (currentBeat() >= state.song.totalBeats + 0.5) {
      pause(); state.posBeat = 0; toast('演奏結束，再按 ▶ 可以重來');
    }
  }
  setInterval(scheduler, 25);

  function setPlayBtn(on) { $('btnPlay').textContent = on ? '❚❚' : '▶'; }
  function inLoop(pos) { return !state.loop || (pos >= state.loop.s - 0.01 && pos < state.loop.e - EPS); }
  function play() {
    if (state.loop && !inLoop(currentBeat())) {
      if (state.video) vid.currentTime = beatToVid(state.loop.s); else state.posBeat = state.loop.s;
      jpForceScroll = true;
    }
    if (state.video) { vid.play().catch(function (e) { toast('影片無法播放：' + e.message, 4000); }); return; }
    ensureAudio();
    if (state.posBeat >= state.song.totalBeats) state.posBeat = 0;
    state.playing = true;
    state.startCtxTime = ctx.currentTime + 0.08;
    state.startBeat = state.posBeat;
    state.scheduledTo = state.posBeat - 0.0001;
    setPlayBtn(true);
  }
  function pause() {
    if (state.video) { vid.pause(); return; }
    if (state.playing) state.posBeat = Math.max(0, currentBeat());
    state.playing = false;
    stopAllVoices();
    setPlayBtn(false);
  }
  function seekTo(beat) {
    beat = Math.max(0, Math.min(beat, state.song.totalBeats));
    if (state.video) { vid.currentTime = beatToVid(beat); jpForceScroll = true; return; }
    const was = state.playing;
    if (was) pause();
    state.posBeat = beat; jpForceScroll = true;
    if (was) play();
  }
  function setSpeed(v) {
    state.speed = v;
    $('speedVal').textContent = v.toFixed(2) + '×';
    if (state.video) { vid.playbackRate = v; return; }
    const was = state.playing;
    if (was) { pause(); play(); }
    updateSongInfo();
  }

  // ---------- 載入曲子 ----------
  function loadSong(song) {
    pause();
    state.song = song; state.posBeat = 0;
    state.bpb = parseInt(song.meter, 10) || 4;
    state.tonic = tonicOf(song.key);
    state.nBars = Math.ceil(song.totalBeats / state.bpb - EPS);
    $('songTitle').textContent = song.title;
    $('songSub').textContent = song.composer + '・' + song.key + '・' + song.meter;
    $('seek').max = song.totalBeats;
    document.querySelectorAll('#songList .drawer-item').forEach(function (b) { b.classList.toggle('active', b.dataset.id === song.id); });
    $('piTitle').textContent = song.title;
    $('piKey').textContent = '1 = ' + LETTER[state.tonic];
    $('piMeter').textContent = song.meter;
    state.loop = null; state.pick = 0; updateLoopUI();
    buildJianpu();
    computeRange();
    loadSync();
    refreshWho();
    updateSongInfo();
    lastPanel = ''; lastIdx = -2; lastDots = '';
    try { localStorage.setItem('piano.song', song.id); } catch (e) { /* ignore */ }
  }
  function updateSongInfo() {
    const s = state.song; if (!s) return;
    const r = s.notes.filter(function (n) { return n.h === 'R'; }).length;
    $('songInfo').innerHTML =
      '<div>作曲：' + s.composer + '</div><div>調性：' + s.key + '　拍號：' + s.meter + '</div>' +
      '<div>原速：' + s.bpm + ' BPM（一拍 ' + (60 / s.bpm).toFixed(2) + ' 秒）</div>' +
      '<div>長度：' + state.nBars + ' 小節、' + s.totalBeats + ' 拍，原速約 ' + fmtTime(s.totalBeats * baseSpb()) + '</div>' +
      '<div>音數：右手 ' + r + '、左手 ' + (s.notes.length - r) + '</div>';
  }
  // 歌曲介紹（內建曲都是公有領域，文字自行撰寫）
  const INTRO = {
    'ode-to-joy': '旋律出自貝多芬第九號交響曲的第四樂章，1824 年在維也納首演，歌詞取自席勒的詩〈歡樂頌〉。整段旋律幾乎都是相鄰的音一步一步往上或往下走，最低只到低音的 5，很適合初學。現在也是歐洲聯盟的代表歌曲。',
    'twinkle': '旋律來自 18 世紀的法國民謠〈媽媽，我要告訴您〉（Ah! vous dirai-je, maman），莫札特用它寫了十二段變奏曲（K.265）。英文歌詞取自 1806 年 Jane Taylor 的詩〈The Star〉。開頭「1 1 5 5」從 Do 跳到 Sol，是練習五度音程的好例子。',
    'mary-lamb': '歌詞來自 1830 年美國作家 Sarah Josepha Hale 的詩。據說 1877 年愛迪生試驗留聲機時，錄下的第一句話就是這首童謠的歌詞。旋律只用 Do、Re、Mi、Sol 四個音，最適合剛開始認簡譜。'
  };
  function refreshWho() {
    const s = state.song;
    const vname = state.video ? state.video.name.replace(/\.[^.]+$/, '') : '';
    $('piWho').textContent = (s && s.performer) || (state.video ? vname : '瀏覽器合成鋼琴');
    $('piRole').textContent = (s && s.role) || (state.video ? '影片演出' : '右手旋律＋左手伴奏');
    $('songIntro').textContent = (s && (s.intro || INTRO[s.id])) || '這首曲子還沒有介紹。';
  }

  // ---------- 簡譜 ----------
  const jpBox = $('jianpu');
  let lastIdx = -2, jpForceScroll = true;
  function buildJianpu() {
    const s = state.song, bpb = state.bpb;
    // 右手旋律；同一拍有和弦時取最高音
    const mel = [];
    s.notes.filter(function (n) { return n.h === 'R'; }).forEach(function (n) {
      const prev = mel[mel.length - 1];
      if (prev && Math.abs(prev.s - n.s) < EPS) { if (n.m > prev.m) mel[mel.length - 1] = n; } else mel.push(n);
    });
    const items = []; let cur = 0;
    mel.forEach(function (n) {
      if (n.s > cur + EPS) items.push({ s: cur, d: n.s - cur, m: null });
      items.push({ s: n.s, d: n.d, m: n.m }); cur = n.s + n.d;
    });
    if (cur < s.totalBeats - EPS) items.push({ s: cur, d: s.totalBeats - cur, m: null });

    jpBox.innerHTML = '';
    const bars = [], barEls = [];
    for (let b = 0; b < state.nBars; b++) {
      const bar = document.createElement('div'); bar.className = 'jp-bar';
      const num = document.createElement('div'); num.className = 'jp-num'; num.textContent = b + 1;
      const notes = document.createElement('div'); notes.className = 'jp-notes';
      bar.appendChild(num); bar.appendChild(notes); jpBox.appendChild(bar); bars.push(notes); barEls.push(bar);
    }
    items.forEach(function (it, idx) {
      const b = Math.min(Math.floor((it.s + EPS) / bpb), state.nBars - 1);
      const d = it.d; let under = 0, dot = false, dashes = 0;
      if (d < 1 - EPS) {
        if (Math.abs(d - 0.75) < EPS) { under = 1; dot = true; } else if (d <= 0.25 + EPS) under = 2; else under = 1;
      } else {
        const whole = Math.floor(d + EPS); dashes = whole - 1; dot = Math.abs(d - whole - 0.5) < EPS;
      }
      const el = document.createElement('div');
      el.className = 'jp-n' + (under ? ' jp-u' + under : '');
      el.dataset.idx = idx;
      const dEl = document.createElement('span'); dEl.className = 'jp-d';
      const j = it.m === null ? { deg: '0', oct: 0 } : jp(it.m);
      if (j.deg.charAt(0) === '#') { const a = document.createElement('span'); a.className = 'acc'; a.textContent = '#'; dEl.appendChild(a); }
      const dn = document.createElement('span'); dn.className = 'jp-dn'; dn.textContent = j.deg.replace('#', ''); dEl.appendChild(dn);
      if (j.oct > 0) { const h = document.createElement('span'); h.className = 'hi'; h.textContent = '•'.repeat(j.oct); dEl.appendChild(h); }
      if (j.oct < 0) { const l = document.createElement('span'); l.className = 'lo'; l.textContent = '•'.repeat(-j.oct); dEl.appendChild(l); }
      if (dot) { const t = document.createElement('span'); t.className = 'dot'; t.textContent = '.'; dEl.appendChild(t); }
      const lEl = document.createElement('span'); lEl.className = 'jp-l';
      el.appendChild(dEl); el.appendChild(lEl);
      bars[b].appendChild(el);
      for (let k = 0; k < dashes; k++) { const ds = document.createElement('span'); ds.className = 'jp-dash'; ds.textContent = '–'; bars[b].appendChild(ds); }
      it.el = el; it.lEl = lEl; it.bar = b;
    });
    state.items = items; state.barEls = barEls;
    refreshJpLabels(); markLoop();
    lastIdx = -2; jpForceScroll = true;
  }
  function refreshJpLabels() {
    state.items.forEach(function (it) { it.lEl.textContent = it.m === null ? '' : (state.labelMode === 2 ? '' : label(it.m)); });
  }
  function findIdx(pos) {
    const items = state.items;
    for (let i = 0; i < items.length; i++) if (items[i].s <= pos + EPS && pos < items[i].s + items[i].d - EPS) return i;
    return pos < 0 ? -1 : items.length;
  }
  function updateJianpu(idx) {
    if (idx === lastIdx && !jpForceScroll) return;
    if (idx !== lastIdx) {
      state.items.forEach(function (it, i) { it.el.classList.toggle('past', i < idx); it.el.classList.toggle('now', i === idx); });
      lastIdx = idx;
    }
    const it = state.items[idx];
    if (it && state.mode === 'jianpu' && (state.playing || jpForceScroll)) {
      const beh = jpForceScroll ? 'auto' : 'smooth';
      const wrapped = getComputedStyle(jpBox).flexWrap === 'wrap';
      if (wrapped) { // 電腦版：整頁換行，往下捲讓目前這行在上方
        const top = it.el.offsetTop - jpBox.clientHeight * 0.25;
        if (Math.abs(jpBox.scrollTop - top) > 20 || jpForceScroll) {
          try { jpBox.scrollTo({ top: Math.max(0, top), behavior: beh }); } catch (e) { jpBox.scrollTop = top; }
        }
      } else {
        const left = it.el.offsetLeft - jpBox.clientWidth * 0.3;
        try { jpBox.scrollTo({ left: Math.max(0, left), behavior: beh }); } catch (e) { jpBox.scrollLeft = left; }
      }
    }
    jpForceScroll = false;
  }

  // ---------- 鋼琴落鍵 ----------
  const canvas = $('roll'); const g2 = canvas.getContext('2d');
  let range = { lo: 48, hi: 71 }, keys = [], W = 0, H = 0, kbH = 0;
  function computeRange() {
    const ms = state.song.notes.map(function (n) { return n.m; });
    let lo = Math.min.apply(null, ms), hi = Math.max.apply(null, ms);
    lo = lo - (lo % 12); hi = hi - (hi % 12) + 11;
    while (hi - lo < 23) { if (lo >= 36) lo -= 12; else hi += 12; }
    range = { lo: lo, hi: hi };
    layoutKeys();
  }
  function layoutKeys() {
    const whites = [];
    for (let m = range.lo; m <= range.hi; m++) if (!isBlack(m)) whites.push(m);
    const ww = W / whites.length;
    keys = []; let wi = 0;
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
    kbH = Math.min(Math.max(H * 0.24, 60), 140);
    if (state.song) layoutKeys();
  }
  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    g2.beginPath(); g2.moveTo(x + r, y); g2.arcTo(x + w, y, x + w, y + h, r); g2.arcTo(x + w, y + h, x, y + h, r);
    g2.arcTo(x, y + h, x, y, r); g2.arcTo(x, y, x + w, y, r); g2.closePath();
  }
  function drawRoll(pos) {
    const top = H - kbH; const showBeats = 6; const ppb = top / showBeats;
    g2.clearRect(0, 0, W, H);
    g2.strokeStyle = '#ffffff14'; g2.lineWidth = 1;
    for (let b = Math.ceil(pos / state.bpb) * state.bpb; b < pos + showBeats; b += state.bpb) {
      const y = top - (b - pos) * ppb; g2.beginPath(); g2.moveTo(0, y); g2.lineTo(W, y); g2.stroke();
    }
    const active = {};
    state.song.notes.forEach(function (n) {
      if (n.h === 'L' && !state.leftOn) return;
      const on = n.s <= pos && pos < n.s + n.d;
      if (on) active[n.m] = n.h;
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
    g2.fillStyle = '#ff6b6b'; g2.fillRect(0, top - 2, W, 2);
  }

  // ---------- 資訊欄 ----------
  let lastPanel = '', lastDots = '';
  function renderDots(cur) {
    let h = '';
    for (let i = 0; i < state.bpb; i++) h += '<i' + (i <= cur ? ' class="on"' : '') + '></i>';
    return h;
  }
  function updatePanel(pos, idx) {
    const s = state.song;
    const tNow = state.video ? (vid.currentTime || 0) : pos * spb();
    const tAll = state.video ? (vid.duration || 0) : s.totalBeats * spb();
    const timeStr = fmtTime(tNow) + ' / ' + fmtTime(tAll);
    $('timeText').textContent = timeStr; $('piTime').textContent = timeStr;
    $('seek').value = Math.max(0, Math.min(pos, s.totalBeats));
    const inSong = pos >= 0 && pos < s.totalBeats;
    const bar = inSong ? Math.floor(pos / state.bpb) : -1;
    const beatInBar = inSong ? Math.floor(pos - bar * state.bpb + EPS) : -1;
    const dk = bar + ':' + beatInBar;
    if (dk !== lastDots) {
      lastDots = dk;
      const h = renderDots(beatInBar); $('piDots').innerHTML = h; $('miniDots').innerHTML = h;
      $('piBar').textContent = (bar >= 0 ? bar + 1 : '—') + ' / ' + state.nBars;
    }
    const bpm = Math.round(curBpm());
    const key = idx + '|' + bpm + '|' + state.labelMode;
    if (key === lastPanel) return; lastPanel = key;
    const it = state.items[idx];
    let nx = null;
    for (let i = Math.max(0, idx + 1); i < state.items.length; i++) if (state.items[i].m !== null) { nx = state.items[i]; break; }
    if (idx < 0) nx = state.items.find(function (x) { return x.m !== null; }) || null;
    if (it && it.m !== null) {
      $('nowDigit').textContent = digitText(it.m);
      $('nowName').textContent = fullName(it.m) + ' · ' + solfege(it.m) + ' · ' + freq(it.m).toFixed(0) + ' Hz';
    } else if (it) { $('nowDigit').textContent = '0'; $('nowName').textContent = '休止'; }
    else { $('nowDigit').textContent = '—'; $('nowName').textContent = '—'; }
    if (nx) { $('nextDigit').textContent = digitText(nx.m); $('nextName').textContent = fullName(nx.m) + ' · ' + freq(nx.m).toFixed(0) + ' Hz'; }
    else { $('nextDigit').textContent = '—'; $('nextName').textContent = '—'; }
    $('nowBpm').textContent = '≈ ' + bpm + ' BPM';
    $('miniNow').textContent = $('nowDigit').textContent;
    $('miniLine1').textContent = '現在 ' + $('nowName').textContent.split(' · ')[0] + '　下一個 ' + $('nextDigit').textContent;
    $('miniLine2').textContent = '1 = ' + LETTER[state.tonic] + ' · ' + s.meter + ' · ≈' + bpm + ' BPM';
  }

  function frame() {
    requestAnimationFrame(frame);
    if (!state.song) return;
    let pos = currentBeat();
    if (state.video && state.playing && state.loop && pos >= state.loop.e - 0.02) { loopBack(); pos = state.loop.s; }
    if (state.mode === 'roll' && W) drawRoll(pos);
    const idx = findIdx(pos);
    updateJianpu(idx);
    updatePanel(pos, idx);
  }


  // ---------- 循環練習 ----------
  function loopBack() {
    const L = state.loop; L.count++;
    if (state.video) { vid.currentTime = beatToVid(L.s); }
    else {
      stopAllVoices();
      state.startBeat = L.s; state.startCtxTime = ctx.currentTime + 0.05; state.scheduledTo = L.s - 0.0001;
    }
    jpForceScroll = true; lastIdx = -2;
    $('loopText').textContent = loopLabel();
  }
  function loopLabel() {
    const L = state.loop; if (!L) return '';
    return (L.a === L.b ? '第 ' + (L.a + 1) + ' 小節' : '第 ' + (L.a + 1) + '–' + (L.b + 1) + ' 小節') + (L.count ? '・第 ' + (L.count + 1) + ' 遍' : '');
  }
  function setLoop(barA, barB) {
    const a = Math.min(barA, barB), b = Math.max(barA, barB);
    state.loop = { a: a, b: b, s: a * state.bpb, e: Math.min((b + 1) * state.bpb, state.song.totalBeats), count: 0 };
    state.pick = 0; markLoop(); updateLoopUI();
    if (!inLoop(currentBeat())) seekTo(state.loop.s);
    toast('循環 ' + loopLabel() + '，按 ▶ 反覆練；按 ✕ 取消', 3500);
  }
  function clearLoop(quiet) {
    if (!state.loop && !state.pick) return;
    state.loop = null; state.pick = 0; markLoop(); updateLoopUI();
    if (!quiet) toast('已取消循環');
  }
  function markLoop(pa, pb) {
    const L = state.loop;
    const lo = pa !== undefined ? Math.min(pa, pb) : -1, hi = pa !== undefined ? Math.max(pa, pb) : -1;
    state.barEls.forEach(function (el, i) {
      el.classList.toggle('loop-bar', !!L && i >= L.a && i <= L.b);
      el.classList.toggle('loop-pre', i >= lo && i <= hi);
      el.classList.toggle('pick-start', state.pick === 2 && i === state.pickBar);
    });
  }
  function updateLoopUI() {
    $('loopChip').hidden = !state.loop; $('loopText').textContent = loopLabel();
    $('btnLoopPick').classList.toggle('on', state.pick > 0);
    $('btnLoopPick').textContent = state.pick === 1 ? '點起點小節' : state.pick === 2 ? '點終點小節' : '🔁 循環練習';
  }
  $('btnLoopPick').onclick = function () {
    if (state.pick) { state.pick = 0; markLoop(); updateLoopUI(); return; }
    if (state.mode !== 'jianpu') setMode('jianpu');
    state.pick = 1; markLoop(); updateLoopUI();
    toast('點要開始的小節，再點要結束的小節（也可以在簡譜上按住拖曳）', 4000);
  };
  $('btnLoopOff').onclick = function () { clearLoop(); };
  // 點一下：跳到那個音（或選循環的起點/終點）；按住拖曳：選循環範圍
  function tapNote(idx) {
    const it = state.items[idx]; if (!it) return;
    if (state.pick === 1) { state.pick = 2; state.pickBar = it.bar; markLoop(); updateLoopUI(); return; }
    if (state.pick === 2) { setLoop(state.pickBar, it.bar); return; }
    seekTo(it.s);
  }
  function noteAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const n = el && el.closest && el.closest('.jp-n');
    return n && jpBox.contains(n) ? parseInt(n.dataset.idx, 10) : -1;
  }
  function edgeScroll(x, y) {
    const r = jpBox.getBoundingClientRect(), m = 36;
    if (x < r.left + m) jpBox.scrollLeft -= 10; else if (x > r.right - m) jpBox.scrollLeft += 10;
    if (y < r.top + m) jpBox.scrollTop -= 10; else if (y > r.bottom - m) jpBox.scrollTop += 10;
  }
  let drag = null;
  function dragMove(x, y) {
    const idx = noteAt(x, y);
    if (idx >= 0) drag.cur = idx;
    markLoop(state.items[drag.start].bar, state.items[drag.cur].bar);
    edgeScroll(x, y);
  }
  function dragEnd() {
    if (!drag) return;
    clearTimeout(drag.timer);
    if (drag.active) { markLoop(); setLoop(state.items[drag.start].bar, state.items[drag.cur].bar); }
    else if (!drag.moved) tapNote(drag.start);
    drag = null;
  }
  // 滑鼠：按住拖到別的音就開始選
  jpBox.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const idx = noteAt(e.clientX, e.clientY); if (idx < 0) return;
    drag = { start: idx, cur: idx, active: false, moved: false, mouse: true };
    e.preventDefault();
  });
  window.addEventListener('pointermove', function (e) {
    if (!drag || !drag.mouse) return;
    if (!drag.active) { const idx = noteAt(e.clientX, e.clientY); if (idx >= 0 && idx !== drag.start) drag.active = true; else return; }
    dragMove(e.clientX, e.clientY);
  });
  window.addEventListener('pointerup', function (e) { if (drag && drag.mouse) dragEnd(); });
  // 手機：點一下跳過去；按住約半秒再拖曳才選範圍，一般滑動照常捲動
  jpBox.addEventListener('touchstart', function (e) {
    if (e.touches.length !== 1) { if (drag) { clearTimeout(drag.timer); drag = null; markLoop(); } return; }
    const t = e.touches[0]; const idx = noteAt(t.clientX, t.clientY); if (idx < 0) return;
    drag = { start: idx, cur: idx, active: false, moved: false, x0: t.clientX, y0: t.clientY };
    drag.timer = setTimeout(function () {
      if (!drag || drag.moved) return;
      drag.active = true; markLoop(state.items[idx].bar, state.items[idx].bar);
      try { navigator.vibrate && navigator.vibrate(15); } catch (err) { /* ignore */ }
      toast('拖曳選要循環的小節，放開就開始', 2500);
    }, 450);
  }, { passive: true });
  jpBox.addEventListener('touchmove', function (e) {
    if (!drag) return;
    const t = e.touches[0];
    if (!drag.active) {
      if (Math.abs(t.clientX - drag.x0) > 10 || Math.abs(t.clientY - drag.y0) > 10) { drag.moved = true; clearTimeout(drag.timer); }
      return;
    }
    e.preventDefault(); // 選範圍時不要捲動
    dragMove(t.clientX, t.clientY);
  }, { passive: false });
  jpBox.addEventListener('touchend', function (e) { if (drag) { if (drag.active || !drag.moved) e.preventDefault(); dragEnd(); } });
  jpBox.addEventListener('touchcancel', function () { if (drag) { clearTimeout(drag.timer); drag = null; markLoop(); } });
  jpBox.addEventListener('contextmenu', function (e) { if (drag) e.preventDefault(); });

  // ---------- 影片早晚微調 ----------
  function offsetLabel(o) {
    if (Math.abs(o) < 0.05) return '影片對齊';
    return (o > 0 ? '影片晚 ' : '影片早 ') + Math.abs(o).toFixed(1) + ' 秒';
  }
  function updateOffsetUI() {
    $('offsetBox').hidden = !state.video;
    $('offsetVal').textContent = offsetLabel(state.offset);
  }
  function setOffset(o) {
    o = Math.round(Math.max(-30, Math.min(30, o)) * 10) / 10;
    const was = currentBeat();
    state.offset = o; updateOffsetUI(); lastPanel = ''; lastIdx = -2; jpForceScroll = true;
    const k = offsetKey();
    if (k) { try { if (o) localStorage.setItem(k, String(o)); else localStorage.removeItem(k); } catch (e) { /* ignore */ } }
    return was;
  }
  document.querySelectorAll('#offsetBox [data-off]').forEach(function (b) {
    b.addEventListener('click', function () { setOffset(state.offset + parseFloat(b.dataset.off)); });
  });
  $('offsetVal').onclick = function () { setOffset(0); toast('早晚微調歸零'); };

  // ---------- 簡譜／落鍵切換 ----------
  function setMode(m) {
    state.mode = m;
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('on', t.dataset.mode === m); });
    $('jianpu').hidden = m !== 'jianpu'; $('canvasWrap').hidden = m !== 'roll';
    $('viewPlay').classList.toggle('mode-roll', m === 'roll');
    requestAnimationFrame(function () { resize(); jpForceScroll = true; });
    try { localStorage.setItem('piano.mode', m); } catch (e) { /* ignore */ }
  }
  document.querySelectorAll('.tab').forEach(function (t) { t.addEventListener('click', function () { setMode(t.dataset.mode); }); });

  // ---------- 影片（pCloud） ----------
  let videosLoaded = false, videoList = [];
  async function loadVideos() {
    const st = $('videoStatus'); const ul = $('videoList');
    st.textContent = '正在向 pCloud 讀取清單…'; ul.innerHTML = '';
    try {
      videoList = await PCloud.listVideos(CFG.pcloudCode);
      videosLoaded = true;
      if (!videoList.length) { st.textContent = '資料夾裡還沒有影片。把影片放進 pCloud 資料夾後，按「重新讀取清單」。'; return; }
      st.textContent = '共 ' + videoList.length + ' 支影片（' + PCloud.host() + '）';
      videoList.forEach(function (v) {
        const li = document.createElement('li'); li.dataset.fileid = v.fileid;
        const info = document.createElement('div');
        info.innerHTML = '<div></div><small class="muted"></small>';
        info.firstChild.textContent = v.path; info.lastChild.textContent = PCloud.fmtSize(v.size);
        const btn = document.createElement('button'); btn.className = 'btn'; btn.textContent = '選這支';
        btn.onclick = function () { selectVideo(v); };
        li.appendChild(info); li.appendChild(btn); ul.appendChild(li);
      });
      markVideoList();
    } catch (e) {
      st.textContent = '讀取失敗：' + e.message;
      toast('影片清單讀取失敗', 3000);
    }
  }
  function markVideoList() {
    document.querySelectorAll('#videoList li').forEach(function (li) {
      li.classList.toggle('cur', !!state.video && String(state.video.fileid) === li.dataset.fileid);
    });
  }
  async function selectVideo(v) {
    toast('向 pCloud 取得播放連結…');
    try {
      const url = await PCloud.getLink(CFG.pcloudCode, v.fileid);
      if (!state.video) pause(); // 停掉合成鋼琴
      state.playing = false; setPlayBtn(false);
      state.video = { fileid: v.fileid, name: v.name };
      vid.src = url; vid.hidden = false; vid.playbackRate = state.speed;
      $('videoEmpty').hidden = true; $('btnCloseVideo').hidden = false;
      loadSync(); refreshWho(); markVideoList(); showView('play');
      lastIdx = -2; lastPanel = ''; jpForceScroll = true;
      toast(state.sync ? '已載入影片，這首曲子對過拍了，按 ▶ 播放' : '已載入影片。簡譜先用原速對齊，要更準請按 ⋮ → 對拍', 4200);
      if (/\.(mov|mkv)$/i.test(v.name)) setTimeout(function () { toast('這個格式有些瀏覽器不能播，建議轉成 MP4', 4000); }, 4400);
    } catch (e) { toast('取得影片連結失敗：' + e.message, 4000); }
  }
  function closeVideo() {
    cancelTap();
    vid.pause(); vid.removeAttribute('src'); try { vid.load(); } catch (e) { /* ignore */ }
    vid.hidden = true; state.video = null; state.sync = null; state.offset = 0; updateOffsetUI();
    state.playing = false; state.posBeat = 0; setPlayBtn(false);
    $('videoEmpty').hidden = false; $('btnCloseVideo').hidden = true;
    updateSyncTag(); refreshWho(); markVideoList();
    lastIdx = -2; lastPanel = ''; jpForceScroll = true;
    toast('已關掉影片，改回合成鋼琴');
  }
  vid.addEventListener('play', function () { if (state.video) { state.playing = true; setPlayBtn(true); } });
  vid.addEventListener('pause', function () { if (state.video) { state.playing = false; setPlayBtn(false); } });
  vid.addEventListener('ended', function () {
    if (!state.video) return;
    state.playing = false; setPlayBtn(false);
    if (state.tapping) finishTap(); else toast('影片播完了');
  });
  vid.addEventListener('error', function () {
    if (state.video) toast('這支影片播不了：連結可能過期，請重新選一次；或檔案不是 MP4（H.264）', 5000);
  });
  $('btnCloseVideo').onclick = closeVideo;
  $('btnReloadVideos').onclick = function () { videosLoaded = false; loadVideos(); };

  // ---------- 對拍 ----------
  const syncKey = () => (state.video && state.song) ? 'p2.sync:' + state.song.id + ':' + state.video.name : null;
  const offsetKey = () => (state.video && state.song) ? 'p2.offset:' + state.song.id + ':' + state.video.name : null;
  function loadSync() {
    state.sync = null;
    const k = syncKey();
    if (k) {
      try {
        const a = JSON.parse(localStorage.getItem(k) || 'null');
        if (Array.isArray(a) && a.length >= 2) state.sync = a;
      } catch (e) { /* ignore */ }
    }
    state.offset = 0;
    const ok = offsetKey();
    if (ok) { try { const o = parseFloat(localStorage.getItem(ok)); if (isFinite(o)) state.offset = o; } catch (e) { /* ignore */ } }
    updateOffsetUI();
    updateSyncTag();
  }
  function updateSyncTag() {
    const t = $('syncTag');
    if (!state.video) { t.textContent = '合成鋼琴'; t.className = 'sync-tag'; }
    else if (state.sync) { t.textContent = '影片・已對拍 ' + state.sync.length + ' 小節'; t.className = 'sync-tag ok'; }
    else { t.textContent = '影片・原速對齊（未對拍）'; t.className = 'sync-tag'; }
  }
  function tapText() {
    const n = state.taps.length;
    $('btnTap').textContent = n === 0 ? '第 1 小節開始時按這裡（空白鍵也行）'
      : '已記 ' + n + ' / ' + state.nBars + ' 小節｜第 ' + (n + 1) + ' 小節開始時按';
  }
  function startTap() {
    $('kebabMenu').hidden = true;
    if (!state.video) { toast('先從 ☰ → 選演奏影片，挑一支 pCloud 影片', 3500); return; }
    clearLoop(true); // 對拍要從頭播，先取消循環
    state.tapping = true; state.taps = [];
    $('tapBar').hidden = false; tapText();
    vid.currentTime = 0; vid.play().catch(function () {});
    toast('影片從頭播，每到一小節開始就按一下', 3500);
  }
  function tap() {
    if (!state.tapping) return;
    const t = +vidT().toFixed(3);
    const last = state.taps[state.taps.length - 1];
    if (last !== undefined && t - last < 0.15) return; // 防連點
    state.taps.push(t); tapText();
    if (state.taps.length >= state.nBars) finishTap();
  }
  function finishTap() {
    if (!state.tapping) return;
    if (state.taps.length < 2) { toast('至少要按兩個小節才能對拍', 3000); return; }
    state.tapping = false; $('tapBar').hidden = true;
    const k = syncKey();
    try { localStorage.setItem(k, JSON.stringify(state.taps)); } catch (e) { toast('存不進這台裝置的瀏覽器', 3000); }
    state.sync = state.taps.slice(); updateSyncTag();
    lastIdx = -2; lastPanel = ''; jpForceScroll = true;
    toast('對拍完成：記了 ' + state.taps.length + ' 小節，簡譜會跟著影片走', 4000);
  }
  function cancelTap() {
    if (!state.tapping) return;
    state.tapping = false; state.taps = []; $('tapBar').hidden = true;
    toast('已取消對拍，原本的對拍資料沒變');
  }
  $('btnTap').onclick = tap;
  $('btnTapDone').onclick = finishTap;
  $('btnTapCancel').onclick = cancelTap;
  $('optTap').onclick = startTap;
  $('optClearTap').onclick = function () {
    $('kebabMenu').hidden = true;
    if (!state.video || !state.sync) { toast('這支影片和這首曲子還沒對拍'); return; }
    confirmModal('清除對拍？', '〈' + state.song.title + '〉配「' + state.video.name + '」的每小節時間會刪掉，要重按一次才會再對準。', function () {
      try { localStorage.removeItem(syncKey()); } catch (e) { /* ignore */ }
      state.sync = null; updateSyncTag(); lastPanel = ''; toast('已清除對拍');
    });
  };

  // ---------- 元件：Modal（只用在刪除確認） ----------
  let modalYes = null;
  function confirmModal(title, text, onYes) {
    $('modalTitle').textContent = title; $('modalText').textContent = text; modalYes = onYes; $('modal').hidden = false;
  }
  $('modalNo').onclick = function () { $('modal').hidden = true; modalYes = null; };
  $('modalYes').onclick = function () { $('modal').hidden = true; if (modalYes) modalYes(); modalYes = null; };
  $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) $('modalNo').click(); });

  // ---------- 元件：Toast ----------
  let toastTimer = null;
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 2600);
  }

  // ---------- 元件：Tooltip ----------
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
    if (el) { e.stopPropagation(); e.preventDefault(); if (tip.hidden) showTip(el); else hideTip(); return; }
    hideTip();
  }, true);

  // ---------- 元件：漢堡選單 ----------
  function openDrawer(open) {
    $('drawer').classList.toggle('open', open); $('drawer').setAttribute('aria-hidden', String(!open));
    $('scrim').hidden = !open;
  }
  $('btnMenu').onclick = function () { openDrawer(true); };
  $('scrim').onclick = function () { openDrawer(false); };

  // ---------- 元件：三點選單 ----------
  $('btnKebab').onclick = function (e) {
    e.stopPropagation();
    $('optTap').classList.toggle('off', !state.video); $('optClearTap').classList.toggle('off', !(state.video && state.sync));
    $('kebabMenu').hidden = !$('kebabMenu').hidden;
  };
  document.addEventListener('click', function (e) { if (!e.target.closest('#kebabMenu') && !e.target.closest('#btnKebab')) $('kebabMenu').hidden = true; });
  $('optLabel').onclick = function () {
    state.labelMode = (state.labelMode + 1) % 4; $('optLabelVal').textContent = LABEL_NAMES[state.labelMode];
    refreshJpLabels(); lastPanel = '';
    toast('音名顯示：' + LABEL_NAMES[state.labelMode]);
  };
  $('optLeft').onclick = function () {
    state.leftOn = !state.leftOn; $('optLeftVal').textContent = state.leftOn ? '開' : '關';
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
    if (v !== 'play') { cancelTap(); pause(); }
    openDrawer(false);
    if (v === 'videos' && !videosLoaded) loadVideos();
    if (v === 'play') requestAnimationFrame(function () { resize(); jpForceScroll = true; });
  }
  document.querySelectorAll('[data-view]').forEach(function (b) { b.addEventListener('click', function () { showView(b.dataset.view); }); });

  // ---------- 控制列 ----------
  $('btnPlay').onclick = function () { state.playing ? pause() : play(); };
  $('seek').addEventListener('input', function () { seekTo(parseFloat(this.value)); });
  $('speed').addEventListener('input', function () { setSpeed(parseFloat(this.value)); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { clearLoop(); return; }
    if (e.code !== 'Space' || $('viewPlay').hidden) return;
    if (state.tapping) { e.preventDefault(); tap(); return; }
    if (e.target.tagName === 'INPUT') return;
    e.preventDefault(); $('btnPlay').click();
  });
  canvas.addEventListener('click', function () { $('btnPlay').click(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden && !state.tapping) pause(); });

  // ---------- 初始化 ----------
  function init() {
    $('verTag').textContent = VERSION;
    $('optLabelVal').textContent = LABEL_NAMES[state.labelMode];
    const sl = $('songList');
    SongLib.songs.forEach(function (s) {
      const b = document.createElement('button'); b.className = 'drawer-item'; b.dataset.id = s.id;
      b.innerHTML = '🎵 <span></span><small></small>';
      b.querySelector('span').textContent = s.title; b.querySelector('small').textContent = s.composer;
      b.onclick = function () { showView('play'); loadSong(s); toast('已載入〈' + s.title + '〉'); };
      sl.appendChild(b);
    });
    let saved = null, mode = 'jianpu';
    try { saved = localStorage.getItem('piano.song'); mode = localStorage.getItem('piano.mode') || 'jianpu'; } catch (e) { /* ignore */ }
    const first = SongLib.songs.find(function (s) { return s.id === saved; }) || SongLib.songs[0];
    document.body.classList.toggle('mobile', isMobile());
    loadSong(first);
    setMode(mode === 'roll' ? 'roll' : 'jianpu');
    updateSyncTag();
    window.addEventListener('resize', function () { document.body.classList.toggle('mobile', isMobile()); resize(); jpForceScroll = true; });
    requestAnimationFrame(frame);
    if (/iPhone|iPad|iPod/.test(navigator.userAgent)) setTimeout(function () { toast('iPhone 沒聲音時，請先關掉側邊靜音鍵', 4000); }, 800);
  }
  init();

  // 給自動測試用
  window.__p2 = { state: state, setLoop: setLoop, clearLoop: clearLoop, setOffset: setOffset, tapNote: tapNote, currentBeat: currentBeat, timeToBeat: timeToBeat, beatToTime: beatToTime, findIdx: findIdx, selectVideo: selectVideo, tap: tap, finishTap: finishTap, startTap: startTap };
})();
