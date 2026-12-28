// Pure snapshot row/list/diagnostics/settings projections extracted from host-story.js.
// Stateless functions receiving explicit read-only inputs; no host closures or mutable singletons.
import { buildSourceValidityScope, collectSummaryDeclaredFloors, normalizeVariantKey } from '../memory/source-validity.js';
import { getSummaryStatus, resolveSummaryGraph } from '../memory/summary-provenance.js';
import { getMultiSummaryLabel, getSummaryKindLabel, getSummaryLevel } from '../summary/levels.js';
import { formatSourceRange, getFiniteMessageIds, getSourceEnd, getSourceStart } from '../summary/source-metadata.js';
import { getHash } from '../shared/text.js';
import { unique } from '../shared/collections.js';
import { summarizeFactsChanges } from '../facts/diff.js';
import { allCardMilestones, factFields, factFieldHints, factKindLabels, factKinds } from '../facts/model.js';
import { resolveValidEpistemicFactsForScope } from '../veins/summary-events.js';
import { evaluateEpistemicForPerson } from '../shared/archive-view.js';
import { isSmartMemoryEnhanced } from '../core/config-sync.js';
import { mergeMode } from './memory-orchestrator.js';
import { recallDisplayDetails } from '../vector/recall-plan.js';
import { normalizeEmbedLimits } from '../../embed.js';
import { roughTokens } from '../../ledger.js';

const clone = value => structuredClone(value);

export function cleanSummaryTitle(rawTitle, content, fallbackLabel, { userTitle = '', getBlockTitle = null } = {}) {
  const manual = String(userTitle || '').trim();
  if (manual) return manual;
  const cleaned = String(rawTitle || '')
    .replace(/^[\s\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]+/u, '')
    .trim();
  const titleChapter = cleaned.match(/『([^』\n]{2,60})』/);
  if (titleChapter?.[1] && !/^(?:正文摘要|自定义名称|自定义标题)$/.test(titleChapter[1].trim())) {
    return titleChapter[1].trim();
  }
  const core = cleaned
    .replace(/^[\s\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F★☆👑🪐📋📖📚🎬🎞️]+/gu, '')
    .replace(/^[【\[（(]+|[】\]）)]+$/g, '')
    .trim();
  const isGeneric = !core
    || /^(?:剧情摘要|正文摘要|本轮摘要|阶段总结|多次总结|再总结|长期总览|纪元回溯|史诗简史|章节总结|剧集终了|本幕完|剧情记录|剧情长焦|摘要|总结)(?:草稿\s*\d*|[·・\-—:：\s/／]*(?:点击回看|点击展开|点击查看|展开查看|展开回看|长期总览|回顾|总览))?$/.test(core)
    || (/(?:点击回看|点击展开|点击查看|展开回看|展开查看)/.test(core) && !/『[^』\n]+』|第[一二三四五六七八九十百千万零〇两\d]+\s*[卷章幕篇集回节楼]/.test(core));
  if (isGeneric && content) {
    const fromBlock = typeof getBlockTitle === 'function' ? getBlockTitle(String(content), '') : '';
    if (fromBlock && fromBlock !== cleaned) {
      const inner = fromBlock.match(/『([^』\n]{2,60})』/);
      if (inner?.[1]) return inner[1].trim();
      const fromCore = fromBlock
        .replace(/^[\s\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F★☆👑🪐📋📖📚🎬🎞️]+/gu, '')
        .replace(/^[【\[（(]+|[】\]）)]+$/g, '')
        .trim();
      if (fromCore && fromCore !== core && !/(?:点击回看|点击展开|点击查看)/.test(fromCore)) {
        return fromBlock.trim();
      }
    }
    for (const chapterMatch of String(content).matchAll(/『([^』\n]{2,60})』/g)) {
      const candidate = String(chapterMatch[1] || '').trim();
      if (candidate && !/^(?:正文摘要|自定义名称|自定义标题)$/.test(candidate)) return candidate;
    }
  }
  return cleaned || fallbackLabel;
}

