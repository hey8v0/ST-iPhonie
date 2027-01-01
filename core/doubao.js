// 豆包语音 (Volcano Engine's speech service): the request for one line, and its answer — JSON frames, one after
// another, each with a piece of base64 audio, the last one saying it is done.
// Supports both 1.0/2.0 (/api/v3/tts/unidirectional) and Seed-TTS 3.0 (/api/v3/text-to-speech/{voice_id}/streaming).
import {proxyAddress} from './proxy-url.js';
import {languageCode} from './languages.js';

export const DOUBAO_V2_DEFAULT_URL = '/proxy/https://openspeech.bytedance.com/api/v3/tts/unidirectional';
export const DOUBAO_V3_DEFAULT_URL = '/proxy/https://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming';
export const isDoubaoV3 = model => /^doubao-seed-tts-3/i.test(String(model || '').trim());

export const DOUBAO_VOICES = [{id: 'zh_female_vv_uranus_bigtts', name: 'Vivi · 合成 2.0'}];
export const DOUBAO_V3_VOICES = [
  {id: 'multi_female_tuanzi_v3_uranus_bigtts', name: '团子 · 合成 3.0'},
  {id: 'multi_male_taocheng_v3_uranus_bigtts', name: '小天 · 合成 3.0'},
  {id: 'multi_male_m191_v3_uranus_bigtts', name: '云舟 · 合成 3.0'},
  {id: 'multi_female_zhixingnv_v3_uranus_bigtts', name: '知性女声 · 合成 3.0'},
  {id: 'multi_female_wenrouxiaoya_v3_uranus_bigtts', name: '温柔小雅 · 合成 3.0'},
  {id: 'multi_male_youyoujunzi_v3_uranus_bigtts', name: '悠悠君子 · 合成 3.0'},
  {id: 'multi_female_wenroushunv_v3_uranus_bigtts', name: '温柔淑女 · 合成 3.0'},
  {id: 'multi_male_yangguangqingnian_v3_uranus_bigtts', name: '阳光青年 · 合成 3.0'},
  {id: 'multi_female_sichuandialectfemalevoicedb_3_v3_uranus_bigtts', name: '安逸川妹（四川话）· 合成 3.0'},
  {id: 'multi_male_cantonesemalevoicedb_3_v3_uranus_bigtts', name: '粤语小滨（粤语）· 合成 3.0'},
  {id: 'multi_male_jamie_v3_uranus_bigtts', name: 'Jamie（EN）· 合成 3.0'},
  {id: 'multi_female_sarah_v3_uranus_bigtts', name: 'Sarah（EN）· 合成 3.0'},
];

const V3_LANG_MAP = {
  auto: 'auto', zh: 'zh', en: 'en', 'en-gb': 'en-GB', 'en-us': 'en', ja: 'ja', ko: 'ko',
  es: 'es', fr: 'fr', de: 'de', pt: 'pt', 'pt-br': 'pt', id: 'id', th: 'th', vi: 'vi', ru: 'ru', it: 'it', ar: 'ar',
  'zh-cn': 'zh', 'zh-hans': 'zh', 'zh-hant': 'zh', 'zh-tw': 'zh-CN-x-taiwan', 'zh-hk': 'zh-CN-x-cantonese', yue: 'zh-CN-x-cantonese',
  'zh-cn-x-sichuan': 'zh-CN-x-sichuan', 'zh-cn-x-taiwan': 'zh-CN-x-taiwan', 'zh-cn-x-cantonese': 'zh-CN-x-cantonese',
};
export function doubaoV3Language(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'auto';
  if (/四川|川渝|重庆/.test(s)) return 'zh-CN-x-sichuan';
  if (/台湾|台普|台腔/.test(s)) return 'zh-CN-x-taiwan';
  if (/粤语|广东话|港普/.test(s)) return 'zh-CN-x-cantonese';
  const norm = (languageCode(s) || s).toLowerCase();
  return V3_LANG_MAP[norm] || 'auto';
}

