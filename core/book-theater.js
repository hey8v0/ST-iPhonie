// Literary Theater 3.0 directing engine for Bookshelf text books (EPUB / TXT / Markdown).
// Turns plain novel prose into a storyboard-grade cinematic text performance with:
// - Chapter-wide two-pass cast discovery & bidirectional Chinese dialogue attribution
// - Smart quotation classifier (separates spoken dialogue, inline citations/terms, and onomatopoeia SFX stamps)
// - 12 rich atmospheric scene grades (night, crimson, dusk, dawn, cold, storm, warm, temple, snow, blossom, aurora, paper)
// - Alternating Left/Right speaker blocking + deterministic signature hues + stage-direction action cues
// - 9 anime/editorial emotion marks + particle bursts + cinema letterbox cues
// - 35+ shipped ambience beds & 65+ foley SFX matched locally from prose (zero LLM cost).

import {storyFx, toneOf, hashOf} from './vn.js';
import {visualEmotion} from './visual-emotion.js';

/** Harmonious signature hues assigned deterministically to speakers across a chapter. */
const SPEAKER_HUES = [342, 204, 36, 166, 268, 16, 188, 316, 48, 144];

export function speakerHue(name) {
  return SPEAKER_HUES[hashOf(String(name || '')) % SPEAKER_HUES.length];
}

const MARK_FOR = {
  happy: 'note', angry: 'anger', sad: 'drop', surprised: 'surprise', shy: 'blush',
  nervous: 'sweat', fearful: 'sweat', tired: 'sigh', confused: 'dots',
  tender: 'heart', sulky: 'anger', worried: 'sweat', curious: 'dots', moved: 'heart',
};
const BURST_FOR = {
  happy: 'glints', shy: 'hearts', tender: 'bokeh', moved: 'glints',
};
const BARS_FEELS = new Set(['sad', 'tender', 'moved', 'fearful']);

/** Extended literary scene grades beyond base storyFx (crimson horror/battle, temple ancient/taoist, storm, snow, blossom). */
const SCENE_GRADE_RULES = [
  ['crimson', /血月|猩红|血色|鲜血|血腥|邪祟|诡异|阴森|白骨|祭坛|丹炉|煞气|疯癫|癫狂|修罗|血泊|妖邪/],
  ['storm', /电闪雷鸣|狂风暴雨|暴风雨|乌云压顶|暴雨如注|雷雨交加|惊雷炸响/],
  ['temple', /道观|古刹|寺庙|禅院|山门|大殿|香火|香炉|经堂|观内|观中|清风观|青石台阶|松柏|竹林深处|道袍|道士|道长|仙师|丹阳/],
  ['snow', /大雪纷飞|暴风雪|漫天飞雪|风雪交加|积雪|鹅毛大雪|雪夜|冰天雪地|寒雪/],
  ['blossom', /樱花|桃花|梨花|花瓣纷飞|落英|花海|杏花|梅花飘落/],
  ['aurora', /极光|银河|星河|星海|漫天星辰|璀璨星空/],
  ['warm', /烛火|烛光|蜡烛|灯火摇曳|油灯|壁炉|篝火|炉火|书房|茶室|咖啡馆|暖黄的灯/],
  ['cold', /细雨|夜雨|雨夜|大雨|雨幕|阴雨|雾气|浓雾|迷雾|阴冷|冰冷的雨/],
  ['dusk', /黄昏|夕阳|落日|晚霞|残阳|暮色|傍晚|日落/],
  ['dawn', /破晓|黎明|晨曦|清晨|朝霞|日出|天蒙蒙亮|天亮/],
  ['night', /深夜|午夜|黑夜|夜色|夜晚|月光|月色|弯月|明月|星夜|夜空|夜幕/],
];

export function detectSceneGrade(text, baseFx = null) {
  const t = String(text || '');
  for (const [grade, re] of SCENE_GRADE_RULES) {
    if (re.test(t)) return grade;
  }
  const fx = baseFx || storyFx(t);
  if (fx.weather?.includes('storm')) return 'storm';
  if (fx.weather?.includes('snow')) return 'snow';
  if (fx.weather?.includes('petals')) return 'blossom';
  if (fx.weather?.includes('aurora')) return 'aurora';
  if (fx.weather?.includes('rain')) return 'cold';
  return fx.grade || '';
}

/**
 * Natural-language cues mapped to ST-iPhonie's shipped sound library names (sounds/pack.json).
 */
const AMBIENCE_RULES = [
  ['雷雨', /雷雨|暴风雨|狂风暴雨|电闪雷鸣|暴雨如注|thunderstorm/i],
  ['雨打窗', /雨打窗|雨点敲打|雨滴敲在窗|雨敲窗|雨打在玻璃/i],
  ['雨夜', /雨夜|夜雨|雨幕|大雨倾盆|倾盆大雨/i],
  ['小雨', /小雨|细雨|微雨|蒙蒙细雨|淅淅沥沥|下起了?雨|雨声|下雨/i],
  ['暴风雪', /暴风雪|风雪交加|狂风暴雪|大雪纷飞/i],
  ['雪地', /雪地|踩在雪|雪夜|积雪|落雪|下雪/i],
  ['壁炉', /壁炉|炉火|火炉|炭火|丹炉/i],
  ['篝火', /篝火|火堆|营火|柴火噼啪/i],
  ['海浪轻拍', /海浪|潮水|海风|海边|海岸|沙滩|波涛|大海/i],
  ['溪流', /溪流|小溪|潺潺|流水声|河畔|泉水/i],
  ['竹林', /竹林|竹叶沙沙/i],
  ['森林', /森林|密林|深林|树林|林间/i],
  ['清晨鸟鸣', /鸟鸣|鸟叫|晨鸟|清脆的鸟|百鸟|清晨的树/i],
  ['夏日蝉鸣', /蝉鸣|知了|夏蝉/i],
  ['夏夜虫鸣', /虫鸣|蟋蟀|夏夜|草虫/i],
  ['秋风落叶', /秋风|落叶沙沙|枯叶/i],
  ['风声', /狂风|寒风|风呼啸|呼啸的风|大风|劲风|风声|一阵风|阴风/i],
  ['咖啡馆', /咖啡馆|咖啡厅|咖啡店|茶室/i],
  ['酒馆', /酒馆|酒吧|客栈大堂|酒楼/i],
  ['餐厅', /餐厅|饭馆|食堂/i],
  ['集市', /集市|闹市|菜市场|人声鼎沸|街市/i],
  ['街道', /街道|马路上|车水马龙|大街上/i],
  ['夜晚城市', /霓虹|都市夜景|城市的夜|夜色中的街道/i],
  ['列车车厢', /火车|列车|铁轨|绿皮车|车厢里/i],
  ['地铁站', /地铁|站台/i],
  ['教室', /教室|课堂|讲台/i],
  ['图书馆', /图书馆|藏书室|阅览室/i],
  ['医院', /医院|病房|诊室|消毒水|精神病院/i],
  ['洞穴', /洞穴|山洞|地牢|地下通道|墓穴|地宫|暗室/i],
  ['钟摆滴答', /钟摆|挂钟|老式钟表|滴答声/i],
  ['停', /万籁俱寂|鸦雀无声|死一般的寂静|一片死寂|彻底安静下来|雨停了|风停了/i],
];

const SFX_RULES = [
  ['雷声', /惊雷|雷鸣|雷声|轰隆|炸雷|闷雷|闪电划过|thunder/i],
  ['爆炸', /爆炸|炸开|轰然巨响|巨响震|爆裂|轰的一声|嘭|砰地一声炸/i],
  ['枪声', /枪声|开枪|扣动扳机|一声枪响|子弹射/i],
  ['刀剑碰撞', /刀剑相交|剑锋相撞|兵器碰撞|铿锵|金铁交鸣|火星四溅/i],
  ['拔剑', /拔出(?:了)?(?:长)?剑|出鞘|抽刀|拔刀/i],
  ['玻璃碎', /玻璃碎|摔碎|碎裂|哗啦一声碎|茶杯摔|咔嚓/i],
  ['摔门', /摔门|重重甩上门|砰地关上门|猛地关上门|砰的一声|哐当|砰[！!]/i],
  ['敲门', /敲门|敲了敲门|叩门|咚咚咚|叩响|笃笃/i],
  ['门吱呀', /门吱呀|吱呀|咯吱|嘎吱/i],
  ['开门', /推开门|打开门|拉开门|推开房门|开了门|推开大门/i],
  ['关门', /关上门|合上门|带上房门|关上房门/i],
  ['锁门', /锁上门|反锁|落锁|咔哒/i],
  ['钥匙', /钥匙串|掏出钥匙|叮当.*钥匙/i],
  ['门铃', /门铃|按响门铃|叮咚/i],
  ['电话铃', /电话铃|来电铃声|座机响|铃声响起/i],
  ['手机震动', /手机震动|嗡嗡震动|屏幕亮起.*震/i],
  ['消息提示', /提示音|叮咚一声.*消息|收到消息/i],
  ['脚步', /脚步声|踏步声|皮鞋踩|缓步走近|皮鞋声|哒哒/i],
  ['高跟鞋', /高跟鞋|鞋跟敲击/i],
  ['跑步', /狂奔|拔腿就跑|急促的脚步|飞奔|奔跑/i],
  ['上楼梯', /上楼梯|踏上台阶|木梯咯吱/i],
  ['翻书', /翻开一页|翻书|哗啦翻过|合上书|翻页/i],
  ['撕纸', /撕碎|撕开信封|嘶啦|拆开信封/i],
  ['写字', /沙沙写|落笔|羽毛笔|钢笔在纸上/i],
  ['打字', /敲击键盘|打字声|噼里啪啦.*键盘/i],
  ['倒水', /倒茶|倒水|斟满|倒入杯中|茶水注入|斟茶/i],
  ['碰杯', /碰杯|举杯相碰|清脆的杯声/i],
  ['放杯子', /放下茶杯|杯子放回|瓷杯轻磕|搁下杯/i],
  ['心跳', /心跳声|心脏狂跳|怦怦直跳|扑通|心跳加快/i],
  ['喘息', /剧烈喘息|大口喘气|急促呼吸/i],
  ['开关灯', /按下开关|关掉台灯|打开灯|熄灭了灯|啪地关灯/i],
  ['拉窗帘', /拉上窗帘|拉开窗帘|掀开窗帘/i],
  ['开窗', /推开窗|打开窗户|拉开窗户/i],
  ['风铃', /风铃|清脆的铃声|铜铃/i],
  ['钟声', /钟声敲响|教堂的钟|钟楼.*鸣响|悠远的钟声|钟声响起|木鱼|铜钟/i],
  ['时钟', /秒针|指针走动|嘀嗒|滴答/i],
  ['刹车', /急刹车|刺耳的刹车|轮胎摩擦/i],
  ['汽车喇叭', /鸣笛|汽车喇叭|按喇叭/i],
  ['划火柴', /划亮火柴|擦燃火柴|火柴哧/i],
  ['打火机', /打火机|咔哒点燃/i],
  ['巴掌', /一巴掌|耳光|清脆的啪|啪[！!]/i],
  ['拳击', /一拳砸|重重一拳|闷响|撞击|击中|挥拳|重重砸/i],
  ['水花', /溅起水花|扑通掉进水|跃入水中/i],
  ['马蹄', /马蹄声|马车.*哒哒|战马奔腾/i],
  ['乌鸦', /乌鸦|鸦鸣|哑哑叫/i],
  ['猫头鹰', /猫头鹰|夜枭/i],
  ['狼嚎', /狼嚎|孤狼长啸/i],
  ['猫叫', /猫叫|喵了一声/i],
  ['狗叫', /犬吠|狗叫|汪汪/i],
  ['开伞', /撑开伞|打开雨伞|收起伞/i],
  ['掌声', /掌声雷动|鼓起掌|热烈的掌声/i],
  ['相机快门', /快门声|咔嚓拍下/i],
  ['叹气', /长长叹了口气|轻叹一声|叹息道|叹了口气/i],
  ['魔法', /咒语|法阵亮起|魔力涌动|璀璨的光芒爆发/i],
];

/** Detects matching shipped ambience bed & one-shot SFX names from a piece of novel prose. */
export function detectBookSounds(text) {
  const t = String(text || '');
  let ambience = '', sfx = '';
  for (const [name, re] of AMBIENCE_RULES) {
    if (re.test(t)) { ambience = name; break; }
  }
  for (const [name, re] of SFX_RULES) {
    if (re.test(t)) { sfx = name; break; }
  }
  return {ambience, sfx};
}

