# secret-mcp-proxy

[English](README.md) | [한국어](README.ko.md) | [日本語](README.ja.md) | 简体中文

一个远程 MCP 服务器，让 AI 代理在 **看不到 API 密钥** 的情况下调用外部 API（Cloudflare Workers）。
有 GitHub 账号的任何人都可以注册，登记自己的密钥，并连接自己的代理。

AI 在请求中写入 `{{OPENAI_KEY}}` 这样的标签来代替真实密钥，Worker 在发出请求时把标签换成真实密钥。如果响应里混有密钥，会被替换成 `[REDACTED:标签]`。可以像 `.env` 一样使用，而首要目标是让 AI 既看不到也学不到密钥字符串。

密钥 **只会发往你写下的域名或你批准的地址**。域名可以提前写好，也可以留空。

- 当 AI 想把密钥发往一个新地址时，密钥不会发出，该地址会进入密钥管理页面的"等待批准"。AI 会收到一个错误，提示它请你批准。
- 批准过的地址之后一直放行。只有在用 GitHub 登录的密钥管理页面才能批准，AI 持有的访问令牌无法批准。
- 因此，即使提示注入让 AI 指向攻击者的服务器，在你批准之前密钥也不会发出。

剩余风险：如果你批准了会把收到的内容展示给他人的地址（请求收集服务、粘贴网站等），密钥就会在那里暴露。只批准你确实要用的服务。

网页（首页、安全说明、授权、密钥管理、运营者）提供韩语、英语、日语和简体中文。默认是英语；从韩国、日本、中国、新加坡访问时显示该国语言（以 Cloudflare 提供的国家为准，不看浏览器语言；台湾、香港、澳门因没有繁体中文而显示英语）。用页面顶部的语言链接切换后会记在 `lang` Cookie 中，优先于国家。要添加新语言，只需在 `src/i18n/` 中加一个词典文件。AI 读取的 MCP 工具说明和错误信息是英语。

```
MCP 客户端 ──(OAuth 令牌：用户 A)──▶ Worker ──{{TAG}} → A 的真实密钥──▶ A 允许的 API
          ◀────────── 响应（密钥已遮盖）─────┘
```

## 功能

- **MCP 工具**
  - `call_api_read`（GET、HEAD）、`call_api_create`（POST）、`call_api_update`（PUT、PATCH）、`call_api_delete`（DELETE）：把 `{{TAG}}` 放在请求头（默认）、URL（路径或查询）或请求体中调用 HTTP(S) API。按调用类型分成不同工具，客户端可以让读取直接运行、修改先确认（每个工具都带有 `readOnlyHint` 或 `destructiveHint`）
  - `list_keys`：以 `{{TAG}}` 列出自己的密钥，以及每个密钥可发往的主机和位置（不显示值）。工具列表本身对所有人都相同，所以任何人的密钥都不会出现在客户端或目录列表中
  - `open_key_manager`：密钥管理页面的链接
