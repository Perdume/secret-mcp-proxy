/**
 * The privacy policy, one document per language with the same sections (see legal.ts). The Korean version applies
 * where they differ. Written for Korea's Personal Information Protection Act and the EU's GDPR.
 */

import type { Locale } from './i18n';
import type { LegalDoc } from './legal';

const CLOUDFLARE_PRIVACY = '<a href="https://www.cloudflare.com/privacypolicy/">cloudflare.com/privacypolicy</a>';
const KOREA_HELP = [
	'<a href="https://www.kopico.go.kr">www.kopico.go.kr</a>',
	'<a href="https://privacy.kisa.or.kr">privacy.kisa.or.kr</a>',
	'<a href="https://www.spo.go.kr">www.spo.go.kr</a>',
	'<a href="https://ecrm.police.go.kr">ecrm.police.go.kr</a>',
];

const ko: LegalDoc = {
	title: '개인정보 처리방침 — Secret MCP Proxy',
	heading: '개인정보 처리방침',
	lede: '이 방침은 Secret MCP Proxy(이하 "서비스")가 어떤 개인정보를 왜 처리하고, 얼마나 보관하며, 누가 함께 처리하는지, 그리고 이용자가 가진 권리를 설명합니다. 한국 「개인정보 보호법」과, 유럽연합 이용자를 위해 GDPR에 맞추어 작성했습니다. 시행일: {effective}.',
	sections: [
		{
			id: 'controller',
			heading: '개인정보 보호책임자',
			body: ['서비스를 운영하고 이용자의 개인정보를 책임지는 사람은 {operator}입니다(「개인정보 보호법」상 개인정보 보호책임자, GDPR상 컨트롤러). 연락처: {contact}'],
		},
		{
			id: 'collect',
			heading: '처리하는 개인정보',
			body: [
				{
					list: [
						'<strong>GitHub로 로그인할 때:</strong> GitHub 사용자 번호(ID)와 사용자 이름. GitHub 계정이 만들어진 날짜도 받지만, 최소 계정 나이를 확인하는 데 한 번 쓰고 보관하지 않습니다. GitHub에 어떤 권한도 요청하지 않으므로 이메일 주소, 저장소, 비공개 정보는 받지 않습니다.',
						'<strong>계정:</strong> 가입한 날짜, 이용 정지 여부.',
						'<strong>키:</strong> 저장한 API 키(암호화한 형태), 키의 태그 이름, 허용한 도메인, 저장한 시각, 그리고 키 관리에서 키를 구분하기 위한 키의 마지막 4글자. 키 보호를 켜면 계정의 공개키와 잠금 해제 방법을 감싼 형태(패스키 이름과 ID 포함)도 보관합니다. 키 파일, 비밀번호, 패스키가 만드는 값은 잠금을 풀 때 메모리에서만 쓰이고 저장되지 않습니다.',
						'<strong>연결한 에이전트:</strong> 이용자가 허용한 연결, 그리고 에이전트가 스스로 등록한 정보(이름, 웹사이트, 돌아갈 주소). 접근 토큰은 해시하거나 암호화한 형태로만 보관합니다.',
						'<strong>이용 기록:</strong> 계정의 분당·일별 호출 수와 요청 수, 각 키가 승인받았거나 승인을 기다리는 API 도메인.',
						'<strong>요청 로그:</strong> 에이전트가 보낸 요청마다 요청 종류, 도구 이름, 사용자 번호, 호출한 API 도메인, 에이전트 프로그램 이름(User-Agent)의 앞 80글자. 서비스를 실행하는 Cloudflare도 서비스로 들어온 각 요청의 주소, 방식, 헤더(쿠키와 인증 정보는 지움), 결과, 시각을 기록하며, 이 기록에는 IP 주소가 들어 있을 수 있습니다. API 호출 내용과 그 응답은 저장하지 않습니다.',
						'<strong>쿠키와 브라우저 저장소:</strong> 아래 "쿠키와 브라우저 저장소"를 보세요.',
					],
				},
				'IP 주소와 국가는 주소별 요청 수 제한과 페이지 언어 선택에도 쓰이지만, 서비스가 따로 저장하지는 않습니다.',
			],
		},
		{
			id: 'purpose',
			heading: '처리 목적',
			body: [
				{
					list: [
						'서비스 제공: 로그인, 키 보관, 이용자가 허용한 도메인으로 가는 에이전트 호출에 키 넣기, 에이전트 연결. (이용자와의 계약을 이행하는 데 필요한 처리, GDPR 제6조 제1항 b호)',
						'안전한 운영과 한도 관리: 요청 수 제한, 일일 한도, 오류와 악용을 찾기 위한 로그, 이용 정지. (안전한 서비스를 운영할 정당한 이익, GDPR 제6조 제1항 f호)',
					],
				},
				'광고에 쓰거나, 팔거나, 이용자를 분석하는 데 쓰지 않습니다. 사이트에는 분석 도구나 추적 스크립트가 없습니다.',
			],
		},
		{
			id: 'retention',
			heading: '보관 기간과 파기',
			body: [
				{
					list: [
						'계정, 키, 보호 정보, 에이전트 연결: 이용자가 지우거나 계정을 삭제할 때까지. 30일 동안 쓰지 않은 에이전트 로그인은 만료됩니다.',
						'일별 이용 횟수: 30일.',
						'요청 로그: Cloudflare가 7일 동안 보관합니다.',
						'계정을 삭제하면 키, 보호 정보, 에이전트 연결, 승인한 도메인, 이용 기록, 계정 정보를 바로 지웁니다. 남는 것은 그날의 이용 횟수와, 남은 연결을 거절하기 위한 "삭제된 계정" 표시이며, 같은 GitHub 계정으로 다시 가입할 때까지 남습니다.',
						'악용으로 이용 정지된 계정: GitHub 사용자 번호, 사용자 이름, 정지한 날짜를 정지가 풀릴 때까지 보관하며, 계정을 삭제해도 남습니다.',
					],
				},
				'보관 기간이 끝나거나 삭제 요청을 받으면 지체 없이, 복구할 수 없도록 저장소에서 지웁니다. 종이 기록은 없습니다.',
			],
		},
		{
			id: 'sharing',
			heading: '처리 위탁과 제공',
			body: [
				{
					list: [
						'<strong>Cloudflare, Inc.</strong>: 서비스를 실행하고 위의 모든 정보를 저장합니다(Workers, KV 저장소, Durable Objects, 로그). 서비스 실행과 데이터 저장을 위탁합니다. 아래 "국외 이전"을 보세요.',
						'<strong>GitHub, Inc.</strong>: 로그인을 처리합니다. 위의 정보를 GitHub에서 받을 뿐, 그 밖에 이용자에 관한 정보를 GitHub에 보내지 않습니다.',
						'<strong>이용자가 호출하는 API:</strong> 에이전트가 호출하면 서비스는 이용자의 키와 요청을 이용자가 허용한 API 도메인으로 보냅니다. 이용자의 지시에 따른 전송이며, 해당 제공자의 개인정보 처리방침이 적용됩니다.',
					],
				},
				'그 밖에는 누구에게도 개인정보를 제공하지 않으며, 팔거나 빌려주지 않습니다.',
			],
		},
		{
			id: 'transfer',
			heading: '국외 이전',
			body: [
				'서비스 제공 계약을 이행하기 위해 개인정보를 Cloudflare가 국외에서 저장하고 처리합니다.',
				{
					list: [
						`이전받는 자: Cloudflare, Inc. (개인정보 처리방침과 연락처: ${CLOUDFLARE_PRIVACY})`,
						'이전되는 국가: 미국 및 Cloudflare가 네트워크를 운영하는 그 밖의 국가',
						'이전 항목: 위 "처리하는 개인정보"에 적은 모든 정보',
						'이전 시기와 방법: 서비스를 이용할 때마다 네트워크를 통해 전송',
						'이전 목적: 서비스 실행과 데이터 저장',
						'보유 기간: 위 "보관 기간과 파기"에 적은 대로',
					],
				},
				'이 이전 없이는 서비스를 운영할 수 없습니다. 원하지 않으면 가입하지 않거나 계정을 삭제하세요.',
			],
		},
		{
			id: 'cookies',
			heading: '쿠키와 브라우저 저장소',
			body: [
				{
					list: [
						'<code>lang</code>: 고른 언어. 1년.',
						'<code>__Host-admin-session</code>: 키 관리 로그인 유지. 8시간.',
						'<code>__Host-admin-login</code>: GitHub 로그인 단계 보호. 10분.',
						'<code>__Host-connect-unlock</code>: 키 잠금을 푸는 동안 에이전트 연결을 붙잡아 둠. 10분.',
						'브라우저 저장소("이 브라우저 기억하기"를 고른 경우에만): 이 브라우저가 대신 잠금을 풀 수 있도록 키 파일을 보관합니다. 잠금을 풀 때만 서비스로 보내집니다. 키 관리에서 잊게 하거나, 브라우저에서 이 사이트의 데이터를 지우면 사라집니다.',
					],
				},
				'모두 서비스가 동작하는 데 필요한 것이며, 광고나 추적 쿠키는 없습니다. 브라우저에서 쿠키를 막을 수 있지만, 그러면 로그인할 수 없습니다.',
			],
		},
		{
			id: 'rights',
			heading: '이용자의 권리와 행사 방법',
			body: [
				{
					list: [
						'확인과 삭제: 키 관리에서 키와 연결한 에이전트를 볼 수 있고, 언제든 키를 지우거나 에이전트 연결을 끊거나 계정 전체를 삭제할 수 있습니다.',
						'그 밖의 열람, 정정, 처리 정지 요청이나 문의는 {contact}로 보내세요. 10일 안에 답합니다. 저장한 키 값은 설계상 다시 보여 주지 않으므로 열람 결과에도 들어가지 않습니다.',
						'법정대리인 등 이용자가 위임한 사람도 이 요청을 할 수 있습니다.',
						'유럽연합 이용자는 GDPR에 따른 열람, 정정, 삭제, 처리 제한, 이동, 반대의 권리와, 자국 개인정보 감독기관에 불만을 제기할 권리도 있습니다.',
					],
				},
			],
		},
		{
			id: 'children',
			heading: '만 14세 미만 아동',
			body: ['만 14세 미만은 서비스를 이용할 수 없습니다. 만 14세 미만의 정보를 알면서 수집하지 않으며, 그런 계정임을 알게 되면 삭제합니다.'],
		},
		{
			id: 'security',
			heading: '안전성 확보 조치',
			body: [
				{
					list: [
						'키는 저장하기 전에 암호화합니다(AES-GCM). 키 보호를 켜면 운영자도 열 수 없도록 봉인합니다. 자세한 내용은 <a href="/security">보안</a>을 보세요.',
						'접근 토큰은 해시하거나 암호화해서만 보관하고, 모든 연결은 HTTPS를 씁니다.',
						'저장된 데이터에는 운영자의 Cloudflare 계정으로만 접근할 수 있습니다.',
						'요청 수 제한과 일일 한도로 악용을 막습니다.',
					],
				},
			],
		},
		{
			id: 'remedies',
			heading: '권익 침해 구제',
			body: [
				'개인정보 침해에 관한 상담이나 구제가 필요하면 아래 기관에도 문의할 수 있습니다.',
				{
					list: [
						`개인정보분쟁조정위원회: 1833-6972, ${KOREA_HELP[0]}`,
						`개인정보침해신고센터(한국인터넷진흥원): 118, ${KOREA_HELP[1]}`,
						`대검찰청: 1301, ${KOREA_HELP[2]}`,
						`경찰청: 182, ${KOREA_HELP[3]}`,
					],
				},
			],
		},
		{
			id: 'changes',
			heading: '방침 변경',
			body: ['바뀐 내용은 새 시행일과 함께 시행 7일 전까지 이 페이지에 알립니다. 이용자에게 불리한 변경은 30일 전까지 알립니다.'],
		},
		{
			id: 'language',
			heading: '언어',
			body: ['이 방침은 한국어, 영어, 일본어, 중국어로 제공합니다. 서로 다를 때는 한국어판이 적용됩니다.'],
		},
	],
};

