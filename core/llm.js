import {redactSecrets} from './secrets.js';
import {withTimeout} from './request-timeout.js';
// 文字模型: which model writes the phone's text (chat replies, 朋友圈, calls, picture plans). 'tavern' uses the model the
// tavern is connected to (generateRaw), as before; 'custom' calls an OpenAI-compatible Chat Completions API directly
// from the browser with its own address, key and model. The story itself always stays on the tavern's model.
// Several custom connections can be kept as presets (address, model, temperature, length), one of them in use.
// Each preset's key lives with the other keys (core/keys.js, engine 'llm', one line per preset) and never appears in
// settings, requests shown to the user, or error messages.
import {proxyAddress, noTavernProxy, unauthorizedBack} from './proxy-url.js';
import {ARK_HOST_RE, ARK_CODING_RE, getArkModelCatalog, getRecentModels, mergeModelCandidates} from './llm-catalog.js';
import {normalizeExtraParams, parseExtraParams, applyExtraBody, removeBodyKey} from './extra-params.js';

// idle: a streamed answer may go this long without sending anything (thinking counts as sending); whole: the longest
// any request may take; timeout: an answer that is not streamed (it says nothing until it is done). Longer since 0.9.27
// (a model asked to write out its thoughts, not streamed, took more than 5 minutes): only a request the API has taken
// and is still working on waits this long; one it refuses or cannot reach fails at once, and a chat can be stopped.
export const TEXT_LIMITS = Object.freeze({maxTokens: [64, 128000], temperature: [0, 2], idle: 180000, whole: 900000, timeout: 600000});

