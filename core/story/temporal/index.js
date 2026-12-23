/**
 * Phase 3B: Temporal State Evolution, Fact Conflict Resolution & Character Epistemic Consistency.
 * Barrel exports for clean integration with vector-memory-service, recall-plan, and injection-service.
 */
export {
    QUERY_INTENTS,
    analyzeTemporalQueryIntent,
    parseStoryTimeRank,
    compareStoryTimeRanks,
} from './query-intent.js';

export {
    FACT_NATURES,
    EVIDENCE_RELATIONS,
    TEMPORAL_TAGS,
    analyzeProseEpistemicProfile,
    extractEpistemicAudience,
    classifyEvidenceRelation,
    redactTextForPerspective,
    isAllowedForPerspective,
    filterSummariesForPerspective,
    filterFactsForPerspective,
    PUBLIC_OUTSIDER_SENTINEL,
    resolveAudiencePeople,
    resolveEffectiveAudiencePerspectives,
    filterTextForAudience,
} from './conflict-epistemic.js';

export {
    extractProseStateObservations,
    extractEventTopicKey,
    buildTemporalStateLedger,
} from './state-ledger.js';

export {
    applyTemporalSelectionToGroups,
    prepareTemporallyConsistentFacts,
} from './temporal-selector.js';