// === Smart Quotation, Exclamation & Onomatopoeia Classifier ===
const ONOMATOPOEIA_RE = /^(?:砰|嘭|轰隆|轰|咔嚓|咔哒|咔嗒|咔|啪嗒|啪嚓|啪|叮当|叮咚|叮|咚咚|咚|哆|嗡|哗啦|哗|嗤啦|嗤|唰|刷|咕咚|咕噜|咯吱|咯噔|吱呀|嘶啦|噗通|扑通|噗嗤|沙沙|滴答|嘀嗒|哒哒|嗒嗒|铿锵|铿|铛|哐当|哐|咣当|咣|噼里啪啦|噼啪|噼|嘎吱|滋啦|嗖|咻|叩叩|笃笃|嚓|嘣|呜呜|呼呼|砰砰|咚咚咚|bang|boom|crack|crash|thud|click|knock|ring|ding|snap)+$/i;
const SCREAM_QUOTE_RE = /^(?:啊+|呀+|呃啊*|唔+|嗷+|嘶+|救命|不要|住手)[！!？?—…~～]*$/;
const SFX_AFTER_CUE_RE = /^[，,\s]*(?:一声|的一声|几声|响起|发出|传来|闷响|巨响|脆响|撞击|尖叫|惨叫|惊叫|痛呼|大叫|的惨叫|的尖叫|的惊恐尖叫|的声音|的响声|声响)/;

export function isOnomatopoeia(inner) {
  const bare = String(inner || '').replace(/[！!？?。，,、；;：:—…~～·\s]/g, '');
  return bare.length >= 1 && bare.length <= 10 && ONOMATOPOEIA_RE.test(bare);
}

/**
 * Detects dramatic quoted screams ("啊！"一声尖叫) or impact onomatopoeia ("哆"石头撞击发出一声闷响)
 * inside a narration beat so the UI can animate the quoted sound with kinetic typography + shake/lines/SFX.
 */
export function detectInlineSfx(text) {
  const t = String(text || '');
  const m = /(「[^」\n]{1,12}」|『[^』\n]{1,12}』|“[^”\n]{1,12}”)/.exec(t);
  if (!m) return null;
  const quote = m[1], inner = quote.slice(1, -1).trim();
  const after = t.slice(m.index + quote.length);
  const before = t.slice(0, m.index);
  if (SCREAM_QUOTE_RE.test(inner) && (/尖叫|惨叫|惊叫|痛呼|惊呼|嘶喊|哀嚎/.test(after) || /惊恐|凄厉|刺耳/.test(after))) {
    return {quote, inner, style: 'cry'};
  }
  if (isOnomatopoeia(inner)) {
    return {quote, inner, style: 'hit'};
  }
  if (inner.length <= 4 && (SFX_AFTER_CUE_RE.test(after) || /(?:发出|传来|响起|闷响|巨响|撞击|脆响)/.test(before + after))) {
    return {quote, inner, style: /[！!]|叫|喊/.test(quote + after) ? 'cry' : 'hit'};
  }
  return null;
}

const CITATION_BEFORE_RE = /(?:写着|刻着|印着|挂着|标着|题着|画着|绣着|印有|写有|刻有|叫做|叫作|称为|称作|名为|号称|所谓的?|自称|俗称|简称|喻为|意为|意思是|发出|传来|响起|听见|听到|听着|一阵|一声|几声|一个|两个|几个|那句|这句|那个|这个|某种|一种|如同|宛如|像是|好似|仿佛|牌匾上?|招牌上?|匾额上?|纸上|墙上|门上|碑上|额上|身上)[：:，,\s]*$/;
const CITATION_AFTER_RE = /^[，,\s]*(?:二字|三字|四字|两字|两个字|三个字|四个字|几个字|的字样|字样|之称|的牌匾|牌匾|的招牌|招牌|的声音|声响|的响声|的一声|一声|响声|般|似的|一样|式的|一词|之名|的名号|的名头|的称号|的绰号|的外号|的标志|的印记)/;

// === Precision Chinese Novel Speaker Attribution Engine ===
const NON_SPEECH_DAO = /(?:知道|难道|通道|街道|大道|小道|山道|官道|栈道|隧道|轨道|管道|河道|水道|步道|跑道|车道|过道|楼道|地道|魔道|正道|邪道|剑道|武道|仙道|天道|人道|霸道|王道|公道|厚道|味道|力道|劲道|门道|世道|家道|顺道|绕道|改道|借道|让道|占道|挡道|同道|贫道|老道|妖道|道士|道长|道观|道理|道德|道歉|道谢|道别|道喜|道贺|报道|报导|坐忘道|心素道|丹道)$/;

const SPEECH_ENDING_RE = /(?:说道|问道|答道|回道|笑道|冷笑道|苦笑道|讥笑道|嘲笑道|干笑道|赔笑道|轻笑道|叹道|喝道|怒道|吼道|喊道|叫道|唤道|骂道|劝道|应道|喜道|悲道|哭道|急道|忙道|惊道|吟道|念道|唱道|哼道|轻声道|低声道|冷声道|沉声道|柔声道|朗声道|高声道|小声道|大声道|嘶声道|沙哑道|哽咽道|颤声道|威胁道|警告道|提醒道|嘱咐道|吩咐道|命令道|质问道|反问道|追问道|解释道|补充道|插嘴道|打断道|嘟囔道|嘀咕道|喃喃道|呢喃道|自语道|安慰道|恳求道|哀求道|求饶道|开口道|张口道|接着道|继续道|低语道|传音道|回应道|反驳道|附和道|赞叹道|惊叹道|疑惑道|调侃道|打趣道|咬牙道|恶狠狠道|阴沉道|幽幽道|淡淡道|冷冷道|缓缓道|急忙道|连忙道|说道|说|开口|问道|反问|追问|质问|回答|答|大喊|喊|怒吼|咆哮|嘶吼|吼|大叫|叫嚷|惊呼|低语|呢喃|喃喃|嘀咕|嘟囔|提醒|打断|插嘴|补充|威胁|警告|解释|安慰|吩咐|命令|怒骂|笑骂|骂|冷笑|苦笑|轻笑|叹息|叹了口气|冷哼|道)$/;

function hasSpeechEnding(clause) {
  const clean = String(clause || '').replace(/[：:，,。！？!?\s]+$/g, '').trim();
  if (!clean) return false;
  if (NON_SPEECH_DAO.test(clean)) return false;
  return SPEECH_ENDING_RE.test(clean);
}

/** Epithets / descriptive role nouns kept intact as full character titles (e.g. 裂唇胖子, 古董店老板, 白胡子老头). */
const EPITHET_SUFFIX = '(?:老板娘|大小姐|大少爷|老道士|小道士|老和尚|小和尚|店小二|老掌柜|黑衣人|白衣人|红衣人|青衣人|蒙面人|神秘人|陌生人|大师兄|二师兄|小师弟|大师姐|小师妹|老头子|小姑娘|老妇人|老奶奶|年轻人|中年人|小伙子|店老板|服务员|售货员|护士长|主治医生|掌柜的|船老大|爸爸|妈妈|父亲|母亲|爷爷|奶奶|外公|外婆|哥哥|姐姐|弟弟|妹妹|叔叔|阿姨|伯伯|婶婶|舅舅|舅妈|姑姑|姑父|公公|婆婆|儿子|女儿|丈夫|妻子|老婆|老公|老爸|老妈|爹爹|娘亲|阿爹|阿娘|胖子|瘦子|矮子|瞎子|瘸子|疯子|傻子|哑巴|秃子|麻子|拐子|老头|老者|老人|老汉|老太婆|老太太|老太|大爷|大妈|大叔|大婶|老板|掌柜|伙计|小二|师傅|师父|师兄|师姐|师弟|师妹|师太|师叔|师伯|师祖|道长|道士|道爷|老道|和尚|老僧|高僧|尼姑|仙师|长老|掌门|宗主|教主|帮主|族长|村长|镇长|县令|执事|护法|堂主|镖头|捕快|衙役|大人|老爷|夫人|小姐|少爷|公子|姑娘|少女|少年|青年|中年|男人|女人|男子|女子|汉子|壮汉|大汉|书生|医生|大夫|护士|病人|病友|警官|警长|探长|法医|狱卒|队长|将军|皇帝|皇上|太监|侍卫|士兵|管家|仆人|丫鬟|小孩|孩童|孩子|男孩|女孩|童子|鬼差|妖道|怪物|前辈|晚辈|大哥|二哥|三哥|大姐|店主|摊主|车夫|船夫|门卫|保安|老师|教授|校长|学生|同学|秘书|经理|总裁|侦探|凶手|犯人|公主|王后|皇后|王子|国王|女侠|仙子|神父|修女|牧师|爵士|伯爵|公爵|男爵)';
const EPITHET_AT_START_RE = new RegExp(`^([\\u4e00-\\u9fff]{0,4}${EPITHET_SUFFIX})`);
const FEMALE_EPITHET_RE = /(?:老板娘|大小姐|妈妈|母亲|奶奶|外婆|姐姐|妹妹|阿姨|婶婶|舅妈|姑姑|婆婆|女儿|妻子|老婆|老妈|娘亲|阿娘|老太婆|老太太|老太|老妇人|老奶奶|大妈|大婶|小姑娘|姑娘|少女|小姐|夫人|女人|女子|尼姑|师姐|师妹|师太|大师姐|小师妹|丫鬟|护士|护士长|大姐|公主|王后|皇后|女侠|仙子|修女)$/;
const MALE_EPITHET_RE = /(?:大少爷|老道士|小道士|老和尚|小和尚|爸爸|父亲|爷爷|外公|哥哥|弟弟|叔叔|伯伯|舅舅|姑父|公公|儿子|丈夫|老公|老爸|爹爹|阿爹|老头子|老头|老者|老人|老汉|大爷|大叔|小伙子|师父|师傅|师兄|师弟|师叔|师伯|大师兄|二师兄|小师弟|道长|道士|道爷|老道|和尚|老僧|高僧|少爷|公子|少年|男人|男子|汉子|壮汉|大汉|书生|皇帝|皇上|太监|老爷|大哥|二哥|三哥|王子|国王|神父|爵士|伯爵|公爵|男爵)$/;

const COMPOUND_SURNAMES = /^(?:欧阳|司马|诸葛|上官|慕容|独孤|东方|南宫|西门|司徒|皇甫|令狐|端木|宇文|轩辕|公孙|长孙|夏侯|百里|呼延|闻人|赫连|尉迟|澹台|公冶|宗政|濮阳|淳于)/;
const COMMON_SURNAMES = new Set('李王张刘陈杨赵黄周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武乔贺赖龚文庞樊兰殷施陶洪翟安颜倪严牛温芦季俞章鲁葛伍韦申尤毕聂丛焦向柳邢路岳齐沿梅莫庄辛管祝左涂谷祁时舒耿牟卜肖詹关苗凌费纪靳童欧甄裴曲成游阳席卫查屈鲍覃霍翁隋甘景薄单包柏宁柯阮桂闵解强柴华车冉房边辜吉饶刁瞿戚丘古米池滕晋苑邬臧畅宫褚廉简娄盖符奚穆党燕郎邸冀谈姬屠连郜晏栾郁商蒙计喻揭窦迟敖糜鄢冷卓花仇艾蓝巩稽井练仲乐虞卞封竺原官衣楚佟栗匡宗应台巫鞠桑荆谌银明沙伏岑习胥保蔺清澄丹楚洛黎温顾陆沈苏慕云萧叶林白墨南宫'.split(''));
const FOREIGN_TRANSLIT_CHARS = /^[\u4e00-\u9fff·・]+$/;
const FOREIGN_STRONG_CHAR_RE = /[塞巴斯蒂亚克莱奥黛维弗玛莉伊莎杰卡利姆尔洛格雷菲德查亨威尼索贝乔罗詹托马丁休米恩娜露凯诺卢昂费兰迈汤汉瑞特古拉帕瓦萨塔哈纳蒙伦沃霍莫狄珀薇]/g;
/** Extracts a Western middle-dot full name (e.g. 夏尔·凡多姆海恩) stopping cleanly before any predicate/action verb. */
function extractMiddleDotName(s) {
  const m = /^([\u4e00-\u9fff]{1,6}[·・])([\u4e00-\u9fff]{2,10})/.exec(s);
  if (!m) return '';
  let tail = m[2];
  const stop = PREDICATE_STOP_RE.exec(tail);
  if (stop && stop.index >= 2) tail = tail.slice(0, stop.index);
  const act = ACTION_SUBJECT_VERB_RE.exec(tail);
  if (act && act.index >= 2) tail = tail.slice(0, act.index);
  if (tail.length < 2 || tail.length > 7) return '';
  return m[1] + tail;
}
function isForeignTranslit(s) {
  if (!s || s.length < 3 || s.length > 8) return false;
  if (/[·・A-Za-z]/.test(s)) return true;
  if (!FOREIGN_TRANSLIT_CHARS.test(s)) return false;
  const hits = s.match(FOREIGN_STRONG_CHAR_RE);
  return !!hits && hits.length >= Math.max(2, Math.ceil(s.length * 0.65));
}

