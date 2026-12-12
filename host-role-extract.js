// One-click character extraction from the current character card, user persona, and active world info books.
import {buildRoleExtractMaterial, buildRoleExtractRequest, parseRoleExtractReply} from './core/role-extract.js';
import {loreBooks} from './host-lore.js';

export function createRoleExtractHost({context, settings, backend, loadLore = () => import('/scripts/world-info.js')}) {
  const subst = (ctx, text) => {
    const raw = String(text ?? '');
    if (!raw) return '';
    try { return typeof ctx?.substituteParams === 'function' ? String(ctx.substituteParams(raw) ?? raw) : raw; }
    catch { return raw; }
  };

  function currentCards(ctx) {
    if (!ctx) return [];
    const list = [];
    if (ctx.groupId && Array.isArray(ctx.groups)) {
      const group = ctx.groups.find(g => g?.id === ctx.groupId);
      const members = Array.isArray(group?.members) ? group.members : [];
      for (const avatar of members) {
        const ch = (ctx.characters || []).find(c => c?.avatar === avatar || c?.name === avatar);
        if (ch) list.push(ch);
      }
    }
    if (!list.length && ctx.characters?.[ctx.characterId]) list.push(ctx.characters[ctx.characterId]);
    return list.map(ch => ({
      name: String(ch.name || '').trim(),
      description: subst(ctx, ch.description || ch.data?.description || ''),
      personality: subst(ctx, ch.personality || ch.data?.personality || ''),
      scenario: subst(ctx, ch.scenario || ch.data?.scenario || ''),
      creatorNotes: subst(ctx, ch.creator_notes || ch.data?.creator_notes || ''),
    })).filter(c => c.name || c.description || c.personality || c.scenario || c.creatorNotes);
  }

  function currentUser(ctx) {
    const name = String(ctx?.name1 || '').trim();
    const persona = subst(ctx, ctx?.powerUserSettings?.persona_description || '').trim();
    return {name, persona};
  }

  async function readBooks(ctx) {
    const extra = settings?.()?.chat?.presets?.find(p => p.id === settings()?.chat?.activePreset)?.loreExtraBooks || [];
    const books = await loreBooks(() => ctx, loadLore, {extra, full: true}).catch(() => []);
    return books.map(book => {
      const entries = (book.entries || []).map(e => ({
        book: book.name,
        title: e.title,
        content: subst(ctx, e.content || ''),
      })).filter(e => e.content.trim());
      const chars = entries.reduce((sum, e) => sum + e.content.length, 0);
      const from = Array.isArray(book.from) ? book.from : [];
      const globalOnly = from.length > 0 && from.every(w => w === '全局');
      return {name: book.name, from, entryCount: entries.length, chars, defaultChecked: !globalOnly, entries};
    }).filter(b => b.entryCount > 0);
  }

  /** Lists available sources (character card, user persona, lorebooks) without calling any model. */
  async function sources() {
    const ctx = context();
    const cards = currentCards(ctx);
    const user = currentUser(ctx);
    const books = await readBooks(ctx);
    const cardChars = cards.reduce((sum, c) => sum + c.description.length + c.personality.length + c.scenario.length + c.creatorNotes.length, 0);
    return {
      cardName: cards.map(c => c.name).filter(Boolean).join('、') || String(ctx?.name2 || '').trim(),
      hasCharCard: cardChars > 0,
      cardChars,
      userName: user.name,
      hasUserPersona: user.persona.length > 0,
      userChars: user.persona.length,
      books: books.map(({entries, ...meta}) => meta),
    };
  }

  /** Reads selected sources, calls the text model once, and returns deduplicated candidate roles. */
  async function extract({includeChar = true, includeUser = true, books: selectedBooks = [], includeAppearance = false, signal} = {}) {
    const ctx = context();
    const cards = includeChar ? currentCards(ctx) : [];
    const user = currentUser(ctx);
    const wanted = new Set(Array.isArray(selectedBooks) ? selectedBooks.map(String) : []);
    const loreEntries = wanted.size
      ? (await readBooks(ctx)).filter(b => wanted.has(b.name)).flatMap(b => b.entries)
      : [];

    const material = buildRoleExtractMaterial({
      charCards: cards,
      userName: user.name,
      userPersona: includeUser ? user.persona : '',
      loreEntries,
    });
    if (!material.text.trim()) throw Error('所选来源里没有可读取的人设或世界书内容');

    const existingRoles = backend.rolesHere?.() || backend.getState().routes || [];
    const prompt = buildRoleExtractRequest({
      material: material.text,
      existingNames: existingRoles.map(r => r.name),
      includeAppearance: includeAppearance === true,
      userName: user.name,
    });
    const raw = await backend.generateText(ctx, {use: 'other', prompt, trimNames: false, responseLength: 4096, signal});
    const parsed = parseRoleExtractReply(raw, {existingRoles, includeAppearance: includeAppearance === true});
    return {
      roles: parsed.roles,
      stats: {
        truncated: material.truncated,
        totalChars: material.totalChars,
        loreCount: material.loreCount,
      },
    };
  }

  return {sources, extract};
}
