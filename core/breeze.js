// Breeze Blue (BreezeBlue's speech service, an ElevenLabs-shaped HTTP API): the request for one line. Its server
// sends no CORS headers, so no web page can call it: a request goes through the tavern's /proxy/, or through a
// relay of one's own (the 接口地址 kept in the connection). The service's own pages are kept here, so the card can
// show them without the user's looking for them.
import {proxyAddress} from './proxy-url.js';

/** The service's API, as the requests are built on it. */
export const BREEZE_API = 'https://api.breeze.blue';
/** The platform's pages: where an account is opened, where its keys are made, where its credits are counted. */
export const BREEZE_SITE = 'https://breezeblue.ai';
export const BREEZE_KEYS_PAGE = BREEZE_SITE + '/app/developer/api-keys';
export const BREEZE_USAGE_PAGE = BREEZE_SITE + '/app/developer/usage';
export const BREEZE_PRICING_PAGE = BREEZE_SITE + '/pricing';
/** The models as documented on 2026-12-24 (GET /v1/models lists them for the account). */
export const BREEZE_MODELS = ['breeze-tts-2', 'breeze-tts-2-multilingual'];
/** What a request may ask for: the bare names and the 24 kHz profiles of the output formats page. */
export const BREEZE_FORMATS = ['mp3', 'wav', 'pcm', 'mp3_24000_64', 'mp3_24000_96', 'mp3_24000_128', 'mp3_24000_160', 'wav_24000', 'pcm_24000'];
export const BREEZE_DEFAULT_FORMAT = 'mp3_24000_128';
/**
 * The 34 sounds a line may hold, as Breeze TTS 2 spells them for Simplified Chinese (its audio tags guide): written
 * in square brackets where they happen, as in 「你还好吗？[叹气]」。English lines use parentheses instead
 * ((sighs)); a tag is never translated by hand, and the two spellings are not mixed in one request.
 */
export const BREEZE_TAGS_ZH = ['笑', '轻笑', '咯咯笑', '哭声', '抽泣', '呜咽', '呻吟', '哀号', '叹气', '惊呼', '吸气', '呼气', '喘息', '耳语', '喊叫', '惨叫', '唱歌', '哼歌', '结巴', '停顿', '清嗓', '咳嗽', '吸鼻子', '咂嘴', '啧嘴', '打哈欠', '打喷嚏', '打嗝', '打饱嗝', '吞咽', '干呕', '闷哼', '冷笑', '哼鼻子'];
/** Words the 情绪 field may hold (a longer instruction is fine too). */
export const BREEZE_EMOTIONS = ['开心', '悲伤', '愤怒', '恐惧', '惊讶', '平静', '温柔', '兴奋', '委屈', '冷漠', '无奈', '愧疚', '释然', '嫉妒', '忐忑', '动情', '慵懒', '俏皮', '深沉', '沙哑', '颤抖', '气声'];
/** One line for the engine card: how this engine reads emotion and tags. */
export const BREEZE_TAG_NOTE = '台词的情绪会作为语音指令发过去，像给配音演员说戏，可以写一整句，如「用颤抖沙哑、带着哭腔，夹杂着质问的语气说」，不会读出来；只写了一个词（如「委屈」）时插件补成「用委屈的语气说」。指令要用和台词一样的语言写。原文里在出声的位置可以放方括号声音标签，如 [叹气]、[轻笑]、[停顿]；英文台词用圆括号，如 (sighs)。';

/**
 * The engine's parameter card (the field builders are those of core/parameters.js). A line's 情绪 goes as
 * `instructions` and is never read out; the service also reads audio tags (sighs, pauses) written in the text.
 */
export function breezeCatalog({group, n, s, t, rows}) {
  return {
    model: 'breeze-tts-2',
    models: BREEZE_MODELS,
    source: 'https://docs.breezeblue.ai/api-reference/text-to-speech/convert-text-to-speech',
    groups: [
      group('connection', '连接', [
        // Shown on the card as links (the platform's own pages), and kept in the settings as the address: '' is the
        // official one through the tavern's proxy; a relay of one's own is written in full.
        t('url', '接口地址', '')
      ]),
      group('common', '常用设置', [
        n('speed', '语速', 1, .5, 2, .05),
        n('volume', '音量', 1, .01, 2, .01, '线性放大；超过 1 可能使声音削波。'),
        n('guidance_scale', '指令强度', 1, 1, 10, .1, '数值越高越照着语音指令演。想更有戏可以试 1–3。'),
        s('use_speaker_boost', '增强原声特征', '', [['', '由服务决定'], ['on', '开启'], ['off', '关闭']], '不选时服务自己定：有语音指令就关，没有就开。')
      ]),
      group('audio', '音频输出', [
        s('output_format', '音频格式', BREEZE_DEFAULT_FORMAT, BREEZE_FORMATS.map(f => [f, f]))
      ]),
      group('style', '语气', [
        t('context', '语音指令', '每句都带上的表演要求，用和台词一样的语言写，如「温柔，语速稍慢，像在耳边说话」，留空不发。台词情绪会附在指令后面，不当作正文朗读。')
      ]),
      group('language', '语言', [
        s('language_code', '台词语言', 'auto', [['auto', '自动检测'], ...['zh', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'ru', 'pt', 'it'].map(c => [c, c])], '选了语言就用对应模型合成；「自动检测」由模型自己判断，混合语言的台词用它。')
      ]),
      group('voices', '自己的音色', [
        rows('voices', '音色', [t('name', '名字'), t('id', '音色 ID')], 200, '在 Breeze Blue 网站的音色页复制 voice id（voc_ 开头）；也可以不填，直接在角色的「音色」里粘贴。')
      ])
    ]
  };
}