const en: LegalDoc = {
	title: 'Privacy policy — Secret MCP Proxy',
	heading: 'Privacy policy',
	lede: 'This policy explains what personal data Secret MCP Proxy ("the service") handles and why, how long it is kept, who else handles it, and your rights. It is written to meet Korea\'s Personal Information Protection Act and, for users in the European Union, the GDPR. Effective {effective}.',
	sections: [
		{
			id: 'controller',
			heading: 'Who is responsible',
			body: ['The service is run by {operator}, who is responsible for your personal data (the person in charge of personal information protection under Korean law, and the controller under the GDPR). Contact: {contact}'],
		},
		{
			id: 'collect',
			heading: 'What we collect',
			body: [
				{
					list: [
						"<strong>From GitHub, when you sign in:</strong> your GitHub user ID and username. GitHub also tells us when your GitHub account was created; we use that once to check the minimum account age and don't keep it. We ask GitHub for no permissions, so we never receive your email address, your repositories or anything private.",
						'<strong>Your account:</strong> the date you signed up, and whether the account is suspended.',
						'<strong>Your keys:</strong> each API key you save, encrypted; its tag name, allowed domains and when you saved it; and its last 4 characters, so the key manager can tell keys apart. With key protection on, also your account\'s public key and your unlock methods in wrapped form (passkey names and IDs included). Your key file, your password and what your passkey produces are used only in memory to unlock, and are never stored.',
						'<strong>Connected agents:</strong> the connections you approve, and what each agent registers about itself (its name, website and return addresses). Access tokens are stored only hashed or encrypted.',
						'<strong>Usage:</strong> how many calls and requests your account made per minute and per day, and which API domains each key has been approved for or is waiting on.',
						"<strong>Request logs:</strong> for each request from an agent: the kind of request, the tool name, your user ID, the API domain called, and the first 80 characters of the agent's program name (User-Agent). Cloudflare, which runs the service, also records each request to the service: its address, method, headers (with cookies and credentials removed), result and time. These records can include your IP address. The contents of your API calls and their responses are not stored.",
						'<strong>Cookies and browser storage:</strong> see "Cookies and browser storage" below.',
					],
				},
				"Your IP address and country are also used to limit requests per address and to choose the page language, but the service doesn't store them.",
			],
		},
		{
			id: 'purpose',
			heading: 'Why we use it',
			body: [
				{
					list: [
						'To provide the service: signing you in, keeping your keys, putting them into the calls your agents make to the domains you allow, and connecting agents. (Needed to perform our agreement with you; GDPR Art. 6(1)(b).)',
						'To keep the service safe and within its limits: rate limits, daily budgets, logs for finding faults and abuse, and suspensions. (Our legitimate interest in running a safe service; GDPR Art. 6(1)(f).)',
					],
				},
				"We don't use your data for advertising, sell it, or build profiles from it. The site has no analytics or tracking scripts.",
			],
		},
		{
			id: 'retention',
			heading: 'How long we keep it',
			body: [
				{
					list: [
						"Your account, keys, protection data and agent connections: until you delete them or your account. An agent's sign-in expires if it isn't used for 30 days.",
						'Daily usage counts: 30 days.',
						'Request logs: 7 days, kept by Cloudflare.',
						'When you delete your account, your keys, protection data, agent connections, approved domains, usage history and account details are erased at once. What stays is that day\'s usage count and a note that the account was deleted, so that its leftover connections are refused, until the same GitHub account signs up again.',
						'If an account is suspended for abuse: its GitHub user ID, username and the date, until the suspension is lifted, even if the account is deleted.',
					],
				},
				"When a period ends or you ask us to delete something, we erase it from storage without delay so that it can't be restored. There are no paper records.",
			],
		},
		{
			id: 'sharing',
			heading: 'Who else handles it',
			body: [
				{
					list: [
						'<strong>Cloudflare, Inc.</strong> runs the service and stores all of the data above (Workers, KV storage, Durable Objects, logs), on our behalf. See "Transfer outside Korea" below.',
						'<strong>GitHub, Inc.</strong> signs you in. We receive the data above from GitHub and send GitHub nothing else about you.',
						"<strong>The APIs you call:</strong> when your agent makes a call, the service sends your key and the request to the API domain you allowed. You direct this transfer, and that provider's own privacy policy applies.",
					],
				},
				"No one else receives your personal data. We don't sell or rent it.",
			],
		},
		{
			id: 'transfer',
			heading: 'Transfer outside Korea',
			body: [
				'To provide the service you signed up for, your data is stored and processed outside Korea by Cloudflare.',
				{
					list: [
						`Recipient: Cloudflare, Inc. (privacy policy and contact: ${CLOUDFLARE_PRIVACY})`,
						'Countries: the United States and the other countries where Cloudflare runs its network',
						'What: all the data listed under "What we collect"',
						'When and how: over the network, each time you use the service',
						'Why: to run the service and store its data',
						'How long: as set out under "How long we keep it"',
					],
				},
				"The service can't run without this transfer. If you don't want it, don't sign up, or delete your account.",
			],
		},
		{
			id: 'cookies',
			heading: 'Cookies and browser storage',
			body: [
				{
					list: [
						'<code>lang</code>: the language you picked. 1 year.',
						'<code>__Host-admin-session</code>: keeps you signed in to the key manager. 8 hours.',
						'<code>__Host-admin-login</code>: protects the GitHub sign-in step. 10 minutes.',
						"<code>__Host-connect-unlock</code>: holds an agent's connection while you unlock your keys. 10 minutes.",
						'Browser storage, only if you choose "Remember this browser": your key file, kept in this browser so that it can unlock for you. It is sent to the service only to unlock. To remove it, forget this browser in the key manager, or clear this site\'s data in your browser.',
					],
				},
				"All of these are needed for the service to work; there are no advertising or tracking cookies. You can block cookies in your browser, but then you can't sign in.",
			],
		},
		{
			id: 'rights',
			heading: 'Your rights and how to use them',
			body: [
				{
					list: [
						'See and delete: the key manager shows your keys and connected agents. You can delete any key, disconnect any agent or delete your whole account there at any time.',
						"For anything else, such as seeing your data, correcting it, stopping some processing, or a question, contact {contact}. We reply within 10 days. Saved key values are never shown again, by design, so they aren't part of what we can show you.",
						'Someone you authorize, such as a legal representative, can make these requests for you.',
						'In the European Union you also have the rights of access, rectification, erasure, restriction, portability and objection under the GDPR, and the right to complain to your data protection authority.',
					],
				},
			],
		},
		{
			id: 'children',
			heading: 'Children',
			body: ["The service is not for anyone under 14. We don't knowingly collect their data, and we delete an account we learn belongs to someone under 14."],
		},
		{
			id: 'security',
			heading: 'How we protect it',
			body: [
				{
					list: [
						"Keys are encrypted (AES-GCM) before they are stored. With key protection on, they are sealed so that the operator can't open them. See <a href=\"/security\">Security</a>.",
						'Access tokens are stored only hashed or encrypted, and every connection uses HTTPS.',
						"Only the operator's Cloudflare account can reach the stored data.",
						'Rate limits and daily budgets hold back abuse.',
					],
				},
			],
		},
		{
			id: 'remedies',
			heading: 'Where else to get help (Korea)',
			body: [
				'For advice or a remedy for a privacy problem, you can also contact:',
				{
					list: [
						`Personal Information Dispute Mediation Committee: 1833-6972, ${KOREA_HELP[0]}`,
						`Personal Information Infringement Report Center (KISA): 118, ${KOREA_HELP[1]}`,
						`Supreme Prosecutors' Office: 1301, ${KOREA_HELP[2]}`,
						`Korean National Police Agency: 182, ${KOREA_HELP[3]}`,
					],
				},
			],
		},
		{
			id: 'changes',
			heading: 'Changes to this policy',
			body: ['Changes are posted here with a new effective date at least 7 days before they take effect, or 30 days before if a change is against your interests.'],
		},
		{
			id: 'language',
			heading: 'Language',
			body: ['This policy is published in Korean, English, Japanese and Chinese. If they differ, the Korean version applies.'],
		},
	],
};