export function defaultTextPreset(id = 'default', name = '自定义接口') {
  return {id, name, url: '', model: '', temperature: 0.9, maxTokens: 1200, thinking: 'auto', stream: true};
}
export function defaultText() {
  return {source: 'tavern', active: 'default', presets: [defaultTextPreset()]};
}
export const TEXT_PRESET_ID = /^[\w-]{1,64}$/;
const count = (value, [min, max], fallback, round = true) => { const n = round ? Math.round(Number(value)) : Number(value); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
const profileId = value => String(value || '').trim().slice(0, 120);
function normalizePreset(value, index) {
  const base = defaultTextPreset();
  const profile = profileId(value?.profile);
  const proxy = !profile && value?.proxy === true;
  const extraParams = normalizeExtraParams(value?.extraParams);
  return {id: TEXT_PRESET_ID.test(String(value?.id || '')) ? String(value.id) : crypto.randomUUID(), name: String(value?.name || '').trim().slice(0, 40) || '接口 ' + (index + 1),
    url: String(value?.url || '').trim().slice(0, 500), model: String(value?.model || '').trim().slice(0, 200),
    temperature: Math.round(count(value?.temperature, TEXT_LIMITS.temperature, base.temperature, false) * 100) / 100, maxTokens: count(value?.maxTokens, TEXT_LIMITS.maxTokens, base.maxTokens),
    thinking: value?.thinking === 'off' ? 'off' : 'auto',
    // 流式: on unless turned off (some providers, Gemini behind some relays, cut a streamed answer short).
    stream: value?.stream !== false,
    ...(proxy ? {proxy: true} : {}),
    ...(profile ? {profile} : {}),
    ...(Object.keys(extraParams).length ? {extraParams} : {})};
}
export function normalizeText(value) {
  const base = defaultText();
  if (!value || typeof value !== 'object') return base;
  // Before presets there was one custom connection: it becomes the first preset, and its saved key goes with it ('default').
  const list = Array.isArray(value.presets) && value.presets.length ? value.presets : [{...value, id: 'default', name: '自定义接口'}];
  const presets = [];
  for (const [i, p] of list.slice(0, 30).entries()) { const preset = normalizePreset(p, i); if (presets.some(x => x.id === preset.id)) preset.id = crypto.randomUUID(); presets.push(preset); }
  return {source: value.source === 'custom' ? 'custom' : 'tavern', active: presets.some(p => p.id === value.active) ? value.active : presets[0].id, presets};
}
/** The connection in use: the source plus the active preset's address, model, temperature and length. */
export function activeText(value) {
  const text = normalizeText(value);
  return {source: text.source, ...text.presets.find(p => p.id === text.active)};
}

/** The API base: what the user typed without a trailing slash or a pasted /chat/completions or /models. */
export function apiBase(url, proxy = false) {
  let base = String(url || '').trim().replace(/\/+$/, '');
  base = base.replace(/\/(chat\/completions|completions|models)$/i, '');
  if (proxyAddress(base)) return base;
  if (!/^https?:\/\/[^\s/]+/i.test(base)) throw Error('请填写接口地址，例如 https://api.openai.com/v1');
  let parsed;
  try { parsed = new URL(base); } catch { throw Error('请填写有效的接口地址，例如 https://api.openai.com/v1'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw Error('接口地址格式不安全（不能包含 user@host 凭据段），请填写完整的 http:// 或 https:// 地址');
  }
  if (!proxy) return base;
  return proxyAddress('/proxy/' + base);
}

/** The messages to send: prompts are message lists already; a plain string becomes one user message. */
export function asMessages(prompt) {
  if (Array.isArray(prompt)) return prompt.filter(m => m && (typeof m.content === 'string' || Array.isArray(m.content))).map(m => ({role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'user', content: typeof m.content === 'string' ? m.content : m.content.filter(p => p?.type === 'text' && typeof p.text === 'string' || p?.type === 'image_url' && typeof p.image_url?.url === 'string').map(p => p.type === 'text' ? {type: 'text', text: p.text} : {type: 'image_url', image_url: {url: p.image_url.url}})}));
  return [{role: 'user', content: String(prompt ?? '')}];
}

// Manual image-prompt writing only: some tavern wrappers may stringify message
// arrays. Use generateRaw's string + systemPrompt form at this boundary while
// leaving the custom API's structured messages and all other features intact.
export function tavernTextRequest(request){
  const {plainText,...out}=request;
  if(!plainText||!Array.isArray(out.prompt))return out;
  const messages=asMessages(out.prompt).map(m=>{
    if(Array.isArray(m.content)&&m.content.some(p=>p.type!=='text'))throw Error('绘图提示词请求中包含非文字内容');
    return {...m,content:typeof m.content==='string'?m.content:m.content.map(p=>p.text).join('\n')};
  });
  const system=[out.systemPrompt,...messages.filter(m=>m.role==='system').map(m=>m.content)].filter(Boolean).join('\n\n');
  const body=messages.filter(m=>m.role!=='system');
  return {...out,systemPrompt:system,prompt:body.length===1&&body[0].role==='user'?body[0].content:body.map(m=>`[${m.role}]\n${m.content}`).join('\n\n')};
}

/**
 * How long an answer may be: what the task needs at least (responseLength, worked out from its size), or the user's own
 * 最长回复 when that is more. The user's number is a ceiling they chose, so a task never cuts below it.
 */
export const answerRoom = (asked, own) => Math.max(Number(asked) || 0, Number(own) || 0) || undefined;

export function chatBody(text, prompt, responseLength) {
  if (!text.model) throw Error('请先在「引擎 → 文字模型」里填写模型名');
  // 关掉思考: the switches the providers that think by default read (硅基流动 and 通义: enable_thinking; 智谱, 火山方舟: thinking).
  const quiet = text.thinking === 'off' ? {enable_thinking: false, thinking: {type: 'disabled'}} : {};
  return {model: text.model, messages: asMessages(prompt), temperature: text.temperature, max_tokens: answerRoom(responseLength, text.maxTokens), ...quiet, stream: false};
}

/** The reply text of a Chat Completions answer (reasoning kept apart by the provider is left out). */
export function replyText(json) {
  const choice = json?.choices?.[0];
  const content = choice?.message?.content ?? choice?.delta?.content ?? choice?.text;
  if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : !part?.thought && typeof part?.text === 'string' && (!part?.type || /^(text|output_text)$/.test(part.type)) ? part.text : '').join('');
  if (typeof content === 'string') return content;
  throw Error('接口返回的内容里没有回复文字');
}

/** The text in one streamed chunk, whatever the provider's shape: OpenAI-style deltas, Claude's content deltas, Gemini's
 *  candidate parts. Reasoning sent apart (reasoning_content, Gemini thoughts) is left out. */
export function chunkText(json) {
  const choice = json?.choices?.[0];
  if (choice) {
    const part = choice.delta?.content ?? choice.message?.content ?? choice.text;
    if (Array.isArray(part)) return part.map(p => typeof p === 'string' ? p : p?.text || '').join('');
    return typeof part === 'string' ? part : '';
  }
  if (json?.type === 'content_block_delta') return typeof json.delta?.text === 'string' ? json.delta.text : '';
  const parts = json?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) return parts.filter(p => !p?.thought).map(p => p?.text || '').join('');
  return '';
}
/**
 * Reads a streamed answer (server-sent events) to the end and returns the whole text. Some relays ("假流式" channels)
 * only answer a streamed request: asked without streaming they send back an empty message.
 */
