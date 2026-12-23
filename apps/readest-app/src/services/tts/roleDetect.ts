import type { TTSRoleCharacter, TTSRoleGender, TTSRoleTable } from '@/types/book';
import { sanitizeAliases } from './roleAliases';

// Multi-role narration: rule-based speaker detection over the marks of a
// paragraph. Quotes are not reliable one sentence at a time, so the whole
// paragraph is scanned at once; an unterminated quote carries across paragraphs.
const OPEN_QUOTES = new Set(['“', '「', '『', '"']);
const CLOSE_QUOTES = new Set(['”', '」', '』', '"']);
const LEADING_CLOSE = /^[”」』"']/;
const QUOTE_RE = /[“”「」『』"]/;

// Speech verbs, shared by the forward (`洛伊说道：`) and backward (`……”洛伊说`)
// forms. `哼` alone is not one: `“哼。”洛伊认为…` would stop the forward match on
// an interjection and lose the name after it, so only `哼道` is listed.
// 嘟哝 sits beside 嘟囔/咕哝/嘀咕 — it was the one
// common form missing, so 「“臭小子。”王德贵先生嘟哝了一句」 carried no tag here
// either and the line fell to the generic dialogue voice when the AI answer was
// empty. Keep this list in step with `SPEECH_TAG_VERB` in roleAi.ts.
const SPEAK =
  '说|道|问|答|喊|叫|嚷|吼|回应|回答|追问|反|嘟囔|嘟哝|嘀咕|低声|轻声|笑道|叹道|冷笑|大声|咆哮|咆哮着|咯咯地笑|咯咯笑|笑|哼道|抱怨|插嘴|接着说|建议|提醒|打断|咕哝|低语|怒吼|嚷道';
const FORWARD_RE = new RegExp(`(.{0,24}?)(?:${SPEAK})`);
const BACKWARD_RE = new RegExp(`^[”」』"']\\s*(.{1,16}?)(?:${SPEAK})`);
const TAG_RE = new RegExp(`^(.{1,16}?)(?:${SPEAK})`);
// A lead-in (`那说话人将木板敲了几下，说道：`) has to be matched from the LAST
// speech verb backwards: matching from the front hits the `说` inside 说话人.
const LEAD_IN_RE = new RegExp(`^([\\s\\S]{1,24}?)(?:${SPEAK})$`);

// Cognitive verbs: a name followed by one of these is listening, not speaking.
// `想`/`心想` stay out — those tag inner monologue, where the person IS the
// speaker. `觉得` stays out too: `“嗯。”洛伊觉得有点奇怪。` is ambiguous.
const COG_VERBS = '认为|以为|知道|明白|发现|看出|听出|听说|意识到|注意到|猜想';
const OBSERVER_RE = new RegExp(`^(.{1,10}?)(?:${COG_VERBS})`);

// A sentence that is nothing but one interjection: `“哼。”`
const INTERJECTION_RE = /^[“「『"]?\s*([哼嗯哦噢啊唔呃嘿唉哎])\s*[。！？…!?.，,]*\s*[”」』"]?$/;

// A lead-in split into its own sentence carries the verb but no name
// (`唱道：`); the speaker is named one or two sentences earlier.
const BARE_TAG = /^(?:道|说|说道|唱道|问道|答道|念道|叫道|喊道|喝道|笑道|哭道|骂道)：$/;

const MALE_HINT =
  /(?:他(?!们)|大汉|汉子|男子|男人|少年|青年|老者|老头|老汉|公子|将军|大哥|兄弟|先生|师父|师傅|道人|僧人)/;
const FEMALE_HINT =
  /(?:她|女子|姑娘|妇人|少女|女人|老婆婆|婆婆|夫人|小姐|姐姐|妹妹|母亲|妻子|大娘|大嫂|侍女|尼姑)/;
const PERSON_NOUN =
  /(?:大汉|汉子|男人|男子|少年|青年|老者|老头|老汉|公子|将军|大哥|兄弟|女子|姑娘|妇人|少女|女人|老婆婆|婆婆|夫人|小姐|姐姐|妹妹|大娘|大嫂|侍女|尼姑|道人|僧人)/;

// A name right after one of these is the object of the sentence, not its
// subject: `劝钱十五喝了两杯`、`对赵啸天说道`.
const OBJECT_MARKER = /[对向跟和与朝冲给替把被劝叫让同问求请骂找]/;
const PRONOUN_ONLY = /^(他|她|他们|她们)\s*$/;
// fragments that satisfy the "name before a comma inside
// a quote" / "prefix before a speech verb" shapes but are ordinary words, not
// someone being addressed. Without this, `“什么，…`, `“一半一半，…`,
// `“学生们，…` and `他的名字` all became character cards. Genuine names such
// as 布莱克 / 洛伊 / 吴桐教授 contain none of these.
// Shared with roleCleanup: a card with one of these names must never be protected
// just because the word occurs in the text — the same rule that stops it being
// CREATED has to let an already-created one be CLEANED.
const NON_NAME_FRAGMENT =
  /(?:什么|怎么|怎样|为什么|谁|哪|哪里|哪儿|多少|一个|一半|两半|一名|一位|一群|这些|那些|这么|那么|如此|全部|大家|众人|人们|我们|你们|他们|她们|咱们|我不知|不知道|不知|的名字|的话|的时候|们$)/;

/** Whether a candidate name is a speech fragment, not a person (shared with cleanup). */
export const isNonNameFragment = (name: string): boolean => NON_NAME_FRAGMENT.test(name);

// A positive name-shape gate for the WEAK quote-first
// evidence only (`“洛伊，` = someone being addressed). `suggestCharacterNames`
// used to treat every quoted 2-8 chars before a comma as a name, so the first
// words of any line — 好像是这样/胡说/没有/最后/我知 — became character cards.
// This gate demands a plain, function-word-free 2-5 char run. It is deliberately
// NOT a surname whitelist: translated names (洛伊/莉娜/诺亚/马库斯) carry no
// surname from COMMON_SURNAMES and would be thrown away. The strong evidence
// paths (a name right before a speech verb, tags like `洛伊说`) keep the old
// fragment filters and do not need this gate — they already name the speaker.
//
// Keep the char set to genuine function words; adding a name character (多/先/
// 后/常/大) breaks real names such as 奥利多 / 王德贵先生.
const QUOTE_NAME_FUNCTION_CHARS = new Set(
  (
    '我你您他她它这那' +
    '是不没' +
    '的了着过于而被把给对向跟与因所以其此每各某们' +
    '吧呢吗啊哦嗯唉哎哼喂呀哇哟咳嘻呵嘿' +
    '什怎谁哪' +
    '说道问答喊叫嚷吼嘟囔咕低笑叹冷咆哮咯哼抱怨插嘴建议提醒打断认为知觉看见' +
    // Prompt rule 1: no pronouns / generic addresses. Prompt rule 4/10:
    // interjections, imperatives and address words are not names either.
    '别正在才刚就快慢请让给个每件些群位名不重要太很非常' +
    '幸亏最后好像似乎仿佛也许大概很太'
  ).split(''),
);

// An occupational/descriptive role (气象播音员 / 新闻播音员 / 观察者)
// is a job, not a person — the sentences call the speaker by that label, never
// by a name. A surname + title (吴桐教授 / 王德贵先生 / 冯姨父) IS a person:
// those are kept by the surname check below, so the two must not be conflated.
const DESCRIPTIVE_ROLE =
  /^(?:气象|新闻|广播|电视|现场|特约|驻外|当地|附近|一位|那个)?(?:播音员|观察者|报道员|记者|编辑|向导|服务员|管理员|发言人|主持人|解说员|摄影师|裁判员|售货员|售票员|驾驶员|飞行员|船员|侍者|仆人|守卫|卫兵)$/u;
const COMMON_TITLE = /(?:教授|先生|太太|夫人|小姐|姨父|叔叔|阿姨|师父|师傅|队长|将军|医生|老师)$/u;

// Descriptive designations (「披黑色斗篷的人」) are legitimate
// cards even though long. Keep them out of the "strongly impossible" bucket so
// a real cast member is never removed by cleanup.
const DESCRIPTIVE_DESIGNATION =
  /^.+?的(?:人|小老头|小老儿|小伙子|老头子|老太太|老太婆|老头|老者|老人|男子|男人|女子|女人|姑娘|少女|少年|青年|中年人|大汉|汉子|妇人|婆婆|先生|女士|阿姨|叔叔|大伯|大妈|婶婶|伙计|掌柜|孩子|男孩|女孩|士兵|军官|长官|官员|侍者|仆人|侍女|守卫|卫兵|司机|老板|老板娘|老师|学生|医生|大夫|护士|店主|小贩|家伙)$/u;

/**
 * A name that cannot be a person no matter what a stored answer says: a long
 * sentence fragment (>5 chars) or an occupational label, but never a
 * descriptive designation or a surname + title. Used by cleanup so a
 * stale speaker-map answer for such a card cannot protect it.
 */
export const isDescriptiveDesignation = (name: string): boolean =>
  DESCRIPTIVE_DESIGNATION.test(String(name || '').trim());

export const isImpossiblePersonName = (name: string): boolean => {
  const key = String(name || '').trim();
  if (isDescriptiveDesignation(key)) return false;
  if (isQuoteNameShape(key)) return false;
  return key.length > 5 || (DESCRIPTIVE_ROLE.test(key) && !COMMON_TITLE.test(key));
};

/** Whether a name has the plain proper-name shape the weak evidence paths need. */
export const isQuoteNameShape = (name: string): boolean => {
  const key = String(name || '').trim();
  // A single middle dot joins a translated name (汤姆·贝克 / 艾伦·布莱克)
  // — keep it, but no other punctuation and never two dots.
  const dotted = key.includes('·');
  if (dotted && (key.split('·').length !== 2 || key.length > 9)) return false;
  if (!dotted && (key.length < 2 || key.length > 5)) return false;
  if (/[，,。！？!?、；;：:“”「」『』"\s]/.test(key)) return false;
  if (dotted && /[，,。！？!?、；;：:“”「」『』"]/.test(key)) return false;
  // A dotted name is already marked as a transliteration: characters such as
  // 不/思 are function words in Chinese prose but ordinary syllables there.
  if (!dotted) {
    for (const ch of key) if (QUOTE_NAME_FUNCTION_CHARS.has(ch)) return false;
  }
  if (DESCRIPTIVE_ROLE.test(key) && !COMMON_TITLE.test(key)) return false;
  return true;
};

// A tag prefix can still carry the tail of a spoken line before the name
// (`“等等。”洛伊说。` → `“等等。”洛伊`). Only the run right before the verb is
// the name; take that last punctuation-free piece instead of the whole prefix.

// Inside an open quote block, a line like
// 「新闻播音员说到这里，咧嘴一笑。」 is the NARRATOR describing the speaker's
// gesture, not a word the speaker says. The quote block still owns the lines
// around it, but this line itself must go to the narration voice. Deliberately
// narrow: it needs a name/subject, a "说到这里 / 说着" lead, a comma and a
// gesture verb, and no quote mark of its own — so an in-quote line such as
// 「我说到这里，你就明白了」 (no gesture) stays dialogue.
const IN_QUOTE_GESTURE =
  /^[^\p{P}]{2,12}?(?:说到这里|说到这儿|说到此|说着)[，,][^。！？]{0,20}(?:一笑|笑了|摇头|点了点头|点点头|停顿|停了停|停了一下|看了|望了|叹了|挥了|摆了|抬眼|垂眼)[^。！？]*[。！？]?$/u;

/** A narrator's gesture line inside an open quote block — not spoken dialogue. */
export const isInQuoteGesture = (text: string): boolean => {
  const trimmed = String(text || '').trim();
  return !QUOTE_RE.test(trimmed) && IN_QUOTE_GESTURE.test(trimmed);
};

export interface RoleSentence {
  // The mark name inside the paragraph — the identity playback uses.
  name: string;
  text: string;
}

export interface DetectedRole {
  name: string;
  dialogue: boolean;
  roleId: string;
  tableId: string;
  gender: TTSRoleGender;
  // Quote block number: sentences inside one pair of quotes are one speaker.
  block: number;
  // Set when this sentence is explicitly NOT this character's: the narration
  // ties him to listening (`“哼。”洛伊认为…`). An AI answer naming him here is
  // dropped when it lands — the same veto applied per quote block.
  avoidId?: string;
}

export interface RoleDetectCarry {
  open: string | null;
  blockSeq: number;
  openBlock: number;
  // Blocks whose opening tag named someone outside the table (`那大汉道：`):
  // the rest of that block belongs to him, never to the previous speaker.
  blockUnknown: Map<number, boolean>;
  // who owns the quote that is still open, so the
  // paragraphs it runs over (verse lines carry no quote and no name at all)
  // keep his voice instead of dropping to the generic dialogue bucket.
  openSpeaker: { characterId: string; tableId: string; gender: TTSRoleGender } | null;
  // Counts the paragraphs this carry has seen; kept for diagnostics only.
  paragraphSeq: number;
}

export const createRoleDetectCarry = (): RoleDetectCarry => ({
  open: null,
  blockSeq: 0,
  openBlock: 0,
  blockUnknown: new Map(),
  openSpeaker: null,
  paragraphSeq: 0,
});

// a name's own characters say its gender when
// neither the sentence nor the cast does. `孙婷说道` in a book whose cast is not
// filled in has no gender anywhere, so the line fell to the generic-dialogue
// voice while the male lines around it got their bucket. The sets below are
// the name-final characters commonly used to tell female from male names (310 / 616 after
// dropping its function words and the one character both tables share). A hit
// only counts when the run starts with a surname: `她恼火地` and `那大汉` are
// not names, and reading them as one would invent a gender.
const COMMON_SURNAMES = new Set(
  '王李张刘陈杨黄吴赵周徐孙马朱胡林郭何高罗郑梁谢宋唐许邓冯韩曹曾彭萧蔡潘田董袁于余叶蒋杜苏魏程吕丁沈任姚卢傅钟姜崔谭廖范汪陆金石戴贾韦夏邱方侯邹熊孟秦白江阎薛尹段雷黎史龙陶贺顾毛郝龚邵万钱严赖覃洪武莫孔汤向常温康施文牛樊葛邢安齐易乔伍庞颜倪庄聂章鲁岳翟殷詹申欧耿关兰焦俞左柳甘祝包宁尚符舒阮柯纪梅童凌毕单季裴霍涂成苗谷盛曲翁冉骆蓝路游辛靳管柴蒙鲍华喻祁蒲房滕屈饶解牟艾尤阳穆农司卓古吉缪简车项连芦麦褚娄窦戚岑景党宫费卜冷晏席卫米柏宗瞿桂全佟应臧闵苟邬边卞姬师仇栾隋商刁沙荣巫寇桑甄丛仲虞敖巩明佘池查麻苑迟邝官封谈匡鞠惠荆乐翼郁胥南班储原栗燕楚鄢劳谌奚皮粟',
);
const COMPOUND_SURNAMES = new Set([
  '欧阳',
  '司马',
  '诸葛',
  '上官',
  '皇甫',
  '令狐',
  '慕容',
  '宇文',
  '长孙',
  '尉迟',
  '公孙',
  '端木',
  '独孤',
  '南宫',
  '东方',
  '西门',
  '夏侯',
  '万俟',
  '闻人',
  '澹台',
  '公冶',
  '濮阳',
  '淳于',
  '单于',
  '太叔',
  '申屠',
  '仲孙',
  '钟离',
  '鲜于',
  '轩辕',
  '司徒',
  '司空',
  '闾丘',
  '巫马',
  '公西',
  '颊孙',
  '壤驷',
  '公良',
  '漆雕',
  '乐正',
  '谷梁',
  '拓跋',
  '百里',
  '呼延',
  '东郭',
  '南门',
  '微生',
]);
const FEMALE_NAME_CHARS = new Set(
  '婷媛氏婕婧姝娴妮妹娜娥妍娟娣茵婉莎琴莲娇娅梅霞倩花茶莉菊翠茹姣薇囡萍蕊丽玲素兰淑蓉芬萱珍恬芹茜玫姿雯粉芷卉芯滢香菡琬馨蓓珊丝仙曼侠钗姑甜莹艳枚荷伶芊妃秀雅影燕英美彩蕙晴巧芳莺琼姬朵蔓樱漫容芝女绒怡玥静杏苒凤绮荟枝俐芙依菲盈语苹筱悠芸霜珠腊紫碧璇汐漪伊慧换瑶桃沫丹瑛洁桂梨苓月棉歆颖柔彤琳筠爱微雪梦瑄凝俏儿惠艾绘柠圆岚悦韵鸽蕾幼铃兮央妙诺虹璐恋仪菁米惜苗霏露苑荧红采玛麦吟含宛沁贞瑾欣闪环佩晶鲜秋柳诗盼净园舒芮叶珺音咏穗飘澜靓灵格蓝娃密招蜜嘎阿玉心葵扣敏萌引晚竹涵细颜单屏琪沙函连忆贝勤群色情钰目慈雁雨予淇莫优俞豆艮笑风缘真蕴尹冉早艺小亭欢绿妞鸾奶玟烟眉汝瞳菱针潞湾晞夕草銮羚宜纳芽云因子雲鱼尔范璠漩思朦橙愉榕唯喻沅爽皖',
);
const MALE_NAME_CHARS = new Set(
  '锴策罡焜标坡铖彪勃栋柱翔豪强滔虎鼎鹏猛铠阔魁韬鉴闯烽潮刚森洲城钢骥嵩震锋侃浩壮啸旺帅龙泰骁昊权钊铎豹翀骏亮勇皓楼山涛斌桓灏耿臣仓财峰峻煌镇序政铁统兵磊纲榜雄诚丞雍法昶宾霆挺威晟赐武朋键蛟滨枭超腾麟岗创拓冲骐翰昆凯博通乾岳竣植康达炯瀚军剑健呈坚梁雷港升生炜民州恺楷科河哲驰隆毅野盛湖泉勋展堃劲济川松振耀昂恒奎璋求攀锟航库冠征奇屹奔帝骋淞骅夫琨战彬巨彧东举高宽喆江庚堂蓬印伟基功良经轲翼舟祥铮深邦迅涌朔弘舜秉波钧积淦浚智源羿浪峥忠辉众团富丰寅任尧义致垒亨泽轶行敦委声杭北麒胜成谦孔际殿进志全旭炳章顶特程伯坤柏列吾起铭原昌占晖渊重宇曙发业巍周钟鸣旗谋裕衡力硕承拥国上飞赫彭杰付增洋申赞佑珩前骞玺晋禄佐禹次圣广厚天余录省甫建为帆锐劼中理跃纬观泓崇桥普福光璞聚俊用添名燚轩远佰鸿宏望庭衍炼首尚炎仁实治宸旻明仲陆校根响典兴扬嗣礼繁尊信流岐均伦樟位阳锁德鑫祯见常傲闻争郑辰甲欧保合图体顺土汉赟公庄霖忱朗逢竞启星遵现祖贵记主岸嵘石宪琛默胤岭友捷得家贺林游临集官煜寿永训选长延葛冶毕动宗齐大聪奥兆钦留修照朝鲁淳绍计克烈戈道枫元正玮初相锡玖恩伍庆芃其鹤久焱养善昭非唐谷万焰灼同臻洪继士世村加立铨仑铸昇棚烜苟焘号樑府逊敢海仕燊火舰操材登盟栓颢帮淮淏疆鲲渤坦宙社魏本水珲召浦传驹渠泳显怀茂澍斗学日冀来献应辽树木澎槐胡开卫季模安九里孝冬师农慰弛徽牧运纪领译备喜党沛干千地韩洵潘育昱未熠熹绪祁炀张丙布尘灯满池栩古钱定新文杨交六韦陵宝田乐廷颂人京让睿益郡袁愚革关',
);

// The last character of the given name is what carries the gender; a surname
// never does, which is why the run has to start with one.
export const nameGenderHint = (text: string): TTSRoleGender => {
  const plain = String(text || '')
    .replace(/[“”「」『』"]/g, ' ')
    .replace(/[^一-鿿]+/g, ' ');
  for (const piece of plain.split(' ')) {
    const run = piece.trim();
    if (run.length < 2 || run.length > 4) continue;
    const compound = run.length >= 3 && COMPOUND_SURNAMES.has(run.slice(0, 2));
    if (!compound && !COMMON_SURNAMES.has(run[0]!)) continue;
    const given = compound ? run.slice(2) : run.slice(1);
    if (!given) continue;
    const last = given[given.length - 1]!;
    if (FEMALE_NAME_CHARS.has(last)) return 'female';
    if (MALE_NAME_CHARS.has(last)) return 'male';
  }
  return '';
};

const genderFromText = (text: string): TTSRoleGender => {
  const value = String(text || '');
  if (FEMALE_HINT.test(value)) return 'female';
  if (MALE_HINT.test(value)) return 'male';
  return '';
};

// Scan this sentence's quotes: how many open, how many close, and what stays
// open for the next one. A `"` is both an opener and a closer: it opens when
// nothing is open and closes otherwise.
//
// quotes inside a parenthetical aside do
// not count. `还说小宝又学会了一个新词（“决不”）` is narration that mentions a
// word, not a line of dialogue — counting that `“` made the whole sentence
// dialogue and had it read by the generic-dialogue voice.
// Parentheses win over quotes because the asides are always commented on, never
// spoken: `（他喊道：“快走！”）` stays narration for the same reason.
const PAREN_OPEN = new Set(['（', '(']);
const PAREN_CLOSE = new Set(['）', ')']);

// The quote state left open after `text`, starting
// from `open`. Playback that starts at a mark in the MIDDLE of a paragraph sees
// only a suffix of it (foliate `from(range)` drops the earlier marks), so its
// entering state is whatever the skipped prefix left open — not the paragraph's
// trailing state. Used by TTSController to seed the carry of such a suffix.
export const quoteOpenAfterText = (text: string, open: string | null = null): string | null =>
  scanQuotes(quotedWordStripped(String(text || '')), open).nextOpen;

const scanQuotes = (text: string, open: string | null) => {
  let nextOpen = open;
  let opens = 0;
  let closes = 0;
  let parens = 0;
  for (const ch of String(text || '')) {
    if (PAREN_OPEN.has(ch)) {
      parens += 1;
      continue;
    }
    if (PAREN_CLOSE.has(ch)) {
      if (parens > 0) parens -= 1;
      continue;
    }
    if (parens > 0) continue;
    if (OPEN_QUOTES.has(ch)) {
      if (!nextOpen) {
        nextOpen = ch;
        opens += 1;
      } else if (ch === '"' && nextOpen === '"') {
        nextOpen = null;
        closes += 1;
      }
    } else if (CLOSE_QUOTES.has(ch)) {
      if (nextOpen) nextOpen = null;
      closes += 1;
    }
  }
  return { opens, closes, nextOpen };
};

// a short quote a WORD is quoted with, not a
// line somebody speaks. 「把听到“洛伊”名字的事告诉她」 opened a speech block on
// that `“`, so the whole narration sentence was dialogue — and the character
// named in it read it. The quoted word keeps its text (the
// name matcher still needs it); only its quote marks drop out of the scan.
// 称做/称作 are also "this word is CALLED X" —
// 「被称做“灵物”，不知这是什么意思」quotes a WORD, not dialogue. Without 称做
// the quote stayed open and the whole narration sentence read as a line.
const QUOTED_WORD_BEFORE =
  /(?:听到|听见|听说|提到|说起|说到|叫做|叫作|称做|称作|名叫|称为|所谓|写上|写着|念作)$/;
const QUOTED_WORD_AFTER = /^(?:这个名字|这个词|这几个字|这两个字|三个字|一词|二字|这词)/;
const QUOTED_WORD = /[“「『"]([^”」』"]{1,8})[”」』"]/g;

const quotedWordStripped = (text: string): string => {
  if (!text || !/[“「『"]/.test(text)) return text;
  // A quoted WORD inside brackets — 「新词（“决不”）」
  // — names a term, not a line. Its quote marks must not open a dialogue block,
  // or the narrator sentence gets attributed and read in a character's voice.
  // Replace the two quote marks with spaces, keeping the length stable.
  text = text.replace(/（[“「『]([^”」』]{1,8})[”」』]）/g, (_m, word: string) => `（ ${word} ）`);
  return text.replace(QUOTED_WORD, (whole: string, inner: string, offset: number, all: string) => {
    const before = all.slice(Math.max(0, offset - 4), offset);
    const after = all.slice(offset + whole.length, offset + whole.length + 6);
    return QUOTED_WORD_BEFORE.test(before) || QUOTED_WORD_AFTER.test(after) ? inner : whole;
  });
};

interface NameHit {
  characterId: string;
  tableId: string;
  gender: TTSRoleGender;
}

// a stored alias that describes somebody else must not be
// matched here either. Cleaning the list alone is not enough — playback reads the
// same `aliases` array, so 「赵啸天的妻子孙萍」 kept matching 孙萍's lines and gave
// them 赵啸天's voice long after the user "fixed" the card. The check is the one
// `roleAliases` applies everywhere; the MAIN name is never filtered (a character
// that exists must still be recognisable).
//
// Per-table memo: `tables` are immutable snapshots (the store rebuilds the table
// object on every edit), so the cache dies with the edit and costs one pass per
// table per edit — not one per sentence.
const aliasNameCache = new WeakMap<TTSRoleTable, Map<string, string[]>>();

const aliasNamesOf = (table: TTSRoleTable, character: TTSRoleCharacter): string[] => {
  let byId = aliasNameCache.get(table);
  if (!byId) {
    byId = new Map();
    aliasNameCache.set(table, byId);
  }
  const cached = byId.get(character.id);
  if (cached) return cached;
  const kept = sanitizeAliases(character.aliases, character, table.characters);
  byId.set(character.id, kept);
  return kept;
};

const namesOf = (character: TTSRoleCharacter, table: TTSRoleTable): string[] =>
  [character.name, ...aliasNamesOf(table, character)]
    .map((name) => String(name || '').trim())
    // Single-character names misfire far too often to be matched automatically.
    .filter((name) => name.length >= 2);

const hitOf = (character: { id: string; gender: TTSRoleGender }, table: TTSRoleTable): NameHit => ({
  characterId: character.id,
  tableId: table.id,
  gender: character.gender || '',
});

// Longest name wins, so a card that also lists `啸天` reports `赵啸天`.
const matchName = (text: string, tables: readonly TTSRoleTable[]): NameHit | null => {
  const haystack = String(text || '');
  let best: NameHit | null = null;
  let bestLength = 0;
  for (const table of tables) {
    for (const character of table.characters) {
      for (const name of namesOf(character, table)) {
        if (haystack.includes(name) && name.length > bestLength) {
          best = hitOf(character, table);
          bestLength = name.length;
        }
      }
    }
  }
  return best;
};

// Forward match takes the LEFTMOST name, not the longest: `赵啸天斟了酒，劝钱十五
// 喝了两杯，说道：` has two three-character names and only the first is the
// subject. Chinese fiction names the speaker at the start of the sentence.
const matchNameLeftmost = (text: string, tables: readonly TTSRoleTable[]): NameHit | null => {
  const haystack = String(text || '');
  let best: NameHit | null = null;
  let bestIndex = Infinity;
  let bestLength = 0;
  for (const table of tables) {
    for (const character of table.characters) {
      for (const name of namesOf(character, table)) {
        let from = 0;
        while (from <= haystack.length) {
          const at = haystack.indexOf(name, from);
          if (at < 0) break;
          from = at + 1;
          // Preceded by a preposition or causative: this is the object.
          if (at > 0 && OBJECT_MARKER.test(haystack[at - 1]!)) continue;
          if (at < bestIndex || (at === bestIndex && name.length > bestLength)) {
            bestIndex = at;
            bestLength = name.length;
            best = hitOf(character, table);
          }
        }
      }
    }
  }
  return best;
};

// The tag that follows a quote sits after the LAST closing quote
// (`“……”她说` → `她说`); a sentence that opens the quote itself starts with
// an opening quote, so the backward regex refuses it and the forward prefix
// keeps the whole quote. Everything before that quote is dialogue, not tag.
const afterLastCloseQuote = (text: string): string => {
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (CLOSE_QUOTES.has(text[i]!)) return text.slice(i + 1);
  }
  return '';
};

const pronounGender = (tag: string): TTSRoleGender => {
  const pronoun = PRONOUN_ONLY.exec(String(tag || '').trim());
  return pronoun ? (/她/.test(pronoun[1]!) ? 'female' : 'male') : ('' as TTSRoleGender);
};

// `她厉声说` / `他冷冷地说` — the pronoun is
// the subject of the tag, followed by the manner of speech. PRONOUN_ONLY wants
// the tag to be nothing but the pronoun, so `“没有，”她厉声说，“怎么了？”`
// resolved no gender at all: 「没有，」 was read by the default-female bucket and
// the second quote fell through to the generic-dialogue bucket, where a man read
// it. A short tail is accepted as long as it does not name
// somebody else — `“没有，”她旁边的那个男人说，` keeps resolving nobody.
const LEADING_PRONOUN = /^(他们|她们|他|她)/;
const pronounGenderLoose = (tag: string): TTSRoleGender => {
  const text = String(tag || '').trim();
  const strict = pronounGender(text);
  if (strict) return strict;
  const lead = LEADING_PRONOUN.exec(text);
  if (!lead) return '';
  const rest = text.slice(lead[0].length);
  if (rest.length > 8) return '';
  if (rest && (MALE_HINT.test(rest) || FEMALE_HINT.test(rest))) return '';
  return lead[0].includes('她') ? 'female' : 'male';
};

// `知道` 的 `道` is not a speech verb. The
// narration line 「王德贵先生不知道自己是不是该大胆地把听到“洛伊”名字的事
// 告诉她。」 stopped at that 道, took 「王德贵先生不知」 as the tag and was read
// in his voice. The check looks at the verb the pattern
// actually stopped on, so `说道` / `答道` / `笑道` — where 道 follows another
// verb — are untouched, and so is a real `他道：`.
const FAKE_DAO_TAIL = /[知难味街通要报轨渠正公地航道]$/;
const isFakeSpeechVerb = (prefix: string, verb: string): boolean =>
  verb === '道' && FAKE_DAO_TAIL.test(prefix);

// `洛伊说道：“……”` — the speaker sits before the verb.
const matchForward = (text: string, tables: readonly TTSRoleTable[]) => {
  const src = String(text || '');
  const matched = FORWARD_RE.exec(src);
  if (!matched) return { hit: null as NameHit | null, gender: '' as TTSRoleGender, tag: '' };
  const prefix = matched[1] || '';
  if (isFakeSpeechVerb(prefix, matched[0].slice(prefix.length))) {
    // the rejected verb can live inside the quoted
    // line itself (`“我……不知道。”孙婷说。` — the 道 of 知道). The real tag is what
    // follows the closing quote, and without retrying there the sentence loses
    // its name and drops to the generic dialogue voice.
    const tail = afterLastCloseQuote(src);
    if (tail) {
      const again = FORWARD_RE.exec(tail);
      if (again) {
        const tailPrefix = again[1] || '';
        const found = matchNameLeftmost(tailPrefix, tables);
        if (found) return { hit: found, gender: '' as TTSRoleGender, tag: tailPrefix };
        const tailGender =
          pronounGender(tailPrefix) || pronounGenderLoose(afterLastCloseQuote(tailPrefix));
        return { hit: null, gender: tailGender, tag: tailPrefix };
      }
    }
    return { hit: null as NameHit | null, gender: '' as TTSRoleGender, tag: '' };
  }
  // `“噢，汤姆，”气象播音员说` — a name INSIDE the opening quote is the person
  // being addressed, not the speaker. Prefer a name outside the quotes; only if
  // none is there fall back to the raw prefix (a tag wholly inside the quote).
  const outsideQuotes = prefix.replace(/[“「『"](?:[^”」』"]*)[”」』"]/g, '');
  const found =
    (outsideQuotes !== prefix && matchNameLeftmost(outsideQuotes, tables)) ||
    matchNameLeftmost(prefix, tables);
  if (found) return { hit: found, gender: '' as TTSRoleGender, tag: prefix };
  // `他说道：` names a gender, not a person — and so does `“……”她说。`, whose
  // tag only becomes visible after the quote is stripped off.
  const gender = pronounGender(prefix) || pronounGenderLoose(afterLastCloseQuote(prefix));
  return { hit: null, gender, tag: prefix };
};

// `“你好。”洛伊说。` — the speaker sits after the closing quote. A bare
// pronoun there (`她说。`) names a gender, not a person — the same hint the
// forward form gives, so the default-female / male pool buckets still apply
// when no table knows the name.
const matchBackward = (text: string, tables: readonly TTSRoleTable[]) => {
  const matched = BACKWARD_RE.exec(String(text || ''));
  if (!matched) return { hit: null as NameHit | null, gender: '' as TTSRoleGender, tag: '' };
  const tag = matched[1] || '';
  const found = matchName(tag, tables);
  if (found) return { hit: found, gender: '' as TTSRoleGender, tag };
  return { hit: null as NameHit | null, gender: pronounGenderLoose(tag), tag };
};

const textOf = (sentences: readonly RoleSentence[], index: number): string =>
  String(sentences[index]?.text || '').trim();

// `“您怎么认出那是我？”她问。` — when the segmenter hands the attribution its
// own sentence, the tag sits AFTER the quote. It names a gender, and being right
// next to the line it beats a speaker carried over from an earlier one (which
// read a woman's question in the previous speaker's male voice).
const pronounAttributionAfter = (
  sentences: readonly RoleSentence[],
  index: number,
): TTSRoleGender => {
  const text = textOf(sentences, index + 1);
  if (!text || QUOTE_RE.test(quotedWordStripped(text))) return '';
  const matched = TAG_RE.exec(text);
  return matched ? pronounGenderLoose(matched[1] || '') : '';
};

// The next sentence is `name + speech verb` (`“嗯。”洛伊说。`).
const attributionAfter = (
  sentences: readonly RoleSentence[],
  index: number,
  tables: readonly TTSRoleTable[],
): NameHit | null => {
  const text = textOf(sentences, index + 1);
  if (!text || QUOTE_RE.test(text)) return null;
  const matched = TAG_RE.exec(text);
  return matched ? matchName(matched[1] || '', tables) : null;
};

// The next sentence is `name + cognitive verb`: that person is listening.
const observerAfter = (
  sentences: readonly RoleSentence[],
  index: number,
  tables: readonly TTSRoleTable[],
): NameHit | null => {
  const text = textOf(sentences, index + 1);
  if (!text || QUOTE_RE.test(text)) return null;
  const matched = OBSERVER_RE.exec(text);
  return matched ? matchName(matched[1] || '', tables) : null;
};

// `冯姨父又哼了一声。` and `“哼。”` share the interjection: look back up to
// four narration sentences for its owner.
const interjectionOwner = (
  sentences: readonly RoleSentence[],
  index: number,
  char: string,
  tables: readonly TTSRoleTable[],
): NameHit | null => {
  for (let back = 1; back <= 4 && index - back >= 0; back += 1) {
    const text = String(sentences[index - back]?.text || '');
    if (QUOTE_RE.test(text) || !text.includes(char)) continue;
    const found = matchName(text, tables);
    if (found) return found;
  }
  return null;
};

// Every sentence of one paragraph, in order. `carry` survives across calls so
// a quote left open at a paragraph break keeps the next paragraph in dialogue.
export const detectRolesInParagraph = (
  sentences: readonly RoleSentence[],
  tables: readonly TTSRoleTable[],
  carry: RoleDetectCarry,
  options: { inheritSpeaker?: boolean; crossSentence?: boolean } = {},
): DetectedRole[] => {
  // An empty table still classifies: the quote scan decides narration vs
  // dialogue (and a pronoun tag's gender) with no name matching at all, so the
  // narrator / generic-dialogue pools work without any character table.
  if (!sentences.length) {
    return [];
  }
  const inheritSpeaker = options.inheritSpeaker !== false;
  // whether the gender may be read off a DIFFERENT
  // sentence. Reading a voice off the surrounding narration is the rule layer
  // guessing at what a model reads better, and once the book has AI answers the
  // model settles both the speaker and the gender. Off, the guesses stay out of
  // `gender` while the in-sentence tag, the quote block and the character's own
  // record still speak; playback then leaves the line to the model's answer
  // instead of pinning a wrong default.
  const crossSentence = options.crossSentence !== false;
  const out: DetectedRole[] = [];
  let open = carry.open;
  // Whether this paragraph begins in the middle of a quote opened earlier —
  // the only case where the carried block's owner may be inherited.
  const startsInsideQuote = Boolean(open);
  let lastSpeaker: NameHit | null = null;
  // the gender of the last dialogue sentence,
  // even when it named only a pronoun. `“…”她恼火地说，` + a narration beat +
  // `“我都听见了。…”` is one person's speech split by the narrator; the second
  // quote has no tag of its own and used to fall to the generic-dialogue bucket,
  // so 吴桐教授's whole speech came out in other voices.
  // `lastSpeaker` cannot carry this: a pronoun tag names no character.
  let lastDialogueGender: TTSRoleGender = '';
  let inheritCount = 0;
  let openBlock = carry.openBlock;

  // a speech that closes its quote, goes on
  // without quote marks, then closes once more at the end of the paragraph.
  // `“噢，汤姆，”…说，“这我可不知道，…表现反常。”全国各地…今晚一定有雨。”`
  // is how the report is typeset: the run between the two closing marks carries
  // no `“`, so it read as narration and the whole report fell to the narrator
  // voice while the lines on either side were dialogue.
  //
  // The paragraph's own quote ledger is the signal: closing marks outnumber
  // opening ones by exactly that stray `”`, so the run that ends on it belongs
  // to the speech. Well-formed paragraphs balance (or leave one quote open for
  // the carry), so nothing changes there; a read that starts inside the run
  // sees `closes > opens` on its own and repairs the same way.
  const ledger = sentences.map((sentence) =>
    scanQuotes(quotedWordStripped(String(sentence?.text || '').trim()), null),
  );
  let quoteOpens = 0;
  let quoteCloses = 0;
  for (const item of ledger) {
    quoteOpens += item.opens;
    quoteCloses += item.closes;
  }
  let strayTail = -1;
  if (quoteCloses > quoteOpens + (open ? 1 : 0)) {
    for (let index = sentences.length - 1; index >= 0; index -= 1) {
      if (ledger[index]!.closes > 0) {
        strayTail = index;
        break;
      }
    }
  }
  // The run starts after the last quote mark before that stray close.
  let strayFrom = 0;
  if (strayTail > 0) {
    for (let index = strayTail - 1; index >= 0; index -= 1) {
      if (ledger[index]!.closes > 0 || ledger[index]!.opens > 0) {
        strayFrom = index + 1;
        break;
      }
    }
  }
  // One block for the whole run: the stray close ends it, it does not start a
  // new one, so the run and its closing sentence share the speaker.
  let strayBlock = 0;

  for (let i = 0; i < sentences.length; i += 1) {
    const text = String(sentences[i]?.text || '').trim();
    const hadOpen = Boolean(open);
    const marks = scanQuotes(quotedWordStripped(text), open);
    // a sentence carrying a closing quote but no
    // opening one is the TAIL of a quote that started earlier — a paragraph of
    // a speech that spans paragraphs (`唱道：“小梅…` + `残垣…人家。”`) is exactly
    // this. Read as narration it loses the speaker. The in-paragraph case is
    // harmless (the block owner fills the voice in), the across-paragraph one
    // only survives when playback carries the open quote over (see TTSController).
    const tailOfQuote = !hadOpen && marks.opens === 0 && marks.closes > 0;
    const stray = strayTail > 0 && i >= strayFrom && i <= strayTail;
    // A gesture line inside an open quote (「…说到这里，咧嘴一笑。」) describes the
    // speaker instead of speaking, so it is narration even though the block is
    // open. The quote stays open — the lines after it still belong to the block.
    const inQuoteGesture = hadOpen && isInQuoteGesture(text);
    // A fragment that is only quote marks (an opening quote stranded at a
    // paragraph edge) carries no spoken words and must not open a dialogue
    // block or inherit a bystander's name.
    const quoteOnly = !/[^“「『"”」』\s]/.test(text);
    const isDialogue =
      !inQuoteGesture &&
      (hadOpen ||
        (marks.opens > 0 && !quoteOnly) ||
        LEADING_CLOSE.test(text) ||
        tailOfQuote ||
        stray);

    // Block identity: an unterminated quote keeps its block; a sentence that
    // begins with a closing quote is the tail of the previous block (the
    // segmenter pushed the `”` over); anything else opens a new block.
    let block = 0;
    if (isDialogue) {
      if (hadOpen) block = openBlock;
      else if (LEADING_CLOSE.test(text) && openBlock) block = openBlock;
      else if (stray) {
        if (!strayBlock) {
          carry.blockSeq += 1;
          strayBlock = carry.blockSeq;
        }
        block = strayBlock;
        openBlock = block;
      } else {
        carry.blockSeq += 1;
        block = carry.blockSeq;
        openBlock = block;
      }
    }

    let speaker: NameHit | null = null;
    let gender: TTSRoleGender = '';
    let tagUnknown = false;
    // The tag as the text wrote it, kept for the name-character hint.
    let nameTag = '';
    // Set when the tag is the NEXT sentence (`“…”她问。`): its gender is closer
    // than anything carried over, so inheritance must not override it.
    let genderFromNext: TTSRoleGender = '';
    // A character the narration places as the LISTENER of this quote.
    let avoid: NameHit | null = null;

    if (isDialogue) {
      // Backward first (`”洛伊说` is this sentence's clearest clue), then forward.
      const backward = matchBackward(text, tables);
      speaker = backward.hit;
      nameTag = backward.tag;
      if (!speaker) {
        const forward = matchForward(text, tables);
        speaker = forward.hit;
        gender = forward.gender;
        if (forward.tag) nameTag = forward.tag;
      } else if (backward.gender) {
        gender = backward.gender;
      }
      // The lead-in was split into its own narration sentence
      // (`洛伊说道：` + `“你好。”`): backfill the speaker from it.
      if (!speaker && i > 0) {
        const prev = textOf(sentences, i - 1);
        if (prev && !QUOTE_RE.test(prev)) {
          const prevTag = TAG_RE.exec(prev);
          const tagText = prevTag?.[1] || '';
          const found =
            prevTag && !isFakeSpeechVerb(tagText, prevTag[0].slice(tagText.length))
              ? matchName(tagText, tables)
              : null;
          if (found) speaker = found;
          // A lead-in ending in a colon: take the subject from its LAST speech
          // verb backwards (`那说话人将木板敲了几下，说道：`).
          if (!speaker && /[：:]\s*$/.test(prev)) {
            const leadIn = prev.replace(/[：:]\s*$/, '');
            const tail = LEAD_IN_RE.exec(leadIn);
            const subject = String(tail?.[1] || '').trim();
            const hit = subject ? matchName(subject, tables) : null;
            if (hit) speaker = hit;
            else if (BARE_TAG.test(prev)) {
              // The verb is here, the name is a few sentences earlier. Only when
              // exactly one name appears among them; several means "cannot tell".
              const names = new Set<string>();
              let only: NameHit | null = null;
              for (let back = 2; back <= 4 && i - back >= 0; back += 1) {
                const earlier = textOf(sentences, i - back);
                // A quoted WORD (`听到“洛伊”名字`) is not another speech, so it
                // does not stop the walk back to the name that was mentioned.
                if (!earlier || QUOTE_RE.test(quotedWordStripped(earlier))) break;
                const nameHit = matchName(earlier, tables);
                if (nameHit && !names.has(nameHit.characterId)) {
                  names.add(nameHit.characterId);
                  only = nameHit;
                }
              }
              if (names.size === 1) speaker = only;
            } else if (
              // A lead-in may open with a connective before the pronoun
              // (`于是他…说：`), so that is skipped rather than sent to the
              // "unknown tag" branch below.
              /^(?:于是|然后|接着|随后|最后|所以|但|可是|便|就|又|却)?(?:他们|她们|他|她)/.test(
                subject,
              ) &&
              !PERSON_NOUN.test(subject)
            ) {
              // A bare pronoun lead-in (`他说道：`) is usually still the last
              // speaker; only its gender is certain.
              const tagGender = genderFromText(subject);
              if (!gender) gender = tagGender;
              // `…他决定还是不要太冒失。于是
              // 他尽量漫不经心地改口说：“他们的儿子…？”` — the pronoun points
              // back at the person the narration named a sentence or two earlier
              // (王德贵先生). Without this the quote only knew its gender and fell
              // to the default-male bucket, so 冯姨父's own line was read by
              // somebody else. The reference is taken only
              // when exactly one name appears in those sentences and its gender
              // agrees with the pronoun — `她小声说：` after a man was named keeps
              // resolving nobody.
              // Nearest name wins: the pronoun points at whoever the narration
              // mentioned last, and walking further back only finds people who
              // are not in the sentence at all (王德贵太太 one line earlier).
              let only: NameHit | null = null;
              for (let back = 2; back <= 4 && i - back >= 0; back += 1) {
                const earlier = textOf(sentences, i - back);
                // A quoted WORD (`听到“洛伊”名字`) is not another speech, so it
                // does not stop the walk back to the name that was mentioned.
                if (!earlier || QUOTE_RE.test(quotedWordStripped(earlier))) break;
                const nameHit = matchName(earlier, tables);
                if (nameHit) {
                  only = nameHit;
                  break;
                }
              }
              if (only && only.gender && (!tagGender || only.gender === tagGender)) {
                speaker = only;
              }
            } else {
              // The tag names someone the table does not know (`那大汉道：`).
              // He is NOT the previous speaker, so inheritance must not apply.
              tagUnknown = true;
              if (!gender) gender = genderFromText(prev);
              // The tag as `TAG_RE` cut it, not the lead-in subject: the latter
              // keeps the speech verb when it is spelled `说道` (`孙婷说`), and a
              // verb's last character is not a name.
              nameTag = tagText || subject || prev;
            }
          }
        }
      }
      // The tag may live in the NEXT sentence (`“您怎么认出那是我？”她问。`):
      // the quote's own attribution, closest thing to a speaker we have.
      if (!speaker && !gender) {
        genderFromNext = pronounAttributionAfter(sentences, i);
        // still recorded either way — it is what
        // stops inheritance from handing the line to the previous speaker — but
        // it only claims a gender when cross-sentence inference is on.
        if (genderFromNext && crossSentence) gender = genderFromNext;
      }
      // nothing named a gender — no tag pronoun, no
      // table entry, no cast record. The name's last character still does (`孙婷
      // 说道` in a book whose cast is empty). Weakest of the in-sentence hints, so
      // it runs after the pronoun ones, and it stays out when AI answers own the
      // book: there the model's speaker carries its own gender.
      if (!gender && crossSentence) gender = nameGenderHint(nameTag);
      // An interjection with a nearby owner (`冯姨父又哼了一声。` + `“哼。”`).
      if (!speaker) {
        const observer = observerAfter(sentences, i, tables);
        const interjection = INTERJECTION_RE.exec(text)?.[1];
        if (interjection && !attributionAfter(sentences, i, tables)) {
          const owner = interjectionOwner(sentences, i, interjection, tables);
          if (owner && owner.characterId !== observer?.characterId) speaker = owner;
        }
        // A name followed by a cognitive verb in the next sentence is listening.
        if (speaker && observer && speaker.characterId === observer.characterId) speaker = null;
        // Whichever way it resolved, the observer did not say this line.
        if (observer && observer.characterId !== speaker?.characterId) avoid = observer;
      }
      // Inheritance: same paragraph only, at most three sentences, and never
      // when the tag pointed at someone else or the block's owner is unknown.
      if (
        !speaker &&
        !genderFromNext &&
        !tagUnknown &&
        !carry.blockUnknown.get(block) &&
        inheritSpeaker &&
        lastSpeaker &&
        inheritCount < 3 &&
        // A line that names its own gender (`“…”她问。`) must not be handed to a
        // speaker of the other sex just because the last one was inherited —
        // that is what read 吴桐教授's question in 洛伊's voice. Unknown
        // gender on either side still allows the carry.
        (!gender || !lastSpeaker.gender || lastSpeaker.gender === gender)
      ) {
        speaker = lastSpeaker;
        inheritCount += 1;
      } else if (speaker) {
        inheritCount = 0;
      }
      // `“没有，”她厉声说，“怎么了？”` — the
      // same speaker opens a second quote right after the tag that names her.
      // That quote starts its own block, so the block-level gender fill cannot
      // reach it, and with no name and no pronoun of its own it dropped to the
      // generic-dialogue bucket (a man reading the woman's line). The sentence
      // immediately before a new quote is that quote's attribution, so its
      // gender carries over.
      if (crossSentence && !gender && !speaker && !hadOpen && i > 0 && out[i - 1]?.dialogue) {
        gender = out[i - 1]!.gender;
      }
      // A narration beat can sit between the two halves of one speech
      // (`“…”她恼火地说，` + `她猛地把头转过去。` + `“我都听见了。…”`). The
      // nearest dialogue gender still describes the person speaking, so it is
      // used when nothing closer says otherwise.
      if (crossSentence && !gender && !speaker && !hadOpen) {
        gender = lastDialogueGender;
      }
    }

    out.push({
      name: sentences[i]!.name,
      dialogue: isDialogue,
      roleId: speaker?.characterId || '',
      tableId: speaker?.tableId || '',
      gender,
      block,
      ...(isDialogue && avoid ? { avoidId: avoid.characterId } : {}),
    });

    // Speaker-tag backfill into the sentence just pushed: `“对白。”` alone
    // names nobody, and `冯姨父建议说。` right after it does. Never cross a
    // paragraph, and never use a colon-ended lead-in (it belongs to the NEXT
    // sentence's dialogue).
    if (!isDialogue && out[i - 1]?.dialogue && !out[i - 1]!.roleId && !/[：:]\s*$/.test(text)) {
      const tag = TAG_RE.exec(text);
      const found = tag ? matchName(tag[1] || '', tables) : null;
      // 「洛伊认为这很可笑。」 reads as `洛伊…笑` to the speech-verb pattern, but
      // 洛伊 is the listener the previous sentence already vetoed. Filling him
      // here is exactly how the listener ends up owning somebody else's line.
      if (found && out[i - 1]!.avoidId !== found.characterId) {
        out[i - 1]!.roleId = found.characterId;
        out[i - 1]!.tableId = found.tableId;
        speaker = found;
        inheritCount = 0;
      }
    }

    if (tagUnknown && block) carry.blockUnknown.set(block, true);
    open = marks.nextOpen;
    if (speaker) lastSpeaker = speaker;
    if (isDialogue && gender) lastDialogueGender = gender;
  }

  // One quote block, one speaker: a block split by the segmenter into several
  // sentences often names the speaker in only one of them. Fill the rest, and
  // carry the block's gender so the second half is not read by the generic voice.
  const blockOwner = new Map<number, DetectedRole>();
  const blockGender = new Map<number, TTSRoleGender>();
  for (const item of out) {
    if (!item.dialogue || !item.block) continue;
    if (item.gender && !blockGender.has(item.block)) blockGender.set(item.block, item.gender);
    if (item.roleId && !blockOwner.has(item.block)) blockOwner.set(item.block, item);
  }
  for (const item of out) {
    if (!item.dialogue || !item.block) continue;
    const owner = blockOwner.get(item.block);
    if (owner && !item.roleId) {
      item.roleId = owner.roleId;
      item.tableId = owner.tableId;
    }
    if (!item.gender) item.gender = blockGender.get(item.block) || '';
  }

  // a quote still open from the previous paragraph
  // is one person's speech. The verses of a sung passage (`云散长空雨初歇，…`) hold no
  // quote and no tag at all, so nothing in them can name the speaker — without
  // this they fall to the generic dialogue bucket and are heard in the wrong
  // voice, while the paragraph above them was right.
  if (startsInsideQuote && carry.openSpeaker) {
    for (const item of out) {
      // Only the block that was already open: a new quote inside the paragraph
      // is somebody else until its own tag or answer says otherwise.
      if (!item.dialogue || item.roleId || item.block !== carry.openBlock) continue;
      item.roleId = carry.openSpeaker.characterId;
      item.tableId = carry.openSpeaker.tableId;
    }
  }

  carry.open = open;
  carry.openBlock = openBlock;
  // Remember who owns the quote if it is still open at the paragraph break; a
  // block that closed has no successor to inform.
  const openOwner = open ? blockOwner.get(openBlock) : undefined;
  if (openOwner) {
    carry.openSpeaker = {
      characterId: openOwner.roleId,
      tableId: openOwner.tableId,
      gender: openOwner.gender,
    };
  } else if (!open) {
    carry.openSpeaker = null;
  }
  // Blocks never come back once the paragraph has moved on.
  if (carry.blockUnknown.size > 64) carry.blockUnknown.clear();
  return out;
};