const LEAD_STRIP_RE = /^(?:而|但|但是|却|可是|不过|然而|于是|然后|接着|随后|随即|紧接着|此时|这时|这时候|这个时候|忽然|突然|猛地|猛然|刹那间|瞬间|片刻后|良久|半晌|顿了顿|闻言|见状|听罢|听完|听见这话|听到这里|一时间|一时|只见|只听|只觉|原来|其实|一旁的|身旁的|旁边的|对面的|面前的|身后的|门外的|窗边的|屋里的|一旁|身旁|旁边|对面|面前|身后|门外|窗边|那个|那位|这个|这位|一名|一个|一位|几名|几个|那|这)+/;

/** Words/particles that mark the END of a Chinese subject and START of its predicate/modifier. */
const PREDICATE_STOP_RE = /(?:表情|脸色|神色|面色|神情|眉头|眉心|眉宇|眼睛|双眼|双目|目光|眼神|嘴角|嘴唇|脸上|面上|耳边|手中|手里|手上|怀里|心里|心中|心底|身子|身体|声音|嗓音|语气|口吻|腔调|话音|这话|此话|此言|这番话|话一出口|刚说完|一说完|说完|说罢|说毕|语毕|道罢|若有所思|漫不经心|不动声色|意味深长|不紧不慢|慢条斯理|轻描淡写|斩钉截铁|面无表情|带着|含着|透着|满脸|一脸|面带|面露|哈哈|嘿嘿|呵呵|嘻嘻|咯咯|哼哼|害羞|羞涩|脸红|愤怒|生气|恼怒|暴怒|开心|高兴|喜悦|欢喜|悲伤|难过|伤心|痛苦|惊讶|吃惊|震惊|惊愕|惊恐|害怕|恐惧|紧张|慌张|焦急|焦虑|担忧|担心|激动|兴奋|得意|无奈|尴尬|委屈|疑惑|困惑|迷茫|冷静|平静|严肃|郑重|认真|温柔|轻柔|冰冷|冷漠|讥讽|嘲讽|不屑|鄙夷|厌恶|疯狂|癫狂|崩溃|绝望|虚弱|疲惫|颓然|茫然|呆滞|木然|恍然|愕然|悚然|骇然|惨然|黯然|冷冷|淡淡|轻轻|微微|缓缓|慢慢|默默|静静|急忙|连忙|赶紧|立刻|马上|顿时|瞬间|不由|不禁|忍不住|异常|非常|十分|极为|极其|有些|有点|似乎|好像|仿佛|简直|根本|一边|一面|一听|一愣|一惊|一笑|一叹|一怔|转头|回头|转身|转过|回过|侧头|侧过|偏头|偏过|扭头|扭过|抬头|低头|仰头|抬起|低下|垂下|垂眸|抬眸|抬眼|伸手|抬手|摆手|挥手|招手|负手|背手|抱臂|叉腰|凑近|俯身|弯腰|点点头|摇摇头|咬牙|皱眉|挑眉|咧嘴|撇嘴|抿唇|勾起|扬起|挑起|轻扯|眯起|眯缝|眯了|眯眼|眯着|睁开|闭眼|闭上|起身|站起|站定|坐下|走来|走近|上前|退后|踱步|驻足|推开|拉开|放下|举起|抽出|收起|摸出|掏出|递出|递给|接过|抓起|握住|攥紧|按住|捂住|打量|环顾|沉默|沉吟|思索|清了清|咳了咳|松了口|吐了口|吸了口|咽了口|舔了|开口|张口|张嘴|摇着|拿着|握着|抓着|拉着|扯着|捂着|按着|指着|盯着|看着|望着|瞪着|瞥了|扫了|笑着|冷笑|苦笑|轻笑|大笑|微笑|叹气|叹息|叹了|深吸|冷哼|怒骂|笑骂|怒吼|咆哮|嘶吼|厉声|大喊|大叫|大吼|尖叫|惊叫|惊呼|低语|呢喃|喃喃|嘀咕|嘟囔|威胁|警告|提醒|嘱咐|吩咐|命令|质问|反问|追问|解释|补充|插嘴|打断|安慰|恳求|哀求|说道|问道|答道|回道|笑道|叹道|喝道|怒道|吼道|喊道|叫道|骂道|轻声|低声|冷声|沉声|柔声|朗声|高声|小声|大声|嘶声|沙哑|哽咽|颤声|恶狠狠|阴沉|阴森|幽幽|犹豫|连忙|接着|继续|顿了顿|的话|的地|的|地|得|了|着|过|用|把|被|向|朝|往|对|给|在|将|正|已|刚|忽|猛|也|又|再|还|却|才|就|便|都|只|竟|是|有|不|没|别|无|非|很|挺|太|更|最|真|想|要|能|会|可|该|听|见|闻|感|觉|若|带|含|露|透|道|说|问|答|喊|叫|吼|骂|笑|哭|叹|看|盯|望|瞪|眯|睨|瞥|瞧|瞅|瞄|指|拍|抓|拉|推|踹|踢|砸|挥|摆|摇|点|坐|站|走|跑|冲|退|进|出|来|去|倒|跪|蹲|咬|端|抱|捏|擦|揉|抹|攥|拎|提|捧|递|接|掏|摸|碰|扶|挽|牵|扯|拽|甩|扔|掀|翻|敲|按|捂|挡|拦|躲|闪|跃|跳|跨|迈|踏|踩|趴|躺|靠|倚|眨|闭|睁|抿|撇|咧|皱|拧|耸|跺|愣|怔|僵|颤|抖|舔|嚼|喘|咳|呛|咽|吐|喝|饮|吃)/;

const BAD_SPEAKERS = new Set([
  '他', '她', '它', '我', '你', '您', '咱', '俺', '他们', '她们', '我们', '你们', '大家', '众人', '人们', '有人', '没人', '无人',
  '声音', '嗓音', '话音', '口音', '余音', '语气', '口吻', '笑声', '哭声', '喊声', '叫声', '脚步', '影子', '身影', '人影', '背影', '全场',
  '此时', '这时', '那时', '此刻', '刚才', '刚刚', '忽然', '突然', '接着', '随后', '然后', '于是', '只见', '只是', '其实',
  '不过', '然而', '但是', '可是', '虽然', '因为', '所以', '如果', '要是', '一边', '一面', '对方', '双方', '彼此', '自己',
  '别人', '他人', '旁人', '外人', '某人', '此人', '那人', '这人', '来人', '何人', '用那', '那道', '这道', '一道', '一声',
  '一阵', '一脸', '满脸', '眉头', '眼神', '目光', '脸色', '表情', '神色', '神情', '嘴角', '心中', '心里', '脑海', '耳边',
  '门口', '门外', '窗外', '屋里', '室内', '四周', '周围', '空气', '气氛', '世界', '天地', '时间', '瞬间', '片刻', '良久',
  '转身', '回头', '低头', '抬头', '微微', '轻轻', '缓缓', '慢慢', '冷冷', '淡淡', '终于', '已经', '竟然', '居然', '果然',
  '回来', '出来', '进来', '起来', '下来', '上来', '过来', '原来', '本来', '后来', '未来', '从来', '向来', '一直', '一起', '一边',
  '什么', '怎么', '为何', '哪里', '多少', '几个', '一些', '一点', '有些', '有点', '所有', '一切', '整个', '全部', '其他',
  '话语', '言语', '句子', '文字', '字迹', '纸条', '信纸', '牌匾', '招牌', '招牌上', '墙上', '门上', '现在', '目前', '当时',
  '今天', '明天', '昨天', '今晚', '明早', '早上', '中午', '下午', '晚上', '深夜', '凌晨', '清晨', '黄昏', '傍晚', '半夜',
  '里面', '外面', '上面', '下面', '前面', '后面', '左边', '右边', '中间', '旁边', '附近', '远处', '近处', '这里', '那里',
]);

const PRONOUN_CHAR_RE = /[他她它我你您咱俺]/;
const SUBORDINATE_CLAUSE_START_RE = /^(?:见|看见|见到|听见|听到|听着|望着|看着|盯着|望着|当|趁|随着|沿着|靠着|离着|按照|依照|凭着|借着|经过|穿过|越过)/;
const ADVERBIAL_AFTER_RE = /^(?:地|的(?:地|继续|慢慢|缓缓|轻轻|悄悄|小声|大声|低声|轻声|高声|冷声|沉声|柔声|连声|急忙|连忙|赶紧|立刻|马上|直接|顺手|随手|顺口|脱口|开口|张口|说道|问道|答道|笑道|叹道|喊道|叫道|吼道|骂道|说|道|问|笑|哭|喊|扯|拉|推|抓|拍|打|指|看|盯|望|走|站|坐|点|摇))/;
const REDUPLICATED_ADVERB_RE = /(?:呵呵|哈哈|嘿嘿|嘻嘻|眯眯|悠悠|匆匆|冲冲|冰冰|森森|狠狠|生生|愣愣|勾勾|巍巍|溜溜|飘飘|悄悄|腾腾|洋洋|滋滋|巴巴|乎乎|呼呼|哄哄|喳喳|嚷嚷|喃喃|吞吞|吐吐|吾吾|糊糊|茫茫|沉沉|昏昏|惨惨|凄凄|楚楚|凛凛|兢兢|翼翼)$/;

const BAD_START_CHAR = /^[用把被向朝对给从往在为让叫令使这那此其何谁哪每各某另别不没无非未已正刚将要会能可该竟却但而并或若虽因故就便才又再还也都只很太更最真挺越一二三四五六七八九十百千万几两半满整全所既自由以拿当见趁依]/;
const BAD_END_CHAR = /[的地得了着过呢吗吧啊呀啦哦嗯哈哇哼道说问答喊叫吼骂笑哭叹看听想用那这里中上下前后旁边处声话语气色情样状去起下出进开合着]$/;
const BAD_INNER_CHAR = /[的地得了着过在把被向给和与及从到让叫不没用那这很太更最]/;
const ACTION_SUBJECT_VERB_RE = /^(?:表情|脸色|神色|面色|神情|眉头|眼神|目光|嘴角|唇角|心里|心中|心底|面无表情|不动声色|微微|轻轻|缓缓|慢慢|冷冷|淡淡|默默|静静|急忙|连忙|赶紧|突然|忽然|立刻|马上|刚要|正要|不由|不禁|忍不住|一边|一面|一愣|一惊|一笑|一叹|转身|回头|转头|转过|回过|侧头|侧过|偏头|偏过|扭头|扭过|抬头|低头|仰头|抬起|低下|垂下|垂眸|抬眸|抬眼|抬手|伸手|摆手|挥手|负手|背手|抱臂|叉腰|凑近|俯身|弯腰|皱眉|皱起|挑眉|勾起|扬起|挑起|轻扯|撇嘴|抿唇|眯起|眯缝|眯了|眯眼|眯着|睁开|闭上|闭眼|起身|站起|站起来|站定|坐下|走来|走近|走进|走出|走过去|上前|退后|冲过去|停下|踱步|驻足|推开|拉开|放下|拿起|端起|捧起|接过|递出|递给|递过|握紧|握住|攥紧|按住|捂住|抓起|拔出|抽出|收起|摸出|掏出|举起|拍了拍|拍拍|点点头|点了点头|摇摇头|摇了摇头|咬了咬|咬紧|咬牙|抿了抿|擦了擦|揉了揉|摸了摸|清了清|咳了咳|松了口|吐了口|吸了口|咽了口|舔了|叹了口气|冷笑|轻笑|微笑|笑了笑|哈哈|冷哼|叹息|深吸|盯着|看着|望着|瞪着|看向|望向|瞥了|扫了|打量|环顾|沉默|沉吟|思索|躬身|欠身|行礼|开口|张口|说道|问道|答道|回道|笑道|叹道|喝道|怒道|吼道|喊道|叫道|骂道|低声|轻声|沉声|冷声|大喊|怒吼|大叫|低语|呢喃|喃喃|嘀咕|嘟囔|说|问|答|喊|叫|笑|叹)/;

