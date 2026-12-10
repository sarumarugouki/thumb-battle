# THUMB BATTLE

一人称視点の指スマ対戦ゲーム。[ゲームを開く](https://sarumarugouki.github.io/thumb-battle/)

## オンライン対戦

ルームを作り、6桁のコードか招待URLを共有します。2〜4人そろったらホストが対戦を開始します。宣言者は上げる親指と合計の予想を、ほかの参加者は上げる親指の数を選び、15秒以内に確定します。合計を当てると宣言者の手が1本減ります。両手がなくなった順に勝ち抜けとなり、最後の1人まで順位を表示します。対戦終了後、ホストが再戦を開始できます。

制限時間内に選択しなかった場合は0本として扱い、宣言者が未確定ならそのターンは外れになります。3回連続で未確定の場合は棄権です。通信が切れても60秒間は同じタブから復帰できます。退出・棄権したプレイヤーは残りの順位の下位から確定し、退室したホストの権限は残りの参加者に移ります。待機中・対戦終了後のルームは最大30分、対戦中は最大90分です。

## 開発・検証

- Node.js 22以降で `node --test` を実行します。
- ルートディレクトリで `npx wrangler@4.172.1 dev --port 8787 --var 'ALLOWED_ORIGINS:http://127.0.0.1:8080'` を実行します。
- 別のターミナルで `npx http-server . -a 127.0.0.1 -p 8080 -c-1` を実行し、`http://127.0.0.1:8080/` を開きます。別々のブラウザプロファイルで参加するとセッションを分離できます。

## Cloudflareへの反映

1. Workers Freeであることを確認し、既存のGitHub接続で `sarumarugouki/thumb-battle` を使います。初回は検証対象のブランチを指定し、ルートディレクトリはリポジトリのルート、ビルドコマンドは空欄、デプロイコマンドは `npx wrangler@4.172.1 deploy` とします。Worker名は `thumb-battle` です。
2. デプロイ後、管理画面に表示されたWorkerのHTTPS URLで `/health` が `{"ok":true,"protocol":1}` を返すことを確認します。本番のGitHub Pagesオリジンから2〜4人の対戦、再接続、再戦を検証します。
3. 検証済みのWorkerオリジンを `online-config.mjs` の `productionOrigin` に設定してから `main` に反映します。GitHub Pagesの公開URLはそのままです。Cloudflareの本番ブランチ設定を `main` に合わせます。

切り戻す場合はGitHubでVer.4の公開コミットをrevertし、Pagesの再配信を確認します。`backup/ver3` と `0a6dc38fabc461ed89a5a0358f218e2e26714dd4` がVer.3の復元元です。オンライン機能だけを停止する場合は `productionOrigin` を空文字列にします。

### 無料枠

ルームはSQLite版Durable Objectsに保持し、WebSocketの待機にはHibernationを使用します。残り時間の表示は端末内で更新し、サーバーでは期限にアラームを1件設定します。[Workers料金](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)