export function cleanSectionPreview(text, max = 96) {
  const noiseLine = /^(?:【剧情剪辑台[:：]|以下是记录的现状|以下为截至当前的剧情记录|以下内容是已经压缩|只作参考|[（(]【】里是传闻|剧情事实$|当前局面$|阶段[\/／]多次总结$|近期剧情摘要$)/;
  const lines = String(text || '')
    .split(/\r?\n/)
    .map(line => line.replace(/^#{1,6}\s*/, '').trim())
    .filter(line => line && !noiseLine.test(line));
  const joined = (lines.length ? lines.join(' · ') : String(text || '').trim()).replace(/\s+/g, ' ');
  return joined.length > max ? `${joined.slice(0, max)}…` : joined;
}

export function collectScopedOverlayEntries(state, { activeScope = null, chatList = [], chatIdentity = '' } = {}) {
  const overlay = state?.summaryOverlay;
  if (!overlay || typeof overlay !== 'object') return [];
  const byMap = overlay.bySummary && typeof overlay.bySummary === 'object' ? overlay.bySummary : null;
  const legacyMap = overlay.entries && typeof overlay.entries === 'object' ? overlay.entries : null;
  const rawList = byMap && Object.keys(byMap).length
    ? Object.values(byMap)
    : (legacyMap ? Object.values(legacyMap) : []);
  if (!rawList.length) return [];
  const chatId = String(state.chatId || chatIdentity || '');
  const maxFloor = Number.isInteger(activeScope?.effectiveMaxFloor) ? activeScope.effectiveMaxFloor : Infinity;
  const normSwipe = v => String(v ?? '').trim().replace(/^swipe:/i, '').split(':')[0];
  return rawList.filter(ent => {
    if (!ent || typeof ent !== 'object') return false;
    if (ent.saveScope && chatId && ent.saveScope !== chatId) return false;
    const isExternal = Boolean(ent.externalImport || ent.carriedOver);
    if (!isExternal && Number.isFinite(maxFloor)) {
      const pf = Number.isInteger(Number(ent.primaryFloor)) ? Number(ent.primaryFloor) : null;
      if (pf !== null && pf > maxFloor) return false;
      if (pf !== null && ent.swipeVariant && chatList[pf]) {
        const liveSw = normSwipe(normalizeVariantKey(chatList[pf]));
        if (liveSw && liveSw !== normSwipe(ent.swipeVariant)) return false;
      }
    }
    return true;
  });
}

export function resolveScopedEpistemicFacts(state, { activeScope = null, chatList = [], chatIdentity = '' } = {}) {
  const rawMap = state?.summaryOverlay?.epistemicFacts;
  const hasObjectEntries = Boolean(rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) && Object.keys(rawMap).length);
  const hasLegacyArray = Boolean(Array.isArray(rawMap) && rawMap.length);
  if (!hasObjectEntries && !hasLegacyArray) return [];
  const graph = resolveSummaryGraph(state);
  const scope = activeScope || buildSourceValidityScope({
    state,
    chat: chatList,
    chatIdentity,
    summaryGraph: graph,
  });
  const maxFloor = Number.isInteger(scope?.effectiveMaxFloor)
    ? scope.effectiveMaxFloor
    : (chatList.length ? chatList.length - 1 : -1);
  const liveSwipeByFloor = new Map();
  for (let fl = 0; fl <= maxFloor && fl < chatList.length; fl += 1) {
    const msg = chatList[fl];
    if (msg) liveSwipeByFloor.set(fl, normalizeVariantKey(msg));
  }
  const validSummaries = [
    ...(state.storySummaries || []),
    ...(state.stageSummaries || []),
    ...(state.epicSummaries || []),
    ...(state.blocks || []).filter(b => b && !b.isGeneratedSummary),
  ].filter(item => item && scope.isSummaryValidForUse(item));

  if (hasObjectEntries) {
    return resolveValidEpistemicFactsForScope(state, {
      maxFloor,
      chatId: String(state.chatId || chatIdentity || ''),
      validSummaries,
      liveSwipeByFloor,
    });
  }
  return rawMap.filter(ep => {
    if (!ep || typeof ep !== 'object') return false;
    const fl = Number.isInteger(Number(ep.factFloor)) ? Number(ep.factFloor)
      : (Number.isInteger(Number(ep.learnedFloor)) ? Number(ep.learnedFloor)
        : (Number.isInteger(Number(ep.floor)) ? Number(ep.floor) : null));
    return fl === null || fl <= maxFloor;
  });
}

export function buildSummariesSnapshot(state, {
  validityScope = null,
  chatList = [],
  chatIdentity = '',
  blockTypes,
  getBlockTitle,
  getBlockPlainText,
  stripHtml,
  toPlainPreview,
  getMessageVariantKey,
} = {}) {
  const graph = resolveSummaryGraph(state);
  const activeScope = validityScope || buildSourceValidityScope({
    state,
    chat: chatList,
    chatIdentity,
    summaryGraph: graph,
  });
  const getKindLabel = kind => getSummaryKindLabel(kind, blockTypes);
  const isHiddenFutureSummary = item => {
    if (!item || item.carriedOver || item.metadata?.carriedOver || item.externalImport || item.metadata?.externalImport) return false;
    if (activeScope.effectiveMaxFloor < 0) return false;
    const declared = collectSummaryDeclaredFloors(state, item, graph);
    return declared.maxFloor !== null && declared.maxFloor > activeScope.effectiveMaxFloor;
  };
  const overlayEntries = collectScopedOverlayEntries(state, { activeScope, chatList, chatIdentity });
  const overlayByHash = new Map();
  for (const ent of overlayEntries) {
    if (ent?.summaryHash) overlayByHash.set(ent.summaryHash, ent);
    if (ent?.hash) overlayByHash.set(ent.hash, ent);
  }
  const toRow = (item, kind, fromFloor) => {
    const status = getSummaryStatus(state, item, graph);
    const hashMatches = item?.hash ? graph.byHash.get(item.hash) : null;
    const node = (item?.id && graph.byKey.get(item.id)) || (hashMatches ? hashMatches.find(n => n.type === kind) : null);
    const ids = getFiniteMessageIds(item.sourceMessageIds || (Number.isFinite(item.messageId) ? [item.messageId] : []));
    const covered = kind === blockTypes.STORY
      ? graph.coveredStoryHashes.has(item.hash)
      : kind === blockTypes.STAGE
        ? graph.coveredStageHashes.has(item.hash)
        : graph.coveredEpicHashes.has(item.hash);
    const level = getSummaryLevel(item);
    const kindLabel = kind === blockTypes.EPIC ? getMultiSummaryLabel(level) : getKindLabel(kind);
    const edgeChildHashes = node ? (graph.edges.get(node.key) || []).map(c => c.hash).filter(Boolean) : [];
    const fallbackChildHashes = [...(item.sourceHashes || []), ...(item.sourceStageHashes || [])].filter(Boolean);
    const childHashes = unique(edgeChildHashes.length ? edgeChildHashes : fallbackChildHashes);
    const parentHashes = unique((node ? (graph.coveredBy.get(node.key) || []) : [])
      .map(pk => graph.byKey.get(pk)?.hash)
      .filter(Boolean));
    const ovEnt = item?.hash ? overlayByHash.get(item.hash) : null;
    const storyTime = String(ovEnt?.time || item.storyTime || '').trim();
    const location = String(ovEnt?.location || item.location || '').trim();
    const participants = Array.isArray(ovEnt?.participants) && ovEnt.participants.length
      ? ovEnt.participants.map(p => (typeof p === 'string' ? { name: p, role: '' } : { name: String(p?.name || ''), role: String(p?.role || '') })).filter(p => p.name)
      : [];
    const rowSwipeVariants = unique(ids.map(fl => {
      const msg = chatList[fl];
      return msg ? `${fl}:${getMessageVariantKey(msg)}` : '';
    }).filter(Boolean));
    const swipeVariant = rowSwipeVariants.join('|');
    const sourceRevision = getHash(`${item.hash || ''}|${item.updatedAt || ''}|${swipeVariant}`);
    return {
      id: item.id || '',
      key: node?.key || item.id || `${kind}:${item.hash}`,
      hash: item.hash,
      sourceRevision,
      swipeVariant,
      kind,
      level,
      kindLabel,
      title: cleanSummaryTitle(item.title || getBlockTitle(item.content || '', kindLabel), item.content || '', kindLabel, { userTitle: item.metadata?.userTitle || '', getBlockTitle }),
      content: String(item.content || ''),
      plain: toPlainPreview(getBlockPlainText(item.content || '') || stripHtml(item.content || ''), 240),
      ...(storyTime ? { storyTime } : {}),
      ...(location ? { location } : {}),
      ...(participants.length ? { participants } : {}),
      range: ids.length
        ? formatSourceRange(ids)
        : (item.externalImport || item.metadata?.externalImport
          ? '外部导入'
          : (item.carriedOver || item.metadata?.carriedOver ? '前情继承' : '')),
      carriedOver: !!(item.carriedOver || item.metadata?.carriedOver),
      externalImport: !!(item.externalImport || item.metadata?.externalImport),
      sourceMessageIds: ids,
      sourceStart: Number.isFinite(item.sourceStart) ? item.sourceStart : getSourceStart(ids),
      sourceEnd: Number.isFinite(item.sourceEnd) ? item.sourceEnd : getSourceEnd(ids),
      covered,
      childHashes,
      parentHashes,
      valid: status.valid !== false,
      statusReason: status.reason || '',
      createdAt: item.createdAt || '',
      updatedAt: item.updatedAt || '',
      sourceKind: item.sourceKind || item.metadata?.sourceKind || '',
      fromFloor,
    };
  };
  const rows = (kind, saved) => {
    const visibleSaved = saved.filter(item => !isHiddenFutureSummary(item));
    const hashes = new Set(visibleSaved.map(item => item.hash));
    return [
      ...state.blocks.filter(block => block.type === kind && !hashes.has(block.hash) && !isHiddenFutureSummary(block)).map(block => toRow(block, kind, true)),
      ...visibleSaved.map(item => toRow(item, kind, false)),
    ].sort((a, b) => (a.sourceStart || 0) - (b.sourceStart || 0));
  };
  return {
    story: rows(blockTypes.STORY, state.storySummaries || []),
    stage: rows(blockTypes.STAGE, state.stageSummaries || []),
    epic: rows(blockTypes.EPIC, state.epicSummaries || []),
  };
}

export function buildOverviewSections(sources = {}) {
  const sections = [
    { key: 'facts', label: '剧情事实', text: sources.facts || '' },
    { key: 'summary', label: '阶段/多次总结', text: sources.summary || '' },
    { key: 'memory', label: '近期剧情摘要', text: sources.memory || '' },
    { key: 'vector', label: '向量召回', text: sources.vector || '' },
    { key: 'time', label: '时间锚点', text: sources.time || '' },
    { key: 'rule', label: '注入框架与规则', text: sources.rule || '' },
  ].map(section => ({
    ...section,
    preview: cleanSectionPreview(section.text),
    tokens: roughTokens(section.text),
    chars: section.text.length,
  }));
  const totalTokens = sections.reduce((sum, s) => sum + s.tokens, 0);
  return { sections, totalTokens };
}

export function buildSnapshotDrafts(drafts = [], { blockTypes, getBlockTitle } = {}) {
  const getKindLabel = kind => getSummaryKindLabel(kind, blockTypes);
  return (drafts || []).map(draft => {
    const kindLabel = draft.kind === blockTypes.FACTS ? '剧情事实草案' : getKindLabel(draft.kind);
    const rawDraftTitle = draft.title || draft.metadata?.label || kindLabel;
    return {
      id: draft.id,
      kind: draft.kind,
      kindLabel,
      title: draft.kind === blockTypes.FACTS
        ? rawDraftTitle
        : cleanSummaryTitle(rawDraftTitle, draft.content || '', kindLabel, { userTitle: draft.metadata?.lockTitle ? draft.title : '', getBlockTitle }),
      content: String(draft.content || ''),
      range: formatSourceRange(getFiniteMessageIds(draft.sourceMessageIds || [])),
      trigger: draft.trigger || 'manual',
      createdAt: draft.createdAt || '',
      inputError: String(draft.metadata?.inputError || ''),
      isMissing: draft.trigger === 'missing_summary' || draft.trigger === 'missing_summary_batch' || draft.metadata?.isMissingSummary === true || draft.metadata?.appendMode === 'missing_summary',
      isFacts: draft.kind === blockTypes.FACTS,
      isPartialReview: Boolean(draft.metadata?.factsPartialReview),
      factsValidCount: Number(draft.metadata?.factsValidCount) || 0,
      factsPreviewSummary: draft.kind === blockTypes.FACTS && draft.metadata?.factsPreview ? summarizeFactsChanges(draft.metadata.factsPreview) : '',
      factsRepairs: Array.isArray(draft.metadata?.factsRepairs) ? draft.metadata.factsRepairs : [],
      factsQuarantined: Array.isArray(draft.metadata?.factsQuarantined) ? draft.metadata.factsQuarantined : [],
    };
  });
}

export function buildSnapshotEpistemicByPerson(validEps, cards = [], { explicitSnapshotPov = null } = {}) {
  if (!Array.isArray(validEps) || !validEps.length) return {};
  const povMode = explicitSnapshotPov ? 'character' : 'omniscient';
  const map = {};
  const personCards = (cards || []).filter(c => c && c.kind === 'person');
  const pushEp = (name, entry) => {
    const k = String(name || '').trim().toLowerCase();
    if (!k) return;
    if (!map[k]) map[k] = [];
    if (map[k].some(x => x.status === entry.status && x.text === entry.text)) return;
    if (map[k].length < 8) map[k].push(entry);
  };
  for (const card of personCards) {
    const terms = [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])].filter(Boolean);
    for (const ep of validEps) {
      const ev = evaluateEpistemicForPerson(ep, terms, { perspectiveMode: povMode });
      if (!ev) continue;
      pushEp(card.name, { status: ev.status, text: ev.text, hiddenPart: ev.hiddenPart || '', floor: ev.floor });
    }
  }
  for (const ep of validEps) {
    const names = new Set([
      ...(Array.isArray(ep.knowers) ? ep.knowers.map(k => k?.person) : []),
      ...(Array.isArray(ep.knownBy) ? ep.knownBy : []),
      ...(Array.isArray(ep.hiddenFrom) ? ep.hiddenFrom : []),
      ...(Array.isArray(ep.partialKnowers) ? ep.partialKnowers.map(p => p?.character || p?.name) : []),
    ].filter(Boolean));
    for (const who of names) {
      const ev = evaluateEpistemicForPerson(ep, [who], { perspectiveMode: povMode });
      if (ev) pushEp(who, { status: ev.status, text: ev.text, hiddenPart: ev.hiddenPart || '', floor: ev.floor });
    }
  }
  return map;
}