function validateSpeaker(raw, knownCast = null) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (PRONOUN_CHAR_RE.test(s)) return '';
  if (knownCast?.has(s)) return s;
  if (s.length < 2 || s.length > 12) return '';
  if (BAD_SPEAKERS.has(s)) return '';
  if (!/^[\u4e00-\u9fffA-Za-z·・]+$/.test(s)) return '';
  // Reject ABB / AABB / ABAB reduplicated adverbial manner words (e.g. 傻呵呵, 笑眯眯, 小心翼翼)
  if (REDUPLICATED_ADVERB_RE.test(s)) return '';
  if (s.length === 4 && ((s[0] === s[1] && s[2] === s[3]) || (s[0] === s[2] && s[1] === s[3]))) return '';
  // Full epithets (e.g. 裂唇胖子, 古董店老板, 白胡子老头) are always valid once cleaned
  const ep = EPITHET_AT_START_RE.exec(s);
  if (ep && ep[1] === s) {
    if (BAD_START_CHAR.test(s) && !/^(?:大|二|三|小|老)/.test(s)) return '';
    return s;
  }
  // Standard Chinese personal names are 2–3 chars (4 chars only for compound surnames); foreign transliterations up to 12 chars
  const isForeign = /[·・A-Za-z]/.test(s) || isForeignTranslit(s);
  const maxChineseLen = COMPOUND_SURNAMES.test(s) ? 4 : 3;
  if (!isForeign && s.length > maxChineseLen) return '';
  if (BAD_START_CHAR.test(s)) return '';
  if (!isForeign && BAD_END_CHAR.test(s)) return '';
  if (!isForeign && BAD_INNER_CHAR.test(s)) return '';
  return s;
}

/** Extracts the subject character name from the start of a single Chinese clause. */
function extractSubjectFromClause(clause, knownCast = null, {onlyKnownOrEpithet = false} = {}) {
  let s = String(clause || '').trim();
  if (!s) return '';
  // Subordinate perception/time clauses like "见李火旺接过去" or "当他缓缓睁开眼睛" introduce an object/time, NOT the speaker!
  if (SUBORDINATE_CLAUSE_START_RE.test(s)) return '';
  // Strip repeated leading discourse / time / location words
  let prev = '';
  while (s && s !== prev) {
    prev = s;
    s = s.replace(LEAD_STRIP_RE, '').trim();
  }
  if (!s || SUBORDINATE_CLAUSE_START_RE.test(s)) return '';

  // Handle descriptive pre-modifier ending in 的 right before an epithet, e.g. "穿着破烂道袍的老道士..."
  const deMod = /^[^，。！？；：]{1,14}?的(.+)$/.exec(s);
  if (deMod) {
    const afterDe = deMod[1].trim();
    const epAfterDe = EPITHET_AT_START_RE.exec(afterDe);
    if (epAfterDe) {
      const hit = validateSpeaker(epAfterDe[1], knownCast);
      if (hit) return hit;
    }
  }

  // 1. Check longest known chapter cast name right at start (unless immediately followed by adverbial 的/地)
  if (knownCast?.size) {
    let best = '';
    for (const name of knownCast) {
      if (s.startsWith(name) && name.length > best.length) best = name;
    }
    if (best && !ADVERBIAL_AFTER_RE.test(s.slice(best.length))) return best;
  }

  // 2. Check full descriptive epithet/title at start (never truncated!)
  const ep = EPITHET_AT_START_RE.exec(s);
  if (ep) {
    const afterEp = s.slice(ep[1].length);
    if (!ADVERBIAL_AFTER_RE.test(afterEp)) {
      const hit = validateSpeaker(ep[1], knownCast);
      if (hit) return hit;
    }
  }

  if (onlyKnownOrEpithet) return '';

  // 3. Check full Western middle-dot name, transliteration, compound surname, or common surname right before an action/speech verb
  const head = s.slice(0, 18);
  if (head.length < 2) return '';
  const dotName = extractMiddleDotName(head);
  if (dotName) {
    const hit = validateSpeaker(dotName, knownCast);
    if (hit) return hit;
  }
  const foreignMatch = /^([\u4e00-\u9fff·・]{3,10})(?=[\u4e00-\u9fff])/.exec(head);
  if (foreignMatch && isForeignTranslit(foreignMatch[1]) && ACTION_SUBJECT_VERB_RE.test(s.slice(foreignMatch[1].length))) {
    const hit = validateSpeaker(foreignMatch[1], knownCast);
    if (hit) return hit;
  }
  if (COMPOUND_SURNAMES.test(head)) {
    for (const len of [4, 3]) {
      const cand = head.slice(0, len);
      if (cand.length === len && ACTION_SUBJECT_VERB_RE.test(s.slice(len))) {
        const hit = validateSpeaker(cand, knownCast);
        if (hit) return hit;
      }
    }
  }
  if (COMMON_SURNAMES.has(head[0])) {
    for (const len of [3, 2]) {
      const cand = head.slice(0, len);
      if (cand.length === len && ACTION_SUBJECT_VERB_RE.test(s.slice(len)) && !ADVERBIAL_AFTER_RE.test(s.slice(len))) {
        const hit = validateSpeaker(cand, knownCast);
        if (hit) return hit;
      }
    }
  }

  // 4. Slice up to the earliest predicate/modifier boundary (at offset >= 2)
  const tail = head.slice(2);
  const stop = PREDICATE_STOP_RE.exec(tail);
  const candidate = stop ? head.slice(0, 2 + stop.index) : head;
  // Golden Grammar Rule: if candidate is immediately followed by 地 or 的+verb (e.g. 傻呵呵的继续说道, 依恋的地扯了扯),
  // it is an adverbial manner modifier, NEVER a person name!
  const afterCand = s.slice(candidate.length);
  if (ADVERBIAL_AFTER_RE.test(afterCand)) return '';
  // Reject if the first chars themselves are a predicate/action (e.g. "笑着说道", "用那声音")
  const earlyStop = PREDICATE_STOP_RE.exec(head);
  if (earlyStop && earlyStop.index === 0) return '';
  return validateSpeaker(candidate, knownCast);
}

const ABORTED_SPEECH_RE = /(?:刚要|正要|正想|正欲|想要|刚想|正准备|话到嘴边|欲言又止|刚张开嘴|刚张口)(?:开口|说话|说|问|答|解释|反驳|回话)?/;
const INTERRUPTED_CUE_RE = /(?:阻止|打断|拦住|拦下|制止|捂住|按住|摆手|抬手|抬起(?:了)?(?:右|左)?手|挥手|没来得及|咽了回去)/;
const FOCUS_SHIFT_RE = /^(?:(?:他|她|它|我|你)?(?:却|就|便|只|忽|突然|忽然|猛地|正好|刚好|立刻|马上|随即|紧接着|转身|回头|抬头|低头|抬眼)?(?:看到|看见|见到|见|望见|瞧见|发现|被))(.+)$/;
const PASSIVE_ACTOR_RE = /(?:却被|就被|便被|忽被|突然被|猛地被|被)([\u4e00-\u9fffA-Za-z·・]{2,}.+)$/;
const ACTIVE_ACTOR_VERB_RE = /(?:阻止|打断|拦住|拦下|制止|捂住|按住|抬起|抬手|摆手|挥手|伸手|伸出|摇了摇头|摇头|点点头|点头|冷笑|冷哼|轻笑|微笑|笑了笑|皱眉|皱起眉|瞪了|盯着|看向|望向|望着|看着|转过身|转身|回头|走来|走近|上前|站起|起身|坐下|拍了拍|拍拍|叹了口气|开口|说道|道)/;
const PASSIVE_REACTION_ONLY_RE = /(?:浑身一颤|身子一颤|身体一僵|浑身一僵|脸色一白|脸色大变|脸色一沉|心中一惊|心里一惊|心头一震|吓得|惊得|愣了|愣住|怔住|呆住|后退|退了半步|咽了口唾沫|不敢作声|沉默不语)/;
const CONTRAST_SPEAKER_LEAD_RE = /^(?:而|但|但是|却|可是|不过|倒是|反倒是|一旁的|身旁的|旁边的|对面的|身后的|门外的)/;
const LISTENER_REACTION_RE = /(?:闻言|听罢|听完|听了这话|听了这番话|听到这话|听到这里|听见这话|听得这话|一听这话|一听|听了|听着这话)/;

/** Extracts the active speaker from a pure action/interruption beat right before a quote. */
function extractActionBeatSpeaker(lastSent, knownCast = null) {
  const clauses = String(lastSent || '').split(/[，,、；;：:]+/).map(x => x.trim()).filter(Boolean);
  if (!clauses.length) return {speaker: '', shifted: false, aborted: false};
  const abortedFirst = ABORTED_SPEECH_RE.test(clauses[0]) && INTERRUPTED_CUE_RE.test(lastSent);

  for (let i = clauses.length - 1; i >= 0; i--) {
    const cl = clauses[i];
    // Skip pure passive shock/fear reactions (e.g. "李火旺浑身一颤" / "吓得后退两步") — not a speaker shift!
    if (PASSIVE_REACTION_ONLY_RE.test(cl) && !hasSpeechEnding(cl)) continue;
    // 1. Focus-shift / perception entry (e.g. "就看到丹阳子抬起右手阻止了自己" / "只见老道士缓步走来")
    //    Require an active verb on the observed actor (never shift on "听到丹阳子的声音")!
    const shift = FOCUS_SHIFT_RE.exec(cl);
    if (shift) {
      const tail = shift[1].trim();
      const hasAction = ACTIVE_ACTOR_VERB_RE.test(tail);
      if (hasAction && !/^[^，。！？]{1,8}的声音/.test(tail)) {
        const hit = extractSubjectFromClause(tail, knownCast, {onlyKnownOrEpithet: false});
        if (hit) return {speaker: hit, shifted: true, aborted: false};
      }
    }
    // 2. Mid-clause passive interrupter (e.g. "李火旺刚要开口却被丹阳子打断了")
    const passive = PASSIVE_ACTOR_RE.exec(cl);
    if (passive) {
      const tail = passive[1].trim();
      const hasAction = ACTIVE_ACTOR_VERB_RE.test(tail);
      const hit = extractSubjectFromClause(tail, knownCast, {onlyKnownOrEpithet: !hasAction});
      if (hit) return {speaker: hit, shifted: true, aborted: false};
    }
    // 3. New explicit subject in a later clause (e.g. "李火旺刚要开口，丹阳子抬手拦住了他")
    if (i > 0) {
      const hasAction = ACTIVE_ACTOR_VERB_RE.test(cl);
      if (hasAction) {
        const hit = extractSubjectFromClause(cl, knownCast, {onlyKnownOrEpithet: false});
        if (hit) return {speaker: hit, shifted: true, aborted: false};
      }
    }
  }

  // 4. Fall back to clause 0 subject ONLY if it was not an aborted/interrupted speech attempt or passive reaction
  if (abortedFirst) return {speaker: '', shifted: false, aborted: true};
  if (PASSIVE_REACTION_ONLY_RE.test(clauses[0]) && !hasSpeechEnding(clauses[0])) {
    return {speaker: '', shifted: false, aborted: false};
  }
  return {
    speaker: extractSubjectFromClause(clauses[0] || '', knownCast, {onlyKnownOrEpithet: true}),
    shifted: false,
    aborted: false,
  };
}

