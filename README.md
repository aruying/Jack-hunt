# 背中のスート

3〜16人で遊ぶ3D推理ゲーム。自分の背中のスートは自分だけが見えない。他人の背中・会話・アイテムから推理して生き残る。

- 依存ライブラリなし(Node.js 18 以上だけで動く)。3D描画の three.js はブラウザが CDN から読み込む
- サーバー: `server.js`(静的配信 + WebSocket + ゲーム進行) / クライアント: `public/`

## ローカルで動かす
```
npm start        # http://localhost:3000
npm test         # サーバーの自動テスト(ボット)
```
複数人で試すときは、ブラウザのタブを3つ開く(マイクは https か localhost でのみ使える)。

## 公開する(GitHub + Render)
1. GitHub で新しいリポジトリを作り、このフォルダの中身を push する
   ```
   git init && git add . && git commit -m "first commit"
   git branch -M main
   git remote add origin https://github.com/<ユーザー名>/<リポジトリ名>.git
   git push -u origin main
   ```
2. https://render.com で **New > Web Service** を選び、そのリポジトリを接続する
   (`render.yaml` があるので **New > Blueprint** でも可)
3. 設定: Runtime = Node / Build Command = 空欄(または `npm install`) / Start Command = `npm start` / Plan = Free
4. 発行された `https://〜.onrender.com` を参加者に共有する。https なのでマイクも使える

注意
- Render の無料プランは15分ほど誰もアクセスしないと休止し、次のアクセスで起動に30秒〜1分かかる。部屋の情報はサーバーのメモリ上にあり、再起動で消える
- ボイスチャットは WebRTC(STUN のみ)。一部のネットワーク(学校・会社・一部のモバイル回線)では繋がらないことがある。その場合は TURN サーバーを用意し、環境変数 `ICE_SERVERS_JSON` に
  `[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:example.com:3478","username":"u","credential":"p"}]` のように設定する

## 操作
| | PC | スマホ |
|---|---|---|
| 移動 | W 前 / A 左 / S 後 / D 右 | 左下のスライド |
| ダッシュ | Shift | 右下のボタン |
| 視点 | マウス(クリックで固定、Esc で解除) | ボタン以外の画面をドラッグ |
| 扉 | 扉の前で F | 扉をタップ |
| 全体マップ | M | 右上のミニマップをタップ |
| アイテム(ジョーカー) | E | 右のボタン |
| 催眠をかける | 右クリック | 「催眠をかける」ボタン |

## ルールの解釈(仕様に書かれていない部分)
- ジョーカーとハンターが同時に全滅したときは、スパイが生きていればスパイの勝ち、いなければ引き分け
- 催眠薬は使うと「催眠状態」になり(個数を1消費)、その日のうちに1人にかける。かけなかった場合は消える
- 死亡したプレイヤーは観戦者になる(壁と扉は通れないが、扉は通過できる)。死者の声は死者同士にだけ届く
- 移動時間の開始時に扉は閉まる(ロックなし)。扉の前の人が動けなくならないよう、人が立っている扉は開いたまま
- 「ゲーム名」はプレイヤー名のこととして、頭上にプレイヤー名を表示している
