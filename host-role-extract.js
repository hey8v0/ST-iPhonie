// One-click character extraction & AI group-chat suggestion from the current character card, user persona, and world info books.
import {buildRoleExtractMaterial, buildRoleExtractRequest, parseRoleExtractReply, buildGroupIdeaRequest, parseGroupIdeaReply} from './core/role-extract.js';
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
      const entries = (book.entries || []).map((e, idx) => {
        const content = subst(ctx, e.content || '');
        const cleanPreview = content.replace(/\s+/g, ' ').trim().slice(0, 80);
        return {
          id: String(e.id || `${book.name}::${idx}`),
          book: book.name,
          title: e.title,
          keys: Array.isArray(e.keys) ? e.keys.slice(0, 6) : [],
          chars: content.length,
          preview: cleanPreview,
          content,
        };
      }).filter(e => e.content.trim());
      const chars = entries.reduce((sum, e) => sum + e.content.length, 0);
      const from = Array.isArray(book.from) ? book.from : [];
      const globalOnly = from.length > 0 && from.every(w => w === '全局');
      return {name: book.name, from, entryCount: entries.length, chars, defaultChecked: !globalOnly, entries};
    }).filter(b => b.entryCount > 0);
  }

  function selectLoreEntries(allBooks, selectedBooks = [], bookEntries = null) {
    const wanted = new Set(Array.isArray(selectedBooks) ? selectedBooks.map(String) : []);
    const byBook = bookEntries && typeof bookEntries === 'object' ? bookEntries : null;
    if (byBook) {
      for (const [name, ids] of Object.entries(byBook)) {
        if (Array.isArray(ids) && ids.length) wanted.add(String(name));
      }
    }
    if (!wanted.size) return [];
    const out = [];
    for (const book of allBooks) {
      if (!wanted.has(book.name)) continue;
      if (byBook && Object.hasOwn(byBook, book.name)) {
        const pickedIds = new Set((Array.isArray(byBook[book.name]) ? byBook[book.name] : []).map(String));
        for (const entry of book.entries) {
          if (pickedIds.has(entry.id)) out.push(entry);
        }
      } else {
        out.push(...book.entries);
      }
    }
    return out;
  }

  async function existingGroupNames() {
    if (typeof backend.threads !== 'function') return [];
    const threads = await backend.threads().catch(() => []);
    return [...new Set((Array.isArray(threads) ? threads : []).filter(t => t?.type === 'group' && t.name).map(t => t.name))];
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
      books: books.map(({entries, ...meta}) => ({
        ...meta,
        entries: entries.map(({id, title, keys, chars, preview}) => ({id, title, keys, chars, preview})),
      })),
    };
  }

  /** Reads selected sources, calls the text model once, and returns deduplicated candidate roles (and optional suggested groups). */
  async function extract({includeChar = true, includeUser = true, books: selectedBooks = [], bookEntries = null, includeAppearance = false, includeGroups = false, signal} = {}) {
    const ctx = context();
    const cards = includeChar ? currentCards(ctx) : [];
    const user = currentUser(ctx);
    const hasBooks = (Array.isArray(selectedBooks) && selectedBooks.length > 0)
      || (bookEntries && typeof bookEntries === 'object' && Object.values(bookEntries).some(ids => Array.isArray(ids) && ids.length > 0));
    const loreEntries = hasBooks
      ? selectLoreEntries(await readBooks(ctx), selectedBooks, bookEntries)
      : [];

    const material = buildRoleExtractMaterial({
      charCards: cards,
      userName: user.name,
      userPersona: includeUser ? user.persona : '',
      loreEntries,
    });
    if (!material.text.trim()) throw Error('所选来源里没有可读取的人设或世界书内容');

    const existingRoles = backend.rolesHere?.() || backend.getState().routes || [];
    const existingGroups = includeGroups === true ? await existingGroupNames() : [];
    const prompt = buildRoleExtractRequest({
      material: material.text,
      existingNames: existingRoles.map(r => r.name),
      existingGroups,
      charNames: cards.map(c => c.name).filter(Boolean),
      includeAppearance: includeAppearance === true,
      includeGroups: includeGroups === true,
      userName: user.name,
    });
    const raw = await backend.generateText(ctx, {use: 'other', prompt, trimNames: false, responseLength: 4096, signal});
    const parsed = parseRoleExtractReply(raw, {
      existingRoles,
      existingGroups,
      includeAppearance: includeAppearance === true,
      includeGroups: includeGroups === true,
      userName: user.name,
    });
    return {
      roles: parsed.roles,
      groups: parsed.groups,
      stats: {
        truncated: material.truncated,
        totalChars: material.totalChars,
        loreCount: material.loreCount,
      },
    };
  }

  /** Matches existing contacts, character card, user persona, and world info to a user's natural-language group idea. */
  async function suggestGroups({wish = '', includeChar = true, includeUser = true, books: selectedBooks = [], bookEntries = null, signal} = {}) {
    const ctx = context();
    const cards = includeChar ? currentCards(ctx) : [];
    const user = currentUser(ctx);
    const hasBooks = (Array.isArray(selectedBooks) && selectedBooks.length > 0)
      || (bookEntries && typeof bookEntries === 'object' && Object.values(bookEntries).some(ids => Array.isArray(ids) && ids.length > 0));
    const loreEntries = hasBooks
      ? selectLoreEntries(await readBooks(ctx), selectedBooks, bookEntries)
      : [];
    const material = buildRoleExtractMaterial({
      charCards: cards,
      userName: user.name,
      userPersona: includeUser ? user.persona : '',
      loreEntries,
    });
    const contacts = typeof backend.contacts === 'function' ? backend.contacts() : [];
    const existingRoles = backend.rolesHere?.() || backend.getState().routes || [];
    const existingGroups = await existingGroupNames();
    const cleanWish = String(wish || '').trim();
    if (!cleanWish && !material.text.trim() && !contacts.length) {
      throw Error('请写下想建的群聊想法，或勾选可读取的人设与世界书');
    }
    const prompt = buildGroupIdeaRequest({
      wish: cleanWish,
      material: material.text,
      contacts,
      existingGroups,
      charNames: cards.map(c => c.name).filter(Boolean),
      userName: user.name,
    });
    const raw = await backend.generateText(ctx, {use: 'other', prompt, trimNames: false, responseLength: 4096, signal});
    const parsed = parseGroupIdeaReply(raw, {
      existingRoles,
      existingContacts: contacts,
      existingGroups,
      userName: user.name,
    });
    return {
      groups: parsed.groups,
      newRoles: parsed.newRoles,
      stats: {
        truncated: material.truncated,
        totalChars: material.totalChars,
        loreCount: material.loreCount,
      },
    };
  }

  return {sources, extract, suggestGroups};
}
