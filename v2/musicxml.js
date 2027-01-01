// MusicXML 匯入（自行撰寫的解析程式）：支援 .musicxml / .xml（未壓縮）與 .mxl（壓縮）
// 產出和內建曲一樣格式的曲子：notes[{m,s,d,h,ly}]、以四分音符為一拍，另附 bars / keys 與 warnings
(function () {
  'use strict';
  const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const MAJ_SHARP = ['C', 'G', 'D', 'A', 'E', 'B', '升F', '升C'];
  const MAJ_FLAT = ['C', 'F', '降B', '降E', '降A', '降D', '降G', '降C'];
  const MIN_SHARP = ['A', 'E', 'B', '升F', '升C', '升G', '升D', '升A'];
  const MIN_FLAT = ['A', 'D', 'G', 'C', 'F', '降B', '降E', '降A'];
  const UNIT = { breve: 8, whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125 };
  const EPS = 1e-6;

  function keyInfo(fifths, mode) {
    fifths = Math.max(-7, Math.min(7, fifths | 0));
    const tonic = (((fifths * 7) % 12) + 12) % 12; // 簡譜的 1：大調主音（小調用關係大調的 Do）
    const major = fifths >= 0 ? MAJ_SHARP[fifths] : MAJ_FLAT[-fifths];
    const minor = fifths >= 0 ? MIN_SHARP[fifths] : MIN_FLAT[-fifths];
    const isMinor = mode === 'minor';
    return {
      fifths: fifths, tonic: tonic, minor: isMinor,
      name: isMinor ? minor + ' 小調' : major + ' 大調',
      label: '1 = ' + major + (isMinor ? '（' + minor.replace('降', '♭').replace('升', '♯') + 'm）' : '')
    };
  }

  // ---------- .mxl：讀 zip ----------
  async function unzip(buf) {
    const dv = new DataView(buf); let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('這不是有效的 .mxl 壓縮檔');
    const n = dv.getUint16(eocd + 10, true); let off = dv.getUint32(eocd + 16, true);
    const files = {}; const dec = new TextDecoder('utf-8');
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true), csize = dv.getUint32(off + 20, true);
      const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
      const lho = dv.getUint32(off + 42, true);
      const name = dec.decode(new Uint8Array(buf, off + 46, nlen));
      files[name] = { method: method, csize: csize, lho: lho };
      off += 46 + nlen + elen + clen;
    }
    async function read(name) {
      const f = files[name]; if (!f) return null;
      const nl = dv.getUint16(f.lho + 26, true), el = dv.getUint16(f.lho + 28, true);
      const data = new Uint8Array(buf, f.lho + 30 + nl + el, f.csize);
      if (f.method === 0) return bytesToText(data);
      if (f.method === 8) {
        if (typeof DecompressionStream === 'undefined') throw new Error('這個瀏覽器解不開 .mxl，請在做譜軟體改匯出未壓縮的 .musicxml');
        const ds = new DecompressionStream('deflate-raw');
        const out = await new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer();
        return bytesToText(new Uint8Array(out));
      }
      throw new Error('.mxl 用了不支援的壓縮方式');
    }
    return { names: Object.keys(files), read: read };
  }
  function bytesToText(u8) {
    if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8);
    if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8);
    return new TextDecoder('utf-8').decode(u8);
  }
  async function bufferToXml(buf, fileName) {
    const u8 = new Uint8Array(buf);
    if (u8[0] === 0x50 && u8[1] === 0x4B) { // PK = zip
      const z = await unzip(buf);
      let root = null;
      const c = await z.read('META-INF/container.xml');
      if (c) { const m = /full-path\s*=\s*"([^"]+)"/.exec(c); if (m) root = m[1]; }
      if (!root || z.names.indexOf(root) < 0) root = z.names.find(function (n) { return /\.(musicxml|xml)$/i.test(n) && !/^(META-INF|__MACOSX)\//i.test(n); });
      if (!root) throw new Error('.mxl 裡找不到樂譜檔');
      return await z.read(root);
    }
    return bytesToText(u8);
  }

  // ---------- 解析 ----------
  function parse(xml, fileName) {
    const W = []; const warn = function (t) { if (W.indexOf(t) < 0) W.push(t); };
    const doc = new DOMParser().parseFromString(xml.replace(/^\uFEFF/, ''), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('檔案內容不是正確的 MusicXML（XML 格式有錯）');
    const root = doc.documentElement;
    if (root.nodeName === 'score-timewise') throw new Error('這是 timewise 格式，請在做譜軟體改匯出一般的 MusicXML（partwise）');
    if (root.nodeName !== 'score-partwise') throw new Error('檔案裡找不到 MusicXML 樂譜');
    const kids = function (el, name) { return el ? Array.prototype.filter.call(el.children, function (c) { return c.nodeName === name; }) : []; };
    const kid = function (el, name) { return kids(el, name)[0] || null; };
    const txt = function (el, name) { const k = kid(el, name); return k ? k.textContent.trim() : ''; };

    // 曲名、作者
    let title = txt(kid(root, 'work'), 'work-title') || txt(root, 'movement-title');
    if (!title) {
      const cw = Array.prototype.map.call(root.getElementsByTagName('credit-words'), function (e) { return e.textContent.trim(); }).filter(Boolean);
      title = cw[0] || '';
    }
    if (!title) title = (fileName || '匯入的樂譜').replace(/\.[^.]+$/, '');
    const ident = kid(root, 'identification');
    const creators = kids(ident, 'creator');
    const creatorOf = function (type) { const c = creators.find(function (e) { return e.getAttribute('type') === type; }); return c ? c.textContent.trim() : ''; };
    const composer = creatorOf('composer') || (creators[0] && !creators[0].getAttribute('type') ? creators[0].textContent.trim() : '');
    const lyricist = creatorOf('lyricist') || creatorOf('poet');

    const partNames = {};
    kids(kid(root, 'part-list'), 'score-part').forEach(function (sp) { partNames[sp.getAttribute('id')] = txt(sp, 'part-name') || sp.getAttribute('id'); });
    const partEls = kids(root, 'part');
    if (!partEls.length) throw new Error('樂譜裡沒有聲部');

    // 各聲部逐小節讀出事件；第一個聲部同時讀出小節結構（拍號、調號、反覆）
    const S = []; const tempos = [];
    const parts = partEls.map(function (pe, pi) {
      const pid = pe.getAttribute('id');
      let div = 1, transpose = 0, pitched = 0, unpitched = 0, graces = 0, lyricCount = 0, verses = 1;
      let beats = 4, beatType = 4, fifths = 0, mode = 'major';
      const measures = kids(pe, 'measure').map(function (me, mi) {
        let cur = 0, maxc = 0, prevStart = 0; const ev = []; const info = S[mi] || (S[mi] = { number: me.getAttribute('number') || String(mi + 1) });
        if (pi === 0) info.implicit = me.getAttribute('implicit') === 'yes';
        Array.prototype.forEach.call(me.children, function (c) {
          const nn = c.nodeName;
          if (nn === 'attributes') {
            const d = parseFloat(txt(c, 'divisions')); if (d > 0) div = d;
            const t = kid(c, 'time');
            if (t) {
              const b = txt(t, 'beats'), bt = parseFloat(txt(t, 'beat-type'));
              if (/^\d+$/.test(b) && bt > 0) { beats = parseInt(b, 10); beatType = bt; }
              else if (b) warn('有複合拍號（例如 3+2/8），小節長度照實際音符計算');
              if (pi === 0 && cur < EPS) info.time = { beats: beats, beatType: beatType };
            }
            const k = kid(c, 'key');
            if (k && txt(k, 'fifths') !== '') {
              fifths = parseInt(txt(k, 'fifths'), 10) || 0; mode = txt(k, 'mode') || 'major';
              if (pi === 0) { if (cur < EPS) info.key = { fifths: fifths, mode: mode }; else { info.key = info.key || { fifths: fifths, mode: mode }; warn('有小節中途換調，網站從那一小節開頭開始換'); } }
            }
            const tr = kid(c, 'transpose');
            if (tr) transpose = (parseInt(txt(tr, 'chromatic'), 10) || 0) + 12 * (parseInt(txt(tr, 'octave-change'), 10) || 0);
          } else if (nn === 'note') {
            if (kid(c, 'grace')) { graces++; return; }
            if (kid(c, 'cue')) return;
            const dur = (parseFloat(txt(c, 'duration')) || 0) / div;
            const isChord = !!kid(c, 'chord');
            const start = isChord ? prevStart : cur;
            const p = kid(c, 'pitch');
            if (p) {
              const midi = (parseInt(txt(p, 'octave'), 10) + 1) * 12 + STEP[txt(p, 'step')] + Math.round(parseFloat(txt(p, 'alter')) || 0) + transpose;
              const ties = kids(c, 'tie').map(function (t) { return t.getAttribute('type'); });
              const nt = kid(c, 'notations');
              kids(nt, 'tied').forEach(function (t) { ties.push(t.getAttribute('type')); });
              let ly = '';
              const lys = kids(c, 'lyric');
              if (lys.length) {
                const l1 = lys.find(function (l) { return (l.getAttribute('number') || '1') === '1'; }) || lys[0];
                ly = kids(l1, 'text').map(function (t) { return t.textContent; }).join('');
                const syl = txt(l1, 'syllabic');
                if (ly && (syl === 'begin' || syl === 'middle')) ly += '-';
                if (ly) lyricCount++;
                verses = Math.max(verses, lys.length);
              }
              if (isFinite(midi)) {
                ev.push({ o: start, d: dur, m: midi, staff: txt(c, 'staff') || '1', voice: txt(c, 'voice') || '1',
                  tStart: ties.indexOf('start') >= 0, tStop: ties.indexOf('stop') >= 0, ly: ly });
                pitched++;
              }
            } else if (kid(c, 'unpitched')) unpitched++;
            if (!isChord) { prevStart = cur; cur += dur; }
            maxc = Math.max(maxc, cur, start + dur);
          } else if (nn === 'backup') { cur -= (parseFloat(txt(c, 'duration')) || 0) / div; if (cur < 0) cur = 0; }
          else if (nn === 'forward') { cur += (parseFloat(txt(c, 'duration')) || 0) / div; maxc = Math.max(maxc, cur); }
          else if (nn === 'direction' || nn === 'sound') {
            const snd = nn === 'sound' ? c : kid(c, 'sound');
            if (snd && snd.getAttribute('tempo')) tempos.push({ mi: mi, o: cur, bpm: parseFloat(snd.getAttribute('tempo')), pi: pi });
            if (nn === 'direction') {
              kids(c, 'direction-type').forEach(function (dt) {
                const mt = kid(dt, 'metronome');
                if (mt && txt(mt, 'per-minute')) {
                  let u = UNIT[txt(mt, 'beat-unit')] || 1; if (kid(mt, 'beat-unit-dot')) u *= 1.5;
                  const pm = parseFloat(txt(mt, 'per-minute'));
                  if (pm > 0) tempos.push({ mi: mi, o: cur, bpm: pm * u, pi: pi, metro: true });
                }
                if (kid(dt, 'segno') || kid(dt, 'coda')) warn('有 D.S.／Coda（反覆跳段記號），網站沒有照跳，照譜面順序播');
              });
            }
            if (snd && (snd.getAttribute('dacapo') || snd.getAttribute('dalsegno') || snd.getAttribute('tocoda') || snd.getAttribute('fine')))
              warn('有 D.C.／D.S.／Fine（反覆跳段記號），網站沒有照跳，照譜面順序播');
          } else if (nn === 'barline' && pi === 0) {
            const rp = kid(c, 'repeat'), en = kid(c, 'ending');
            if (rp && rp.getAttribute('direction') === 'forward') info.repF = true;
            if (rp && rp.getAttribute('direction') === 'backward') { info.repB = true; info.times = parseInt(rp.getAttribute('times'), 10) || 2; }
            if (en) {
              const nums = (en.getAttribute('number') || '1').split(/[,\s]+/).map(function (x) { return parseInt(x, 10); }).filter(function (x) { return x > 0; });
              const ty = en.getAttribute('type');
              if (ty === 'start') info.endStart = nums; else info.endStop = nums;
            }
          }
        });
        if (pi === 0) { info.beats = beats; info.beatType = beatType; info.fifths = fifths; info.mode = mode; }
        return { ev: ev, len: maxc };
      });
      if (graces) warn('有 ' + graces + ' 個裝飾音（小音符），網站沒有播');
      if (unpitched && !pitched) warn('「' + (partNames[pid] || pid) + '」是打擊樂聲部，沒有音高，網站沒有播');
      else if (unpitched) warn('有 ' + unpitched + ' 個打擊樂音符沒有音高，網站沒有播');
      if (verses > 1) warn('歌詞有 ' + verses + ' 段，網站只顯示第 1 段');
      return { id: pid, name: partNames[pid] || pid, measures: measures, lyricCount: lyricCount, pitched: pitched };
    });

    // 小節長度：以各聲部實際長度和拍號決定（弱起小節照實際長度）
    const M = S.length;
    S.forEach(function (info, mi) {
      const nominal = info.beats * 4 / info.beatType;
      let ext = 0; parts.forEach(function (p) { if (p.measures[mi]) ext = Math.max(ext, p.measures[mi].len); });
      let len;
      if (ext < EPS) len = nominal;
      else if (ext < nominal - EPS && (info.implicit || mi === 0 || mi === M - 1)) len = ext;
      else len = Math.max(ext, nominal);
      info.len = len;
    });
    // 反覆房的範圍
    let curEnd = null;
    S.forEach(function (info) {
      if (info.endStart) curEnd = info.endStart;
      if (curEnd) info.ending = curEnd;
      if (info.endStop) { if (!info.ending) info.ending = info.endStop; curEnd = null; }
    });
    // 展開反覆：回到最近的反覆起點；反覆房照第幾遍選
    const order = []; let i = 0, startRep = 0, pass = 1, jumped = false; const taken = {};
    while (i < M && order.length < M * 10) {
      const m = S[i];
      if (m.repF && !jumped) { startRep = i; pass = 1; }
      jumped = false;
      if (m.ending && m.ending.indexOf(pass) < 0) { i++; continue; }
      order.push({ mi: i, pass: pass });
      if (m.repB) {
        const t = taken[i] || 0;
        if (t < (m.times || 2) - 1) { taken[i] = t + 1; pass = t + 2; i = startRep; jumped = true; continue; }
        taken[i] = 0; pass = 1; startRep = i + 1;
      } else if (m.endStop && m.ending) { pass = 1; startRep = i + 1; }
      i++;
    }
    const hasRepeat = S.some(function (m) { return m.repB; });

    // 旋律：有歌詞的聲部優先，否則第一個有音的聲部；取第一行譜、最常出現的聲部號
    let mp = parts.reduce(function (best, p) { return p.lyricCount > best.lyricCount ? p : best; }, parts[0]);
    if (!mp.pitched) mp = parts.find(function (p) { return p.pitched; }) || mp;
    const vc = {}; let melStaff = null;
    mp.measures.forEach(function (ms) { ms.ev.forEach(function (e) { if (melStaff === null || +e.staff < +melStaff) melStaff = e.staff; }); });
    mp.measures.forEach(function (ms) { ms.ev.forEach(function (e) { if (e.staff === melStaff) vc[e.voice] = (vc[e.voice] || 0) + 1; }); });
    const melVoice = Object.keys(vc).sort(function (a, b) { return vc[b] - vc[a] || a - b; })[0];

    // 依播放順序排出音符，接上連結線
    const notes = [], bars = [], keys = [];
    let s0 = 0, lastKey = null;
    const open = {};
    order.forEach(function (o, idx) {
      const info = S[o.mi];
      const kf = info.key ? info.key : (idx === 0 ? { fifths: info.fifths, mode: info.mode } : null);
      if (kf && (!lastKey || lastKey.fifths !== kf.fifths || lastKey.mode !== kf.mode)) {
        const ki = keyInfo(kf.fifths, kf.mode); ki.s = s0; keys.push(ki); lastKey = kf;
      }
      bars.push({ s: s0, len: info.len, beats: info.beats, beatLen: 4 / info.beatType, meter: info.beats + '/' + info.beatType,
        num: info.number + (o.pass > 1 ? '′' : '') });
      parts.forEach(function (p, pi) {
        const ms = p.measures[o.mi]; if (!ms) return;
        ms.ev.forEach(function (e) {
          const isMel = p === mp && e.staff === melStaff && e.voice === melVoice;
          const key = pi + '|' + e.staff + '|' + e.voice + '|' + e.m;
          const st = s0 + e.o;
          if (e.tStop && open[key] && Math.abs(open[key].s + open[key].d - st) < 0.02) {
            open[key].d += e.d;
            if (!e.tStart) delete open[key];
            return;
          }
          const n = { m: e.m, s: st, d: e.d, h: isMel ? 'R' : 'L' };
          if (isMel && e.ly) n.ly = e.ly;
          notes.push(n);
          if (e.tStart) open[key] = n; else delete open[key];
        });
      });
      s0 += info.len;
    });
    if (!notes.length) throw new Error('樂譜裡找不到可以播放的音符');
    notes.sort(function (a, b) { return a.s - b.s || a.m - b.m; });
    if (!keys.length) { const k = keyInfo(0, 'major'); k.s = 0; keys.push(k); }

    // 速度
    tempos.sort(function (a, b) { return a.mi - b.mi || a.o - b.o || (a.metro ? 1 : 0) - (b.metro ? 1 : 0); });
    let bpm = tempos.length ? tempos[0].bpm : 0;
    if (!(bpm > 0)) { bpm = 90; warn('樂譜沒有寫速度，先用每分鐘 90 拍（四分音符）'); }
    const distinct = tempos.map(function (t) { return Math.round(t.bpm); }).filter(function (v, k, a) { return a.indexOf(v) === k; });
    if (distinct.length > 1) warn('樂譜中途有換速度，網站只用一開始的每分鐘 ' + Math.round(bpm) + ' 拍；要跟影片走可以用對拍');
    const meters = bars.map(function (b) { return b.meter; }).filter(function (v, k, a) { return a.indexOf(v) === k; });
    if (meters.length > 1) warn('樂譜中途有換拍號（' + meters.join('、') + '），網站照每小節的拍號顯示');
    if (keys.length > 1) warn('樂譜中途有換調（' + keys.map(function (k) { return k.name; }).join(' → ') + '），簡譜的 1 會跟著換');

    const totalBeats = s0;
    const rCount = notes.filter(function (n) { return n.h === 'R'; }).length;
    const others = parts.filter(function (p) { return p.pitched && p !== mp; }).map(function (p) { return p.name; });
    const melName = mp.name + (mp.measures.some(function (ms) { return ms.ev.some(function (e) { return e.staff !== melStaff; }); }) ? '（上面那行譜）' : '');
    let intro = '從「' + (fileName || '檔案') + '」匯入：' + bars.length + ' 小節' + (hasRepeat ? '（反覆已展開）' : '') + '、' + notes.length + ' 個音。' +
      '簡譜和綠色方塊是「' + melName + '」的旋律（' + rCount + ' 個音）' + (others.length || notes.length > rCount ? '，其餘聲部當伴奏一起播。' : '。');
    if (lyricist) intro += '作詞：' + lyricist + '。';
    if (!mp.lyricCount) intro += '檔案裡沒有歌詞。';

    let hash = 5381; for (let k = 0; k < xml.length; k += 7) hash = ((hash * 33) ^ xml.charCodeAt(k)) >>> 0;
    const k0 = keys[0];
    return {
      id: 'imp-' + hash.toString(36) + '-' + xml.length.toString(36),
      title: title, composer: composer || '（樂譜沒寫作曲者）', lyricist: lyricist,
      bpm: Math.round(bpm * 10) / 10, meter: bars[0].meter, key: k0.name,
      notes: notes, totalBeats: totalBeats, bars: bars, keys: keys,
      imported: true, fileName: fileName || '', importedAt: new Date().toISOString().slice(0, 10),
      intro: intro, warnings: W, hasLyrics: mp.lyricCount > 0
    };
  }

  async function fromFile(file) {
    if (file.size > 15 * 1024 * 1024) throw new Error('檔案超過 15 MB，太大了');
    const buf = await file.arrayBuffer();
    const xml = await bufferToXml(buf, file.name);
    return parse(xml, file.name);
  }
  async function fromBuffer(buf, name) { return parse(await bufferToXml(buf, name), name); }

  window.MusicXML = { fromFile: fromFile, fromBuffer: fromBuffer, parse: parse, keyInfo: keyInfo };
})();
