// Drawing engines besides NovelAI: GPT image models (the OpenAI images API, or a relay that speaks it) and a ComfyUI
// the user runs. Everything that calls for a picture (正文出图, 朋友圈, 查手机, the 绘图 App) goes through
// backend.generateImage, which picks the engine set in 绘图 → 用哪个画; this file turns the same picture (scene tags,
// one caption per person, NovelAI-sized params) into each engine's request.
//   GPT: called from the browser with the user's key (api.openai.com allows cross-origin calls; so do most relays).
//   ComfyUI: through the tavern's own ComfyUI proxy (/api/sd/comfy/…), so neither CORS nor a phone that cannot reach
//   the computer's 127.0.0.1 gets in the way: the tavern server talks to ComfyUI. Workflows use the tavern's
//   placeholders ("%prompt%", "%width%" …), so a workflow made for the tavern's image generation works here too.
import {proxyAddress, noTavernProxy} from './proxy-url.js';

import {normalizeDisabledLoras} from './comfy-loras.js';
import {expandChunks} from './novelai.js';

export const DRAW_ENGINES = ['nai', 'gpt', 'comfy'];
export const DRAW_ENGINE_NAMES = {nai: 'NovelAI', gpt: '通用生图', comfy: 'ComfyUI'};

// ---------- Universal Cloud Image (OpenAI Images / OpenAI Chat Image / Google Gemini Native) ----------
export const OPENAI_BASE = 'https://api.openai.com/v1';
export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
export const GPT_PROTOCOLS = ['auto', 'images', 'chat', 'gemini'];
export const GPT_PROTOCOL_NAMES = Object.freeze({
  auto: '自动识别（推荐）',
  images: 'OpenAI 图像接口',
  chat: 'OpenAI 对话生图',
  gemini: 'Gemini 原生接口',
});
export const GPT_IMAGE_MODELS = [
  'gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2', 'gpt-image-1.5', 'gpt-image-1', 'gpt-image-1-mini', 'dall-e-3',
  'gemini-2.5-flash-image', 'gemini-3-pro-image-preview', 'nano-banana', 'nano-banana-pro',
];
export const GPT_TEMPLATES = Object.freeze([
  {id: 'openai', name: 'OpenAI 官方', url: '', model: 'gpt-image-2', protocol: 'images', note: '填 OpenAI API Key（sk- 开头）即可直连官方。'},
  {id: 'relay-chat', name: '中转 / 反代（Nano Banana）', url: '', model: 'nano-banana', protocol: 'chat', note: '填入反代或中转地址（如 https://xxx/v1）与密钥，点「读取」挑选 nano-banana / gemini-*-image 模型；走对话生图接口。'},
  {id: 'gemini', name: 'Gemini 官方', url: GEMINI_BASE, model: 'gemini-2.5-flash-image', protocol: 'gemini', note: '填 Google AI Studio API Key 直连 Gemini 原生生图；也支持换成你自己的 Gemini 原生反代地址。'},
]);
export const GPT_QUALITIES = ['auto', 'low', 'medium', 'high'];
export const GPT_ORIENTATIONS = ['portrait', 'landscape', 'square'];
export const defaultGpt = () => ({url: '', model: 'gpt-image-2', protocol: 'auto', quality: 'auto', orientation: 'portrait', ask: true, style: ''});
/** Reference pictures one universal cloud picture can take (/images/edits takes up to 16). */
export const GPT_MAX_REFS = 16;

const OPENAI_HOST_RE = /(?:^|\/\/)api\.openai\.com(?:\/|$)/i;
const GEMINI_HOST_RE = /(?:^|\/\/)generativelanguage\.googleapis\.com(?:\/|$)/i;
const CHAT_IMAGE_MODEL_RE = /(?:^|[/:])(?:gemini[-.\d].*image|gemini-2\.0-flash-(?:exp-)?image|nano[-_]?banana)/i;

/** Official OpenAI / Google Gemini endpoints require an API key; custom relays & local reverse proxies may be keyless. */
export function gptNeedsKey(settings = {}) {
  const url = String(settings?.url || '').trim();
  if (!url) return true;
  return OPENAI_HOST_RE.test(url) || GEMINI_HOST_RE.test(url);
}

/** Resolves effective request protocol for the universal cloud image engine: 'images' | 'chat' | 'gemini'. */
export function resolveGptProtocol(settings = {}) {
  const p = String(settings?.protocol || 'auto');
  if (p === 'images' || p === 'chat' || p === 'gemini') return p;
  const url = String(settings?.url || '').trim();
  const model = String(settings?.model || '').trim();
  if (GEMINI_HOST_RE.test(url) || (/\/v1(?:beta|alpha)\b/i.test(url) && !/\/openai\b/i.test(url))) return 'gemini';
  if (CHAT_IMAGE_MODEL_RE.test(model)) return 'chat';
  return 'images';
}

/** Aspect ratio string (3:4 / 4:3 / 1:1) for Gemini native imageConfig and chat-image guidance. */
export function gptAspectRatio(size = '', orientation = '') {
  const m = /^(\d+)x(\d+)$/.exec(String(size || ''));
  if (m) {
    const w = Number(m[1]), h = Number(m[2]);
    if (w > 0 && h > 0) return w === h ? '1:1' : w < h ? '3:4' : '4:3';
  }
  return orientation === 'landscape' ? '4:3' : orientation === 'square' ? '1:1' : '3:4';
}

