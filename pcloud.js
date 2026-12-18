// 讀取 pCloud 公開資料夾：列出影片、播放時再要臨時連結（連結會過期，所以不存）
(function () {
  const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i;
  let workingHost = null;

  async function call(method, params) {
    const cfg = window.APP_CONFIG;
    const hosts = workingHost ? [workingHost] : cfg.pcloudHosts;
    let lastErr = null;
    for (const host of hosts) {
      const url = 'https://' + host + '/' + method + '?' + new URLSearchParams(params).toString();
      try {
        const res = await fetch(url);
        const data = await res.json();
        if (data.result === 0) { workingHost = host; return data; }
        lastErr = new Error('pCloud 回傳錯誤 ' + data.result + '：' + (data.error || '未知') + '（' + host + '）');
      } catch (e) {
        lastErr = new Error('連不上 ' + host + '：' + e.message);
      }
    }
    throw lastErr;
  }

  function flatten(meta, path, out) {
    (meta.contents || []).forEach(function (item) {
      const p = path ? path + ' / ' + item.name : item.name;
      if (item.isfolder) flatten(item, p, out);
      else if ((item.contenttype || '').indexOf('video/') === 0 || VIDEO_EXT.test(item.name)) {
        out.push({ name: item.name, path: p, fileid: item.fileid, size: item.size, type: item.contenttype || '' });
      }
    });
    return out;
  }

  async function listVideos(code) {
    const data = await call('showpublink', { code: code });
    return flatten(data.metadata, '', []);
  }

  async function getLink(code, fileid) {
    const data = await call('getpublinkdownload', { code: code, fileid: fileid });
    return 'https://' + data.hosts[0] + data.path;
  }

  function fmtSize(b) {
    if (!b && b !== 0) return '';
    if (b > 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
    if (b > 1048576) return (b / 1048576).toFixed(1) + ' MB';
    return Math.round(b / 1024) + ' KB';
  }

  window.PCloud = { listVideos: listVideos, getLink: getLink, fmtSize: fmtSize, host: function () { return workingHost; } };
})();