export function buildSnapshotFactCards(cards = [], { plannedCardIds = new Set(), sentCardIds = new Set() } = {}) {
  return (cards || []).map(card => ({
    id: card.id,
    kind: card.kind,
    kindLabel: factKindLabels[card.kind] || card.kind,
    name: card.name,
    aliases: card.aliases || [],
    triggers: card.triggers || [],
    relations: card.relations || [],
    fields: card.fields || {},
    userFields: card.userFields || [],
    confidence: card.confidence || '',
    fieldConfidence: card.fieldConfidence || {},
    fieldEvidence: card.fieldEvidence || {},
    milestones: allCardMilestones(card),
    status: card.status || 'active',
    pinned: !!card.pinned,
    carriedOver: !!card.carriedOver,
    floors: card.floors || [],
    evidenceFloors: card.evidenceFloors?.length ? card.evidenceFloors : (card.floors || []),
    updatedAt: card.updatedAt || '',
    updatedBy: card.updatedBy || '',
    injected: plannedCardIds.has(card.id),
    plannedInjected: plannedCardIds.has(card.id),
    sentInjected: sentCardIds.has(card.id),
  }));
}

export function buildSnapshotFactKindsMeta() {
  return factKinds.map(k => ({ id: k, label: factKindLabels[k], fields: factFields[k], hints: factFieldHints[k] }));
}

