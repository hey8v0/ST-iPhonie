/**
 * Phase 3C: Context-Aware & Adaptive Memory Scheduling (情境感知与自适应记忆调度).
 * Barrel exports for clean integration with vector-memory-service, recall-plan, host-story, and UI diagnostics.
 */
export {
    VERBATIM_QUOTE_RE,
    stripQueryNoise,
    separateDialogueAndAction,
    extractStructuredEntities,
    extractConcretePredicateTerms,
    analyzeMultiTurnQuery,
    evaluateFalsePremiseDefense,
} from './query-understanding.js';

export {
    MEMORY_NEED_LEVELS,
    MEMORY_NEED_LABELS,
    assessPreRetrievalMemoryNeed,
    assessPostRetrievalNeed,
} from './memory-need-gate.js';

export {
    countDistinctEvidenceClusters,
    computeAdaptiveBudget,
    buildTraceableStateChainCandidate,
    applyAdaptiveSlotCompetition,
} from './adaptive-scheduler.js';

export {
    createTurnDedupeStore,
} from './turn-dedupe.js';

export {
    stripSensitiveCredentials,
    buildLocalDiagnosticReport,
} from './diagnostic-report.js';

export {
    buildCandidateVersionKey,
    selectEvidenceWithModel,
} from './model-evidence-selector.js';
