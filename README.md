# G計測（車の加速度・加速タイム）

iPhone の Safari で開き、共有ボタン →「ホーム画面に追加」して使う Web アプリです。
公開先：https://ken34tana.github.io/vehicle_move_keisoku/

- 前後 G・横 G の表示（G-G 図、摩擦円、ピーク保持）、ゼロ点合わせ、記録と CSV 書き出し
- データはすべて iPhone の中に保存し、外部へは送りません
- 0-100 km/h・0-400 m は段階 2 で追加予定

開発の決めごとは [CLAUDE.md](CLAUDE.md) を参照。

テスト：
- 計算：`node --test "tests/*.test.mjs"`
- 画面（Playwright）：`node tests/e2e.mjs`（スクリーンショットは screenshots/ に出ます）
