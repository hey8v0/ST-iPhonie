// Read-only host adapters shared by phone chat and Assistant. Dependencies are injectable in tests.
import {storyLines} from './core/moments.js';
import {plainStory} from './core/chat.js';
import {tavernAssistantPresets} from './assistant-presets.js';
import {worldInfoFor, loreOptions} from './host-lore.js';

export function createStoryRegex(load = () => import('/scripts/extensions/regex/engine.js')) {
  let pending;
  return async () => {
    pending ||= Promise.resolve().then(load).then(m => (text, {user, depth}) => m.getRegexedString(text,
      user ? m.regex_placement.USER_INPUT : m.regex_placement.AI_OUTPUT, {isPrompt: true, depth})).catch(() => text => text);
    return pending;
  };
}
export const storyRegex = createStoryRegex();
export async function readStoryLines(chat, preset, user, scope = {}, options = {}) {
  return storyLines(chat, preset, user, {...options, regex: await storyRegex(), scope});
}
const textOf = value => typeof value === 'string' ? value : Array.isArray(value)
  ? value.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n') : '';

const compactSnippet = value => String(value || '')
  .replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, '')
  .replace(/<[^>]+>/g, '')
  .replace(/^[^:：\n]{1,32}[：:]\s*/, '')
  .replace(/\s+/g, '')
  .trim();

