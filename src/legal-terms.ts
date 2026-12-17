/**
 * The terms of service, one document per language with the same sections (see legal.ts). The Korean version
 * applies where they differ; Korean law governs.
 */

import type { Locale } from './i18n';
import type { LegalDoc } from './legal';

const ko: LegalDoc = {
	title: '이용약관 — Secret MCP Proxy',
	heading: '이용약관',
	lede: '이 약관은 Secret MCP Proxy(이하 "서비스")를 운영하는 {operator}와 이용자 사이의 약속입니다. 가입하거나 에이전트를 연결하면 이 약관에 동의한 것으로 봅니다. 시행일: {effective}.',
	sections: [
		{
			id: 'service',
			heading: '서비스',
			body: ['서비스는 이용자의 API 키를 보관하고, 이용자가 허용한 도메인에 한해 AI 에이전트가 하는 호출에 키를 넣어 줍니다. 무료 베타 서비스이며, 사용자 수, 호출 수, 요청 수에 한도가 있습니다(<a href="/">첫 페이지</a> 참고). 기능과 한도는 바뀔 수 있습니다.'],
		},
		{
			id: 'eligibility',
			heading: '이용 자격',
			body: ['만 14세 이상이어야 하며, 최소 계정 나이를 채운 GitHub 계정으로 로그인해야 합니다.'],
		},
		{
			id: 'yours',
			heading: '이용자의 책임',
			body: [
				{
					list: [
						'GitHub 계정, 키 파일, 비밀번호, 패스키를 안전하게 지키세요. 이것을 가진 사람은 서비스를 통해 이용자의 키를 쓸 수 있습니다.',
						'쓸 권한이 있는 키만 저장하고, 그 키를 발급한 API 제공자의 약관을 지키세요. 키를 다른 서비스에 맡기는 것을 허용하지 않는 제공자도 있으며, 이는 이용자와 그 제공자 사이의 문제입니다.',
						'이용자의 키로 에이전트가 한 호출과, 그에 따라 API 제공자가 청구하는 요금은 이용자가 책임집니다.',
					],
				},
			],
		},
		{
			id: 'prohibited',
			heading: '금지 행위',
			body: [
				{
					list: [
						'법을 어기는 행위, 서비스를 이용해 다른 서비스를 공격하거나 탐색하거나 스팸을 보내거나 과부하를 일으키는 행위',
						'서비스의 한도를 우회하거나, 다른 이용자의 정보에 접근하거나, 보안을 뚫으려는 행위. 보안 문제를 찾으면 <a href="/security">보안</a> 페이지에 적힌 방법으로 알려 주세요.',
						'서비스를 자기 것처럼 다른 사람에게 되팔거나 제공하는 행위',
						'다른 이용자의 서비스 이용을 방해하는 행위',
					],
				},
			],
		},
		{
			id: 'suspension',
			heading: '이용 정지와 종료',
			body: [
				{
					list: [
						'운영자는 약관을 어기거나 서비스나 다른 사람을 위험하게 하는 계정을 정지하거나 삭제할 수 있으며, 필요하면 미리 알리지 않을 수 있습니다.',
						'이용자는 키 관리에서 언제든 계정을 삭제할 수 있습니다.',
						'운영자는 서비스를 끝낼 수 있으며, 가능하면 30일 전에 사이트에 알립니다. 저장한 키 값은 설계상 다시 꺼낼 수 없으니, 필요하면 키를 발급한 곳에서 새로 발급받으세요.',
					],
				},
			],
		},
		{
			id: 'protection',
			heading: '키 보호',
			body: ['키 보호를 켜고 잠금을 푸는 방법을 모두 잃으면, 운영자를 포함해 누구도 키를 열 수 없습니다. 키를 발급한 곳에서 새로 발급받으세요.'],
		},
		{
			id: 'warranty',
			heading: '보증하지 않는 것',
			body: ['서비스는 무료로, 있는 그대로 제공됩니다. 법이 허용하는 범위에서, 서비스가 늘 이용 가능하거나 오류가 없거나 특정 목적에 맞는다는 것, 저장한 데이터가 사라지지 않는다는 것을 보증하지 않습니다.'],
		},
		{
			id: 'liability',
			heading: '책임의 한계',
			body: ['법이 허용하는 범위에서, 운영자는 간접 손해나 결과적 손해, 이용자의 키로 한 호출에 대해 API 제공자가 청구하는 요금, 운영자의 고의나 중대한 과실 없이 키가 유출되어 생긴 손해를 책임지지 않습니다. 이 약관의 어떤 내용도 고의나 중대한 과실에 대한 책임, 또는 법이 제한을 허용하지 않는 책임을 제한하지 않습니다.'],
		},
		{
			id: 'changes',
			heading: '약관 변경',
			body: ['바뀐 약관은 새 시행일과 함께 시행 7일 전까지, 이용자에게 불리한 변경은 30일 전까지 이 페이지에 알립니다. 동의하지 않으면 그 전에 계정을 삭제할 수 있으며, 시행일 뒤에도 계속 이용하면 바뀐 약관에 동의한 것으로 봅니다.'],
		},
		{
			id: 'law',
			heading: '준거법과 분쟁',
			body: ['이 약관에는 대한민국 법이 적용되며, 분쟁은 「민사소송법」에 따른 관할 법원에서 다룹니다. 다른 나라의 소비자는 그 나라의 강행 법규가 주는 보호를 그대로 받습니다.'],
		},
		{
			id: 'contact',
			heading: '문의',
			body: ['문의: {contact}. 개인정보 처리에 관해서는 <a href="/privacy">개인정보 처리방침</a>을 보세요.'],
		},
		{
			id: 'language',
			heading: '언어',
			body: ['이 약관은 한국어, 영어, 일본어, 중국어로 제공합니다. 서로 다를 때는 한국어판이 적용됩니다.'],
		},
	],
};