export async function streamText(response, info = {}) {
  const reader = response.body?.getReader?.();
  const decoder = new TextDecoder();
  // raw: the whole body while no event has come, so an answer that is not a stream at all (plain JSON) can still be read.
  let buffer = '', text = '', raw = '', events = false;
  const take = block => {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('');
    if (data) events = true; else if (!events && raw.length < 4_000_000) raw += block + '\n\n';
    if (!data || data === '[DONE]') return;
    let json; try { json = JSON.parse(data); } catch { return; }
    const message = json?.error?.message || (typeof json?.error === 'string' ? json.error : '');
    if (message) throw Error(redactSecrets(message, [info.key]).slice(0, 300));
    info.alive?.();
    const choice = json?.choices?.[0];
    if (choice?.delta?.reasoning_content || choice?.delta?.reasoning || json?.candidates?.[0]?.content?.parts?.some?.(p => p?.thought)) info.thought = true;
    // why the answer ended (length: the model's 最长回复 cut it off), as each kind of API says it
    if (choice?.finish_reason) info.finish = choice.finish_reason;
    else if (json?.type === 'message_delta' && json.delta?.stop_reason) info.finish = json.delta.stop_reason;
    else if (json?.candidates?.[0]?.finishReason) info.finish = json.candidates[0].finishReason;
    info.onChunk?.(json);
    text += info.chunkText ? info.chunkText(json) : chunkText(json);
    info.onProgress?.(text);
  };
  const end = () => { info.raw = events ? '' : raw.trim(); return text; };
  if (!reader) { for (const block of (await response.text()).split(/\r?\n\r?\n/)) take(block); return end(); }
  for (;;) {
    const {done, value} = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), {stream: !done});
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = done ? '' : blocks.pop();
    for (const block of blocks) take(block);
    if (done) { if (buffer) take(buffer); return end(); }
  }
}

/** A readable reason for a failed request. The key is never part of it. */
export function failure(status, body, key = '') {
  const rawText = typeof body === 'string' ? body : JSON.stringify(body);
  if (/CORS proxy is disabled/i.test(rawText)) return Error('酒馆的跨域代理未开启：在 config.yaml 里把 enableCorsProxy 改成 true，然后重启酒馆');
  if (status === 401 && /basicAuthUser|config\.yaml/i.test(rawText)) return Error('文字模型：酒馆开启了账号密码登录（Basic Auth），不能把 API 密钥放进 /proxy/ 请求头；请把连接方式改为「经酒馆后端转发」或「使用酒馆连接配置」，不要手填 /proxy/ 地址');
  let detail = '';
  try { const json = typeof body === 'string' ? JSON.parse(body) : body; detail = json?.error?.message || json?.message || json?.detail || ''; } catch { detail = String(body || ''); }
  detail = redactSecrets(detail, [key]).slice(0, 300);
  const reason = {401: '密钥无效或已过期', 403: '这个密钥没有权限', 404: '地址或模型名不对', 408: '接口超时了', 413: '请求内容太长', 429: '请求太频繁或额度用完了', 500: '接口服务出错了', 502: '接口服务暂时不可用', 503: '接口服务暂时不可用'}[status] || `接口返回错误 ${status}`;
  return Error(`文字模型：${reason}${detail ? '（' + detail + '）' : ''}`);
}

/**
 * Calls the custom API. fetch is passed in (tests). A network error in a browser is usually the API refusing web
 * pages (CORS) or a wrong address; the message says so.
 */
const minutes = ms => Math.round(ms / 60000);
/** Why a request was given up for time: silent too long while streaming, not done without streaming, or too long in all. */
const tooSlow = (stream, all) => Error(all ? `文字模型：这次请求超过 ${minutes(TEXT_LIMITS.whole)} 分钟了，停下了`
  : stream ? `文字模型：等太久了，接口 ${minutes(TEXT_LIMITS.idle)} 分钟没有再发来任何内容`
  : `文字模型：等太久了，等了 ${minutes(TEXT_LIMITS.timeout)} 分钟接口还没写完。不用流式时要等全部写完才有回答：模型想得久、写得长的话，把这个接口改成「流式」`);
