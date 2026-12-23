// 来电 (voice calls) without DOM or network: call options, the request for each turn of a call, and the reply parser.
//
// A call is spoken: every line the contact says is written in the voice format of the active voice preset (the same
// tags as story dialogue), so it can be read aloud with the contact's own voice. Rules come from the chat preset, the
// ones used in 电话. The finished call is kept in the private chat as one message of kind 'call'.
import {callClock, callSummary} from './call-summary.js';
import {promptText, promptOn, fillSlots} from './prompt-rules.js';
import {parseDialogue} from './protocol.js';
import {exactBackground, messageLine, knowsRule, clockText, lastTheirs, TIME_SYNC_MODES} from './chat.js';
import {formatStoryLine, formatChatTranscript, promptStamp} from './prompt-time.js';
import {languageName} from './languages.js';
export {callClock, callSummary};

// perTurn: lines kept from one answer (each is read aloud one after another); a talkative contact may say a lot.
export const CALL_LIMITS = Object.freeze({lines: 80, perTurn: 10, ring: [15, 60], history: 12});

/** auto: characters call on their own every `every` story replies, at most `dailyMax` a day; ring: seconds before a missed call;
 *  effect: a call sounds like a phone (the voice through a receiver's narrow band); off, it is the voice as made. */
export function defaultCalls() {
  return {auto: false, every: 12, dailyMax: 1, ring: 30, effect: true};
}
const count = (value, min, max, fallback) => { const n = Math.round(Number(value)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
export function normalizeCalls(value) {
  const base = defaultCalls();
  if (!value || typeof value !== 'object') return base;
  return {auto: value.auto === true, every: count(value.every, 1, 100, base.every), dailyMax: count(value.dailyMax, 1, 10, base.dailyMax), ring: count(value.ring, ...CALL_LIMITS.ring, base.ring), effect: value.effect !== false};
}

const fill = fillSlots;
const who = (from, user) => from === 'me' ? user : from;

/** How the call reads in a transcript (the prompt of the next turn, or the chat history). */
export function callTranscript(lines, user, {timeMode = 'off', storyTime = ''} = {}) {
  const out = [];
  let lastStory = '';
  for (const l of lines || []) {
    const text = `${who(l.from, user)}：${l.translation || l.text}`;
    if (timeMode === 'real') {
      const stamp = promptStamp(l, 'real');
      out.push(stamp ? `${stamp} ${text}` : text);
    } else if (timeMode === 'story') {
      const stamp = promptStamp({storyTime: l.storyTime || storyTime}, 'story');
      if (stamp && stamp !== lastStory) { out.push(`${stamp} ${text}`); lastStory = stamp; }
      else out.push(text);
    } else {
      out.push(text);
    }
  }
  return out.join('\n');
}

/**
 * The request for one turn of a call.
 * mode: 'incoming' (the contact called and the user just answered), 'outgoing' (the user called and the contact just
 * picked up), 'reply' (the user said something), 'voicemail' (the user did not answer; the contact leaves a message).
 * contact: {name, persona, card, voice, language}; voiceRules: how this contact's lines are read (engine tags).
 */
export function buildCallRequest({prompts = {}, preset, mode, contact, lines = [], history = [], story = [], recentAfterChat = [], exact = [], exactActive = false, journal = '', user = '我', userPersona = '', voiceFormat, voiceRules = '', reason = '', lore = '', memory = '', earlier = '', time = Date.now(), timeMode = null, storyTime = ''}) {
  if (exactActive || exact.length) { story = []; earlier = ''; }
  const effectiveTimeMode = TIME_SYNC_MODES.includes(timeMode) ? timeMode : (promptOn(prompts, 'now') ? 'real' : 'off');
  const name = contact.name, voiced = !!contact.voice && !!voiceFormat;
  const spoken = languageName(contact.language || 'zh');
  const values = {'用户': user, '对象': name, '语音格式': voiceFormat || '', '可发语音': voiced ? `${name}（${spoken}）` : '（只说中文）'};
  const rules = preset.entries.filter(e => e.enabled && e.text.trim() && e.use.includes('call')).map(e => fill(e.text, values));
  const now = {'来电': mode === 'incoming', '去电': mode === 'outgoing', '通话中': mode === 'reply', '留言': mode === 'voicemail'};
  const historyText = formatChatTranscript(history, user, effectiveTimeMode, messageLine);
  const systemBase = promptText(prompts, 'call', 'system', {...now, '预设规则': rules.join('\n\n'), '用户': user, '角色': name,
    '角色资料': (contact.persona || contact.card || '').trim() || '（没有资料，按剧情里的表现来）',
    '世界书': lore.trim(), '用户设定': userPersona.trim(), '更早的剧情': earlier.trim(), '最近的剧情': story.map(s => formatStoryLine(s, effectiveTimeMode)).filter(Boolean).join('\n'),
    '记忆': memory.trim(), '知情范围': story.length || earlier.trim() || exact.length ? knowsRule([name], user, {prompts}) : '',
    '聊天记录': historyText, '原因': reason,
    '最多': CALL_LIMITS.perTurn - 1, '语音': voiced, '语音格式': voiceFormat, '语言': spoken, '不是中文': spoken !== '中文',
    '朗读规则': voiced && voiceRules ? voiceRules : ''});
  const system = [systemBase, String(journal || '').trim()].filter(Boolean).join('\n\n');
  const turn = promptText(prompts, 'call', 'turn', {...now, '用户': user, '角色': name, '用户刚说': lines.at(-1)?.from === 'me'});
  const postChatLines = Array.isArray(recentAfterChat) && recentAfterChat.length
    ? recentAfterChat.map(s => formatStoryLine(s, effectiveTimeMode, 700)).filter(Boolean).join('\n').slice(-1800)
    : '';
  const postChatStory = postChatLines
    ? `【上面手机记录之后的最新正文进展】\n（时间线提示：上面的手机聊天或通话记录发生在更早之前；在那之后，正文剧情已经推进到了下面这一幕。这通电话接在最新正文之后，请以最新正文里两人的处境、地点和刚发生的事为准自然承接，不要忘记正文刚发生的事，也不要停留在更早的旧手机聊天里。）\n${postChatLines}\n\n`
    : '';
  const said = lines.length ? `【通话内容】\n${callTranscript(lines, user, {timeMode: effectiveTimeMode, storyTime})}\n\n` : '';
  // 现实时间, when turned on (core/chat.js clockText): since the contact's last message in the chat.
  const clock = effectiveTimeMode === 'real' ? clockText(prompts, {now: time, last: lastTheirs(history)}) : '';
  const storyClock = effectiveTimeMode === 'story' && String(storyTime || '').trim() ? `【当前剧情时间】${String(storyTime).trim()}` : '';
  const timeHead = clock ? clock + '\n\n' : (storyClock ? storyClock + '\n\n' : '');
  return [...exactBackground(exact), {role: 'system', content: system}, {role: 'user', content: timeHead + postChatStory + said + turn}];
}

const HANGUP = /^\s*[[【(（]\s*(挂断|挂电话|挂了|结束通话)\s*[\]】)）]\s*$/;
/**
 * The contact's lines from the model's reply: [{text, translation, emotion}] (text is what is read aloud; translation
 * is what the user reads) and whether the contact hangs up. Lines with the voice tag keep the original language.
 */
export function parseCallReply(reply, {name, user = '我', voiceFormat, voiced = false}) {
  const rawReply = String(reply ?? '').trim();
  // A gateway can return an error document with a successful HTTP status.
  if (/^(?:<!doctype html|<html[\s>])/i.test(rawReply))throw Error('通话接口返回了网页，未收到台词');
  if(rawReply.startsWith('{')){
    let packet;
    try { packet=JSON.parse(rawReply); } catch { /* ordinary speech may contain braces */ }
    if(packet?.error || Array.isArray(packet?.choices))throw Error('通话接口返回了未解析的响应，未收到台词');
  }
  const body = rawReply.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/<think(?:ing)?>[\s\S]*$/i, '').replace(/```[a-z]*\n?|```/g, '');
  const out = [];
  let hangup = false;
  for (let raw of body.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    if (HANGUP.test(raw) || /[[【(（]\s*(挂断|挂电话|挂了|结束通话)\s*[\]】)）]/.test(raw)) { hangup = true; raw = raw.replace(/[[【(（]\s*(挂断|挂电话|挂了|结束通话)\s*[\]】)）]/g, ''); if (!raw.trim()) continue; }
    const named = raw.match(/^\s*(?:\*\*)?([^:：\n]{1,40}?)(?:\*\*)?\s*[:：]\s*(.*)$/);
    let content = raw;
    if (named && named[1].trim() === name) content = named[2];
    else if (named && [user, '我', '旁白'].includes(named[1].trim())) continue; // the user's line, written by mistake
    const voice = voiceFormat ? parseDialogue(content, voiceFormat)[0] : null;
    if (voice) {
      const translation = voice.translation.trim(), text = voice.text.trim();
      if (voiced && text) out.push({text, translation: translation || text, emotion: voice.emotion || 'calm'});
      else if (translation || text) out.push({text: translation || text, translation: translation || text, emotion: voice.emotion || 'calm'});
    } else {
      const plain = content.replace(/<[^>]+>/g, '').trim().replace(/^[「“"『](.*)[」”"』]$/s, '$1').trim();
      if (plain) out.push({text: plain.slice(0, 600), translation: plain.slice(0, 600), emotion: 'calm'});
    }
    if (out.length >= CALL_LIMITS.perTurn) break;
  }
  return {lines: out, hangup};
}

