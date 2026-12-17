# secret-mcp-proxy

[English](README.md) | [한국어](README.ko.md) | 日本語 | [简体中文](README.zh.md)

AI エージェントが **API キーを見ずに** 外部 API を呼び出せるようにするリモート MCP サーバーです（Cloudflare Workers）。
GitHub アカウントがあれば誰でも登録して、自分のキーを登録し、自分のエージェントに接続できます。

AI は本物のキーの代わりに `{{OPENAI_KEY}}` のようなタグを入れてリクエストし、Worker がタグを本物のキーに置き換えて呼び出します。レスポンスにキーが混ざっていれば `[REDACTED:タグ]` で隠します。`.env` のように使いながら、AI がキーの文字列を見ることも学習することもないようにするのが第一の目的です。

キーが送られるのは **書いておいたドメインか、自分で承認したアドレスだけ** です。ドメインは前もって書いても、空のままでも構いません。

- AI がキーを初めてのアドレスに送ろうとすると、キーは送らず、そのアドレスをキー管理画面の「承認待ち」に入れます。AI には承認を頼むよう求めるエラーが返ります。
- 承認したアドレスは、その後ずっと通ります。承認できるのは GitHub でログインしたキー管理画面だけで、AI が持つアクセストークンではできません。
- そのため、プロンプトインジェクションで AI が攻撃者のサーバーを指定しても、承認するまでキーは送られません。

残るリスク：受け取った内容を他人に見せる場所（リクエスト収集サービスや貼り付けサイトなど）を承認すると、キーはそこで露出します。実際に使うつもりのサービスだけを承認してください。

Web 画面（トップ、セキュリティ、同意、キー管理、運営者）は韓国語・英語・日本語・中国語（簡体字）で表示されます。既定は英語で、アクセス元の国が韓国・日本・中国・シンガポールならその国の言語になります（Cloudflare が伝える国が基準で、ブラウザの言語は見ません。台湾・香港・マカオは繁体字がないため英語）。画面上部の言語リンクで切り替えると `lang` クッキーに記憶され、その選択が国より優先されます。新しい言語は `src/i18n/` に辞書ファイルを一つ足すだけです。AI が読む MCP ツールの説明とエラーは英語です。

```
MCP クライアント ──(OAuth トークン：ユーザー A)──▶ Worker ──{{TAG}} → A の本物のキー──▶ A が許可した API
                ◀────────── レスポンス（キーは隠す）─────┘
```

## 機能

- **MCP ツール**
  - `call_api_read`（GET、HEAD）、`call_api_create`（POST）、`call_api_update`（PUT、PATCH）、`call_api_delete`（DELETE）：`{{TAG}}` をヘッダー（既定）、URL（パスやクエリ）、本文に入れて HTTP(S) API を呼び出す。呼び出しの種類ごとにツールを分け、クライアントが読み取りはそのまま実行し、変更は確認できるようにしている（各ツールに `readOnlyHint` か `destructiveHint`）
  - `list_keys`：自分のキーを `{{TAG}}` で、キーごとに送れるホストと位置と一緒に表示（値は表示しない）。ツール一覧そのものは全員共通なので、誰のキーもクライアントやディレクトリの掲載に出ない
  - `open_key_manager`：キー管理ページへのリンク