/** Extracts speaker from text immediately before a quote (must end with a speech verb or colon, or be an explicit clause). */
function extractSpeakerFromSpeechClause(text, knownCast = null, {requireSpeechVerb = true} = {}) {
  const s = String(text || '').trim();
  if (!s) return '';
  const sentences = s.split(/[。！？!?\n]+/).map(x => x.trim()).filter(Boolean);
  const lastSent = sentences.at(-1) || '';
  if (!lastSent) return '';
  const hasExplicitSpeech = hasSpeechEnding(lastSent) || /[：:]$/.test(s);
  if (requireSpeechVerb && !hasExplicitSpeech) return '';

  const clauses = lastSent.split(/[，,、；;：:]+/).map(x => x.trim()).filter(Boolean);
  // When there is NO explicit speech verb (pure action sentence before quote), respect focus shifts
  // & interruptions (e.g. "李火旺刚要开口，就看到丹阳子抬起右手阻止了自己。" -> 丹阳子).
  if (!hasExplicitSpeech) {
    return extractActionBeatSpeaker(lastSent, knownCast).speaker;
  }
  // 1. Check the final speech clause itself first (e.g. "..., 丹阳子冷笑道：")
  const lastClause = clauses.at(-1) || '';
  const directLast = extractSubjectFromClause(lastClause, knownCast);
  if (directLast) return directLast;
  // 2. If a later non-first clause explicitly pivots speaker with contrast/location lead ("..., 而丹阳子却皱眉，冷声道：")
  for (let i = clauses.length - 2; i >= 1; i--) {
    if (CONTRAST_SPEAKER_LEAD_RE.test(clauses[i])) {
      const pivot = extractSubjectFromClause(clauses[i], knownCast);
      if (pivot) return pivot;
    }
  }
  // 3. Otherwise in Chinese syntax the sentence's primary subject is clause 0 ("李火旺刚想回答，白灵淼已经不见了，只得叹道：" -> 李火旺)
  const firstHit = extractSubjectFromClause(clauses[0], knownCast);
  if (firstHit) return firstHit;
  // 4. Fallback: scan remaining intermediate clauses forward
  for (let i = 1; i < clauses.length - 1; i++) {
    const hit = extractSubjectFromClause(clauses[i], knownCast);
    if (hit) return hit;
  }
  return '';
}

/** Extracts the LISTENER name when a paragraph opens with a hearing reaction (e.g. "丹阳子闻言脸色一沉..."). */
function extractListenerReaction(para, knownCast = null) {
  const s = String(para || '').trim();
  if (!s) return '';
  const firstClause = s.split(/[，,。！？!?；;：:\n]+/)[0]?.trim() || '';
  if (!firstClause || !LISTENER_REACTION_RE.test(firstClause)) return '';
  const beforeCue = firstClause.split(LISTENER_REACTION_RE)[0]?.trim() || '';
  if (!beforeCue) return '';
  return extractSubjectFromClause(beforeCue, knownCast, {onlyKnownOrEpithet: false});
}

const POST_REACTION_RE = /(?:这话一出|此话一出|此言一出|这番话一出|话音刚落|话音未落|话一出口|刚说完|一说完|说完|说罢|说毕|语毕|道罢|刚一开口|开口之后|话还没说完)/;

/** Extracts speaker from text immediately AFTER a quote (same-para post-tag or next-para post-attribution). */
function extractSpeakerAfterQuote(text, knownCast = null) {
  const s = String(text || '').trim();
  if (!s) return '';
  const firstSent = s.split(/[。！？!?\n]+/)[0]?.trim() || '';
  if (!firstSent) return '';
  const firstClause = firstSent.split(/[，,、；;]+/)[0]?.trim() || '';
  // Pattern A: "李火旺这话一出，惊骇全场鸦雀无声。" / "沈砚说完，转身离去。"
  if (POST_REACTION_RE.test(firstClause)) {
    const hit = extractSubjectFromClause(firstClause, knownCast);
    if (hit) return hit;
  }
  // Pattern B: "裂唇胖子表情异常愤怒地威胁道。" / "林渊轻声笑道。"
  if (hasSpeechEnding(firstSent)) {
    const clauses = firstSent.split(/[，,、；;]+/).map(x => x.trim()).filter(Boolean);
    for (const cl of clauses) {
      const hit = extractSubjectFromClause(cl, knownCast);
      if (hit) return hit;
    }
  }
  return '';
}

/** True when a whole paragraph is a trailing post-attribution belonging to the PREVIOUS quoted paragraph. */
function isPostAttributionParagraph(para, knownCast = null) {
  const t = String(para || '').trim();
  if (!t || t.length > 52) return false;
  if (/^[「『“]/.test(t) || /[：:]$/.test(t)) return false;
  const speaker = extractSpeakerAfterQuote(t, knownCast);
  if (!speaker) return false;
  // Ends with a speech verb + period (like "裂唇胖子表情异常愤怒地威胁道。") or starts with reaction ("李火旺这话一出，...")
  return (hasSpeechEnding(t) && /[。！!]$/.test(t)) || POST_REACTION_RE.test(t.split(/[，,。！？]/)[0] || '');
}

/** Harvests high-confidence surname/foreign/epithet subjects from narration action clauses. */
function harvestActionSubject(clause) {
  let s = String(clause || '').trim();
  if (!s || SUBORDINATE_CLAUSE_START_RE.test(s)) return {name: '', weight: 0};
  let prev = '';
  while (s && s !== prev) { prev = s; s = s.replace(LEAD_STRIP_RE, '').trim(); }
  if (!s || SUBORDINATE_CLAUSE_START_RE.test(s)) return {name: '', weight: 0};
  // 1. Full Western middle-dot name (e.g. 夏尔·凡多姆海恩, 塞巴斯蒂安·米卡利斯) -> unmistakable (+2)
  const dm = extractMiddleDotName(s.slice(0, 18));
  if (dm) {
    const hit = validateSpeaker(dm);
    if (hit) return {name: hit, weight: 2};
  }
  // 2. Full epithet followed by action verb -> strong signal (+2)
  const ep = EPITHET_AT_START_RE.exec(s);
  if (ep && ACTION_SUBJECT_VERB_RE.test(s.slice(ep[1].length))) {
    const hit = validateSpeaker(ep[1]);
    if (hit) return {name: hit, weight: 2};
  }
  // 3. Foreign transliteration name followed by action verb -> +1
  const fm = /^([\u4e00-\u9fff·・]{3,10})(?=[\u4e00-\u9fff])/.exec(s.slice(0, 16));
  if (fm && isForeignTranslit(fm[1]) && ACTION_SUBJECT_VERB_RE.test(s.slice(fm[1].length))) {
    const hit = validateSpeaker(fm[1]);
    if (hit) return {name: hit, weight: 1};
  }
  // 3. Compound surname (3–4 chars) or common surname (2–3 chars) followed by action verb -> +1
  const head = s.slice(0, 12);
  if (COMPOUND_SURNAMES.test(head)) {
    for (const len of [4, 3]) {
      const cand = head.slice(0, len);
      if (cand.length === len && ACTION_SUBJECT_VERB_RE.test(s.slice(len))) {
        const hit = validateSpeaker(cand);
        if (hit) return {name: hit, weight: 1};
      }
    }
  }
  if (head.length >= 2 && COMMON_SURNAMES.has(head[0])) {
    for (const len of [3, 2]) {
      const cand = head.slice(0, len);
      if (cand.length === len && ACTION_SUBJECT_VERB_RE.test(s.slice(len)) && !ADVERBIAL_AFTER_RE.test(s.slice(len))) {
        const hit = validateSpeaker(cand);
        if (hit) return {name: hit, weight: 1};
      }
    }
  }
  return {name: '', weight: 0};
}

/** Pass 1: Scan the chapter (plus optional cross-chapter bookCast) to build a high-confidence Cast Roster. */
export function discoverChapterCast(paras = [], {bookCast = null, aliasMap = null} = {}) {
  const weights = new Map();
  const bump = (name, w = 3) => {
    if (!name) return;
    weights.set(name, (weights.get(name) || 0) + w);
  };
  if (bookCast) {
    for (const n of bookCast) {
      const clean = String(n || '').trim();
      if (clean && !PRONOUN_CHAR_RE.test(clean) && !BAD_SPEAKERS.has(clean)) bump(clean, 3);
    }
  }
  if (aliasMap) {
    const entries = aliasMap instanceof Map ? [...aliasMap.entries()] : Object.entries(aliasMap);
    for (const [from, to] of entries) {
      if (from) bump(String(from).trim(), 3);
      if (to) bump(String(to).trim(), 3);
    }
  }
  for (const para of paras) {
    const t = String(para || '').trim();
    if (!t) continue;
    const parts = t.split(QUOTE_SPLIT).filter(x => x && x.trim());
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      const isQuote = /^[「『“]/.test(part) && /[」』”]$/.test(part);
      if (isQuote) {
        if (i > 0) bump(extractSpeakerFromSpeechClause(parts[i - 1], null, {requireSpeechVerb: true}), 3);
        if (i + 1 < parts.length) bump(extractSpeakerAfterQuote(parts[i + 1], null), 3);
        // Vocative at the opening of a quote (e.g. "丹阳子，……" or "白灵淼！") adds gentle weight (+1)
        const inner = part.slice(1, -1).trim();
        const vm = /^([\u4e00-\u9fff·・]{2,6})[，,！!？?：:]/.exec(inner);
        if (vm && (COMMON_SURNAMES.has(vm[1][0]) || COMPOUND_SURNAMES.test(vm[1]) || isForeignTranslit(vm[1]) || EPITHET_AT_START_RE.test(vm[1]))) {
          const vHit = validateSpeaker(vm[1]);
          if (vHit) bump(vHit, 1);
        }
      } else {
        // Narration action-subject harvesting across clauses
        const sents = part.split(/[。！？!?\n]+/);
        for (const sent of sents) {
          const clauses = sent.split(/[，,、；;：:]+/);
          for (const cl of clauses) {
            const h = harvestActionSubject(cl);
            if (h.name) bump(h.name, h.weight);
          }
        }
      }
    }
    if (/[：:]$/.test(t) || hasSpeechEnding(t)) {
      bump(extractSpeakerFromSpeechClause(t, null, {requireSpeechVerb: false}), 3);
    }
    if (POST_REACTION_RE.test(t)) {
      bump(extractSpeakerAfterQuote(t, null), 3);
    }
  }
  const cast = new Set();
  for (const [name, w] of weights) {
    if (w >= 2) cast.add(name);
  }
  return cast;
}

/**
 * Unifies unambiguous short aliases into their canonical full chapter name:
 * - Short epithets: "胖子" -> "裂唇胖子", "老板" -> "古董店老板"
 * - Given names of 3-char Chinese names: "火旺" -> "李火旺", "灵淼" -> "白灵淼"
 * - Western first names before middle dot: "夏尔" -> "夏尔·凡多姆海恩"
 * - Familiar 老/小 + surname: "老李" / "小李" -> "李火旺" (only when surname is unique in chapter)
 * - Explicit user/book customAliases overrides.
 */
export function buildCastAliasMap(cast, customAliases = null) {
  const names = [...(cast || [])];
  const aliases = new Map();
  if (customAliases) {
    const entries = customAliases instanceof Map ? [...customAliases.entries()] : Object.entries(customAliases);
    for (const [from, to] of entries) {
      if (from && to && from !== to) aliases.set(String(from).trim(), String(to).trim());
    }
  }
  for (const shortName of names) {
    if (aliases.has(shortName)) continue;
    if (shortName.length < 2 || shortName.length > 6) continue;
    // 1. Western middle-dot prefix match (e.g. "夏尔" -> "夏尔·凡多姆海恩", "塞巴斯蒂安" -> "塞巴斯蒂安·米卡利斯")
    const dotLonger = names.filter(full => full.length > shortName.length + 1 && (full.startsWith(shortName + '·') || full.startsWith(shortName + '・')));
    if (dotLonger.length === 1) { aliases.set(shortName, dotLonger[0]); continue; }
    // 2. Suffix match for epithets ("胖子" -> "裂唇胖子") or given names ("火旺" -> "李火旺")
    if (shortName.length <= 3) {
      const longer = names.filter(full => full.length > shortName.length && full.endsWith(shortName) && !/[·・]/.test(full));
      if (longer.length === 1) { aliases.set(shortName, longer[0]); continue; }
    }
    // 3. Familiar 老/小 + surname ("老李" / "小李" -> unique "李XX")
    if (shortName.length === 2 && /^[老小阿]$/.test(shortName[0]) && COMMON_SURNAMES.has(shortName[1])) {
      const fam = names.filter(full => full.length >= 2 && full.length <= 3 && full[0] === shortName[1] && full !== shortName && !EPITHET_AT_START_RE.test(full));
      if (fam.length === 1) aliases.set(shortName, fam[0]);
    }
  }
  // Flatten transitive alias chains safely (A -> B -> C becomes A -> C)
  for (const [k, v] of aliases) {
    let cur = v, hops = 0;
    while (aliases.has(cur) && hops++ < 4) cur = aliases.get(cur);
    if (cur !== k) aliases.set(k, cur);
  }
  return aliases;
}

