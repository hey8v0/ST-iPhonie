export function readActiveConfig(settings) {
    const config = settings?.activeConfig;
    return config && typeof config === 'object' ? config : null;
}

export const sharedConfigVersion = 1;

export const SMART_ENHANCE_MIGRATION_VERSION = 1;
export const SMART_ENHANCE_FLAG_KEYS = Object.freeze([
    'sceneReadbackEnabled',
    'hierarchyRecallEnabled',
    'temporalResolutionEnabled',
    'adaptiveSchedulingEnabled',
    'summaryVeinsEnabled',
]);

export function isSmartMemoryEnhanced(vectorMemory) {
    if (!vectorMemory || typeof vectorMemory !== 'object') return true;
    return SMART_ENHANCE_FLAG_KEYS.some(key => vectorMemory[key] === true);
}

export function migrateLegacySmartEnhanceDefaults(vectorMemory) {
    if (!vectorMemory || typeof vectorMemory !== 'object') return false;
    if (Number(vectorMemory.smartEnhanceVersion || 0) >= SMART_ENHANCE_MIGRATION_VERSION) return false;
    for (const key of SMART_ENHANCE_FLAG_KEYS) {
        vectorMemory[key] = true;
    }
    vectorMemory.smartEnhanceVersion = SMART_ENHANCE_MIGRATION_VERSION;
    return true;
}

export function shouldBootstrapSharedConfig(settings, hasActiveChat) {
    if (!hasActiveChat) {
        return false;
    }
    return Number(settings?.sharedConfigVersion || 0) < sharedConfigVersion;
}

export const vectorRuntimeFieldNames = Object.freeze([
    'records',
    'embeddingCache',
    'lastHits',
    'lastQuery',
    'lastQueries',
    'lastRewriteIntent',
    'lastInferredKeywords',
    'lastFactsKeywords',
    'lastFactsFloors',
    'lastEmbeddingCandidates',
    'lastRerankCandidates',
    'lastGraphFunnel',
    'lastHierarchyDiagnostics',
    'hierarchyStats',
    'lastTemporalDiagnostics',
    'lastRecallTrace',
    'lastRecallTimings',
    'lastAdaptiveDiagnostics',
    'lastVeinsDiagnostics',
    'lastVerificationNotices',
    'lastRecallSkippedReason',
    'lastRecallAt',
    'lastRecallQuery',
    'lastDisplayRecall',
    'lastIndexAt',
    'lastIndexError',
    'lastIndexedSignature',
    'estimatedChars',
    'trimmedHitCount',
    'dirty',
    'dirtyReason',
    'sidecar',
    'localSidecar',
]);

export const inlineGenerationRuntimeFieldNames = Object.freeze([
    'lastProcessedMessageId',
    'lastProcessedSignature',
    'hideTableEditMigratedToRegex',
]);

export const automationApiFieldNames = Object.freeze([
    'apiProvider',
    'customApi',
]);

function cloneObject(value) {
    return value && typeof value === 'object' ? structuredClone(value) : {};
}

function omitFields(value, fieldNames) {
    const result = cloneObject(value);
    for (const field of fieldNames) {
        delete result[field];
    }
    return result;
}

function mergeWithRuntime(current, shared, defaults, fieldNames) {
    const currentValue = cloneObject(current);
    const result = {
        ...cloneObject(defaults),
        ...cloneObject(shared),
    };
    for (const field of fieldNames) {
        if (Object.hasOwn(currentValue, field)) {
            result[field] = structuredClone(currentValue[field]);
        }
    }
    return result;
}

export const vectorChatLocalFieldNames = Object.freeze([
    ...vectorRuntimeFieldNames,
    'temporalPerspective',
    'perspective',
    'adaptiveAblation',
    'phase4Ablation',
]);

export function createSharedVectorConfig(vectorMemory) {
    return omitFields(vectorMemory, vectorChatLocalFieldNames);
}

export function mergeSharedVectorConfig(currentVectorMemory, sharedVectorConfig, defaults = {}) {
    const result = mergeWithRuntime(currentVectorMemory, sharedVectorConfig, defaults, vectorChatLocalFieldNames);
    if (sharedVectorConfig && typeof sharedVectorConfig === 'object'
        && Number(sharedVectorConfig.smartEnhanceVersion || 0) < SMART_ENHANCE_MIGRATION_VERSION) {
        for (const key of SMART_ENHANCE_FLAG_KEYS) {
            result[key] = true;
        }
        result.smartEnhanceVersion = SMART_ENHANCE_MIGRATION_VERSION;
    }
    return result;
}

export function createSharedInlineGenerationConfig(inlineGeneration) {
    return omitFields(inlineGeneration, inlineGenerationRuntimeFieldNames);
}

export function mergeSharedInlineGenerationConfig(currentInlineGeneration, sharedInlineGeneration, defaults = {}) {
    return mergeWithRuntime(currentInlineGeneration, sharedInlineGeneration, defaults, inlineGenerationRuntimeFieldNames);
}

export function createAutomationBehaviorConfig(automation) {
    return omitFields(automation, automationApiFieldNames);
}

export function mergeAutomationBehaviorConfig(currentAutomation, behaviorConfig, defaults = {}) {
    const current = cloneObject(currentAutomation);
    const result = {
        ...cloneObject(defaults),
        ...cloneObject(behaviorConfig),
    };
    for (const field of automationApiFieldNames) {
        if (Object.hasOwn(current, field)) {
            result[field] = structuredClone(current[field]);
        }
    }
    return result;
}

export function getActiveConfigSignature(config) {
    if (!config || typeof config !== 'object') {
        return '';
    }
    return `${String(config.id || '')}|${String(config.updatedAt || '')}`;
}

function readSignatureParts(signature) {
    const [id = '', ...timestampParts] = String(signature || '').split('|');
    return { id, updatedAt: timestampParts.join('|') };
}

export function isStateConfigNewerThanActive(state, config) {
    if (!state || !config || typeof config !== 'object') {
        return false;
    }
    const stateSignature = readSignatureParts(state.activeConfigSignature);
    const configId = String(config.id || '');
    const stateConfigId = String(state.activeConfigId || '');
    const isSharedRecovery = stateSignature.id === 'bakemono-shared-settings'
        && stateConfigId === stateSignature.id;
    if (!stateSignature.id || stateConfigId !== stateSignature.id || (stateSignature.id !== configId && !isSharedRecovery)) {
        return false;
    }
    const stateTime = Date.parse(stateSignature.updatedAt);
    const configTime = Date.parse(String(config.updatedAt || ''));
    return Number.isFinite(stateTime) && (!Number.isFinite(configTime) || stateTime > configTime);
}

export function shouldSyncActiveConfig(state, config, options = {}) {
    if (!config || typeof config !== 'object') {
        return false;
    }
    return options.force === true || state?.activeConfigSignature !== getActiveConfigSignature(config);
}

export function markActiveConfigApplied(state, config) {
    if (!state || typeof state !== 'object') {
        return state;
    }
    state.configInitialized = true;
    state.activeConfigId = config?.id || '';
    state.activeConfigSignature = getActiveConfigSignature(config);
    return state;
}