- **MCP 提示** `admin`：在 Claude Code 中为 `/mcp__secret-proxy__admin`
- **注册与连接：** OAuth 2.1（[`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider)）。授权页面之后用 GitHub 登录。首次登录即注册（仅限创建满 30 天的 GitHub 账号）
- **`/admin`**（用户）：添加、修改、删除自己的密钥；密钥保护（首次进入时选择：密钥文件必有，通行密钥、密码和"记住此浏览器"可选）；今日用量；查看并断开已连接的代理；删除账号
- **`/admin/operator`**（运营者）：用户列表、密钥数量、用量、停用与恢复。不显示密钥值和域名
- **`/`**：服务说明，可以信任到什么程度（开启保护的账号连运营者也打不开密钥；未开启的账号需要信任运营者），使用规则
- **`/security`**：面向用户的安全说明（能防住什么、防不住什么，安全测试结果）。设置 `SECURITY_CONTACT`（电子邮件地址或 `https://` 地址）后会显示安全问题报告渠道；未设置时使用 `CONTACT`
- **`/privacy`、`/terms`**：隐私政策和服务条款（4 种语言，以韩语版为准），依据韩国《个人信息保护法》和 GDPR。运营者的姓名和联系方式来自 `OPERATOR_NAME`、`CONTACT` 设置，为空时显示"尚未设置"。如果修改了代码收集或保存的内容，请同时修改 `src/legal-privacy.ts` 并更新 `LEGAL_EFFECTIVE`

## 安全设计

| 风险 | 应对 |
|---|---|
| 使用其他用户的密钥 | 密钥按用户存在各自的 KV 条目（`secrets:v2:<GitHub 数字 ID>`），调用只使用令牌所属用户的密钥 |
| 把密钥发往其他域名 | 密钥只发往写下的域名或已批准的地址（每个密钥合计最多 10 个）。新地址会被拦下并进入等待批准（每个密钥 10 个、每个账号 50 个，存在 Durable Object 中，不消耗 KV 写入）。只能在已登录的密钥管理页面，逐个批准进入等待批准的确切地址。通配符、`co.uk` 这类顶级公共后缀和 IPv6 地址不会进入等待批准。自己写域名时，拒绝指向任何人都能注册子域名的公共后缀的通配符（Public Suffix List：`*.com`、`*.co.uk`、`*.workers.dev`、`*.github.io` 等）、`co.uk` 这类顶级公共后缀以及 IP 通配符；由公司运营的公共后缀的确切地址（`httpbin.org`、`github.io`）是该公司自己的网站，因此允许；IPv4 只接受确切地址 |
| 被当作开放代理滥用 | 不带标签的调用也只能发往该用户的密钥可去的地方（写下的域名和已批准的地址），等待批准的地址不算。此外的防御是账号和全服务的调用上限，以及运营者停用。URL 片段（`#` 之后）中的标签不会被发送，因此拒绝。私有地址见下方 SSRF |
| 通过重定向绕过 | `redirect: "manual"`，不跟随 |
| 明文传输 | 也允许 `http:`（用于内部和开发用 API）。密钥会以明文经过网络，请尽量使用 `https:` |
| 把密钥写进会保存它的 API 再读回来 | 位置默认只有请求头，url 和 body 需要明确选择。同一标签在一个请求中只能用一次 |
| 通过请求头绕过（`Host`、`X-Forwarded-*`、`Range` 等） | 拒绝路由和部分读取类请求头。请求头的值只接受 ASCII（运行时会把非 ASCII 的请求头值连同密钥一起写进日志） |
| 响应中混有密钥 | 按 `Content-Type` 的 charset（或 BOM）读取响应。遮盖原文、URL/form/JSON 编码、base64（任意偏移）、hex、UTF-16/32 字节、大小写变化以及 **12 个字符以上的片段**。在截断之前遮盖（响应体、响应头、错误信息） |
| 看是否被遮盖来逐字猜出密钥 | AI 自己写进请求的字符原样返回（猜对和猜错看起来一样）。混有真实密钥的片段整段遮盖。剩余风险：API 把收到的字符 **换成其他形式**（如 base64）返回时无法防住。这类调用也计入上限，而且"仅限指定域名"的密钥只能发往那些域名 |
| 存储（KV）泄露或被篡改 | AES-GCM，从 `MASTER_KEY` 按用户派生密钥（HKDF）。AAD 绑定用户、标签、域名和位置，所以在 KV 中修改允许的域名或把条目挪到别人名下都会导致解密失败 |
| 运营者用存储和机密值打开密钥（开启密钥保护的账号） | 每个账号一对 ECDH P-256 密钥。私钥只以 32 字节密钥包裹后保存：密钥文件（随机）、密码（PBKDF2-SHA-256 迭代 60 万次，在浏览器中计算）、通行密钥（WebAuthn PRF）。这些都不保存在服务器上。密钥用公钥封存（一次性 ECDH → HKDF → AES-GCM，AAD 同上）。只有最后 4 个字符另外用 `MASTER_KEY` 加密 |
| 代理使用受保护账号的密钥 | 连接时在浏览器中解锁一次，私钥放进 OAuth grant 的 props（库用代理令牌派生的密钥加密，令牌只保存哈希）。开启保护之前连接的代理无法使用密钥，会提示重新连接 |
| 替换保护记录或受保护的条目 | 保护记录和每个受保护的条目都带有用 `MASTER_KEY` 派生密钥计算的 HMAC。不匹配时不使用，并在密钥管理页面中标出 |
| 猜测解锁 | 不论方式，每个账号每天 30 次，尝试之前先计数 |
| 通过被劫持的密钥管理页面窃取密钥 | 密钥值不会再次显示（16 个字符以上时只显示最后 4 个字符，在生成列表时解密计算，不以明文存在 KV 中）。修改域名时也需要重新输入密钥 |
| 账号被盗、用户名被重新注册 | 账号以 GitHub 数字 ID 识别（登录名仅用于显示） |
| 滥用（调用泛滥、大量注册） | 每个账号：API 调用每分钟 30 次、每天 500 次，MCP 请求（含 ping 等）每天 2,000 次，保存和连接每天 100 次。全服务：API 调用每天 5,000 次，新客户端注册每天 300 次，用户 200 人，每人密钥 20 个（每个密钥最多 4,096 个字符）。登录前的端点每个 IP 每分钟 20 次。拒绝创建不满 30 天的 GitHub 账号注册 |
| 停用或删除后继续使用令牌 | 每个 MCP 请求都会检查账号。停用记录在 Durable Object 中，下一次调用起立即生效。停用记录在删除账号后仍然保留，可在运营者页面的"停用记录"中解除 |
| 删除后立即重新注册 | KV 在删除后最多约 1 分钟内仍可能返回旧值，因此删除账号后 2 分钟内不能用同一 GitHub 账号登录（在读取 KV 之前先在 Durable Object 中检查） |
| Confused deputy（OAuth） | 跳转到 GitHub 之前有按客户端区分的授权页面、绑定浏览器的 state、GitHub PKCE |
| SSRF | 通过 `global_fetch_strictly_public` 兼容性标志，不向私有和内部地址发出请求（因此无法对内网 API 使用密钥，需要用 Cloudflare Tunnel 等为其提供公网地址） |

**对运营者的信任：** 开启保护的账号，即使运营者动用服务器拥有的全部存储和机密值，也打不开你的密钥。打开密钥的钥匙（密钥文件、密码、通行密钥）不保存在服务器的任何地方。防不住的情况：运营者故意修改服务器代码或已存数据（此后使用或保存的密钥）、可被猜到的密码、开启保护之前保存的密钥（可用旧的存储副本打开，密钥管理页面会标出）、未开启保护的账号（Worker 在调用时必须使用真实密钥，所以运营者在技术上可以接触到密钥）。首页和 `/security` 也有同样的说明。

## 设置

### 1. GitHub OAuth App

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App

- Homepage URL：`https://<你的 Worker 地址>`
- Authorization callback URL：`https://<你的 Worker 地址>/callback`（`/callback/admin` 在它下面，不需要另外登记）

### 2. Cloudflare

可在免费套餐上运行（Durable Object 使用 SQLite 后端）。

```sh
npm install
npx wrangler login
npx wrangler kv namespace create secret-mcp-proxy-OAUTH_KV     # 把 id 填进 wrangler.jsonc
npx wrangler kv namespace create secret-mcp-proxy-SECRETS_KV   # 把 id 填进 wrangler.jsonc
# 把 wrangler.jsonc 中的 vars.OPERATOR_GITHUB_IDS 设为你的 GitHub 数字 ID（https://api.github.com/users/<用户名> 中的 id）

npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put MASTER_KEY      # node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npx wrangler secret put COOKIE_SECRET   # node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler deploy                     # 首次部署时会一并应用 Durable Object 迁移（v1）
```

`MASTER_KEY` 无法从 Cloudflare 读回，请另外备份。一旦丢失，所有用户都需要重新输入密钥。

上限可以在 `wrangler.jsonc` 的 `vars` 中以字符串修改：
`MIN_GITHUB_ACCOUNT_AGE_DAYS`（30）、`PER_MINUTE_LIMIT`（30）、`DAILY_CALL_LIMIT`（500）、`GLOBAL_DAILY_CALL_LIMIT`（5000）、`MAX_USERS`（200）、`MAX_TAGS_PER_USER`（20）、
`MCP_DAILY_REQUEST_LIMIT`（2000）、`DAILY_WRITE_LIMIT`（100）、`DAILY_REGISTRATION_LIMIT`（300）、`DAILY_CONNECT_LIMIT`（200）。
在同一处加上 `SECURITY_CONTACT`，`/security` 就会显示安全问题报告渠道。
对外开放之前，务必填写 `OPERATOR_NAME`（运营者姓名）和 `CONTACT`（电子邮件地址或 `https://` 地址）。隐私政策会把它们列为负责人和联系方式。

免费套餐的 KV 每天可读取 10 万次、写入 1,000 次，由整个服务共用。只按分钟限制的话，一个账号就能用光一整天的额度，所以另设了按天的上限。一个 MCP 请求会读取 KV 1~2 次（令牌，工具调用时还有密钥列表），调用 Durable Object 1~3 次。

防不住的情况：未登录的人拿任意令牌访问 `/mcp`，检查令牌也会消耗一次 KV 读取。这和 Worker 请求数上限（每天 10 万次）一样是平台层面的问题，如有需要，请在 Cloudflare 控制台用 WAF 速率限制规则拦截。令牌刷新（`/oauth/token`）产生的 KV 写入也只受每个 IP 每分钟的上限约束。

### 从单用户版本升级

旧的密钥存储（`secrets:v1`）和 `SECRETS_MAP` 不再读取。请在 `/admin` 重新登记密钥。
`ALLOWED_GITHUB_LOGIN` 变量已改为 `OPERATOR_GITHUB_IDS`。

### 3. 连接

在 MCP 客户端中添加 `https://<你的 Worker 地址>/mcp`。首次连接时会经过授权页面和 GitHub 登录。

```sh
claude mcp add --transport http secret-proxy https://<你的 Worker 地址>/mcp
```

在 `https://<你的 Worker 地址>/admin` 添加密钥。**不要把真实密钥粘贴到与 AI 的对话中。**

## 开发

```sh
npx vitest run        # 测试：用量计数器、账号、存储、密钥遮盖、MCP 调用规则、密钥管理和运营者页面、完整 OAuth 流程（GitHub 为模拟响应）
npx tsc --noEmit
node test/e2e/protection.e2e.mjs   # 在浏览器中验证密钥保护：wrangler dev + Chromium（虚拟通行密钥），手动运行
npm run dev           # 需要 .dev.vars（参见 .dev.vars.example；localhost 需另建一个 GitHub OAuth App）
```

| 文件 | 作用 |
|---|---|
| `src/index.ts` | 路由、OAuth 流程、登录前端点的速率限制 |
| `src/accounts.ts` | 账号（注册条件、停用、删除、列表） |
| `src/store.ts` | 按用户加密的密钥存储、域名检查 |
| `src/vault.ts`、`src/protection.ts`、`src/protection-ops.ts` | 密钥保护：加密基础函数、保护记录、开启/修改/关闭 |
| `src/connect-unlock.ts` | 连接代理时解锁 |
| `src/legal.ts`、`src/legal-privacy.ts`、`src/legal-terms.ts` | 隐私政策和服务条款 |
| `src/client-vault.ts`、`src/protection-page.ts` | 浏览器端的密钥保护页面和解锁 |
| `src/mcp.ts` | MCP 端点和代理规则 |
| `src/redact.ts` | 从响应中遮盖密钥 |
| `src/usage.ts` | 用量、停用和注册人数的 Durable Object |
| `src/admin.ts`、`src/admin-page.ts` | `/admin` 的 API 和页面 |
| `src/operator.ts` | `/admin/operator` |
| `src/config.ts` | 上限和运营者设置 |

## 许可证

[Functional Source License 1.1（FSL-1.1-ALv2）](LICENSE.md)。你可以阅读、修改代码并自行部署使用，但不能用它提供与本服务竞争的商业服务。每个版本在发布两年后改为 Apache 2.0 许可。
