export {
    coordinateHybridRecallHits,
    hasComplementaryDetails,
    buildSummaryDeliveryTrace,
} from './recall-coordinator.js';

export {
    SUMMARY_OVERLAY_VERSION,
    createEmptySummaryOverlay,
    ensureSummaryOverlay,
    classifySummarySourceKind,
    resolveSummaryStableIdentity,
    extractLocalEventsFromSummary,
    collectLiveSummaryEntries,
    syncSummaryOverlay,
    syncSummaryOverlayAsync,
    pruneSummaryOverlayForScope,
    remapSummaryOverlayFloorShifts,
    buildEventRecallProjections,
    compactSummaryOverlayForPersist,
} from './summary-events.js';

export {
    DEFAULT_EXTRA_INPUT_BUDGET_CHARS,
    DEFAULT_EXTRA_OUTPUT_BUDGET_CHARS,
    MIN_ENRICHMENT_HEADROOM_CHARS,
    isQuoteGroundedInAuthorizedText,
    estimateTokenDelta,
    buildSummaryEnrichmentRequest,
    parseAndValidateSummaryEnrichment,
    applyValidatedSummaryEnrichment,
} from './llm-enrichment.js';

export {
    PLOT_LINK_TYPES,
    PLOT_LINK_LABELS,
    makePlotLinkPairKey,
    makePlotLinkWildcardPairKey,
    hasDistinctItemIdentityConflict,
    syncPlotVeinLinks,
    syncPlotVeinLinksAsync,
    rejectSummaryVeinLink,
    correctSummaryVeinLink,
    querySummaryVeinsView,
} from './plot-links.js';