const en: LegalDoc = {
	title: 'Terms of service — Secret MCP Proxy',
	heading: 'Terms of service',
	lede: 'These terms are the agreement between you and {operator}, who runs Secret MCP Proxy ("the service"). By signing up or connecting an agent, you accept them. Effective {effective}.',
	sections: [
		{
			id: 'service',
			heading: 'The service',
			body: ['The service keeps your API keys and puts them into the calls your AI agents make, only for the domains you allow. It is free and in beta, and it has limits on users, calls and requests, shown on the <a href="/">home page</a>. Its features and limits may change.'],
		},
		{
			id: 'eligibility',
			heading: 'Who can use it',
			body: ['You must be 14 or older and sign in with a GitHub account that meets the minimum account age.'],
		},
		{
			id: 'yours',
			heading: 'Your responsibilities',
			body: [
				{
					list: [
						'Keep your GitHub account, key file, password and passkeys safe. Anyone who has them can use your keys through the service.',
						"Save only keys you are allowed to use, and follow the terms of the API providers that issued them. Some providers don't allow giving keys to another service; that is between you and them.",
						'You are responsible for the calls your agents make with your keys, including any charges from the API provider.',
					],
				},
			],
		},
		{
			id: 'prohibited',
			heading: 'What you may not do',
			body: [
				{
					list: [
						'Break the law, or use the service to attack, scan, spam or overload other services.',
						"Try to get around the service's limits, reach other users' data or break its security. If you find a security problem, report it as the <a href=\"/security\">Security</a> page describes.",
						'Resell the service, or offer it to others as your own.',
						"Interfere with other users' use of the service.",
					],
				},
			],
		},
		{
			id: 'suspension',
			heading: 'Suspension and ending',
			body: [
				{
					list: [
						'The operator may suspend or delete an account that breaks these terms or puts the service or others at risk, without notice where needed.',
						'You can delete your account at any time in the key manager.',
						"The operator may end the service and, where possible, will announce it on the site at least 30 days ahead. Saved key values can't be read back, by design, so issue new keys from their providers if you need them.",
					],
				},
			],
		},
		{
			id: 'protection',
			heading: 'Key protection',
			body: ['If you turn key protection on and lose every way to unlock it, no one, including the operator, can open your keys. Issue new keys from their providers.'],
		},
		{
			id: 'warranty',
			heading: 'No warranty',
			body: ["The service is provided free and as is. To the extent the law allows, there is no guarantee that it will always be available, free of errors or fit for a particular purpose, or that saved data won't be lost."],
		},
		{
			id: 'liability',
			heading: 'Liability',
			body: ["To the extent the law allows, the operator is not liable for indirect or consequential damages, for charges from API providers for calls made with your keys, or for losses from keys leaked without the operator's intent or gross negligence. Nothing in these terms limits liability for intent or gross negligence, or any liability the law doesn't allow to be limited."],
		},
		{
			id: 'changes',
			heading: 'Changes to these terms',
			body: ["Changes are posted here with a new effective date at least 7 days before they take effect, or 30 days before if a change is against your interests. If you don't agree, you can delete your account before then; using the service after that means you accept the change."],
		},
		{
			id: 'law',
			heading: 'Law and disputes',
			body: ["These terms are governed by the laws of the Republic of Korea, and disputes go to the court that has jurisdiction under Korea's Civil Procedure Act. If you are a consumer in another country, you keep the protection of its mandatory laws."],
		},
		{
			id: 'contact',
			heading: 'Contact',
			body: ['Contact: {contact}. For how personal data is handled, see the <a href="/privacy">privacy policy</a>.'],
		},
		{
			id: 'language',
			heading: 'Language',
			body: ['These terms are published in Korean, English, Japanese and Chinese. If they differ, the Korean version applies.'],
		},
	],
};

