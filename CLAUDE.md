# CLAUDE.md — 車の加速度・加速タイム計測 Web アプリ

iPhone の Safari で「ホーム画面に追加」して使う、車の加速度（前後 G・横 G）と
加速タイム（0-100 km/h・0-400 m）を測る Web アプリ。
公開先：GitHub Pages（https://ken34tana.github.io/vehicle_move_keisoku/）。使うのは持ち主 1 人だけ。

## 持ち主について・会話のしかた
- 会話・画面の文言は **日本語**。
- 持ち主は自動車の制御・計測の技術者で、ソフトの専門家ではない。説明は平易に（ソフト用語には一言説明を添える）。
- 報告では「**動かして確かめた**」と「**確かめていない**（実機の iPhone など）」をはっきり分ける。
- 段階ごとに最後までやってから報告する。途中で「続けますか？」と止めない。
- 段階の終わりに、実機の iPhone で確かめてほしい点を箇条書きで渡す。

## 決めごと（必ず守る）
1. **作り**：フレームワーク・CDN・外部ライブラリ・Web フォントは使わない。HTML／CSS／JS だけ（ファイル分割は可）。ビルド工程なし。
2. **外部通信ゼロ**：計測データはすべて iPhone の中（IndexedDB）に保存。サーバーには送らない。設定・ゼロ点は localStorage（これも端末内）。
3. **画面**：スマホ向けの 1 ページのアプリ（参考：https://s-ryo505.github.io/masimasi/ ）。暗い色の画面（#121417 前後）、下にボタン、設定などは重ねて開くパネル。
4. **ホーム画面アプリ化**：manifest、アイコン（180px の apple-touch-icon を含む）、apple-mobile-web-app-capable、viewport-fit=cover（ノッチ対応）。Service Worker でオフライン起動。版を上げたら確実に新しい版に入れ替わる仕組み（下の「版の上げ方」）。
5. **iOS の注意**：加速度センサーは `DeviceMotionEvent.requestPermission()` をボタンを押したときに呼ぶ。計測中は Screen Wake Lock で画面を消さない（使えない場合は画面に注意を出す）。GPS は `watchPosition`（enableHighAccuracy）。
6. **安全**：運転中に画面を触らずに済むように、計測は自動でスタート・ストップ。初回起動時に「公道で試さない・運転中に操作しない」の注意を出す。
7. **版番号**は画面（設定パネル）に出す。v0.1.0 から。**版を上げるときは必ず持ち主に確認する。**

## 進め方
1. 段階 1：A（前後 G・横 G 表示、ゼロ点合わせ、記録、CSV）＋ホーム画面アプリ化＋ GitHub Pages への自動公開（GitHub Actions）
2. 段階 2：B（0-100 km/h・0-400 m、GPS）
3. 段階 3：使ってみた感想をもとに改良

## 検査
- 計算（ゼロ点合わせの回転、フィルタ、0-100／0-400 の補間）は答えが分かっている合成データで自動テスト：`node --test "tests/*.test.mjs"`
- 画面は Playwright（iPhone サイズ、Chromium）で、加速度センサーと GPS を偽の値で動かして確かめ、スクリーンショットを見せる：`node tests/e2e.mjs`（スクリーンショットは `screenshots/` に出る）
- 実機でしか分からないこと（センサーの符号、Wake Lock、ホーム画面からの起動など）は報告で「未確認」として持ち主に頼む。

## ファイル構成
- `index.html` … 画面の骨組み
- `css/app.css` … 見た目
- `js/version.js` … 版番号（`sw.js` の `VERSION` と必ず同じにする。テストで照合）
- `js/calc.js` … 計算だけ（座標変換・フィルタ・ピーク・GPS 速度など）。画面に依存しないのでテストできる
- `js/sensors.js` … 加速度センサー・GPS・Wake Lock
- `js/db.js` … IndexedDB（記録の保存）
- `js/recorder.js` … 記録と CSV 作成
- `js/app.js` … 画面の動き
- `sw.js` … Service Worker（オフライン起動・版の入れ替え）
- `manifest.webmanifest`、`icons/` … ホーム画面アプリ用
- `tests/` … 自動テスト、`tools/` … アイコン生成などの補助（公開物には含めない）
- `.github/workflows/pages.yml` … main に push すると GitHub Pages へ自動公開

## 版の上げ方（持ち主の確認を取ってから）
1. `js/version.js` と `sw.js` の版番号を両方書き換える（`node --test "tests/*.test.mjs"` が一致を確認する）。
2. sw.js の中身が変わるので、iPhone はアプリ起動時に新しい Service Worker を見つける →
   新しい版のファイル一式を新しいキャッシュに取り込み → 古いキャッシュを削除 → 画面を自動で読み込み直す。
3. 新しい版のファイルを取り込むときは HTTP キャッシュを使わない（`cache: 'reload'`）ので、古いファイルが混ざらない。

## 座標・符号の決め（ISO 8855 に合わせる）
- 前後 G：前向き（加速）が＋、ブレーキが－。
- 横 G：**左向きが＋**（左旋回で＋）。画面の数字は「左 0.35」「右 0.35」のように向きを文字で出す。
- G-G 図は「上から見た加速度の向き」：上＝前（加速）、下＝ブレーキ、左＝左向き、右＝右向き。
- CSV の列名は解析ソフトで読みやすいよう英数字（README 相当の説明は設定パネルと本ファイル）：
  `t_s, time_iso, long_G, lat_G, long_G_filt, lat_G_filt, speed_kmh, speed_src, lat_deg, lon_deg, gps_acc_m, gps_fix_ms, gps_new`

## 決まっていること・保留中のこと
- 前方向の決め方は **A「取り付け向きを選ぶ」に決定**（2026-12-01、持ち主の判断）。初期値は A。B「自動（停車からの直進加速で決める）」も実装済みで設定から選べるが、使うのは A。
- センサーの符号（iOS は W3C と逆のことがある）は、ゼロ点合わせ時に傾きセンサー（DeviceOrientation の beta/gamma）と比べて自動判定。設定で手動指定も可。実機での確認待ち。
- 公開は main ブランチへの push で動く。作業ブランチから main への反映は持ち主の了解を得てから。