export function buildSnapshotVectorProjection(state, vector, {
  defaultVectorMemory,
  phoneEmbedReady = false,
  hierarchyStats = null,
  indexing = false,
  progress = null,
  sourceCount = 0,
  lastInjectedHits = null,
  formatRecallHits,
  toPlainPreview,
} = {}) {
  const hasLiveHits = Array.isArray(vector.lastHits) && vector.lastHits.length > 0;
  const liveSkipped = String(vector.lastRecallSkippedReason || '');
  const isPostReplyReset = !hasLiveHits && (
    !liveSkipped
    || liveSkipped === '召回来源已变化，请刷新后重新召回。'
    || liveSkipped.startsWith('索引待刷新：')
    || liveSkipped === '正文仍在更新，待稳定后自动刷新索引。'
  );
  const displayRecall = vector.enabled && isPostReplyReset && vector.lastDisplayRecall
    ? vector.lastDisplayRecall
    : null;
  const rawHits = displayRecall
    ? (displayRecall.hits || [])
    : ((vector.enabled && state.injection?.enabled !== false
      ? (lastInjectedHits ?? vector.lastHits ?? vector.lastRecallHits)
      : (vector.lastHits || vector.lastRecallHits)) || []);
  return {
    enabled: !!vector.enabled,
    autoIndex: vector.autoIndex !== false,
    autoRecall: vector.autoRecall !== false,
    embeddingProvider: vector.embeddingProvider || 'local',
    effectiveProvider: vector.embeddingProvider === 'phone'
      ? (phoneEmbedReady ? 'phone' : 'local')
      : (vector.embeddingProvider || 'local'),
    queryMode: vector.queryMode || defaultVectorMemory.queryMode,
    rerankEnabled: !!vector.rerankEnabled,
    graphRecallEnabled: vector.graphRecallEnabled !== false,
    sceneReadbackEnabled: !!vector.sceneReadbackEnabled,
    hierarchyRecallEnabled: !!vector.hierarchyRecallEnabled,
    temporalResolutionEnabled: !!vector.temporalResolutionEnabled,
    adaptiveSchedulingEnabled: !!vector.adaptiveSchedulingEnabled,
    summaryVeinsEnabled: !!vector.summaryVeinsEnabled,
    smartEnhanceEnabled: isSmartMemoryEnhanced(vector),
    recallStrategy: vector.recallStrategy === 'summary_first' ? 'summary_first' : 'balanced',
    hierarchyStats,
    topK: vector.topK ?? defaultVectorMemory.topK,
    maxInjectChars: vector.maxInjectChars ?? defaultVectorMemory.maxInjectChars,
    minScore: vector.minScore ?? defaultVectorMemory.minScore,
    keywordTriggers: vector.keywordTriggers || '',
    dirty: !!vector.dirty,
    dirtyReason: vector.dirtyReason || '',
    indexing,
    progress,
    indexedCount: (vector.records || []).length || Number(vector.localSidecar?.count || vector.sidecar?.count || 0),
    sourceCount,
    lastIndexAt: vector.lastIndexAt || '',
    lastIndexError: vector.lastIndexError || '',
    lastRecallAt: (displayRecall ? displayRecall.at : vector.lastRecallAt) || '',
    lastRecallQuery: (displayRecall ? displayRecall.query : vector.lastRecallQuery) || '',
    lastRewriteIntent: (displayRecall ? displayRecall.rewriteIntent : vector.lastRewriteIntent) || '',
    recallDiagnostics: vector.enabled ? vector.lastDisplayRecall?.diagnostics || null : null,
    lastRecallSkippedReason: displayRecall ? (displayRecall.skippedReason || '') : liveSkipped,
    lastRecallReused: !!(displayRecall ? displayRecall.reused : (hasLiveHits && vector.lastDisplayRecall?.reused)),
    graphFunnel: (displayRecall ? displayRecall.graphFunnel : vector.lastGraphFunnel) || null,
    hierarchyDiagnostics: (displayRecall ? displayRecall.hierarchyDiagnostics : vector.lastHierarchyDiagnostics) || null,
    temporalDiagnostics: (displayRecall ? displayRecall.temporalDiagnostics : vector.lastTemporalDiagnostics) || null,
    adaptiveDiagnostics: (displayRecall ? displayRecall.adaptiveDiagnostics : vector.lastAdaptiveDiagnostics) || null,
    recallTimings: (displayRecall ? displayRecall.timings : vector.lastRecallTimings) || null,
    lastInjectedMemoryText: String(state.generatedMemory || ''),
    lastRecallHits: formatRecallHits(state, rawHits).map(hit => ({
      id: hit.id,
      title: hit.title || `楼层 #${hit.messageId}`,
      messageId: hit.messageId,
      score: hit.rerankScore ?? hit.score ?? 0,
      similarity: hit.similarity ?? 0,
      lexicalScore: hit.lexicalScore ?? 0,
      graphScore: hit.graphScore ?? 0,
      graphHops: hit.graphHops ?? 0,
      graphPath: hit.graphPath || [],
      graphPathText: hit.graphPathText || '',
      ...(Number(hit.hierarchyScore || 0) > 0 || hit.hierarchyPathText ? {
        hierarchyScore: Number(Number(hit.hierarchyScore || 0).toFixed(4)),
        hierarchyPathText: hit.hierarchyPathText || '',
        hierarchyReason: hit.hierarchyReason || '',
        ...(hit.hierarchyExclusive === true ? { hierarchyExclusive: true } : {}),
      } : {}),
      ...(hit.temporalRole || hit.temporalTag || hit.temporalNote ? {
        ...(hit.temporalRole ? { temporalRole: String(hit.temporalRole) } : {}),
        ...(hit.temporalTag ? { temporalTag: String(hit.temporalTag) } : {}),
        ...(hit.temporalNote ? { temporalNote: String(hit.temporalNote) } : {}),
      } : {}),
      preview: hit.preview || toPlainPreview(hit.text || '', 200),
      text: hit.text || '',
      ...recallDisplayDetails(hit),
      matchedTerms: hit.matchedTerms || [],
      matchedKeywords: hit.matchedKeywords || [],
      decisionReason: hit.decisionReason || '',
      recallTier: hit.recallTier || '',
      ...(hit.budgetFallbackFromFull ? { budgetFallbackFromFull: true } : {}),
      ...(hit.isFactMilestone ? { isFactMilestone: true, immutable: !!hit.immutable } : {}),
      ...(hit.isDerivedStateChain ? { isDerivedStateChain: true } : {}),
      ...(hit.isSceneReadback ? {
        isSceneReadback: true,
        anchorFloor: hit.anchorFloor,
        sourceFloors: Array.isArray(hit.sourceFloors) ? [...hit.sourceFloors] : [],
        sceneComplete: !!hit.sceneComplete,
        ...(hit.degradedFromFullScene ? { degradedFromFullScene: true } : {}),
        ...(hit.sceneReadback ? { sceneReadback: hit.sceneReadback } : {}),
      } : {}),
    })),
  };
}

