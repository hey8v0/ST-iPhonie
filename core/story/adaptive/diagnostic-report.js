/**
 * Phase 3C Section 五: Local-Only Privacy-Safe Diagnostic Report Builder.
 *
 * Hard security & privacy invariants:
 * - Pure client-side data formatting: ZERO network requests, ZERO auto-upload.
 * - ALWAYS strips API keys, auth headers, bearer tokens, cookies, passwords, custom API URLs/secrets,
 *   even when `includePrivateProse === true`.
 * - By default (`includePrivateProse === false`), redacts ALL raw story prose, user/assistant chat lines,
 *   raw query text, recalled hit texts/previews, and final injected memory text into length placeholders,
 *   while retaining full structured telemetry (intent, need gate, clues count, topic inheritance flags,
 *   channel contributions, candidates & drop reasons, hard vs actual budget, temporal/scene selection,
 *   and 16-stage timing breakdown).
 *
 * Pure module: no DOM, no host, no persistence.
 */

const SENSITIVE_KEY_RE = /^(?:credentials?$|.*(?:api[_-]?key|apikey|token|secret|auth|authorization|bearer|cookie|password|passwd|private[_-]?key|headers?|session[_-]?id|base[_-]?url|custom[_-]?url|api[_-]?url|proxy[_-]?url|endpoint|customApi|queryCustomApi|rerankCustomApi|fallbackApi|backupApi|backupEndpoints).*)$/i;
const SENSITIVE_VALUE_RE = /(?:\b(?:sk-[a-zA-Z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/=-]{6,}|Basic\s+[A-Za-z0-9+/=]{8,}|ghp_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})\b|(?:Authorization|Cookie|Set-Cookie|X-Api-Key)\s*[:=]\s*[^\n;,]+|(?:session_?id|api_?key|access_?token|auth_?token)\s*=\s*[^\s;,&"']+|https?:\/\/[^\s"'<>|]+)/gi;

function redactPlaceholder(text = '', label = '正文') {
    const len = String(text || '').length;
    return len > 0 ? `[已脱敏·${label}未导出，共 ${len} 字]` : '';
}

function scrubStringSecrets(value, extraSecrets = []) {
    let out = String(value ?? '').replace(SENSITIVE_VALUE_RE, '[REDACTED_CREDENTIAL]');
    if (Array.isArray(extraSecrets) && extraSecrets.length) {
        for (const secret of extraSecrets) {
            if (typeof secret !== 'string' || secret.length < 4) continue;
            if (out.includes(secret)) out = out.split(secret).join('[REDACTED_CREDENTIAL]');
            const encoded = encodeURIComponent(secret);
            if (encoded !== secret && out.includes(encoded)) out = out.split(encoded).join('[REDACTED_CREDENTIAL]');
        }
    }
    return out;
}

/**
 * Strips private character/entity/clue names embedded inside reason strings when `includePrivateProse === false`.
 */
function redactPrivateReason(reason = '') {
    let s = scrubStringSecrets(reason);
    if (!s) return '';
    // Strip quoted entity/topic names like 「独孤青霜」
    s = s.replace(/[「『“"][^「」『』“”"\n]{1,60}[」』”"]/g, '「[已脱敏]」');
    // Strip parenthesized entity/clue/unseen-term enumerations in diagnostic reason strings
    s = s.replace(/(提及低频历史实体|动作\/叙述命中低频历史线索|涉及高区分度实体|继承近期话题|前提事件关键词|因果扩展|点名或触发|存在未决事实冲突)\s*[（(][^）)\n]{1,120}[）)]/g, '$1（[已脱敏]）');
    return s;
}

/**
 * Recursively removes any sensitive keys or credential-like string patterns from arbitrary JSON-like data.
 */
export function stripSensitiveCredentials(input, depth = 0, extraSecrets = []) {
    if (depth > 12) return '[TRUNCATED_DEPTH]';
    if (input === null || input === undefined) return input;
    if (typeof input === 'string') return scrubStringSecrets(input, extraSecrets);
    if (typeof input === 'number' || typeof input === 'boolean') return input;
    if (Array.isArray(input)) {
        return input.map(item => stripSensitiveCredentials(item, depth + 1, extraSecrets));
    }
    if (typeof input === 'object') {
        const out = {};
        for (const [key, val] of Object.entries(input)) {
            if (SENSITIVE_KEY_RE.test(key)) continue;
            out[key] = stripSensitiveCredentials(val, depth + 1, extraSecrets);
        }
        return out;
    }
    return undefined;
}

/**
 * Builds a complete, reproducible Phase 3C local diagnostic report JSON object from a Story snapshot.
 */
export function buildLocalDiagnosticReport({
    snapshot = {},
    includePrivateProse = false,
    exportedAt = new Date().toISOString(),
    extraSecrets = [],
} = {}) {
    const snap = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const vec = snap.vector && typeof snap.vector === 'object' ? snap.vector : {};
    const settingsVec = snap.settings?.vector && typeof snap.settings.vector === 'object' ? snap.settings.vector : {};
    const adapt = vec.adaptiveDiagnostics && typeof vec.adaptiveDiagnostics === 'object' ? vec.adaptiveDiagnostics : null;
    const temp = vec.temporalDiagnostics && typeof vec.temporalDiagnostics === 'object' ? vec.temporalDiagnostics : null;
    const hier = vec.hierarchyDiagnostics && typeof vec.hierarchyDiagnostics === 'object' ? vec.hierarchyDiagnostics : null;
    const graph = vec.graphFunnel && typeof vec.graphFunnel === 'object' ? vec.graphFunnel : null;
    const timings = vec.recallTimings || adapt?.timings || null;
    const hits = Array.isArray(vec.lastRecallHits) ? vec.lastRecallHits : [];
    const rawMemory = String(vec.lastInjectedMemoryText || snap.injectionPreview || '');
    const allowProse = includePrivateProse === true;
    const observationLayer = snap.observationLayer
        || (snap.hasCapturedRequestPayload ? 'captured_request_payload' : (rawMemory ? 'extension_slot_only' : 'unknown'));
    const deliveryTrace = vec.recallDiagnostics?.deliveryTrace || null;
    const deliveryDecisions = deliveryTrace ? {
        summaries: (Array.isArray(deliveryTrace.summaries) ? deliveryTrace.summaries : []).map(s => ({
            type: String(s.type || ''),
            floor: Number.isInteger(Number(s.floor)) ? Number(s.floor) : null,
            status: String(s.status || ''),
            reason: allowProse ? scrubStringSecrets(s.reason || '') : redactPrivateReason(s.reason || ''),
            ...(allowProse ? { title: String(s.title || '') } : {}),
        })),
        vectorHits: (Array.isArray(deliveryTrace.vectorHits) ? deliveryTrace.vectorHits : []).map(v => ({
            floor: Number.isInteger(Number(v.floor)) ? Number(v.floor) : null,
            tier: String(v.tier || ''),
            status: String(v.status || ''),
            reason: allowProse ? scrubStringSecrets(v.reason || '') : redactPrivateReason(v.reason || ''),
            ...(allowProse ? { title: String(v.title || '') } : {}),
        })),
    } : null;

    const sanitizeTopicInheritance = ti => {
        if (!ti || typeof ti !== 'object') return null;
        return {
            inherited: !!ti.inherited,
            triggerPhrase: allowProse ? String(ti.triggerPhrase || '') : (ti.triggerPhrase ? '[已触发指代衔接]' : ''),
            inheritedEntityCount: Array.isArray(ti.inheritedEntities) ? ti.inheritedEntities.length : 0,
            ...(allowProse ? {
                inheritedEntities: Array.isArray(ti.inheritedEntities) ? ti.inheritedEntities : [],
                inheritedTopicText: String(ti.inheritedTopicText || ''),
                earlierQuestionPreserved: String(ti.earlierQuestionPreserved || ''),
            } : {
                inheritedTopicText: redactPlaceholder(ti.inheritedTopicText, '话题锚点'),
            }),
            sourceRole: String(ti.sourceRole || ''),
            topicSwitched: !!ti.topicSwitched,
            topicSwitchReason: String(ti.topicSwitchReason || ''),
            earlierUserDetached: !!ti.earlierUserDetached,
        };
    };

    const report = {
        schema: 'st-iphonie-story-diagnostics-v3c',
        exportedAt: String(exportedAt || new Date().toISOString()),
        privacy: {
            localOnly: true,
            autoUpload: false,
            credentialsStripped: true,
            includePrivateProse: allowProse,
        },
        observationLayer,
        environment: {
            mode: String(snap.mode || ''),
            activated: !!snap.activated,
            indexedCount: Number(vec.indexedCount || 0),
            sourceFloors: Number(vec.sourceCount || 0),
            effectiveProvider: String(vec.effectiveProvider || 'local'),
            switches: {
                vectorEnabled: !!vec.enabled,
                autoRecall: vec.autoRecall !== false,
                autoIndex: vec.autoIndex !== false,
                queryMode: String(vec.queryMode || 'off'),
                rerankEnabled: !!vec.rerankEnabled,
                graphRecallEnabled: vec.graphRecallEnabled !== false,
                sceneReadbackEnabled: !!vec.sceneReadbackEnabled,
                hierarchyRecallEnabled: !!vec.hierarchyRecallEnabled,
                temporalResolutionEnabled: !!vec.temporalResolutionEnabled,
                adaptiveSchedulingEnabled: !!vec.adaptiveSchedulingEnabled,
                summaryVeinsEnabled: !!vec.summaryVeinsEnabled,
                recallStrategy: vec.recallStrategy === 'summary_first' ? 'summary_first' : 'balanced',
                memoryExpressionMode: vec.memoryExpressionMode === 'legacy' ? 'legacy' : 'structured',
            },
            limits: {
                topK: Number(vec.topK ?? settingsVec.topK ?? 8),
                maxInjectChars: Number(vec.maxInjectChars ?? settingsVec.maxInjectChars ?? 26000),
                memoryBudgetChars: Number(snap.settings?.injection?.memoryBudgetChars ?? 0),
            },
        },
        recall: {
            at: String(vec.lastRecallAt || ''),
            reused: !!vec.lastRecallReused,
            skippedReason: allowProse
                ? scrubStringSecrets(vec.lastRecallSkippedReason || '')
                : redactPrivateReason(vec.lastRecallSkippedReason || ''),
            query: allowProse
                ? String(vec.lastRecallQuery || vec.lastRewriteIntent || '')
                : redactPlaceholder(vec.lastRecallQuery || vec.lastRewriteIntent, '查询句'),
            queriesCount: Array.isArray(vec.recallDiagnostics?.queries) ? vec.recallDiagnostics.queries.length : 0,
            ...(vec.recallDiagnostics?.deliveryTrace?.counts ? { deliveryCounts: { ...vec.recallDiagnostics.deliveryTrace.counts } } : {}),
            ...(deliveryDecisions ? { deliveryDecisions } : {}),
            ...(allowProse && Array.isArray(vec.recallDiagnostics?.queries) ? { queries: vec.recallDiagnostics.queries } : {}),
            intent: String(adapt?.intent || temp?.primaryIntent || 'general'),
            needJudgment: adapt ? {
                level: adapt.needLevel,
                label: adapt.needLabel,
                needScore: adapt.needScore,
                shouldRecall: !!adapt.shouldRecall,
                skipReason: allowProse ? scrubStringSecrets(adapt.skipReason || '') : redactPrivateReason(adapt.skipReason || ''),
                reasons: Array.isArray(adapt.needReasons)
                    ? (allowProse ? adapt.needReasons.map(scrubStringSecrets) : adapt.needReasons.map(redactPrivateReason))
                    : [],
            } : null,
            clues: adapt ? {
                primaryCount: Array.isArray(adapt.primaryClues) ? adapt.primaryClues.length : 0,
                weakCount: Array.isArray(adapt.weakClues) ? adapt.weakClues.length : 0,
                ...(allowProse ? {
                    primaryClues: adapt.primaryClues || [],
                    weakClues: adapt.weakClues || [],
                } : {}),
            } : null,
            topicInheritance: sanitizeTopicInheritance(adapt?.topicInheritance),
            falsePremise: adapt?.falsePremise ? {
                detected: !!adapt.falsePremise.detected,
                downgradedCount: Number(adapt.falsePremise.downgradedCount || 0),
                unseenTermCount: Array.isArray(adapt.falsePremise.unseenTerms) ? adapt.falsePremise.unseenTerms.length : 0,
                ...(allowProse ? {
                    reason: String(adapt.falsePremise.reason || ''),
                    unseenTerms: adapt.falsePremise.unseenTerms || [],
                } : {}),
            } : null,
            turnDedupe: adapt?.turnDedupe ? {
                enabled: !!adapt.turnDedupe.enabled,
                windowTurns: Number(adapt.turnDedupe.windowTurns || 0),
                dedupedCount: Number(adapt.turnDedupe.dedupedCount || 0),
                bypassedCount: Number(adapt.turnDedupe.bypassedCount || 0),
                dedupedFloors: (adapt.turnDedupe.dedupedItems || []).map(x => ({ floor: x.floor, ageTurns: x.ageTurns, prevTier: x.prevTier })),
                bypassedReasons: (adapt.turnDedupe.bypassedItems || []).map(x => ({ floor: x.floor, reason: x.reason })),
            } : null,
            channelContributions: adapt?.channelContributions || {
                bm25: hits.filter(h => Number(h?.lexicalScore || 0) > 0).length,
                vector: hits.filter(h => Number(h?.similarity || 0) > 0).length,
                ppr: hits.filter(h => Number(h?.graphScore || 0) > 0).length,
                hierarchy: hits.filter(h => Number(h?.hierarchyScore || 0) > 0).length,
                temporal: hits.filter(h => Boolean(h?.temporalRole || h?.temporalTag)).length,
                stateChain: hits.filter(h => h?.isDerivedStateChain === true).length,
                sceneReadback: hits.filter(h => h?.isSceneReadback === true).length,
            },
            budget: {
                hardLimits: adapt?.budget?.hardLimits || {
                    maxFull: null,
                    maxSummary: null,
                    capChars: Number(vec.maxInjectChars ?? 26000),
                },
                targetLimits: adapt?.budget?.targetLimits || null,
                granularityMode: String(adapt?.budget?.granularityMode || 'standard'),
                budgetRatio: Number(adapt?.budget?.budgetRatio ?? 1),
                sceneDepthCap: adapt?.budget?.sceneDepthCap ?? null,
                distinctClusters: Number(adapt?.budget?.distinctClusters || 0),
                reason: String(adapt?.budget?.reason || ''),
                actualInjectedCount: Number(adapt?.actualInjectedCount ?? hits.length),
                actualInjectedChars: Number(adapt?.actualInjectedChars ?? hits.reduce((s, h) => s + String(h?.text || '').length, 0)),
                budgetDroppedCount: Number(adapt?.budgetDroppedCount || 0),
                totalMemoryChars: Number(adapt?.totalMemoryChars ?? rawMemory.length),
            },
            temporalAndScene: {
                temporal: temp ? {
                    primaryIntent: temp.primaryIntent,
                    perspectiveMode: temp.perspectiveMode,
                    chainCount: Number(temp.chainCount || 0),
                    transitionChainCount: Number(temp.transitionChainCount || 0),
                    resolvedConflictCount: Number(temp.resolvedConflictCount || 0),
                    suppressedRumorCount: Number(temp.suppressedRumorCount || 0),
                    openDisputeCount: Number(temp.openDisputeCount || 0),
                    perspectiveFilteredCount: Number(temp.perspectiveFilteredCount || 0),
                    injectedTaggedCount: Number(temp.injectedTaggedCount || 0),
                    elapsedMs: Number(temp.elapsedMs || 0),
                } : null,
                hierarchy: hier ? {
                    buildMode: hier.buildMode,
                    buildMs: Number(hier.buildMs || 0),
                    searchMs: Number(hier.searchMs || 0),
                    matchedChapterCount: Array.isArray(hier.matchedChapters) ? hier.matchedChapters.length : 0,
                    matchedSceneCount: Array.isArray(hier.matchedScenes) ? hier.matchedScenes.length : 0,
                    actualInjectedCount: Number(hier.actualInjectedCount ?? hier.plannedInjectedCount ?? 0),
                    exclusiveContributionRate: Number(hier.exclusiveContributionRate || 0),
                } : null,
                graphFunnel: graph ? {
                    graphHitCount: Number(graph.graphHitCount || 0),
                    candidateKeptCount: Number(graph.candidateKeptCount || 0),
                    groupKeptCount: Number(graph.groupKeptCount || 0),
                    injectedCount: Number(graph.injectedCount || 0),
                    pprExclusiveInjectedCount: Number(graph.pprExclusiveInjectedCount || 0),
                    sceneReadbackCount: Number(graph.sceneReadbackCount || 0),
                    sceneExpandedFloorCount: Number(graph.sceneExpandedFloorCount || 0),
                    pprMs: Number(graph.pprMs || 0),
                } : null,
            },
            candidates: {
                selected: hits.map(h => ({
                    floor: Number.isInteger(Number(h.messageId)) ? Number(h.messageId) : null,
                    tier: h.isDerivedStateChain ? 'state_chain' : (h.isSceneReadback ? 'scene' : (h.recallTier || 'summary')),
                    score: Number(h.score ?? h.rerankScore ?? 0),
                    similarity: Number(h.similarity || 0),
                    lexicalScore: Number(h.lexicalScore || 0),
                    graphScore: Number(h.graphScore || 0),
                    hierarchyScore: Number(h.hierarchyScore || 0),
                    temporalRole: String(h.temporalRole || ''),
                    temporalTag: String(h.temporalTag || ''),
                    sourceFloors: Array.isArray(h.sourceFloors) ? h.sourceFloors : undefined,
                    decisionReason: allowProse ? scrubStringSecrets(h.decisionReason || '') : redactPrivateReason(h.decisionReason || ''),
                    textChars: String(h.text || '').length,
                    ...(allowProse ? {
                        title: String(h.title || ''),
                        text: String(h.text || ''),
                    } : {
                        text: redactPlaceholder(h.text, '召回正文'),
                    }),
                })),
                dropped: (adapt?.droppedCandidates || []).map(d => ({
                    floor: d.floor ?? null,
                    score: Number(d.score || 0),
                    reason: allowProse ? scrubStringSecrets(d.reason || '') : redactPrivateReason(d.reason || ''),
                    ...(allowProse ? { title: String(d.title || '') } : {}),
                })),
            },
            timings: timings ? { ...timings } : null,
            finalInjectedMemory: {
                chars: rawMemory.length,
                text: allowProse ? rawMemory : redactPlaceholder(rawMemory, '最终注入记忆'),
            },
        },
    };

    return stripSensitiveCredentials(report, 0, extraSecrets);
}
