# secret-mcp-proxy

[English](README.md) | 한국어 | [日本語](README.ja.md) | [简体中文](README.zh.md)

AI 에이전트가 **API 키를 보지 않고** 외부 API를 호출하게 해주는 원격 MCP 서버입니다 (Cloudflare Workers).
GitHub 계정이 있으면 누구나 가입해서 자기 키를 등록하고 자기 에이전트에 연결할 수 있습니다.

AI는 실제 키 대신 `{{OPENAI_KEY}}` 같은 태그를 넣어 요청하고, 워커가 태그를 실제 키로 바꿔 호출합니다. 응답에 키가 섞여 나오면 `[REDACTED:TAG]`로 가립니다. `.env`처럼 쓰되, AI가 키 문자열을 보지도 학습하지도 않게 하는 것이 1차 목표입니다.

키는 **적어 둔 도메인이나 사용자가 승인한 주소로만** 갑니다. 도메인은 미리 적어도 되고 비워 둬도 됩니다.

- AI가 키를 처음 보는 주소로 보내려 하면, 키는 보내지 않고 그 주소를 키 관리 화면의 "승인 대기"에 올립니다. AI에게는 승인을 부탁하라는 오류가 갑니다.
- 승인한 주소는 그 뒤로 계속 통과합니다. 승인은 GitHub로 로그인한 키 관리 화면에서만 할 수 있고, AI가 가진 접속 토큰으로는 할 수 없습니다.
- 그래서 프롬프트 인젝션으로 AI가 공격자 서버를 대도, 사용자가 승인하기 전에는 키가 나가지 않습니다.

남는 위험: 받은 내용을 남에게 보여 주는 주소(요청 수집 서비스, 붙여넣기 사이트 등)를 사용자가 승인하면, 키는 거기서 드러납니다. 직접 쓰려던 서비스만 승인하세요.

웹 화면(소개, 보안 안내, 동의, 키 관리, 운영자)은 한국어·영어·일본어·중국어 간체로 나옵니다. 기본은 영어이고, 접속한 나라가 한국·일본·중국·싱가포르면 그 나라 언어로 나옵니다(Cloudflare가 알려 주는 나라 기준, 브라우저 언어는 보지 않음. 대만·홍콩·마카오는 번체가 없어 영어). 화면 위 언어 링크로 바꾸면 `lang` 쿠키에 기억하고, 그 선택이 나라보다 우선합니다. 새 언어는 `src/i18n/`에 사전 파일 하나를 더하면 됩니다. AI가 읽는 MCP 도구 설명과 오류는 영어입니다.

```
MCP 클라이언트 ──(OAuth 토큰: 사용자 A)──▶ Worker ──{{TAG}} → A의 실제 키──▶ A가 허용한 API
               ◀──────── 응답 (키는 가려짐) ────┘
```

## 기능

- **MCP 도구**
  - `call_api_read`(GET, HEAD), `call_api_create`(POST), `call_api_update`(PUT, PATCH), `call_api_delete`(DELETE): `{{TAG}}`를 헤더(기본), URL(경로/쿼리), 본문에 넣어 HTTP(S) API 호출. 호출 종류마다 도구를 나눠서, 클라이언트가 읽기는 바로 실행하고 변경은 확인을 받게 함(도구마다 `readOnlyHint`나 `destructiveHint` 표시)
  - `list_keys`: 내 키를 `{{TAG}}`로, 키마다 갈 수 있는 호스트와 위치와 함께 보여 줌(값은 보여 주지 않음). 도구 목록 자체는 모두에게 같아서, 누구의 키도 클라이언트나 디렉터리 목록에 드러나지 않음
  - `open_key_manager`: 키 관리 페이지 링크