const ja: LegalDoc = {
	title: 'プライバシーポリシー — Secret MCP Proxy',
	heading: 'プライバシーポリシー',
	lede: 'このポリシーは、Secret MCP Proxy（以下「本サービス」）がどのような個人情報をなぜ扱い、どれだけの期間保管し、誰がともに扱うのか、そして利用者の権利を説明します。韓国の個人情報保護法と、欧州連合の利用者のためにGDPRに沿って作成しています。施行日：{effective}。',
	sections: [
		{
			id: 'controller',
			heading: '責任者',
			body: ['本サービスを運営し、利用者の個人情報に責任を負うのは {operator} です（韓国の個人情報保護法上の個人情報保護責任者、GDPR上の管理者）。連絡先：{contact}'],
		},
		{
			id: 'collect',
			heading: '扱う個人情報',
			body: [
				{
					list: [
						'<strong>GitHubでログインするとき：</strong>GitHubのユーザー番号（ID）とユーザー名。GitHubアカウントの作成日も受け取りますが、最低アカウント年数の確認に一度使うだけで保管しません。GitHubに権限を一切求めないため、メールアドレス、リポジトリ、非公開の情報は受け取りません。',
						'<strong>アカウント：</strong>登録日と、利用停止中かどうか。',
						'<strong>キー：</strong>保存したAPIキー（暗号化した形）、キーのタグ名、許可したドメイン、保存した日時、そしてキー管理でキーを見分けるためのキーの最後の4文字。キー保護をオンにすると、アカウントの公開鍵と、ロック解除方法を包んだ形（パスキーの名前とIDを含む）も保管します。キーファイル、パスワード、パスキーが生成する値は、ロック解除のときにメモリ上でのみ使われ、保存されません。',
						'<strong>接続したエージェント：</strong>利用者が許可した接続と、エージェントが自ら登録した情報（名前、ウェブサイト、戻り先のアドレス）。アクセストークンはハッシュ化または暗号化した形でのみ保管します。',
						'<strong>利用記録：</strong>アカウントの1分ごと・1日ごとの呼び出し数とリクエスト数、各キーが承認済みまたは承認待ちのAPIドメイン。',
						'<strong>リクエストログ：</strong>エージェントからのリクエストごとに、リクエストの種類、ツール名、ユーザー番号、呼び出したAPIドメイン、エージェントのプログラム名（User-Agent）の先頭80文字。本サービスを実行するCloudflareも、本サービスへの各リクエストのアドレス、メソッド、ヘッダー（Cookieと認証情報は除去）、結果、時刻を記録し、この記録にはIPアドレスが含まれることがあります。API呼び出しの内容とその応答は保存しません。',
						'<strong>Cookieとブラウザーのストレージ：</strong>下の「Cookieとブラウザーのストレージ」をご覧ください。',
					],
				},
				'IPアドレスと国は、アドレスごとのリクエスト数の制限とページの言語選択にも使われますが、本サービスは保存しません。',
			],
		},
		{
			id: 'purpose',
			heading: '利用目的',
			body: [
				{
					list: [
						'サービスの提供：ログイン、キーの保管、利用者が許可したドメインへのエージェントの呼び出しへのキーの挿入、エージェントの接続。（利用者との契約の履行に必要な処理。GDPR第6条第1項(b)）',
						'安全な運営と上限の管理：リクエスト数の制限、1日の上限、障害と不正利用を見つけるためのログ、利用停止。（安全なサービスを運営する正当な利益。GDPR第6条第1項(f)）',
					],
				},
				'広告への利用、販売、利用者の分析は行いません。サイトには分析ツールや追跡スクリプトはありません。',
			],
		},
		{
			id: 'retention',
			heading: '保管期間と削除',
			body: [
				{
					list: [
						'アカウント、キー、保護情報、エージェントの接続：利用者が削除するか、アカウントを削除するまで。30日間使われなかったエージェントのログインは失効します。',
						'1日ごとの利用回数：30日。',
						'リクエストログ：Cloudflareが7日間保管します。',
						'アカウントを削除すると、キー、保護情報、エージェントの接続、承認したドメイン、利用記録、アカウント情報をすぐに消去します。残るのはその日の利用回数と、残った接続を拒否するための「削除済みアカウント」の印で、同じGitHubアカウントで再登録するまで残ります。',
						'不正利用で利用停止したアカウント：GitHubのユーザー番号、ユーザー名、停止した日付を、停止が解除されるまで保管します。アカウントを削除しても残ります。',
					],
				},
				'保管期間が終わるか削除の依頼を受けたときは、遅滞なく、復元できないようにストレージから消去します。紙の記録はありません。',
			],
		},
		{
			id: 'sharing',
			heading: '委託と提供',
			body: [
				{
					list: [
						'<strong>Cloudflare, Inc.</strong>：本サービスを実行し、上記のすべての情報を保存します（Workers、KVストレージ、Durable Objects、ログ）。サービスの実行とデータの保存を委託しています。下の「国外への移転」をご覧ください。',
						'<strong>GitHub, Inc.</strong>：ログインを処理します。上記の情報をGitHubから受け取るだけで、それ以外に利用者に関する情報をGitHubに送りません。',
						'<strong>利用者が呼び出すAPI：</strong>エージェントが呼び出すと、本サービスは利用者のキーとリクエストを、利用者が許可したAPIドメインに送ります。利用者の指示による送信であり、その提供者のプライバシーポリシーが適用されます。',
					],
				},
				'それ以外の誰にも個人情報を提供せず、販売や貸し出しもしません。',
			],
		},
		{
			id: 'transfer',
			heading: '国外への移転',
			body: [
				'本サービスの提供契約を履行するため、個人情報はCloudflareによって韓国の国外で保存・処理されます。',
				{
					list: [
						`移転先：Cloudflare, Inc.（プライバシーポリシーと連絡先：${CLOUDFLARE_PRIVACY}）`,
						'移転先の国：米国、およびCloudflareがネットワークを運営するその他の国',
						'移転する項目：上の「扱う個人情報」に記載したすべての情報',
						'移転の時期と方法：本サービスを利用するたびに、ネットワークを通じて送信',
						'移転の目的：サービスの実行とデータの保存',
						'保有期間：上の「保管期間と削除」に記載したとおり',
					],
				},
				'この移転なしには本サービスを運営できません。望まない場合は、登録しないか、アカウントを削除してください。',
			],
		},
		{
			id: 'cookies',
			heading: 'Cookieとブラウザーのストレージ',
			body: [
				{
					list: [
						'<code>lang</code>：選んだ言語。1年。',
						'<code>__Host-admin-session</code>：キー管理のログインを保ちます。8時間。',
						'<code>__Host-admin-login</code>：GitHubログインの手順を守ります。10分。',
						'<code>__Host-connect-unlock</code>：キーのロックを解除する間、エージェントの接続を保持します。10分。',
						'ブラウザーのストレージ（「このブラウザーを記憶する」を選んだ場合のみ）：このブラウザーが代わりにロックを解除できるよう、キーファイルを保管します。本サービスに送られるのはロック解除のときだけです。キー管理でこのブラウザーを忘れさせるか、ブラウザーでこのサイトのデータを消去すると消えます。',
					],
				},
				'いずれも本サービスの動作に必要なもので、広告や追跡のCookieはありません。ブラウザーでCookieをブロックできますが、その場合ログインできません。',
			],
		},
		{
			id: 'rights',
			heading: '利用者の権利と行使方法',
			body: [
				{
					list: [
						'確認と削除：キー管理でキーと接続したエージェントを確認でき、いつでもキーの削除、エージェントの切断、アカウント全体の削除ができます。',
						'それ以外の開示、訂正、処理の停止の依頼や問い合わせは {contact} までお送りください。10日以内に回答します。保存したキーの値は設計上二度と表示しないため、開示の内容にも含まれません。',
						'法定代理人など、利用者が委任した人もこれらの依頼ができます。',
						'欧州連合の利用者には、GDPRに基づくアクセス、訂正、消去、処理の制限、データポータビリティ、異議の権利と、自国のデータ保護機関に苦情を申し立てる権利もあります。',
					],
				},
			],
		},
		{
			id: 'children',
			heading: '14歳未満の子ども',
			body: ['14歳未満の方は本サービスを利用できません。14歳未満の方の情報を知りながら収集することはなく、そのようなアカウントだと分かった場合は削除します。'],
		},
		{
			id: 'security',
			heading: '安全管理措置',
			body: [
				{
					list: [
						'キーは保存する前に暗号化します（AES-GCM）。キー保護をオンにすると、運営者も開けないように封印します。詳しくは<a href="/security">セキュリティ</a>をご覧ください。',
						'アクセストークンはハッシュ化または暗号化してのみ保管し、すべての通信にHTTPSを使います。',
						'保存したデータには運営者のCloudflareアカウントからしかアクセスできません。',
						'リクエスト数の制限と1日の上限で不正利用を抑えます。',
					],
				},
			],
		},
		{
			id: 'remedies',
			heading: '権利侵害の救済（韓国）',
			body: [
				'個人情報の侵害について相談や救済が必要な場合は、次の機関にも問い合わせできます。',
				{
					list: [
						`個人情報紛争調整委員会：1833-6972、${KOREA_HELP[0]}`,
						`個人情報侵害申告センター（韓国インターネット振興院）：118、${KOREA_HELP[1]}`,
						`大検察庁：1301、${KOREA_HELP[2]}`,
						`警察庁：182、${KOREA_HELP[3]}`,
					],
				},
			],
		},
		{
			id: 'changes',
			heading: 'ポリシーの変更',
			body: ['変更は新しい施行日とともに、施行の7日前までにこのページでお知らせします。利用者に不利な変更は30日前までにお知らせします。'],
		},
		{
			id: 'language',
			heading: '言語',
			body: ['このポリシーは韓国語、英語、日本語、中国語で提供します。内容が異なる場合は韓国語版が適用されます。'],
		},
	],
};