/** A cloud image address: '' for OpenAI itself; strips pasted endpoint paths (/images/generations, /chat/completions, :generateContent). */
export function gptBase(value, pageProtocol = globalThis.location?.protocol) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const stripEnd = p => p
    .replace(/\/+$/, '')
    .replace(/\/(?:images\/(?:generations|edits)|chat\/completions|models(?:\/[^/]+:generateContent)?)$/i, '');
  const versioned = p => /\/v\d+(?:beta\d*|alpha\d*)?$/i.test(p);
  const proxy = proxyAddress(raw);
  if (proxy) { let path = stripEnd(proxy); if (!versioned(path)) path += '/v1'; return path; }
  let url; try { url = new URL(raw); } catch { throw Error('接口地址格式不对，要以 https:// 开头'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('接口地址格式不对：以 https:// 开头，不带 ? 和 #');
  if (url.protocol === 'http:' && pageProtocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw Error('酒馆是用 HTTPS 打开的，浏览器不允许连 http:// 的接口，请换成 HTTPS 地址');
  let path = stripEnd(url.pathname);
  if (!versioned(path)) path += GEMINI_HOST_RE.test(url.origin) ? '/v1beta' : '/v1';
  return url.origin + path;
}
export function normalizeGpt(value) {
  const base = defaultGpt(), g = value && typeof value === 'object' ? value : {};
  const model = String(g.model ?? base.model).trim().slice(0, 80);
  return {
    url: (() => { try { return gptBase(g.url, ''); } catch { return ''; } })(),
    model: /^[\w.:/-]{1,80}$/.test(model) ? model : base.model,
    protocol: GPT_PROTOCOLS.includes(g.protocol) ? g.protocol : base.protocol,
    quality: GPT_QUALITIES.includes(g.quality) ? g.quality : base.quality,
    orientation: GPT_ORIENTATIONS.includes(g.orientation) ? g.orientation : base.orientation,
    ask: g.ask !== false,
    style: typeof g.style === 'string' ? g.style.slice(0, 64) : ''
  };
}
const dalle = model => /^dall-e/i.test(model);
/** Whether a model takes reference pictures: the GPT image models do (/images/edits); DALL·E 3 does not. */
export const gptTakesRefs = model => !dalle(model);
/** The size GPT is asked for: its models take only a few. */
export function gptSize(model, orientation) {
  if (dalle(model)) return {portrait: '1024x1792', landscape: '1792x1024', square: '1024x1024'}[orientation] || '1024x1024';
  return {portrait: '1024x1536', landscape: '1536x1024', square: '1024x1024'}[orientation] || '1024x1024';
}
/** portrait / landscape / square of a width and height. */
export const orientationOf = (width, height) => !(width > 0 && height > 0) ? '' : width === height ? 'square' : width < height ? 'portrait' : 'landscape';

/** NovelAI tag syntax ({strong}, [weak], 1.2::tag::, artist:name) taken out: GPT reads plain words. Artist tags are
 *  dropped; GPT does not know them by those names and may refuse a living artist's style. */
export function plainTags(text) {
  return String(text || '')
    .replace(/\b(?:source|target|mutual)#/gi, '')
    .replace(/-?\d+(?:\.\d+)?::/g, '').replace(/::/g, ',')
    .replace(/[{}[\]]/g, '')
    .split(',').map(t => t.trim()).filter(t => t && !/^artist\s*:/i.test(t)).join(', ');
}
function place(position) {
  if (!(position >= 0)) return '';
  const column = position % 5, row = Math.floor(position / 5);
  const x = ['far left', 'left', 'center', 'right', 'far right'][column], y = row < 2 ? 'upper part' : row > 2 ? 'lower part' : '';
  return y ? `${x}, ${y} of the frame` : `${x} of the frame`;
}
/** One English request for GPT from the picture: scene tags, then each person's tags and place in the frame. Reference
 *  pictures go by their order (image 1, image 2 …), each with what the user wrote it is. 角色参考图 ({role: true}) show
 *  only what the people look like, and each person says which image is theirs (character.image). */
export function gptPrompt({prompt = '', characters = [], refs = []} = {}) {
  const scene = plainTags(prompt), people = characters.map(c => ({tags: plainTags(c.prompt), where: place(c.position), image: c.image > 0 ? c.image : 0})).filter(c => c.tags || c.image);
  const lines = [refs.length
    ? 'Draw one illustration described by the Danbooru-style tags and short phrases below. Follow them closely, with no text, no captions, and no watermark.'
    : 'Draw one illustration described by the Danbooru-style tags and short phrases below. Generate directly from the text description alone; follow it closely, with no text, no captions, and no watermark.'];
  if (refs.length && refs.every(r => r?.role)) {
    const each = 'keep their face, hair, eyes and build, and their clothes unless the text says otherwise. Take the scene, pose and art style from the text, not from';
    lines.push(refs.length === 1 ? `One reference image is attached (image 1). It shows what one of the characters looks like: ${each} the image.`
      : `${refs.length} reference images are attached in order, image 1 to image ${refs.length}. Each shows what one of the characters looks like: ${each} the images.`);
    refs.forEach((r, i) => { const label = String(r?.label || '').replace(/\s+/g, ' ').trim(); if (label) lines.push(`Image ${i + 1}: ${label}.`); });
  } else if (refs.length) {
    lines.push(refs.length === 1 ? 'One reference image is attached (image 1). Keep the look of the characters, things and style it shows.'
      : `${refs.length} reference images are attached in order, image 1 to image ${refs.length}. Keep the look of the characters, things and style they show.`);
    refs.forEach((r, i) => { const label = String(r?.label || '').replace(/\s+/g, ' ').trim(); if (label) lines.push(`Image ${i + 1}: ${label}.`); });
  }
  if (scene) lines.push('Scene and style: ' + scene + '.');
  people.forEach((c, i) => { const notes = [c.where, c.image ? `the person in image ${c.image}` : ''].filter(Boolean); lines.push(`Character ${i + 1}${notes.length ? ` (${notes.join('; ')})` : ''}: ${c.tags || 'as in the image'}.`); });
  if (people.length > 1) lines.push(`Exactly ${people.length} distinct characters; keep each one's features separate.`);
  return lines.join('\n');
}

const GPT_NO_REFERENCE = '提示词引用了参考图，但这次没有可用的图片。请补上参考图，或把场景、画风和角色外貌写成可以直接生图的文字。';
// Match instructions that depend on a supplied image. A picture of a reference sheet is a valid text-only prompt.
function needsGptReference(prompt) {
  const cleaned = String(prompt || '').replace(/\b(?:character\s+)?reference\s+sheets?\b/gi, '');
  return /\b(?:attached|uploaded|provided|input|supplied)\s+(?:reference\s+)?(?:image|photo|picture)s?\b/i.test(cleaned)
    || /\b(?:use|follow|match|matching|keep|preserve|preserving|refer(?:ring)?\s+to|see|based\s+on|as\s+in|like|from|shown\s+in|consistent\s+with|same\s+(?:as|face\s+as|look\s+as|character\s+as))\s+(?:(?:the|an?|this|that)\s+)?(?:reference\s+(?:image|photo|picture)s?|reference\b|(?:image|photo|picture)\s*#?\d+)\b/i.test(cleaned)
    || /\bthe\s+reference\s+(?:image|photo|picture)s?\b/i.test(cleaned)
    || /(?:照着|参照|参考|沿用|保持|按(?:照)?|根据|使用|比照|见|以)\s*(?:上面(?:的)?|你上传的|上传的|附上的|提供的|原)?\s*(?:参考图|附图|上传图片|图\s*[1-9])|(?:参考图|附图|上传的图)(?:中|里)(?:的)?/.test(cleaned);
}

/** Readable GPT error; status kept so the queue can retry a 429. */
export function gptFailure(status, text, relay = false, referenceCount = 0) {
  let detail = '';
  try { const data = JSON.parse(text); detail = String(data?.error?.message || data?.message || data?.error || ''); } catch { detail = String(text || '').trim(); }
  detail = detail.replace(/\s+/g, ' ').slice(0, 240);
  const who = relay ? '中转' : 'OpenAI';
  const blocked = /moderation|safety|content policy|not allowed|rejected/i.test(detail);
  const missingRef = [400, 422].includes(status)
    && /reference(?:\s+(?:image|photo|picture))?|参考图|附图/i.test(detail)
    && /did not include|missing|no image|not (?:provided|attached)|please\s+(?:upload|attach|provide|send)|upload\s+(?:the|a)\s+reference|attach\s+(?:the|a)\s+image|未(?:附|提供|上传)|缺少|请(?:上传|提供|附上)/i.test(detail);
  if (missingRef) {
    const message = referenceCount
      ? `已在改图请求中附上 ${referenceCount} 张图片，但${who}报告缺少参考图（可能是当前中转的 /images/edits 接口未把上传图片传给模型，可尝试清空角色参考图或更换支持改图的中转）。`
      : `${who}报告缺少参考图。${GPT_NO_REFERENCE}`;
    return Object.assign(Error(message), {status});
  }
  const message = status === 401 ? `${who}拒绝了密钥（401）：请检查通用生图的密钥`
    : status === 403 ? `${who}不允许这次请求（403）${detail ? '：' + detail : ''}。如用 OpenAI 官方 gpt-image，新账号可能要先完成组织验证`
    : status === 404 ? `${who}返回 404：地址不对、模型名不对，或当前接口格式不匹配（${detail || '没有说明'}）`
    : status === 429 ? `${who}说请求太多或额度用完了（429）${detail ? '：' + detail : ''}`
    : status === 400 && blocked ? '模型拒绝画这张（内容审核）：' + detail
    : status === 400 ? '接口拒绝了这次请求：' + (detail || '参数无效')
    : `${who}暂时不可用（${status}）${detail ? '：' + detail : ''}`;
  return Object.assign(Error(message), {status});
}

const base64Blob = (data, type = 'image/png') => {
  const bin = atob(data), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], {type});
};
const imageType = format => ({jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', png: 'image/png'})[String(format || 'png').toLowerCase()] || 'image/png';

/**
 * The models the relay (or OpenAI) offers, drawing ones first: names with image, dall-e, imagen, flux, seedream,
 * banana… Keep other names too: a relay may name its image models its own way.
 */
export async function gptModels({fetch = globalThis.fetch, settings, key}) {
  const proto = resolveGptProtocol(settings);
  const isGemini = proto === 'gemini';
  const base = settings.url || (isGemini ? GEMINI_BASE : OPENAI_BASE), url = base + '/models';
  const headers = key ? (isGemini ? {'x-goog-api-key': key} : {Authorization: 'Bearer ' + key}) : {};
  const alreadyProxied = !!proxyAddress(base);
  let response, relayed = alreadyProxied;
  try { response = await fetch(url, {headers, ...(alreadyProxied ? {credentials: 'same-origin'} : {})}); }
  catch {
    if (alreadyProxied) throw Error('读不到模型列表：酒馆代理连不上这个地址，请检查反代是否已启动，或直接在「模型」里填模型名');
    relayed = true;
    try { response = await fetch('/proxy/' + encodeURIComponent(url), {headers, credentials: 'same-origin'}); }
    catch { throw Error('读不到模型列表：连不上这个接口，或者它不允许网页直接访问（CORS），酒馆代理也无法连接。也可以直接在「模型」里填模型名'); }
  }
  const raw = await response.text().catch(() => '');
  if (relayed && noTavernProxy(raw)) throw Error('读不到模型列表：这个接口不允许网页直接访问（CORS），这个酒馆没有转发功能（TauriTavern 这类 App 酒馆现在没有）。可以直接在「模型」里填模型名');
  if (!response.ok && /CORS proxy is disabled/i.test(raw)) throw Error('读不到模型列表：接口不允许跨域（CORS），酒馆代理尚未开启。请在 config.yaml 设置 enableCorsProxy: true 后重启，或直接在「模型」里填模型名');
  if (response.status === 401 || response.status === 403) throw Error('读不到模型列表：密钥不对或没有权限，先保存密钥再读');
  if (!response.ok) throw Error(`读不到模型列表（${response.status}）：这个接口可能没有模型列表，直接在「模型」里填模型名就行`);
  let json; try { json = JSON.parse(raw); } catch { throw Error('读不到模型列表：返回的不是列表，直接在「模型」里填模型名就行'); }
  const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
  const names = [...new Set(list.map(m => typeof m === 'string' ? m : m?.id || m?.name).filter(Boolean).map(s => String(s).replace(/^models\//, '')))].sort();
  const drawing = n => /image|dall-?e|imagen|flux|seedream|banana|kolors|ideogram|recraft|midjourney|\bmj\b|sdxl|stable-?diffusion|cogview|wanx|hunyuan-?image|jimeng/i.test(n);
  return [...names.filter(drawing), ...names.filter(n => !drawing(n))].slice(0, 500);
}

// Only an explicit parameter rejection warrants a second generation request. Auth, quota, moderation and
// ambiguous failures must not cause another paid POST just because the response mentions response_format.
function rejectsResponseFormat(status, text) {
  if (![400, 422].includes(status)) return false;
  let error;
  try { error = JSON.parse(text)?.error; } catch { error = text; }
  if (error?.param && error.param !== 'response_format') return false;
  if (error?.param === 'response_format' && ['unknown_parameter', 'unsupported_parameter'].includes(error.code)) return true;
  const message = typeof error === 'string' ? error : String(error?.message || '');
  return /(?:unknown|unrecognized|unexpected|unsupported)\s+(?:request\s+)?(?:parameter|field|argument)\s*[:=]?\s*['"`]?response_format\b|\bresponse_format['"`]?\s+(?:parameter\s+)?(?:is\s+)?(?:not\s+(?:currently\s+)?supported|unsupported)|(?:does not support|doesn't support)\s+(?:the\s+)?(?:parameter\s+)?['"`]?response_format\b|不支持(?:的)?(?:参数)?[:：\s]*['"`]?response_format\b/i.test(message);
}

async function pictureBlob(response) {
  const blob = await response.blob();
  // SillyTavern's proxy can omit Content-Type. Inspect common image signatures instead of rejecting small
  // valid images, or treating a large HTML error page as a successful picture.
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const starts = values => values.every((n, i) => bytes[i] === n);
  const text = String.fromCharCode(...bytes);
  const type = starts([137, 80, 78, 71, 13, 10, 26, 10]) ? 'image/png'
    : starts([255, 216, 255]) ? 'image/jpeg'
    : /^GIF8[79]a/.test(text) ? 'image/gif'
    : text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP' ? 'image/webp'
    : text.slice(4, 8) === 'ftyp' && /^avi[fs]$/.test(text.slice(8, 12)) ? 'image/avif' : '';
  if (!type) throw Error('中转给的图片链接没有取到图片');
  return blob.type === type ? blob : new Blob([blob], {type});
}

async function gptPicture({fetch, url, signal}) {
  let parsed;
  try { parsed = new URL(url); } catch { throw Error('中转给的图片链接格式不正确'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw Error('中转给的图片链接格式不正确');
  const read = async (target, proxy = false) => {
    signal?.throwIfAborted();
    // The generation key belongs to the API, never to the image CDN.
    const response = await fetch(target, {signal, credentials: proxy ? 'same-origin' : 'omit'});
    if (!response.ok) {
      const text = proxy ? await response.text() : '';
      if (/CORS proxy is disabled/i.test(text)) throw Error('中转给的是图片链接，但浏览器打不开它（链接不允许跨域）。请在酒馆的 config.yaml 里把 enableCorsProxy 改成 true 再重启酒馆，插件会通过酒馆去取；或者请中转直接返回图片数据（b64_json）');
      throw Error(`中转给的图片链接打不开（${response.status}）`);
    }
    if (proxy && /html/i.test(response.headers?.get('content-type') || '') && noTavernProxy(await response.clone().text().catch(() => ''))) throw Error('中转给的是图片链接，但浏览器打不开它（链接不允许跨域），这个酒馆没有转发功能（TauriTavern 这类 App 酒馆现在没有）：请中转直接返回图片数据（b64_json）');
    return pictureBlob(response);
  };
  try { return await read(url); }
  catch (error) { signal?.throwIfAborted(); if (error?.name === 'AbortError') throw error; }
  // Encode the entire URL: otherwise Express treats a signed CDN query as the proxy's own query and loses it.
  try { return await read('/proxy/' + encodeURIComponent(url), true); }
  catch (error) {
    signal?.throwIfAborted(); if (error?.name === 'AbortError') throw error;
    if (error instanceof TypeError) throw Error('中转图片下载失败：浏览器和酒馆代理都无法读取链接。请检查网络、链接是否过期，以及酒馆是否已开启 enableCorsProxy；也可以请中转直接返回 b64_json');
    throw error;
  }
}

/** /images/edits takes multipart: the fields as text and the pictures as files (image for one, image[] for several, as
 *  OpenAI's own SDK sends them and the common relays read them). */
function editForm(fields, pictures) {
  const form = new FormData(), name = pictures.length > 1 ? 'image[]' : 'image';
  for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
  pictures.forEach((p, i) => { const type = p.type || 'image/png'; form.append(name, base64Blob(p.image, type), `reference-${i + 1}.${type === 'image/jpeg' ? 'jpg' : type.split('/')[1]}`); });
  return form;
}
function parseDataImageUrl(str) {
  const m = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(str || '').trim());
  if (!m) return null;
  return {kind: 'b64', type: m[1].toLowerCase(), data: m[2].replace(/\s+/g, '')};
}

function extractImageFromText(text) {
  const s = String(text || '');
  if (!s) return null;
  const dataHit = /data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)/i.exec(s);
  if (dataHit) return {kind: 'b64', type: dataHit[1].toLowerCase(), data: dataHit[2]};
  const mdUrl = /!\[[^\]]*\]\(\s*(https?:\/\/[^\s)]+)\s*\)/i.exec(s);
  if (mdUrl) return {kind: 'url', url: mdUrl[1]};
  const bareUrl = /\b(https?:\/\/[^\s<>"'`)]+\.(?:png|jpe?g|webp|gif|avif)(?:\?[^\s<>"'`)]*)?)/i.exec(s);
  if (bareUrl) return {kind: 'url', url: bareUrl[1]};
  return null;
}

/** Extracts an image payload `{kind: 'b64', data, type}` or `{kind: 'url', url}` from Gemini generateContent JSON. */
export function extractGeminiImage(data) {
  const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
  for (const cand of candidates) {
    const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
    for (const part of parts) {
      const inline = part?.inlineData || part?.inline_data;
      if (inline?.data) {
        return {kind: 'b64', data: String(inline.data).replace(/\s+/g, ''), type: inline.mimeType || inline.mime_type || 'image/png'};
      }
      if (part?.text) {
        const hit = extractImageFromText(part.text);
        if (hit) return hit;
      }
    }
  }
  return null;
}

/** Extracts an image payload from OpenAI /chat/completions JSON (supports OpenRouter message.images, multimodal parts, Markdown data/URL, and Gemini fallback). */
export function extractChatImage(data) {
  if (!data || typeof data !== 'object') return null;
  // Standard /images/generations fallback if proxy returns data[]
  const first = data?.data?.[0];
  if (first?.b64_json) return {kind: 'b64', data: first.b64_json, type: imageType(data.output_format)};
  if (first?.url) return parseDataImageUrl(first.url) || {kind: 'url', url: first.url};
  // Native Gemini JSON fallback
  const gem = extractGeminiImage(data);
  if (gem) return gem;
  const choices = Array.isArray(data.choices) ? data.choices : [];
  for (const ch of choices) {
    const msg = ch?.message || ch?.delta || {};
    // OpenRouter / NewAPI / LiteLLM `message.images`
    const imgs = Array.isArray(msg.images) ? msg.images : [];
    for (const img of imgs) {
      if (img?.b64_json) return {kind: 'b64', data: img.b64_json, type: imageType(img.format)};
      const rawUrl = typeof img === 'string' ? img : (img?.image_url?.url || img?.url || '');
      if (rawUrl) return parseDataImageUrl(rawUrl) || {kind: 'url', url: rawUrl};
    }
    // Multimodal array content
    if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        const inline = part?.inlineData || part?.inline_data;
        if (inline?.data) return {kind: 'b64', data: String(inline.data).replace(/\s+/g, ''), type: inline.mimeType || inline.mime_type || 'image/png'};
        const imgUrl = part?.image_url?.url || (part?.type === 'image' && part?.url) || '';
        if (imgUrl) return parseDataImageUrl(imgUrl) || {kind: 'url', url: imgUrl};
        if (part?.type === 'image' && part?.source?.data) {
          return {kind: 'b64', data: part.source.data, type: part.source.media_type || 'image/png'};
        }
        if (typeof part?.text === 'string') {
          const hit = extractImageFromText(part.text);
          if (hit) return hit;
        }
      }
    } else if (typeof msg.content === 'string') {
      const hit = extractImageFromText(msg.content);
      if (hit) return hit;
    }
  }
  return null;
}

/** Parses SSE stream text (some proxies ignore stream:false) into a synthetic chat completion object. */
function parseSseChatResponse(text) {
  const raw = String(text || '');
  if (!/^\s*data:\s*/m.test(raw)) return null;
  let content = '';
  const images = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const obj = JSON.parse(payload);
      const direct = extractChatImage(obj);
      if (direct) return obj;
      const delta = obj?.choices?.[0]?.delta || obj?.choices?.[0]?.message;
      if (typeof delta?.content === 'string') content += delta.content;
      if (Array.isArray(delta?.images)) images.push(...delta.images);
    } catch { /* ignore partial SSE chunk */ }
  }
  return content || images.length ? {choices: [{message: {content, images}}]} : null;
}

/** Draws one picture with the universal cloud image engine (OpenAI Images, OpenAI Chat Image, or Gemini Native). Returns a Blob. */
export async function gptGenerate({fetch = globalThis.fetch, settings, key, prompt, size, refs = [], signal}) {
  if (!key && gptNeedsKey(settings)) throw Error('还没有填写通用生图的密钥');
  const proto = resolveGptProtocol(settings);
  const pictures = (refs || []).filter(r => r?.image).slice(0, GPT_MAX_REFS);
  if (!pictures.length && needsGptReference(prompt)) throw Error(GPT_NO_REFERENCE);

  const read = async response => {
    try { const text = await response.text(); signal?.throwIfAborted(); return text; }
    catch (error) { signal?.throwIfAborted(); if (error?.name === 'AbortError') throw error; throw Error('图片接口的响应读取中断，请检查网络'); }
  };
  const deliver = async found => {
    if (found.kind === 'b64') return base64Blob(found.data, found.type || 'image/png');
    return gptPicture({fetch, url: found.url, signal});
  };
  // Mirrors gptModels(): try direct browser fetch first; on network/CORS failure (e.g. VPS local reverse proxy
  // or no-CORS relay), automatically retry through SillyTavern's /proxy/ with same-origin credentials.
  const postJson = async ({endpoint, headers, body, directErr}) => {
    signal?.throwIfAborted();
    const alreadyProxied = !!proxyAddress(endpoint);
    const send = async (target, viaProxy) => {
      const res = await fetch(target, {
        method: 'POST',
        headers,
        body,
        signal,
        ...(viaProxy ? {credentials: 'same-origin'} : {}),
      });
      if (viaProxy) {
        const probe = typeof res?.clone === 'function' ? await res.clone().text().catch(() => '') : '';
        if (noTavernProxy(probe)) {
          throw Object.assign(Error('这个接口无法浏览器直连（CORS 或仅本机可访问），而当前酒馆没有转发功能（如 TauriTavern），请为反代开启跨域或换用支持跨域的地址'), {proxyDiagnostic: true});
        }
        if (!res.ok && /CORS proxy is disabled/i.test(probe)) {
          throw Object.assign(Error('接口无法浏览器直连（CORS 或仅本机可访问），且酒馆代理尚未开启：请在酒馆 config.yaml 设置 enableCorsProxy: true 后重启酒馆'), {proxyDiagnostic: true});
        }
      }
      return res;
    };
    try {
      return await send(endpoint, alreadyProxied);
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.name === 'AbortError' || error?.proxyDiagnostic) throw error;
      if (alreadyProxied) throw Error(directErr);
      try {
        return await send('/proxy/' + encodeURIComponent(endpoint), true);
      } catch (proxyError) {
        signal?.throwIfAborted();
        if (proxyError?.name === 'AbortError' || proxyError?.proxyDiagnostic) throw proxyError;
        throw Error(directErr);
      }
    }
  };

  // --- Path 1: Google Gemini Native generateContent ---
  if (proto === 'gemini') {
    const base = settings.url || GEMINI_BASE;
    const relay = !GEMINI_HOST_RE.test(base);
    const modelId = String(settings.model || 'gemini-2.5-flash-image').replace(/^models\//, '');
    const endpoint = `${base}/models/${encodeURIComponent(modelId)}:generateContent`;
    const parts = [{text: prompt}, ...pictures.map(p => ({inlineData: {mimeType: p.type || 'image/png', data: p.image}}))];
    const ratio = gptAspectRatio(size, settings.orientation);
    const makeBody = withCfg => ({
      contents: [{role: 'user', parts}],
      generationConfig: withCfg
        ? {responseModalities: ['IMAGE', 'TEXT'], imageConfig: {aspectRatio: ratio}}
        : {responseModalities: ['IMAGE', 'TEXT']},
    });
    const gemHeaders = {'Content-Type': 'application/json', ...(key ? {'x-goog-api-key': key} : {})};
    const postGem = bodyObj => postJson({
      endpoint,
      headers: gemHeaders,
      body: JSON.stringify(bodyObj),
      directErr: relay ? '连不上 Gemini 反代：请确认地址正确、反代已启动，或在酒馆开启 enableCorsProxy 转发' : '连不上 Google Gemini，请检查网络或改填反代地址',
    });
    let response = await postGem(makeBody(true)), text = await read(response);
    if (!response.ok && [400, 422].includes(response.status) && /imageConfig|aspectRatio|unknown name/i.test(text)) {
      response = await postGem(makeBody(false));
      text = await read(response);
    }
    if (!response.ok) throw gptFailure(response.status, text, relay, pictures.length);
    let data; try { data = JSON.parse(text); } catch { throw Error('Gemini 返回的内容不是有效的 JSON'); }
    const found = extractGeminiImage(data);
    if (found) return deliver(found);
    const block = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason;
    if (block && /SAFETY|PROHIBITED|BLOCK/i.test(String(block))) throw Error(`Gemini 拒绝画这张（内容审核：${block}）`);
    const replyText = data?.candidates?.[0]?.content?.parts?.map(p => p?.text || '').join(' ').trim().slice(0, 140);
    throw Error('Gemini 没有返回图片' + (replyText ? `（模型回复：${replyText}）` : '：请确认所选模型支持图像输出'));
  }

  // --- Path 2: OpenAI-compatible Chat Image (/chat/completions — pg 反代 / OpenRouter / NewAPI Nano Banana) ---
  if (proto === 'chat') {
    const base = settings.url || OPENAI_BASE, relay = base !== OPENAI_BASE;
    const ratio = gptAspectRatio(size, settings.orientation);
    const chatPrompt = `${prompt}\nAspect ratio: ${ratio}. Output the generated image directly.`;
    const content = pictures.length
      ? [{type: 'text', text: chatPrompt}, ...pictures.map(p => ({type: 'image_url', image_url: {url: `data:${p.type || 'image/png'};base64,${p.image}`}}))]
      : chatPrompt;
    const wantModalities = /openrouter\.ai/i.test(base) || /gemini|banana/i.test(settings.model || '');
    const makeBody = withMod => ({
      model: settings.model,
      messages: [{role: 'user', content}],
      stream: false,
      ...(withMod ? {modalities: ['image', 'text']} : {}),
    });
    const chatHeaders = {'Content-Type': 'application/json', ...(key ? {Authorization: 'Bearer ' + key} : {})};
    const postChat = bodyObj => postJson({
      endpoint: base + '/chat/completions',
      headers: chatHeaders,
      body: JSON.stringify(bodyObj),
      directErr: relay ? '连不上中转：请确认地址正确、反代已启动，且允许跨域（CORS）或已开启酒馆代理' : '连不上接口，请检查网络',
    });
    let response = await postChat(makeBody(wantModalities)), text = await read(response);
    if (wantModalities && !response.ok && [400, 422].includes(response.status) && /modalit/i.test(text)) {
      response = await postChat(makeBody(false));
      text = await read(response);
    }
    if (!response.ok) throw gptFailure(response.status, text, relay, pictures.length);
    let data;
    try { data = JSON.parse(text); } catch { data = parseSseChatResponse(text); }
    if (!data) throw Error((relay ? '中转' : '接口') + '返回的内容无法解析为图片数据');
    const found = extractChatImage(data);
    if (found) return deliver(found);
    const msgTxt = typeof data?.choices?.[0]?.message?.content === 'string' ? data.choices[0].message.content.trim().slice(0, 140) : '';
    throw Error((relay ? '中转' : '接口') + '没有返回图片' + (msgTxt ? `（模型回复：${msgTxt}）` : data?.error?.message ? '：' + data.error.message : '：如该中转使用 /images 接口，请把「接口格式」切为 OpenAI 图像接口'));
  }

  // --- Path 3: Standard OpenAI Images API (/images/generations & /images/edits) ---
  const base = settings.url || OPENAI_BASE, relay = base !== OPENAI_BASE;
  if (pictures.length && !gptTakesRefs(settings.model)) throw Error(`${settings.model} 不能带参考图：在「参数」里换成支持参考图的模型，或者去掉参考图`);
  // The tavern's proxy sends a body on as JSON: files do not survive it.
  if (pictures.length && proxyAddress(base)) throw Error('参考图要按文件上传，酒馆的转发（/proxy/ 开头的地址）只能转文字、带不了图：用参考图时，接口地址要填直连的中转，或改用「对话生图」格式');
  const body = {model: settings.model, prompt, n: 1, size};
  if (dalle(settings.model)) { body.response_format = 'b64_json'; if (/dall-e-3/i.test(settings.model)) body.quality = settings.quality === 'high' ? 'hd' : 'standard'; }
  else if (settings.quality !== 'auto') body.quality = settings.quality;
  // Prefer inline image data from relays, with one compatibility retry on an explicit unsupported parameter.
  if (relay) body.response_format = 'b64_json';
  const post = async payload => {
    signal?.throwIfAborted();
    if (pictures.length) {
      const headers = key ? {Authorization: 'Bearer ' + key} : {};
      try { return await fetch(base + '/images/edits', {method: 'POST', headers, body: editForm(payload, pictures), signal}); }
      catch (error) { signal?.throwIfAborted(); if (error?.name === 'AbortError') throw error; throw Error(relay ? '连不上中转：请确认地址正确、中转允许跨域（CORS）' : '连不上 OpenAI，请检查网络'); }
    }
    return postJson({
      endpoint: base + '/images/generations',
      headers: {'Content-Type': 'application/json', ...(key ? {Authorization: 'Bearer ' + key} : {})},
      body: JSON.stringify(payload),
      directErr: relay ? '连不上中转：请确认地址正确、反代已启动，且允许跨域（CORS）或已开启酒馆代理' : '连不上 OpenAI，请检查网络',
    });
  };
  let response = await post(body), text = await read(response);
  if (relay && !dalle(settings.model) && rejectsResponseFormat(response.status, text)) {
    const {response_format: unknown, ...plain} = body;
    response = await post(plain); text = await read(response);
  }
  if (!response.ok) throw gptFailure(response.status, text, relay, pictures.length);
  let data; try { data = JSON.parse(text); } catch { throw Error((relay ? '中转' : 'OpenAI') + '返回的内容不是图片数据'); }
  const item = data?.data?.[0];
  if (item?.b64_json) return base64Blob(item.b64_json, imageType(data.output_format));
  if (item?.url) {
    // Some relays answer with a link: fetched here (a link the browser may not open says so).
    if (/^data:image\//.test(item.url)) return base64Blob(item.url.split(',')[1] || '', item.url.slice(5, item.url.indexOf(';')));
    return gptPicture({fetch, url: item.url, signal});
  }
  throw Error((relay ? '中转' : 'OpenAI') + '没有返回图片' + (data?.error?.message ? '：' + data.error.message : ''));
}

// ---------- ComfyUI ----------
/** The tavern's default workflow (SD 1.5 / SDXL checkpoint, one KSampler). */
export const DEFAULT_COMFY_WORKFLOW = JSON.stringify({
  3: {class_type: 'KSampler', inputs: {cfg: '%scale%', denoise: 1, latent_image: ['5', 0], model: ['4', 0], negative: ['7', 0], positive: ['6', 0], sampler_name: '%sampler%', scheduler: '%scheduler%', seed: '%seed%', steps: '%steps%'}},
  4: {class_type: 'CheckpointLoaderSimple', inputs: {ckpt_name: '%model%'}},
  5: {class_type: 'EmptyLatentImage', inputs: {batch_size: 1, height: '%height%', width: '%width%'}},
  6: {class_type: 'CLIPTextEncode', inputs: {clip: ['4', 1], text: '%prompt%'}},
  7: {class_type: 'CLIPTextEncode', inputs: {clip: ['4', 1], text: '%negative_prompt%'}},
  8: {class_type: 'VAEDecode', inputs: {samples: ['3', 0], vae: ['4', 2]}},
  9: {class_type: 'SaveImage', inputs: {filename_prefix: 'ST-iPhonie', images: ['8', 0]}}
}, null, 2);
/**
 * The same for a model kept on its own (ComfyUI's diffusion_models: anima, Flux and the like), whose text encoder
 * and VAE are separate files: UNETLoader (or the GGUF loader) + CLIPLoader + VAELoader. The tavern's model list says
 * which kind a model is ("UNet: …", "GGUF: …"); a checkpoint in the plain loader, or a UNet in it, fails.
 */
const unetWorkflow = loader => JSON.stringify({
  3: {class_type: 'KSampler', inputs: {cfg: '%scale%', denoise: 1, latent_image: ['5', 0], model: ['4', 0], negative: ['7', 0], positive: ['6', 0], sampler_name: '%sampler%', scheduler: '%scheduler%', seed: '%seed%', steps: '%steps%'}},
  4: loader === 'gguf' ? {class_type: 'UnetLoaderGGUF', inputs: {unet_name: '%model%'}} : {class_type: 'UNETLoader', inputs: {unet_name: '%model%', weight_dtype: 'default'}},
  5: {class_type: 'EmptyLatentImage', inputs: {batch_size: 1, height: '%height%', width: '%width%'}},
  6: {class_type: 'CLIPTextEncode', inputs: {clip: ['10', 0], text: '%prompt%'}},
  7: {class_type: 'CLIPTextEncode', inputs: {clip: ['10', 0], text: '%negative_prompt%'}},
  8: {class_type: 'VAEDecode', inputs: {samples: ['3', 0], vae: ['11', 0]}},
  9: {class_type: 'SaveImage', inputs: {filename_prefix: 'ST-iPhonie', images: ['8', 0]}},
  10: {class_type: 'CLIPLoader', inputs: {clip_name: '%clip%', type: '%clip_type%'}},
  11: {class_type: 'VAELoader', inputs: {vae_name: '%vae%'}}
}, null, 2);
export const COMFY_LOADERS = ['checkpoint', 'unet', 'gguf'];
/** The built-in workflow for a scheme: the one that loads the kind of model chosen. */
export const defaultWorkflow = c => c?.loader === 'unet' || c?.loader === 'gguf' ? unetWorkflow(c.loader) : DEFAULT_COMFY_WORKFLOW;
/** The kind of a model in the tavern's list, from how it names it. */
export const loaderOf = text => /^UNet:/i.test(String(text || '')) ? 'unet' : /^GGUF:/i.test(String(text || '')) ? 'gguf' : 'checkpoint';
export const COMFY_LIMITS = {workflow: 300000, presets: 20};
const COMFY_DEFAULT_PARAMS = {model: '', loader: 'checkpoint', clip: '', clipType: 'stable_diffusion', vae: '', sampler: 'euler_ancestral', scheduler: 'normal', steps: 28, scale: 6, width: 832, height: 1216, clipSkip: 2, denoise: 1};
export const COMFY_PARAM_KEYS = Object.keys(COMFY_DEFAULT_PARAMS);
export const defaultComfy = () => ({url: 'http://127.0.0.1:8188', loraTransport: 'tavern', workflow: '', disabledLoras: [], disabledNodes: [], output: '', ...COMFY_DEFAULT_PARAMS, style: '', activeWorkflow: 'default', workflows: [{id: 'default', name: '默认工作流', workflow: '', disabledLoras: [], ...COMFY_DEFAULT_PARAMS}]});

export function comfyUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) throw Error('请填写 ComfyUI 地址，例如 http://127.0.0.1:8188');
  let url; try { url = new URL(/^https?:\/\//i.test(raw) ? raw : 'http://' + raw); } catch { throw Error('ComfyUI 地址格式不对，例如 http://127.0.0.1:8188'); }
  if (url.search || url.hash) throw Error('ComfyUI 地址不要带 ? 和 #');
  return (url.origin + url.pathname).replace(/\/+$/, '');
}
/** The placeholders a workflow uses ("%prompt%" → prompt). */
export const workflowPlaceholders = text => [...new Set([...String(text).matchAll(/"%([a-z_]+)%"|%(prompt|negative_prompt)%/g)].map(m => m[1] || m[2]))];
/** Repair a placeholder typed with literal quotes in a ComfyUI text field.
 * JSON strings already have their own quotes, so an input of "\"%prompt%\"" exports as "\\\"%prompt%\\\"".
 * Only touch complete quoted placeholders in node inputs; never rewrite ordinary prompt text or metadata.
 */
function repairWorkflowPlaceholderQuotes(data) {
  let changed = false;
  for (const node of Object.values(data)) {
    if (!node || typeof node !== 'object' || !node.inputs || typeof node.inputs !== 'object' || Array.isArray(node.inputs)) continue;
    for (const [key, value] of Object.entries(node.inputs)) {
      if (typeof value !== 'string') continue;
      const match = /^(['"])(%[a-z_]+%)\1$/.exec(value.trim());
      if (!match) continue;
      node.inputs[key] = match[2];
      changed = true;
    }
  }
  return changed;
}
/** Checks and normalizes an imported API workflow, with %prompt% somewhere. */
export function checkWorkflow(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  if (raw.length > COMFY_LIMITS.workflow) throw Error('工作流太大了（超过 300 KB）');
  let data; try { data = JSON.parse(raw); } catch { throw Error('工作流不是有效的 JSON'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('工作流格式不对');
  if (Array.isArray(data.nodes) && data.links) throw Error('这是界面格式的工作流：请在 ComfyUI 里用「导出 (API)」（Export (API)）重新导出');
  if (!Object.values(data).some(n => n && typeof n === 'object' && typeof n.class_type === 'string')) throw Error('工作流里没有节点（需要 API 格式）');
  const normalized = repairWorkflowPlaceholderQuotes(data) ? JSON.stringify(data) : raw;
  if (!workflowPlaceholders(normalized).includes('prompt')) throw Error('工作流里没有 %prompt%：请在 ComfyUI 正向提示词输入框填写 %prompt%（不要手动加引号），再导出 API 格式 JSON');
  return normalized;
}
export function comfyParams(c) {
  const base = COMFY_DEFAULT_PARAMS;
  const n = (v, min, max, fallback, step = 1) => { const x = Number(v); return Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x / step) * step)) : fallback; };
  const word = (v, fallback) => { const s = String(v ?? '').trim(); return s.length <= 300 ? s : fallback; };
  return {
    model: word(c.model, ''), loader: COMFY_LOADERS.includes(c.loader) ? c.loader : base.loader, clip: word(c.clip, ''), clipType: word(c.clipType, base.clipType) || base.clipType, vae: word(c.vae, ''), sampler: word(c.sampler, base.sampler) || base.sampler, scheduler: word(c.scheduler, base.scheduler) || base.scheduler,
    steps: n(c.steps, 1, 150, base.steps), scale: n(c.scale, 0, 30, base.scale, .1),
    width: n(c.width, 64, 4096, base.width, 8), height: n(c.height, 64, 4096, base.height, 8), clipSkip: n(c.clipSkip, 1, 12, base.clipSkip), denoise: Number.isFinite(Number(c.denoise)) && c.denoise !== null && c.denoise !== '' ? Math.min(1, Math.max(0, Number(c.denoise))) : base.denoise
  };
}
/** Copy a selected preset into the existing fields used by the drawing pipeline. */
export function applyComfyWorkflow(c, id = c.activeWorkflow) {
  const p = c.workflows.find(p => p.id === id);
  if (!p) throw Error('这套工作流已经不在了');
  c.activeWorkflow = id; c.workflow = p.workflow;
  c.disabledLoras = [...(p.disabledLoras || [])];
  c.disabledNodes = [...(p.disabledNodes || [])]; c.output = p.output || '';
  for (const key of COMFY_PARAM_KEYS) c[key] = p[key];
  return c;
}
export function normalizeComfy(value) {
  const base = defaultComfy(), c = value && typeof value === 'object' ? value : {}, params = comfyParams(c);
  const tryOr = (task, fallback) => { try { return task(); } catch { return fallback; } };
  const legacy = tryOr(() => checkWorkflow(c.workflow), '');
  let rows = Array.isArray(c.workflows) && c.workflows.length ? c.workflows : null;
  let active = c.activeWorkflow;
  if (!rows) {
    rows = [{...base.workflows[0], ...params}];
    if (legacy) { rows.push({id: 'legacy', name: '原有工作流', workflow: legacy, ...params}); active = 'legacy'; }
  }
  // Settings are repaired, never refused (they come from other versions, other devices and backups): a scheme
  // whose workflow does not read is left out, a broken or repeated id gets a new one, the built-in default is kept.
  const ids = new Set(), workflows = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const workflow = tryOr(() => checkWorkflow(row.workflow), null);
    if (workflow === null) continue;
    let id = String(row.id || '');
    if (id === 'default' && workflow) id = '';
    if (id !== 'default' && !workflow) continue;
    if (!/^[\w-]{1,64}$/.test(id) || ids.has(id)) id = crypto.randomUUID();
    ids.add(id);
    const disabledLoras = workflow ? tryOr(() => normalizeDisabledLoras(workflow, row.disabledLoras || []), []) : [];
    const sourceWorkflow = row.sourceWorkflow ? tryOr(() => checkWorkflow(row.sourceWorkflow), '') : '';
    // Nodes switched off and the picture kept: only while those nodes are still in the workflow.
    const known = workflow && (row.output || row.disabledNodes?.length) ? tryOr(() => JSON.parse(workflow), {}) : {};
    const disabledNodes = (Array.isArray(row.disabledNodes) ? row.disabledNodes : []).filter(n => typeof n === 'string' && Object.hasOwn(known, n));
    workflows.push({id, name: id === 'default' ? '默认工作流' : String(row.name || '未命名工作流').trim().slice(0, 60) || '未命名工作流', workflow, disabledLoras, ...(disabledNodes.length ? {disabledNodes} : {}), ...(typeof row.output === 'string' && Object.hasOwn(known, row.output) ? {output: row.output} : {}), ...(sourceWorkflow ? {sourceWorkflow} : {}), ...comfyParams(row)});
  }
  const builtIn = workflows.find(p => p.id === 'default') || {...base.workflows[0], ...params};
  const list = [builtIn, ...workflows.filter(p => p !== builtIn)].slice(0, COMFY_LIMITS.presets);
  active = list.some(p => p.id === active) ? active : 'default';
  const selected = list.find(p => p.id === active);
  // The parameter controls edit the selected scheme through the flat fields.
  for (const key of COMFY_PARAM_KEYS) if (Object.hasOwn(c, key)) selected[key] = params[key];
  const out = {url: tryOr(() => comfyUrl(c.url ?? base.url), base.url),
    loraTransport: c.loraTransport === 'direct' ? 'direct' : 'tavern', style: typeof c.style === 'string' ? c.style.slice(0, 64) : '', workflows: list, activeWorkflow: active};
  return applyComfyWorkflow(out);
}
/** ComfyUI size for a picture's orientation: the configured size, turned or squared to match. */
export function comfySize(c, orientation) {
  const long = Math.max(c.width, c.height), short = Math.min(c.width, c.height);
  if (orientation === 'portrait') return {width: short, height: long};
  if (orientation === 'landscape') return {width: long, height: short};
  if (orientation === 'square') { const side = Math.max(64, Math.round(Math.sqrt(c.width * c.height) / 8) * 8); return {width: side, height: side}; }
  return {width: c.width, height: c.height};
}

const WEIGHT_SUFFIX = /:\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*$/;
const OPEN_BOUNDARY = /^$|[\s,({[:]/;
const CLOSE_BOUNDARY = /^$|[\s,)}\]:]/;
/** Escapes Danbooru disambiguation parentheses like "character (series)" while preserving ComfyUI weight syntax
 *  like "(masterpiece:1.2)", "((detailed))" and already-escaped "\(" / "\)". */
function escapeSeriesParens(text) {
  const s = String(text || ''), n = s.length;
  const pairs = new Map(), stack = [];
  for (let i = 0; i < n; i++) {
    if (s[i] === '\\' && i + 1 < n) { i++; continue; }
    if (s[i] === '(') stack.push(i);
    else if (s[i] === ')' && stack.length) {
      const open = stack.pop();
      pairs.set(open, i);
    }
  }
  const keep = new Set();
  for (const [open, close] of pairs) {
    const inner = s.slice(open + 1, close);
    const hasWeight = WEIGHT_SUFFIX.test(inner);
    let p = open - 1;
    while (p >= 0 && /\s/.test(s[p])) p--;
    let q = close + 1;
    while (q < n && /\s/.test(s[q])) q++;
    const atBoundary = OPEN_BOUNDARY.test(p < 0 ? '' : s[p]) && CLOSE_BOUNDARY.test(q >= n ? '' : s[q]);
    if (hasWeight || (atBoundary && inner.trim().length > 0)) {
      keep.add(open);
      keep.add(close);
    }
  }
  let out = '';
  for (let i = 0; i < n; i++) {
    if (s[i] === '\\' && i + 1 < n) { out += s[i] + s[i + 1]; i++; continue; }
    if ((s[i] === '(' || s[i] === ')') && !keep.has(i)) out += '\\' + s[i];
    else out += s[i];
  }
  return out;
}
function rollPromptChoices(text, random) {
  return String(text || '').replace(/\|\|([^\r\n]*?)\|\|/g, (mark, body) => {
    const choices = body.split('|').map(choice => choice.trim());
    return choices.length > 1 ? choices[Math.floor(random() * choices.length)] : mark;
  });
}
function splitBalancedTags(text) {
  const s = String(text || ''), out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) { i++; continue; }
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && depth > 0) depth--;
    else if (s[i] === ',' && depth === 0) {
      const part = s.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = s.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}
function tagCorePhrase(tag) {
  let s = String(tag || '').trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    const inner = s.slice(1, -1).trim();
    s = inner.replace(WEIGHT_SUFFIX, '').trim();
  }
  return s.replace(/\\([()])/g, '$1').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}
const escapeRegexChars = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function positiveContainsPhrase(positiveNormalized, phrase) {
  if (!phrase || phrase.length < 2) return false;
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegexChars(phrase)}(?:$|[^a-z0-9])`).test(positiveNormalized);
}
/** NovelAI weights to the ComfyUI / A1111 form: {tag} → (tag:1.05), [tag] → (tag:0.95), 1.3::tag:: → (tag:1.3);
 *  brackets that are part of a tag (character (series)) are escaped while ComfyUI weight parens are preserved. */
export function comfyTags(text) {
  // source#/target#/mutual# are NovelAI's own: the action stays, the mark goes.
  let s = escapeSeriesParens(String(text || '').replace(/\b(?:source|target|mutual)#/gi, ''));
  // Allow single colons inside NAI weighted spans (e.g. 1.2::artist:sheya_chen ::) while stopping at ::.
  s = s.replace(/(-?\d+(?:\.\d+)?)::((?:(?!::)[\s\S])+?)::/g, (m, w, t) => `(${t.trim()}:${+Number(w).toFixed(2)})`);
  s = s.replace(/(-?\d+(?:\.\d+)?)::([^,]+)/g, (m, w, t) => `(${t.trim()}:${+Number(w).toFixed(2)})`);
  for (let guard = 0; guard < 20 && /\{[^{}]*\}|\[[^[\]]*\]/.test(s); guard++) {
    s = s.replace(/(\{+)([^{}]*)(\}+)/g, (m, open, t, close) => { const depth = Math.min(open.length, close.length); return '{'.repeat(open.length - depth) + `(${t.trim()}:${+(1.05 ** depth).toFixed(2)})` + '}'.repeat(close.length - depth); });
    s = s.replace(/(\[+)([^[\]]*)(\]+)/g, (m, open, t, close) => { const depth = Math.min(open.length, close.length); return '['.repeat(open.length - depth) + `(${t.trim()}:${+(1 / 1.05 ** depth).toFixed(2)})` + ']'.repeat(close.length - depth); });
  }
  return s.replace(/::/g, ',').split(',').map(t => t.trim()).filter(Boolean).join(', ');
}
/** One prompt for ComfyUI: the scene, then every person's caption (ComfyUI has no per-character captions). */
export function comfyPrompt({prompt = '', negative = '', characters = [], chunks = [], random} = {}) {
  const expand = value => {
    const withChunks = chunks.length ? expandChunks(value, chunks) : String(value || '');
    return random ? rollPromptChoices(withChunks, random) : withChunks;
  };
  const sceneText = expand(prompt), baseNegText = expand(negative);
  const expandedCharacters = (characters || []).filter(c => c && c.enabled !== false).map(c => ({
    ...c,
    prompt: expand(c.prompt),
    negative: expand(c.negative),
  }));
  const people = expandedCharacters.map(c => comfyTags(c.prompt)).filter(Boolean);
  const finalPrompt = [comfyTags(sceneText), ...people].filter(Boolean).join(', ');
  const positiveNormalized = finalPrompt.replace(/\\([()])/g, '$1').replace(/_/g, ' ').replace(/\s+/g, ' ').toLowerCase();
  const negTags = [];
  const pushUnique = tag => { if (tag && !negTags.includes(tag)) negTags.push(tag); };
  for (const tag of splitBalancedTags(comfyTags(baseNegText))) pushUnique(tag);
  // Per-character negatives merge into ComfyUI's single negative prompt: drop any tag explicitly asked for in positive.
  for (const c of expandedCharacters) {
    for (const tag of splitBalancedTags(comfyTags(c.negative))) {
      const phrase = tagCorePhrase(tag);
      if (phrase && positiveContainsPhrase(positiveNormalized, phrase)) continue;
      pushUnique(tag);
    }
  }
  return {prompt: finalPrompt, negative: negTags.join(', '), characters: expandedCharacters};
}

/**
 * Expands ComfyUI frontend `%date:...%` tokens inside SaveImage/output `filename_prefix` values and strips
 * OS-illegal path characters (such as `:` on Windows) while preserving `/` subdirectory separators.
 * ComfyUI's browser UI expands `%date:...%` client-side, whereas its backend API takes the literal string
 * and crashes on Windows with `[WinError 267]` if a colon remains.
 */
export function expandComfyFilenamePrefix(prefix, now = new Date()) {
  const raw = String(prefix ?? '');
  if (!/%date:[^%]+%/i.test(raw) && !/[:*?"<>|\x00-\x1f]/.test(raw)) return raw;
  const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const pad2 = n => String(n).padStart(2, '0');
  const tokens = {
    yyyy: String(d.getFullYear()),
    yy: String(d.getFullYear()).slice(-2),
    MM: pad2(d.getMonth() + 1),
    dd: pad2(d.getDate()),
    HH: pad2(d.getHours()),
    hh: pad2(d.getHours()),
    mm: pad2(d.getMinutes()),
    ss: pad2(d.getSeconds()),
  };
  const expanded = raw.replace(/%date:([^%]+)%/gi, (_, fmt) =>
    String(fmt).replace(/(yyyy|yy|MM|dd|HH|hh|mm|ss)/g, m => tokens[m] ?? m)
  );
  const segments = expanded
    .replace(/\\/g, '/')
    .split('/')
    .map(seg => seg.replace(/[:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim())
    .filter(seg => seg && seg !== '.' && seg !== '..');
  return segments.join('/') || 'ST-iPhonie';
}

function normalizeWorkflowOutputPrefixes(text, now = new Date()) {
  if (!text.includes('filename_prefix')) return text;
  let graph;
  try { graph = JSON.parse(text); } catch { return text; }
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return text;
  let changed = false;
  for (const node of Object.values(graph)) {
    const cur = node?.inputs?.filename_prefix;
    if (typeof cur !== 'string') continue;
    const next = expandComfyFilenamePrefix(cur, now);
    if (next !== cur) {
      node.inputs.filename_prefix = next;
      changed = true;
    }
  }
  return changed ? JSON.stringify(graph) : text;
}

/** The workflow with every placeholder filled; a placeholder left over is named so the user can fix the workflow. */
export function fillWorkflow(text, values, now = new Date()) {
  let out = String(text || defaultWorkflow(values));
  for (const [name, value] of Object.entries(values)) out = out.replaceAll(`"%${name}%"`, () => JSON.stringify(value));
  // Words kept around the prompt ("worst quality, %negative_prompt%"), without a comma left hanging when there is nothing to add.
  if (!values.negative_prompt) out = out.replace(/,\s*%negative_prompt%/g, '');
  out = out.replace(/%(prompt|negative_prompt)%/g, (mark, name) => Object.hasOwn(values, name) ? JSON.stringify(String(values[name])).slice(1, -1) : mark);
  const left = workflowPlaceholders(out);
  if (left.length) throw Error('工作流里有插件不认识的占位符：' + left.map(x => `%${x}%`).join('、') + '。请在 ComfyUI 里把它们换成具体的值');
  return normalizeWorkflowOutputPrefixes(out, now);
}
export function comfyValues(c, {prompt, negative, width, height, seed}) {
  const used = workflowPlaceholders(c.workflow || defaultWorkflow(c));
  if (!c.model && used.includes('model')) throw Error('还没有选 ComfyUI 的模型，请在绘画 App 的参数里选择');
  if (!c.clip && used.includes('clip')) throw Error('这个模型要单独加载 CLIP（文本编码器），请在绘画 App 的参数里选择');
  if (!c.vae && used.includes('vae')) throw Error('这个模型要单独加载 VAE，请在绘画 App 的参数里选择');
  return {prompt, negative_prompt: negative, seed, steps: c.steps, scale: c.scale, width, height, sampler: c.sampler, scheduler: c.scheduler, model: c.model, loader: c.loader, clip: c.clip, clip_type: c.clipType, vae: c.vae, denoise: c.denoise ?? 1, clip_skip: -c.clipSkip};
}

/** Calls the tavern's ComfyUI proxy. headers: the tavern's request headers (CSRF token). */
async function tavern(fetch, headers, path, body, signal) {
  let response;
  try { response = await fetch('/api/sd/comfy/' + path, {method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(body), signal}); }
  catch (error) { if (error?.name === 'AbortError') throw error; throw Error('连不上酒馆服务器'); }
  return response;
}
const COMFY_UNREACHABLE = /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|error sending request|connection refused|timed out/i;
// 127.0.0.1 is the device the tavern runs on, which is the phone itself for a tavern installed on a phone.
const comfyDown = url => `酒馆连不上 ComfyUI（${url}）：` + (/^https?:\/\/(127\.|localhost|\[::1\])/i.test(url)
  ? '127.0.0.1 指酒馆所在的设备。ComfyUI 在别的电脑上时，要填那台电脑的局域网地址（如 192.168.x.x），ComfyUI 加 --listen，防火墙放行这个端口。'
  : '请确认 ComfyUI 开着、加了 --listen、防火墙放行了这个端口；用酒馆所在的设备打开这个地址，能看到 ComfyUI 就是通的。');
export async function comfyGenerate({fetch = globalThis.fetch, headers = {}, url, workflow, signal}) {
  const response = await tavern(fetch, headers, 'generate', {url, prompt: `{"prompt": ${workflow}}`}, signal);
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    if (response.status === 404) throw Error('这个酒馆没有 ComfyUI 转发接口（/api/sd/comfy），请更新酒馆');
    if (response.status === 403) throw Error('酒馆拒绝了请求（403），请刷新酒馆页面再试');
    const reason = text.replace(/\s+/g, ' ').trim().slice(0, 300);
    // The tavern passes on only this much when ComfyUI turns a workflow down; the caller looks for what is missing.
    if (/^ComfyUI returned an error\.?$/i.test(reason)) throw Object.assign(Error('ComfyUI 没接受这个工作流，多半是它那边没有某个模型或节点'), {refused: true, status: 0});
    throw Object.assign(Error(COMFY_UNREACHABLE.test(reason) || !reason ? comfyDown(url) : 'ComfyUI 没画成：' + reason), {status: response.status === 429 ? 429 : 0});
  }
  let data; try { data = JSON.parse(text); } catch { throw Error('ComfyUI 返回的内容不是图片'); }
  if (!data?.data) throw Error('ComfyUI 没有返回图片（工作流里要有保存图片的节点）');
  return base64Blob(data.data, imageType(data.format));
}
const comfyChoices = spec => Array.isArray(spec?.[0]) ? spec[0] : spec?.[1]?.options;

/** Checks the connection and reads model files and the choices used by the workflow. */
export async function comfyCatalog({fetch = globalThis.fetch, headers = {}, url, transport = 'tavern'}) {
  const keys = ['models', 'samplers', 'schedulers', 'vaes'];
  let lists = [], pingError;
  const read = async path => {
    try {
      const response = await tavern(fetch, headers, path, {url});
      const list = response.ok && await response.json();
      return Array.isArray(list) ? list : null;
    } catch { return null; }
  };
  try {
    const ping = await tavern(fetch, headers, 'ping', {url});
    if (ping.status === 404) throw Error('这个酒馆没有 ComfyUI 列表转发接口（/api/sd/comfy）');
    if (!ping.ok) throw Error(comfyDown(url));
    lists = await Promise.all(keys.map(read));
  } catch (error) { pingError = error; }

  let fallbackError;
  if (keys.some((_, i) => !lists[i])) {
    try {
      const {data} = await comfyJson({fetch, url, transport, what: '出图选项', path: '/object_info'});
      const choices = (node, field) => {
        const names = comfyChoices(data?.[node]?.input?.required?.[field]);
        return Array.isArray(names) ? names.filter(n => typeof n === 'string' && n) : null;
      };
      const models = [
        [choices('CheckpointLoaderSimple', 'ckpt_name'), ''],
        [choices('UNETLoader', 'unet_name'), 'UNet: '],
        [choices('UnetLoaderGGUF', 'unet_name'), 'GGUF: '],
      ];
      // An installed loader with no files returns an empty list, which is different from a missing schema.
      const native = [
        models.some(([files]) => files) ? models.flatMap(([files, prefix]) => (files || []).map(value => ({value, text: prefix + value}))) : null,
        choices('KSampler', 'sampler_name'), choices('KSampler', 'scheduler'), choices('VAELoader', 'vae_name'),
      ];
      lists = keys.map((_, i) => lists[i]?.length ? lists[i] : native[i] ?? lists[i]);
    } catch (error) { fallbackError = error; }
  }
  const missing = ['模型', '采样器', '调度器'].filter((_, i) => !lists[i]);
  if (missing.length === 3) {
    throw Error([pingError?.message, fallbackError?.message].filter(Boolean).join('\n') || 'ComfyUI 没有返回出图选项，请检查地址是否指向 ComfyUI');
  }
  const [models, samplers, schedulers, vaes] = lists;
  return {models: (models || []).filter(m => typeof m === 'string' || typeof m?.value === 'string')
    .map(m => typeof m === 'string' ? {value: m, text: m, loader: 'checkpoint'} : {value: m.value, text: String(m.text || m.value), loader: loaderOf(m.text)}),
    samplers: (samplers || []).map(String), schedulers: (schedulers || []).map(String), vaes: (vaes || []).map(String),
    ...(missing.length ? {warning: `读不到${missing.join('、')}。${fallbackError?.message || '可以手填。'}`} : {})};
}
/** Native node metadata; no third-party manager. Direct mode never sends tavern headers or cookies. */
export async function comfyLoras({fetch = globalThis.fetch, url, transport = 'tavern', signal}) {
  const data = await comfyNode({fetch, url, transport, signal, node: 'LoraLoader', what: 'LoRA 列表'});
  const spec = data?.LoraLoader?.input?.required?.lora_name;
  const names = comfyChoices(spec);
  if (!Array.isArray(names) || names.some(n => typeof n !== 'string')) throw Error('ComfyUI 没有返回原生 LoraLoader 文件列表，请检查版本和节点是否正常');
  return [...new Set(names.filter(n => n && n.length <= 1000))].sort((a, b) => a.localeCompare(b));
}
/** CLIPLoader's files and types, for a model loaded on its own ({clips, types}). The tavern has no endpoint for it. */
export async function comfyClips({fetch = globalThis.fetch, url, transport = 'tavern', signal}) {
  const data = await comfyNode({fetch, url, transport, signal, node: 'CLIPLoader', what: 'CLIP 列表'});
  const req = data?.CLIPLoader?.input?.required || {};
  const list = spec => {
    const names = comfyChoices(spec);
    return Array.isArray(names) ? names.filter(n => typeof n === 'string' && n && n.length <= 1000) : [];
  };
  return {clips: [...new Set(list(req.clip_name))].sort((a, b) => a.localeCompare(b)), types: [...new Set(list(req.type))]};
}
async function comfyNode({fetch, url, transport, signal, node, what}) {
  return (await comfyJson({fetch, url, transport, signal, what, path: '/object_info/' + encodeURIComponent(node)})).data;
}
/** Reads JSON from ComfyUI the way chosen, then the other way: {data, way}. Reports why both ways failed clearly. */
async function comfyJson({fetch, url, transport, path, signal, what}) {
  if (!['tavern', 'direct'].includes(transport)) throw Error(what + '读取方式无效');
  const order = transport === 'direct' ? ['direct', 'tavern'] : ['tavern', 'direct'];
  const errors = [];
  for (const way of order) {
    try { return {data: await comfyRead({fetch, endpoint: comfyUrl(url) + path, direct: way === 'direct', signal, what}), way}; }
    catch (error) {
      if (signal?.aborted || error.empty) throw error;
      errors.push({way, error});
    }
  }
  const first = errors[0]?.error;
  const second = errors[1]?.error;
  if (first && second && second.message && second.message !== first.message) {
    const label = w => w === 'direct' ? '浏览器直连' : '酒馆代理';
    throw Error(`读不到 ComfyUI 的${what}（出图走酒馆专用接口不受影响）。已自动尝试两种方式均失败：\n· ${label(errors[0].way)}：${first.message}\n· ${label(errors[1].way)}：${second.message}\n也可以直接用「导入文件 (API)」或「从酒馆读取」。`);
  }
  throw first;
}
async function comfyRead({fetch, endpoint, direct, signal, what}) {
  // AbortSignal.any / .timeout are missing on older iPhones (Safari before 17.4): one controller does both.
  const control = new AbortController(), timer = setTimeout(() => control.abort(), 15000);
  if (signal) { if (signal.aborted) control.abort(); else signal.addEventListener('abort', () => control.abort(), {once: true}); }
  const combined = control.signal;
  let response;
  // The tavern's proxy route drops a query and decodes once: such an address goes whole, encoded.
  const proxied = '/proxy/' + (/[?%]/.test(endpoint) ? encodeURIComponent(endpoint) : endpoint);
  try { response = await fetch(direct ? endpoint : proxied, {method: 'GET', credentials: direct ? 'omit' : 'same-origin', headers: {Accept: 'application/json'}, signal: combined}); }
  catch (error) {
    clearTimeout(timer);
    if (signal?.aborted) throw error;
    throw Error(direct ? `浏览器读不到 ComfyUI 的${what}：请检查地址和跨域设置。手机不能用电脑的 127.0.0.1，可改用酒馆代理；也可手填文件名。` : `酒馆代理读不到${what}：请检查 ComfyUI 地址和连接；也可手填文件名。`);
  }
  clearTimeout(timer);
  const text = await response.text();
  if (!direct && noTavernProxy(text)) throw Error('这个酒馆没有转发功能（TauriTavern 这类 App 酒馆现在没有）：读取方式选浏览器直连，ComfyUI 要允许跨域；也可以先手填文件名。');
  if (!response.ok) {
    if (!direct && /CORS proxy is disabled/i.test(text)) throw Error('酒馆代理尚未开启：在酒馆 config.yaml 设置 enableCorsProxy: true 后重启，或选择浏览器直连。也可以先手填文件名。');
    // ComfyUI's answer until the first workflow is saved: its folder does not exist yet. Asking another way says the same.
    throw Object.assign(Error(`${what}读取失败（HTTP ${response.status}），请检查连接方式和 ComfyUI 地址；也可手填文件名。`), {empty: /directory not found/i.test(text)});
  }
  try { return JSON.parse(text); } catch { throw Error(what + '接口返回的不是 JSON，请检查地址是否指向 ComfyUI'); }
}
/**
 * ComfyUI's steps while a picture is drawn, from its own socket (the tavern's proxy carries none). Best effort: from a
 * device that cannot reach ComfyUI, or an https page, there are simply no steps to show. Answers the way to stop.
 */
export function comfyProgress({url, onStep, Socket = globalThis.WebSocket}) {
  let socket;
  try {
    const address = new URL(comfyUrl(url));
    address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
    address.pathname = address.pathname.replace(/\/$/, '') + '/ws';
    address.search = '?clientId=' + crypto.randomUUID();
    socket = new Socket(address.href);
  } catch { return () => {}; }
  socket.addEventListener('message', event => {
    if (typeof event.data !== 'string') return;
    try { const message = JSON.parse(event.data); if (message.type === 'progress' && message.data?.max > 1) onStep(message.data.value, message.data.max); } catch { /* not a message for us */ }
  });
  socket.addEventListener('error', () => {});
  return () => { try { socket.close(); } catch { /* already gone */ } };
}
/** What ComfyUI says of some node types: {specs: {type: spec}, way}. Types it does not know are left out. */
export async function comfySpecs({fetch = globalThis.fetch, url, transport = 'tavern', types = [], signal}) {
  const todo = [...new Set(types)], specs = {};
  if (!todo.length) return {specs, way: transport};
  const one = async (type, route) => { const read = await comfyJson({fetch, url, transport: route, signal, what: '节点信息', path: '/object_info/' + encodeURIComponent(type)}); if (read.data?.[type]) specs[type] = read.data[type]; return read.way; };
  // The first answer settles the route: a tavern without the proxy is asked once, not for every node.
  const first = todo.shift();
  let way;
  try { way = await one(first, transport); }
  catch (error) {
    if (signal?.aborted) throw error;
    try {
      const all = await comfyJson({fetch, url, transport, signal, what: '节点信息', path: '/object_info'});
      for (const type of [first, ...todo]) if (all.data?.[type]) specs[type] = all.data[type];
      return {specs, way: all.way};
    } catch (fallback) { throw signal?.aborted ? fallback : error; }
  }
  const worker = async () => { while (todo.length) { const type = todo.shift(); try { await one(type, way); } catch (error) { if (signal?.aborted) throw error; } } };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return {specs, way};
}
/** The workflows saved in ComfyUI itself (its 工作流 list): names under user/…/workflows, newest first. */
export async function comfySavedList({fetch = globalThis.fetch, url, transport = 'tavern', signal}) {
  let data;
  try { ({data} = await comfyJson({fetch, url, transport, signal, what: '工作流列表', path: '/api/userdata?dir=workflows&recurse=true&split=false&full_info=true'})); }
  catch (error) { if (error.empty) return []; throw error; }
  const rows = (Array.isArray(data) ? data : []).map(r => typeof r === 'string' ? {path: r, modified: 0} : {path: String(r?.path || ''), modified: Number(r?.modified) || 0});
  return rows.filter(r => /\.json$/i.test(r.path) && !/(^|\/)\./.test(r.path)).sort((a, b) => b.modified - a.modified).map(r => r.path);
}
export async function comfySavedRead({fetch = globalThis.fetch, url, transport = 'tavern', name, signal}) {
  const {data} = await comfyJson({fetch, url, transport, signal, what: '工作流', path: '/api/userdata/' + encodeURIComponent('workflows/' + name)});
  return JSON.stringify(data);
}
/** What ComfyUI drew lately, newest first: [{id, graph}], the very workflow of each run, in the API's form. */
export async function comfyRecent({fetch = globalThis.fetch, url, transport = 'tavern', limit = 20, signal}) {
  const {data} = await comfyJson({fetch, url, transport, signal, what: '最近画过的图', path: '/history?max_items=' + limit});
  return Object.entries(data && typeof data === 'object' ? data : {}).filter(([, h]) => h?.status?.status_str !== 'error' && h?.prompt?.[2]).map(([id, h]) => ({id, number: Number(h.prompt[0]) || 0, graph: h.prompt[2]})).sort((a, b) => b.number - a.number);
}
/**
 * Puts a picture into ComfyUI's input folder, from the browser (the tavern's proxy cannot carry a file). Without
 * ComfyUI's cross-origin setting the answer cannot be read, but a ComfyUI opened to the network still takes the file.
 */
export async function comfyUpload({fetch = globalThis.fetch, url, blob, name, signal}) {
  const endpoint = comfyUrl(url) + '/upload/image', form = () => { const f = new FormData(); f.append('image', blob, name); f.append('overwrite', 'true'); return f; };
  let response;
  try { response = await fetch(endpoint, {method: 'POST', body: form(), credentials: 'omit', signal}); }
  catch (error) {
    if (signal?.aborted) throw error;
    try { await fetch(endpoint, {method: 'POST', body: form(), mode: 'no-cors', credentials: 'omit', signal}); return name; }
    catch { throw Error('这台设备传不到 ComfyUI：可以把图放进 ComfyUI 的 input 文件夹，再选文件名'); }
  }
  if (!response.ok) throw Error(`ComfyUI 没收下这张图（HTTP ${response.status}）：可以把图放进 ComfyUI 的 input 文件夹，再选文件名`);
  const saved = await response.json().catch(() => ({}));
  return saved.name ? (saved.subfolder ? saved.subfolder + '/' : '') + saved.name : name;
}
/** The workflows saved in the tavern (its image generation settings): names, and one's text. */
export async function tavernWorkflows({fetch = globalThis.fetch, headers = {}}) {
  const r = await tavern(fetch, headers, 'workflows', {});
  if (!r.ok) throw Error('读不到酒馆里的工作流');
  const list = await r.json().catch(() => []);
  return (Array.isArray(list) ? list : []).map(String);
}
export async function tavernWorkflow({fetch = globalThis.fetch, headers = {}, name}) {
  const r = await tavern(fetch, headers, 'workflow', {file_name: name});
  if (!r.ok) throw Error('读不到这个工作流');
  const text = await r.json();
  return typeof text === 'string' ? text : JSON.stringify(text);
}