/** Learns character gender hints ('f' | 'm') from epithets and same-sentence pronoun co-occurrence. */
function discoverCastGenders(paras, cast, aliases) {
  const canon = n => (n ? (aliases.get(n) || n) : '');
  const votes = new Map();
  const add = (name, g, w = 1) => {
    const c = canon(name);
    if (!c) return;
    let rec = votes.get(c);
    if (!rec) { rec = {m: 0, f: 0}; votes.set(c, rec); }
    rec[g] += w;
  };
  for (const n of cast) {
    if (FEMALE_EPITHET_RE.test(n)) add(n, 'f', 6);
    else if (MALE_EPITHET_RE.test(n)) add(n, 'm', 6);
  }
  for (const para of paras) {
    const plain = String(para || '').replace(QUOTE_SPLIT, ' ');
    const sents = plain.split(/[。！？!?\n]+/);
    for (const sent of sents) {
      const clauses = sent.split(/[，,、；;：:]+/).map(x => x.trim()).filter(Boolean);
      if (clauses.length < 2) continue;
      const subj = extractSubjectFromClause(clauses[0], cast, {onlyKnownOrEpithet: true});
      if (!subj) continue;
      for (let i = 1; i < clauses.length; i++) {
        let cl = clauses[i].replace(LEAD_STRIP_RE, '').trim();
        if (/^她(?![们])/.test(cl)) { add(subj, 'f', 1); break; }
        if (/^他(?![们])/.test(cl)) { add(subj, 'm', 1); break; }
      }
    }
  }
  const genders = new Map();
  for (const [name, rec] of votes) {
    if (rec.f >= 1 && rec.f >= rec.m * 2 + 1) genders.set(name, 'f');
    else if (rec.m >= 1 && rec.m >= rec.f * 2 + 1) genders.set(name, 'm');
  }
  return genders;
}

/** Extracts an opening or closing vocative inside a quote (e.g. "丹阳子！你……" or "怎么了，白灵淼？"). */
function extractQuoteVocative(inner, knownCast, castAliases) {
  const s = String(inner || '').trim();
  if (!s) return '';
  const matchName = raw => {
    if (!raw) return '';
    if (castAliases.has(raw)) return castAliases.get(raw);
    if (knownCast.has(raw)) return raw;
    if (raw.length === 2) {
      const hits = [];
      for (const name of knownCast) {
        if (name.length === 3 && name.endsWith(raw) && !/[·・]/.test(name)) hits.push(castAliases.get(name) || name);
      }
      const uniq = [...new Set(hits)];
      if (uniq.length === 1) return uniq[0];
    }
    return '';
  };
  const openM = /^([\u4e00-\u9fffA-Za-z·・]{2,10})[，,！!？?：:、\s]/.exec(s);
  if (openM) {
    const h = matchName(openM[1]);
    if (h) return h;
  }
  const closeM = /[，,、\s]([\u4e00-\u9fffA-Za-z·・]{2,10})[？?！!。…~～]*$/.exec(s);
  if (closeM) {
    const h = matchName(closeM[1]);
    if (h) return h;
  }
  return '';
}

const SAME_SPEAKER_CONTINUATION_RE = /(?:又|再|继续|接着|紧接着|补充|顿了顿|停顿|话音未落|话音刚落)/;

/**
 * If the next paragraph opens with an explicit speaker replying ("丹阳子冷笑一声，开口道：“就凭你？”")
 * without same-speaker continuation words ("又/继续/接着"), returns that replier so bare ping-pong
 * never misattributes the preceding bare quote to the person about to reply.
 */
function extractNextParaReplier(nextPara, knownCast) {
  const s = String(nextPara || '').trim();
  const qIdx = s.search(/[「『“]/);
  if (qIdx <= 1) return '';
  const lead = s.slice(0, qIdx).trim();
  if (!lead || lead.length > 48 || SAME_SPEAKER_CONTINUATION_RE.test(lead)) return '';
  return extractSpeakerFromSpeechClause(lead, knownCast, {requireSpeechVerb: true})
    || extractSpeakerFromSpeechClause(lead, knownCast, {requireSpeechVerb: false});
}

/** Resolves an explicit main-clause pronoun speech subject ("他冷笑道：" / "她轻声说：" / "对方叹道：") from scene context. */
function resolvePronounSpeaker(clauseText, scene) {
  const s = String(clauseText || '').trim();
  if (!s) return '';
  const sentences = s.split(/[。！？!?\n]+/).map(x => x.trim()).filter(Boolean);
  const lastSent = sentences.at(-1) || '';
  if (!lastSent) return '';
  if (!hasSpeechEnding(lastSent) && !/[：:]$/.test(s)) return '';
  const clauses = lastSent.split(/[，,、；;：:]+/).map(x => x.trim()).filter(Boolean);
  if (!clauses.length) return '';
  // Never resolve when the sentence opens with a subordinate perception/time clause ("当他缓缓睁开眼...", "见李火旺...")
  if (SUBORDINATE_CLAUSE_START_RE.test(clauses[0])) return '';
  for (let i = clauses.length - 1; i >= 0; i--) {
    let cl = clauses[i];
    if (SUBORDINATE_CLAUSE_START_RE.test(cl)) continue;
    let prev = '';
    while (cl && cl !== prev) { prev = cl; cl = cl.replace(LEAD_STRIP_RE, '').trim(); }
    if (!cl) continue;
    if (/^对方/.test(cl)) {
      if (scene.duo.length >= 2) return scene.lastSpeaker === scene.duo[0] ? scene.duo[1] : scene.duo[0];
      return '';
    }
    if (/^她(?![们])/.test(cl)) return scene.lastFemale || '';
    if (/^他(?![们])/.test(cl)) {
      if (scene.lastActor && scene.genders.get(scene.lastActor) !== 'f') return scene.lastActor;
      if (scene.lastMale) return scene.lastMale;
      const nonFemale = scene.actors.find(a => scene.genders.get(a) !== 'f');
      return nonFemale || '';
    }
  }
  return '';
}

/** Convenience helper to export canonical chapter cast names for cross-chapter continuity. */
export function extractChapterCast(paras = [], opts = {}) {
  const cast = discoverChapterCast(paras, opts);
  const aliases = buildCastAliasMap(cast, opts.aliasMap);
  const hidden = new Set(opts.hiddenNames || []);
  const out = new Set();
  for (const name of cast) {
    const c = aliases.get(name) || name;
    if (c && !hidden.has(c)) out.add(c);
  }
  return [...out];
}

/** Splits a long narration or monologue block into readable 1–3 sentence storyboard beats (~90 chars target). */
function splitNarration(text, max = 92) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= max) return [clean];
  const sentences = clean.match(/[^。！？!?…；;]+[。！？!?…；;]*[」』”"’）)]*/g) || [clean];
  const out = [];
  let buf = '';
  const flushLong = piece => {
    if (piece.length <= max + 14) { out.push(piece.trim()); return; }
    // Sub-split extra-long run-on sentences at commas/colons so a single box never fills the whole phone screen
    const clauses = piece.match(/[^，,：:]+[，,：:]*/g) || [piece];
    let sub = '';
    for (const cl of clauses) {
      if (sub && (sub.length + cl.length) > max) { out.push(sub.trim()); sub = cl; }
      else sub += cl;
    }
    if (sub.trim()) out.push(sub.trim());
  };
  for (const s of sentences) {
    if (buf && (buf.length + s.length) > max) {
      flushLong(buf);
      buf = s;
    } else {
      buf += s;
    }
  }
  if (buf.trim()) flushLong(buf);
  return out;
}

/** Splits a long spoken quote into ~84-char pages while preserving opening/closing quote marks cleanly. */
function splitDialogueQuote(fullQuote, max = 84) {
  const raw = String(fullQuote || '').trim();
  if (raw.length <= max + 12) return [raw];
  const openQ = /^[「『“]/.test(raw) ? raw[0] : '';
  const closeQ = /[」』”]$/.test(raw) ? raw.at(-1) : '';
  const inner = (openQ && closeQ) ? raw.slice(1, -1).trim() : raw;
  const parts = splitNarration(inner, max);
  if (parts.length <= 1) return [raw];
  return parts.map((chunk, idx) => `${idx === 0 ? openQ : ''}${chunk}${idx === parts.length - 1 ? closeQ : ''}`);
}

/** Short standalone dramatic beats rendered as full-screen Kinetic Display Typography. */
function isImpactBeat(text, fx, tone) {
  const t = String(text || '').trim();
  if (!t || t.length > 18) return false;
  if (fx.impact || fx.flash || fx.blackout) return true;
  if (tone === 'shout' && t.length <= 12) return true;
  return false;
}

const THOUGHT_HINT = /^(?:（[\s\S]+）|\([\s\S]+\))$|心想|暗想|暗道|心底|默念|脑海里|内心独白/;
const LETTER_HINT = /(?:信上写着|纸条上写着|信纸上|日记里|字条上|告示上|留言写着|便签上|碑文写着)[：:]/;
const QUOTE_SPLIT = /(「[^」\n]{1,280}」|『[^』\n]{1,280}』|“[^”\n]{1,280}”)/g;

/**
 * Splits a paragraph into tokens, keeping non-dialogue quotes (citations, signs, short inline terms,
 * inline onomatopoeia) merged naturally inside narration text while isolating genuine spoken dialogue
 * and standalone comic SFX stamps.
 */
function tokenizeParagraph(para, knownCast) {
  const rawParts = para.split(QUOTE_SPLIT).filter(x => x && x.trim());
  const isOnlyPart = rawParts.length === 1;
  const tokens = [];

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i].trim();
    if (!part) continue;
    const isQuote = /^[「『“]/.test(part) && /[」』”]$/.test(part);
    if (!isQuote) {
      if (tokens.length && tokens.at(-1).type === 'narrate') tokens.at(-1).text += part;
      else tokens.push({type: 'narrate', text: part});
      continue;
    }

    const inner = part.slice(1, -1).trim();
    if (!inner) continue;
    const before = i > 0 ? rawParts[i - 1].trim() : '';
    const after = i + 1 < rawParts.length ? rawParts[i + 1].trim() : '';

    // 1. Onomatopoeia / sound effect quote
    if (isOnomatopoeia(inner)) {
      if (isOnlyPart) {
        tokens.push({type: 'sfx', text: part, inner});
      } else {
        // Embedded sound word (e.g. 发出“咔嚓”一声): keep inside narration so prose flows smoothly
        if (tokens.length && tokens.at(-1).type === 'narrate') tokens.at(-1).text += part;
        else tokens.push({type: 'narrate', text: part});
      }
      continue;
    }

    // 2. Non-dialogue citation / sign / emphasized term
    const hasSpeechCueBefore = before && (/[：:]$/.test(before) || hasSpeechEnding(before));
    const hasSpeechCueAfter = after && !!extractSpeakerAfterQuote(after, knownCast);
    const isExplicitCitation = (before && CITATION_BEFORE_RE.test(before)) || (after && CITATION_AFTER_RE.test(after));
    const isShortInlineTerm = !isOnlyPart && !hasSpeechCueBefore && !hasSpeechCueAfter
      && inner.length <= 8 && !/[。！？!?…]/.test(inner);

    if (isExplicitCitation || isShortInlineTerm) {
      if (tokens.length && tokens.at(-1).type === 'narrate') tokens.at(-1).text += part;
      else tokens.push({type: 'narrate', text: part});
      continue;
    }

    tokens.push({type: 'dialogue', text: part, inner});
  }
  return tokens;
}

/** Extracts a concise stage-direction action/manner phrase from a short attribution clause (e.g. "表情异常愤怒地威胁道"). */
function extractStageDirection(clause, speaker) {
  let s = String(clause || '').trim().replace(/[：:，,。！？!?\s]+$/g, '');
  if (!s || !speaker) return '';
  const idx = s.indexOf(speaker);
  if (idx >= 0) s = s.slice(idx + speaker.length).trim();
  s = s.replace(/^[，,\s]+/, '').trim();
  if (!s || s.length < 3 || s.length > 18) return '';
  if (/^(?:说道|问道|答道|回道|说|道|问|答|开口|开口道)$/.test(s)) return '';
  return s;
}