const ja: LegalDoc = {
	title: '利用規約 — Secret MCP Proxy',
	heading: '利用規約',
	lede: 'この規約は、Secret MCP Proxy（以下「本サービス」）を運営する {operator} と利用者との間の取り決めです。登録するかエージェントを接続すると、この規約に同意したものとみなします。施行日：{effective}。',
	sections: [
		{
			id: 'service',
			heading: '本サービス',
			body: ['本サービスは利用者のAPIキーを保管し、利用者が許可したドメインに限り、AIエージェントが行う呼び出しにキーを挿入します。無料のベータ版で、ユーザー数、呼び出し数、リクエスト数に上限があります（<a href="/">トップページ</a>参照）。機能と上限は変わることがあります。'],
		},
		{
			id: 'eligibility',
			heading: '利用資格',
			body: ['14歳以上で、最低アカウント年数を満たすGitHubアカウントでログインする必要があります。'],
		},
		{
			id: 'yours',
			heading: '利用者の責任',
			body: [
				{
					list: [
						'GitHubアカウント、キーファイル、パスワード、パスキーを安全に保ってください。これらを持つ人は、本サービスを通じて利用者のキーを使えます。',
						'使う権限のあるキーだけを保存し、そのキーを発行したAPI提供者の規約を守ってください。キーを他のサービスに預けることを認めない提供者もあり、それは利用者とその提供者との間の問題です。',
						'利用者のキーでエージェントが行った呼び出しと、それに対してAPI提供者が請求する料金は、利用者の責任です。',
					],
				},
			],
		},
		{
			id: 'prohibited',
			heading: '禁止事項',
			body: [
				{
					list: [
						'法律に違反すること、本サービスを使って他のサービスを攻撃、探索、スパム送信、過負荷にすること',
						'本サービスの上限を回避すること、他の利用者の情報にアクセスすること、セキュリティを破ろうとすること。セキュリティの問題を見つけたら、<a href="/security">セキュリティ</a>のページに書かれた方法でお知らせください。',
						'本サービスを再販すること、または自分のものとして他人に提供すること',
						'他の利用者による本サービスの利用を妨げること',
					],
				},
			],
		},
		{
			id: 'suspension',
			heading: '利用停止と終了',
			body: [
				{
					list: [
						'運営者は、この規約に違反したり、本サービスや他者を危険にさらしたりするアカウントを停止または削除でき、必要な場合は事前に通知しないことがあります。',
						'利用者はキー管理からいつでもアカウントを削除できます。',
						'運営者は本サービスを終了することがあり、可能な場合は30日前までにサイトでお知らせします。保存したキーの値は設計上取り出せないため、必要ならキーの発行元で新しく発行してください。',
					],
				},
			],
		},
		{
			id: 'protection',
			heading: 'キー保護',
			body: ['キー保護をオンにしてロック解除の方法をすべて失うと、運営者を含め誰もキーを開けません。キーの発行元で新しく発行してください。'],
		},
		{
			id: 'warranty',
			heading: '保証しないこと',
			body: ['本サービスは無料で、現状のまま提供されます。法律が許す範囲で、本サービスが常に利用できること、エラーがないこと、特定の目的に適すること、保存したデータが失われないことを保証しません。'],
		},
		{
			id: 'liability',
			heading: '責任の制限',
			body: ['法律が許す範囲で、運営者は、間接損害や結果的損害、利用者のキーで行われた呼び出しに対してAPI提供者が請求する料金、運営者の故意または重大な過失によらずにキーが漏れたことによる損害について責任を負いません。この規約のいかなる内容も、故意または重大な過失による責任、または法律が制限を認めない責任を制限するものではありません。'],
		},
		{
			id: 'changes',
			heading: '規約の変更',
			body: ['変更後の規約は、新しい施行日とともに施行の7日前までに、利用者に不利な変更は30日前までに、このページでお知らせします。同意しない場合はそれまでにアカウントを削除でき、施行日以降も利用を続けると変更後の規約に同意したものとみなします。'],
		},
		{
			id: 'law',
			heading: '準拠法と紛争',
			body: ['この規約には大韓民国の法律が適用され、紛争は韓国の民事訴訟法に基づく管轄裁判所で扱います。他国の消費者は、その国の強行法規による保護をそのまま受けます。'],
		},
		{
			id: 'contact',
			heading: 'お問い合わせ',
			body: ['お問い合わせ：{contact}。個人情報の取り扱いについては<a href="/privacy">プライバシーポリシー</a>をご覧ください。'],
		},
		{
			id: 'language',
			heading: '言語',
			body: ['この規約は韓国語、英語、日本語、中国語で提供します。内容が異なる場合は韓国語版が適用されます。'],
		},
	],
};