/** Resolves the Seed-TTS 3.0 HTTP streaming endpoint from either the default 2.0 URL, a 3.0 URL, or a user relay. */
export function resolveDoubaoV3Url(rawUrl, voiceId) {
  const url = String(rawUrl || '').trim();
  const isProxy = !!proxyAddress(url);
  if (!isProxy && !/^https?:\/\/[^\s/]+/i.test(url)) throw Error('请填写豆包语音接口地址');
  const encodedVoice = encodeURIComponent(String(voiceId || '').trim());
  const inner = isProxy ? url.slice('/proxy/'.length) : url;
  const prefix = isProxy ? '/proxy/' : '';
  if (/\{voice_id\}/i.test(inner)) return prefix + inner.replace(/\{voice_id\}/gi, encodedVoice);
  if (/^https?:\/\/openspeech\.bytedance\.com(?:\/|$)/i.test(inner)) {
    return `${prefix}https://voice.cn-beijing.volces.com/api/v3/text-to-speech/${encodedVoice}/streaming`;
  }
  if (/\/api\/v3\/text-to-speech\/[^/?#]+\/streaming(?:\?|$)/i.test(inner)) {
    return prefix + inner.replace(/(\/api\/v3\/text-to-speech\/)[^/?#]+(\/streaming)/i, `$1${encodedVoice}$2`);
  }
  const parsed = new URL(inner);
  const path = parsed.pathname.replace(/\/+$/, '');
  const nextPath = /\/api\/v3\/tts(?:\/.*)?$/i.test(path)
    ? path.replace(/\/api\/v3\/tts(?:\/.*)?$/i, `/api/v3/text-to-speech/${encodedVoice}/streaming`)
    : `${path}/api/v3/text-to-speech/${encodedVoice}/streaming`;
  parsed.pathname = nextPath;
  return prefix + parsed.toString();
}

/** A line's 情绪 as a 语音指令: written out already (「用……的语气说」), or a word or two made into one. */
export function instruction(emotion) {
  const e = String(emotion || '').trim().replace(/[。.]+$/, '');
  if (!e) return '';
  return e.length <= 6 && !/[说讲念唱喊]|语气|语调|声音|地$/.test(e) ? `用${e}的语气说` : e;
}
/** c: the 豆包 engine's connection; route: the role (its voice is the speaker id); line: {text, emotion}. */
export function buildDoubaoRequest(c, route, line) {
  const p = c.params, url = String(p.url || '').trim();
  if (!proxyAddress(url) && !/^https?:\/\/[^\s/]+/i.test(url)) throw Error('请填写豆包语音接口地址');
  const voice = String(route.voice || '').trim();
  if (!voice) throw Error('请先填写豆包音色 ID');
  if (isDoubaoV3(c.model)) {
    const format = p.format === 'ogg_opus' ? 'ogg_opus' : p.format === 'pcm' ? 'pcm' : 'mp3';
    const sampleRate = format === 'ogg_opus' ? 48000 : (Number(p.sample_rate) || 24000);
    const output_format = {format, sample_rate: sampleRate, ...(format === 'mp3' ? {bit_rate: sampleRate === 8000 ? 64000 : 160000} : {})};
    const clampRate = v => Math.min(2, Math.max(0.5, Number(((100 + Number(v || 0)) / 100).toFixed(2))));
    const pitch = Math.min(12, Math.max(-12, Math.round(Number(p.pitch || 0))));
    const instructions = [String(p.context || '').trim(), instruction(line.emotion)].filter(Boolean);
    const voice_settings = {
      speed: clampRate(p.speech_rate),
      volume: clampRate(p.loudness_rate),
      pitch,
      fidelity_boost: p.fidelity_boost !== false,
      ...(instructions.length ? {instructions} : {}),
      ...(p.similarity_boost === true ? {similarity_boost: true} : {}),
      ...(p.dialect_boost === true ? {dialect_boost: true} : {}),
    };
    const body = {
      text: line.text,
      model_id: c.model,
      language_code: doubaoV3Language(route.language),
      output_format,
      voice_settings,
      enable_inline_tag: p.enable_inline_tag !== false,
    };
    return {engine: 'doubao', v3: true, url: resolveDoubaoV3Url(url, voice), body, format, sampleRate, channels: 1};
  }
  const additions = {};
  if (p.pitch) additions.post_process = {pitch: p.pitch};
  // 语音指令: the user's own words and the line's 情绪, for the models that take them (2.0, and 复刻 2.0 表现力版).
  const context = [String(p.context || '').trim(), instruction(line.emotion)].filter(Boolean).join('；');
  const instructed = c.model === 'seed-tts-2.0' || (c.model === 'seed-icl-2.0' && p.cloneModel === 'seed-tts-2.0-expressive');
  if (context && instructed) additions.context_texts = [context];
  const params = {text: line.text, speaker: voice, audio_params: {format: p.format, sample_rate: p.sample_rate, speech_rate: p.speech_rate, loudness_rate: p.loudness_rate}};
  if (c.model === 'seed-icl-2.0') params.model = p.cloneModel;
  if (Object.keys(additions).length) params.additions = JSON.stringify(additions);
  return {engine: 'doubao', url, body: {user: {uid: 'st-iphonie'}, req_params: params}, resourceId: c.model, appId: String(p.appId || '').trim(), format: p.format, sampleRate: p.sample_rate, channels: 1};
}

const DONE = 20000000, MAX_BYTES = 64 * 1024 * 1024;
function decodeBase64Chunk(b64) {
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw Error('豆包语音返回了无效音频数据');
  let text;
  try { text = atob(b64); } catch { throw Error('豆包语音返回了无效音频数据'); }
  return Uint8Array.from(text, ch => ch.charCodeAt(0));
}
/** The audio in an answer: its frames read one by one (supports both 1.0/2.0 JSON frames and 3.0 streaming JSONL events). */
export function doubaoAudio(bytes) {
  const raw = new TextDecoder().decode(bytes), chunks = [];
  let start = -1, depth = 0, quoted = false, escaped = false, finished = false, total = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (start < 0) {
      if (/\s/.test(c)) continue;
      if (c !== '{') throw Error('豆包语音返回的不是 JSON 音频流');
      if (finished) throw Error('豆包语音结束后仍返回数据');
      start = i; depth = 1;
      continue;
    }
    // Braces inside strings do not count.
    if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') { quoted = true; continue; }
    if (c === '{') { depth++; continue; }
    if (c !== '}' || --depth !== 0) continue;
    let frame;
    try { frame = JSON.parse(raw.slice(start, i + 1)); } catch { throw Error('豆包语音返回了无效 JSON'); }
    start = -1;
    if (typeof frame.event === 'string') {
      if (frame.event === 'error' || frame.error) {
        const err = frame.error && typeof frame.error === 'object' ? frame.error : {};
        const code = err.code || err.type || frame.code || 'error';
        const msg = err.message || frame.message || '合成失败';
        throw Object.assign(Error('豆包语音：' + code + ' · ' + String(msg).slice(0, 180)), {code});
      }
      if (frame.event === 'audio' && frame.audio) {
        const part = decodeBase64Chunk(frame.audio);
        total += part.length;
        if (total > MAX_BYTES) throw Error('单段豆包语音过大');
        chunks.push(part);
      } else if (frame.event === 'final') {
        finished = true;
      }
      continue;
    }
    if (frame.error && typeof frame.error === 'object' && frame.code === undefined) {
      const code = frame.error.code || frame.error.type || 'error';
      const msg = frame.error.message || '合成失败';
      throw Object.assign(Error('豆包语音：' + code + ' · ' + String(msg).slice(0, 180)), {code});
    }
    if (![0, DONE].includes(frame.code)) throw Object.assign(Error('豆包语音：' + (frame.code ?? '未知错误') + ' · ' + String(frame.message || '合成失败').slice(0, 180)), {code: frame.code});
    if (frame.data) {
      const part = decodeBase64Chunk(frame.data);
      total += part.length;
      if (total > MAX_BYTES) throw Error('单段豆包语音过大');
      chunks.push(part);
    }
    if (frame.code === DONE) finished = true;
  }
  if (start >= 0 || !finished) throw Error('豆包语音传输中断，没有收到完成标记');
  if (!total) throw Error('豆包语音没有返回声音');
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of chunks) { out.set(part, at); at += part.length; }
  return out;
}
