# 琴譜變演奏 v0.1

把樂譜變成有聲音、有落鍵畫面的鋼琴演奏。純前端，放 GitHub Pages 就能用。

## 檔案
- `index.html` 主頁（演奏、我的影片、說明）
- `style.css` 版面（手機底部面板／電腦右側欄）
- `app.js` 播放、即時合成聲音、落鍵畫面、六個介面元件
- `songs.js` 內建曲庫（公有領域：快樂頌、小星星、瑪莉有隻小綿羊）
- `pcloud.js` 讀取 pCloud 公開資料夾的影片
- `config.js` 設定（pCloud 分享碼、版本）
- `pcloud-test.html` pCloud 影片測試頁

## 新增曲子
在 `songs.js` 的 `SONGS` 加一筆。寫法：`E4:1` 是 E4 一拍，`R:1` 是休止一拍，`C3+G3:4` 是兩個音一起按四拍，`|` 只是小節線方便閱讀。

## 影片
影片放 pCloud 公開資料夾，網站只存分享碼。播放時才向 pCloud 要臨時連結（會過期，所以不存）。建議 MP4（H.264）格式，iPhone 和電腦都能播。

## v0.2 測試版（`v2/` 資料夾）
新版面：左上影片、右側即時資訊、底部簡譜跟著亮，可切換鋼琴落鍵；影片對拍（每小節按一下，存在瀏覽器）。共用根目錄的 `config.js`、`songs.js`、`pcloud.js`。網址：`/score-to-piano/v2/`。首頁（v0.1）不受影響。

## 匯入樂譜（v2 測試版）
`v2/musicxml.js` 是自己寫的 MusicXML 解析程式，讀 .musicxml／.xml 和壓縮的 .mxl（用瀏覽器內建的 DecompressionStream 解壓）。匯入的曲子存在瀏覽器 localStorage 的 `p2.imported`，不會上傳。沒支援：D.C.／D.S.／Coda 跳段、中途換速度（只用第一個速度）、裝飾音、打擊樂、第 2 段以後的歌詞、力度和踏板。