export function createStoryExact({load = () => import('/scripts/itemized-prompts.js'), presets = tavernAssistantPresets,
  regex = storyRegex, lore = worldInfoFor} = {}) {
  let pending;
  return async (context, preset = {}, {entries = preset.storyEntries || {}, audience = null, filterAdded = null} = {}) => {
    const ctx = typeof context === 'function' ? context() : context || {};
    const unavailable = reason => ({available: false, reason, messages: [], entries: [], keptPresetTexts: []});
    let source;
    try { pending ||= Promise.resolve().then(load); source = (await pending).itemizedPrompts; }
    catch { return unavailable('当前酒馆读不到已保存的正文提示词'); }
    const chat = ctx.chat || [];
    const currentChatId = String(ctx.getCurrentChatId?.() ?? ctx.chatId ?? '').trim();
    const saved = (Array.isArray(source) ? source : []).filter(p => {
      if (!p || !p.rawPrompt) return false;
      const pChatId = String(p.chatId ?? p.chat_id ?? '').trim();
      if (pChatId && currentChatId && pChatId !== currentChatId) return false;
      const id = Number(p.mesId);
      return Number.isInteger(id) && id >= 0 && chat[id] && !chat[id].is_system && !chat[id].extra?.isHidden && !chat[id].is_user;
    }).sort((a, b) => Number(b.mesId) - Number(a.mesId))[0];
    if (!saved) return unavailable('当前聊天没有为可见的角色回复保存提示词');
    if (saved.main_api !== 'openai' || !Array.isArray(saved.rawPrompt)) return unavailable('这份正文使用文本补全，暂时只支持聊天补全的已存提示词');
    const raw = structuredClone(saved.rawPrompt);
    const savedMesId = Number(saved.mesId);
    // Same-card chat switch / rollback coherence check when itemizedPrompts lacks an explicit chatId:
    // if saved.rawPrompt carries substantive user/assistant turns prior to savedMesId, at least one must
    // match a visible floor in the current chat's prefix before savedMesId.
    if (savedMesId > 0) {
      const priorVisible = chat.slice(0, savedMesId)
        .filter(m => m && !m.is_system && !m.extra?.isHidden)
        .map(m => compactSnippet(m.mes))
        .filter(s => s.length >= 6);
      const rawTurns = raw
        .filter(m => m && (m.role === 'user' || m.role === 'assistant'))
        .map(m => compactSnippet(textOf(m.content)))
        .filter(s => s.length >= 12);
      if (priorVisible.length && rawTurns.length) {
        const matchesCurrentChat = rawTurns.some(rt => {
          const probe = rt.slice(0, Math.min(20, rt.length));
          const midProbe = rt.length > 24 ? rt.slice(Math.floor(rt.length / 2) - 6, Math.floor(rt.length / 2) + 10) : '';
          return priorVisible.some(pv => pv.includes(probe) || rt.includes(pv.slice(0, Math.min(20, pv.length))) || (midProbe && pv.includes(midProbe)));
        });
        if (!matchesCurrentChat) {
          return unavailable('已保存的正文提示词与当前存档内容不匹配');
        }
      }
    }
    const original = raw.map(m => textOf(m.content)).join('\n\n');
    let definitions = [];
    try { definitions = (await presets(ctx)).find(p => p.name === saved.presetName)?.entries || []; } catch { /* unknown entries stay verbatim */ }
    const recognized = definitions.filter(e => !e.marker && e.text?.trim()).flatMap(e => {
      let text;
      try { text = ctx.substituteParams ? ctx.substituteParams(e.text) : e.text; } catch { return []; }
      return text?.trim() && raw.some(m => textOf(m.content).includes(text)) ? [{...e, text}] : [];
    });
    const overrides = entries[saved.presetName] || entries[`openai:${saved.presetName}`] || {};
    const keptPresetTexts = recognized.filter(e => overrides[e.id] === true).map(e => e.text);
    const own = Object.entries(ctx.extensionPrompts || {}).filter(([k]) => k.startsWith('sttts.')).map(([, p]) => p?.value).filter(v => typeof v === 'string' && v.trim());
    const removals = recognized.filter(e => overrides[e.id] !== true).map(e => e.text).sort((a, b) => b.length - a.length);
    const messages = raw.flatMap(m => {
      let content = textOf(m.content);
      // A short entry (「继续」, a bare name) is only taken out when it is the whole message: cut inside other messages
      // it would eat words out of the story itself.
      for (const text of removals) content = content.trim() === text.trim() ? '' : text.trim().length >= 30 ? content.split(text).join('') : content;
      // The phone's own rules (sttts.*) are known exactly and always come out, however short.
      for (const text of own) content = content.split(text).join('');
      if (!content.trim()) return [];
      return [{...m, content}];
    });
    const applyRegex = await regex();
    const visible = chat.slice(savedMesId).filter(m => m && !m.is_system && !m.extra?.isHidden);
    let addedEntries = [];
    for (const [i, m] of visible.entries()) {
      let content = String(m.mes || '');
      try { content = applyRegex(content, {user: !!m.is_user, depth: visible.length - 1 - i}); } catch { /* retain readable content */ }
      content = plainStory(content, preset.cleanTags || []);
      const speaker = m.name || (m.is_user ? ctx.name1 || '用户' : ctx.name2 || '角色');
      if (content) addedEntries.push({role: m.is_user ? 'user' : 'assistant', name: speaker, text: content, content: `${speaker}：${content}`});
    }
    if (audience && audience.mode !== 'omniscient' && typeof filterAdded === 'function') {
      try {
        const filtered = filterAdded(addedEntries);
        addedEntries = (Array.isArray(filtered) ? filtered : []).map(item => ({
          role: item.role || 'assistant',
          name: item.name || '',
          text: item.text || '',
          content: item.text ? `${item.name ? item.name + '：' : ''}${item.text}` : String(item.content || ''),
        })).filter(item => item.content.trim());
      } catch {
        addedEntries = [];
      }
    }
    const added = addedEntries.map(item => ({role: item.role, content: item.content}));
    messages.push(...added);
    if (preset.lore !== false && added.length) {
      const extra = await lore(() => ctx, {...loreOptions(preset), excludeText: original, texts: added.map(m => m.content)});
      if (extra?.trim() && !original.includes(extra.trim())) messages.push({role: 'system', content: `【新楼层触发的世界书】\n${extra}`});
    }
    return {available: true, reason: '', messages, presetName: saved.presetName || '', mesId: savedMesId, entries: recognized, keptPresetTexts,
      info: {available: true, label: '已保存的正文提示词', count: messages.length, included: messages.length, total: messages.length, truncated: false}};
  };
}
export const readStoryExact = createStoryExact();
