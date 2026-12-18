// 內建曲庫（皆為公有領域曲目，旋律由本站自行編寫輸入）
// 寫法：音名+八度:拍數，例如 E4:1 = E4 一拍；R:1 = 休止一拍；多個音同時用 + 連接，例如 C3+G3:4
(function () {
  const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  function toMidi(tok) {
    const m = /^([A-G])(#|b)?(-?\d)$/.exec(tok);
    if (!m) throw new Error('看不懂的音名：' + tok);
    let v = NAMES[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
    return (parseInt(m[3], 10) + 1) * 12 + v;
  }
  function parse(text, hand) {
    const notes = [];
    let beat = 0;
    text.trim().split(/\s+/).forEach(function (item) {
      if (item === '|') return;
      const parts = item.split(':');
      const dur = parseFloat(parts[1] || '1');
      if (parts[0] !== 'R') {
        parts[0].split('+').forEach(function (p) {
          notes.push({ m: toMidi(p), s: beat, d: dur, h: hand });
        });
      }
      beat += dur;
    });
    return { notes: notes, beats: beat };
  }
  function build(meta) {
    const r = parse(meta.right, 'R');
    const l = meta.left ? parse(meta.left, 'L') : { notes: [], beats: 0 };
    const notes = r.notes.concat(l.notes).sort(function (a, b) { return a.s - b.s || a.m - b.m; });
    return Object.assign({}, meta, { notes: notes, totalBeats: Math.max(r.beats, l.beats) });
  }

  const SONGS = [
    {
      id: 'ode-to-joy', title: '快樂頌', composer: '貝多芬（第九號交響曲）', bpm: 100, meter: '4/4', key: 'C 大調',
      right:
        'E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | E4:1.5 D4:0.5 D4:2 |' +
        ' E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4:1.5 C4:0.5 C4:2 |' +
        ' D4 D4 E4 C4 | D4 E4:0.5 F4:0.5 E4 C4 | D4 E4:0.5 F4:0.5 E4 D4 | C4 D4 G3:2 |' +
        ' E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4:1.5 C4:0.5 C4:2',
      left:
        'C3:4 | G2:4 | C3:4 | G2:4 |' +
        ' C3:4 | G2:4 | C3:4 | G2:2 C3:2 |' +
        ' G2:4 | G2:2 C3:2 | G2:2 C3:2 | C3:2 G2:2 |' +
        ' C3:4 | G2:4 | C3:4 | G2:2 C3:2'
    },
    {
      id: 'twinkle', title: '小星星', composer: '法國民謠（莫札特變奏曲主題）', bpm: 96, meter: '4/4', key: 'C 大調',
      right:
        'C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2 |' +
        ' G4 G4 F4 F4 | E4 E4 D4:2 | G4 G4 F4 F4 | E4 E4 D4:2 |' +
        ' C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2',
      left:
        'C3:4 | F3:2 C3:2 | F3:2 C3:2 | G2:2 C3:2 |' +
        ' C3:2 G2:2 | C3:2 G2:2 | C3:2 G2:2 | C3:2 G2:2 |' +
        ' C3:4 | F3:2 C3:2 | F3:2 C3:2 | G2:2 C3:2'
    },
    {
      id: 'mary-lamb', title: '瑪莉有隻小綿羊', composer: '美國童謠', bpm: 108, meter: '4/4', key: 'C 大調',
      right:
        'E4 D4 C4 D4 | E4 E4 E4:2 | D4 D4 D4:2 | E4 G4 G4:2 |' +
        ' E4 D4 C4 D4 | E4 E4 E4 E4 | D4 D4 E4 D4 | C4:4',
      left:
        'C3:4 | C3:4 | G2:4 | C3:4 |' +
        ' C3:4 | C3:4 | G2:4 | C3:4'
    }
  ];

  window.SongLib = { songs: SONGS.map(build), parse: parse, toMidi: toMidi };
})();
