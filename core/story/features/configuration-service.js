import { applySummarySourceChoice, summarySourceChoice, workflowForSummarySource } from './turn-trigger-policy.js';

import { normalizeFactSettings } from '../facts/model.js';
import { defaultFactsPrompt } from '../facts/prompt.js';
import { normalizeInjectionDepth } from '../shared/injection-template.js';

const CONFIG_SECRET_KEY_RE = /^(?:api[_-]?key|apikey|secret|secret[_-]?key|access[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|bearer(?:[_-]?token)?|token|password|passwd|client[_-]?secret|private[_-]?key|authorization|proxy[-_]?authorization|x[-_]?api[-_]?key|x[-_]?auth[-_]?token|cookie|set[-_]?cookie|csrf(?:[-_]?token)?|custom_include_headers|credentials?)$/i;
const CONFIG_HEADERS_KEY_RE = /^(?:headers|extraHeaders|authHeaders|customHeaders|defaultHeaders)$/i;
const CONFIG_QUERY_SECRET_RE = /^(?:key|api[_-]?key|apikey|token|access[_-]?token|auth[_-]?token|secret|secret[_-]?key|password|passwd|auth)$/i;
const CONFIG_INLINE_SECRET_RE = /\b(?:Bearer|Basic)\s+[^\s"',}]+|\bsk-[a-zA-Z0-9_-]{8,}\b/gi;
const URL_WITH_SCHEME_RE = /^(?:https?|wss?):\/\//i;

function sanitizeUrlSecrets(raw) {
    const str = String(raw ?? '');
    if (!URL_WITH_SCHEME_RE.test(str)) return str;
    try {
        const parsed = new URL(str);
        let changed = false;
        if (parsed.username || parsed.password) {
            parsed.username = '';
            parsed.password = '';
            changed = true;
        }
        const toDelete = [];
        for (const [k] of parsed.searchParams.entries()) {
            if (CONFIG_QUERY_SECRET_RE.test(k) || CONFIG_SECRET_KEY_RE.test(k)) {
                toDelete.push(k);
            }
        }
        if (toDelete.length) {
            for (const k of toDelete) parsed.searchParams.delete(k);
            changed = true;
        }
        return changed ? parsed.toString() : str;
    } catch {
        return str
            .replace(/^((?:https?|wss?):\/\/)([^/@\s]+)@/i, '$1')
            .replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (all, sep, name) => (
                (CONFIG_QUERY_SECRET_RE.test(name) || CONFIG_SECRET_KEY_RE.test(name)) ? '' : all
            ));
    }
}

export function stripStoryConfigSecrets(input, seen = new WeakSet(), depth = 0) {
    if (depth > 16 || input === null || input === undefined) return input;
    if (typeof input === 'string') {
        if (URL_WITH_SCHEME_RE.test(input)) return sanitizeUrlSecrets(input);
        return input.replace(CONFIG_INLINE_SECRET_RE, '[REDACTED]');
    }
    if (typeof input !== 'object') return input;
    if (seen.has(input)) return undefined;
    seen.add(input);
    if (Array.isArray(input)) {
        return input.map(item => stripStoryConfigSecrets(item, seen, depth + 1));
    }
    const out = {};
    for (const [key, val] of Object.entries(input)) {
        if (CONFIG_SECRET_KEY_RE.test(key)) continue;
        if (CONFIG_HEADERS_KEY_RE.test(key)) {
            if (val && typeof val === 'object' && !Array.isArray(val)) {
                const safeHeaders = {};
                for (const [hk, hv] of Object.entries(val)) {
                    if (CONFIG_SECRET_KEY_RE.test(hk)) continue;
                    if (typeof hv === 'string' && CONFIG_INLINE_SECRET_RE.test(hv)) {
                        CONFIG_INLINE_SECRET_RE.lastIndex = 0;
                        continue;
                    }
                    CONFIG_INLINE_SECRET_RE.lastIndex = 0;
                    safeHeaders[hk] = stripStoryConfigSecrets(hv, seen, depth + 1);
                }
                out[key] = safeHeaders;
            }
            continue;
        }
        out[key] = stripStoryConfigSecrets(val, seen, depth + 1);
    }
    return out;
}

export function collectStoryConfigSecrets(input, out = new Set(), seen = new WeakSet(), depth = 0) {
    if (depth > 12 || !input || typeof input !== 'object') return [...out];
    if (seen.has(input)) return [...out];
    seen.add(input);
    if (Array.isArray(input)) {
        for (const item of input) collectStoryConfigSecrets(item, out, seen, depth + 1);
        return [...out];
    }
    for (const [key, val] of Object.entries(input)) {
        if (CONFIG_SECRET_KEY_RE.test(key)) {
            if (typeof val === 'string') {
                const trimmed = val.trim();
                if (trimmed.length >= 4) {
                    out.add(trimmed);
                    const bearer = /^(?:Bearer|Basic)\s+(\S+)$/i.exec(trimmed);
                    if (bearer?.[1] && bearer[1].length >= 4) out.add(bearer[1]);
                }
            }
            continue;
        }
        if (CONFIG_HEADERS_KEY_RE.test(key) && val && typeof val === 'object') {
            collectStoryConfigSecrets(val, out, seen, depth + 1);
            continue;
        }
        if (typeof val === 'string' && URL_WITH_SCHEME_RE.test(val)) {
            try {
                const parsed = new URL(val);
                if (parsed.password && parsed.password.length >= 4) out.add(parsed.password);
                for (const [qk, qv] of parsed.searchParams.entries()) {
                    if ((CONFIG_QUERY_SECRET_RE.test(qk) || CONFIG_SECRET_KEY_RE.test(qk)) && qv.length >= 4) {
                        out.add(qv);
                    }
                }
            } catch { /* ignore invalid URL */ }
            continue;
        }
        if (val && typeof val === 'object') {
            collectStoryConfigSecrets(val, out, seen, depth + 1);
        }
    }
    return [...out];
}

export function createConfigurationService({
    query,
    getState,
    defaultScanRules,
    defaultClassificationRules,
    defaultPreviewLayouts,
    defaultAutomation,
    defaultStoryGenerationPrompt,
    defaultMissingSummaryPrompt,
    defaultStageGenerationPrompt,
    defaultEpicGenerationPrompt,
    defaultTurnSummaryPrompt,
    defaultInlineSummaryPrompt,
    defaultInjectionTemplate,
    defaultGenerationTargets,
    defaultVectorMemory,
    defaultState,
    turnProcessingModes,
    extensionPromptRoles,
    memoryStrategies,
    workflowModes,
    stageSourceModes,
    makePresetId,
    getStageSourceMode,
    createSharedInlineGenerationConfig,
    createSharedVectorConfig,
    getActiveGlobalConfig,
    setActiveGlobalConfig,
    markActiveConfigApplied,
    saveState,
    ensureGlobalSettings,
    extensionSettings,
    storageKey,
    getContext,
    shouldBootstrapSharedConfig,
    isStateConfigNewerThanActive,
}) {
    const sharedGlobalConfigId = 'bakemono-shared-settings';

    function readRuleFieldsFromUi(state = getState()) {
        if (!query('#bakemono-memory-scan-mode').length) {
            return state;
        }
        state.scanRules = {
            mode: String(query('#bakemono-memory-scan-mode').val() || defaultScanRules.mode),
            includeTags: String(query('#bakemono-memory-include-tags').val() || ''),
            excludeTags: String(query('#bakemono-memory-exclude-tags').val() || ''),
            fullTextMinLength: Math.max(0, Number(query('#bakemono-memory-full-min-length').val() || defaultScanRules.fullTextMinLength)),
            includeHidden: query('#bakemono-memory-include-hidden').prop('checked'),
        };
        state.classificationRules = {
            story: String(query('#bakemono-memory-class-story').val() || defaultClassificationRules.story),
            stage: String(query('#bakemono-memory-class-stage').val() || defaultClassificationRules.stage),
            epic: String(query('#bakemono-memory-class-epic').val() || defaultClassificationRules.epic),
        };
        state.previewLayouts = {
            story: String(query('#bakemono-memory-layout-story').val() || defaultPreviewLayouts.story),
            stage: String(query('#bakemono-memory-layout-stage').val() || defaultPreviewLayouts.stage),
            epic: String(query('#bakemono-memory-layout-epic').val() || defaultPreviewLayouts.epic),
        };
        return state;
    }

    function readCustomApiFieldsFromUi(state = getState()) {
        const provider = query('input[name="bakemono-memory-api-provider"]');
        if (!provider.length) {
            return state;
        }
        state.automation = state.automation && typeof state.automation === 'object'
            ? state.automation
            : structuredClone(defaultAutomation);
        const currentModels = Array.isArray(state.automation.customApi?.models)
            ? state.automation.customApi.models
            : [];
        state.automation.apiProvider = String(provider.filter(':checked').val() || defaultAutomation.apiProvider);
        state.automation.customApi = {
            ...structuredClone(defaultAutomation.customApi),
            ...(state.automation.customApi || {}),
            baseUrl: String(query('#bakemono-memory-custom-base-url').val() || '').trim(),
            apiKey: String(query('#bakemono-memory-custom-api-key').val() || '').trim(),
            model: String(query('#bakemono-memory-custom-model').val() || '').trim(),
            temperature: Number(query('#bakemono-memory-custom-temperature').val() || defaultAutomation.customApi.temperature),
            maxTokens: Number(query('#bakemono-memory-custom-max-tokens').val() || defaultAutomation.customApi.maxTokens),
            stream: String(query('#bakemono-memory-custom-stream').val() || 'false') === 'true',
            viaTavern: !!query('#bakemono-memory-custom-via-tavern').prop('checked'),
            disableThinking: !!query('#bakemono-memory-custom-no-thinking').prop('checked'),
            models: currentModels,
        };
        return state;
    }

    function readAutomationFieldsFromUi(state = getState()) {
        if (!query('#bakemono-memory-auto-mode').length) {
            return state;
        }
        state.automation = {
            ...state.automation,
            enabled: query('#bakemono-memory-auto-enabled').prop('checked'),
            mode: String(query('#bakemono-memory-auto-mode').val() || defaultAutomation.mode),
            triggerType: String(query('#bakemono-memory-auto-trigger').val() || defaultAutomation.triggerType),
            floorInterval: Math.max(1, Number(query('#bakemono-memory-auto-floor-interval').val() || defaultAutomation.floorInterval)),
            charInterval: Math.max(100, Number(query('#bakemono-memory-auto-char-interval').val() || defaultAutomation.charInterval)),
            backfillBatchSize: query('#bakemono-memory-backfill-batch-size').length
                ? Math.max(1, Number(query('#bakemono-memory-backfill-batch-size').val() || state.automation.backfillBatchSize || defaultAutomation.backfillBatchSize))
                : Math.max(1, Number(state.automation.backfillBatchSize || defaultAutomation.backfillBatchSize)),
            autoHidePreserveRecent: Math.max(0, Number(query('#bakemono-memory-auto-hide-preserve-recent').val() || defaultAutomation.autoHidePreserveRecent)),
            epicEnabled: query('#bakemono-memory-auto-epic-enabled').length ? !!query('#bakemono-memory-auto-epic-enabled').prop('checked') : state.automation.epicEnabled !== false,
            epicAfterStages: Math.max(3, Math.min(50, Math.round(Number(query('#bakemono-memory-auto-epic-after').val())) || state.automation.epicAfterStages || defaultAutomation.epicAfterStages || 4)),
        };
        return state;
    }

    function readPromptFieldsFromUi(state = getState()) {
        if (!query('#bakemono-memory-stage-prompt').length) {
            return state;
        }
        state.generationPrompts.story = String(query('#bakemono-memory-story-prompt').val() || defaultStoryGenerationPrompt);
        state.generationPrompts.missing = String(query('#bakemono-memory-missing-prompt').val() || defaultMissingSummaryPrompt);
        state.generationPrompts.stage = String(query('#bakemono-memory-stage-prompt').val() || defaultStageGenerationPrompt);
        state.generationPrompts.epic = String(query('#bakemono-memory-epic-prompt').val() || defaultEpicGenerationPrompt);
        if (query('#bakemono-memory-facts-prompt').length) state.generationPrompts.facts = String(query('#bakemono-memory-facts-prompt').val() || defaultFactsPrompt);
        if (query('#bakemono-memory-summary-length').length) state.generationPrompts.summaryLength = String(query('#bakemono-memory-summary-length').val() || 'balanced');
        return state;
    }

    // Summary source and the workflow fields it implies are saved together from the workflow page.
    function readWorkflowFieldsFromUi(state = getState()) {
        const choice = String(query('input[name="bakemono-memory-summary-source"]:checked').val() || '');
        if (choice) applySummarySourceChoice(state, choice);
        const pick = (selector, allowed, current) => {
            const value = String(query(selector).val() || '');
            return allowed.includes(value) ? value : current;
        };
        state.workflowMode = pick('#bakemono-memory-workflow-mode', Object.values(workflowModes), state.workflowMode);
        state.memoryStrategy = pick('#bakemono-memory-memory-strategy', Object.values(memoryStrategies), state.memoryStrategy);
        state.stageSourceMode = pick('#bakemono-memory-stage-source-mode', Object.values(stageSourceModes), state.stageSourceMode);
        state.outputMode = pick('#bakemono-memory-output-mode', ['bakemono', 'plain', 'custom'], state.outputMode);
        return state;
    }

    function readTurnSummaryFieldsFromUi(state = getState()) {
        if (!query('#bakemono-memory-turn-trigger-timing').length) {
            return state;
        }
        // 自动记忆 chooses the summary source and the table mode with two selects; the flags below follow from them.
        const previousSource = summarySourceChoice(state);
        const chosenSource = String(query('#bakemono-memory-turn-summary-source').val() || previousSource);
        state.turnSummary = {
            ...state.turnSummary,
            triggerTiming: String(query('#bakemono-memory-turn-trigger-timing').val() || 'immediate') === 'next_user' ? 'next_user' : 'immediate',
            processingMode: String(query('#bakemono-memory-turn-processing-mode').val() || state.turnSummary.processingMode || turnProcessingModes.BOTH),
            saveMode: query('#bakemono-memory-turn-auto-save').prop('checked') ? 'commit' : 'draft',
            includeUserMessage: query('#bakemono-memory-turn-include-user').prop('checked'),
            includeCharacterContext: query('#bakemono-memory-turn-include-character').prop('checked'),
            includeWorldInfo: query('#bakemono-memory-turn-include-world-info').prop('checked'),
            worldInfoMaxContext: Math.max(1024, Number(query('#bakemono-memory-turn-world-max-context').val() || defaultState.turnSummary.worldInfoMaxContext)),
            includeTags: String(query('#bakemono-memory-turn-include-tags').val() || ''),
            excludeTags: String(query('#bakemono-memory-turn-exclude-tags').val() || ''),
            referenceContext: String(query('#bakemono-memory-turn-reference').val() || ''),
            prompt: String(query('#bakemono-memory-turn-prompt').val() || defaultTurnSummaryPrompt),
        };
        state.inlineGeneration = {
            ...state.inlineGeneration,
            summaryPrompt: String(query('#bakemono-memory-inline-summary-prompt').val() || defaultInlineSummaryPrompt),
        };
        const sourceChanged = chosenSource !== previousSource && chosenSource !== 'legacy';
        if (sourceChanged) {
            applySummarySourceChoice(state, chosenSource);
            Object.assign(state, workflowForSummarySource(chosenSource));
        }
        return state;
    }

    function readInjectionFieldsFromUi(state = getState()) {
        if (!query('#bakemono-memory-injection-template').length) {
            return state;
        }
        state.injection = {
            ...state.injection,
            enabled: query('#bakemono-memory-injection-enabled').prop('checked'),
            depth: Math.max(0, Number(query('#bakemono-memory-depth').val() === '' ? defaultState.injection.depth : query('#bakemono-memory-depth').val() ?? defaultState.injection.depth)),
            role: Number(query('#bakemono-memory-role').val() || extensionPromptRoles.SYSTEM),
            template: String(query('#bakemono-memory-injection-template').val() || defaultInjectionTemplate),
            stageOnDemand: !!query('#bakemono-memory-stage-on-demand').prop('checked'),
            recentStages: Math.max(1, Math.min(50, Math.round(Number(query('#bakemono-memory-recent-stages').val())) || defaultState.injection.recentStages)),
        };
        return state;
    }

    function readConfigFieldsFromUi(state = getState()) {
        readRuleFieldsFromUi(state);
        readAutomationFieldsFromUi(state);
        readPromptFieldsFromUi(state);
        readTurnSummaryFieldsFromUi(state);
        readInjectionFieldsFromUi(state);
        return state;
    }

    function getConfigPayloadFromState(state = getState(), name = '', options = {}) {
        const now = new Date().toISOString();
        return {
            id: options.id || makePresetId(name),
            name: name || '未命名预设',
            generationPrompts: {
                story: String(state.generationPrompts.story || defaultStoryGenerationPrompt),
                missing: String(state.generationPrompts.missing || defaultMissingSummaryPrompt),
                stage: String(state.generationPrompts.stage || defaultStageGenerationPrompt),
                epic: String(state.generationPrompts.epic || defaultEpicGenerationPrompt),
                facts: String(state.generationPrompts.facts || defaultFactsPrompt),
                summaryLength: String(state.generationPrompts.summaryLength === 'standard' ? 'balanced' : (state.generationPrompts.summaryLength || 'balanced')),
            },
            story: String(state.generationPrompts.story || defaultStoryGenerationPrompt),
            missing: String(state.generationPrompts.missing || defaultMissingSummaryPrompt),
            stage: String(state.generationPrompts.stage || defaultStageGenerationPrompt),
            epic: String(state.generationPrompts.epic || defaultEpicGenerationPrompt),
            factsPrompt: String(state.generationPrompts.facts || defaultFactsPrompt),
            summaryLength: String(state.generationPrompts.summaryLength === 'standard' ? 'balanced' : (state.generationPrompts.summaryLength || 'balanced')),
            facts: normalizeFactSettings(state.facts?.settings),
            factsSettings: normalizeFactSettings(state.facts?.settings),
            sendTrim: structuredClone(state.sendTrim || defaultState.sendTrim),
            autoHideRecent: {
                enabled: !!state.autoHideRecent?.enabled,
                preserveRecent: Math.max(0, Number(state.autoHideRecent?.preserveRecent ?? defaultState.autoHideRecent.preserveRecent)),
            },
            scanRules: structuredClone(state.scanRules),
            classificationRules: structuredClone(state.classificationRules),
            previewLayouts: structuredClone(state.previewLayouts),
            memoryStrategy: state.memoryStrategy || memoryStrategies.BAKEMONO,
            workflowMode: state.workflowMode || workflowModes.BAKEMONO,
            stageSourceMode: getStageSourceMode(state),
            outputMode: state.outputMode || 'bakemono',
            generationTargets: structuredClone(state.generationTargets || defaultGenerationTargets),
            injection: {
                enabled: !!state.injection.enabled,
                memoryBudgetChars: Math.max(0, Math.round(Number(state.injection.memoryBudgetChars ?? 0) || 0)),
                ...(options.includePerChatInjection === false ? {} : { stageOnDemand: !!state.injection.stageOnDemand }),
                recentStages: Math.min(50, Math.max(1, Math.round(Number(state.injection.recentStages)) || 3)),
                depth: normalizeInjectionDepth(state.injection.depth, defaultState.injection.depth),
                role: Number(state.injection.role ?? extensionPromptRoles.SYSTEM),
                template: String(state.injection.template || defaultInjectionTemplate),
            },
            automation: {
                ...structuredClone(state.automation),
                lastSignature: '',
                lastEpicSignature: '',
                lastAutoAt: null,
            },
            turnSummary: {
                enabled: !!state.turnSummary.enabled,
                auto: !!state.turnSummary.auto,
                triggerTiming: state.turnSummary.triggerTiming === 'next_user' ? 'next_user' : 'immediate',
                processingMode: state.turnSummary.processingMode || turnProcessingModes.BOTH,
                saveMode: state.turnSummary.saveMode === 'commit' ? 'commit' : 'draft',
                includeUserMessage: state.turnSummary.includeUserMessage !== false,
                includeCharacterContext: state.turnSummary.includeCharacterContext !== false,
                includeWorldInfo: !!state.turnSummary.includeWorldInfo,
                worldInfoMaxContext: Math.max(1024, Number(state.turnSummary.worldInfoMaxContext || defaultState.turnSummary.worldInfoMaxContext)),
                includeTags: String(state.turnSummary.includeTags || ''),
                excludeTags: String(state.turnSummary.excludeTags || ''),
                referenceContext: String(state.turnSummary.referenceContext || ''),
                prompt: String(state.turnSummary.prompt || defaultTurnSummaryPrompt),
            },
            inlineGeneration: createSharedInlineGenerationConfig(state.inlineGeneration || defaultState.inlineGeneration),
            vectorMemory: createSharedVectorConfig(state.vectorMemory || defaultVectorMemory),
            createdAt: options.createdAt || now,
            updatedAt: now,
        };
    }

    function getCurrentPromptPresetPayload(name = '') {
        // Feature pages already persist their own live fields. Reading every
        // hidden form here can replace valid settings with stale DOM defaults.
        const state = getState();
        return getConfigPayloadFromState(state, name);
    }

    function persistSharedConfigurationFromState(state = getState(), options = {}) {
        const current = getActiveGlobalConfig();
        const currentShared = current?.id === sharedGlobalConfigId ? current : null;
        const payload = getConfigPayloadFromState(
            state,
            options.name || currentShared?.name || '所有角色卡设置',
            {
                id: sharedGlobalConfigId,
                createdAt: currentShared?.createdAt,
                includePerChatInjection: false,
            },
        );
        const config = setActiveGlobalConfig(payload);
        markActiveConfigApplied(state, config);
        if (options.skipChatSave !== true) {
            saveState();
        }
        return config;
    }

    function bootstrapSharedConfigurationFromCurrentChat(state = getState()) {
        ensureGlobalSettings();
        const settings = extensionSettings[storageKey];
        const hasActiveChat = !!String(getContext()?.chatId || '').trim();
        if (!shouldBootstrapSharedConfig(settings, hasActiveChat)) {
            return false;
        }
        persistSharedConfigurationFromState(state, { skipChatSave: true });
        return true;
    }

    function recoverNewerSharedConfigurationFromState(state = getState()) {
        const active = getActiveGlobalConfig();
        if (!isStateConfigNewerThanActive(state, active)) {
            return false;
        }
        persistSharedConfigurationFromState(state, { skipChatSave: true });
        return true;
    }

    function normalizeImportedPreset(value) {
        const parsed = JSON.parse(value);
        const preset = Array.isArray(parsed) ? parsed[0] : parsed;
        if (!preset || typeof preset !== 'object') {
            throw new Error('导入内容不是有效的预设对象。');
        }
        if (!preset.stage || !preset.epic) {
            throw new Error('预设需要包含 stage 和 epic 两段提示词。');
        }
        const name = String(preset.name || '导入预设');
        return {
            id: makePresetId(name),
            name,
            story: String(preset.story || defaultStoryGenerationPrompt),
            missing: String(preset.missing || defaultMissingSummaryPrompt),
            stage: String(preset.stage),
            epic: String(preset.epic),
            scanRules: preset.scanRules && typeof preset.scanRules === 'object' ? preset.scanRules : null,
            classificationRules: preset.classificationRules && typeof preset.classificationRules === 'object' ? preset.classificationRules : null,
            previewLayouts: preset.previewLayouts && typeof preset.previewLayouts === 'object' ? preset.previewLayouts : null,
            memoryStrategy: Object.values(memoryStrategies).includes(preset.memoryStrategy) ? preset.memoryStrategy : memoryStrategies.BAKEMONO,
            workflowMode: Object.values(workflowModes).includes(preset.workflowMode) ? preset.workflowMode : workflowModes.BAKEMONO,
            stageSourceMode: Object.values(stageSourceModes).includes(preset.stageSourceMode) ? preset.stageSourceMode : stageSourceModes.SUMMARIES,
            outputMode: ['bakemono', 'plain', 'custom'].includes(preset.outputMode) ? preset.outputMode : 'bakemono',
            generationTargets: preset.generationTargets && typeof preset.generationTargets === 'object' ? preset.generationTargets : null,
            injection: preset.injection && typeof preset.injection === 'object' ? preset.injection : null,
            automation: preset.automation && typeof preset.automation === 'object' ? preset.automation : null,
            turnSummary: preset.turnSummary && typeof preset.turnSummary === 'object' ? preset.turnSummary : null,
            inlineGeneration: preset.inlineGeneration && typeof preset.inlineGeneration === 'object' ? preset.inlineGeneration : null,
            vectorMemory: preset.vectorMemory && typeof preset.vectorMemory === 'object' ? preset.vectorMemory : null,
            createdAt: preset.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
    }

    return {
        bootstrapSharedConfigurationFromCurrentChat,
        getConfigPayloadFromState,
        getCurrentPromptPresetPayload,
        normalizeImportedPreset,
        persistSharedConfigurationFromState,
        recoverNewerSharedConfigurationFromState,
        readAutomationFieldsFromUi,
        readConfigFieldsFromUi,
        readCustomApiFieldsFromUi,
        readInjectionFieldsFromUi,
        readPromptFieldsFromUi,
        readRuleFieldsFromUi,
        readTurnSummaryFieldsFromUi,
        readWorkflowFieldsFromUi,
    };
}
