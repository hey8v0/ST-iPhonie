// Pure display snapshot, hit serialization, and milestone time formatting extracted from vector-memory-service.js (6A).
// Stateless helpers with explicit inputs; no host/chat globals or cache singletons.
import { getClippedVectorText } from './storage.js';
import { recallDisplayDetails } from './recall-plan.js';
import { displayMilestoneHit } from './milestone-time.js';
import { resolveFloorStoryTime } from '../facts/scene-frame.js';

export function buildDisplayRecallSnapshot(state, hits = [], extra = {}, { toPlainPreview } = {}) {
    const list = Array.isArray(hits) ? hits : [];
    const previewFn = typeof toPlainPreview === 'function' ? toPlainPreview : (v => String(v || '').slice(0, 200));
    return {
        hits: list.map(hit => ({
            id: hit.id,
            title: hit.title || `楼层 #${hit.messageId}`,
            messageId: hit.messageId,
            score: hit.rerankScore ?? hit.score ?? 0,
            rerankScore: hit.rerankScore ?? hit.score ?? 0,
            similarity: hit.similarity ?? 0,
            lexicalScore: hit.lexicalScore ?? 0,
            graphScore: hit.graphScore ?? 0,
            graphHops: hit.graphHops ?? 0,
            graphPath: Array.isArray(hit.graphPath) ? hit.graphPath.slice(0, 6) : [],
            graphPathText: typeof hit.graphPathText === 'string' ? hit.graphPathText : '',
            ...(Number(hit.hierarchyScore || 0) > 0 || hit.hierarchyPathText ? {
                hierarchyScore: Number(Number(hit.hierarchyScore || 0).toFixed(4)),
                hierarchyPathText: String(hit.hierarchyPathText || ''),
                hierarchyReason: String(hit.hierarchyReason || ''),
                ...(hit.hierarchyExclusive === true ? { hierarchyExclusive: true } : {}),
            } : {}),
            ...(hit.temporalRole || hit.temporalTag || hit.temporalNote ? {
                ...(hit.temporalRole ? { temporalRole: String(hit.temporalRole) } : {}),
                ...(hit.temporalTag ? { temporalTag: String(hit.temporalTag) } : {}),
                ...(hit.temporalNote ? { temporalNote: String(hit.temporalNote) } : {}),
            } : {}),
            preview: hit.preview || previewFn(hit.text || '', 200),
            text: hit.text || '',
            ...recallDisplayDetails(hit),
            matchedTerms: Array.isArray(hit.matchedTerms) ? hit.matchedTerms.slice(0, 8) : [],
            matchedKeywords: Array.isArray(hit.matchedKeywords) ? hit.matchedKeywords.slice(0, 8) : [],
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
        query: String(state.vectorMemory?.lastRecallQuery || ''),
        rewriteIntent: String(state.vectorMemory?.lastRewriteIntent || ''),
        diagnostics: extra.diagnostics || null,
        graphFunnel: state.vectorMemory?.lastGraphFunnel ? { ...state.vectorMemory.lastGraphFunnel } : null,
        hierarchyDiagnostics: state.vectorMemory?.lastHierarchyDiagnostics ? { ...state.vectorMemory.lastHierarchyDiagnostics } : null,
        temporalDiagnostics: state.vectorMemory?.lastTemporalDiagnostics ? { ...state.vectorMemory.lastTemporalDiagnostics } : null,
        adaptiveDiagnostics: state.vectorMemory?.lastAdaptiveDiagnostics ? { ...state.vectorMemory.lastAdaptiveDiagnostics } : null,
        recallTrace: state.vectorMemory?.lastRecallTrace ? { ...state.vectorMemory.lastRecallTrace } : null,
        timings: state.vectorMemory?.lastRecallTimings ? { ...state.vectorMemory.lastRecallTimings } : null,
        skippedReason: extra.skippedReason !== undefined
            ? String(extra.skippedReason || '')
            : String(state.vectorMemory?.lastRecallSkippedReason || ''),
        at: String(extra.at || state.vectorMemory?.lastRecallAt || new Date().toISOString()),
        ...(extra.reused ? { reused: true } : {}),
    };
}

export function serializeVectorRecallItem(item, options = {}, { toPlainPreview } = {}) {
    const previewFn = typeof toPlainPreview === 'function' ? toPlainPreview : (v => String(v || '').slice(0, 220));
    const score = Number((item.rerankScore ?? item.score ?? 0).toFixed(4));
    const similarity = Number((item.embeddingScore ?? item.similarity ?? 0).toFixed(4));
    return {
        id: item.id,
        kind: item.kind || 'message',
        recallTier: options.recallTier || item.recallTier || '',
        messageId: item.messageId,
        chunkIndex: item.chunkIndex,
        sourceTextStart: item.sourceTextStart,
        sourceTextEnd: item.sourceTextEnd,
        role: item.role,
        isHidden: !!item.isHidden,
        isSavedSummary: !!item.isSavedSummary,
        ...(item.isEventProjection ? {
            isEventProjection: true,
            eventId: item.eventId || '',
            summaryKey: item.summaryKey || '',
            ...(item.sourceRevision ? { sourceRevision: item.sourceRevision } : {}),
            ...(item.privacyRestricted ? { privacyRestricted: true } : {}),
        } : {}),
        ...(item.isFactMilestone ? { isFactMilestone: true, cardId: item.cardId || '', milestoneId: item.milestoneId || '', ...(item.milestoneBodyHash ? { milestoneBodyHash: item.milestoneBodyHash } : {}), ...(item.immutable ? { immutable: true } : {}) } : {}),
        ...(item.isDerivedStateChain ? { isDerivedStateChain: true } : {}),
        ...(item.isOpenMatter ? { isOpenMatter: true } : {}),
        summaryType: item.summaryType || '',
        guaranteed: item.guaranteed || '',
        factsHint: !!item.factsHint,
        causalHit: !!item.causalHit,
        ...(item.causalExpansion ? { causalExpansion: true } : {}),
        graphRelation: item.graphRelation === true,
        ...(item.hierarchyRelation === true ? { hierarchyRelation: true } : {}),
        ...(item.hierarchyGrounded === true ? { hierarchyGrounded: true } : {}),
        ...(item.hierarchyExclusive === true ? { hierarchyExclusive: true } : {}),
        ...(Number(item.hierarchyScore || 0) > 0 || item.hierarchyPathText ? {
            hierarchyRank: Number(item.hierarchyRank || 0),
            hierarchyScore: Number(Number(item.hierarchyScore || 0).toFixed(4)),
            hierarchyPaths: Array.isArray(item.hierarchyPaths) ? item.hierarchyPaths.slice(0, 6) : [],
            hierarchyPathText: String(item.hierarchyPathText || ''),
            hierarchyReason: String(item.hierarchyReason || ''),
        } : {}),
        ...(item.temporalRole || item.temporalTag || item.temporalNote ? {
            ...(item.temporalRole ? { temporalRole: String(item.temporalRole) } : {}),
            ...(item.temporalTag ? { temporalTag: String(item.temporalTag) } : {}),
            ...(item.temporalNote ? { temporalNote: String(item.temporalNote) } : {}),
        } : {}),
        lexicalEvidence: item.lexicalEvidence === true,
        vectorEvidence: item.vectorEvidence === true,
        ...(item.weakHintOnly ? { weakHintOnly: true } : {}),
        ...(item.summaryText ? { summaryText: options.summaryTextLimit ? getClippedVectorText(item.summaryText, Number(options.summaryTextLimit)) : String(item.summaryText) } : {}),
        ...(item.summaryTitle ? { summaryTitle: String(item.summaryTitle) } : {}),
        ...(typeof item.summaryFallbackAllowed === 'boolean' ? { summaryFallbackAllowed: item.summaryFallbackAllowed } : {}),
        ...(Number.isInteger(item.maxSummaryRecall) && item.maxSummaryRecall >= 0 ? { maxSummaryRecall: item.maxSummaryRecall } : {}),
        ...(item.budgetFallbackFromFull ? { budgetFallbackFromFull: true } : {}),
        ...(item.isSceneReadback ? {
            isSceneReadback: true,
            anchorFloor: item.anchorFloor,
            sourceFloors: Array.isArray(item.sourceFloors) ? [...item.sourceFloors] : [],
            sceneComplete: !!item.sceneComplete,
            ...(item.degradedFromFullScene ? { degradedFromFullScene: true } : {}),
            ...(item.sceneReadback ? { sceneReadback: item.sceneReadback } : {}),
            ...(item.floorFingerprints ? { floorFingerprints: item.floorFingerprints } : {}),
            ...(item.cleaningKey ? { cleaningKey: item.cleaningKey } : {}),
            ...(item.historyAnchor ? { historyAnchor: item.historyAnchor } : {}),
            ...(item.sourceChatIdentity ? { sourceChatIdentity: item.sourceChatIdentity } : {}),
        } : {}),
        title: item.title || `楼层 ${item.messageId}`,
        text: getClippedVectorText(item.text || item.summary || '', Number(options.textLimit || 480)),
        preview: previewFn(item.preview || item.text || item.summary || '', Number(options.previewLimit || 220)),
        matchedText: getClippedVectorText(item.matchedText || item.text || '', 360),
        matchedChunks: item.matchedChunks || 1,
        keywordHits: item.keywordHitsTotal || item.keywordHits || 0,
        lexicalScore: Number((item.lexicalScore || 0).toFixed(4)),
        graphScore: Number((item.graphScore || 0).toFixed(4)),
        graphHops: Number.isInteger(item.graphHops) ? item.graphHops : 0,
        graphPath: Array.isArray(item.graphPath) ? item.graphPath.slice(0, 6) : [],
        graphPathText: typeof item.graphPathText === 'string' ? item.graphPathText : '',
        matchedTerms: Array.isArray(item.matchedTerms) ? item.matchedTerms.slice(0, 8) : [],
        matchedPhrases: Array.isArray(item.matchedPhrases) ? item.matchedPhrases.slice(0, 8) : [],
        matchedKeywords: Array.isArray(item.matchedKeywords) ? item.matchedKeywords.slice(0, 8) : [],
        decisionReason: item.decisionReason || '',
        truncated: !!item.truncated,
        score,
        similarity,
        rerankScore: Number((item.rerankScore ?? score).toFixed(4)),
        ...(item.apiRerankScore != null ? { apiRerankScore: Number(Number(item.apiRerankScore).toFixed(4)) } : {}),
    };
}

export function formatRecallHitsWithChat(state, hits, chat = []) {
    const times = new Map();
    const resolve = floor => {
        if (!times.has(floor)) times.set(floor, resolveFloorStoryTime(state, floor, chat));
        return times.get(floor);
    };
    return hits.map(hit => displayMilestoneHit(hit, resolve));
}