/** Pre-scans the opening paragraphs (stopping before any time-skip) to set initial scene mood right on entry. */
export function scanOpeningMood(paras = [], title = '') {
  const chunk = [title];
  for (let i = 0; i < Math.min(5, paras.length); i++) {
    if (i > 0 && storyFx(paras[i]).skip) break;
    chunk.push(paras[i]);
  }
  const sample = chunk.filter(Boolean).join('\n');
  const fx = storyFx(sample);
  const sound = detectBookSounds(sample);
  const grade = detectSceneGrade(sample, fx) || 'night';
  return {
    grade,
    weather: fx.weather === 'clear' ? '' : fx.weather,
    ambience: sound.ambience === '停' ? '' : sound.ambience,
    place: fx.place || '',
  };
}

/**
 * Converts a chapter's raw text or paragraph list into choreographed Literary Theater 3.0 beats.
 * Each beat carries: { kind, text, speaker, stageDir, side, hue, feel, tone, mark, burst, bars, fx, sound, paraIndex }
 */
export function parseBookBeats(input, {chapterTitle = '', startPara = 0, bookCast = null, aliasMap = null, hiddenNames = null, speakerOverrides = null} = {}) {
  const rawParas = Array.isArray(input)
    ? input.map(s => String(s || '').trim()).filter(Boolean)
    : String(input || '').replace(/\r\n?/g, '\n').split(/\n+/).map(s => s.trim()).filter(Boolean);

  // Pass 1: discover full cast names & epithets across the chapter (+ cross-chapter bookCast) and unify aliases
  const knownCast = discoverChapterCast(rawParas, {bookCast, aliasMap});
  const castAliases = buildCastAliasMap(knownCast, aliasMap);
  const hiddenSet = new Set(hiddenNames || []);
  const canonicalSpeaker = name => {
    if (!name) return '';
    const c = castAliases.get(name) || name;
    return hiddenSet.has(c) ? '' : c;
  };
  const genders = discoverCastGenders(rawParas, knownCast, castAliases);
  const opening = scanOpeningMood(rawParas.slice(Math.max(0, startPara)), chapterTitle);
  const beats = [];

  if (chapterTitle && startPara === 0) {
    beats.push({
      kind: 'title',
      text: chapterTitle.trim(),
      speaker: '',
      stageDir: '',
      side: 'center',
      hue: 38,
      feel: '',
      tone: '',
      mark: '',
      burst: '',
      bars: false,
      fx: {...storyFx(chapterTitle), grade: opening.grade, weather: opening.weather, place: opening.place},
      sound: {ambience: opening.ambience, sfx: ''},
      paraIndex: 0,
    });
  }

  let lastSide = 'right';
  const sideOf = new Map();
  const assignSide = name => {
    if (!name) {
      const s = lastSide === 'left' ? 'right' : 'left';
      lastSide = s;
      return s;
    }
    if (sideOf.has(name)) {
      const s = sideOf.get(name);
      lastSide = s;
      return s;
    }
    const s = lastSide === 'left' ? 'right' : 'left';
    sideOf.set(name, s);
    lastSide = s;
    return s;
  };

  // Active scene participant & dialogue turn-taking state (resets on time skip / place change / long narration)
  const scene = {duo: [], actors: [], present: [], lastSpeaker: '', lastActor: '', lastMale: '', lastFemale: '', genders, narrGap: 0, bareStreak: 0};
  const notePresent = name => {
    const c = canonicalSpeaker(name);
    if (!c) return;
    scene.present = [c, ...scene.present.filter(x => x !== c)].slice(0, 4);
  };
  const noteActor = name => {
    const c = canonicalSpeaker(name);
    if (!c) return;
    scene.lastActor = c;
    scene.actors = [c, ...scene.actors.filter(x => x !== c)].slice(0, 4);
    notePresent(c);
    const g = genders.get(c);
    if (g === 'f') scene.lastFemale = c;
    else if (g === 'm') scene.lastMale = c;
  };
  const noteSpeaker = name => {
    const c = canonicalSpeaker(name);
    if (!c) {
      // An unidentified speaker breaks two-party ping-pong certainty
      scene.lastSpeaker = '';
      scene.bareStreak = 0;
      return;
    }
    noteActor(c);
    scene.lastSpeaker = c;
    scene.duo = [c, ...scene.duo.filter(x => x !== c)].slice(0, 2);
    scene.narrGap = 0;
  };
  const resetSceneTurns = () => {
    scene.duo = [];
    scene.present = [];
    scene.lastSpeaker = '';
    scene.bareStreak = 0;
  };
  const scanNarrationActors = text => {
    const t = String(text || '');
    const sents = t.split(/[。！？!?\n]+/).map(x => x.trim()).filter(Boolean);
    for (const sent of sents) {
      const clauses = sent.split(/[，,、；;：:]+/).map(x => x.trim()).filter(Boolean);
      for (const cl of clauses) {
        const sub = extractSubjectFromClause(cl, knownCast, {onlyKnownOrEpithet: true});
        if (sub) noteActor(sub);
      }
    }
    // Also record known characters mentioned as objects/listeners in the scene (e.g. "转身看着白灵淼")
    for (const name of knownCast) {
      if (name.length >= 2 && t.includes(name)) notePresent(name);
    }
  };

  // Track which paragraphs were already consumed as post-attribution for a preceding dialogue paragraph
  const postAttrIndices = new Set();
  for (let p = 1; p < rawParas.length; p++) {
    const prevT = rawParas[p - 1];
    const prevEndedWithQuote = /[」』”]$/.test(prevT);
    if (prevEndedWithQuote && isPostAttributionParagraph(rawParas[p], knownCast)) {
      postAttrIndices.add(p);
    }
  }

  for (let pIdx = Math.max(0, startPara); pIdx < rawParas.length; pIdx++) {
    const para = rawParas[pIdx];
    const baseFx = storyFx(para);
    const sceneGrade = detectSceneGrade(para, baseFx);
    const paraFx = {...baseFx, grade: sceneGrade || baseFx.grade};
    const paraSound = detectBookSounds(para);
    let soundUsed = false;
    const takeSound = text => {
      const local = detectBookSounds(text);
      if (local.ambience || local.sfx) { soundUsed = true; return local; }
      if (!soundUsed && (paraSound.ambience || paraSound.sfx)) { soundUsed = true; return paraSound; }
      return {ambience: '', sfx: ''};
    };

    if (paraFx.skip || paraFx.place) resetSceneTurns();

    if (paraFx.skip && pIdx > startPara && para.length > paraFx.skip.length + 4) {
      beats.push({
        kind: 'skip',
        text: paraFx.skip,
        speaker: '',
        stageDir: '',
        side: 'center',
        hue: 38,
        feel: '',
        tone: '',
        mark: '',
        burst: '',
        bars: true,
        fx: {grade: paraFx.grade, weather: paraFx.weather, place: paraFx.place},
        sound: {ambience: paraSound.ambience, sfx: ''},
        paraIndex: pIdx,
      });
    }

    // Letter / note / inscription card detection
    if (LETTER_HINT.test(para) && para.length <= 220) {
      scene.narrGap++;
      beats.push({
        kind: 'letter',
        text: para,
        speaker: '',
        stageDir: '',
        side: 'center',
        hue: 38,
        feel: visualEmotion(para),
        tone: 'slow',
        mark: '',
        burst: '',
        bars: false,
        fx: paraFx,
        sound: takeSound(para),
        paraIndex: pIdx,
      });
      continue;
    }

    const tokens = tokenizeParagraph(para, knownCast);
    let paraLastSpeaker = '', quoteSeq = 0;
    const paraHasDialogue = tokens.some(t => t.type === 'dialogue');
    if (!paraHasDialogue) {
      scanNarrationActors(para);
      if (!postAttrIndices.has(pIdx)) {
        scene.narrGap++;
        if (scene.narrGap >= 3) resetSceneTurns();
      }
    }

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];

      if (tok.type === 'sfx') {
        const fx = storyFx(tok.inner);
        beats.push({
          kind: 'sfx',
          text: tok.text,
          speaker: '',
          stageDir: '',
          side: 'center',
          hue: 36,
          feel: '',
          tone: 'shout',
          mark: '',
          burst: '',
          bars: false,
          fx: {...paraFx, ...fx, impact: true},
          sound: takeSound(tok.text),
          paraIndex: pIdx,
        });
        continue;
      }

      if (tok.type === 'narrate') {
        const nextTok = tokens[i + 1];
        const prevTok = tokens[i - 1];
        scanNarrationActors(tok.text);
        // Absorb ultra-short pure speaker intro right before a quote (e.g. "沈砚怒道：") into the dialogue card
        if (nextTok?.type === 'dialogue' && tok.text.length <= 16 && (/[：:]$/.test(tok.text) || hasSpeechEnding(tok.text))) {
          const sp = extractSpeakerFromSpeechClause(tok.text, knownCast, {requireSpeechVerb: true})
            || resolvePronounSpeaker(tok.text, scene);
          if (sp) {
            nextTok._preSpeaker = sp;
            nextTok._stageDir = extractStageDirection(tok.text, sp);
            nextTok._ctxText = tok.text;
            continue;
          }
        }
        // Absorb ultra-short pure post-tag right after a quote (e.g. "林渊轻声道。")
        if (prevTok?.type === 'dialogue' && tok.text.length <= 14 && hasSpeechEnding(tok.text)
          && (extractSpeakerAfterQuote(tok.text, knownCast) || resolvePronounSpeaker(tok.text, scene))) {
          continue;
        }

        const chunks = splitNarration(tok.text);
        for (let c = 0; c < chunks.length; c++) {
          const chunk = chunks[c];
          const bFx = storyFx(chunk);
          const inlineSfx = detectInlineSfx(chunk);
          const fx = {
            ...bFx,
            grade: detectSceneGrade(chunk, bFx) || (c === 0 ? paraFx.grade : ''),
            ...(inlineSfx ? {impact: true} : {}),
          };
          const feel = visualEmotion(chunk) || (inlineSfx?.style === 'cry' ? 'fearful' : '');
          const tone = inlineSfx?.style === 'cry' ? 'shout' : toneOf(chunk, feel);
          const thought = !inlineSfx && THOUGHT_HINT.test(chunk) && !fx.impact;
          const impact = !thought && !inlineSfx && isImpactBeat(chunk, fx, tone);
          const sound = takeSound(chunk);
          if (inlineSfx?.style === 'hit' && !sound.sfx) sound.sfx = '拳击';
          beats.push({
            kind: impact ? 'impact' : thought ? 'thought' : 'narrate',
            text: chunk,
            inlineSfx,
            speaker: '',
            stageDir: '',
            side: 'center',
            hue: 38,
            feel,
            tone,
            mark: '',
            burst: fx.rays ? 'glints' : '',
            bars: !!(fx.memory || fx.blackout || BARS_FEELS.has(feel)),
            fx,
            sound,
            paraIndex: pIdx,
          });
        }
        continue;
      }

      // === Spoken Dialogue Token ===
      const quoteKey = `${pIdx}:${quoteSeq++}`;
      const inner = tok.inner;
      const prevTok = i > 0 ? tokens[i - 1] : null;
      const nextTok = i + 1 < tokens.length ? tokens[i + 1] : null;
      const prevPara = pIdx > 0 ? rawParas[pIdx - 1] : '';
      const nextPara = pIdx + 1 < rawParas.length ? rawParas[pIdx + 1] : '';

      const overrideRaw = speakerOverrides instanceof Map ? speakerOverrides.get(quoteKey) : speakerOverrides?.[quoteKey];
      const hasOverride = overrideRaw !== undefined;
      let speaker = hasOverride ? (overrideRaw === '__none__' ? '' : String(overrideRaw || '').trim()) : (tok._preSpeaker || '');
      let stageDir = tok._stageDir || '';
      let emotionCtx = tok._ctxText || '';
      let inferred = false;
      let prevAborted = false;

      if (!hasOverride) {
        // 1. Same-paragraph preceding narration (explicit cast/name first, then unambiguous main-clause pronoun)
        if (!speaker && prevTok?.type === 'narrate') {
          speaker = extractSpeakerFromSpeechClause(prevTok.text, knownCast, {requireSpeechVerb: true})
            || extractSpeakerFromSpeechClause(prevTok.text, knownCast, {requireSpeechVerb: false})
            || resolvePronounSpeaker(prevTok.text, scene);
          emotionCtx += ' ' + prevTok.text.slice(-36);
        }

        // 2. Same-paragraph following narration (post-tag)
        if (!speaker && nextTok?.type === 'narrate') {
          speaker = extractSpeakerAfterQuote(nextTok.text, knownCast)
            || resolvePronounSpeaker(nextTok.text, scene);
          if (speaker && !stageDir && nextTok.text.length <= 14 && hasSpeechEnding(nextTok.text)) {
            stageDir = extractStageDirection(nextTok.text.split(/[。！？]/)[0], speaker);
          }
          emotionCtx += ' ' + nextTok.text.slice(0, 32);
        }

        // 3. Lookahead: Next paragraph is a PURE post-attribution or post-speech reaction for THIS quote!
        //    CRITICAL: Never steal a paragraph that introduces its own quote/colon or opens with a listener reaction ("B闻言...").
        const nextListener = (i === tokens.length - 1 && nextPara) ? canonicalSpeaker(extractListenerReaction(nextPara, knownCast)) : '';
        if (!speaker && i === tokens.length - 1 && nextPara && !nextListener && !/[「『“]/.test(nextPara) && !/[：:]\s*$/.test(nextPara)) {
          const nextSpeaker = extractSpeakerAfterQuote(nextPara, knownCast);
          if (nextSpeaker) {
            speaker = nextSpeaker;
            emotionCtx += ' ' + nextPara.slice(0, 36);
          }
        }

        // 4. Lookbehind: Previous paragraph ended with a colon (：) or action beat — no 64-char paragraph cutoff!
        //    Inspect the final sentence only, and NEVER steal a paragraph that was a post-attribution (postAttrIndices).
        if (!speaker && i === 0 && !prevTok && prevPara && !postAttrIndices.has(pIdx - 1) && !/[」』”]$/.test(prevPara)) {
          const lastSent = prevPara.split(/[。！？!?\n]+/).map(x => x.trim()).filter(Boolean).at(-1) || '';
          if (/[：:]$/.test(prevPara)) {
            speaker = extractSpeakerFromSpeechClause(prevPara, knownCast, {requireSpeechVerb: false})
              || resolvePronounSpeaker(prevPara, scene);
            emotionCtx += ' ' + prevPara.slice(-36);
          } else if (!hasSpeechEnding(prevPara) && lastSent.length <= 84) {
            const act = extractActionBeatSpeaker(lastSent, knownCast);
            if (act.aborted) {
              prevAborted = true;
            } else if (act.speaker && (act.shifted || knownCast.has(act.speaker))) {
              speaker = act.speaker;
              emotionCtx += ' ' + lastSent.slice(-36);
            }
          }
        }

        // 5. Multiple quotes inside the SAME paragraph from the same speaker
        if (!speaker && i > 0 && paraLastSpeaker) speaker = paraLastSpeaker;

        // 5.5 Self-Vocative & Listener-Reaction Veto!
        //     A speaker NEVER opens their own line by calling their own name ("丹阳子，你..."), and if nextPara says
        //     "B闻言...", B was the LISTENER of this line, never its speaker!
        const vocative = extractQuoteVocative(inner, knownCast, castAliases);
        const activePair = scene.duo.length >= 2
          ? scene.duo
          : scene.lastSpeaker && scene.present.length === 2 && scene.present.includes(scene.lastSpeaker)
            ? scene.present
            : scene.actors.slice(0, 2);
        const canonGuess = canonicalSpeaker(speaker);
        const forbidden = new Set([vocative, nextListener].filter(Boolean));
        if (canonGuess && forbidden.has(canonGuess)) {
          speaker = '';
          // If it's a clear 2-person scene and the vetoed name is one of them, resolve to the other!
          if (activePair.length >= 2 && activePair.includes(canonGuess) && scene.narrGap <= 2) {
            const other = activePair[0] === canonGuess ? activePair[1] : activePair[0];
            if (other && !forbidden.has(other)) { speaker = other; inferred = true; }
          }
        }

        // 6. Vocative / Listener-Reaction / Forward-Replier / Two-Party Ping-Pong Turn-Taking for bare dialogue paragraphs
        const isBareQuotePara = tokens.length === 1 && !prevTok && !nextTok && !prevAborted;
        if (!speaker && isBareQuotePara) {
          const nextReplier = nextPara ? canonicalSpeaker(extractNextParaReplier(nextPara, knownCast)) : '';
          const bareForbidden = new Set([...forbidden, nextReplier].filter(Boolean));
          const excl = vocative || nextListener || nextReplier;
          if (excl && activePair.length >= 2 && activePair.includes(excl) && scene.narrGap <= 2) {
            const other = activePair[0] === excl ? activePair[1] : activePair[0];
            if (other && !bareForbidden.has(other)) { speaker = other; inferred = true; }
          } else if (activePair.length >= 2 && scene.lastSpeaker && activePair.includes(scene.lastSpeaker) && scene.narrGap <= 1 && scene.bareStreak < 8) {
            const prevParaWasSubordinate = prevPara && !/[」』”]$/.test(prevPara) && SUBORDINATE_CLAUSE_START_RE.test(prevPara.trim());
            const candidate = scene.lastSpeaker === activePair[0] ? activePair[1] : activePair[0];
            if (!prevParaWasSubordinate && candidate && !bareForbidden.has(candidate)) {
              speaker = candidate;
              inferred = true;
            }
          }
        }
      }

      speaker = canonicalSpeaker(speaker);
      if (speaker) {
        paraLastSpeaker = speaker;
        if (inferred) scene.bareStreak++;
        else scene.bareStreak = 0;
      }
      noteSpeaker(speaker);

      const side = assignSide(speaker);
      const contextEmotion = visualEmotion(emotionCtx) || visualEmotion(inner);
      const tone = toneOf(inner, contextEmotion);
      const bFx = storyFx(inner);
      const fx = i === 0
        ? {...paraFx, ...bFx, weather: bFx.weather || paraFx.weather, grade: detectSceneGrade(inner, bFx) || paraFx.grade}
        : {...bFx, grade: detectSceneGrade(inner, bFx) || bFx.grade};
      const impact = isImpactBeat(inner, fx, tone) && !speaker;
      const thought = !impact && tone === 'whisper' && /^[（(][\s\S]*[）)]$/.test(inner);
      const mark = MARK_FOR[contextEmotion] || (tone === 'shout' ? 'surprise' : '');
      const burst = BURST_FOR[contextEmotion] || '';
      const bars = BARS_FEELS.has(contextEmotion);

      const dlgPages = splitDialogueQuote(tok.text, 84);
      const dlgSound = takeSound(inner);
      for (let dIdx = 0; dIdx < dlgPages.length; dIdx++) {
        beats.push({
          kind: impact && dlgPages.length === 1 ? 'impact' : thought ? 'thought' : 'dialogue',
          text: dlgPages[dIdx],
          speaker,
          inferred: inferred && !!speaker,
          stageDir: dIdx === 0 ? stageDir : '',
          partIndex: dlgPages.length > 1 ? dIdx + 1 : 0,
          partCount: dlgPages.length > 1 ? dlgPages.length : 0,
          side,
          hue: speaker ? speakerHue(speaker) : 38,
          feel: contextEmotion,
          tone,
          mark: dIdx === 0 ? mark : '',
          burst: dIdx === 0 ? burst : '',
          bars,
          fx: dIdx === 0 ? fx : {grade: fx.grade, weather: fx.weather},
          sound: dIdx === 0 ? dlgSound : {ambience: '', sfx: ''},
          paraIndex: pIdx,
          quoteKey,
        });
      }
    }
  }
  const canonicalCast = new Set();
  for (const name of knownCast) {
    const c = canonicalSpeaker(name);
    if (c) canonicalCast.add(c);
  }
  beats.cast = [...canonicalCast];
  return beats;
}