- **MCP 프롬프트** `admin`: Claude Code에서 `/mcp__secret-proxy__admin`
- **가입·접속:** OAuth 2.1 ([`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider)). 동의 화면 → GitHub 로그인. 처음 로그인하면 가입됩니다(만든 지 30일 지난 GitHub 계정만)
- **`/admin`** (사용자): 내 키 추가·수정·삭제, 키 보호(처음 들어오면 켤지 고름: 키 파일은 항상, 패스키·비밀번호·이 브라우저 기억은 선택), 오늘 사용량, 연결된 에이전트 보기·끊기, 계정 삭제
- **`/admin/operator`** (운영자): 사용자 목록, 키 개수, 사용량, 정지·해제. 키 값과 도메인은 보이지 않음
- **`/`**: 서비스 안내, 신뢰 안내(보호를 켠 계정은 운영자도 키를 열 수 없다는 점, 켜지 않은 계정은 운영자를 믿어야 한다는 점), 이용 규칙
- **`/security`**: 사용자용 보안 안내(무엇을 막고 무엇을 못 막는지, 보안 테스트 결과). `SECURITY_CONTACT`(이메일 주소나 `https://` 주소)를 설정하면 보안 신고 창구가 함께 나옵니다. 없으면 `CONTACT`를 씁니다
- **`/privacy`, `/terms`**: 개인정보 처리방침과 이용약관(4개 언어, 한국어판 우선). 한국 개인정보 보호법과 GDPR 기준. 운영자 이름과 연락처는 `OPERATOR_NAME`, `CONTACT` 설정에서 가져오며, 비어 있으면 "아직 설정되지 않음"으로 나옵니다. 코드가 수집하거나 보관하는 것을 바꾸면 `src/legal-privacy.ts`도 함께 고치고 `LEGAL_EFFECTIVE`를 올리세요

## 보안 설계

| 위험 | 대응 |
|---|---|
| 다른 사용자의 키 사용 | 키는 사용자별 KV 항목(`secrets:v2:<GitHub 숫자 ID>`)에 저장, 호출은 토큰 주인의 키만 사용 |
| 키를 다른 도메인으로 보냄 | 키는 적어 둔 도메인이나 사용자가 승인한 주소로만 보냄(합쳐서 키마다 최대 10개). 처음 보는 주소는 막고 승인 대기에 올림(키마다 10개, 계정마다 50개까지, Durable Object에 저장해 KV 쓰기 없음). 승인은 승인 대기에 오른 정확한 주소 하나씩만, 로그인한 키 관리 화면에서만. 와일드카드, `co.uk` 같은 최상위 공개 도메인, IPv6 주소는 승인 대기에 올리지도 않음. 도메인을 직접 적을 때는 `*.com`, `*.co.uk`, `*.workers.dev`, `*.github.io`처럼 누구나 주소를 만들 수 있는 공개 도메인(Public Suffix List)에 거는 와일드카드, `co.uk` 같은 최상위 공개 도메인, IP 와일드카드는 거부. 회사가 운영하는 공개 도메인의 정확한 주소(`httpbin.org`, `github.io`)는 그 회사 자신의 사이트라 허용. IPv4는 정확한 주소만 |
| 오픈 프록시로 악용 | 태그 없는 호출도 그 사용자의 키가 갈 수 있는 주소(적어 둔 도메인과 승인한 주소)로만. 승인 대기 중인 주소는 세지 않음. 그 밖의 방어는 계정·서비스 호출 한도와 운영자 정지. URL 조각(`#` 뒤)의 태그는 보내지지 않으므로 거부. 사설 주소는 아래 SSRF 참고 |
| 리다이렉트로 우회 | `redirect: "manual"`, 따라가지 않음 |
| 평문 전송 | `http:`도 허용 (내부·개발용 API). 키가 네트워크에 평문으로 지나가므로 가능하면 `https:`를 쓰세요 |
| 키를 저장하는 API에 적어 다시 읽음 | 위치 기본값은 header만, url·body는 명시해야 함. 같은 태그는 한 요청에 한 번만 |
| 헤더로 우회 (`Host`, `X-Forwarded-*`, `Range` 등) | 라우팅·부분 읽기 헤더는 거부. 헤더 값은 ASCII만 받음 (런타임이 ASCII 아닌 헤더 값을 키째 로그에 남기기 때문) |
| 응답에 키가 섞여 나옴 | 응답은 `Content-Type`의 charset(또는 BOM)대로 읽음. 원문, URL/form/JSON 인코딩, base64(어느 위치든), hex, UTF-16/32 바이트, 대소문자 변형, **12자 이상 일부**까지 가림. 자르기 전에 가림 (본문, 응답 헤더, 오류 메시지) |
| 가려지는지 보고 키를 한 글자씩 맞히기 | AI가 요청에 직접 쓴 글자는 응답에 그대로 돌려줌 (맞힌 추측이든 틀린 추측이든 똑같이 보임). 진짜 키가 섞인 구간은 통째로 가림. 남는 위험: API가 받은 글자를 **다른 형태로 바꿔**(base64 등) 되돌려주는 경우는 막지 못함. 이런 호출은 한도에 세어지고, "지정한 도메인만" 키라면 그 도메인으로만 갈 수 있음 |
| 저장소(KV) 유출·변조 | AES-GCM, `MASTER_KEY`에서 사용자별 키 파생(HKDF). AAD에 사용자·태그·도메인·위치를 묶어서, KV에서 허용 도메인을 바꾸거나 남의 항목으로 옮기면 복호화 실패 |
| 운영자가 저장소와 비밀값으로 키를 엶 (키 보호를 켠 계정) | 계정마다 ECDH P-256 키 쌍. 개인 키는 32바이트 열쇠로만 감싸 저장: 키 파일(무작위), 비밀번호(PBKDF2-SHA-256 60만 회, 브라우저에서 계산), 패스키(WebAuthn PRF). 열쇠는 서버에 저장하지 않음. 키는 공개 키로 봉인(일회용 ECDH → HKDF → AES-GCM, AAD는 위와 같음). 끝 4자리만 `MASTER_KEY`로 따로 암호화 |
| 보호한 계정의 키를 에이전트가 씀 | 연결할 때 브라우저에서 한 번 잠금을 풀고, 개인 키를 OAuth grant의 props에 넣음(라이브러리가 에이전트 토큰에서 나온 키로 암호화, 토큰은 해시만 저장). 보호 전에 연결한 에이전트는 키를 쓰지 못하고 다시 연결하라는 안내를 받음 |
| 보호 기록·보호된 항목 바꿔치기 | 보호 기록과 보호된 항목마다 `MASTER_KEY`에서 파생한 키로 HMAC. 맞지 않으면 쓰지 않고 키 관리 화면에 표시 |
| 잠금 풀기 추측 | 방법과 상관없이 계정마다 하루 30번, 시도하기 전에 셈 |
| 관리 화면 탈취로 키 빼가기 | 키 값은 다시 보여주지 않음 (16자 이상일 때 끝 4자리만, 목록을 만들 때 복호화해서 계산하고 KV에는 평문으로 두지 않음). 도메인을 바꿀 때도 키를 다시 입력해야 함 |
| 계정 탈취·이름 재등록 | 계정은 GitHub 숫자 ID로 식별 (로그인 이름은 표시용) |
| 남용 (호출 폭주, 대량 가입) | 계정당 API 호출 분당 30회·하루 500회, MCP 요청(ping 등 포함) 하루 2000회, 저장·연결 하루 100회. 서비스 전체 API 호출 하루 5000회, 새 클라이언트 등록 하루 300회, 가입자 200명, 키 20개(키 하나 4096자까지). 가입 전 엔드포인트는 IP당 분당 20회. 30일 미만 GitHub 계정 가입 거부 |
| 정지·삭제 후에도 토큰 사용 | MCP 요청마다 계정 확인. 정지는 Durable Object에 기록돼 다음 호출부터 바로 적용. 정지 기록은 계정을 지워도 남고, 운영자 페이지의 "정지 기록"에서 해제할 수 있음 |
| 삭제 직후 재가입 | KV는 지운 값을 최대 1분쯤 돌려줄 수 있어서, 계정을 지우고 2분 동안은 같은 GitHub 계정으로 로그인할 수 없음 (KV를 읽기 전에 Durable Object에서 확인) |
| Confused deputy (OAuth) | GitHub로 넘어가기 전에 클라이언트별 동의 화면, 브라우저에 묶인 state, GitHub PKCE |
| SSRF | `global_fetch_strictly_public` 호환성 플래그로 사설·내부 주소에는 나가지 않음 (그래서 내부망 API에는 키를 쓸 수 없음: Cloudflare Tunnel 등으로 공개 주소를 붙여야 함) |

**운영자 신뢰:** 보호를 켠 계정은, 서버가 가진 저장소와 비밀값을 모두 써도 운영자가 키를 열 수 없습니다. 키를 여는 열쇠(키 파일, 비밀번호, 패스키)는 서버 어디에도 저장되지 않습니다. 막지 못하는 것: 운영자가 서버 코드나 저장된 데이터를 일부러 바꾸면 그 뒤에 쓰거나 저장한 키, 추측할 수 있는 비밀번호, 보호를 켜기 전에 저장한 키(예전 저장소 사본으로 열림, 키 관리 화면에 표시), 보호를 켜지 않은 계정(워커가 호출 순간 실제 키를 써야 하므로 운영자는 기술적으로 키에 접근할 수 있음). 랜딩 페이지와 `/security`에 같은 내용이 있습니다.

## 설정

### 1. GitHub OAuth App

GitHub → Settings → Developer settings → OAuth Apps → New OAuth App

- Homepage URL: `https://<워커 주소>`
- Authorization callback URL: `https://<워커 주소>/callback` (`/callback/admin`은 그 하위 경로라 따로 등록하지 않아도 됩니다)

### 2. Cloudflare

무료 플랜에서 동작합니다(Durable Object는 SQLite 백엔드).

```sh
npm install
npx wrangler login
npx wrangler kv namespace create secret-mcp-proxy-OAUTH_KV     # id를 wrangler.jsonc에
npx wrangler kv namespace create secret-mcp-proxy-SECRETS_KV   # id를 wrangler.jsonc에
# wrangler.jsonc의 vars.OPERATOR_GITHUB_IDS를 내 GitHub 숫자 ID로 (https://api.github.com/users/<아이디> 의 id)

npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put MASTER_KEY      # node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
npx wrangler secret put COOKIE_SECRET   # node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler deploy                     # 첫 배포 때 Durable Object 마이그레이션(v1)이 함께 적용됩니다
```

`MASTER_KEY`는 Cloudflare에서 다시 읽을 수 없습니다. 따로 백업하세요. 잃어버리면 모든 사용자가 키를 다시 입력해야 합니다.

한도는 `wrangler.jsonc`의 `vars`에 문자열로 넣어 바꿀 수 있습니다:
`MIN_GITHUB_ACCOUNT_AGE_DAYS`(30), `PER_MINUTE_LIMIT`(30), `DAILY_CALL_LIMIT`(500), `GLOBAL_DAILY_CALL_LIMIT`(5000), `MAX_USERS`(200), `MAX_TAGS_PER_USER`(20),
`MCP_DAILY_REQUEST_LIMIT`(2000), `DAILY_WRITE_LIMIT`(100), `DAILY_REGISTRATION_LIMIT`(300), `DAILY_CONNECT_LIMIT`(200).
같은 곳에 `SECURITY_CONTACT`를 넣으면 `/security`에 보안 신고 창구가 나옵니다.
공개하기 전에 `OPERATOR_NAME`(운영자 이름)과 `CONTACT`(이메일 주소나 `https://` 주소)를 꼭 넣으세요. 개인정보 처리방침에 책임자와 연락처로 나옵니다.

무료 플랜은 KV 읽기가 하루 10만 번, 쓰기가 하루 1000번이고 서비스 전체가 이것을 나눠 씁니다. 분당 한도만으로는 한 계정이 하루치를 다 쓸 수 있어서 하루 단위 한도를 따로 둡니다. MCP 요청 하나는 KV를 1~2번(토큰, 도구 호출이면 키 목록), Durable Object를 1~3번 부릅니다.

막지 못하는 것: 로그인하지 않은 사람이 아무 토큰으로 `/mcp`를 두드려도 토큰 확인에 KV 읽기가 한 번 쓰입니다. 이건 워커 요청 수 한도(하루 10만 번)와 같은 플랫폼 차원의 문제라, 필요하면 Cloudflare 대시보드의 WAF 속도 제한 규칙으로 막으세요. 토큰 갱신(`/oauth/token`)이 쓰는 KV 쓰기도 IP당 분당 한도로만 묶여 있습니다.

### 단일 사용자 버전에서 올리는 경우

예전 키 저장소(`secrets:v1`)와 `SECRETS_MAP`은 더 이상 읽지 않습니다. 키는 `/admin`에서 다시 등록하세요.
`ALLOWED_GITHUB_LOGIN` 변수는 `OPERATOR_GITHUB_IDS`로 바뀌었습니다.

### 3. 연결

MCP 클라이언트에 `https://<워커 주소>/mcp`를 추가합니다. 처음 연결할 때 동의 화면과 GitHub 로그인을 거칩니다.

```sh
claude mcp add --transport http secret-proxy https://<워커 주소>/mcp
```

키는 `https://<워커 주소>/admin`에서 추가합니다. **실제 키를 AI 대화에 붙여넣지 마세요.**

## 개발

```sh
npx vitest run        # 테스트: 사용량 카운터, 계정, 저장소, 키 가리기, MCP 호출 규칙, 관리·운영자 페이지, OAuth 전체 흐름(GitHub는 가짜 응답)
npx tsc --noEmit
node test/e2e/protection.e2e.mjs   # 키 보호 브라우저 검증: wrangler dev + Chromium(가상 패스키), 손으로 돌림
npm run dev           # .dev.vars 필요 (.dev.vars.example 참고, localhost용 GitHub OAuth App 별도)
```

| 파일 | 역할 |
|---|---|
| `src/index.ts` | 라우팅, OAuth 흐름, 가입 전 엔드포인트 레이트 리밋 |
| `src/accounts.ts` | 계정(가입 조건, 정지, 삭제, 목록) |
| `src/store.ts` | 사용자별 암호화 키 저장소, 도메인 검사 |
| `src/vault.ts`, `src/protection.ts`, `src/protection-ops.ts` | 키 보호: 암호 기본 함수, 보호 기록, 켜기·바꾸기·끄기 |
| `src/connect-unlock.ts` | 에이전트 연결 때 잠금 풀기 |
| `src/legal.ts`, `src/legal-privacy.ts`, `src/legal-terms.ts` | 개인정보 처리방침과 이용약관 |
| `src/client-vault.ts`, `src/protection-page.ts` | 브라우저 쪽 키 보호 화면과 잠금 풀기 |
| `src/mcp.ts` | MCP 엔드포인트와 프록시 규칙 |
| `src/redact.ts` | 응답에서 키 가리기 |
| `src/usage.ts` | 사용량·정지·가입자 수 Durable Object |
| `src/admin.ts`, `src/admin-page.ts` | `/admin` API와 페이지 |
| `src/operator.ts` | `/admin/operator` |
| `src/config.ts` | 한도와 운영자 설정 |

## 라이선스

[Functional Source License 1.1 (FSL-1.1-ALv2)](LICENSE.md). 코드를 읽고, 고치고, 직접 띄워 쓰는 것은 자유롭지만, 이 서비스와 경쟁하는 상용 서비스를 만드는 데는 쓸 수 없습니다. 각 버전은 공개 2년 뒤 Apache 2.0으로 바뀝니다.