- **MCP プロンプト** `admin`：Claude Code では `/mcp__secret-proxy__admin`
- **登録と接続：** OAuth 2.1（[`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider)）。同意画面のあと GitHub でログイン。初めてのログインで登録されます（作成から 30 日以上たった GitHub アカウントのみ）
- **`/admin`**（ユーザー）：キーの追加・変更・削除、キー保護（初回に選択：キーファイルは必ず、パスキー・パスワード・このブラウザを記憶するは任意）、今日の使用量、接続中のエージェントの確認と切断、アカウント削除
- **`/admin/operator`**（運営者）：ユーザー一覧、キーの数、使用量、停止と解除。キーの値とドメインは表示しない
- **`/`**：サービスの説明、どこまで信頼できるか（保護をオンにしたアカウントは運営者もキーを開けないこと、オンにしていないアカウントは運営者を信頼する必要があること）、利用ルール
- **`/security`**：ユーザー向けのセキュリティ説明（何を防ぎ、何を防げないか、セキュリティテストの結果）。`SECURITY_CONTACT`（メールアドレスか `https://` のアドレス）を設定するとセキュリティ報告の窓口も表示されます。未設定なら `CONTACT` を使います
- **`/privacy`、`/terms`**：プライバシーポリシーと利用規約（4 言語、韓国語版が優先）。韓国の個人情報保護法と GDPR が基準です。運営者の名前と連絡先は `OPERATOR_NAME`、`CONTACT` の設定から取り、空なら「まだ設定されていません」と表示されます。コードが集めたり保管したりするものを変えたら、`src/legal-privacy.ts` も直して `LEGAL_EFFECTIVE` を上げてください

## セキュリティ設計

| リスク | 対策 |
|---|---|
| 他のユーザーのキーを使う | キーはユーザーごとの KV 項目（`secrets:v2:<GitHub の数値 ID>`）に保存し、呼び出しにはトークンの持ち主のキーだけを使う |
| キーを別のドメインに送る | キーは書いておいたドメインか承認したアドレスにだけ送る（合わせてキーごとに最大 10 個）。初めてのアドレスは止めて承認待ちに入れる（キーごとに 10 個、アカウントごとに 50 個まで。Durable Object に保存するので KV の書き込みはない）。承認は承認待ちに入った正確なアドレスを一つずつ、ログインしたキー管理画面でだけ。ワイルドカード、`co.uk` のような最上位の公開ドメイン、IPv6 アドレスは承認待ちにも入れない。ドメインを自分で書くときは、`*.com`、`*.co.uk`、`*.workers.dev`、`*.github.io` のように誰でもアドレスを作れる公開ドメイン（Public Suffix List）へのワイルドカード、`co.uk` のような最上位の公開ドメイン、IP のワイルドカードは拒否。企業が運営する公開ドメインの正確なアドレス（`httpbin.org`、`github.io`）はその企業自身のサイトなので許可。IPv4 は正確なアドレスのみ |
| オープンプロキシとしての悪用 | タグのない呼び出しも、そのユーザーのキーが行ける先（書いておいたドメインと承認したアドレス）だけ。承認待ちのアドレスは数えない。それ以外の防御はアカウントとサービス全体の呼び出し上限、運営者による停止。URL のフラグメント（`#` の後）のタグは送られないので拒否。プライベートアドレスは下の SSRF を参照 |
| リダイレクトで迂回 | `redirect: "manual"`、たどらない |
| 平文での送信 | `http:` も許可（社内・開発用 API のため）。キーが平文でネットワークを通るので、できるだけ `https:` を使ってください |
| キーを保存する API に書き込んで読み戻す | 位置の既定はヘッダーだけ。url と body は明示が必要。同じタグは 1 リクエストに 1 回だけ |
| ヘッダーで迂回（`Host`、`X-Forwarded-*`、`Range` など） | ルーティングや部分読み出しのヘッダーは拒否。ヘッダー値は ASCII のみ（ランタイムが ASCII 以外のヘッダー値をキーごとログに残すため） |
| レスポンスにキーが混ざる | レスポンスは `Content-Type` の charset（または BOM）どおりに読む。元の文字列、URL/form/JSON エンコード、base64（どの位置でも）、hex、UTF-16/32 のバイト、大文字小文字の変化、**12 文字以上の一部分** まで隠す。切り詰める前に隠す（本文、レスポンスヘッダー、エラーメッセージ） |
| 隠されるかどうかを見てキーを 1 文字ずつ当てる | AI がリクエストに自分で書いた文字はそのまま返す（当たった推測も外れた推測も同じに見える）。本物のキーが混ざった区間はまとめて隠す。残るリスク：API が受け取った文字を **別の形に変えて**（base64 など）返す場合は防げない。こうした呼び出しも上限に数えられ、「指定したドメインだけ」のキーならそのドメインにしか送れない |
| ストレージ（KV）の漏えい・改ざん | AES-GCM、`MASTER_KEY` からユーザーごとの鍵を導出（HKDF）。AAD にユーザー・タグ・ドメイン・位置を結び付けるので、KV 上で許可ドメインを書き換えたり他人の項目に移したりすると復号に失敗する |
| 運営者がストレージとシークレットでキーを開く（キー保護をオンにしたアカウント） | アカウントごとに ECDH P-256 の鍵ペア。秘密鍵は 32 バイトの鍵でだけ包んで保存：キーファイル（ランダム）、パスワード（PBKDF2-SHA-256 を 60 万回、ブラウザで計算）、パスキー（WebAuthn PRF）。これらの鍵はサーバーに保存しない。キーは公開鍵で封印（使い捨て ECDH → HKDF → AES-GCM、AAD は上と同じ）。末尾 4 文字だけ `MASTER_KEY` で別に暗号化 |
| 保護したアカウントのキーをエージェントが使う | 接続するときにブラウザで一度ロックを解除し、秘密鍵を OAuth grant の props に入れる（ライブラリがエージェントのトークンから導いた鍵で暗号化し、トークンはハッシュだけ保存）。保護をオンにする前に接続したエージェントはキーを使えず、接続し直すよう案内される |
| 保護の記録や保護された項目のすり替え | 保護の記録と保護された各項目に、`MASTER_KEY` から導いた鍵で HMAC。合わなければ使わず、キー管理画面に表示 |
| ロック解除の推測 | 方法を問わずアカウントごとに 1 日 30 回、試す前に数える |
| 乗っ取ったキー管理画面からキーを抜き取る | キーの値は二度と表示しない（16 文字以上のとき末尾 4 文字だけ。一覧を作るときに復号して求め、KV に平文では置かない）。ドメインを変えるときもキーを入力し直す必要がある |
| アカウント乗っ取り・ユーザー名の再取得 | アカウントは GitHub の数値 ID で識別（ログイン名は表示用） |
| 悪用（呼び出しの殺到、大量登録） | アカウントごとに API 呼び出しは 1 分 30 回・1 日 500 回、MCP リクエスト（ping などを含む）は 1 日 2,000 回、保存・接続は 1 日 100 回。サービス全体で API 呼び出し 1 日 5,000 回、新しいクライアント登録 1 日 300 回、ユーザー 200 人、キー 20 個（キー 1 つ 4,096 文字まで）。ログイン前のエンドポイントは IP ごとに 1 分 20 回。作成から 30 日未満の GitHub アカウントは登録不可 |
| 停止・削除の後もトークンを使う | MCP リクエストのたびにアカウントを確認。停止は Durable Object に記録され、次の呼び出しからすぐ適用。停止の記録はアカウントを削除しても残り、運営者ページの「停止の記録」から解除できる |
| 削除直後の再登録 | KV は削除した値を最大 1 分ほど返すことがあるため、アカウントを削除してから 2 分間は同じ GitHub アカウントでログインできない（KV を読む前に Durable Object で確認） |
| Confused deputy（OAuth） | GitHub に移る前にクライアントごとの同意画面、ブラウザに結び付いた state、GitHub の PKCE |
| SSRF | `global_fetch_strictly_public` 互換性フラグで、プライベート・内部アドレスにはリクエストを送らない（そのため社内ネットワークの API にはキーを使えない。Cloudflare Tunnel などで公開アドレスを付ける必要がある） |

**運営者への信頼：** 保護をオンにしたアカウントは、サーバーが持つストレージとシークレットをすべて使っても、運営者がキーを開くことはできません。キーを開く鍵（キーファイル、パスワード、パスキー）は、サーバーのどこにも保存されません。防げないこと：運営者がサーバーのコードや保存データを意図的に書き換えた場合（その後に使ったり保存したりしたキー）、推測できるパスワード、保護をオンにする前に保存したキー（古いストレージのコピーで開けます。キー管理画面に表示されます）、保護をオンにしていないアカウント（Worker は呼び出しの瞬間に本物のキーを使う必要があるので、運営者は技術的にキーにアクセスできます）。トップページと `/security` にも同じ内容があります。

## 設定

### 1. GitHub OAuth App

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App

- Homepage URL：`https://<Worker のアドレス>`
- Authorization callback URL：`https://<Worker のアドレス>/callback`（`/callback/admin` はその下のパスなので、別に登録する必要はありません）

### 2. Cloudflare

無料プランで動きます（Durable Object は SQLite バックエンド）。

```sh
npm install
npx wrangler login
npx wrangler kv namespace create secret-mcp-proxy-OAUTH_KV     # id を wrangler.jsonc に
npx wrangler kv namespace create secret-mcp-proxy-SECRETS_KV   # id を wrangler.jsonc に
# wrangler.jsonc の vars.OPERATOR_GITHUB_IDS を自分の GitHub の数値 ID に（https://api.github.com/users/<ユーザー名> の id）

npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put MASTER_KEY      # node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npx wrangler secret put COOKIE_SECRET   # node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler deploy                     # 初回のデプロイで Durable Object のマイグレーション（v1）も適用されます
```

`MASTER_KEY` は Cloudflare から読み戻せません。別にバックアップしてください。失うと、すべてのユーザーがキーを入力し直す必要があります。

上限は `wrangler.jsonc` の `vars` に文字列で入れて変えられます：
`MIN_GITHUB_ACCOUNT_AGE_DAYS`（30）、`PER_MINUTE_LIMIT`（30）、`DAILY_CALL_LIMIT`（500）、`GLOBAL_DAILY_CALL_LIMIT`（5000）、`MAX_USERS`（200）、`MAX_TAGS_PER_USER`（20）、
`MCP_DAILY_REQUEST_LIMIT`（2000）、`DAILY_WRITE_LIMIT`（100）、`DAILY_REGISTRATION_LIMIT`（300）、`DAILY_CONNECT_LIMIT`（200）。
同じ場所に `SECURITY_CONTACT` を入れると、`/security` にセキュリティ報告の窓口が表示されます。
公開する前に、必ず `OPERATOR_NAME`（運営者の名前）と `CONTACT`（メールアドレスか `https://` のアドレス）を入れてください。プライバシーポリシーに責任者と連絡先として表示されます。

無料プランの KV は読み取りが 1 日 10 万回、書き込みが 1 日 1,000 回で、サービス全体でこれを分け合います。1 分あたりの上限だけでは 1 つのアカウントが 1 日分を使い切れるので、1 日単位の上限も設けています。MCP リクエスト 1 回で KV を 1〜2 回（トークン、ツール呼び出しならキーの一覧）、Durable Object を 1〜3 回呼びます。

防げないこと：ログインしていない人が適当なトークンで `/mcp` を叩いても、トークンの確認に KV の読み取りが 1 回使われます。これは Worker のリクエスト数の上限（1 日 10 万回）と同じプラットフォーム側の問題なので、必要なら Cloudflare ダッシュボードの WAF レート制限ルールで防いでください。トークンの更新（`/oauth/token`）による KV の書き込みも、IP ごとの 1 分あたりの上限でしか縛られていません。

### シングルユーザー版から移行する場合

古いキーの保存先（`secrets:v1`）と `SECRETS_MAP` はもう読みません。キーは `/admin` で登録し直してください。
`ALLOWED_GITHUB_LOGIN` 変数は `OPERATOR_GITHUB_IDS` に変わりました。

### 3. 接続

MCP クライアントに `https://<Worker のアドレス>/mcp` を追加します。初めて接続するときに同意画面と GitHub ログインを通ります。

```sh
claude mcp add --transport http secret-proxy https://<Worker のアドレス>/mcp
```

キーは `https://<Worker のアドレス>/admin` で追加します。**本物のキーを AI との会話に貼り付けないでください。**

## 開発

```sh
npx vitest run        # テスト：使用量カウンター、アカウント、ストレージ、キーの隠し、MCP 呼び出しのルール、キー管理・運営者ページ、OAuth の全体の流れ（GitHub は偽の応答）
npx tsc --noEmit
node test/e2e/protection.e2e.mjs   # キー保護のブラウザでの検証：wrangler dev + Chromium（仮想パスキー）、手で実行
npm run dev           # .dev.vars が必要（.dev.vars.example を参照。localhost 用の GitHub OAuth App は別に用意）
```

| ファイル | 役割 |
|---|---|
| `src/index.ts` | ルーティング、OAuth の流れ、ログイン前のエンドポイントのレート制限 |
| `src/accounts.ts` | アカウント（登録の条件、停止、削除、一覧） |
| `src/store.ts` | ユーザーごとの暗号化されたキーの保存、ドメインの検査 |
| `src/vault.ts`、`src/protection.ts`、`src/protection-ops.ts` | キー保護：暗号の基本関数、保護の記録、オン・変更・オフ |
| `src/connect-unlock.ts` | エージェント接続時のロック解除 |
| `src/legal.ts`、`src/legal-privacy.ts`、`src/legal-terms.ts` | プライバシーポリシーと利用規約 |
| `src/client-vault.ts`、`src/protection-page.ts` | ブラウザ側のキー保護画面とロック解除 |
| `src/mcp.ts` | MCP エンドポイントとプロキシのルール |
| `src/redact.ts` | レスポンスからキーを隠す |
| `src/usage.ts` | 使用量・停止・登録者数の Durable Object |
| `src/admin.ts`、`src/admin-page.ts` | `/admin` の API とページ |
| `src/operator.ts` | `/admin/operator` |
| `src/config.ts` | 上限と運営者の設定 |

## ライセンス

[Functional Source License 1.1（FSL-1.1-ALv2）](LICENSE.md)。コードを読む、変更する、自分で動かして使うのは自由ですが、このサービスと競合する商用サービスには使えません。各バージョンは公開から 2 年後に Apache 2.0 になります。