// === Optional One-Tap AI Chapter Cast & Speaker Refinement ===
/** Collects compact numbered spoken-dialogue slots from a chapter for optional LLM verification. */
export function extractChapterDialogueSlots(paras = [], opts = {}) {
  const beats = parseBookBeats(paras, {...opts, startPara: 0});
  const rawParas = (paras || []).map(p => String(p || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const seen = new Set(), slots = [];
  for (const b of beats) {
    if (b.kind !== 'dialogue' || !b.quoteKey || seen.has(b.quoteKey)) continue;
    seen.add(b.quoteKey);
    const pIdx = b.paraIndex;
    const prev = pIdx > 0 ? rawParas[pIdx - 1].slice(-42) : '';
    const cur = rawParas[pIdx] || b.text;
    const next = pIdx + 1 < rawParas.length ? rawParas[pIdx + 1].slice(0, 38) : '';
    slots.push({
      index: slots.length + 1,
      key: b.quoteKey,
      quote: b.text.slice(0, 70),
      context: [prev ? `上段：${prev}` : '', `本段：${cur.slice(0, 110)}`, next ? `下段：${next}` : ''].filter(Boolean).join(' | '),
      localSpeaker: b.speaker || '',
    });
    if (slots.length >= 120) break;
  }
  return {slots, cast: beats.cast || []};
}

/** Builds a compact prompt asking the user's text model to verify every spoken line's speaker & merge aliases. */
export function theaterCastPrompt({title = '', slots = [], cast = []} = {}) {
  const system = [
    '你是中文小说文字剧场的台词校对导演。你的唯一任务是准确标出本章每一句编号对白是谁说出口的，并把同一角色的不同称呼（如 胖子/裂唇胖子、师父/丹阳子、夏尔/夏尔·凡多姆海恩）合并成一个规范全称。',
    '输出格式严格如下（不要解释、不要多余说明）：',
    '1. 如需合并同一人的不同称呼，先写「【合名】」，每行写：别名 => 规范全称（没有可不写）。',
    '2. 再写「【台词】」，每句按编号写一行：序号 => 说话人名字（若无法确定或只是心里默念/非人物对白，写：序号 => 无）。',
    '注意：呼语是叫别人的名字（如“丹阳子，你……”说话人绝不是丹阳子）；“某人闻言/听罢”里的某人是听者不是前一句说话人；务必给出准确、前后统一的规范人物名。',
  ].join('\n');
  const lines = slots.map(s => `[${s.index}] ${s.context}${s.localSpeaker ? `（初判：${s.localSpeaker}）` : ''}`).join('\n');
  const user = [
    title ? `章节：${title}` : '',
    cast.length ? `已知人物参考：${cast.slice(0, 24).join('、')}` : '',
    '请校对以下对白的说话人：',
    lines,
  ].filter(Boolean).join('\n');
  return [{role: 'system', content: system}, {role: 'user', content: user}];
}

/** Parses the LLM cast refinement reply into `{aliases, overrides, resolved}`. */
export function parseTheaterCastReply(reply, slots = []) {
  const byIndex = new Map((slots || []).map(s => [s.index, s.key]));
  const aliases = {}, overrides = {};
  let section = 'lines', resolved = 0;
  for (const raw of String(reply || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[【\[]合名[】\]]/.test(line)) { section = 'alias'; continue; }
    if (/^[【\[]台词[】\]]/.test(line)) { section = 'lines'; continue; }
    const m = line.match(/^(?:[-*•·]\s*)?\[?(\d+)\]?\s*(?:⇒|=>|→|➡|[:：])\s*(.+)$/);
    if (m) {
      const idx = Number(m[1]), key = byIndex.get(idx);
      if (!key) continue;
      const val = m[2].replace(/[（(][^）)]*[）)]$/g, '').trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim();
      if (!val || /^(?:无|未知|旁白|无法确认|none|unknown)$/i.test(val)) overrides[key] = '__none__';
      else overrides[key] = val.slice(0, 20);
      resolved++;
      continue;
    }
    if (section === 'alias') {
      const am = line.match(/^(?:[-*•·]\s*)?(.+?)\s*(?:⇒|=>|→|➡|=)\s*(.+)$/);
      if (am) {
        const from = am[1].trim().slice(0, 20), to = am[2].trim().slice(0, 20);
        if (from && to && from !== to) aliases[from] = to;
      }
    }
  }
  return {aliases, overrides, resolved};
}