/** An answer that is empty because the model spent the whole length thinking (or only thought): say so, do not ask again. */
const thoughtOnly = finish => Error(finish === 'length'
  ? '文字模型：模型把能写的长度都用在思考上了，没写出回复。把这个接口的「最长回复」调大，或者打开「关掉思考」'
  : '文字模型：模型只写了思考，没写回复。可以再试一次，或者打开「关掉思考」');
/**
 * Calls the custom API. fetch is passed in (tests). The answer is streamed: a model that thinks for minutes (or writes a
 * long 查手机) is not cut off as long as something keeps coming; it is only given up after TEXT_LIMITS.idle of silence.
 * An API that does not stream answers with plain JSON, which is read as it is. An empty streamed answer is asked once
 * more without streaming (some channels only answer that way); one that is empty because the model only thought is not
 * asked again (it would be paid twice). A network error in a browser is usually the API refusing web pages (CORS) or a
 * wrong address; the message says so.
 */
// 火山方舟 (checked 2026-10-06): no list of models (the browser's check for /models gets 404, so it cannot even ask),
// and its error answers (a wrong key or model) carry no CORS header, so the browser cannot read them either: both look
// like "cannot connect". Chatting itself is allowed from web pages.
const ARK = ARK_HOST_RE;
const ARK_CODING = ARK_CODING_RE;
const ARK_MODEL = '火山方舟没有模型列表：在「模型」里直接填推理接入点 ID（ep- 开头）或模型名（比如 doubao-seed-1-6-250615），在火山方舟控制台的「在线推理」或「开通管理」里能看到';
const ARK_CODING_MODEL = '火山方舟 Coding Plan 没有公开模型列表：请在「模型」里直接填套餐支持的模型名（如 ark-code-latest、doubao-seed-2.0-code 等，以火山方舟控制台为准），使用 Coding Plan 专属 API Key，连接方式建议选「经酒馆后端转发」或「使用酒馆连接配置」';
const TAVERN_CHAT_URL = '/api/backends/chat-completions/generate';
const TAVERN_MODELS_URL = '/api/backends/chat-completions/status';
function tavernCustomFields(base, key, extraHeaders = {}) {
  return {
    chat_completion_source: 'custom',
    custom_url: base,
    custom_include_headers: JSON.stringify({Authorization: key ? 'Bearer ' + key : '', ...extraHeaders}),
  };
}
export async function customRequest({text, key, prompt, responseLength, fetch: send = globalThis.fetch, signal, details = false, onProgress}) {
  const explicitProxy = !!proxyAddress(text.url);
  const viaTavern = text.proxy === true && !explicitProxy;
  const base = apiBase(text.url, false), viaProxy = explicitProxy, body = chatBody(text, prompt, responseLength);
  const extra = parseExtraParams(text.extraParams);
  const meta = {requestedModel: text.model};
  const finish = answer => details ? {text: answer, meta} : answer;
  const checkProxyHtml = raw => {
    if ((viaProxy || viaTavern) && noTavernProxy(raw)) throw Error('文字模型：当前酒馆没有代理转发功能（例如 TauriTavern），请改回「浏览器直连」');
  };
  const post = async stream => {
    const idle = new AbortController();
    let timer = 0;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), stream ? TEXT_LIMITS.idle : TEXT_LIMITS.timeout); };
    const whole = AbortSignal.timeout ? AbortSignal.timeout(TEXT_LIMITS.whole) : null;
    const signals = [idle.signal, whole, signal].filter(Boolean);
    alive();
    // Stopped by the user: said as such, not as too slow.
    const late = () => signal?.aborted ? Object.assign(Error('已停止'), {name: 'AbortError'}) : tooSlow(stream, !!whole?.aborted);
    let response;
    const endpoint = viaTavern ? TAVERN_CHAT_URL : base + '/chat/completions';
    let payload;
    if (viaTavern) {
      const {enable_thinking, thinking, ...stdBody} = body;
      const mergedInclude = {...(enable_thinking === false || thinking ? {enable_thinking, thinking} : {}), ...extra.includeBody};
      for (const k of extra.excludeBody) {
        removeBodyKey(stdBody, k);
        removeBodyKey(mergedInclude, k);
      }
      payload = {
        ...tavernCustomFields(base, key, extra.includeHeaders),
        ...stdBody,
        stream,
        ...(Object.keys(mergedInclude).length ? {custom_include_body: JSON.stringify(mergedInclude)} : {}),
        ...(extra.excludeBody.length ? {custom_exclude_body: JSON.stringify(extra.excludeBody)} : {}),
      };
    } else {
      payload = applyExtraBody({...body, stream}, extra);
    }
    const headers = viaTavern
      ? {'Content-Type': 'application/json'}
      : {'Content-Type': 'application/json', ...(key ? {Authorization: 'Bearer ' + key} : {}), ...extra.includeHeaders};
    try {
      response = await send(endpoint, {method: 'POST', headers, body: JSON.stringify(payload),
        signal: signals.length > 1 && AbortSignal.any ? AbortSignal.any(signals) : idle.signal});
      if (viaProxy) response = unauthorizedBack(response);
    } catch (error) {
      clearTimeout(timer);
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw late();
      if (viaTavern) throw Error('文字模型：经酒馆后端转发连不上这个接口。请确认酒馆正在运行且接口地址无误');
      if (viaProxy) throw Error('文字模型：经酒馆代理连不上这个接口。请确认酒馆正在运行、接口地址无误，且 config.yaml 里已开启 enableCorsProxy: true');
      if (ARK_CODING.test(base)) throw Error('文字模型：浏览器无法直连火山方舟 Coding Plan（跨域或请求头受限）。请把连接方式改为「经酒馆后端转发」或「使用酒馆连接配置」，并确认使用的是 Coding Plan 专属地址（https://ark.cn-beijing.volces.com/api/coding/v3）与专属密钥');
      if (ARK.test(base)) throw Error('文字模型：火山方舟没有回答。它在密钥不对、模型名不对、没开通这个模型时返回的错误浏览器读不到，看起来就像连不上：请检查密钥，以及「模型」填的是不是推理接入点 ID（ep- 开头）或开通了的模型名');
      throw Error('文字模型：连不上这个接口。可能是地址写错了，或者这个接口不允许网页直接访问（CORS），可以试试切换为「经酒馆后端转发」');
    }
    /** Reads the answer while the timer keeps watch; clears it whatever happens. */
    const read = async work => {
      try { alive(); return await work(alive); }
      catch (error) { if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw late(); throw error; }
      finally { clearTimeout(timer); }
    };
    return {response, read};
  };
  /** A plain JSON answer: its text, or why there is none ('' when it is simply empty). */
  const fromJson = raw => {
    checkProxyHtml(raw);
    let json;
    try { json = JSON.parse(raw); } catch { throw Error('文字模型：接口返回的不是 JSON，地址可能填错了'); }
    // SillyTavern's /api/backends/chat-completions/generate returns HTTP 200 with { error } when upstream fails.
    if (json?.error) {
      const code = Number(json.error?.code || json.error?.status);
      if (code >= 400 && code < 600) throw failure(code, json, key);
      const msg = redactSecrets(String(json.error?.message || (typeof json.error === 'string' ? json.error : '') || '服务商返回错误'), [key]).slice(0, 300);
      throw Error(`文字模型：${msg}`);
    }
    if (details) responseMetadata(json, meta);
    let reply = '';
    try { reply = replyText(json); } catch { /* no text */ }
    const choice = json?.choices?.[0];
    if (choice?.finish_reason) meta.finish = choice.finish_reason;
    if (reply.trim()) return reply;
    if (choice?.message?.reasoning_content || choice?.message?.reasoning) throw thoughtOnly(choice.finish_reason);
    return '';
  };
  // 不用流式: asked the ordinary way at once.
  const first = text.stream === false ? null : await post(true);
  if (!first) { /* below */ }
  else if (!first.response.ok) {
    const raw = await first.read(() => first.response.text());
    checkProxyHtml(raw);
    if (viaTavern && first.response.status === 404 && !/model/i.test(raw)) throw Error('文字模型：当前酒馆没有后端转发接口（/api/backends/chat-completions/generate），请更新酒馆或改用「浏览器直连」');
    // An API that refuses streaming: asked the ordinary way.
    if (!(first.response.status === 400 || first.response.status === 422) || !/stream/i.test(raw)) throw failure(first.response.status, raw, key);
  } else if (/json/i.test(first.response.headers?.get?.('content-type') || '')) {
    // Streaming not supported but not refused either: an ordinary answer came back.
    const reply = fromJson(await first.read(() => first.response.text()));
    if (reply) return finish(reply);
  } else {
    const info = details ? {onChunk: json => responseMetadata(json, meta), onProgress: content => onProgress?.(content, meta)} : {};
    const reply = await first.read(alive => streamText(first.response, Object.assign(info, {alive, key})));
    if (info.finish) meta.finish = info.finish;
    if (reply.trim()) return finish(reply);
    if (info.thought) throw thoughtOnly(info.finish);
    // Not a stream after all: an ordinary answer that did not say so.
    if (info.raw) { const plain = fromJson(info.raw); if (plain) return finish(plain); }
  }
  // Nothing yet: once more without streaming.
  const second = await post(false);
  const raw = await second.read(() => second.response.text());
  checkProxyHtml(raw);
  if (viaTavern && second.response.status === 404 && !/model/i.test(raw)) throw Error('文字模型：当前酒馆没有后端转发接口（/api/backends/chat-completions/generate），请更新酒馆或改用「浏览器直连」');
  if (!second.response.ok) throw failure(second.response.status, raw, key);
  const reply = fromJson(raw);
  if (!reply) throw Error('文字模型：接口没有返回内容（流式请求和普通请求都试过了）');
  return finish(reply);
}

