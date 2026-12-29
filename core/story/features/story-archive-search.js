import { buildSourceValidityScope } from '../memory/source-validity.js';
import { allCardMilestones, factKindLabels } from '../facts/model.js';
import { resolveExplicitPerspective } from '../shared/entity-match.js';
import { filterFactsForPerspective } from '../temporal/conflict-epistemic.js';
import { createBm25Index, tokenizeBm25Text } from '../vector/bm25-index.js';
import { buildTemporalStateLedger } from '../temporal/state-ledger.js';
import { buildCardDossier, formatSearchHitReadableText, parseSummaryReadableMeta } from '../shared/archive-view.js';
import { isValidSouvenirId } from '../shared/souvenir-art-catalog.js';
import { parseList, stripConfiguredTags } from '../shared/text.js';

/**
 * Story Archive View, Bookmark/Motif State, Local Direct Search & Grounded Card Dossier Controller.
 * Read-only search & dossier queries never mutate state or call any LLM/network API.
 */
export function createStoryArchiveSearchController({
  getCtx,
  getChat,
  getChatIdentity,
  isActivated,
  ensureState,
  requireActive,
  getFacts,
  factCardHistory,
  buildSummariesSnapshot,
  collectScopedOverlayEntries,
  resolveScopedEpistemicFacts,
  getMessageVariantKey,
  saveState,
  emitStory,
  snapshot,
  renderScopeSummary,
}) {
  function localSearch(query = '') {
    const state = requireActive();
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) {
      return {
        query: '',
        hits: [],
        localDirectSearch: true,
        recallDiagnostics: null,
        lastRecallSkippedReason: '',
      };
    }
    const chatList = getChat() || [];
    const scope = buildSourceValidityScope({
      state,
      chat: chatList,
      chatIdentity: getChatIdentity(),
    });
    const summariesSnap = buildSummariesSnapshot(state, scope);
    const scopedFacts = scope.buildScopedFactsState(getFacts(state));
    const explicitPov = resolveExplicitPerspective(state);
    const visibleFacts = explicitPov ? filterFactsForPerspective(scopedFacts, explicitPov) : scopedFacts;

    const floorPinMatch = cleanQuery.match(/^(?:#|第\s*)(\d+)\s*楼?$/);
    const pinnedFloor = floorPinMatch ? Number(floorPinMatch[1]) : null;

    const docs = [];
    const summaryByFloor = new Map();
    const allSums = [
      ...(summariesSnap.story || []),
      ...(summariesSnap.stage || []),
      ...(summariesSnap.epic || []),
    ].filter(r => r && r.valid !== false);

    for (const row of allSums) {
      const meta = parseSummaryReadableMeta(row);
      const anchor = Number.isInteger(Number(row.sourceEnd)) && Number(row.sourceEnd) >= 0
        ? Number(row.sourceEnd)
        : (Number.isInteger(Number(row.sourceStart)) && Number(row.sourceStart) >= 0 ? Number(row.sourceStart) : -1);
      if (row.kind === 'story' && anchor >= 0 && !summaryByFloor.has(anchor)) {
        summaryByFloor.set(anchor, row);
      }
      docs.push({
        id: `local:sum:${row.hash}`,
        kind: 'summary',
        recallTier: row.kind === 'story' ? 'summary' : 'event',
        title: meta.cleanTitle || row.title || row.kindLabel,
        text: meta.cleanBody,
        preview: meta.excerpt.slice(0, 220),
        messageId: anchor,
        summaryHash: row.hash,
        sourceFloors: Array.isArray(row.sourceMessageIds) ? [...row.sourceMessageIds] : [],
        fields: {
          title: meta.cleanTitle,
          entities: [meta.location, meta.time, ...meta.participants.map(p => p.name)].filter(Boolean).join(' '),
          body: meta.cleanBody,
        },
      });
    }

    for (const card of visibleFacts.cards || []) {
      const fieldText = Object.entries(card.fields || {})
        .filter(([, v]) => String(v || '').trim())
        .map(([k, v]) => `${k}：${String(v).trim()}`)
        .join('\n');
      const msList = allCardMilestones(card);
      const msText = msList.map(m => m.text).filter(Boolean).join('\n');
      const fullText = [fieldText, msText].filter(Boolean).join('\n');
      if (!fullText && !card.name) continue;
      const evFloors = (card.evidenceFloors?.length ? card.evidenceFloors : (card.floors || []))
        .map(Number)
        .filter(n => Number.isInteger(n) && n >= 0);
      docs.push({
        id: `local:card:${card.id}`,
        kind: 'fact',
        recallTier: 'fact',
        isFactMilestone: true,
        title: `${factKindLabels[card.kind] || card.kind} · ${card.name}`,
        text: fullText || card.name,
        preview: formatSearchHitReadableText(fullText || card.name, { singleLine: true }).slice(0, 220),
        messageId: evFloors.length ? Math.max(...evFloors) : -1,
        cardId: card.id,
        sourceFloors: evFloors,
        fields: {
          title: `${card.name} ${(card.aliases || []).join(' ')}`,
          entities: `${card.name} ${(card.aliases || []).join(' ')} ${(card.triggers || []).join(' ')}`,
          body: fullText,
        },
      });
    }

    const maxAllowedFloor = Number.isFinite(scope.effectiveMaxFloor) && scope.effectiveMaxFloor >= 0
      ? Math.min(chatList.length - 1, scope.effectiveMaxFloor)
      : chatList.length - 1;
    const floorScanLimit = 1200;
    const floorStart = Math.max(0, maxAllowedFloor - floorScanLimit + 1);
    const excludeTagList = parseList(state.scanRules?.excludeTags || '');
    for (let fl = floorStart; fl <= maxAllowedFloor; fl += 1) {
      const msg = chatList[fl];
      if (!msg || msg.is_system) continue;
      const rawMes = String(msg.mes || '');
      const stripped = excludeTagList.length ? stripConfiguredTags(rawMes, excludeTagList) : rawMes;
      const cleanProse = formatSearchHitReadableText(stripped || rawMes);
      if (!cleanProse) continue;
      const sumRow = summaryByFloor.get(fl);
      docs.push({
        id: `local:floor:${fl}`,
        kind: 'floor',
        recallTier: 'full',
        title: `第 ${fl} 楼 · ${String(msg.name || (msg.is_user ? '你' : '角色'))}`,
        text: cleanProse,
        preview: formatSearchHitReadableText(cleanProse, { singleLine: true }).slice(0, 220),
        messageId: fl,
        summaryHash: sumRow?.hash || '',
        companionSummary: sumRow ? parseSummaryReadableMeta(sumRow).cleanBody : '',
        sourceFloors: [fl],
        fields: {
          title: `${fl} ${msg.name || ''}`,
          entities: String(msg.name || ''),
          body: cleanProse.slice(0, 1200),
        },
      });
    }

    const qLower = cleanQuery.toLowerCase();
    const rawKeywords = cleanQuery.split(/[\s，,。？！?!、；;：:（）()「」『』]+/).filter(k => k.length >= 2);
    const searchTokens = [...new Set([...rawKeywords, ...tokenizeBm25Text(cleanQuery, { includeShortUnigrams: cleanQuery.length <= 4 })])];

    const bm25 = createBm25Index();
    const bm25Records = docs.map(d => ({
      id: d.id,
      title: d.fields.title || d.title || '',
      summary: d.fields.entities || '',
      text: d.fields.body || d.text || '',
    }));
    const bm25Scored = bm25.score(bm25Records, searchTokens, rawKeywords.length ? rawKeywords : [cleanQuery]);

    const scored = [];
    for (let i = 0; i < docs.length; i += 1) {
      const d = docs[i];
      const bRes = bm25Scored[i] || {};
      const hay = `${d.title}\n${d.fields.entities}\n${d.text}`.toLowerCase();
      let score = Number(bRes.bm25Score || 0) + Number(bRes.lexicalScore || 0) * 2.5;
      const matched = [...(bRes.matchedKeywords || [])];
      if (pinnedFloor !== null && (d.messageId === pinnedFloor || d.sourceFloors.includes(pinnedFloor))) {
        score += 10;
        matched.push(`第 ${pinnedFloor} 楼`);
      }
      if (hay.includes(qLower)) {
        score += 4.5;
        if (!matched.includes(cleanQuery)) matched.push(cleanQuery);
      }
      for (const kw of rawKeywords) {
        if (hay.includes(kw.toLowerCase())) {
          score += 1.6;
          if (!matched.includes(kw)) matched.push(kw);
        }
      }
      if (score <= 0) continue;
      if (d.kind === 'summary') score *= 1.15;
      else if (d.kind === 'fact') score *= 1.1;
      scored.push({ doc: d, score, matched: matched.slice(0, 4) });
    }

    scored.sort((a, b) => b.score - a.score || (b.doc.messageId - a.doc.messageId));
    const maxScore = scored[0]?.score || 1;
    const deduped = [];
    const seenKeys = new Set();
    for (const item of scored) {
      const d = item.doc;
      const key = d.summaryHash ? `sum:${d.summaryHash}` : (d.cardId ? `card:${d.cardId}` : `fl:${d.messageId}`);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      deduped.push({
        id: d.id,
        title: d.title,
        messageId: d.messageId,
        score: Number(Math.min(1, item.score / maxScore).toFixed(3)),
        lexicalScore: Number(Math.min(1, item.score / maxScore).toFixed(3)),
        similarity: 0,
        graphScore: 0,
        preview: d.preview,
        text: d.text,
        ...(d.companionSummary ? { companionSummary: d.companionSummary } : {}),
        ...(d.summaryHash ? { summaryHash: d.summaryHash } : {}),
        ...(d.cardId ? { cardId: d.cardId } : {}),
        ...(d.isFactMilestone ? { isFactMilestone: true } : {}),
        matchedTerms: item.matched,
        matchedKeywords: item.matched,
        decisionReason: '本地档案直搜（0 费用）',
        recallTier: d.recallTier,
        localDirectSearch: true,
        sourceFloors: d.sourceFloors,
      });
      if (deduped.length >= 12) break;
    }

    return {
      query: cleanQuery,
      hits: deduped,
      localDirectSearch: true,
      recallDiagnostics: null,
      lastRecallSkippedReason: '',
    };
  }

  function normalizeArchiveViewState(state) {
    if (!state || typeof state !== 'object') return { version: 1, bookmarks: {}, motifOverrides: {} };
    if (!state.archiveView || typeof state.archiveView !== 'object') {
      state.archiveView = { version: 1, bookmarks: {}, motifOverrides: {} };
    }
    if (!state.archiveView.bookmarks || typeof state.archiveView.bookmarks !== 'object') {
      state.archiveView.bookmarks = {};
    }
    if (!state.archiveView.motifOverrides || typeof state.archiveView.motifOverrides !== 'object') {
      state.archiveView.motifOverrides = {};
    }
    state.archiveView.version = 1;
    return state.archiveView;
  }

  function resolveScopedArchiveView(state, summariesSnap, visibleCards = [], scope = null) {
    const raw = state?.archiveView;
    if (!raw || typeof raw !== 'object') {
      return { version: 1, bookmarks: {}, motifOverrides: {} };
    }
    const curSaveScope = getChatIdentity();
    const maxLiveFloor = Number.isInteger(scope?.effectiveMaxFloor)
      ? scope.effectiveMaxFloor
      : (Array.isArray(getChat()) && getChat().length ? getChat().length - 1 : -1);
    const allRows = [
      ...(summariesSnap?.story || []),
      ...(summariesSnap?.stage || []),
      ...(summariesSnap?.epic || []),
    ].filter(r => r && r.valid !== false && r.hash);
    const rowByKey = new Map();
    const rowByHash = new Map();
    for (const row of allRows) {
      if (row.key) rowByKey.set(row.key, row);
      if (row.hash) rowByHash.set(row.hash, row);
    }
    const validCardIds = new Set((visibleCards || []).filter(c => c && c.id).map(c => c.id));

    const matchesSummaryEntry = (entryKey, entry) => {
      if (!entry || typeof entry !== 'object') return null;
      if (curSaveScope && entry.saveScope && entry.saveScope !== curSaveScope) return null;
      const lookupKey = String(entry.summaryKey || entryKey || '').replace(/^summary:/, '');
      const row = (lookupKey && rowByKey.get(lookupKey)) || (entry.summaryHash && rowByHash.get(entry.summaryHash)) || null;
      if (!row || row.valid === false) return null;
      if (entry.summaryHash && row.hash !== entry.summaryHash) return null;
      if (entry.swipeVariant && row.swipeVariant && entry.swipeVariant !== row.swipeVariant) return null;
      if (entry.sourceRevision && row.sourceRevision && entry.sourceRevision !== row.sourceRevision) return null;
      const floors = Array.isArray(entry.sourceFloors) ? entry.sourceFloors.map(Number).filter(Number.isInteger) : [];
      if (!row.carriedOver && !row.externalImport && maxLiveFloor >= 0 && floors.some(fl => fl > maxLiveFloor)) return null;
      return row;
    };

    const validBookmarks = {};
    for (const [k, entry] of Object.entries(raw.bookmarks || {})) {
      const row = matchesSummaryEntry(k, entry);
      if (!row) continue;
      validBookmarks[row.key || row.hash] = {
        summaryKey: row.key || row.hash,
        summaryHash: row.hash,
        sourceRevision: row.sourceRevision || '',
        swipeVariant: row.swipeVariant || '',
        createdAt: entry.createdAt || '',
      };
    }

    const validOverrides = {};
    for (const [k, entry] of Object.entries(raw.motifOverrides || {})) {
      if (!entry || typeof entry !== 'object') continue;
      if (curSaveScope && entry.saveScope && entry.saveScope !== curSaveScope) continue;
      const motifId = String(entry.motifId || '').trim();
      if (motifId !== 'none' && !isValidSouvenirId(motifId)) continue;
      if (k.startsWith('card:')) {
        const cid = k.slice(5);
        if (!cid || !validCardIds.has(cid)) continue;
        validOverrides[k] = { targetKey: k, motifId, updatedAt: entry.updatedAt || '' };
        continue;
      }
      const row = matchesSummaryEntry(k, entry);
      if (!row) continue;
      const normalizedKey = `summary:${row.key || row.hash}`;
      validOverrides[normalizedKey] = {
        targetKey: normalizedKey,
        summaryKey: row.key || row.hash,
        summaryHash: row.hash,
        sourceRevision: row.sourceRevision || '',
        swipeVariant: row.swipeVariant || '',
        motifId,
        updatedAt: entry.updatedAt || '',
      };
    }
    return { version: 1, bookmarks: validBookmarks, motifOverrides: validOverrides };
  }

  async function toggleArchiveBookmark({ summaryKey = '', summaryHash = '', sourceRevision = '', swipeVariant = '', sourceFloors = [] } = {}) {
    const state = requireActive();
    const av = normalizeArchiveViewState(state);
    const chatList = getChat() || [];
    const scope = buildSourceValidityScope({ state, chat: chatList, chatIdentity: getChatIdentity() });
    const summariesSnap = buildSummariesSnapshot(state, scope);
    const allRows = [...(summariesSnap.story || []), ...(summariesSnap.stage || []), ...(summariesSnap.epic || [])];
    const row = allRows.find(r => r && r.valid !== false && ((summaryKey && r.key === summaryKey) || (summaryHash && r.hash === summaryHash))) || null;
    if (!row) throw new Error('这条剧情摘要已失效或不存在，无法收藏');
    const canonicalKey = row.key || row.hash;
    const curSaveScope = getChatIdentity();
    const existingKey = Object.keys(av.bookmarks).find(k => {
      const ent = av.bookmarks[k];
      return ent
        && (k === canonicalKey || ent.summaryHash === row.hash)
        && ent.summaryHash === row.hash
        && (!ent.saveScope || !curSaveScope || ent.saveScope === curSaveScope)
        && (!ent.swipeVariant || !row.swipeVariant || ent.swipeVariant === row.swipeVariant)
        && (!ent.sourceRevision || !row.sourceRevision || ent.sourceRevision === row.sourceRevision);
    }) || '';
    let bookmarked = false;
    if (existingKey) {
      delete av.bookmarks[existingKey];
      if (existingKey !== canonicalKey) delete av.bookmarks[canonicalKey];
      bookmarked = false;
    } else {
      av.bookmarks[canonicalKey] = {
        summaryKey: canonicalKey,
        summaryHash: row.hash,
        sourceRevision: row.sourceRevision || String(sourceRevision || ''),
        swipeVariant: row.swipeVariant || String(swipeVariant || ''),
        sourceFloors: Array.isArray(row.sourceMessageIds) && row.sourceMessageIds.length
          ? [...row.sourceMessageIds]
          : (Array.isArray(sourceFloors) ? sourceFloors.map(Number).filter(Number.isInteger) : []),
        carriedOver: Boolean(row.carriedOver),
        externalImport: Boolean(row.externalImport),
        saveScope: curSaveScope,
        createdAt: new Date().toISOString(),
      };
      bookmarked = true;
    }
    saveState();
    emitStory({ scope: renderScopeSummary });
    return { bookmarked, snapshot: snapshot() };
  }

  async function setArchiveMotif({ targetKey = '', summaryKey = '', summaryHash = '', cardId = '', motifId = '', sourceRevision = '', swipeVariant = '', sourceFloors = [] } = {}) {
    const state = requireActive();
    const av = normalizeArchiveViewState(state);
    const cleanMotif = String(motifId || '').trim();
    if (cleanMotif && cleanMotif !== 'none' && !isValidSouvenirId(cleanMotif)) {
      throw new Error('所选纪念插画不存在');
    }
    const curSaveScope = getChatIdentity();
    if (cardId || String(targetKey).startsWith('card:')) {
      const cid = String(cardId || String(targetKey).slice(5)).trim();
      if (!cid) throw new Error('缺少目标档案卡 ID');
      const key = `card:${cid}`;
      if (!cleanMotif) {
        delete av.motifOverrides[key];
      } else {
        av.motifOverrides[key] = {
          targetKey: key,
          motifId: cleanMotif,
          saveScope: curSaveScope,
          updatedAt: new Date().toISOString(),
        };
      }
      saveState();
      emitStory({ scope: renderScopeSummary });
      return { motifId: cleanMotif, snapshot: snapshot() };
    }

    const chatList = getChat() || [];
    const scope = buildSourceValidityScope({ state, chat: chatList, chatIdentity: getChatIdentity() });
    const summariesSnap = buildSummariesSnapshot(state, scope);
    const allRows = [...(summariesSnap.story || []), ...(summariesSnap.stage || []), ...(summariesSnap.epic || [])];
    const lookupKey = String(summaryKey || String(targetKey).replace(/^summary:/, '')).trim();
    const row = allRows.find(r => r && r.valid !== false && ((lookupKey && r.key === lookupKey) || (summaryHash && r.hash === summaryHash))) || null;
    if (!row) throw new Error('这条剧情摘要已失效或不存在，无法设置插画');
    const canonicalSummaryKey = row.key || row.hash;
    const key = `summary:${canonicalSummaryKey}`;
    for (const oldKey of Object.keys(av.motifOverrides)) {
      if (oldKey !== key && oldKey.startsWith('summary:') && av.motifOverrides[oldKey]?.summaryHash === row.hash) {
        delete av.motifOverrides[oldKey];
      }
    }
    if (!cleanMotif) {
      delete av.motifOverrides[key];
    } else {
      av.motifOverrides[key] = {
        targetKey: key,
        summaryKey: canonicalSummaryKey,
        summaryHash: row.hash,
        sourceRevision: row.sourceRevision || String(sourceRevision || ''),
        swipeVariant: row.swipeVariant || String(swipeVariant || ''),
        sourceFloors: Array.isArray(row.sourceMessageIds) && row.sourceMessageIds.length
          ? [...row.sourceMessageIds]
          : (Array.isArray(sourceFloors) ? sourceFloors.map(Number).filter(Number.isInteger) : []),
        carriedOver: Boolean(row.carriedOver),
        externalImport: Boolean(row.externalImport),
        motifId: cleanMotif,
        saveScope: curSaveScope,
        updatedAt: new Date().toISOString(),
      };
    }
    saveState();
    emitStory({ scope: renderScopeSummary });
    return { motifId: cleanMotif, snapshot: snapshot() };
  }

  function getCardDossier(cardId = '') {
    const state = ensureState();
    if (!state || !isActivated()) return null;
    const chatList = getChat() || [];
    const scope = buildSourceValidityScope({
      state,
      chat: chatList,
      chatIdentity: getChatIdentity(),
    });
    const scopedFacts = scope.buildScopedFactsState(getFacts(state));
    const explicitPov = resolveExplicitPerspective(state);
    const visibleFacts = explicitPov ? filterFactsForPerspective(scopedFacts, explicitPov) : scopedFacts;
    const card = (visibleFacts.cards || []).find(c => c.id === cardId);
    if (!card) return null;

    const summariesSnap = buildSummariesSnapshot(state, scope);
    const validHashSet = new Set([
      ...(summariesSnap.story || []),
      ...(summariesSnap.stage || []),
      ...(summariesSnap.epic || []),
    ].filter(r => r && r.valid !== false && r.hash).map(r => r.hash));
    const overlayEntries = collectScopedOverlayEntries(state, scope).filter(ent =>
      !validHashSet.size || !ent.summaryHash || validHashSet.has(ent.summaryHash)
    );
    const validEpistemicFacts = resolveScopedEpistemicFacts(state, scope);

    let stateLedger = null;
    if (card.kind === 'item') {
      try {
        const candidateFloors = new Set([
          ...(card.evidenceFloors || []),
          ...(card.floors || []),
          ...(card.milestones || []).map(m => Number(m.floor)),
        ].map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < chatList.length));
        const candidateRecords = [];
        for (const fl of [...candidateFloors].slice(-24)) {
          const msg = chatList[fl];
          if (!msg || msg.is_system) continue;
          candidateRecords.push({
            messageId: fl,
            bodyText: String(msg.mes || ''),
            speaker: String(msg.name || ''),
            role: msg.is_user ? 'user' : 'assistant',
            swipeKey: getMessageVariantKey(msg),
          });
        }
        stateLedger = buildTemporalStateLedger({
          scopedFacts: visibleFacts,
          candidateRecords,
          perspective: explicitPov,
          queryText: card.name,
        });
      } catch {}
    }

    const normalizedCard = {
      ...card,
      kindLabel: factKindLabels[card.kind] || card.kind,
      milestones: allCardMilestones(card),
      evidenceFloors: card.evidenceFloors?.length ? card.evidenceFloors : (card.floors || []),
    };
    const normalizedAllCards = (visibleFacts.cards || []).map(c => ({
      ...c,
      kindLabel: factKindLabels[c.kind] || c.kind,
    }));

    return buildCardDossier(normalizedCard, {
      summaries: summariesSnap,
      allCards: normalizedAllCards,
      cardHistory: factCardHistory(card.id) || [],
      overlayEntries,
      epistemicFacts: validEpistemicFacts,
      stateLedger,
      userName: String(getCtx()?.name1 || '').trim(),
      perspectiveMode: explicitPov ? 'character' : 'omniscient',
    });
  }

  return {
    localSearch,
    normalizeArchiveViewState,
    resolveScopedArchiveView,
    toggleArchiveBookmark,
    setArchiveMotif,
    getCardDossier,
  };
}