export function buildSnapshotSettingsPayload(state, factsData, vector, {
  defaultState,
  defaultScanRules,
  defaultAutomation,
  defaultVectorMemory,
  defaultStoryGenerationPrompt,
  defaultStageGenerationPrompt,
  defaultEpicGenerationPrompt,
  defaultFactsPrompt,
} = {}) {
  return {
    workflowMode: state.workflowMode,
    memoryStrategy: state.memoryStrategy,
    scanRules: clone(state.scanRules || defaultScanRules),
    turnSummary: clone(state.turnSummary || defaultState.turnSummary),
    inlineGeneration: clone(state.inlineGeneration || defaultState.inlineGeneration),
    automation: {
      summarySource: state.automation?.summarySource,
      epicMode: mergeMode(state.automation || {}),
      enabled: Boolean(state.automation?.enabled ?? state.automation?.autoSummary),
      autoSummary: Boolean(state.automation?.enabled ?? state.automation?.autoSummary),
      mode: state.automation?.mode || (state.automation?.autoCommit ? 'commit_hide' : defaultAutomation.mode),
      autoCommit: state.automation?.mode ? ['commit_hide', 'commit'].includes(state.automation.mode) : !!state.automation?.autoCommit,
      hideOnCommit: state.automation?.hideOnCommit !== undefined ? !!state.automation.hideOnCommit : state.automation?.mode === 'commit_hide',
      autoHideCovered: !!state.automation?.autoHideCovered,
      autoHidePreserveRecent: state.automation?.autoHidePreserveRecent ?? defaultAutomation.autoHidePreserveRecent,
      epicEnabled: state.automation?.epicEnabled !== false,
      epicAfterStages: state.automation?.epicAfterStages ?? defaultAutomation.epicAfterStages,
      triggerType: state.automation?.triggerType || 'floors',
      floorInterval: state.automation?.floorInterval ?? defaultAutomation.floorInterval,
      charInterval: state.automation?.charInterval ?? 6000,
      stageBatchSize: state.automation?.stageBatchSize ?? 10,
      epicBatchSize: state.automation?.epicBatchSize ?? 5,
      apiProvider: state.automation?.apiProvider || 'tavern',
      customApi: {
        baseUrl: state.automation?.customApi?.baseUrl || '',
        model: state.automation?.customApi?.model || '',
        hasKey: Boolean(state.automation?.customApi?.apiKey),
        viaTavern: !!state.automation?.customApi?.viaTavern,
        disableThinking: state.automation?.customApi?.disableThinking !== false,
        temperature: state.automation?.customApi?.temperature ?? defaultAutomation.customApi.temperature,
        maxTokens: state.automation?.customApi?.maxTokens ?? defaultAutomation.customApi.maxTokens,
      },
    },
    injection: clone(state.injection || defaultState.injection),
    sendTrim: clone(state.sendTrim || defaultState.sendTrim),
    autoHideRecent: clone(state.autoHideRecent || defaultState.autoHideRecent),
    generationPrompts: {
      summaryLength: state.generationPrompts?.summaryLength === 'standard'
        ? 'balanced'
        : (state.generationPrompts?.summaryLength || 'balanced'),
      story: state.generationPrompts?.story || defaultStoryGenerationPrompt,
      stage: state.generationPrompts?.stage || defaultStageGenerationPrompt,
      epic: state.generationPrompts?.epic || defaultEpicGenerationPrompt,
      facts: state.generationPrompts?.facts || defaultFactsPrompt,
    },
    facts: clone(factsData.settings),
    vector: {
      enabled: !!vector.enabled,
      autoIndex: vector.autoIndex !== false,
      autoRecall: vector.autoRecall !== false,
      embeddingProvider: vector.embeddingProvider || 'local',
      queryMode: vector.queryMode || defaultVectorMemory.queryMode,
      queryRewriteProvider: vector.queryRewriteProvider || defaultVectorMemory.queryRewriteProvider,
      rerankEnabled: !!vector.rerankEnabled,
      graphRecallEnabled: vector.graphRecallEnabled !== false,
      sceneReadbackEnabled: !!vector.sceneReadbackEnabled,
      hierarchyRecallEnabled: !!vector.hierarchyRecallEnabled,
      temporalResolutionEnabled: !!vector.temporalResolutionEnabled,
      adaptiveSchedulingEnabled: !!vector.adaptiveSchedulingEnabled,
      summaryVeinsEnabled: !!vector.summaryVeinsEnabled,
      smartEnhanceEnabled: isSmartMemoryEnhanced(vector),
      recallStrategy: vector.recallStrategy === 'summary_first' ? 'summary_first' : 'balanced',
      topK: vector.topK ?? defaultVectorMemory.topK,
      maxInjectChars: vector.maxInjectChars ?? defaultVectorMemory.maxInjectChars,
      minScore: vector.minScore ?? defaultVectorMemory.minScore,
      keywordTriggers: vector.keywordTriggers || '',
      customApi: {
        baseUrl: vector.customApi?.baseUrl || '',
        model: vector.customApi?.model || '',
        limits: normalizeEmbedLimits(vector.customApi?.limits),
        hasKey: Boolean(vector.customApi?.apiKey),
      },
      queryCustomApi: {
        baseUrl: vector.queryCustomApi?.baseUrl || '',
        model: vector.queryCustomApi?.model || '',
        hasKey: Boolean(vector.queryCustomApi?.apiKey),
      },
      rerankCustomApi: {
        source: vector.rerankCustomApi?.source || (vector.rerankCustomApi?.baseUrl ? 'custom' : 'embedding'),
        baseUrl: vector.rerankCustomApi?.baseUrl || '',
        model: vector.rerankCustomApi?.model || '',
        hasKey: Boolean(vector.rerankCustomApi?.apiKey),
      },
    },
  };
}