const zh: LegalDoc = {
	title: '服务条款 — Secret MCP Proxy',
	heading: '服务条款',
	lede: '本条款是你与运营 Secret MCP Proxy（以下简称“本服务”）的 {operator} 之间的协议。注册或连接代理即表示你接受本条款。生效日期：{effective}。',
	sections: [
		{
			id: 'service',
			heading: '本服务',
			body: ['本服务保存你的 API 密钥，并且只在你允许的域名范围内，把密钥放入你的 AI 代理发起的调用中。本服务免费，处于测试阶段，对用户数、调用次数和请求次数设有上限（见<a href="/">首页</a>）。功能和上限可能会变化。'],
		},
		{
			id: 'eligibility',
			heading: '使用资格',
			body: ['你必须年满 14 岁，并使用满足最低账户年龄的 GitHub 账户登录。'],
		},
		{
			id: 'yours',
			heading: '你的责任',
			body: [
				{
					list: [
						'请妥善保管你的 GitHub 账户、密钥文件、密码和通行密钥。持有它们的人可以通过本服务使用你的密钥。',
						'只保存你有权使用的密钥，并遵守签发这些密钥的 API 提供方的条款。有些提供方不允许把密钥交给其他服务，这是你与该提供方之间的事。',
						'你的代理用你的密钥发起的调用，以及 API 提供方因此收取的费用，由你负责。',
					],
				},
			],
		},
		{
			id: 'prohibited',
			heading: '禁止行为',
			body: [
				{
					list: [
						'违反法律，或利用本服务攻击、扫描其他服务、向其发送垃圾信息或使其过载',
						'试图绕过本服务的上限、访问其他用户的信息或破坏其安全。如发现安全问题，请按<a href="/security">安全</a>页面所述方式报告。',
						'转售本服务，或把它当作自己的服务提供给他人',
						'妨碍其他用户使用本服务',
					],
				},
			],
		},
		{
			id: 'suspension',
			heading: '停用与终止',
			body: [
				{
					list: [
						'对于违反本条款或危及本服务或他人的账户，运营者可以停用或删除，必要时可不事先通知。',
						'你可以随时在密钥管理中删除你的账户。',
						'运营者可以终止本服务，并会尽可能提前 30 天在网站上公布。按设计，已保存的密钥值无法取回，如有需要，请向签发方重新签发密钥。',
					],
				},
			],
		},
		{
			id: 'protection',
			heading: '密钥保护',
			body: ['如果你开启了密钥保护并失去所有解锁方式，包括运营者在内，任何人都无法打开你的密钥。请向签发方重新签发密钥。'],
		},
		{
			id: 'warranty',
			heading: '不作保证',
			body: ['本服务免费并按现状提供。在法律允许的范围内，我们不保证本服务始终可用、没有错误或适合特定用途，也不保证保存的数据不会丢失。'],
		},
		{
			id: 'liability',
			heading: '责任限制',
			body: ['在法律允许的范围内，运营者不对间接损失或后果性损失、API 提供方因使用你的密钥发起的调用而收取的费用，以及并非因运营者的故意或重大过失导致密钥泄露所造成的损失承担责任。本条款的任何内容都不限制因故意或重大过失产生的责任，也不限制法律不允许限制的责任。'],
		},
		{
			id: 'changes',
			heading: '条款变更',
			body: ['变更后的条款会连同新的生效日期，至少在生效前 7 天于本页公布；对你不利的变更至少提前 30 天公布。如不同意，你可以在此之前删除账户；生效日之后继续使用本服务，即视为接受变更。'],
		},
		{
			id: 'law',
			heading: '适用法律与争议',
			body: ['本条款适用大韩民国法律，争议由依据韩国《民事诉讼法》具有管辖权的法院处理。其他国家的消费者仍享有其本国强制性法律给予的保护。'],
		},
		{
			id: 'contact',
			heading: '联系方式',
			body: ['联系方式：{contact}。关于个人信息的处理，请参阅<a href="/privacy">隐私政策</a>。'],
		},
		{
			id: 'language',
			heading: '语言',
			body: ['本条款提供韩语、英语、日语和中文版本。各版本内容不一致时，以韩语版为准。'],
		},
	],
};

export const TERMS: Record<Locale, LegalDoc> = { ko, en, ja, zh };