/** The 接口地址 as first saved: the tavern's proxy in front of the official server. It is not shown as a field to
 * fill: left empty, or set to this, a request takes this way. */
export const BREEZE_PROXY_URL = '/proxy/' + BREEZE_API;
/** What the card calls the built-in address: the official service, through the tavern. */
export const BREEZE_OFFICIAL_LABEL = '官方接口 · api.breeze.blue';
/** Whether the address saved is the built-in official one (left empty, or as it was saved at first). */
export function breezeOfficial(c) {
  const where = breezeRoute(c);
  return where.viaTavern && where.url === BREEZE_API;
}

/**
 * The 情绪 of a line as an instruction, the way the service reads them: a word or two becomes 「用……的语气说」;
 * a sentence is sent as written. The service does not translate instructions, so they stay in the 情绪's own words.
 */
export function breezeInstruction(emotion) {
  const e = String(emotion || '').trim().replace(/[。.]+$/, '');
  if (!e) return '';
  return e.length <= 6 && !/[说讲念唱喊]|语气|语调|声音|地$/.test(e) ? `用${e}的语气说` : e;
}

/** The voice settings sent with a line: only what differs from the service's defaults (1, or the boost it picks). */
function voiceSettings(p) {
  const settings = {};
  for (const key of ['speed', 'volume', 'guidance_scale']) {
    const value = p[key] === '' || p[key] === undefined ? NaN : Number(p[key]);
    if (Number.isFinite(value) && value !== 1) settings[key] = value;
  }
  // Left out, the service switches the boost by whether there are instructions; said only when the user chose.
  if (p.use_speaker_boost === 'on' || p.use_speaker_boost === 'off') settings.use_speaker_boost = p.use_speaker_boost === 'on';
  return settings;
}

/**
 * c: the breeze engine's connection; route: the role (its voice is the voice id); line: {text, emotion}.
 * The 情绪 goes as `instructions` and is never read out; the text goes as written.
 */
export function buildBreezeRequest(c, route, line) {
  const p = c.params;
  if (!route.voice?.trim()) throw Error('请先选择 Breeze Blue 音色');
  const voice = route.voice.trim(), settings = voiceSettings(p);
  const body = {text: line.text, ...(Object.keys(settings).length ? {voice_settings: settings} : {})};
  // The user's own words and the line's 情绪, both as instructions.
  const instructions = [String(p.context || '').trim(), breezeInstruction(line.emotion)].filter(Boolean).join('；');
  if (instructions) body.instructions = instructions;
  // The model: said when chosen; left out, the service picks one by language.
  if (c.model) body.model_id = c.model;
  // The language: an ISO 639-1 code the model takes, when chosen; left out, the model detects it.
  if (p.language_code && p.language_code !== 'auto') body.language_code = p.language_code;
  return {engine: 'breeze', path: '/v1/text-to-speech/' + encodeURIComponent(voice), query: {output_format: p.output_format}, body, format: p.output_format, sampleRate: Number(p.output_format.split('_')[1]) || 24000, channels: 1};
}

/**
 * Where a request is sent, from the 接口地址: {url: the service's own address (the relay's, or the official one),
 * viaTavern: through the tavern's /proxy/}. '' when the address is not one a request can go to (the caller says why).
 */
export function breezeRoute(c) {
  const address = String(c?.params?.url ?? '').trim().replace(/\/+$/, '');
  if (address === BREEZE_PROXY_URL || address === '') return {url: BREEZE_API, viaTavern: true};
  // A /proxy/ address of a kind the tavern cannot pass on is an invalid address, not a thrown error: said as one.
  let proxied = '';
  try { proxied = proxyAddress(address); } catch { return {url: '', viaTavern: false}; }
  // The base of the service: a relay written with Breeze's own version path (…/v1) is not given a second one.
  const base = raw => raw.replace(/\/+$/, '').replace(/\/v1$/i, '');
  if (proxied) {
    let upstream; try { upstream = new URL(address.slice(7)); } catch { return {url: '', viaTavern: false}; }
    if (upstream.search) return {url: '', viaTavern: false};
    return {url: base(upstream.origin + upstream.pathname), viaTavern: true};
  }
  // A relay's address is a base: a query string or a fragment in it is not one a request can be built on.
  if (/^https?:\/\/[^\s/]+/i.test(address)) return /[?#]/.test(address) ? {url: '', viaTavern: false} : {url: base(address), viaTavern: false};
  return {url: '', viaTavern: false};
}

/** A request's full address: the route's and the call's own path and query. */
export function breezeAddress(route, path, query = {}) {
  const params = new URLSearchParams(query);
  return route.url + path + (params.size ? '?' + params : '');
}

/** What a voice of the list says about itself besides its name, for picking one (the picker shows it after the name). */
export function breezeVoiceInfo(v) {
  const GENDER = {male: '男声', female: '女声', neutral: '中性'}, AGE = {child: '儿童', young: '青年', middle_aged: '中年', old: '老年'};
  return [
    v.language_code && String(v.language_code).toUpperCase(),
    GENDER[v.gender],
    AGE[v.age],
    ...(Array.isArray(v.tone) ? v.tone : []),
    v.accent,
  ].filter(Boolean).join(' · ');
}