const zh: LegalDoc = {
	title: '隐私政策 — Secret MCP Proxy',
	heading: '隐私政策',
	lede: '本政策说明 Secret MCP Proxy（以下简称“本服务”）处理哪些个人信息、为什么处理、保存多久、还有谁参与处理，以及你拥有的权利。本政策依据韩国《个人信息保护法》编写，并为欧盟用户参照 GDPR。生效日期：{effective}。',
	sections: [
		{
			id: 'controller',
			heading: '负责人',
			body: ['运营本服务并对你的个人信息负责的是 {operator}（韩国《个人信息保护法》规定的个人信息保护负责人，GDPR 规定的控制者）。联系方式：{contact}'],
		},
		{
			id: 'collect',
			heading: '处理的个人信息',
			body: [
				{
					list: [
						'<strong>使用 GitHub 登录时：</strong>你的 GitHub 用户编号（ID）和用户名。GitHub 也会告诉我们你的 GitHub 账户创建日期，我们只用它检查一次最低账户年龄，不会保存。我们不向 GitHub 申请任何权限，因此不会收到你的电子邮件地址、代码仓库或任何非公开信息。',
						'<strong>账户：</strong>注册日期，以及账户是否被停用。',
						'<strong>密钥：</strong>你保存的 API 密钥（加密后）、密钥的标签名、允许的域名、保存时间，以及用于在密钥管理中区分密钥的最后 4 个字符。开启密钥保护后，还会保存账户的公钥和封装后的解锁方式（包括通行密钥的名称和 ID）。密钥文件、密码以及通行密钥生成的值只在解锁时于内存中使用，不会被保存。',
						'<strong>已连接的代理：</strong>你批准的连接，以及代理自行登记的信息（名称、网站和返回地址）。访问令牌只以哈希或加密形式保存。',
						'<strong>使用记录：</strong>你的账户每分钟和每天的调用次数与请求次数，以及每个密钥已获批准或正在等待批准的 API 域名。',
						'<strong>请求日志：</strong>代理发来的每个请求的请求类型、工具名称、你的用户编号、所调用的 API 域名，以及代理程序名称（User-Agent）的前 80 个字符。运行本服务的 Cloudflare 也会记录发往本服务的每个请求的地址、方法、请求头（已去除 Cookie 和认证信息）、结果和时间，这些记录中可能包含你的 IP 地址。API 调用的内容及其响应不会被保存。',
						'<strong>Cookie 和浏览器存储：</strong>见下文“Cookie 和浏览器存储”。',
					],
				},
				'IP 地址和国家还用于按地址限制请求次数和选择页面语言，但本服务不会保存它们。',
			],
		},
		{
			id: 'purpose',
			heading: '使用目的',
			body: [
				{
					list: [
						'提供服务：登录、保存密钥、把密钥放入代理发往你所允许域名的调用中，以及连接代理。（履行与你的协议所必需；GDPR 第 6 条第 1 款 (b) 项）',
						'安全运营与额度管理：请求次数限制、每日额度、用于发现故障和滥用的日志，以及停用账户。（运营安全服务的正当利益；GDPR 第 6 条第 1 款 (f) 项）',
					],
				},
				'我们不会将你的信息用于广告、出售或用于分析你。网站没有任何分析或跟踪脚本。',
			],
		},
		{
			id: 'retention',
			heading: '保存期限与销毁',
			body: [
				{
					list: [
						'账户、密钥、保护信息和代理连接：保存到你删除它们或删除账户为止。30 天未使用的代理登录会失效。',
						'每日使用次数：30 天。',
						'请求日志：由 Cloudflare 保存 7 天。',
						'删除账户后，密钥、保护信息、代理连接、已批准的域名、使用记录和账户信息会立即删除。保留的只有当天的使用次数，以及用于拒绝残留连接的“已删除账户”标记，直到同一个 GitHub 账户再次注册为止。',
						'因滥用而被停用的账户：保存其 GitHub 用户编号、用户名和停用日期，直到解除停用为止，即使账户被删除也会保留。',
					],
				},
				'保存期限届满或收到删除请求时，我们会立即从存储中删除，且无法恢复。没有纸质记录。',
			],
		},
		{
			id: 'sharing',
			heading: '委托处理与提供',
			body: [
				{
					list: [
						'<strong>Cloudflare, Inc.</strong>：运行本服务并保存上述全部信息（Workers、KV 存储、Durable Objects、日志），受托负责服务运行和数据保存。见下文“向韩国境外转移”。',
						'<strong>GitHub, Inc.</strong>：处理登录。我们只从 GitHub 接收上述信息，不会向 GitHub 发送任何其他有关你的信息。',
						'<strong>你调用的 API：</strong>代理发起调用时，本服务会把你的密钥和请求发送到你允许的 API 域名。这是按你的指示进行的传输，适用该提供方自己的隐私政策。',
					],
				},
				'除此之外，我们不会向任何人提供你的个人信息，也不会出售或出租。',
			],
		},
		{
			id: 'transfer',
			heading: '向韩国境外转移',
			body: [
				'为履行提供本服务的协议，你的个人信息由 Cloudflare 在韩国境外保存和处理。',
				{
					list: [
						`接收方：Cloudflare, Inc.（隐私政策与联系方式：${CLOUDFLARE_PRIVACY}）`,
						'转移目的地：美国，以及 Cloudflare 运营网络的其他国家',
						'转移的项目：上文“处理的个人信息”所列的全部信息',
						'转移的时间与方式：每次使用本服务时，通过网络传输',
						'转移目的：运行服务和保存数据',
						'保存期限：如上文“保存期限与销毁”所述',
					],
				},
				'没有这项转移，本服务就无法运行。如果你不希望这样，请不要注册，或删除你的账户。',
			],
		},
		{
			id: 'cookies',
			heading: 'Cookie 和浏览器存储',
			body: [
				{
					list: [
						'<code>lang</code>：你选择的语言。1 年。',
						'<code>__Host-admin-session</code>：保持密钥管理的登录状态。8 小时。',
						'<code>__Host-admin-login</code>：保护 GitHub 登录步骤。10 分钟。',
						'<code>__Host-connect-unlock</code>：在你解锁密钥期间保留代理的连接。10 分钟。',
						'浏览器存储（仅在你选择“记住此浏览器”时）：保存你的密钥文件，以便此浏览器替你解锁。只有在解锁时才会发送给本服务。在密钥管理中让此浏览器忘记它，或在浏览器中清除本网站的数据，即可删除。',
					],
				},
				'以上都是本服务运行所必需的，没有广告或跟踪 Cookie。你可以在浏览器中阻止 Cookie，但那样将无法登录。',
			],
		},
		{
			id: 'rights',
			heading: '你的权利及行使方式',
			body: [
				{
					list: [
						'查看与删除：在密钥管理中可以查看你的密钥和已连接的代理，并可随时删除任一密钥、断开任一代理或删除整个账户。',
						'如需查阅或更正信息、停止部分处理或其他咨询，请联系 {contact}。我们会在 10 天内答复。按设计，已保存的密钥值不会再次显示，因此也不包括在查阅结果中。',
						'法定代理人等你授权的人也可以代你提出这些请求。',
						'欧盟用户还享有 GDPR 规定的访问、更正、删除、限制处理、可携带和反对的权利，以及向所在国数据保护机构投诉的权利。',
					],
				},
			],
		},
		{
			id: 'children',
			heading: '未满 14 岁的儿童',
			body: ['未满 14 岁者不得使用本服务。我们不会在知情的情况下收集其信息；一旦得知某账户属于未满 14 岁者，我们会将其删除。'],
		},
		{
			id: 'security',
			heading: '安全措施',
			body: [
				{
					list: [
						'密钥在保存前会加密（AES-GCM）。开启密钥保护后，密钥会被封存，连运营者也无法打开。详见<a href="/security">安全</a>。',
						'访问令牌只以哈希或加密形式保存，所有连接都使用 HTTPS。',
						'只有运营者的 Cloudflare 账户才能访问保存的数据。',
						'请求次数限制和每日额度可以遏制滥用。',
					],
				},
			],
		},
		{
			id: 'remedies',
			heading: '权益受损时的救济（韩国）',
			body: [
				'如需就个人信息受侵害寻求咨询或救济，也可以联系以下机构：',
				{
					list: [
						`个人信息纠纷调解委员会：1833-6972，${KOREA_HELP[0]}`,
						`个人信息侵害举报中心（韩国互联网振兴院）：118，${KOREA_HELP[1]}`,
						`大检察厅：1301，${KOREA_HELP[2]}`,
						`警察厅：182，${KOREA_HELP[3]}`,
					],
				},
			],
		},
		{
			id: 'changes',
			heading: '政策变更',
			body: ['变更内容会连同新的生效日期，至少在生效前 7 天于本页公布；对你不利的变更至少提前 30 天公布。'],
		},
		{
			id: 'language',
			heading: '语言',
			body: ['本政策提供韩语、英语、日语和中文版本。各版本内容不一致时，以韩语版为准。'],
		},
	],
};

export const PRIVACY: Record<Locale, LegalDoc> = { ko, en, ja, zh };