/**
 * Calls a saved SillyTavern Connection Manager profile on the tavern backend, leaving the main story model untouched.
 */
export async function tavernProfileRequest({context, text, prompt, responseLength, signal, details = false, onProgress, onRequest}) {
  const svc = context?.ConnectionManagerRequestService;
  if (!svc?.sendRequest) throw Error('文字模型：当前酒馆版本不支持连接配置（Connection Manager），请更新酒馆或改用「填写接口地址」');
  const id = profileId(text?.profile);
  if (!id) throw Error('请先在「引擎 → 文字模型」里选择一个酒馆连接配置');
  let profile = null;
  try { profile = svc.getProfile?.(id) || svc.getSupportedProfiles?.()?.find(p => p.id === id) || null; } catch { profile = null; }
  if (!profile) throw Error('文字模型：找不到所选的酒馆连接配置，可能已在酒馆里删除，请到「引擎 → 文字模型」重新选择');
  const messages = asMessages(prompt);
  const maxTokens = answerRoom(responseLength, text.maxTokens) || 1200;
  const quiet = text.thinking === 'off' ? {enable_thinking: false, thinking: {type: 'disabled'}} : {};
  const override = {temperature: text.temperature, max_tokens: maxTokens, ...quiet};
  const meta = {requestedModel: profile.model || text.model || profile.name || id};
  const finish = answer => details ? {text: answer, meta} : answer;
  const unwrap = error => {
    if (signal?.aborted || error?.name === 'AbortError' || error?.cause?.name === 'AbortError') return Object.assign(Error('已停止'), {name: 'AbortError'});
    const cause = error?.cause?.message || error?.message || String(error || '请求失败');
    return Error('文字模型（酒馆连接配置）：' + cause.slice(0, 300));
  };
  let promptArg = messages;
  try {
    const apiMap = context.CONNECT_API_MAP?.[profile.api];
    if (apiMap?.selected === 'textgenerationwebui' && typeof svc.constructPrompt === 'function') {
      promptArg = svc.constructPrompt(messages, id);
    }
  } catch { /* fall back to message array */ }
  const ask = async stream => {
    onRequest?.({profile:id, prompt:promptArg, maxTokens, stream});
    const res = await svc.sendRequest(id, promptArg, maxTokens, {stream, signal, extractData: true, includePreset: false, includeInstruct: true}, override);
    if (typeof res === 'function') {
      let content = '', thought = false;
      for await (const chunk of res()) {
        if (signal?.aborted) throw Object.assign(Error('已停止'), {name: 'AbortError'});
        if (typeof chunk?.text === 'string') content = chunk.text;
        const reasoning = chunk?.state?.reasoning || chunk?.reasoning || '';
        if (typeof reasoning === 'string' && reasoning) { thought = true; meta.reasoning = reasoning.slice(0, 100000); }
        onProgress?.(content, meta);
      }
      return {content, thought};
    }
    if (details) responseMetadata(res, meta);
    const content = typeof res === 'string' ? res : typeof res?.content === 'string' ? res.content : Array.isArray(res?.content) ? replyText({choices:[{message:res}]}) : '';
    const reasoning = typeof res?.reasoning === 'string' ? res.reasoning : '';
    if (reasoning) meta.reasoning = reasoning.slice(0, 100000);
    return {content, thought: !!reasoning};
  };
  try {
    if (text.stream !== false) {
      const first = await ask(true);
      if (first.content.trim()) return finish(first.content);
      if (first.thought) throw thoughtOnly(meta.finish);
    }
    const second = await ask(false);
    if (second.content.trim()) return finish(second.content);
    if (second.thought) throw thoughtOnly(meta.finish);
    throw Error('文字模型（酒馆连接配置）：模型没有返回内容');
  } catch (error) {
    if (/^文字模型|^已停止/.test(error?.message || '')) throw error;
    throw unwrap(error);
  }
}

/** Heuristic for identifying Embedding models from an OpenAI-compatible model catalog without matching substrings like "tngtech". */
export function isLikelyEmbeddingModel(id) {
  const name = String(id || '').trim();
  if (!name || /rerank/i.test(name)) return false;
  return /(?:embed|embedding)/i.test(name)
    || /(?:^|[/:_.-])(?:bge|gte|m3e|text2vec|nomic|voyage|snowflake-arctic|jina|sentence-transformers|mpnet|minilm)(?:$|[/:_.-]|\d)/i.test(name)
    || /(?:^|[/:_.-])e5(?:$|[-_.])/i.test(name);
}

function extractModelRows(json) {
  return Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
}

function modelIdsFromRows(rows) {
  return [...new Set(rows.map(m => typeof m === 'string' ? m : m?.id || m?.name).filter(Boolean).map(String))];
}

/** OpenRouter and some relays list embedding models separately at GET /embeddings/models. Best-effort probe. */
async function probeEmbeddingModels({base, key, viaProxy, extraHeaders = {}, send}) {
  try {
    let response, raw;
    await withTimeout(async signal => {
      response = await send(base + '/embeddings/models', {signal, headers: {...(key ? {Authorization: 'Bearer ' + key} : {}), ...extraHeaders}});
      if (viaProxy) response = unauthorizedBack(response);
      raw = await response.text();
    }, 12000);
    if (!response.ok) return [];
    const json = JSON.parse(raw);
    return extractModelRows(json);
  } catch {
    return [];
  }
}

/** Model ids the API lists (GET /models, or POST /api/backends/chat-completions/status via tavern): for picking a model and checking the connection. Listing costs nothing. */
export async function listModels({text, key, onModels, onCatalog, fetch: send = globalThis.fetch, purpose = 'chat'}) {
  const explicitProxy = !!proxyAddress(text.url);
  const viaTavern = text.proxy === true && !explicitProxy;
  const base = apiBase(text.url, false), viaProxy = explicitProxy;
  const extraHeaders = (() => { try { return parseExtraParams(text.extraParams).includeHeaders; } catch { return {}; } })();
  const arkCatalog = getArkModelCatalog(base, purpose);
  const recent = getRecentModels(base, purpose);
  const fallbackCatalog = () => {
    if (!arkCatalog) return null;
    const merged = mergeModelCandidates(arkCatalog.models, recent);
    onCatalog?.(arkCatalog);
    return merged;
  };
  const finishEmbeddingRows = rows => {
    onModels?.(rows);
    onCatalog?.({source: 'live'});
    const ids = modelIdsFromRows(rows).sort();
    const likely = ids.filter(isLikelyEmbeddingModel);
    const others = ids.filter(id => !isLikelyEmbeddingModel(id));
    const ordered = [...likely, ...others].slice(0, 500);
    return mergeModelCandidates(ordered, recent).slice(0, 500);
  };
  let response, raw;
  const byHand = '这个接口读不出模型列表：在「模型」里直接填模型名就行（接口的文档或控制台里能找到）';
  try {
    await withTimeout(async signal => {
      if (viaTavern) {
        response = await send(TAVERN_MODELS_URL, {
          method: 'POST',
          signal,
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(tavernCustomFields(base, key, extraHeaders)),
        });
      } else {
        response = await send(base + '/models', {signal, headers: {...(key ? {Authorization: 'Bearer ' + key} : {}), ...extraHeaders}});
        if (viaProxy) response = unauthorizedBack(response);
      }
      raw = await response.text();
    }, 60000);
  } catch (error) {
    if (purpose === 'embedding' && !viaTavern) {
      const extra = await probeEmbeddingModels({base, key, viaProxy, extraHeaders, send});
      if (extra.length) return finishEmbeddingRows(extra);
    }
    if (['AbortError', 'TimeoutError'].includes(error?.name)) {
      const cat = fallbackCatalog();
      if (cat) return cat;
      throw Error('文字模型：读取模型列表等太久了，请稍后重试，或直接填写模型名');
    }
    const cat = fallbackCatalog();
    if (cat) return cat;
    if (viaTavern) throw Error('文字模型：经酒馆后端转发连不上这个接口。请确认酒馆正在运行且接口地址无误');
    if (viaProxy) throw Error('文字模型：经酒馆代理连不上这个接口。请确认酒馆正在运行、接口地址无误，且 config.yaml 里已开启 enableCorsProxy: true');
    throw Error('文字模型：连不上这个接口。可能是地址写错了，或者这个接口不允许网页直接访问（CORS），可以试试切换为「经酒馆后端转发」');
  }
  if ((viaProxy || viaTavern) && noTavernProxy(raw)) throw Error('文字模型：当前酒馆没有代理转发功能（例如 TauriTavern），请改回「浏览器直连」');
  if (!response.ok && /CORS proxy is disabled/i.test(raw)) throw failure(response.status, raw, key);
  if (viaTavern && response.status === 404) {
    const cat = fallbackCatalog();
    if (cat) return cat;
    throw Error('文字模型：当前酒馆没有后端转发接口，请改回「浏览器直连」或直接填写模型名');
  }
  if (response.status === 404 || response.status === 405) {
    if (purpose === 'embedding' && !viaTavern) {
      const extra = await probeEmbeddingModels({base, key, viaProxy, extraHeaders, send});
      if (extra.length) return finishEmbeddingRows(extra);
    }
    const cat = fallbackCatalog();
    if (cat) return cat;
    throw Error('文字模型：' + byHand);
  }
  if (!response.ok) {
    if (![401, 403].includes(response.status)) {
      const cat = fallbackCatalog();
      if (cat) return cat;
    }
    throw failure(response.status, raw, key);
  }
  let json;
  try { json = JSON.parse(raw); } catch {
    if (purpose === 'embedding' && !viaTavern) {
      const extra = await probeEmbeddingModels({base, key, viaProxy, extraHeaders, send});
      if (extra.length) return finishEmbeddingRows(extra);
    }
    const cat = fallbackCatalog();
    if (cat) return cat;
    throw Error('文字模型：' + byHand);
  }
  if (viaTavern && json?.error) {
    const cat = fallbackCatalog();
    if (cat) return cat;
    throw Error('文字模型：经酒馆转发读不到模型列表，请检查接口地址和密钥（也可以直接手填模型名）');
  }
  let list = extractModelRows(json);
  if (purpose === 'embedding' && !viaTavern) {
    const liveIds = modelIdsFromRows(list);
    if (!list.length || /openrouter\.ai/i.test(base) || !liveIds.some(isLikelyEmbeddingModel)) {
      const extra = await probeEmbeddingModels({base, key, viaProxy, extraHeaders, send});
      if (extra.length) list = [...extra, ...list];
    }
  }
  if (!list.length) {
    const cat = fallbackCatalog();
    if (cat) return cat;
    throw Error('文字模型：' + byHand);
  }
  if (purpose === 'embedding') return finishEmbeddingRows(list);
  onModels?.(list);
  onCatalog?.({source: 'live'});
  const live = modelIdsFromRows(list).sort().slice(0, 500);
  return mergeModelCandidates(live, recent).slice(0, 500);
}

/** Only explicit upstream metadata; a model's self-description is never used as identification. */
export function responseMetadata(json, meta = {}) {
  const model = json?.model || json?.message?.model || json?.modelVersion;
  if (typeof model === 'string') meta.reportedModel = model.slice(0, 200);
  if (typeof json?.provider === 'string') meta.provider = json.provider.slice(0, 200);
  const choice = json?.choices?.find(c => !c.index) || json?.choices?.[0];
  if (choice?.finish_reason) meta.finish = choice.finish_reason;
  const u = json?.usage;
  if (u) meta.tokens = {input:u.prompt_tokens ?? u.input_tokens ?? null, output:u.completion_tokens ?? u.output_tokens ?? null, reasoning:u.completion_tokens_details?.reasoning_tokens ?? u.reasoning_tokens ?? null};
  const delta = choice?.delta || choice?.message;
  const thought = delta?.reasoning_content || delta?.reasoning || json?.delta?.thinking ||
    json?.candidates?.[0]?.content?.parts?.filter(p => p.thought).map(p => p.text || '').join('') || '';
  if (typeof thought === 'string') meta.reasoning = ((meta.reasoning || '') + thought).slice(0, 100000);
  return meta;
}
