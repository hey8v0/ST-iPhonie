import { pruneSentExcerpts } from './core/story/delivery/prompt-overlap.js';
import { runChatSwitchFlow } from './core/story/core/chat-switch.js';
import {
  anchorMatchesChat,
  captureChatOwnership,
  computeChatAnchor,
  computeLooseChatAnchor,
  createChatGate,
  floorIdentityAnchor,
  isDetachedChatState,
  normalizeChatId,
  redactChatIdentity,
  resolveChatId,
  resolveChatScope,
  sameNormalizedChatId,
  verifySameChatOwnership,
} from './core/story/core/chat-ready.js';
import { captureChronicle, storyTimeContext } from './core/story/memory/story-state.js';
import { getSummaryStatus, invalidateSummaryGraph, newSummaryId, registerSummaryChat, resolveSummaryGraph, summarySourceFloors } from './core/story/memory/summary-provenance.js';
import { buildSourceValidityScope, collectSummaryDeclaredFloors, resolveExcludedRerollFloorId, normalizeVariantKey } from './core/story/memory/source-validity.js';
import { createSendTrim } from './core/story/features/send-trim.js';
import { factsRecallHints } from './core/story/facts/recall.js';
import { summarizeFactsChanges } from './core/story/facts/diff.js';
import { deriveSceneFrame, resolveFloorStoryTime, resolveFloorStoryTimeDetail } from './core/story/facts/scene-frame.js';
import { recallDisplayDetails } from './core/story/vector/recall-plan.js';
import { createSummarySourceService } from './core/story/features/summary-source-service.js';
import { createSharedInlineGenerationConfig, createSharedVectorConfig, isSmartMemoryEnhanced, isStateConfigNewerThanActive, markActiveConfigApplied, mergeSharedInlineGenerationConfig, mergeSharedVectorConfig, migrateLegacySmartEnhanceDefaults, readActiveConfig, sharedConfigVersion, shouldBootstrapSharedConfig, shouldSyncActiveConfig, SMART_ENHANCE_FLAG_KEYS, SMART_ENHANCE_MIGRATION_VERSION } from './core/story/core/config-sync.js';
import { persistChatState, persistGlobalSettings } from './core/story/core/persistence.js';
import { installCompactStateSerializer, stageFactWrite } from './core/story/core/persisted-chat-state.js';
import { hasActiveEconomyState } from './core/story/economy/index.js';
import { createStoryEconomyController } from './core/story/features/economy-controller.js';
import { createStoryArchiveSearchController } from './core/story/features/story-archive-search.js';
import { createStorySettingsController } from './core/story/features/story-settings-controller.js';
import { createStoryCarryOverController } from './core/story/features/carry-over-controller.js';
import { createVectorSidecar } from './core/story/vector/sidecar.js';
import { createSummaryRecoveryJournal } from './core/story/core/summary-recovery-journal.js';
import { migrateGenerationPrompts, migrateInlineSummaryPrompt, migratePromptPresetTimelines, migrateTurnSummaryPrompt, migrateVectorQueryRewritePrompt } from './core/story/core/prompt-migrations.js';
import { ensureObjectField, fillMissingDefaults, normalizeArrayFields } from './core/story/core/state-shape.js';
import { memoryStrategies, normalizeWorkflowState, outputModes, stageSourceModes, workflowModes } from './core/story/core/workflow-mode.js';
import { migrateBuiltInInjectionDefaults, normalizeInjectionDepth, normalizeInjectionMemoryBody, normalizeLineEndings, renderInjectionTemplate } from './core/story/shared/injection-template.js';
import { dedupeByHash, unique } from './core/story/shared/collections.js';
import { buildLocalDiagnosticReport } from './core/story/adaptive/diagnostic-report.js';
import { migrateBuiltInStructuredPrompt, migrateEpicPromptTimeSpan, migrateStagePromptTimeSpan, renderGenerationPrompt, stripPostProcessNoise } from './core/story/shared/prompt-utils.js';
import { countKeywordHits, extractAllTaggedBlocks, extractConfiguredTagBlocks, extractTaggedContent, filterTextByConfiguredTags, getHash, matchesAnyKeyword, parseList, parseTagRule, removeExactTextBlock, stripConfiguredTags, stripPostReplyTags, stripTableEditTags } from './core/story/shared/text.js';
import { previewTags } from './core/story/shared/tag-preview.js';
import { resolveSearchEndpoint } from './core/story/vector/search-endpoint.js';
import { parseMissingSummaryBatchResult } from './core/story/summary/draft-parser.js';
import { embedSpaceKey, rememberEmbeddingModels } from './core/embed.js';
import { getMultiSummaryLabel, getNextMultiSummaryLevel, getSummaryKindLabel, getSummaryLevel, isActiveSummary } from './core/story/summary/levels.js';
import { summaryLengthChars, summaryMaterialBudget } from './core/story/summary/length-target.js';
import { inspectSummaryMaterials } from './core/story/summary/material-quality.js';
import { stageAutomationStatus } from './core/story/summary/automation-status.js';
import { explainContextOverflow } from './core/story/summary/request-overflow.js';
import { buildFloorMemoryIndex, createMemoryOrchestrationPlan } from './core/story/memory/floor-memory-index.js';
import { formatSourceRange, getBlockSortKey, getFiniteMessageIds, getSourceEnd, getSourceMessageIdsFromBlocks, getSourceStart, getSummarySortKey, sortSummariesBySource } from './core/story/summary/source-metadata.js';
import { defaultGenerationTargets, findTargetContinuityGaps, getSortedTargetBlocks, parseLooseNumberRange, partitionGenerationTargets, selectGenerationTargets } from './core/story/summary/target-selection.js';
import { cosineSimilarity, createLocalEmbedding } from './core/story/vector/math.js';
import { computeHybridRerankScore, selectHybridCandidates } from './core/story/vector/hybrid-retrieval.js';
import { buildTavernCustomRequest, extractCustomModelIds, extractEmbeddingModelCandidates, extractRerankModelCandidates, formatApiFailure, getArkModelCatalog, getCustomChatCompletionsUrl, getCustomEmbeddingsUrl, getCustomModelsUrl, getCustomRerankUrl, getQianfanPersonalModelCatalog, getRecentModels, mergeModelCandidates, normalizeCustomApiBaseUrl, tavernModelsUrl } from './core/story/vector/provider-config.js';
import { extractChatCompletionText, parseVectorQueryRewritePayload } from './core/story/vector/query-parser.js';
import { compactEmbedding, getClippedVectorText, slimVectorMemoryForSave } from './core/story/vector/storage.js';
import { createSummaryMemoryModel } from './core/story/features/summary-memory-model.js';
import { createSummarySelectors } from './core/story/features/summary-selectors.js';
import { createSummaryTaskQueue } from './core/story/features/summary-task-queue.js';
import { createRequestCounts } from './core/story/features/request-counts.js';
import { createVectorMemoryService } from './core/story/features/vector-memory-service.js';
import { createThemeSchema } from './core/story/theme/theme-schema.js';
import { createPresetRegistry } from './core/story/features/preset-registry.js';
import { createInjectionService } from './core/story/features/injection-service.js';
import { createArchiveController } from './core/story/features/archive-controller.js';
import { createMemoryOrchestrator, mergeMode } from './core/story/features/memory-orchestrator.js';
import { createVectorAutoRecall } from './core/story/features/vector-auto-recall.js';
import { createTurnProcessingController } from './core/story/features/turn-processing-controller.js';
import { shouldRunTurnProcessing } from './core/story/features/turn-trigger-policy.js';
import { createGenerationClient } from './core/story/features/generation-client.js';
import { createSummaryDraftService } from './core/story/features/summary-draft-service.js';
import { createContentBlockService } from './core/story/features/content-block-service.js';
import { createScanController } from './core/story/features/scan-controller.js';
import { createSummaryGenerationController, selectEpicSourcePool } from './core/story/features/summary-generation-controller.js';
import { createSummaryBackfillController } from './core/story/features/summary-backfill-controller.js';
import { collectStoryConfigSecrets, createConfigurationService, stripStoryConfigSecrets } from './core/story/features/configuration-service.js';
import { createOverviewTokenManifest } from './core/story/features/overview-token-manifest.js';
import { createWorkflowOverviewModel } from './core/story/features/workflow-overview-model.js';
import { createFactsController } from './core/story/features/facts-controller.js';
import { renderFactsSection } from './core/story/facts/injection.js';
import { cleanFloorEvidenceText } from './core/story/facts/evidence.js';
import { allCardMilestones, effectiveMilestoneText, factFields, factFieldHints, factKindLabels, factKinds, normalizeFactSettings, normalizeName, sameSwipeVariant } from './core/story/facts/model.js';
import { replayLedger } from './core/story/rp-core/ledger.js';
import { applyDomainFact } from './core/story/rp-core/domain.js';
import { currentInformation } from './core/story/rp-core/current-information.js';
import { defaultFactsPrompt } from './core/story/facts/prompt.js';
import { createGlobalSettingsService } from './core/story/core/global-settings-service.js';
import { createChatStateService } from './core/story/core/chat-state-service.js';
import { createDefaultConfiguration } from './core/story/config/defaults.js';
import { roughTokens } from './core/ledger.js';
import { buildContextXray } from './core/context-xray.js';
import { correctSummaryVeinLink as correctVeinLink, querySummaryVeinsView, rejectSummaryVeinLink as rejectVeinLink, syncPlotVeinLinks } from './core/story/veins/plot-links.js';
import { resolveValidEpistemicFactsForScope } from './core/story/veins/summary-events.js';
import { isRestrictedPerspective, resolveExplicitPerspective, resolvePerspectivePeople } from './core/story/shared/entity-match.js';
import { computeForbiddenFloorsForPerspective, extractEpistemicAudience, filterFactsForPerspective, filterSummariesForPerspective, PUBLIC_OUTSIDER_SENTINEL, redactTextForPerspective, resolveAudiencePeople, resolveEffectiveAudiencePerspectives } from './core/story/temporal/conflict-epistemic.js';
import { buildGranularEpistemicState, HOST_LEAK_RISK_CHANNELS, projectEpistemicStateForPerspective } from './core/story/temporal/epistemic-ledger.js';
import { evaluateEpistemicForPerson } from './core/story/shared/archive-view.js';
import {
  buildOverviewSections,
  buildSnapshotDrafts,
  buildSnapshotEpistemicByPerson,
  buildSnapshotFactCards,
  buildSnapshotFactKindsMeta,
  buildSnapshotSettingsPayload,
  buildSnapshotVectorProjection,
  buildSummariesSnapshot as buildSummariesSnapshotPure,
  collectScopedOverlayEntries as collectScopedOverlayEntriesPure,
  resolveScopedEpistemicFacts as resolveScopedEpistemicFactsPure,
} from './core/story/features/story-snapshot-builder.js';
import { projectAudienceStoryMemory } from './core/story/features/audience-memory-formatter.js';

export const STORY_STORAGE_KEY = 'bakemonoMemory';
export const STORY_INJECTION_KEY = 'bakemono_memory';
const STORY_CARRY_CAPSULE_KEY = 'st_iphonie_story_carry_capsule_v1';

const PROMPT_TYPES = Object.freeze({ NONE: -1, IN_PROMPT: 0, IN_CHAT: 1, BEFORE_PROMPT: 2 });
const PROMPT_ROLES = Object.freeze({ SYSTEM: 0, USER: 1, ASSISTANT: 2 });
const RENDER_SCOPES = Object.freeze({
  ALL: 'all',
  OVERVIEW: 'overview',
  SUMMARY: 'summary',
  DRAFTS: 'drafts',
  VECTOR: 'vector',
  ARCHIVE: 'archive',
  SCAN: 'scan',
  TABLES: 'tables',
  AUTOMATION: 'automation',
  GENERATION: 'generation',
  PROMPTS: 'prompts',
  INJECTION: 'injection',
  SETTINGS: 'settings',
});

const STORY_MODES = Object.freeze({
  AUTO: 'auto',
  TAGGED: 'tagged',
  MANUAL: 'manual',
});

function createNoopQuery() {
  const stub = {
    length: 0,
    val() { return ''; },
    prop() { return false; },
    attr() { return ''; },
    text() { return stub; },
    html() { return stub; },
    empty() { return stub; },
    append() { return stub; },
    on() { return stub; },
    off() { return stub; },
    find() { return stub; },
    closest() { return stub; },
    toggle() { return stub; },
    toggleClass() { return stub; },
    addClass() { return stub; },
    removeClass() { return stub; },
    show() { return stub; },
    hide() { return stub; },
    each() { return stub; },
    get() { return []; },
  };
  return () => stub;
}

const clone = value => structuredClone(value);

function collectMessageIdsFromArgs(args) {
  const out = [];
  for (const arg of args || []) {
    if (typeof arg === 'number' && Number.isFinite(arg)) out.push(arg);
    else if (typeof arg === 'string' && /^\d+$/.test(arg.trim())) out.push(Number(arg.trim()));
    else if (arg && typeof arg === 'object') {
      for (const key of ['messageId', 'message_id', 'id', 'mesid']) {
        if (Number.isFinite(Number(arg[key]))) out.push(Number(arg[key]));
      }
    }
  }
  return out;
}

/**
 * 剧情 App（原「剧情剪辑台 / BakemonoMemory」内核）的 ST-iPhonie 宿主适配层。
 *
 * 约定：
 * - 复用 `chat_metadata.bakemonoMemory`，老聊天无损自动接管；
 * - 全新聊天默认不激活，零额外提示词与零后台消耗，直到用户在「剧情」App 里一键启用；
 * - 若同时启用了独立版 BakemonoMemory，自动退让为只读防冲突模式，避免双重注入。
 */
export function createStoryHost({ context, backend, notice, fetchImpl = globalThis.fetch?.bind(globalThis), detectConflict, postReplySettleMs = 1500 } = {}) {
  const getCtx = () => (typeof context === 'function' ? context() : context) || {};
  const getChat = () => Array.isArray(getCtx().chat) ? getCtx().chat : [];
  const getChatMetadata = () => getCtx().chatMetadata || null;
  const getExtensionSettings = () => (getCtx().extensionSettings ||= {});
  const noopQuery = createNoopQuery();

  const isConflicted = () => typeof detectConflict === 'function'
    ? !!detectConflict()
    : typeof globalThis.bakemonoMemoryRecallInterceptor === 'function';

  let isBusy = false;
  let lastStatusText = '';
  let capturedLastPrompt = null;
  let emitTimer = null;
  let metadataSaveTimer = null;
  let metadataSaveTimerOwner = null;
  let foregroundResumeTimer = null;
  let foregroundResumeWhenIdle = false;
  let hostGenerationActive = false;
  let postReplySettleTimer = null;
  let postReplyPending = false;
  let postReplyMeta = null;
  let deferredWhileGenerating = false;
  let deferredTurnTrigger = null;
  let deferredTurnFloorId = null;
  let externalQuietUntil = 0;
  let activeExcludeMessageId = null;
  let disposed = false;
  const factsTimers = new Set();
  const hostIdleWaiters = new Set();

  const isHostGenerating = () => {
    if (hostGenerationActive) return true;
    const ctx = getCtx();
    return Boolean(
      ctx && (
        ctx.is_send_press === true
        || ctx.is_generating === true
        || ctx.isGenerating === true
        || (ctx.streamingProcessor && !ctx.streamingProcessor.isFinished)
      )
    );
  };

  function isUsingTavernMainModel(state = null) {
    const cur = state || getChatMetadata()?.[STORY_STORAGE_KEY] || null;
    if (cur?.automation?.apiProvider === 'custom') return false;
    const textCfg = backend?.settings?.text;
    const activeTxt = Array.isArray(textCfg?.presets)
      ? (textCfg.presets.find(p => p.id === textCfg.active) || textCfg.presets[0])
      : textCfg;
    return activeTxt?.source !== 'custom';
  }

  function notifyHostIdleWaiters(abort = false) {
    if (!hostIdleWaiters.size) return;
    for (const waiter of [...hostIdleWaiters]) {
      waiter(abort);
    }
  }

  async function waitForHostIdle({ signal, pollMs = 200, maxWaitMs = 90000 } = {}) {
    if (!isHostGenerating()) return;
    const abortError = () => Object.assign(new Error('已停止'), { name: 'AbortError' });
    if (disposed || signal?.aborted) throw abortError();
    const deadline = Date.now() + Math.max(1000, Number(maxWaitMs) || 90000);
    await new Promise((resolve, reject) => {
      let timer = null;
      let done = false;
      const finish = (err = null) => {
        if (done) return;
        done = true;
        if (timer) { clearTimeout(timer); timer = null; }
        hostIdleWaiters.delete(onSignalIdle);
        signal?.removeEventListener?.('abort', onAbort);
        if (err) reject(err);
        else resolve();
      };
      const onAbort = () => finish(abortError());
      const onSignalIdle = forceAbort => {
        if (forceAbort || disposed || signal?.aborted) { finish(abortError()); return; }
        if (!isHostGenerating()) finish();
      };
      const poll = () => {
        if (done) return;
        if (disposed || signal?.aborted) { finish(abortError()); return; }
        if (!isHostGenerating() || Date.now() >= deadline) { finish(); return; }
        timer = setTimeout(poll, pollMs);
      };
      hostIdleWaiters.add(onSignalIdle);
      signal?.addEventListener?.('abort', onAbort, { once: true });
      timer = setTimeout(poll, pollMs);
    });
  }

  function clearPostReplySettle({ resetGeneration = false } = {}) {
    if (postReplySettleTimer) {
      clearTimeout(postReplySettleTimer);
      postReplySettleTimer = null;
    }
    postReplyPending = false;
    postReplyMeta = null;
    externalQuietUntil = 0;
    deferredWhileGenerating = false;
    deferredTurnTrigger = null;
    deferredTurnFloorId = null;
    if (resetGeneration) hostGenerationActive = false;
    notifyHostIdleWaiters(resetGeneration);
  }

  let pendingEmitDetail = null;
  const emitStory = (detail = {}) => {
    if (disposed) return;
    backend?.emit?.('story', { ...detail, at: Date.now() });
  };
  const scheduleEmit = (detail = {}) => {
    if (disposed) return;
    const incoming = detail && typeof detail === 'object' ? detail : {};
    if (!pendingEmitDetail) {
      pendingEmitDetail = { ...incoming };
    } else {
      const prevScope = pendingEmitDetail.scope;
      const nextScope = incoming.scope;
      pendingEmitDetail = {
        ...pendingEmitDetail,
        ...incoming,
        ...(prevScope === RENDER_SCOPES.ALL || nextScope === RENDER_SCOPES.ALL
          ? { scope: RENDER_SCOPES.ALL }
          : nextScope !== undefined
            ? { scope: nextScope }
            : prevScope !== undefined
              ? { scope: prevScope }
              : {}),
      };
    }
    if (emitTimer) return;
    emitTimer = setTimeout(() => {
      emitTimer = null;
      const merged = pendingEmitDetail || {};
      pendingEmitDetail = null;
      emitStory(merged);
    }, 30);
  };

  const toastrAdapter = {
    info(message) {
      lastStatusText = String(message || '');
      scheduleEmit({ status: lastStatusText });
      return null;
    },
    success(message) {
      lastStatusText = String(message || '');
      scheduleEmit({ status: lastStatusText });
      return null;
    },
    warning(message) {
      lastStatusText = String(message || '');
      notice?.(`小手机 · 剧情：${lastStatusText}`);
      scheduleEmit({ status: lastStatusText });
      return null;
    },
    error(message) {
      lastStatusText = String(message || '');
      notice?.(`小手机 · 剧情：${lastStatusText}`);
      scheduleEmit({ status: lastStatusText });
      return null;
    },
    clear() {},
    remove() {},
  };

  const themeSchema = createThemeSchema({ getHash });
  const {
    builtInCustomThemeDefinitions,
    normalizeCustomThemePreset,
    sanitizeCustomTheme,
  } = themeSchema;

  const {
    blockTypes,
    memoryRecordStatuses,
    areaPresetScopes,
    tableSchemaScopes,
    turnProcessingModes,
    inlinePromptKeys,
    defaultInlineSummaryPrompt,
    defaultInlineTablePrompt,
    legacyInjectionTemplate,
    defaultInjectionTemplate,
    defaultTurnSummaryPrompt,
    defaultMissingSummaryPrompt,
    defaultTableEditPrompt,
    defaultScanRules,
    defaultClassificationRules,
    defaultPreviewLayouts,
    defaultStageGenerationPrompt,
    defaultEpicGenerationPrompt,
    defaultStoryGenerationPrompt,
    defaultGenericStoryGenerationPrompt,
    defaultGenericStageGenerationPrompt,
    defaultGenericEpicGenerationPrompt,
    defaultPromptPreset,
    defaultGenericPromptPreset,
    defaultAutomation,
    defaultVectorQueryRewritePrompt,
    defaultVectorMemory,
    defaultState,
  } = createDefaultConfiguration({
    memoryStrategies,
    workflowModes,
    stageSourceModes,
    extensionPromptRoles: PROMPT_ROLES,
    defaultGenerationTargets,
    injectionKey: STORY_INJECTION_KEY,
  });

  function getChatIdentity() {
    const ctx = getCtx();
    const chatId = normalizeChatId(resolveChatId(ctx)) || String(ctx?.chatMetadata?.integrity || '').trim();
    if (!chatId) return '';
    const scope = resolveChatScope(ctx) || 'character:unknown';
    return `${scope}|chat:${chatId}`;
  }

  function hasOpenChat() {
    const ctx = getCtx();
    return Boolean(ctx?.chatMetadata && (getChatIdentity() || getChat().length > 0));
  }

  /**
   * 仅检查当前聊天是否已激活「剧情」（不创建或写入任何 metadata）。
   * - 老聊天只要已有 `chat_metadata.bakemonoMemory` 且未被手动停用，即自动接管；
   * - 新聊天没有该字段时保持未激活，零提示词/零开销。
   */
  function isActivated() {
    if (isConflicted()) return false;
    const meta = getChatMetadata();
    if (!meta || !hasOpenChat()) return false;
    const existing = meta[STORY_STORAGE_KEY];
    return Boolean(existing && typeof existing === 'object' && existing.disabledByUser !== true);
  }

  function hasExistingData() {
    const meta = getChatMetadata();
    const existing = meta?.[STORY_STORAGE_KEY];
    return Boolean(existing && typeof existing === 'object');
  }

  function isAutoActivateEnabled() {
    ensureGlobalSettings();
    return extensionSettingsProxy[STORY_STORAGE_KEY]?.autoActivateNewChats === true;
  }

  function getAutoActivateMode() {
    ensureGlobalSettings();
    const mode = extensionSettingsProxy[STORY_STORAGE_KEY]?.autoActivateMode;
    return ['global', 'tagged', 'auto', 'manual'].includes(mode) ? mode : 'global';
  }

  function setAutoActivatePreference(enabled, mode = undefined) {
    ensureGlobalSettings();
    extensionSettingsProxy[STORY_STORAGE_KEY].autoActivateNewChats = Boolean(enabled);
    if (['global', 'tagged', 'auto', 'manual'].includes(mode)) {
      extensionSettingsProxy[STORY_STORAGE_KEY].autoActivateMode = mode;
    }
    saveGlobalSettings();
  }

  function maybeAutoActivateCurrentChat() {
    if (isConflicted() || !isAutoActivateEnabled() || !hasOpenChat() || !chatGate.isReady()) return false;
    const meta = getChatMetadata();
    if (!meta || typeof meta !== 'object') return false;
    if (meta[STORY_STORAGE_KEY]?.disabledByUser === true) return false;
    if (isActivated()) return false;
    const state = ensureState();
    const preferredMode = getAutoActivateMode();
    const globalConfig = getActiveGlobalConfig();
    if ((preferredMode === 'global' || !preferredMode) && globalConfig) {
      applySharedConfigToState(globalConfig, { state, skipScan: true, preservePerChatInjection: true });
    } else if (['tagged', 'auto', 'manual'].includes(preferredMode)) {
      if (globalConfig) applySharedConfigToState(globalConfig, { state, skipScan: true, preservePerChatInjection: true });
      applyModeToState(state, preferredMode);
    } else {
      applyModeToState(state, STORY_MODES.TAGGED);
      persistSharedConfigurationFromState(state);
    }
    scanLoadedSummaries();
    syncInjection();
    saveState();
    return true;
  }

  function getRecoveryStorage() {
    let local = null;
    try { local = globalThis.localStorage; } catch { local = null; }
    let account = null;
    try { account = getCtx()?.accountStorage || null; } catch { account = null; }
    const valid = value => value && typeof value.getItem === 'function' && typeof value.setItem === 'function' && typeof value.removeItem === 'function';
    if (!valid(local)) return valid(account) ? account : null;
    if (!valid(account)) return local;
    return {
      getItem(key) {
        try {
          const val = local.getItem(key);
          if (val !== null && val !== undefined) return val;
        } catch {}
        return account.getItem(key);
      },
      setItem(key, value) {
        try {
          local.setItem(key, value);
        } catch (error) {
          const isQuota = error?.name === 'QuotaExceededError' || Number(error?.code) === 22 || Number(error?.code) === 1014;
          if (isQuota) throw error;
          try { local.removeItem(key); } catch {}
          account.setItem(key, value);
          return;
        }
        try { account.removeItem(key); } catch {}
      },
      removeItem(key) {
        try { local.removeItem(key); } catch {}
        try { account.removeItem(key); } catch {}
      },
      keys() {
        const merged = new Set();
        try {
          if (Number.isInteger(local.length) && typeof local.key === 'function') {
            for (let i = 0; i < local.length; i++) {
              const k = local.key(i);
              if (typeof k === 'string') merged.add(k);
            }
          }
        } catch {}
        try {
          if (typeof account.keys === 'function') {
            for (const k of account.keys() || []) if (typeof k === 'string') merged.add(k);
          } else if (Number.isInteger(account.length) && typeof account.key === 'function') {
            for (let i = 0; i < account.length; i++) {
              const k = account.key(i);
              if (typeof k === 'string') merged.add(k);
            }
          } else {
            for (const k of Object.keys(account)) merged.add(k);
          }
        } catch {}
        return [...merged];
      },
    };
  }

  const storyDiagnostics = [];
  const MAX_STORY_DIAGNOSTICS = 80;
  const stateOwners = new WeakMap();
  let lastVerifiedSnapshot = null;
  function recordStoryDiagnostic(stage, detail = {}) {
    const ownership = captureChatOwnership(getCtx(), getChatMetadata(), getChat());
    const safeDetail = detail && typeof detail === 'object' ? stripStoryConfigSecrets(detail) : {};
    const entry = {
      ...safeDetail,
      at: new Date().toISOString(),
      stage: String(stage || 'unknown'),
      chat: redactChatIdentity(ownership),
      ready: Boolean(chatGate?.isReady?.()),
    };
    storyDiagnostics.push(entry);
    if (storyDiagnostics.length > MAX_STORY_DIAGNOSTICS) {
      storyDiagnostics.splice(0, storyDiagnostics.length - MAX_STORY_DIAGNOSTICS);
    }
    return entry;
  }

  function rehydrateSameChatMetadataSwap(oldMeta, newMeta, verdict) {
    const oldState = oldMeta?.[STORY_STORAGE_KEY];
    const newState = newMeta?.[STORY_STORAGE_KEY];
    if (!oldState || !newState || oldState === newState || typeof oldState !== 'object' || typeof newState !== 'object') {
      return;
    }
    installCompactStateSerializer(newState);
    const oldRev = Number(oldState.persistenceRevision || 0);
    const newRev = Number(newState.persistenceRevision || 0);
    if (oldRev > newRev) {
      for (const key of ['storySummaries', 'stageSummaries', 'epicSummaries', 'summaryOverlay', 'archiveView', 'drafts', 'history', 'coveredBlockHashes', 'coveredStageHashes', 'generatedMemory', 'injection', 'autoSummaryTransactions', 'facts', 'economyLedger', 'chronicle', 'chatGuard']) {
        if (oldState[key] !== undefined) {
          newState[key] = clone(oldState[key]);
        }
      }
      newState.persistenceRevision = oldRev;
    }
    // `toJSON()` strips rebuildable keys (`blocks`, `scanPreview`, `memoryRecords`) during `saveChat()` serialization:
    // carry them onto the freshly swapped metadata object so custom `<摘要></摘要>` blocks never drop to 0 mid-session!
    for (const key of ['blocks', 'scanPreview', 'memoryRecords']) {
      if ((!Array.isArray(newState[key]) || newState[key].length === 0) && Array.isArray(oldState[key]) && oldState[key].length > 0) {
        newState[key] = clone(oldState[key]);
      }
    }
    if (oldState.injection?.content && newState.injection && typeof newState.injection === 'object' && !newState.injection.content) {
      newState.injection.content = oldState.injection.content;
    }
    if ((!Array.isArray(newState.taskQueue) || newState.taskQueue.length === 0) && Array.isArray(oldState.taskQueue) && oldState.taskQueue.some(t => t && ['queued', 'running'].includes(t.status))) {
      newState.taskQueue = oldState.taskQueue;
    }
    const ownerSnap = captureChatOwnership(getCtx(), newMeta, getChat());
    stateOwners.set(newState, ownerSnap);
    recordStoryDiagnostic('metadata_replaced_same_save', {
      transition: verdict?.transition || 'metadata_swap',
      oldRev,
      newRev: Number(newState.persistenceRevision || 0),
      blockCount: Array.isArray(newState.blocks) ? newState.blocks.length : 0,
      stageCount: Array.isArray(newState.stageSummaries) ? newState.stageSummaries.length : 0,
      draftCount: Array.isArray(newState.drafts) ? newState.drafts.length : 0,
    });
  }

  const chatGate = createChatGate({
    getContext: getCtx,
    getMetadata: getChatMetadata,
    getChat,
    onSameChatMetadataReplaced: rehydrateSameChatMetadataSwap,
  });
  const isChatReady = () => chatGate.isReady();
  const captureCurrentOwnership = () => captureChatOwnership(getCtx(), getChatMetadata(), getChat());
  const verifyCapturedOwnership = prev => verifySameChatOwnership(prev, getCtx(), getChatMetadata(), getChat());
  const isSameSaveState = (expectedState, currentState) => {
    if (!expectedState || !currentState) return false;
    if (isDetachedChatState(expectedState) || isDetachedChatState(currentState) || !chatGate.isReady()) return false;
    if (expectedState === currentState) return true;
    const owner = stateOwners.get(expectedState);
    if (!owner) return false;
    return verifyCapturedOwnership(owner).same;
  };

  let saveChatChain = Promise.resolve();

  function saveChatConditional({ requireDurable = false, stage } = {}) {
    const owner = chatGate.token();
    if (!owner) {
      recordStoryDiagnostic('save_chat_blocked_not_ready', { requireDurable });
      return Promise.resolve(requireDurable
        ? { ok: false, durable: false, mode: 'not-ready', code: 'CHAT_NOT_READY', reason: '当前聊天尚未载入就绪，未执行存档写入' }
        : false);
    }
    const run = async () => {
      // #08: Verify ownership BEFORE touching the shared debounced save timer so a queued save
      // from an already-closed chat can never cancel another chat's freshly scheduled timer.
      if (!chatGate.sameAs(owner)) {
        recordStoryDiagnostic('save_chat_skipped_switched', { requireDurable });
        return requireDurable
          ? { ok: false, durable: false, mode: 'switched', code: 'CHAT_SWITCHED', reason: '当前聊天已切换，本次存档写入已取消' }
          : false;
      }
      if (metadataSaveTimer && (!metadataSaveTimerOwner || chatGate.sameAs(metadataSaveTimerOwner))) {
        clearTimeout(metadataSaveTimer);
        metadataSaveTimer = null;
        metadataSaveTimerOwner = null;
      }
      const release = stage?.();
      const ctx = getCtx();
      const stateAtSaveStart = getChatMetadata()?.[STORY_STORAGE_KEY] || null;
      const revAtSaveStart = Number(stateAtSaveStart?.persistenceRevision || 0);
      try {
        if (typeof ctx?.saveChat === 'function') {
          const res = await ctx.saveChat();
          if (res === false) {
            recordStoryDiagnostic('save_chat_returned_false', { requireDurable });
            return requireDurable
              ? { ok: false, durable: false, mode: 'chat', code: 'SAVE_REJECTED', reason: '酒馆未完成聊天存档保存（saveChat 返回 false）' }
              : false;
          }
          if (chatGate.sameAs(owner) && stateAtSaveStart) {
            summaryRecoveryJournal.markCommitted(stateAtSaveStart, revAtSaveStart);
          }
          return requireDurable ? { ok: true, durable: true, mode: 'chat' } : true;
        }
        if (typeof ctx?.saveMetadata === 'function') {
          const res = await ctx.saveMetadata();
          if (res === false) {
            recordStoryDiagnostic('save_metadata_returned_false', { requireDurable });
            return requireDurable
              ? { ok: false, durable: false, mode: 'metadata', code: 'SAVE_REJECTED', reason: '酒馆未完成聊天元数据保存（saveMetadata 返回 false）' }
              : false;
          }
          if (chatGate.sameAs(owner) && stateAtSaveStart) {
            summaryRecoveryJournal.markCommitted(stateAtSaveStart, revAtSaveStart);
          }
          return requireDurable ? { ok: true, durable: true, mode: 'metadata' } : true;
        }
        if (typeof ctx?.saveMetadataDebounced === 'function') {
          ctx.saveMetadataDebounced();
          if (requireDurable) {
            recordStoryDiagnostic('save_only_debounced', { requireDurable: true });
            return {
              ok: false,
              durable: false,
              mode: 'debounced',
              code: 'SAVE_DEFERRED_ONLY',
              reason: '当前宿主仅支持延迟保存队列，尚未完成持久化写入；草稿已保留以防丢失',
            };
          }
          return true;
        }
      } catch (error) {
        console.error('[ST-iPhonie][Story] chat save failed', error);
        recordStoryDiagnostic('save_chat_exception', {
          requireDurable,
          reason: String(error?.message || error || 'unknown').slice(0, 140),
        });
        return requireDurable
          ? { ok: false, durable: false, mode: 'error', code: 'SAVE_FAILED', error, reason: error?.message || '写入酒馆聊天存档失败' }
          : false;
      } finally { release?.(); }
      if (requireDurable) {
        recordStoryDiagnostic('save_chat_unavailable', { requireDurable: true });
        return { ok: false, durable: false, mode: 'unavailable', code: 'SAVE_UNAVAILABLE', reason: '当前宿主未提供聊天存档保存接口' };
      }
      return true;
    };
    const next = saveChatChain.catch(() => {}).then(run);
    saveChatChain = next.then(() => {}, () => {});
    return next;
  }

  function saveMetadataDebounced() {
    const owner = chatGate.token();
    if (!owner) {
      return;
    }
    if (metadataSaveTimer && (!metadataSaveTimerOwner || chatGate.sameAs(metadataSaveTimerOwner))) {
      clearTimeout(metadataSaveTimer);
      metadataSaveTimer = null;
      metadataSaveTimerOwner = null;
    }
    const ctx = getCtx();
    if (typeof ctx?.saveMetadataDebounced === 'function') {
      ctx.saveMetadataDebounced();
      return;
    }
    metadataSaveTimerOwner = owner;
    metadataSaveTimer = setTimeout(() => {
      metadataSaveTimer = null;
      metadataSaveTimerOwner = null;
      if (!chatGate.sameAs(owner)) return;
      void saveChatConditional();
    }, 600);
  }

  async function hideChatMessageRange(start, end, unhide, { save = true, emit = true } = {}) {
    if (!chatGate.isReady() || isConflicted()) return;
    if (Number.isNaN(Number(start))) return;
    const chatList = getChat();
    const last = end ?? start;
    for (let id = Number(start); id <= Number(last); id++) {
      const msg = chatList[id];
      if (!msg) continue;
      msg.is_system = !unhide;
      if (typeof document !== 'undefined') {
        document.querySelector(`#chat .mes[mesid="${id}"]`)?.setAttribute('is_system', String(!unhide));
      }
    }
    if (save) await saveChatConditional();
    if (emit) scheduleEmit({ scope: 'archive' });
  }

  const summaryRecoveryJournal = createSummaryRecoveryJournal({
    getStorage: getRecoveryStorage,
    getChatId: getChatIdentity,
    getChatIntegrity: () => String(getChatMetadata()?.integrity || '').trim(),
    getChatScope: () => resolveChatScope(getCtx()),
    getChatAnchor: () => computeChatAnchor(getChat()),
  });

  function saveState(options = {}) {
    if (!chatGate.isReady() || isConflicted()) {
      return { status: 'not-ready', revision: 0 };
    }
    const meta = getChatMetadata();
    const state = meta?.[STORY_STORAGE_KEY] || null;
    if (!state) return { status: 'not-activated', revision: 0 };
    const liveChatLen = getChat().length;
    const prevGuard = state.chatGuard || {};
    if (liveChatLen > Number(prevGuard.highWaterLength || 0) || prevGuard.lastKnownLength !== liveChatLen) {
      state.chatGuard = {
        ...prevGuard,
        highWaterLength: Math.max(Number(prevGuard.highWaterLength || 0), liveChatLen),
        lastKnownLength: liveChatLen,
      };
    }
    try { captureChronicle(state, getChat()); } catch {}
    const recovery = summaryRecoveryJournal.stage(state, getChat(), { messageIds: options.recoveryMessageIds || [] });
    persistChatState(state, {
      prepare: current => slimVectorMemoryForSave(current?.vectorMemory, defaultVectorMemory),
      save: options.skipHostSave ? () => {} : saveMetadataDebounced,
    });
    scheduleEmit({ scope: 'state' });
    return recovery;
  }

  function saveGlobalSettings() {
    persistGlobalSettings(() => getCtx()?.saveSettingsDebounced?.());
  }

  function setBusy(value) {
    isBusy = !!value;
    scheduleEmit({ busy: isBusy });
    if (!isBusy && foregroundResumeWhenIdle) {
      foregroundResumeWhenIdle = false;
      scheduleForegroundResume('任务结束');
    }
  }

  function renderWorkbenchScope(scope, message) {
    if (message) lastStatusText = String(message);
    scheduleEmit({ scope: scope || RENDER_SCOPES.ALL, status: lastStatusText });
    return true;
  }

  function setExtensionPromptBridge(key, value, position, depth, scan, role) {
    if (isConflicted()) return;
    const ctx = getCtx();
    if (typeof ctx?.setExtensionPrompt !== 'function') return;
    ctx.setExtensionPrompt(key, value, position, depth, scan, role);
  }

  function clearAllStoryPrompts() {
    if (isConflicted()) return;
    const ctx = getCtx();
    if (typeof ctx?.setExtensionPrompt !== 'function') return;
    const keys = new Set([
      STORY_INJECTION_KEY,
      `${STORY_INJECTION_KEY}_facts`,
      `${STORY_INJECTION_KEY}_rp`,
      inlinePromptKeys.RP_STATE,
      inlinePromptKeys.SUMMARY,
      inlinePromptKeys.TABLE,
      'bakemono-rp-state-maintenance',
    ].filter(Boolean));
    for (const existing of Object.keys(ctx.extensionPrompts || {})) {
      if (existing.startsWith(STORY_INJECTION_KEY)) keys.add(existing);
    }
    for (const key of keys) {
      ctx.setExtensionPrompt(key, '', PROMPT_TYPES.NONE, 0, false, PROMPT_ROLES.SYSTEM);
    }
  }

  // Always read the live extensionSettings object through a proxy so tests or tavern resets stay in sync.
  const extensionSettingsProxy = new Proxy({}, {
    get(_t, prop) { return getExtensionSettings()[prop]; },
    set(_t, prop, value) { getExtensionSettings()[prop] = value; return true; },
    has(_t, prop) { return prop in getExtensionSettings(); },
    ownKeys() { return Reflect.ownKeys(getExtensionSettings()); },
    getOwnPropertyDescriptor(_t, prop) { return Object.getOwnPropertyDescriptor(getExtensionSettings(), prop); },
  });

  const globalSettingsService = createGlobalSettingsService({
    extensionSettings: extensionSettingsProxy,
    storageKey: STORY_STORAGE_KEY,
    sanitizeCustomTheme,
    normalizeCustomThemePreset,
    builtInCustomThemeDefinitions,
    defaultPromptPreset,
    defaultGenericPromptPreset,
    migrateBuiltInInjectionDefaults,
    legacyInjectionTemplate,
    defaultInjectionTemplate,
    defaultStoryGenerationPrompt,
    defaultMissingSummaryPrompt,
    migratePromptPresetTimelines,
    defaultStageGenerationPrompt,
    defaultEpicGenerationPrompt,
    migrateStagePromptTimeSpan,
    migrateEpicPromptTimeSpan,
    defaultGenericStoryGenerationPrompt,
    defaultGenericStageGenerationPrompt,
    defaultGenericEpicGenerationPrompt,
    createSharedVectorConfig,
    createSharedInlineGenerationConfig,
    areaPresetScopes,
    tableSchemaScopes,
    defaultTableEditPrompt,
    defaultInlineSummaryPrompt,
    defaultInlineTablePrompt,
  });
  const { ensureGlobalSettings } = globalSettingsService;

  function applySharedConfigToState(config, { state = null, skipScan = true, preservePerChatInjection = false } = {}) {
    if (!config || typeof config !== 'object') return;
    const target = state || (isActivated() ? ensureState() : null);
    if (!target) return;
    if (config.workflowMode) target.workflowMode = config.workflowMode;
    if (config.memoryStrategy) target.memoryStrategy = config.memoryStrategy;
    if (config.stageSourceMode) target.stageSourceMode = config.stageSourceMode;
    if (config.outputMode) target.outputMode = config.outputMode;
    if (config.scanRules && typeof config.scanRules === 'object') {
      target.scanRules = { ...defaultScanRules, ...clone(config.scanRules) };
    }
    if (config.classificationRules && typeof config.classificationRules === 'object') {
      target.classificationRules = { ...defaultClassificationRules, ...clone(config.classificationRules) };
    }
    if (config.previewLayouts && typeof config.previewLayouts === 'object') {
      target.previewLayouts = { ...defaultPreviewLayouts, ...clone(config.previewLayouts) };
    }
    if (config.turnSummary && typeof config.turnSummary === 'object') {
      target.turnSummary = {
        ...clone(defaultState.turnSummary),
        ...clone(config.turnSummary),
        lastProcessedMessageId: target.turnSummary?.lastProcessedMessageId ?? null,
        lastProcessedSignature: target.turnSummary?.lastProcessedSignature ?? '',
      };
      const sharedAutoCommit = config.automation?.autoCommit === true || config.automation?.mode === 'commit_hide';
      if (target.turnSummary.enabled === true && target.turnSummary.auto !== true
          && (Object.hasOwn(target.turnSummary, 'mode') || (target.workflowMode === workflowModes.GENERIC && sharedAutoCommit))) {
        target.turnSummary.auto = true;
        if (sharedAutoCommit && target.turnSummary.saveMode === 'draft') target.turnSummary.saveMode = 'commit';
        delete target.turnSummary.mode;
      }
    }
    if (config.inlineGeneration && typeof config.inlineGeneration === 'object') {
      target.inlineGeneration = mergeSharedInlineGenerationConfig(target.inlineGeneration, config.inlineGeneration, defaultState.inlineGeneration);
    }
    if (config.automation && typeof config.automation === 'object') {
      target.automation = {
        ...clone(defaultAutomation),
        ...clone(target.automation || {}),
        ...clone(config.automation),
        customApi: {
          ...clone(defaultAutomation.customApi),
          ...clone(target.automation?.customApi || {}),
          ...clone(config.automation.customApi || {}),
        },
      };
    }
    if (config.injection && typeof config.injection === 'object') {
      const prevStageOnDemand = target.injection?.stageOnDemand;
      const prevRecentStages = target.injection?.recentStages;
      const keepPerChatStageOnDemand = preservePerChatInjection || config.id === 'bakemono-shared-settings';
      const nextInj = {
        ...clone(defaultState.injection),
        ...clone(config.injection),
        ...((keepPerChatStageOnDemand || config.injection.stageOnDemand === undefined) && prevStageOnDemand !== undefined ? { stageOnDemand: prevStageOnDemand } : {}),
        ...(config.injection.recentStages === undefined && prevRecentStages !== undefined ? { recentStages: prevRecentStages } : {}),
      };
      nextInj.depth = normalizeInjectionDepth(nextInj.depth, defaultState.injection.depth);
      target.injection = nextInj;
    }
    if (config.sendTrim && typeof config.sendTrim === 'object') {
      target.sendTrim = { ...clone(defaultState.sendTrim), ...clone(config.sendTrim) };
    }
    if (config.autoHideRecent && typeof config.autoHideRecent === 'object') {
      target.autoHideRecent = {
        ...clone(defaultState.autoHideRecent),
        ...clone(config.autoHideRecent),
        managedMessageIds: Array.isArray(target.autoHideRecent?.managedMessageIds) ? target.autoHideRecent.managedMessageIds : [],
        lastRunAt: target.autoHideRecent?.lastRunAt || null,
      };
    }
    if (config.generationPrompts && typeof config.generationPrompts === 'object') {
      target.generationPrompts = { ...(target.generationPrompts || {}), ...clone(config.generationPrompts) };
    }
    const flatPrompts = {};
    for (const [srcKey, dstKey] of [['story', 'story'], ['missing', 'missing'], ['stage', 'stage'], ['epic', 'epic'], ['factsPrompt', 'facts'], ['summaryLength', 'summaryLength']]) {
      if (typeof config[srcKey] === 'string' && config[srcKey].trim()) flatPrompts[dstKey] = config[srcKey];
    }
    if (Object.keys(flatPrompts).length) {
      target.generationPrompts = { ...(target.generationPrompts || {}), ...flatPrompts };
    }
    if (target.generationPrompts?.summaryLength === 'standard') {
      target.generationPrompts.summaryLength = 'balanced';
    }
    if (config.generationTargets && typeof config.generationTargets === 'object') {
      target.generationTargets = {
        stage: { ...clone(defaultGenerationTargets.stage), ...clone(config.generationTargets.stage || {}) },
        epic: { ...clone(defaultGenerationTargets.epic), ...clone(config.generationTargets.epic || {}) },
      };
    }
    const incomingFactsSettings = config.factsSettings
      || config.facts?.settings
      || (config.facts && typeof config.facts === 'object' && !Array.isArray(config.facts.cards) ? config.facts : null);
    if (incomingFactsSettings && typeof incomingFactsSettings === 'object') {
      target.facts ||= {};
      target.facts.settings = normalizeFactSettings({ ...(target.facts.settings || {}), ...incomingFactsSettings });
    }
    if (config.vectorMemory && typeof config.vectorMemory === 'object') {
      const prevVec = target.vectorMemory || {};
      target.vectorMemory = mergeSharedVectorConfig(target.vectorMemory, config.vectorMemory, defaultVectorMemory);
      for (const apiField of ['customApi', 'queryCustomApi', 'rerankCustomApi']) {
        const incApi = config.vectorMemory[apiField];
        const prevApi = prevVec[apiField];
        if (incApi && typeof incApi === 'object' && incApi.apiKey === undefined && prevApi?.apiKey) {
          const sameUrl = normalizeCustomApiBaseUrl(target.vectorMemory[apiField]?.baseUrl || '') === normalizeCustomApiBaseUrl(prevApi.baseUrl || '');
          if (sameUrl) {
            target.vectorMemory[apiField] = { ...target.vectorMemory[apiField], apiKey: prevApi.apiKey };
          }
        }
      }
    }
    normalizeWorkflowState(target);
    markActiveConfigApplied(target, config);
    if (!skipScan && scanController) {
      try { scanBakemonoBlocks({ persist: false, render: false }); } catch {}
    }
  }

  const presetRegistry = createPresetRegistry({
    ensureGlobalSettings,
    extensionSettings: extensionSettingsProxy,
    storageKey: STORY_STORAGE_KEY,
    saveGlobalSettings,
    defaultPromptPreset,
    defaultGenericPromptPreset,
    defaultTableEditPrompt,
    defaultInlineSummaryPrompt,
    defaultInlineTablePrompt,
    getHash,
    readActiveConfig,
    createSharedVectorConfig,
    createSharedInlineGenerationConfig,
    sharedConfigVersion,
    markActiveConfigApplied,
    shouldSyncActiveConfig,
    applyPromptPresetToState: applySharedConfigToState,
    saveState,
  });
  const {
    applyGlobalActiveConfigToState,
    getActiveGlobalConfig,
    getAreaPresets,
    getPromptPresets,
    getSelectedAreaPresetId,
    getSelectedPromptPresetId,
    isBuiltInPresetId,
    makeAreaPresetId,
    makePresetId,
    setActiveGlobalConfig,
    setSelectedAreaPresetId,
    setSelectedPromptPresetId,
    syncGlobalActiveConfigToState,
  } = presetRegistry;

  const chatStateService = createChatStateService({
    defaultState,
    isChatReady,
    getChatMetadata,
    storageKey: STORY_STORAGE_KEY,
    extensionSettings: extensionSettingsProxy,
    getContext: getCtx,
    getFallbackChat: getChat,
    applyGlobalActiveConfigToState,
    fillMissingDefaults,
    migrateBuiltInInjectionDefaults,
    legacyInjectionTemplate,
    defaultInjectionTemplate,
    migrateGenerationPrompts,
    defaultStoryGenerationPrompt,
    defaultGenericStoryGenerationPrompt,
    defaultMissingSummaryPrompt,
    defaultStageGenerationPrompt,
    defaultGenericStageGenerationPrompt,
    defaultEpicGenerationPrompt,
    defaultGenericEpicGenerationPrompt,
    migrateBuiltInStructuredPrompt,
    migrateStagePromptTimeSpan,
    migrateEpicPromptTimeSpan,
    normalizeArrayFields,
    getSummaryLevel,
    blockTypes,
    sortSummariesBySource,
    normalizeInjectionMemoryBody,
    renderInjectionContent: (...args) => injectionService.renderInjectionContent(...args),
    saveState,
    getFiniteMessageIds,
    ensureObjectField,
    normalizeWorkflowState,
    defaultAutomation,
    defaultGenerationTargets,
    migrateTurnSummaryPrompt,
    defaultTurnSummaryPrompt,
    tableSchemaScopes,
    ensureGlobalSettings,
    migrateInlineSummaryPrompt,
    defaultInlineSummaryPrompt,
    defaultVectorMemory,
    migrateVectorQueryRewritePrompt,
    unique,
    getActiveCoveredStageHashes: (...args) => summaryMemoryModel.getActiveCoveredStageHashes(...args),
    getInjectionMemoryParts: (...args) => injectionService.getInjectionMemoryParts(...args),
    installCompactStateSerializer,
  });
  const { ensureState: rawEnsureState, maxStoredScanPreviewItems } = chatStateService;
  let readOnlyPreviewState = null;
  function ensureState() {
    if (readOnlyPreviewState) return readOnlyPreviewState;
    const state = rawEnsureState();
    if (state && !isDetachedChatState(state) && chatGate.isReady()) {
      stateOwners.set(state, captureCurrentOwnership());
    }
    return state;
  }

  const getKindLabel = kind => getSummaryKindLabel(kind, blockTypes);

  const contentBlockService = createContentBlockService({
    documentRef: typeof document !== 'undefined' ? document : null,
    getState: ensureState,
    parseList,
    stripConfiguredTags,
    extractConfiguredTagBlocks,
    parseTagRule,
    matchesAnyKeyword,
    blockTypes,
    workflowModes,
    stageSourceModes,
    getBlockSortKey,
  });
  const {
    classifyBlock,
    extractConfiguredSegments,
    getBlockPlainText,
    getBlocksByType,
    getBlockTitle,
    getMessageVariantKey,
    getSegmentSourceKind,
    mergeBlocks,
    shouldPersistScannedBlock,
    stripHtml,
    toPlainPreview,
  } = contentBlockService;

  const configurationService = createConfigurationService({
    query: noopQuery,
    getState: ensureState,
    defaultScanRules,
    defaultClassificationRules,
    defaultPreviewLayouts,
    defaultAutomation,
    defaultStoryGenerationPrompt,
    defaultMissingSummaryPrompt,
    defaultStageGenerationPrompt,
    defaultEpicGenerationPrompt,
    defaultTurnSummaryPrompt,
    defaultTableEditPrompt,
    defaultInlineSummaryPrompt,
    defaultInlineTablePrompt,
    defaultInjectionTemplate,
    defaultGenerationTargets,
    defaultVectorMemory,
    defaultState,
    turnProcessingModes,
    tableSchemaScopes,
    extensionPromptRoles: PROMPT_ROLES,
    memoryStrategies,
    workflowModes,
    stageSourceModes,
    makePresetId: presetRegistry.makePresetId,
    getStageSourceMode: (...args) => summarySelectors.getStageSourceMode(...args),
    createSharedInlineGenerationConfig,
    createSharedVectorConfig,
    getActiveGlobalConfig,
    setActiveGlobalConfig,
    markActiveConfigApplied,
    saveState,
    ensureGlobalSettings,
    extensionSettings: extensionSettingsProxy,
    storageKey: STORY_STORAGE_KEY,
    getContext: getCtx,
    shouldBootstrapSharedConfig,
    isStateConfigNewerThanActive,
  });
  const {
    bootstrapSharedConfigurationFromCurrentChat,
    getConfigPayloadFromState,
    persistSharedConfigurationFromState,
    recoverNewerSharedConfigurationFromState,
  } = configurationService;

  const scanController = createScanController({
    getState: ensureState,
    getContext: getCtx,
    getFallbackChat: getChat,
    extractConfiguredSegments,
    getSegmentSourceKind,
    getMessageVariantKey,
    getHash,
    classifyBlock,
    getBlockTitle,
    shouldPersistScannedBlock,
    toPlainPreview,
    mergeBlocks,
    unique,
    maxStoredScanPreviewItems,
    saveState,
    syncInjection: (...args) => injectionService.syncInjection(...args),
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    query: noopQuery,
    persistSharedConfigurationFromState,
    confirmDanger: async () => true,
    defaultScanRules,
    defaultClassificationRules,
    defaultPreviewLayouts,
  });
  const { scanBakemonoBlocks } = scanController;

  const summarySources = createSummarySourceService({
    getState: ensureState,
    getChat,
    getChatIdentity,
    getCurrentIntegrity: () => String(getChatMetadata()?.integrity || '').trim(),
    isSameSaveState,
  });

  const summaryMemoryModel = createSummaryMemoryModel({
    blockTypes,
    memoryStrategies,
    memoryRecordStatuses,
    dedupeByHash,
    getSummarySortKey,
    getSummaryLevel,
    getFiniteMessageIds,
    unique,
    getBlockTitle,
    formatSourceRange,
    getBlockSortKey,
    getKindLabel,
    getDefaultDraftTitle: (...args) => summaryDraftService.getDefaultDraftTitle(...args),
    getSourceStart,
  });
  const {
    getActiveCoveredStageHashes,
    getActiveEpicMemoryBlocks,
    getStageMemoryBlocks,
    summaryToBlock,
  } = summaryMemoryModel;

  const summarySelectors = createSummarySelectors({
    getState: ensureState,
    getChat,
    getBlocksByType,
    blockTypes,
    stageSourceModes,
    workflowModes,
    defaultAutomation,
    dedupeByHash,
    summaryToBlock,
    getSortedTargetBlocks,
  });
  const {
    getAutoStageTargets,
    getStageSourceMode,
    getStageMaterialOverview,
    getStoryMaterialBlocks,
    getUnsummarizedMultiSummaryBlocks,
    getUnsummarizedStageBlocks,
    getUnsummarizedStoryBlocks,
  } = summarySelectors;

  const sendTrim = createSendTrim({
    ensureState,
    getChat,
    resolveSummaryGraph,
    summarySourceFloors,
    blockTypes,
    parseList,
    stripConfiguredTags,
    extractConfiguredTagBlocks,
    getInjectionSummaryPlan: (state, opts) => injectionService.getActiveSummaryPlan(state, opts),
  });

  const requestCounts = createRequestCounts();

  function hostContextTokens() {
    const ctx = getCtx();
    for (const name of ['getMaxContextTokens', 'getMaxContextSize']) {
      try {
        const value = typeof ctx?.[name] === 'function' ? Number(ctx[name]()) : 0;
        if (value > 0) return value;
      } catch {}
    }
    const maxCtx = Number(ctx?.maxContext || ctx?.chatCompletionSettings?.openai_max_context || 0);
    return maxCtx > 0 ? maxCtx : 0;
  }

  function summaryMaterialChars() {
    return summaryMaterialBudget(ensureState().automation?.apiProvider === 'custom' ? 0 : hostContextTokens());
  }

  // Bridge to ST-iPhonie's unified text engine (supports tavern main, custom direct, /proxy/, and Tavern Connection Profile, with full Logs & Ledger!).
  async function generateViaPhone({ prompt, systemPrompt, signal, storyTrace = {kind:"查询改写"}, allowDuringGeneration = false }) {
    const ctx = getCtx();
    if (!allowDuringGeneration) {
      await waitForHostIdle({ signal });
    }
    if (backend?.generateText) {
      const messages = systemPrompt
        ? [{ role: 'system', content: String(systemPrompt) }, { role: 'user', content: String(prompt || '') }]
        : String(prompt || '');
      return await backend.generateText(ctx, {
        use: 'story',
        prompt: messages,
        plainText: true,
        responseLength: 4000,
        waitForIdle: !allowDuringGeneration,
        allowDuringGeneration,
        signal, storyTrace,
      });
    }
    if (typeof ctx?.generateRaw === 'function') {
            const log = backend?.requestLog;
            storyTrace.id = log?.add('剧情 · 酒馆主模型', {prompt, systemPrompt, taskId:storyTrace.taskId, kind:storyTrace.kind});
            try {
                const value = await ctx.generateRaw({prompt,systemPrompt});
                log?.finish(storyTrace.id, {answer:value});
                return value;
            } catch (error) { log?.finish(storyTrace.id,error,true); throw error; }
    }
    throw new Error('当前环境没有可用的文字模型接口');
  }

  const generationClient = createGenerationClient({
    recordRequest: requestCounts.record,
    formatApiFailure,
    ensureState,
    generateRaw: generateViaPhone,
    normalizeCustomApiBaseUrl,
    getCustomChatCompletionsUrl,
    defaultAutomation,
    fetchImpl, requestLog:backend?.requestLog,
    recordText:(prompt, answer) => backend?.ledger?.text?.('story',prompt,answer),
    getTavernHeaders: () => getCtx()?.getRequestHeaders?.() || {},
    readCustomApiFieldsFromUi: () => {},
    toastr: toastrAdapter,
    getCustomModelsUrl,
    extractCustomModelIds,
    renderCustomModelOptions: () => {},
  });
  const { callGenerationModel } = generationClient;

  const phoneEmbedBridge = {
    logFailure: details => backend?.logEmbeddingFailure?.(details),
    isReady: () => Boolean(backend?.embedReady?.()),
    spaceKey: () => {
      const cfg = backend?.settings?.embed || {};
      return embedSpaceKey(cfg);
    },
    endpoint: () => ({
      baseUrl: String(backend?.settings?.embed?.url || '').trim(),
      apiKey: String(backend?.embedKey || '').trim(),
    }),
    embed: async (texts, options) => {
      if (!backend?.embed) throw new Error('小手机向量模型未就绪');
            const send = backend.embedFetch;
            const fetch = send && backend.requestLog?.fetch?.(send,options?.requestKind === 'cardEmbedding' ? '剧情 · 实体向量' : '剧情 · 小手机向量',{compact:true});
            return await backend.embed(texts, null, {...options, ...(fetch ? {fetch,story:true} : {})});
    },
  };

  function deriveCurrentSceneFrame(state, { factsData = null, lookbackFloors = 6 } = {}) {
    const rawMessages = getChat() || [];
    const excludedId = Number.isInteger(activeExcludeMessageId) ? activeExcludeMessageId : null;
    const messages = excludedId !== null ? rawMessages.slice(0, excludedId) : rawMessages;
    const graph = resolveSummaryGraph(state);
    const scope = buildSourceValidityScope({
      state,
      chat: rawMessages,
      chatIdentity: getChatIdentity(),
      excludeMessageId: excludedId,
      summaryGraph: graph,
    });
    const rawFactsObj = factsData || factsController.facts(state);
    const factsObj = scope.buildScopedFactsState(rawFactsObj);
    const minSceneFloor = Math.max(0, messages.length - 12);
    const recentSceneSummaries = [...(state?.storySummaries || []), ...(state?.blocks || []).filter(block => !block?.isGeneratedSummary)]
      .map(item => {
        if (!item?.content || item?.carriedOver || item?.metadata?.carriedOver || item?.externalImport || item?.metadata?.externalImport) return null;
        const st = getSummaryStatus(state, item, graph);
        if (st && (!st.valid || st.driftCode === 'source_missing')) return null;
        const declared = collectSummaryDeclaredFloors(state, item, graph);
        if (declared.maxFloor !== null && declared.maxFloor > scope.effectiveMaxFloor) return null;
        const resolvedFloors = graph ? summarySourceFloors(state, item, graph) : [];
        const rawFloors = [...(Array.isArray(item?.sourceMessageIds) ? item.sourceMessageIds : []), item?.messageId]
          .filter(v => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean')
          .map(Number)
          .filter(Number.isInteger);
        const floors = resolvedFloors.length ? resolvedFloors : (declared.floors.length ? declared.floors : rawFloors);
        if (!floors.length) return null;
        const floorEnd = Math.max(...floors);
        if (floorEnd < minSceneFloor || floorEnd >= messages.length || !messages[floorEnd]) return null;
        if (excludedId !== null && (floors.includes(excludedId) || declared.explicitFloors.has(excludedId))) return null;
        if (!scope.includeHidden) {
          if (floors.some(fl => rawMessages[fl]?.is_system === true)) return null;
          if (declared.floors.some(fl => rawMessages[fl]?.is_system === true)) return null;
          if (!declared.floors.length && declared.minFloor !== null && declared.maxFloor !== null) {
            for (let fl = declared.minFloor; fl <= Math.min(declared.maxFloor, scope.effectiveMaxFloor); fl++) {
              if (rawMessages[fl]?.is_system === true) return null;
            }
          }
        }
        return { floorEnd, content: item.content, drifted: Boolean(st?.drift) };
      })
      .filter(Boolean);
    const ctx = getCtx();
    const userName = String(ctx?.name1 || [...messages].reverse().find(m => m?.is_user && typeof m.name === 'string' && m.name.trim())?.name || '').trim();
    return deriveSceneFrame({
      chat: messages,
      summaries: recentSceneSummaries,
      facts: factsObj,
      userName,
      clockTime: storyTimeContext(state),
      lookbackFloors: Math.min(8, Math.max(4, Number(factsObj?.settings?.recentFloors) || lookbackFloors)),
    });
  }

  const hasBrowserOrigin = typeof globalThis.location?.origin === 'string' && /^https?:\/\//i.test(globalThis.location.origin);
  const vectorSidecar = hasBrowserOrigin ? createVectorSidecar({
    getHeaders: () => getCtx()?.getRequestHeaders?.() || {},
    getChatKey: getChatIdentity,
    getHash,
    fetchImpl,
    warn: (...args) => console.warn(...args),
  }) : null;

  const vectorMemoryService = createVectorMemoryService({
    recordRequest: requestCounts.record,
    getSkippedFloorIds: () => sendTrim.skippedIds(),
    getChatIdentity,
    isSameSaveState,
    getEconomyMvuSnapshot: messages => readLiveMvuSnapshot(messages),
    getExcludeMessageId: () => activeExcludeMessageId,
    getFactsHints: (state, text, options) => factsRecallHints(options?.scopedFacts || factsController.facts(state), text, options),
    getFactsState: state => factsController.facts(state),
    getUserName: () => String(getCtx()?.name1 || '').trim(),
    getSceneEntities: state => {
      const frame = deriveCurrentSceneFrame(state);
      return [...(frame.presentNames || []), ...(frame.location ? [frame.location] : [])];
    },
    getStageMemoryBlocks,
    vectorSidecar,
    phoneEmbed: phoneEmbedBridge,
    formatApiFailure,
    defaultVectorMemory,
    getState: ensureState,
    normalizeLineEndings,
    stripHtml,
    parseList,
    extractConfiguredTagBlocks,
    stripConfiguredTags,
    unique,
    getContext: getCtx,
    getFallbackChat: getChat,
    toPlainPreview,
    normalizeCustomApiBaseUrl,
    getCustomChatCompletionsUrl,
    extractChatCompletionText,
    rewriteWithTavern: opts => generateViaPhone({ ...opts, allowDuringGeneration: true, storyTrace: { kind: '查询改写' } }),
    rewriteWithStory: opts => callGenerationModel({ ...opts, requestKind: 'rewrite' }),
    parseVectorQueryRewritePayload,
    getClippedVectorText,
    computeHybridRerankScore,
    getMessageVariantKey,
    getHash,
    getActiveCoveredStageHashes,
    memoryStrategies,
    getActiveEpicMemoryBlocks,
    getInjectionSummaryPlan: (state, opts) => injectionService.getActiveSummaryPlan(state, opts),
    getFiniteMessageIds,
    getSourceStart,
    getSourceEnd,
    getBlockTitle,
    getKindLabel,
    getBlockPlainText,
    blockTypes,
    saveState,
    compactEmbedding,
    createLocalEmbedding,
    getCustomEmbeddingsUrl,
    getCustomRerankUrl,
    readVectorMemoryFieldsFromUi: () => {},
    syncInjection: (...args) => injectionService.syncInjection(...args),
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    toastr: toastrAdapter,
    cosineSimilarity,
    countKeywordHits,
    selectHybridCandidates,
    auditStaleEvidence: s => factsController?.auditStaleEvidence?.(s),
    fetchImpl, requestLog:backend?.requestLog,
  });
  const {
    buildVectorMemoryIndex,
    getVectorQueryText,
    getVectorSourceSignature,
    markVectorIndexDirty,
    renderVectorMemorySection,
    retrieveVectorMemoryHits,
    cancelVectorRecall,
    invalidateRecallCache,
    cancelVectorTimers,
    clearVectorRecall,
    scheduleVectorAutoIndex,
  } = vectorMemoryService;

  const archiveController = createArchiveController({
    query: noopQuery,
    getSendTrimSummary: (sources, state) => sendTrim.summary(sources, state),
    getSkippedFloorIds: state => sendTrim.skippedIds(state),
    getChat,
    getContext: getCtx,
    scanBakemonoBlocks,
    ensureState,
    isSameSaveState,
    isChatReady,
    blockTypes,
    getFiniteMessageIds,
    unique,
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    toastr: toastrAdapter,
    confirmDanger: async () => true,
    hideChatMessageRange,
    saveChatConditional,
    saveState,
    defaultState,
    memoryStrategies,
    confirm: async () => true,
    logError: (...args) => console.error(...args),
  });
  const {
    getActualHiddenMessageIds,
    getAutoHideRecentPlan,
    getStageCoveredMessageIds,
    getSummaryCoveredMessageIds,
    hideBeforeRecentMessages,
    hideCoveredMessages,
    parseMessageRangeInput,
    restoreAutoHiddenMessages,
    restoreHiddenMessages,
    scheduleAutoHideRecent,
    cancelAutoHideRecent,
    setMessageRangeHidden,
  } = archiveController;

  const injectionService = createInjectionService({
    getChat,
    ensureState,
    getActiveEpicMemoryBlocks,
    getMultiSummaryLabel,
    getActiveCoveredStageHashes,
    getStageMemoryBlocks,
    memoryStrategies,
    renderVectorMemorySection,
    isRecallReady: (...args) => vectorMemoryService.isRecallReady(...args),
    getSkippedFloorIds: state => sendTrim.skippedIds(state),
    getChatIdentity,
    getEconomyMvuSnapshot: messages => readLiveMvuSnapshot(messages),
    getExcludeMessageId: () => activeExcludeMessageId,
    getUserName: () => String(getCtx()?.name1 || '').trim(),
    onVectorHitsBudgeted: (state, keptHits) => vectorMemoryService.updatePendingDedupeHits?.(state, keptHits),
    renderFactsSection: (state, recentParts) => {
      factsController.auditStaleEvidence(state);
      const validityScope = recentParts?.sourceValidityScope || null;
      const rawUnconsolidated = recentParts?.unconsolidated ?? factsController.unconsolidatedSummaries(state, {
        coveredHashes: recentParts?.coveredHashes,
        genericInjected: recentParts?.genericInjected,
        validityScope,
      });
      const safeUnconsolidated = validityScope && Array.isArray(rawUnconsolidated)
        ? rawUnconsolidated.filter(item => validityScope.isSummaryValidForUse(item))
        : rawUnconsolidated;
      const enriched = recentParts && typeof recentParts === 'object'
        ? {
            ...recentParts,
            unconsolidated: safeUnconsolidated,
          }
        : recentParts;
      const defaultFactsBudget = factsController.injectionBudget(state).chars;
      const effectiveFactsBudget = Number.isFinite(Number(recentParts?.budgetCharsOverride)) && Number(recentParts.budgetCharsOverride) > 0
        ? Math.min(defaultFactsBudget, Math.floor(Number(recentParts.budgetCharsOverride)))
        : defaultFactsBudget;
      const factsSource = recentParts?.scopedFacts || factsController.facts(state);
      const result = renderFactsSection(factsSource, enriched, { budgetChars: effectiveFactsBudget });
      if (result?.plan && Number.isInteger(recentParts?.factsDepth)) result.plan.depth = recentParts.factsDepth;
      if (!recentParts?.previewOnly) factsController.noteInjection(state, result);
      return result;
    },
    setExtensionPrompt: setExtensionPromptBridge,
    injectionKey: STORY_INJECTION_KEY,
    extensionPromptTypes: PROMPT_TYPES,
    extensionPromptRoles: PROMPT_ROLES,
    defaultState,
    defaultInlineSummaryPrompt,
    defaultInlineTablePrompt,
    inlinePromptKeys,
    defaultInjectionTemplate,
    renderInjectionTemplate,
  });
  const {
    getInjectionMemoryParts,
    renderInjectionContent,
    getStageOnDemandStatus,
    renderInlinePrompt,
    syncInjection,
    syncInlineGenerationPrompts,
    updateInjectionFromSummaries,
  } = injectionService;

  const overviewTokenManifest = createOverviewTokenManifest({
    describeRequests: requestCounts.describe,
    query: noopQuery,
    getSendTrimSummary: (sources, state) => sendTrim.summary(sources, state),
    getState: ensureState,
    getHash,
    countTokens: async value => {
      const ctx = getCtx();
      if (typeof ctx?.getTokenCountAsync === 'function') return await ctx.getTokenCountAsync(value, 0);
      return roughTokens(value);
    },
    getInjectionMemoryParts,
    renderInjectionContent,
    renderInlinePrompt,
    defaultInjectionTemplate,
    defaultInlineSummaryPrompt,
    defaultInlineTablePrompt,
    getLastPromptUsage: async () => null,
    getActiveTab: () => 'overview',
    logWarning: (...args) => console.warn(...args),
  });

  const workflowOverviewModel = createWorkflowOverviewModel({
    getState: ensureState,
    getChat,
    getContext: getCtx,
    buildFloorMemoryIndex,
    createMemoryOrchestrationPlan,
    memoryStrategies,
    workflowModes,
    stageSourceModes,
    getStageSourceMode,
    getUnsummarizedStoryBlocks,
    getIsBusy: () => isBusy,
    isTaskQueueRunning: () => summaryTaskQueue.isRunning(),
    logWarning: (...args) => console.warn(...args),
  });
  const {
    getCurrentFloorMemoryIndex,
    getMemoryOrchestrationPlan,
    getOverviewHealth,
    getOverviewRecommendation,
    getWorkflowStatusText,
  } = workflowOverviewModel;

  const summaryGenerationController = createSummaryGenerationController({
    getMaterialBudget: summaryMaterialChars,
    getStageMaterialOverview,
    summarySources,
    getIsBusy: () => isBusy,
    scanBlocks: options => scanBakemonoBlocks(options),
    getState: ensureState,
    getUnsummarizedStoryBlocks,
    getAutoStageTargets,
    getUnsummarizedStageBlocks,
    getUnsummarizedMultiSummaryBlocks,
    getStoryMaterialBlocks,
    readGenerationTargetSettings: () => {},
    promptGenerationTargetSelection: async (_kind, _count, _extra) => ensureState().generationTargets?.[_kind] || defaultGenerationTargets.stage,
    selectGenerationTargets,
    partitionGenerationTargets,
    findTargetContinuityGaps,
    getFloorMemoryIndex: state => workflowOverviewModel.getCurrentFloorMemoryIndex(state),
    confirmGenerationTargets: async () => true,
    getTargetSelectionLabel: (kind, config) => config?.mode === 'all' ? '全部未整理' : `按配置(${kind})`,
    getStageSourceMode,
    renderGenerationPrompt,
    defaultStoryGenerationPrompt,
    getSourceMessageIdsFromBlocks,
    enqueueSummaryTask: (...args) => summaryTaskQueue.enqueueSummaryTask(...args),
    processTaskQueue: (...args) => summaryTaskQueue.processTaskQueue(...args),
    blockTypes,
    defaultGenerationTargets,
    getSourceStart,
    getSourceEnd,
    formatSourceRange,
    getNextMultiSummaryLevel,
    getMultiSummaryLabel,
    unique,
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    toastr: toastrAdapter,
    confirmDanger: async () => true,
    confirm: async () => true,
  });
  const {
    buildEpicSystemPrompt,
    buildStageSystemPrompt,
    buildStoryUserPrompt,
    generateEpicBatchTasks,
    generateEpicDraft,
    generateStageBatchTasks,
    generateStageDraft,
  } = summaryGenerationController;

  const summaryBackfillController = createSummaryBackfillController({
    summarySources,
    query: noopQuery,
    getIsBusy: () => isBusy,
    getState: ensureState,
    getContext: getCtx,
    getFallbackChat: getChat,
    parseList,
    stripConfiguredTags,
    extractConfiguredTagBlocks,
    stripPostProcessNoise,
    unique,
    getHash,
    getMessageVariantKey,
    getFiniteMessageIds,
    formatSourceRange,
    getSourceStart,
    getSourceEnd,
    blockTypes,
    defaultAutomation,
    defaultMissingSummaryPrompt,
    buildStoryUserPrompt,
    buildStageSystemPrompt,
    buildTurnReferenceSystemPrompt: (...args) => turnProcessingController.buildTurnReferenceSystemPrompt(...args),
    createDraft: (...args) => summaryDraftService.createDraft(...args),
    enqueueSummaryTask: (...args) => summaryTaskQueue.enqueueSummaryTask(...args),
    parseMessageRangeInput,
    saveState,
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    toastr: toastrAdapter,
    confirmDanger: async () => true,
  });
  const {
    createMissingSummaryDraftFromBatchItem,
    hydrateBackfillTask,
    messageHasConfiguredSummary,
    planBackfill, enqueuePlan,
  } = summaryBackfillController;

  const runDirectGeneration = async (labelOrOptions, fn, doneLabel = '', scope = RENDER_SCOPES.ALL) => {
    const task = typeof labelOrOptions === 'function'
      ? labelOrOptions
      : typeof fn === 'function'
        ? fn
        : labelOrOptions?.task;
    const startText = typeof labelOrOptions === 'string' ? labelOrOptions : (labelOrOptions?.label || '');
    const endText = typeof doneLabel === 'string' ? doneLabel : (labelOrOptions?.doneLabel || '');
    const targetScope = scope || labelOrOptions?.scope || RENDER_SCOPES.ALL;
    if (typeof task !== 'function') throw new Error('内部生成任务无效');
    if (startText) renderWorkbenchScope(targetScope, startText);
    setBusy(true);
    try {
      const result = await task();
      if (endText) renderWorkbenchScope(targetScope, endText);
      return result;
    } finally {
      setBusy(false);
    }
  };

  const summaryDraftService = createSummaryDraftService({
    summarySources,
    getChat,
    ensureState,
    getHash,
    getBlockTitle,
    blockTypes,
    messageHasConfiguredSummary,
    toastr: toastrAdapter,
    saveChatConditional,
    scanBakemonoBlocks,
    updateInjectionFromSummaries,
    saveState,
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    confirmDanger: async () => true,
    getSummaryTaskQueue: () => summaryTaskQueue,
    setBusy,
    processTaskQueue: (...args) => summaryTaskQueue.processTaskQueue(...args),
    getSourceStart,
    getSourceEnd,
    getSummaryLevel,
    sortSummariesBySource,
    unique,
    mergeBlocks,
    getKindLabel,
    runGeneration: runDirectGeneration,
    callGenerationModel,
    buildEpicSystemPrompt,
    buildStageSystemPrompt,
    persistSharedConfigurationFromState,
    getFiniteMessageIds,
    formatSourceRange,
    hideChatMessageRange,
    markVectorIndexDirty,
    parseList,
    extractConfiguredSegments,
    removeExactTextBlock,
    confirm: async () => true,
    onSummaryCommitted: async (summary, draft, owner, options) => {
      if (owner !== ensureState() || isDetachedChatState(owner)) return;
      const stage = summary.type === blockTypes.STAGE;
      if (stage || summary.type === blockTypes.EPIC) scheduleMergeCheck(owner);
      factsController.onSummaryCommitted(summary);
      // The automatic queue owns its own hide/undo transaction.
      if (stage && !options.fromQueue && owner.automation?.hideOnCommit && owner === ensureState()) {
        try {
          await hideCoveredMessages({ confirm: false, silent: true, preserveRecent: owner.automation.autoHidePreserveRecent ?? 2 });
        } catch (error) { toastrAdapter.warning('总结已保存，隐藏旧楼失败，请在楼层管理中重试。'); }
      }
    },
    applyFactsDraft: (draftId, options) => factsController.applyDraft(draftId, options),
    isChatReady,
    captureOwnership: captureCurrentOwnership,
    verifyOwnership: verifyCapturedOwnership,
    recordDiagnostic: recordStoryDiagnostic,
  });
  const {
    commitAllMissingSummaryDrafts,
    commitDraft,
    commitMissingSummaryDraft,
    createDraft,
    deleteSavedSummary,
    deleteSavedSummariesBatch,
    discardDraft,
    findSavedSummaryByHash,
    markAffectedAutoSummaryTransactions,
    normalizeGeneratedBakemono,
    recordAutoSummaryTransaction,
    regenerateDraft,
    removeMissingSummaryDraftsAndTasks,
    rollbackAutoSummaryTransaction,
    saveEditedSummary,
    undoLastCommit,
  } = summaryDraftService;

  const turnProcessingController = createTurnProcessingController({
    summarySources,
    getContext: getCtx,
    getChat,
    getChatMetadata,
    ensureState,
    getHash,
    blockTypes,
    stripPostProcessNoise,
    extractAllTaggedBlocks,
    normalizeGeneratedBakemono,
    createDraft,
    defaultInlineSummaryPrompt,
    commitDraft,
    saveState,
    formatSourceRange,
    toastr: toastrAdapter,
    stripTableEditTags,
    updateInjectionFromSummaries,
    saveChatConditional,
    scheduleRenderAll: () => scheduleEmit({ scope: RENDER_SCOPES.ALL }),
    syncInjection,
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    getSourceMessageIdsFromBlocks,
    renderGenerationPrompt,
    defaultTurnSummaryPrompt,
    getSourceStart,
    stripHtml,
    stripConfiguredTags,
    filterTextByConfiguredTags,
    parseList,
    turnProcessingModes,
    runGeneration: runDirectGeneration,
    callGenerationModel,
    extractTaggedContent,
    isChatReady,
    getChatIdentity,
    captureOwnership: captureCurrentOwnership,
    verifyOwnership: verifyCapturedOwnership,
    waitUntilIdle: async ({ manual = false } = {}) => {
      if (!manual || isUsingTavernMainModel()) await waitForHostIdle();
    },
  });
  const {
    captureInlineGenerationFromLatestMessage,
    findLatestAssistantTurn,
    healMissingTurnSummaries,
    processLatestTurnSummary,
    scheduleInlineGenerationCapture,
    cancelInlineCapture,
  } = turnProcessingController;

  const factsController = createFactsController({
    getState: ensureState,
    getContextTokens: hostContextTokens,
    getUserName: () => String(getCtx()?.name1 || '').trim(),
    getChatIdentity,
    getChat,
    isChatReady,
    isGenerating: isHostGenerating,
    getCardEmbeddings: state => vectorMemoryService.getCachedFactCardEmbeddingsSync(state),
    prepareCardEmbeddings: state => vectorMemoryService.warmFactCardEmbeddings(state),
    ensureScannedBlocks: () => scanBakemonoBlocks({ persist: false, render: false, inject: false }),
    isSameSaveState,
    summaryStatus: (state, item, graph) => getSummaryStatus(state, item, graph),
    getSummaryGraph: state => resolveSummaryGraph(state),
    saveState,
      persistFacts:async (state, write, verify) => {
        verify();
        const result = await saveChatConditional({requireDurable:true, stage:() => {
          verify();
          return stageFactWrite(ensureState(), write);
        }});
        if (result?.ok && isSameSaveState(state, ensureState())) {
          try { verify({ postSave: true }); }
          catch (error) {
            await saveChatConditional({requireDurable:true});
            throw error;
          }
          cancelVectorRecall();
        }
        return result;
        },
    enqueueSummaryTask: (...args) => summaryTaskQueue.enqueueSummaryTask(...args),
    blockTypes,
    getBlockPlainText,
    toastr: toastrAdapter,
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    syncInjection: () => syncInjection(),
    onFactsMutated: (state, info = {}) => {
      if (!state) return;
      invalidateRecallCache(state);
      if (state.vectorMemory) {
        // Drop cached hits that could carry superseded milestones or derived state chains from before the fact correction.
        state.vectorMemory.lastHits = [];
        state.vectorMemory.dirty = true;
      }
      if (typeof vectorMemoryService?.markHierarchyFloorsDirty === 'function') {
        vectorMemoryService.markHierarchyFloorsDirty(state, []);
      }
      void info;
    },
    confirm: async () => true,
    persistSharedConfigurationFromState,
    createDraft,
    setTimer: (fn, ms) => {
      const id = setTimeout(() => {
        factsTimers.delete(id);
        if (!disposed) fn();
      }, ms);
      factsTimers.add(id);
      if (typeof id?.unref === 'function') id.unref();
      return id;
    },
    clearTimer: id => {
      factsTimers.delete(id);
      clearTimeout(id);
    },
    getLegacy: state => {
      let projection = null;
      try { projection = Array.isArray(state.rpCore?.facts) ? replayLedger(state.rpCore, applyDomainFact).projection : null; } catch { projection = null; }
      return {
        projection,
        information: projection ? currentInformation(state.rpCore, {}) : [],
        tables: state.tableDatabase?.tables || [],
      };
    },
  });

  const {
    readLiveMvuSnapshot,
    syncEconomyMvuIfPresent,
    commitEconomyAction,
    ingestTurnEconomyFromFloor,
    bindEconomyFieldAuthority,
    retractEconomyEvent,
    resolvePendingEconomyItem,
    getEconomyState,
    getEconomyJournalView,
    getEconomyInspector,
    exportEconomyBackupState,
    importEconomyBackupState,
    applyEconomyTemplate,
    setEconomyFieldLock,
  } = createStoryEconomyController({
    getCtx,
    getChat,
    getChatMetadata,
    getChatIdentity,
    isDisposed: () => disposed,
    isConflicted,
    isActivated,
    isChatReady: () => chatGate.isReady(),
    syncIfChatDrifted,
    ensureState,
    requireActive,
    captureCurrentOwnership,
    verifyCapturedOwnership,
    isSameSaveState,
    saveChatConditional,
    saveState,
    syncInjection,
    scheduleEmit,
    renderScopeAll: RENDER_SCOPES.ALL,
    clone,
  });

  const summaryTaskQueue = createSummaryTaskQueue({
        requestLog:backend?.requestLog,
        validateFactsTask:(task,state) => {
        factsController.checkMaterials(task,state);
            if (task.metadata.factsStamp && task.metadata.factsStamp !== factsController.factStamp(factsController.facts(state)))
                throw Object.assign(Error('依据的事实已变化，请移除旧任务并重新整理。'), {code:'stale_facts',stage:'validation'});
        },
    explainFailure: (error, task) => {
      const base = explainContextOverflow(error?.message || String(error), task?.kind);
      if (error?.code === 'missing_json') {
        const usingTavernMain = isUsingTavernMainModel(ensureState());
        if (usingTavernMain && !base.includes('酒馆主模型')) {
          return `${base} 当前走的是酒馆主模型，若回复成了正文或被预设改写，建议在剧情设置里切换独立文字模型。`;
        }
      }
      return base;
    },
    summarySources,
    rebuildMissingTask: task => summaryBackfillController.rebuildMissingTask(task),
    hydrateTask: (task, state) => hydrateBackfillTask(task, state),
    getTaskSourceSignature: task => task.kind === blockTypes.FACTS
      ? factsController.sourceSignature(task)
      : JSON.stringify((task.sourceMessageIds || []).map(id => [id, getChat()[id] ? getMessageVariantKey(getChat()[id]) : null, getHash(stripPostReplyTags(getChat()[id]?.mes || '').trim())])),
    getState: ensureState,
    getHash,
    getKindLabel,
    saveState,
    renderWorkbenchScope,
    renderTaskQueueProgress: text => {
      if (text) lastStatusText = String(text);
      scheduleEmit({ scope: RENDER_SCOPES.DRAFTS, status: lastStatusText });
    },
    workbenchRenderScopes: RENDER_SCOPES,
    getIsBusy: () => isBusy,
    setBusy,
    toastr: toastrAdapter,
    callGenerationModel,
    parseMissingSummaryBatchResult,
    normalizeGeneratedBakemono,
    createMissingSummaryDraftFromBatchItem,
    createDraft,
    commitDraft,
    blockTypes,
    defaultAutomation,
    hideCoveredMessages,
    recordAutoSummaryTransaction,
    switchWorkbenchTab: () => true,
    confirmDanger: async () => true,
    historyState: { page: 1 },
    resultHandlers: { [blockTypes.FACTS]: (...args) => factsController.handleTaskResult(...args) },
    isChatReady,
    captureOwnership: captureCurrentOwnership,
    verifyOwnership: verifyCapturedOwnership,
    waitUntilIdle: async ({ signal, automatic = true } = {}) => {
      if (automatic || isUsingTavernMainModel()) await waitForHostIdle({ signal });
    },
    recordDiagnostic: recordStoryDiagnostic,
  });

  function getStageAutomationStatus(state = ensureState(), floorIndex = null) {
    try {
      const idx = floorIndex || getCurrentFloorMemoryIndex(state);
      const materials = getStageMaterialOverview({ newOnly: true });
      const batch = getAutoStageTargets(materials.targets);
      return stageAutomationStatus(state, materials, {
        batch,
        records: idx?.records || [],
        busy: Boolean(isBusy || summaryTaskQueue.isRunning()),
      });
    } catch {
      return null;
    }
  }

  let mergeTimer;
  function scheduleMergeCheck(owner) {
    clearTimeout(mergeTimer);
    mergeTimer = setTimeout(async () => {
      if (disposed || !isActivated() || !chatGate.isReady() || !isSameSaveState(owner, ensureState()) || isConflicted()) return;
      if (isHostGenerating()) {
        deferredWhileGenerating = true;
        return;
      }
      try { await memoryOrchestrator.maybeRunAutoEpic(); }
      catch (error) { toastrAdapter.warning(error?.message || '长期总结暂未合并'); }
    }, 300);
  }

  function validMaterials(items) {
    const state = ensureState(), graph = resolveSummaryGraph(state);
    return items.filter(item => getSummaryStatus(state, item, graph).valid);
  }
  const memoryOrchestrator = createMemoryOrchestrator({
    getUnsummarizedStageBlocks: () => validMaterials(getUnsummarizedStageBlocks()),
    getUnsummarizedMultiSummaryBlocks: () => validMaterials(getUnsummarizedMultiSummaryBlocks()),
    generateEpicDraft,
    getSortedTargetBlocks,
    getMaterialBudget: summaryMaterialChars,
    getStageAutomationStatus,
    noteFactsActivity: () => factsController.noteActivity(),
    resumeFacts: () => factsController.resume(),
    consolidateFacts: () => factsController.maybeRun({ trigger: 'auto' }),
    isChatReady,
    isSameSaveState,
    ensureState,
    isBusy: () => isBusy,
    scanBakemonoBlocks,
    getUnsummarizedStoryBlocks,
    getStageSourceMode,
    getHash,
    saveState,
    defaultAutomation,
    toastr: toastrAdapter,
    renderWorkbenchScope,
    workbenchRenderScopes: RENDER_SCOPES,
    generateStageDraft,
    turnProcessingModes,
    processLatestTurnSummary,
    healMissingTurnSummaries,
    getCurrentFloorMemoryIndex,
    getMemoryOrchestrationPlan,
    captureInlineGenerationFromLatestMessage,
    scheduleInlineGenerationCapture,
    scheduleAutoHideRecent,
    markVectorIndexDirty,
    scheduleVectorAutoIndex,
    syncInjection,
    scheduleRenderAll: () => scheduleEmit({ scope: RENDER_SCOPES.ALL }),
    shouldRunTurnProcessing,
    onDeferredWhileBusy: () => { foregroundResumeWhenIdle = true; },
  });
  const { runMemoryOrchestrator } = memoryOrchestrator;

  const vectorAutoRecall = createVectorAutoRecall({
    getState: ensureState,
    isSameSaveState,
    retrieve: retrieveVectorMemoryHits,
    clear: clearVectorRecall,
    cancelRecall: cancelVectorRecall,
    syncInjection,
    saveState,
    refresh: () => scheduleEmit({ scope: RENDER_SCOPES.VECTOR }),
  });

  function detectMode(state) {
    if (!state) return STORY_MODES.TAGGED;
    if (state.inlineGeneration?.summaryEnabled) return 'inline';
    if (state.turnSummary?.enabled) return STORY_MODES.AUTO;
    if (state.automation?.summarySource === 'existing') return STORY_MODES.TAGGED;
    if (state.automation?.summarySource === 'manual') return STORY_MODES.MANUAL;
    return state.workflowMode === workflowModes.BAKEMONO || state.memoryStrategy === memoryStrategies.BAKEMONO
      ? STORY_MODES.TAGGED : STORY_MODES.MANUAL;
  }

  function applyModeToState(state, mode) {
    state.automation.summarySource = mode === STORY_MODES.MANUAL ? 'manual' : mode === STORY_MODES.TAGGED ? 'existing' : 'independent';
    state.scanRules.mode = 'tag';
    if (mode === STORY_MODES.TAGGED) {
      state.workflowMode = workflowModes.BAKEMONO;
      state.memoryStrategy = memoryStrategies.BAKEMONO;
      state.stageSourceMode = stageSourceModes.SUMMARIES;
      state.outputMode = outputModes.BAKEMONO;
      state.turnSummary = { ...state.turnSummary, enabled: false, auto: false };
      delete state.turnSummary.mode;
      state.inlineGeneration = { ...state.inlineGeneration, summaryEnabled: false, tableEnabled: false };
      state.automation = { ...state.automation, enabled: true, autoSummary: true, autoCommit: true, mode: 'commit', hideOnCommit: false, epicEnabled: true, epicMode: 'commit' };
      state.injection = { ...state.injection, enabled: true };
      state.sendTrim = { ...state.sendTrim, skipCovered: true, stripBlocks: true };
      factsController.facts(state).settings.enabled = true;
      factsController.facts(state).settings.auto = true;
    } else if (mode === STORY_MODES.MANUAL) {
      state.workflowMode = workflowModes.GENERIC;
      state.memoryStrategy = memoryStrategies.GENERIC;
      state.stageSourceMode = stageSourceModes.SUMMARIES;
      state.outputMode = outputModes.PLAIN;
      state.turnSummary = { ...state.turnSummary, enabled: false, auto: false };
      delete state.turnSummary.mode;
      state.inlineGeneration = { ...state.inlineGeneration, summaryEnabled: false, tableEnabled: false };
      state.automation = { ...state.automation, enabled: false, autoSummary: false, autoCommit: false };
      state.injection = { ...state.injection, enabled: true };
      state.vectorMemory.enabled = false;
      factsController.facts(state).settings.enabled = true;
      factsController.facts(state).settings.auto = false;
      factsController.facts(state).settings.deepAuto = false;
    } else {
      state.workflowMode = workflowModes.GENERIC;
      state.memoryStrategy = memoryStrategies.GENERIC;
      state.stageSourceMode = stageSourceModes.BACKFILL;
      state.outputMode = outputModes.PLAIN;
      state.turnSummary = {
        ...state.turnSummary,
        enabled: true,
        auto: true,
        processingMode: turnProcessingModes.SUMMARY,
        saveMode: 'commit',
        lastRun: null,
      };
      delete state.turnSummary.mode;
      state.inlineGeneration = { ...state.inlineGeneration, summaryEnabled: false, tableEnabled: false };
      state.automation = { ...state.automation, enabled: true, autoSummary: true, autoCommit: true, mode: 'commit', hideOnCommit: false, epicMode: 'commit' };
      state.injection = { ...state.injection, enabled: true };
      state.sendTrim = { ...state.sendTrim, skipCovered: true, stripBlocks: true };
      const f = factsController.facts(state);
      f.settings.enabled = true;
      f.settings.auto = true;
      f.settings.deepAuto = true;
      if (phoneEmbedBridge.isReady() && state.vectorMemory?.embeddingProvider === 'local') {
        state.vectorMemory.embeddingProvider = 'phone';
      }
    }
  }

  function reconcileRecovery(state) {
    if (!chatGate.isReady()) return { status: 'not-ready' };
    const recovery = summaryRecoveryJournal.reconcile(state, getChat());
    summaryTaskQueue.recoverInterruptedTasks(state);
    if (['recovered', 'revision-only'].includes(recovery.status)) {
      scanBakemonoBlocks({ persist: false, render: false });
      updateInjectionFromSummaries();
      saveState({ skipHostSave: true });
      void saveChatConditional();
    }
    return recovery;
  }

  function scheduleForegroundResume(reason = '返回前台', delayMs = 500) {
    clearTimeout(foregroundResumeTimer);
    foregroundResumeTimer = setTimeout(async () => {
      foregroundResumeTimer = null;
      if (disposed || isConflicted() || !isActivated() || !chatGate.isReady()) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (isHostGenerating()) {
        deferredWhileGenerating = true;
        return;
      }
      if (isBusy) {
        foregroundResumeWhenIdle = true;
        return;
      }
      try {
        const state = ensureState();
        reconcileRecovery(state);
        recoverNewerSharedConfigurationFromState(state);
        syncGlobalActiveConfigToState(state);
        const resumeTrigger = deferredTurnTrigger === 'user' ? 'user' : 'assistant';
        deferredTurnTrigger = null;
        deferredTurnFloorId = null;
        await runMemoryOrchestrator('恢复前台', {
          turnTrigger: resumeTrigger,
          scheduleInlineCapture: true,
          vectorDirtyReason: reason,
          render: true,
          activity: false,
        });
      } catch (error) {
        console.warn('[ST-iPhonie][Story] foreground resume failed', error);
      }
    }, Math.max(0, Number(delayMs) || 500));
  }

  // ---- Lifecycle hooks wired by staging/extension/index.js ----

  function scanLoadedSummaries() {
    if (getChat().length) scanBakemonoBlocks({ persist: false, inject: false });
  }

  function initialize() {
    chatGate.markLoadedIfSettled();
    ensureGlobalSettings();
    if (isConflicted()) return;
    if (!isActivated() && !(chatGate.isReady() && maybeAutoActivateCurrentChat())) {
      clearAllStoryPrompts();
      return;
    }
    const state = ensureState();
    if (chatGate.isReady()) {
      reconcileRecovery(state);
      recoverNewerSharedConfigurationFromState(state);
      bootstrapSharedConfigurationFromCurrentChat(state);
      syncGlobalActiveConfigToState(state, { force: true });
      scanLoadedSummaries();
      syncInjection();
      if (state.vectorMemory?.enabled) {
        if (state.vectorMemory.lastIndexedSignature !== getVectorSourceSignature(state)) {
          markVectorIndexDirty('初始化检测到聊天变更', state);
        } else {
          scheduleVectorAutoIndex('初始化');
        }
      }
      scheduleAutoHideRecent('init');
      vectorMemoryService.scheduleSidecarSave(state);
    }
  }

  let storyDialogEpoch = 0;
  function dialogToken() {
    return storyDialogEpoch + ':' + getChatIdentity();
  }

  function assertDialogOwner(token) {
    if (token !== undefined && token !== dialogToken()) throw new Error('聊天已切换，请重新打开操作窗口。');
  }

  function teardownChatRuntime({
    bumpDialog = true,
    clearCapturedPrompt = false,
    clearLastSnapshot = false,
    resetBusy = true,
    resetGeneration = true,
    clearPrompts = true,
  } = {}) {
    if (bumpDialog) storyDialogEpoch++;
    if (clearCapturedPrompt) capturedLastPrompt = null;
    if (clearLastSnapshot) {
      lastVerifiedSnapshot = null;
    } else if (lastVerifiedSnapshot) {
      const verdict = verifyCapturedOwnership(lastVerifiedSnapshot.ownership);
      if (!verdict.same) lastVerifiedSnapshot = null;
    }
    clearTimeout(foregroundResumeTimer); foregroundResumeTimer = null;
    clearTimeout(mergeTimer); mergeTimer = null;
    clearTimeout(metadataSaveTimer); metadataSaveTimer = null; metadataSaveTimerOwner = null;
    clearPostReplySettle({ resetGeneration });
    foregroundResumeWhenIdle = false;
    factsController.clearIdle?.();
    for (const id of factsTimers) clearTimeout(id);
    factsTimers.clear();
    cancelAutoHideRecent?.();
    cancelInlineCapture?.();
    cancelVectorTimers?.();
    vectorMemoryService.cancelOverlayWarmup?.();
    summaryTaskQueue.resetRunning();
    if (resetBusy && isBusy) setBusy(false);
    activeExcludeMessageId = null;
    cancelVectorRecall();
    if (clearPrompts) clearAllStoryPrompts();
  }

  function chatChanged() {
    recordStoryDiagnostic('chat_changed_hook');
    // Immediately cancel timers, in-flight requests, and stale prompts from the previous chat to prevent cross-chat leakage.
    teardownChatRuntime({
      bumpDialog: true,
      clearCapturedPrompt: true,
      clearLastSnapshot: false,
      resetBusy: true,
      resetGeneration: true,
      clearPrompts: true,
    });
    chatGate.markLoaded();
    if (isConflicted()) {
      scheduleEmit({ scope: 'chat' });
      return;
    }
    if (chatGate.isReady() && !isActivated()) {
      maybeAutoActivateCurrentChat();
    }
    if (!chatGate.isReady() || !isActivated()) {
      scheduleEmit({ scope: 'chat' });
      return;
    }
    const switchRes = runChatSwitchFlow({
      getState: ensureState,
      syncConfig: state => {
        recoverNewerSharedConfigurationFromState(state);
        bootstrapSharedConfigurationFromCurrentChat(state);
        return syncGlobalActiveConfigToState(state, { force: true });
      },
      recover: state => reconcileRecovery(state),
      scan: scanLoadedSummaries,
      scheduleAutoHide: scheduleAutoHideRecent,
      markVectorDirty: markVectorIndexDirty,
      resumeFacts: () => factsController.resume(),
      syncInjection,
      scheduleRender: () => scheduleEmit({ scope: RENDER_SCOPES.ALL }),
    });
    // Schedule idle cooperative directory warmup ONLY when the user explicitly opted into hierarchy recall
    // (0 background work when vector memory or hierarchy recall is disabled).
    try {
      const switchedState = ensureState();
      if (switchedState?.vectorMemory?.enabled === true && switchedState?.vectorMemory?.hierarchyRecallEnabled === true) {
        vectorMemoryService.scheduleHierarchyWarmup?.(switchedState);
      }
      if (switchedState?.vectorMemory?.enabled === true && switchedState?.vectorMemory?.summaryVeinsEnabled === true && switchedState?.vectorMemory?.chunkedColdBuildEnabled !== false) {
        vectorMemoryService.scheduleOverlayWarmup?.(switchedState);
      }
    } catch {}
    return switchRes;
  }

  function chatLoaded() {
    if (!chatGate.isReady()) chatGate.markLoaded();
    if (!isConflicted() && chatGate.isReady() && !isActivated()) {
      maybeAutoActivateCurrentChat();
    }
    if (isConflicted() || !isActivated()) {
      clearAllStoryPrompts();
      scheduleEmit({ scope: 'chat' });
      return;
    }
    scheduleForegroundResume('聊天已载入');
  }

  function syncIfChatDrifted() {
    if (chatGate.detectChatDrift()) {
      // If SillyTavern is in step 1 of a 2-step switch (`chat` is still empty and CHAT_CHANGED hasn't fired yet),
      // tear down old timers/prompts and mark gate unloaded rather than marking an empty mid-switch shell as ready.
      if (getChat().length === 0) {
        teardownChatRuntime({
          bumpDialog: true,
          clearCapturedPrompt: true,
          clearLastSnapshot: true,
          resetBusy: true,
          resetGeneration: true,
          clearPrompts: true,
        });
        chatGate.markSwitching();
        recordStoryDiagnostic('chat_drift_pending_load');
        return true;
      }
      chatChanged();
      return true;
    }
    return false;
  }

  function armPostReplySettle(delay) {
    if (postReplySettleTimer) {
      clearTimeout(postReplySettleTimer);
      postReplySettleTimer = null;
    }
    postReplySettleTimer = setTimeout(async () => {
      postReplySettleTimer = null;
      if (disposed || isConflicted() || !isActivated() || !postReplyMeta || !chatGate.sameAs(postReplyMeta.owner)) {
        clearPostReplySettle();
        return;
      }
      const elapsed = Date.now() - postReplyMeta.startedAt;
      if (isHostGenerating() && elapsed < 90000) {
        postReplyPending = true;
        armPostReplySettle(Math.min(600, Math.max(30, postReplyMeta.settleMs || 200)));
        return;
      }
      const nowText = postReplyMeta.readFloorText();
      if (nowText !== postReplyMeta.getLastText() && elapsed < postReplyMeta.maxWaitMs) {
        postReplyMeta.setLastText(nowText);
        armPostReplySettle(postReplyMeta.settleMs);
        return;
      }
      if (externalQuietUntil > Date.now() && elapsed < postReplyMeta.maxWaitMs) {
        const remain = Math.min(postReplyMeta.maxWaitMs - elapsed, externalQuietUntil - Date.now() + 80);
        armPostReplySettle(Math.max(40, remain));
        return;
      }
      postReplyPending = false;
      postReplyMeta = null;
      externalQuietUntil = 0;
      try {
        await messageReceived();
      } catch (error) {
        backend?.reportDiagnostic?.('剧情自动整理', error, 'warn');
      }
    }, Math.max(0, Number(delay) || 0));
  }

  function scheduleMessageReceived({ settleMs = postReplySettleMs, maxWaitMs = 20000 } = {}) {
    syncIfChatDrifted();
    if (!isConflicted() && !isActivated() && chatGate.isReady()) maybeAutoActivateCurrentChat();
    if (disposed || isConflicted() || !isActivated()) return;
    const owner = chatGate.token();
    if (!owner) return;
    const chat = getChat();
    let floorId = -1;
    for (let i = chat.length - 1; i >= 0; i--) {
      if (chat[i] && !chat[i].is_user && !chat[i].is_system) {
        floorId = i;
        break;
      }
    }
    const readFloorText = () => (floorId >= 0 ? String(getChat()?.[floorId]?.mes || '') : '');
    let lastText = readFloorText();
    const quietDelay = Math.max(0, Number(settleMs) || 0);
    postReplyPending = true;
    postReplyMeta = {
      owner,
      floorId,
      startedAt: Date.now(),
      maxWaitMs: Math.max(quietDelay * 2, Number(maxWaitMs) || 20000),
      settleMs: quietDelay,
      readFloorText,
      getLastText: () => lastText,
      setLastText: value => { lastText = value; },
    };
    armPostReplySettle(quietDelay);
  }

  async function messageReceived() {
    syncIfChatDrifted();
    if (!isConflicted() && !isActivated() && chatGate.isReady()) maybeAutoActivateCurrentChat();
    if (isConflicted() || !isActivated()) return;
    if (isHostGenerating()) {
      await waitForHostIdle();
      if (disposed || isConflicted() || !isActivated()) return;
    }
    await runMemoryOrchestrator('收到新回复', {
      turnTrigger: 'assistant',
      scheduleInlineCapture: true,
      vectorDirtyReason: '收到新消息',
      render: true,
    });
    // Phase D: per-turn settlement runs right on reply finalization (never waiting for batch fact consolidation).
    try {
      const latestState = ensureState();
      const liveChat = getChat();
      const latestAssistantFloor = (() => {
        for (let i = liveChat.length - 1; i >= 0; i -= 1) {
          if (liveChat[i] && !liveChat[i].is_user && !liveChat[i].is_system) return i;
        }
        return -1;
      })();
      if (latestAssistantFloor >= 0) {
        const latestBase = latestState?.economyLedger?.baseline;
        const carriedTailCutoff = latestBase?.inheritedFromSnapshot && Number.isInteger(latestBase.inheritedTailMaxFloor)
          ? latestBase.inheritedTailMaxFloor
          : -1;
        const isCarriedTailFloor = carriedTailCutoff >= 0 && latestAssistantFloor <= carriedTailCutoff;
        const latestText = String(liveChat[latestAssistantFloor]?.mes || '');
        const hasInlineEco = /<(?:economyEvents|storySettlement)\b/i.test(latestText);
        if (!isCarriedTailFloor && (hasInlineEco || latestState?.economyLedger?.settings?.autoExtractProse === true)) {
          await ingestTurnEconomyFromFloor(latestAssistantFloor, { requireDurable: false });
        } else if (hasActiveEconomyState(latestState?.economyLedger)) {
          if (syncEconomyMvuIfPresent(latestState, liveChat)) {
            syncInjection();
            saveState();
          }
        }
      }
    } catch (error) {
      backend?.reportDiagnostic?.('剧情资产回合结算', error, 'warn');
    }
    if (deferredTurnTrigger === 'user' && Number.isInteger(deferredTurnFloorId)) {
      const targetFloor = deferredTurnFloorId;
      deferredTurnTrigger = null;
      deferredTurnFloorId = null;
      const latestTurn = findLatestAssistantTurn();
      if (!disposed && !isConflicted() && isActivated() && latestTurn && targetFloor < latestTurn.assistantMessage.messageId) {
        await healMissingTurnSummaries([targetFloor]);
      }
    }
  }

  async function messageSent() {
    syncIfChatDrifted();
    if (!isConflicted() && !isActivated() && chatGate.isReady()) maybeAutoActivateCurrentChat();
    if (isConflicted() || !isActivated()) return;
    const state = ensureState();
    if (!shouldRunTurnProcessing(state.turnSummary, 'user')) return;
    if (isHostGenerating() && isUsingTavernMainModel(state)) {
      deferredWhileGenerating = true;
      deferredTurnTrigger = 'user';
      deferredTurnFloorId = findLatestAssistantTurn()?.assistantMessage?.messageId ?? null;
      return;
    }
    await runMemoryOrchestrator('开始新一轮', {
      scan: false,
      turnOnly: true,
      turnTrigger: 'user',
      render: true,
    });
  }

  function messageChanged(eventType, args = []) {
    syncIfChatDrifted();
    if (isConflicted() || !isActivated()) return;
    // Capture pre-update chronicle hashes BEFORE ensureState() reconciles/overwrites chronicle sources
    // so we can distinguish genuine content/swipe replacement from reverting back to the original swipe.
    const rawMetaBefore = getChatMetadata();
    const rawStateBefore = rawMetaBefore?.[STORY_STORAGE_KEY] || null;
    const preChatLen = Number(rawStateBefore?.chatGuard?.lastKnownLength || rawStateBefore?.chronicle?.sources?.length || 0);
    const preShiftSeq = Number(rawStateBefore?._floorShiftSeq || 0);
    const preEventIds = collectMessageIdsFromArgs(args);
    const preChronicleByFloor = new Map();
    if (rawStateBefore && eventType !== 'MESSAGE_DELETED' && preEventIds.length) {
      const srcs = Array.isArray(rawStateBefore.chronicle?.sources) ? rawStateBefore.chronicle.sources : [];
      for (const fl of preEventIds) {
        const s = srcs[fl] && srcs[fl].floor === fl ? srcs[fl] : srcs.find(item => item?.floor === fl);
        if (s) preChronicleByFloor.set(fl, { hash: String(s.revision || s.memoryRevision || ''), variant: String(s.variant ?? s.variantKey ?? '0') });
      }
    }
    // Reconcile any mid-chat floor shifts before inspecting affected transaction IDs, scanning blocks, or auditing evidence.
    const state = ensureState();
    const didMidChatShift = Number(state?._floorShiftSeq || 0) > preShiftSeq;
    const eventIds = preEventIds.length ? preEventIds : collectMessageIdsFromArgs(args);
    const fallbackTurn = findLatestAssistantTurn();
    const messageIds = eventIds.length ? eventIds : getFiniteMessageIds([fallbackTurn?.assistantMessage?.messageId]);
    const label = eventType === 'MESSAGE_DELETED' ? '楼层已删除' : eventType === 'MESSAGE_SWIPED' ? '楼层已重 roll' : '楼层已编辑';
    markAffectedAutoSummaryTransactions(messageIds, label);
    scheduleAutoHideRecent('message changed');
    const liveChat = getChat();
    if (eventType !== 'MESSAGE_DELETED') {
      if (eventType === 'MESSAGE_SWIPED' || eventType === 'MESSAGE_EDITED') {
        try { captureChronicle(state, liveChat); } catch {}
        const postSrcs = Array.isArray(state.chronicle?.sources) ? state.chronicle.sources : [];
        const nowIso = new Date().toISOString();
        const prevMuts = state.chatGuard?.floorMutations && typeof state.chatGuard.floorMutations === 'object'
          ? { ...state.chatGuard.floorMutations }
          : {};
        let mutChanged = false;
        for (const fl of messageIds) {
          if (!Number.isInteger(fl) || fl < 0 || fl >= liveChat.length) continue;
          const m = liveChat[fl];
          if (!m) continue;
          const postChr = postSrcs[fl] && postSrcs[fl].floor === fl ? postSrcs[fl] : postSrcs.find(item => item?.floor === fl);
          const curChrHash = String(postChr?.revision || postChr?.memoryRevision || getHash(`${m.name || ''}|${String(m.mes || '')}`));
          const curVariant = normalizeVariantKey(m);
          const existing = prevMuts[fl] || prevMuts[String(fl)] || null;
          const preChr = preChronicleByFloor.get(fl) || null;
          if (existing) {
            const reverted = Boolean(
              existing.initialChronicleHash
              && curChrHash === existing.initialChronicleHash
              && curVariant === existing.initialVariant,
            );
            prevMuts[fl] = {
              ...existing,
              at: nowIso,
              currentChronicleHash: curChrHash,
              currentVariant: curVariant,
              mutated: !reverted,
            };
            mutChanged = true;
          } else {
            const chrDiffers = preChr ? (preChr.variant !== curVariant || (preChr.hash && preChr.hash !== curChrHash)) : true;
            if (eventType === 'MESSAGE_SWIPED' || chrDiffers) {
              prevMuts[fl] = {
                at: nowIso,
                initialChronicleHash: preChr?.hash || '',
                initialVariant: preChr?.variant ?? '0',
                currentChronicleHash: curChrHash,
                currentVariant: curVariant,
                mutated: true,
              };
              mutChanged = true;
            }
          }
        }
        if (mutChanged) {
          state.chatGuard = { ...(state.chatGuard || {}), floorMutations: prevMuts };
        }
      }
      scanBakemonoBlocks({ persist: false, render: false });
      scheduleInlineGenerationCapture('消息更新');
      if (state.turnSummary) {
        const lastId = Number(state.turnSummary.lastProcessedMessageId);
        const lastRunId = Number(state.turnSummary.lastRun?.messageId);
        if (messageIds.includes(lastId)) state.turnSummary.lastProcessedMessageId = null;
        if (messageIds.includes(lastRunId) || !messageIds.length) state.turnSummary.lastRun = null;
        if (postReplyPending && postReplyMeta) {
          postReplyMeta.setLastText(postReplyMeta.readFloorText());
          if (!isHostGenerating()) armPostReplySettle(postReplyMeta.settleMs);
        } else if (isHostGenerating()) {
          if (state.turnSummary.enabled && state.turnSummary.auto) deferredWhileGenerating = true;
        } else if (state.turnSummary.enabled && state.turnSummary.auto) {
          scheduleForegroundResume('消息更新');
        }
      }
    } else {
      const deletedFloor = messageIds.length ? Math.min(...messageIds) : liveChat.length;
      const isTailTruncation = !didMidChatShift && (!Number.isInteger(deletedFloor) || deletedFloor >= liveChat.length);
      const nowIso = new Date().toISOString();
      const prevEvents = Array.isArray(state.chatGuard?.rollbackEvents)
        ? state.chatGuard.rollbackEvents.filter(ev => ev && Number.isInteger(ev.floor))
        : (state.chatGuard?.rollbackWatermark && Number.isInteger(state.chatGuard.rollbackWatermark.floor)
          ? [state.chatGuard.rollbackWatermark]
          : []);
      const nextGuard = {
        ...(state.chatGuard || {}),
        highWaterLength: Math.max(Number(state.chatGuard?.highWaterLength || 0), preChatLen, liveChat.length + 1, Number.isInteger(deletedFloor) ? deletedFloor + 1 : 0),
        lastKnownLength: liveChat.length,
      };
      if (isTailTruncation && liveChat.length >= 0) {
        // Record discrete truncation event for the actual truncated cutoff; keep older events at lower floors
        // with their ORIGINAL timestamps so deleting a later tail floor never invalidates a newer branch!
        const cutoff = liveChat.length;
        const keptEvents = prevEvents.filter(ev => ev.floor < cutoff);
        keptEvents.push({ floor: cutoff, at: nowIso });
        nextGuard.rollbackEvents = keptEvents.slice(-16);
        delete nextGuard.rollbackWatermark;
      } else if (!didMidChatShift && Number.isInteger(deletedFloor) && deletedFloor >= 0 && deletedFloor < liveChat.length) {
        // Fallback mid-chat deletion shift for chats without chronicle sources yet;
        // when `didMidChatShift` is true, `remapChronicleAndSummaryFloorShifts` already incremented `_floorShiftSeq` and remapped `floorMutations`.
        state._floorShiftSeq = Number(state._floorShiftSeq || 0) + 1;
        if (state.chatGuard?.floorMutations) {
          const delta = Math.max(1, (preChatLen || (liveChat.length + 1)) - liveChat.length);
          const shiftedMuts = {};
          for (const [k, v] of Object.entries(state.chatGuard.floorMutations)) {
            const n = Number(k);
            if (!Number.isInteger(n)) continue;
            if (n < deletedFloor) shiftedMuts[n] = v;
            else if (n >= deletedFloor + delta) shiftedMuts[n - delta] = v;
          }
          nextGuard.floorMutations = shiftedMuts;
        }
      }
      state.chatGuard = nextGuard;
      scanBakemonoBlocks({ persist: false, render: false });
    }
    if (hasActiveEconomyState(state.economyLedger)) {
      try { syncEconomyMvuIfPresent(state, liveChat); } catch {}
    }
    if (factsController.auditStaleEvidence(state)?.mutated && !isHostGenerating()) saveState();
    vectorMemoryService.markHierarchyFloorsDirty(state, messageIds);
    vectorAutoRecall.cancel();
    cancelVectorRecall();
    invalidateRecallCache(state);
    markVectorIndexDirty('消息变更');
    syncInjection();
    scheduleEmit({ scope: RENDER_SCOPES.ALL });
  }

  async function intercept(coreChat, contextSize, abort, type) {
    if (isConflicted()) return;
    syncIfChatDrifted();
    if (!isActivated() || !chatGate.isReady()) {
      clearAllStoryPrompts();
      return;
    }
    const prevExclude = activeExcludeMessageId;
    activeExcludeMessageId = resolveExcludedRerollFloorId(getChat(), coreChat, type);
    try {
      const prevPruned = getChatMetadata()?.[STORY_STORAGE_KEY]?.chatGuard?.lastPrunedAt || null;
      const state = ensureState();
      if (type === 'swipe' || type === 'regenerate') {
        try {
          vectorMemoryService.rollbackPendingOrLastTurnForRetry?.(state, {
            chatLen: Array.isArray(coreChat) ? coreChat.length : null,
          });
        } catch {}
      }
      const staleAudit = factsController.auditStaleEvidence(state);
      if ((state.chatGuard?.lastPrunedAt && state.chatGuard.lastPrunedAt !== prevPruned) || staleAudit?.mutated) {
        if (staleAudit?.mutated) saveState();
        syncInjection();
      }
      requestCounts.begin(state, type);
      try {
        sendTrim.trim(coreChat, type);
      } catch (error) {
        console.warn('[ST-iPhonie][Story] sendTrim failed', error);
      }
      return await vectorAutoRecall.intercept(coreChat, contextSize, abort, type, {
        excludeMessageId: activeExcludeMessageId,
        excludeResolved: true,
      });
    } finally {
      activeExcludeMessageId = prevExclude;
    }
  }

  function generationStarted(type, _options, dryRun) {
    if (dryRun || disposed || isConflicted()) return;
    if (type === 'quiet' && (backend?.ownTavernRawCount || 0) > 0) return;
    hostGenerationActive = true;
    if (postReplySettleTimer) {
      clearTimeout(postReplySettleTimer);
      postReplySettleTimer = null;
    }
  }

  function generationEnded() {
    hostGenerationActive = false;
    notifyHostIdleWaiters(false);
    if (disposed || isConflicted() || !isActivated()) return;
    try { vectorMemoryService.commitPendingDedupeTurn?.(ensureState()); } catch {}
    if (postReplyPending && postReplyMeta) {
      postReplyMeta.setLastText(postReplyMeta.readFloorText());
      armPostReplySettle(postReplyMeta.settleMs);
      return;
    }
    if (deferredWhileGenerating) {
      deferredWhileGenerating = false;
      scheduleForegroundResume('生成结束', Math.max(500, postReplySettleMs));
    }
  }

  function generationStopped() {
    hostGenerationActive = false;
    notifyHostIdleWaiters(false);
    if (isConflicted() || !isActivated()) return;
    try { vectorMemoryService.discardPendingDedupeTurn?.(ensureState()); } catch {}
    vectorAutoRecall.cancel();
    if (postReplyPending && postReplyMeta) {
      postReplyMeta.setLastText(postReplyMeta.readFloorText());
      armPostReplySettle(postReplyMeta.settleMs);
      return;
    }
    if (deferredWhileGenerating) {
      deferredWhileGenerating = false;
      scheduleForegroundResume('生成已停止', Math.max(500, postReplySettleMs));
    }
  }

  function noteCompletionSettingsReady(data) {
    if (disposed || isConflicted() || !isActivated()) return;
    if (data?.type !== 'quiet' || (backend?.ownTavernRawCount || 0) > 0) return;
    const quietExtend = Math.max(200, Math.min(4000, Math.round((Number(postReplySettleMs) || 1500) * 2.7)));
    externalQuietUntil = Math.max(externalQuietUntil, Date.now() + quietExtend);
    if (postReplyPending && postReplyMeta) {
      const elapsed = Date.now() - postReplyMeta.startedAt;
      if (elapsed < postReplyMeta.maxWaitMs && !isHostGenerating()) {
        const waitMs = Math.min(postReplyMeta.maxWaitMs - elapsed, Math.max(postReplyMeta.settleMs, externalQuietUntil - Date.now() + 80));
        armPostReplySettle(waitMs);
      }
    }
  }

  function dispose() {
    disposed = true;
    clearTimeout(emitTimer); emitTimer = null; pendingEmitDetail = null;
    teardownChatRuntime({
      bumpDialog: true,
      clearCapturedPrompt: true,
      clearLastSnapshot: true,
      resetBusy: true,
      resetGeneration: true,
      clearPrompts: true,
    });
    vectorMemoryService.clearHierarchyRuntimeCache?.();
    vectorAutoRecall.dispose();
  }

  // ---- Bridge actions for staging/extension/ui/story.js ----

  function requireActive({ mutating = false } = {}) {
    if (isConflicted()) throw new Error('检测到独立版「剧情剪辑台」插件正在运行，请先在酒馆扩展管理里关闭它再刷新页面。');
    if (!hasOpenChat()) throw new Error('请先在酒馆里打开一个聊天。');
    syncIfChatDrifted();
    chatGate.markLoadedIfSettled();
    if (!isActivated()) throw new Error('当前聊天尚未启用剧情记忆，请先选择一个模式。');
    if (mutating && !chatGate.isReady()) {
      recordStoryDiagnostic('mutation_blocked_not_ready');
      throw new Error('当前聊天正在同步或尚未载入完成，未修改草稿与已有记忆，请稍后重试。');
    }
    const state = ensureState();
    if (mutating && isDetachedChatState(state)) {
      recordStoryDiagnostic('mutation_blocked_detached');
      throw new Error('当前聊天正在同步存档状态，未修改草稿与已有记忆，请稍后重试。');
    }
    return state;
  }

  const collectScopedOverlayEntries = (state, activeScope = null) => collectScopedOverlayEntriesPure(state, {
    activeScope,
    chatList: getChat() || [],
    chatIdentity: getChatIdentity(),
  });

  const resolveScopedEpistemicFacts = (state, activeScope = null) => resolveScopedEpistemicFactsPure(state, {
    activeScope,
    chatList: getChat() || [],
    chatIdentity: getChatIdentity(),
  });

  function isCapturedPromptValidForCurrentChat() {
    if (!capturedLastPrompt?.raw) return false;
    const curChatLen = (getChat() || []).length;
    // Invalidate captured send record if the chat was rolled back or truncated below its captured floor count
    if (Number.isInteger(capturedLastPrompt.chatLength) && curChatLen < capturedLastPrompt.chatLength) {
      return false;
    }
    const curChatId = String(getChatIdentity() || '');
    if (capturedLastPrompt.chatId && curChatId && capturedLastPrompt.chatId !== curChatId) {
      return false;
    }
    return true;
  }

  const buildSummariesSnapshot = (state, validityScope = null) => buildSummariesSnapshotPure(state, {
    validityScope,
    chatList: getChat() || [],
    chatIdentity: getChatIdentity(),
    blockTypes,
    getBlockTitle,
    getBlockPlainText,
    stripHtml,
    toPlainPreview,
    getMessageVariantKey,
  });

  function listPresetsMeta() {
    ensureGlobalSettings();
    const list = (getPromptPresets() || []).map(p => ({
      id: p.id,
      name: p.name || '未命名预设',
      builtIn: isBuiltInPresetId(p.id),
      ...(isBuiltInPresetId(p.id) ? { prompts: { story:p.story, missing:p.missing, stage:p.stage, epic:p.epic, facts:defaultFactsPrompt, summaryLength:'balanced' } } : {}),
      updatedAt: p.updatedAt || '',
    }));
    const active = getActiveGlobalConfig();
    return {
      list,
      selectedId: getSelectedPromptPresetId(),
      hasGlobalConfig: Boolean(active),
      activeName: active?.name || '',
    };
  }

  function listStylesMeta() {
    ensureGlobalSettings();
    const builtIns = (getPromptPresets() || [])
      .filter(p => isBuiltInPresetId(p.id))
      .map(p => ({
        id: p.id,
        name: p.name || '内置风格',
        builtIn: true,
        prompts: { story: p.story, missing: p.missing, stage: p.stage, epic: p.epic, facts: defaultFactsPrompt, summaryLength: 'balanced' },
        updatedAt: p.updatedAt || '',
      }));
    const customs = (getAreaPresets(areaPresetScopes.PROMPTS) || []).map(p => ({
      id: p.id,
      name: p.name || '未命名风格',
      builtIn: false,
      prompts: {
        story: p.prompts?.story || p.story || '',
        missing: p.prompts?.missing || p.missing || '',
        stage: p.prompts?.stage || p.stage || '',
        epic: p.prompts?.epic || p.epic || '',
        facts: p.prompts?.facts || p.facts || '',
        summaryLength: p.prompts?.summaryLength || p.summaryLength || 'balanced',
      },
      updatedAt: p.updatedAt || '',
    }));
    const list = [...builtIns, ...customs];
    const picked = getSelectedAreaPresetId(areaPresetScopes.PROMPTS);
    const selectedId = list.some(item => item.id === picked) ? picked : (builtIns.find(item => item.id === defaultGenericPromptPreset.id)?.id || list[0]?.id || '');
    return { list, selectedId };
  }

  function isRawStoredStateForeign(rawStored, ctx, rawMeta, chatList) {
    if (!rawStored || typeof rawStored !== 'object') return true;
    const guard = rawStored.chatGuard;
    if (!guard || typeof guard !== 'object') return false;
    const curIntegrity = String(rawMeta?.integrity || '').trim();
    const curChatId = normalizeChatId(resolveChatId(ctx));
    const curScope = resolveChatScope(ctx);
    const curAnchor = computeChatAnchor(chatList);
    const guardIntegrity = String(guard.ownerIntegrity || '').trim();
    const guardChatId = normalizeChatId(guard.ownerChatId);
    const sameChatId = Boolean(curChatId && guardChatId && sameNormalizedChatId(curChatId, guardChatId));
    const sameScope = !curScope || !guard.ownerScope || curScope === guard.ownerScope;
    const anchorOk = !curAnchor || !guard.ownerAnchor || anchorMatchesChat(guard.ownerAnchor, chatList, {
      savedLooseAnchor: guard.ownerLooseAnchor,
      savedFloorIdAnchor: guard.ownerFloorIdAnchor,
    });
    const integrityRotatedSameChat = Boolean(
      curIntegrity && guardIntegrity && curIntegrity !== guardIntegrity
      && sameChatId && sameScope && anchorOk
      && (Boolean(curAnchor && guard.ownerAnchor) || (Array.isArray(chatList) && chatList.length <= 1))
    );
    if (curIntegrity && guardIntegrity && curIntegrity !== guardIntegrity && !integrityRotatedSameChat) return true;
    if (curChatId && guardChatId && !sameNormalizedChatId(curChatId, guardChatId)) return true;
    const sameIdOrIntegrity = Boolean((curIntegrity && guardIntegrity && curIntegrity === guardIntegrity) || sameChatId);
    if (curScope && guard.ownerScope && curScope !== guard.ownerScope && !sameIdOrIntegrity) return true;
    if (curAnchor && guard.ownerAnchor && !sameIdOrIntegrity && !anchorOk) {
      return true;
    }
    return false;
  }

  function buildReadOnlyPreviewState(rawStored) {
    const preview = clone(rawStored);
    fillMissingDefaults(preview, defaultState);
    fillMissingDefaults(preview.injection || (preview.injection = {}), defaultState.injection);
    for (const key of ['scanRules', 'classificationRules', 'previewLayouts']) {
      preview[key] = preview[key] ? { ...clone(defaultState[key]), ...preview[key] } : clone(defaultState[key]);
    }
    normalizeArrayFields(preview, ['blocks', 'storySummaries', 'stageSummaries', 'epicSummaries', 'drafts', 'history', 'taskQueue', 'autoSummaryTransactions', 'memoryRecords', 'coveredBlockHashes', 'coveredStageHashes', 'hiddenMessageIds', 'customHiddenMessageIds']);
    normalizeWorkflowState(preview);
    return preview;
  }

  function snapshot() {
    syncIfChatDrifted();
    const ctx = getCtx();
    const chatOpen = hasOpenChat();
    const chatName = String(ctx?.name2 || ctx?.characters?.[ctx?.characterId]?.name || (ctx?.groupId ? '群聊' : '') || '').trim();
    const conflict = isConflicted();
    const presetsMeta = listPresetsMeta();
    const autoActivateNewChats = isAutoActivateEnabled();
    const carryCapsule = getCarryOverCapsuleSummary(ctx);
    if (conflict || !chatOpen) {
      return {
        conflict,
        chatOpen,
        chatName,
        activated: false,
        autoActivateNewChats,
        hasExistingData: hasExistingData(),
        hasGlobalConfig: presetsMeta.hasGlobalConfig,
        presets: presetsMeta,
        carryCapsule,
        busy: isBusy,
        status: lastStatusText,
        phoneEmbedReady: phoneEmbedBridge.isReady(),
      };
    }
    if (!isActivated()) {
      return {
        conflict: false,
        chatOpen: true,
        chatName,
        activated: false,
        autoActivateNewChats,
        hasExistingData: hasExistingData(),
        hasGlobalConfig: presetsMeta.hasGlobalConfig,
        presets: presetsMeta,
        carryCapsule,
        messageCount: getChat().filter(m => m && !m.is_system).length,
        busy: isBusy,
        status: lastStatusText,
        phoneEmbedReady: phoneEmbedBridge.isReady(),
      };
    }
    chatGate.markLoadedIfSettled();
    if (!chatGate.isReady()) {
      recordStoryDiagnostic('snapshot_while_unready', {
        hasCachedSnapshot: Boolean(lastVerifiedSnapshot),
      });
      if (lastVerifiedSnapshot) {
        const verdict = verifyCapturedOwnership(lastVerifiedSnapshot.ownership);
        if (!['CHAT_SWITCHED', 'CHAT_BRANCHED'].includes(verdict.code)) {
          return {
            ...lastVerifiedSnapshot.data,
            syncing: true,
            busy: true,
            status: '正在同步当前存档状态，已有记忆已受保护…',
          };
        }
      }
      const rawMeta = getChatMetadata();
      const rawStored = rawMeta?.[STORY_STORAGE_KEY];
      const chatList = getChat();
      if (isRawStoredStateForeign(rawStored, ctx, rawMeta, chatList)) {
        return {
          conflict: false,
          chatOpen: true,
          chatName,
          activated: false,
          syncing: true,
          autoActivateNewChats,
          hasExistingData: false,
          hasGlobalConfig: presetsMeta.hasGlobalConfig,
          presets: presetsMeta,
          messageCount: chatList.filter(m => m && !m.is_system).length,
          busy: true,
          status: '正在切换并载入新聊天存档…',
          phoneEmbedReady: phoneEmbedBridge.isReady(),
        };
      }
      const previewState = buildReadOnlyPreviewState(rawStored);
      readOnlyPreviewState = previewState;
      try {
        if (!(previewState.blocks || []).some(b => b && !b.isGeneratedSummary) && chatList.length > 0) {
          scanBakemonoBlocks({ persist: false, render: false, inject: false });
        }
        const previewSnap = buildActiveSnapshotPayload(previewState, { ctx, chatName, presetsMeta, autoActivateNewChats, syncing: true });
        return previewSnap;
      } finally {
        readOnlyPreviewState = null;
      }
    }

    const state = ensureState();
    if (!isDetachedChatState(state) && !(state.blocks || []).some(b => b && !b.isGeneratedSummary) && getChat().length > 0) {
      scanBakemonoBlocks({ persist: false, render: false, inject: false });
    }
    const built = buildActiveSnapshotPayload(state, { ctx, chatName, presetsMeta, autoActivateNewChats, syncing: false });
    if (!isDetachedChatState(state)) {
      lastVerifiedSnapshot = {
        ownership: captureCurrentOwnership(),
        data: built,
      };
    }
    return built;
  }

  function buildActiveSnapshotPayload(state, { ctx, chatName, presetsMeta, autoActivateNewChats, syncing = false }) {
    const floorIndex = getCurrentFloorMemoryIndex(state);
    const agg = floorIndex.aggregates || {};
    const health = getOverviewHealth(agg, state);
    const recommendation = getOverviewRecommendation(state, floorIndex);
    const sources = overviewTokenManifest.getOverviewInjectionSources(state);
    const { sections, totalTokens } = buildOverviewSections(sources);
    const sendTrimInfo = sendTrim.summary(null, state);
    const rawFactsData = factsController.facts(state);
    const snapshotScope = buildSourceValidityScope({
      state,
      chat: getChat() || [],
      chatIdentity: getChatIdentity(),
    });
    const explicitSnapshotPov = resolveExplicitPerspective(state);
    const rawScopedFactsData = snapshotScope.buildScopedFactsState(rawFactsData);
    const factsData = explicitSnapshotPov
      ? filterFactsForPerspective(rawScopedFactsData, explicitSnapshotPov, { chat: getChat() || [], scope: snapshotScope })
      : rawScopedFactsData;
        const eligibility = factsController.inspectSummaries(state).report;
        const recentFactsTask = (state.taskQueue || []).filter(t => t.kind === blockTypes.FACTS)
            .sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
    const lastFactsInj = factsController.lastInjection(state);
    const injectionEnabled = state.injection?.enabled !== false;
    const plannedCardIds = injectionEnabled
      ? new Set(lastFactsInj?.plan?.injectedIds || lastFactsInj?.injectedIds || lastFactsInj?.plan?.cards?.map(c => c.id) || [])
      : new Set();
    const hasVerifiedCapturedPrompt = isCapturedPromptValidForCurrentChat();
    const hasItemizedFallback = !hasVerifiedCapturedPrompt && Array.isArray(getCtx()?.itemizedPrompts) && getCtx().itemizedPrompts.length > 0;
    const lastPromptSource = hasVerifiedCapturedPrompt ? 'captured' : (hasItemizedFallback ? 'itemized' : 'none');
    const sentCardIds = hasVerifiedCapturedPrompt && Array.isArray(capturedLastPrompt?.sentCardIds)
      ? new Set(capturedLastPrompt.sentCardIds)
      : new Set();
    const lastPromptMessageCount = hasVerifiedCapturedPrompt
      ? (Array.isArray(capturedLastPrompt.raw) ? capturedLastPrompt.raw.length : 1)
      : 0;
    const lastPromptChangedSinceSend = Boolean(
      hasVerifiedCapturedPrompt && (
        (Number.isFinite(capturedLastPrompt.factsRevision) && capturedLastPrompt.factsRevision !== rawFactsData.revision)
        || (typeof capturedLastPrompt.injectionEnabled === 'boolean' && capturedLastPrompt.injectionEnabled !== injectionEnabled)
      )
    );
    const sceneFrame = deriveCurrentSceneFrame(state, { factsData });
    const summaries = buildSummariesSnapshot(state, snapshotScope);
    const hiddenIds = getActualHiddenMessageIds();
    const coveredIds = getStageCoveredMessageIds(state);
    const hidePlan = getAutoHideRecentPlan(state.autoHideRecent?.preserveRecent ?? defaultState.autoHideRecent.preserveRecent, state);
    const vector = state.vectorMemory || defaultVectorMemory;
    const vectorSources = vectorMemoryService.getVectorSourceMessages(state);
    const drafts = buildSnapshotDrafts(state.drafts || [], { blockTypes, getBlockTitle });
    const tasks = (state.taskQueue || []).slice(-30).map(task => ({
      id: task.id,
      kind: task.kind,
      label: task.label || getKindLabel(task.kind),
      status: task.status,
      error: task.error || '',
      updatedAt: task.updatedAt || '',
            canReparse:summaryTaskQueue.canReparse(task), phase:task.metadata?.phase,
    }));

    const unsummarizedStoryCount = getUnsummarizedStoryBlocks().length;
    const unsummarizedStageCount = getUnsummarizedStageBlocks().length;
    const activeStoryCount = summaries.story.filter(isActiveSummary).length;

    const missingFloorIds = (floorIndex.records || [])
      .filter(r => r.summaryState === 'missing')
      .map(r => Number(r.id))
      .filter(Number.isFinite);

    return {
      conflict: false,
      chatOpen: true,
      chatName,
      activated: true,
      chatToken: dialogToken(),
      syncing: Boolean(syncing),
      autoActivateNewChats,
      mode: detectMode(state),
      hasGlobalConfig: presetsMeta.hasGlobalConfig,
      presets: presetsMeta,
      styles: listStylesMeta(),
      carryCapsule: getCarryOverCapsuleSummary(ctx, state),
      busy: Boolean(isBusy || syncing),
      status: syncing
        ? '正在同步当前存档状态，已有记忆已受保护…'
        : (recommendation?.copy || health?.copy || getWorkflowStatusText(state, { story: activeStoryCount }, unsummarizedStoryCount)),
      phoneEmbedReady: phoneEmbedBridge.isReady(),
      diagnostics: {
        recentCount: storyDiagnostics.length,
        last: storyDiagnostics.at(-1) || null,
      },
      overview: {
        health,
        recommendation,
        totalFloors: getChat().length,
        assistantFloors: Number(agg.total || 0),
        coveredFloors: Number(agg.summarized || 0),
        missingFloors: Number(agg.missing || 0),
        missingFloorIds,
        unsummarizedStoryCount,
        unsummarizedStageCount,
        totalTokens,
        sections,
        memoryBudget: injectionService.getLastBudget(state),
        sendTrim: sendTrimInfo,
        requestsText: requestCounts.describe(state),
        stageOnDemand: getStageOnDemandStatus(state),
        stageAutomation: getStageAutomationStatus(state, floorIndex),
        lastPromptAvailable: hasVerifiedCapturedPrompt,
        lastPromptSource,
        lastPromptCapturedAt: hasVerifiedCapturedPrompt ? (capturedLastPrompt.at || 0) : 0,
        lastPromptMessageCount,
        lastPromptChangedSinceSend,
        injectionEnabled,
      },
      summaries,
      archiveView: resolveScopedArchiveView(state, summaries, factsData.cards || [], snapshotScope),
      drafts,
      queue: {
        paused: !!state.taskQueuePaused,
        running: summaryTaskQueue.isRunning(),
        activeCount: (state.taskQueue || []).filter(t => ['queued', 'running'].includes(t.status)).length,
        failedCount: (state.taskQueue || []).filter(t => ['failed', 'partial'].includes(t.status)).length,
        tasks,
      },
      canUndoSummary: Boolean(state.history?.length),
      archive: {
        totalMessages: getChat().length,
        hiddenCount: hiddenIds.length,
        coveredCount: coveredIds.size,
        autoHideEnabled: !!state.autoHideRecent?.enabled,
        preserveRecent: state.autoHideRecent?.preserveRecent ?? defaultState.autoHideRecent.preserveRecent,
        toHideCount: hidePlan?.hideIds?.length || 0,
        toRestoreCount: hidePlan?.restoreIds?.length || 0,
        sendTrimSkipCovered: state.sendTrim?.skipCovered === true,
        sendTrimStripBlocks: state.sendTrim?.stripBlocks === true,
        sendTrimKeepRecent: state.sendTrim?.keepRecent ?? defaultState.sendTrim?.keepRecent ?? 4,
      },
      facts: {
        enabled: !!factsData.settings?.enabled,
        auto: !!factsData.settings?.auto,
        deepAuto: !!factsData.settings?.deepAuto,
        review: !!factsData.settings?.review,
        everySummaries: factsData.settings?.everySummaries ?? 6,
        idleMinutes: factsData.settings?.idleMinutes ?? 10,
                pendingCount: eligibility.counts.ready, eligibility, recent:factOutcome(state,recentFactsTask),
        pendingDeepCount: factsController.pendingDeepStages(state).length,
        lastIntegratedFloor: factsData.lastIntegratedFloor ?? -1,
        lastRunAt: factsData.lastRunAt || '',
        budget: factsController.injectionBudget(state),
        lastRequest: factsController.lastRequest(state),
        reflection: factsData.reflection || {},
        userName: String(ctx?.name1 || '').trim(),
        epistemicByPerson: buildSnapshotEpistemicByPerson(resolveScopedEpistemicFacts(state, snapshotScope), factsData.cards || [], { explicitSnapshotPov }),
        sceneFrame: {
          time: sceneFrame.time || '',
          location: sceneFrame.location || '',
          locationPath: sceneFrame.locationPath || '',
          presentNames: sceneFrame.presentNames || [],
          immediateState: sceneFrame.immediateState || '',
          hasSignal: Boolean(sceneFrame.hasSignal),
        },
        kinds: buildSnapshotFactKindsMeta(),
        cards: buildSnapshotFactCards(factsData.cards || [], { plannedCardIds, sentCardIds }),
        conflicts: Array.isArray(factsData.conflicts)
          ? factsData.conflicts.filter(item => item?.status === 'open')
          : factsController.openConflicts(state),
        history: [...(factsData.history || [])].reverse().slice(0, 30),
        canUndo: (factsData.history || []).some(item => !item.undone && item.trigger !== 'user'),
        legacy: factsController.legacySummary(state),
      },
      vector: buildSnapshotVectorProjection(state, vector, {
        defaultVectorMemory,
        phoneEmbedReady: phoneEmbedBridge.isReady(),
        hierarchyStats: vectorMemoryService.getHierarchyStats(state),
        indexing: vectorMemoryService.isVectorIndexing(),
        progress: vectorMemoryService.getVectorIndexProgress(),
        sourceCount: vectorSources.length,
        lastInjectedHits: injectionService.getLastInjectedVectorHits(state),
        formatRecallHits: (st, hits) => vectorMemoryService.formatRecallHits(st, hits),
        toPlainPreview,
      }),
      settings: buildSnapshotSettingsPayload(state, factsData, vector, {
        defaultState,
        defaultScanRules,
        defaultAutomation,
        defaultVectorMemory,
        defaultStoryGenerationPrompt,
        defaultStageGenerationPrompt,
        defaultEpicGenerationPrompt,
        defaultFactsPrompt,
      }),
    };
  }

  async function activate(input = STORY_MODES.TAGGED) {
    if (isConflicted()) throw new Error('检测到独立版「剧情剪辑台」插件正在运行，请先关闭它并刷新页面。');
    if (!hasOpenChat()) throw new Error('请先在酒馆里打开一个聊天。');
    const isObj = input && typeof input === 'object';
    const mode = isObj ? (input.mode || STORY_MODES.TAGGED) : (input || STORY_MODES.TAGGED);
    if (isObj && input.autoActivateNewChats !== undefined) {
      setAutoActivatePreference(Boolean(input.autoActivateNewChats), mode);
    }
    chatGate.markLoaded();
    const state = ensureState();
    delete state.disabledByUser;
    const globalConfig = getActiveGlobalConfig();
    if (mode === 'global' && globalConfig) {
      applySharedConfigToState(globalConfig, { state, skipScan: true, preservePerChatInjection: true });
    } else {
      applyModeToState(state, mode);
      persistSharedConfigurationFromState(state);
    }
    scanBakemonoBlocks({ persist: false, render: false });
    syncInjection();
    saveState({ skipHostSave: true });
    await saveChatConditional();
    emitStory({ scope: RENDER_SCOPES.ALL, activated: true });
    return snapshot();
  }

  const {
    savePreset,
    applyPreset,
    deletePreset,
    applyMode,
    disableForChat,
    saveSettings,
    exportConfig,
    importConfig,
  } = createStorySettingsController({
    constants: {
      storageKey: STORY_STORAGE_KEY,
      renderScopes: RENDER_SCOPES,
      areaPresetScopes,
      defaultPrompts: {
        story: defaultStoryGenerationPrompt,
        missing: defaultMissingSummaryPrompt,
        stage: defaultStageGenerationPrompt,
        epic: defaultEpicGenerationPrompt,
        facts: defaultFactsPrompt,
      },
      defaultAutomation,
      defaultState,
      defaultPromptPreset,
      defaultGenericPromptPreset,
    },
    store: {
      getExtensionRoot: () => extensionSettingsProxy,
      getChatMetadata,
      isActivated,
      requireActive,
      ensureGlobalSettings,
      saveGlobalSettings,
      setAutoActivatePreference,
      saveState,
      saveChatConditional,
      snapshot,
    },
    presets: {
      isBuiltInPresetId,
      makeAreaPresetId,
      makePresetId,
      getPromptPresets,
      getAreaPresets,
      setSelectedAreaPresetId,
      getSelectedAreaPresetId,
      setSelectedPromptPresetId,
      getSelectedPromptPresetId,
    },
    configSync: {
      setActiveGlobalConfig,
      getConfigPayloadFromState,
      applySharedConfigToState,
      persistSharedConfigurationFromState,
      applyModeToState,
      updateFactsSettings: patch => factsController.updateSettings(patch),
    },
    runtime: {
      teardownChatRuntime,
      scanBakemonoBlocks,
      syncInlineGenerationPrompts,
      syncInjection,
      cancelAutoHideRecent,
      scheduleAutoHideRecent,
      cancelVectorRecall,
      invalidateRecallCache,
      markVectorIndexDirty,
      scheduleSidecarSave: state => vectorMemoryService.scheduleSidecarSave(state),
      getPhoneEmbedEndpoint: () => phoneEmbedBridge.endpoint?.() || null,
    },
    emitters: { emitStory, clone },
  });

  async function scanNow() {
    const state = requireActive();
    if (!chatGate.isReady()) throw Error('聊天还在载入，载入完成后再扫描正文');
    factsController.auditStaleEvidence(state);
    scanBakemonoBlocks({ persist: true, render: true });
    emitStory({ scope: RENDER_SCOPES.SUMMARY });
    return { ...snapshot(), scanMatchCount: state.lastScanMatchCount };
  }

  async function waitQueueIdle() {
    if (!summaryTaskQueue.isRunning()) {
      await summaryTaskQueue.processTaskQueue();
      return;
    }
    for (let i = 0; i < 600 && summaryTaskQueue.isRunning(); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  function filterPoolByConfig(state, blocks, config = {}) {
    const graph = resolveSummaryGraph(state);
    return (blocks || []).filter(block => {
      const covered = ({ story: graph.coveredStoryHashes, stage: graph.coveredStageHashes, epic: graph.coveredEpicHashes })[block.type || 'story'];
      return (config.includeCovered || !covered?.has(block.hash)) && (!config.validOnly || getSummaryStatus(state, block, graph).valid);
    });
  }

  function normalizeGenerationConfig(state, kind, input = {}) {
    const base = state.generationTargets?.[kind] || defaultGenerationTargets[kind] || defaultGenerationTargets.stage;
    const rawCount = Number(input.count ?? base.count ?? (kind === 'epic' ? 5 : 10));
    return {
      ...base,
      mode: ['all', 'oldest', 'range'].includes(input.mode) ? input.mode : (base.mode || 'all'),
      count: Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : (kind === 'epic' ? 5 : 10),
      range: String(input.range ?? base.range ?? '').trim(),
      batch: input.batch === true,
      includeCovered: input.includeCovered === true,
      validOnly: input.validOnly !== false,
      sourceMode: ['auto', 'stage', 'epic'].includes(input.sourceMode) ? input.sourceMode : (base.sourceMode || 'auto'),
      reviewed: true,
    };
  }

  function previewGeneration({ kind = 'stage', targetConfig = {} } = {}) {
    const state = requireActive();
    scanBakemonoBlocks({ persist: false, render: false });
    const isEpic = kind === 'epic';
    const config = normalizeGenerationConfig(state, isEpic ? 'epic' : 'stage', targetConfig);
    let pool = [];
    let sourceCounts = null;
    if (isEpic) {
      const stagePool = getUnsummarizedStageBlocks({ includeCovered: true });
      const epicPool = getUnsummarizedMultiSummaryBlocks({ includeCovered: true });
      sourceCounts = {
        stage: filterPoolByConfig(state, stagePool, config).length,
        epic: filterPoolByConfig(state, epicPool, config).length,
      };
      pool = selectEpicSourcePool({ stage: stagePool, epic: epicPool }, config.sourceMode);
    } else {
      pool = getUnsummarizedStoryBlocks({ includeCovered: true });
    }
    const filtered = filterPoolByConfig(state, pool, config);
    const batches = config.batch
      ? partitionGenerationTargets(filtered, isEpic ? 'epic' : 'stage', config)
      : [selectGenerationTargets(filtered, config)].filter(list => list.length);
    const blocks = batches.flat();
    const report = inspectSummaryMaterials(blocks);
    const ids = getSourceMessageIdsFromBlocks(blocks);
    const budget = summaryMaterialChars();
    const tooLong = Math.max(0, ...batches.map(batch => inspectSummaryMaterials(batch).textLength).filter(len => len > budget));
    const gaps = !isEpic && blocks.length
      ? findTargetContinuityGaps(blocks, getCurrentFloorMemoryIndex(state)?.records || [], { includeLeading: true }).map(record => Number(record.id))
      : [];
    const targetChars = batches.reduce(
      (sum, batch) => sum + summaryLengthChars(isEpic ? 'epic' : 'stage', inspectSummaryMaterials(batch).textLength, state.generationPrompts?.summaryLength),
      0,
    );
    const plainOf = text => String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return {
      kind: isEpic ? 'epic' : 'stage',
      config,
      availableTotal: filtered.length,
      sourceCounts,
      count: blocks.length,
      textLength: report.textLength,
      range: ids.length ? formatSourceRange(ids) : '',
      requests: batches.filter(batch => batch.length).length,
      targetChars,
      tooLong,
      gaps,
      autoCommit: !!state.automation?.autoCommit,
      samples: blocks.slice(0, 2).map(block => ({
        where: formatSourceRange(getSourceMessageIdsFromBlocks([block])),
        text: plainOf(block.content).slice(0, 160),
      })),
    };
  }

  async function generateSummary({ kind = 'stage', targetConfig: explicitConfig, mode, batch, from, to, count, range, includeCovered, validOnly, sourceMode } = {}) {
    const state = requireActive();
    const mergedInput = {
      ...(explicitConfig || {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(batch !== undefined ? { batch } : {}),
      ...(count !== undefined ? { count } : {}),
      ...(range !== undefined ? { range } : {}),
      ...(includeCovered !== undefined ? { includeCovered } : {}),
      ...(validOnly !== undefined ? { validOnly } : {}),
      ...(sourceMode !== undefined ? { sourceMode } : {}),
      ...(from !== undefined && to !== undefined ? { mode: 'range', range: `${from}-${to}` } : {}),
    };
    const isEpic = kind === 'epic';
    const targetConfig = normalizeGenerationConfig(state, isEpic ? 'epic' : 'stage', mergedInput);
    if (kind !== 'turn') {
      state.generationTargets ||= {};
      state.generationTargets[isEpic ? 'epic' : 'stage'] = { ...targetConfig };
      saveState();
      persistSharedConfigurationFromState(state);
    }
    if (state.taskQueuePaused) {
      state.taskQueuePaused = false;
      saveState();
    }
    if (kind === 'turn') {
      await processLatestTurnSummary({ manual: true, force: true });
    } else if (isEpic) {
      if (targetConfig.batch) await generateEpicBatchTasks({ targetConfig });
      else await generateEpicDraft({ targetConfig });
    } else {
      if (targetConfig.batch) await generateStageBatchTasks({ targetConfig });
      else await generateStageDraft({ targetConfig });
    }
    await waitQueueIdle();
    emitStory({ scope: RENDER_SCOPES.SUMMARY });
    return snapshot();
  }

  function sendPlan() {
    const state = requireActive(), chat = getChat(), skip = sendTrim.skippedIds(state, chat);
    const sent = [];
    let hidden = 0;
    chat.forEach((m,id) => {
      if (!m || m.is_system) hidden++;
      else if (!skip.has(id)) sent.push(id);
    });
    const ids = sent.slice(-12);
    const last = ids.length ? '，' + (sent.length > 12 ? '最近 12 条为 ' : '楼层为 ') + ids.map(id=>'#'+id).join('、') : '';
    return `按已保存设置估算，酒馆已隐藏 ${hidden} 条，总结替代 ${skip.size} 条，保留原文 ${sent.length} 条${last}。实际发送还受酒馆上下文长度影响。`;
  }

  function previewTagRules(draft = {}) {
    return previewTags(getChat(), requireActive(), draft, extractConfiguredSegments, vectorMemoryService.getVectorBodyText);
  }

  async function testStoryModel(kind) {
    const state = requireActive(), vector = state.vectorMemory;
    const prompt = '请只回复 OK', signal = AbortSignal.timeout(30000);
    if (kind === 'llm') await callGenerationModel({ prompt, requestKind:'模型测试', systemPrompt: '', signal });
    else if (kind === 'queryRewrite') await vectorMemoryService.callVectorQueryRewriteModel(prompt, '', state, { signal });
    else if (kind === 'rerank') await vectorMemoryService.fetchCustomRerank('雨', ['雨天', '晴天'], state, { signal });
    else if (kind === 'embedding') {
      if (vector.embeddingProvider === 'phone' && !phoneEmbedBridge.isReady()) throw Error('小手机向量模型未配置');
      await vectorMemoryService.getEmbeddingForText('测试', state, { signal, noCache: true });
    } else throw Error('未知模型用途');
    return true;
  }

  async function fetchModels({ kind = 'llm', baseUrl = '', apiKey = '', viaTavern, reuse, embeddingProvider } = {}) {
    const state = requireActive();
    let fallbackUrl = '';
    let fallbackKey = '';
    let fallbackViaTavern = false;
    if (kind === 'embedding') {
      fallbackUrl = state.vectorMemory?.customApi?.baseUrl || '';
      fallbackKey = state.vectorMemory?.customApi?.apiKey || '';
    } else if (kind === 'queryRewrite' || kind === 'rerank') {
      const v = state.vectorMemory;
      const own = (kind === 'rerank' ? v.rerankCustomApi : v.queryCustomApi) || {};
      const endpoint = resolveSearchEndpoint({ ...v, embeddingProvider: embeddingProvider || v.embeddingProvider },
        reuse == null ? own : { ...own, source: reuse ? 'embedding' : 'custom' }, phoneEmbedBridge.endpoint?.());
      fallbackUrl = endpoint.baseUrl;
      fallbackKey = endpoint.apiKey;
    } else {
      fallbackUrl = state.automation?.customApi?.baseUrl || '';
      fallbackKey = state.automation?.customApi?.apiKey || '';
      fallbackViaTavern = !!state.automation?.customApi?.viaTavern;
    }
    const resolvedUrl = normalizeCustomApiBaseUrl(String(baseUrl || '').trim() || fallbackUrl);
    const resolvedKey = String(apiKey || '').trim() || (resolvedUrl === normalizeCustomApiBaseUrl(fallbackUrl) ? String(fallbackKey || '').trim() : '');
    const useTavern = kind === 'llm' ? Boolean(viaTavern ?? fallbackViaTavern) : false;
    if (!resolvedUrl) throw new Error('请先填写接口地址，再点箭头拉取模型列表');

    const catalog = kind === 'llm' ? getQianfanPersonalModelCatalog(resolvedUrl) : null;
    const arkCatalog = ['llm', 'queryRewrite'].includes(kind) ? getArkModelCatalog(resolvedUrl, 'chat') : null;
    const recentKind = kind === 'embedding' ? 'embedding' : kind === 'rerank' ? 'rerank' : 'chat';
    const recent = getRecentModels(resolvedUrl, recentKind);
    let allModels = catalog?.models ? mergeModelCandidates(catalog.models, recent) : null;
    let notice = catalog?.notice || '';
    if (!allModels) {
      let liveError = null;
        const modelsFetch = backend?.requestLog?.fetch?.(fetchImpl, '剧情 · 模型列表', {extra:[resolvedKey]}) || fetchImpl;
      try {
        if (useTavern) {
          const response = await modelsFetch(tavernModelsUrl, {
            method: 'POST',
            headers: { ...(getCtx()?.getRequestHeaders?.() || {}), 'Content-Type': 'application/json' },
            body: JSON.stringify(buildTavernCustomRequest(resolvedUrl, resolvedKey)),
          });
          if (!response.ok) {
            const err = new Error(formatApiFailure(response, '拉取模型失败（经酒馆转发）'));
            err.status = response.status;
            throw err;
          }
          const data = await response.json();
          if (data?.error) throw new Error('拉取模型失败（经酒馆转发）：请检查接口地址和密钥');
          allModels = extractCustomModelIds(data);
        } else {
          const response = await modelsFetch(getCustomModelsUrl(resolvedUrl), {
            method: 'GET',
            headers: { ...(resolvedKey ? { Authorization: `Bearer ${resolvedKey}` } : {}) },
          });
          if (!response.ok) {
            const err = new Error(formatApiFailure(response, '拉取模型失败'));
            err.status = response.status;
            throw err;
          }
          const payload = await response.json();
          if (kind === 'embedding') rememberEmbeddingModels(getCustomEmbeddingsUrl(resolvedUrl), payload?.data || []);
          allModels = extractCustomModelIds(payload);
        }
      } catch (error) {
        liveError = error;
      }
      if (allModels?.length) {
        allModels = mergeModelCandidates(allModels, recent);
      } else if (arkCatalog && ![401, 403].includes(liveError?.status)) {
        allModels = mergeModelCandidates(arkCatalog.models, recent);
        notice = arkCatalog.notice;
      } else if (liveError) {
        throw liveError;
      }
    }
    if (!allModels?.length) throw new Error('接口返回里没有找到模型 ID');
    const modelPayload = { data: allModels.map(id => ({ id })) };
    const recommended = kind === 'embedding'
      ? extractEmbeddingModelCandidates(modelPayload)
      : kind === 'rerank'
        ? extractRerankModelCandidates(modelPayload)
        : allModels;
    return {
      models: allModels,
      recommended: recommended.length ? recommended : allModels,
      notice: notice || `已拉取 ${allModels.length} 个模型`,
    };
  }

  function finalizeChatPrompt(payload) {
    if (!Array.isArray(payload?.chat) || payload.dryRun) return;
    const state = ensureState();
    pruneSentExcerpts({
      messages: payload.chat, chat: getChat(), state,
      slot: getCtx().extensionPrompts?.[STORY_INJECTION_KEY],
      hits: injectionService.getLastInjectedVectorHits(state),
      render: memory => injectionService.renderInjectionContent(state, { memory }),
    });
  }

  function recordLastPrompt(payload) {
    if (!payload) return;
    const raw = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.chat)
        ? payload.chat
        : Array.isArray(payload?.messages)
          ? payload.messages
          : typeof payload?.prompt === 'string'
            ? payload.prompt
            : typeof payload === 'string'
              ? payload
              : null;
    if (!raw || (Array.isArray(raw) && !raw.length) || (typeof raw === 'string' && !raw.trim())) return;
    const curState = ensureState();
    const curFacts = curState ? factsController.facts(curState) : null;
    const curInj = curState ? factsController.lastInjection(curState) : null;
    const curPlannedIds = curState?.injection?.enabled !== false
      ? (curInj?.plan?.injectedIds || curInj?.injectedIds || curInj?.plan?.cards?.map(c => c.id) || [])
      : [];
    const rawBlob = Array.isArray(raw)
      ? raw.map(m => (typeof m === 'string' ? m : typeof m?.content === 'string' ? m.content : String(m?.text || ''))).join('\n')
      : String(raw || '');
    // Confirm sent cards from the actual sent prompt text when possible (never blindly claiming unsent cards)
    const confirmedSentIds = [];
    for (const id of curPlannedIds) {
      const card = (curFacts?.cards || []).find(c => c.id === id);
      if (card && card.name && rawBlob.includes(card.name)) confirmedSentIds.push(id);
    }
    capturedLastPrompt = {
      at: Date.now(),
      raw: clone(raw),
      source: 'captured',
      chatId: String(getChatIdentity() || ''),
      chatLength: (getChat() || []).length,
      factsRevision: Number(curFacts?.revision || 0),
      injectionEnabled: curState?.injection?.enabled !== false,
      sentCardIds: confirmedSentIds,
    };
  }

  function selectedFloors(range) {
    if (!String(range ?? '').trim()) return [];
    const { ids, invalid } = parseMessageRangeInput(range);
    if (invalid.length || !ids.length) throw new Error('楼层范围无效，请填写当前聊天中的楼层，例如 1-200。');
    return ids;
  }

  function prepareBackfill({ mode = 'missing', range, batchSize, maxChars, chatToken }) {
    assertDialogOwner(chatToken);
    const ids = selectedFloors(range);
    return planBackfill({ mode, rangeIds: ids.length ? new Set(ids) : null, batchSize, maxChars });
  }

  function previewBackfill(options = {}) {
    try {
      requireActive({ mutating: true });
      return prepareBackfill(options).preview;
    } catch (err) {
      return { mode: options.mode || 'missing', batchCount: 0, floorCount: 0, error: err.message };
    }
  }

  async function backfill(options = {}) {
    const state = requireActive({ mutating: true });
    const owner = captureCurrentOwnership();
    const plan = prepareBackfill(options);
    const { preview } = plan;
    if (preview.error) throw new Error(preview.error);
    if (options.planKey !== undefined && options.planKey !== preview.planKey) {
      throw new Error('补写范围或内容已变化，请重新预览后再开始。');
    }
    if (!preview.batchCount) {
      return { ...snapshot(), operation: { done: 0, failed: 0, pending: 0, message: '当前范围没有待补写楼层。' } };
    }
    if (state.taskQueuePaused) throw new Error('队列已暂停，请先到草稿箱继续队列。');
    if (isBusy || summaryTaskQueue.isRunning()) throw new Error('上一个任务还在进行，请稍后再试。');
    const { mode, batchSize, maxChars } = preview;
    state.automation.backfillBatchSize = batchSize;
    if (mode === 'backfill') state.automation.backfillMaxChars = maxChars;
    else state.automation.missingMaxChars = maxChars;
    const tasks = enqueuePlan(plan);
    await waitQueueIdle();
    if (!verifyCapturedOwnership(owner).same) throw new Error('聊天已切换，请回原聊天查看补写结果。');
    const current = ensureState();
    const byId = new Map(current.taskQueue.map(t => [t.id, t]));
    const statuses = tasks.map(t => (byId.get(t.id) || t).status);
    const done = statuses.filter(s => s === 'done').length;
    const pending = statuses.filter(s => s === 'running' || s === 'queued').length;
    const failed = statuses.length - done - pending;
    const paused = pending > 0 && current.taskQueuePaused;
    const message = [
      (failed && !done ? '补写未成功' : '已补写 ' + done + '/' + statuses.length + ' 批'),
      failed ? failed + ' 批未完成，请到草稿箱查看或重试' : '',
      pending ? pending + (paused ? ' 批已暂停' : ' 批仍在队列中') : '',
    ].filter(Boolean).join('，');
    emitStory({ scope: RENDER_SCOPES.SUMMARY });
    return { ...snapshot(), operation: { done, pending, failed, paused, message } };
  }

  async function importExternalMemory({
    text = '',
    title = '',
    range = '',
    splitMode = 'auto',
    maxChunkChars = 3600,
    consolidateFacts: shouldConsolidate = false,
    chatToken,
  } = {}) {
    const state = requireActive({ mutating: true });
    assertDialogOwner(chatToken);
    const { distributeFloorIds, parseExternalMemoryInput } = await import('./core/story/features/external-memory-import.js');
    const parsed = parseExternalMemoryInput(text, { title, splitMode, maxChunkChars });
    if (parsed.error) throw new Error(parsed.error);
    if (!parsed.chunks.length) {
      throw new Error('请先粘贴或选择要导入的记忆内容');
    }
    const trimmedRange = String(range || '').trim();
    const rangeIds = selectedFloors(trimmedRange);
    const floorSlices = distributeFloorIds(rangeIds, parsed.chunks.length);
    const existing = new Map(state.storySummaries.map(item => [item.hash, item]));
    const occurrences = new Map();
    const importedIds = [];
    let linked = 0;
    const nowMs = Date.now();
    let added = 0;
    let skipped = 0;

    for (let i = 0; i < parsed.chunks.length; i++) {
      const chunk = parsed.chunks[i];
      const floorSlice = floorSlices[i] || [];
      const content = String(chunk.content || '').trim();
      if (!content) continue;
      const baseHash = getHash(`external-import|${content}`);
      const occurrence = occurrences.get(baseHash) || 0;
      occurrences.set(baseHash, occurrence + 1);
      // Keep identical passages from different parts of one file distinct.
      const hash = occurrence ? baseHash + '-' + occurrence : baseHash;
      const match = existing.get(hash);
      if (match) {
        if (floorSlice.length && !match.sourceMessageIds?.length && match.content === content
            && (match.externalImport || match.metadata?.externalImport)) {
          const start = getSourceStart(floorSlice);
          Object.assign(match, {
            sourceMessageIds: floorSlice, sourceRange: formatSourceRange(floorSlice),
            sourceStart: start, sourceEnd: getSourceEnd(floorSlice), sourceSortKey: start,
            updatedAt: new Date(nowMs).toISOString(),
          });
          linked++;
        } else skipped++;
        continue;
      }
      const id = newSummaryId();
      importedIds.push(id);
      const stamp = new Date(nowMs + i).toISOString();
      const sourceStart = getSourceStart(floorSlice);
      const sourceEnd = getSourceEnd(floorSlice);
      state.storySummaries.push({
        id,
        hash,
        type: blockTypes.STORY,
        level: 0,
        title: chunk.title,
        content,
        plain: toPlainPreview(getBlockPlainText(content) || stripHtml(content), 240),
        externalImport: true,
        sourceKind: 'external_import',
        sourceHashes: [],
        sourceMessageIds: floorSlice,
        sourceRange: floorSlice.length ? formatSourceRange(floorSlice) : '外部导入',
        sourceStart,
        sourceEnd,
        sourceSortKey: sourceStart,
        createdAt: stamp,
        updatedAt: stamp,
        metadata: {
          externalImport: true,
          sourceKind: 'external_import',
          format: parsed.format,
          formatLabel: parsed.formatLabel,
          importedAt: stamp,
          userTitle: chunk.title,
          chunkIndex: i + 1,
          chunkTotal: parsed.chunks.length,
        },
      });
      added += 1;
    }

    if (added || linked) {
      sortSummariesBySource(state.storySummaries);
      invalidateSummaryGraph(state);
      markVectorIndexDirty('外部记忆导入', state);
      updateInjectionFromSummaries();
      saveState();
      emitStory({ scope: RENDER_SCOPES.ALL });
    }

    let consolidated = null;
    if (shouldConsolidate && added > 0) {
      try {
        const res = await consolidateFacts({}, importedIds);
        consolidated = res?.operation || { status: 'done' };
      } catch (error) {
        consolidated = { status: 'error', message: error?.message || String(error) };
      }
    }

    return {
      ...snapshot(),
      imported: {
        added,
        skipped,
        linked,
        format: parsed.format,
        formatLabel: parsed.formatLabel,
        totalChars: parsed.totalChars,
        truncated: Boolean(parsed.truncated),
        consolidated,
      },
    };
  }

  function summaryReviewState(owner) {
    const verdict = verifyCapturedOwnership(owner);
    if (!verdict.same) throw new Error(verdict.reason || '当前聊天已切换，本次批量应用已停止');
    return requireActive({ mutating: true });
  }

  async function reviewDraft({ id, action, content } = {}) {
    let state = requireActive({ mutating: true });
    let reviewResult = { ok: true, action: String(action || ''), beforeCount: (state.drafts || []).length, committedCount: 0, remainingCount: (state.drafts || []).length };
    if (action === 'applyAll' || action === 'applyAllValid') {
      const acceptValidOnly = action === 'applyAllValid';
      const owner = captureCurrentOwnership();
      const beforeIds = new Set((state.drafts || []).map(d => d.id));
      const beforeCount = beforeIds.size;
      if (beforeCount > 0) {
        const hasMissing = (state.drafts || []).some(d => d.metadata?.appendMode === 'missing_summary');
        if (hasMissing) {
          await commitAllMissingSummaryDrafts({ callerReportsFailure: true });
        }
        state = summaryReviewState(owner);
        const remaining = [...(state.drafts || [])].filter(d => beforeIds.has(d.id) && d.metadata?.appendMode !== 'missing_summary');
        for (const draft of remaining) {
          summaryReviewState(owner);
          await commitDraft(draft.id, null, { callerReportsFailure: true, ...(acceptValidOnly ? { acceptValidOnly: true } : {}) });
        }
        state = summaryReviewState(owner);
        const afterDrafts = Array.isArray(state.drafts) ? state.drafts : [];
        const remainingFromBatch = afterDrafts.filter(d => beforeIds.has(d.id));
        const committedCount = Math.max(0, beforeCount - remainingFromBatch.length);
        reviewResult = {
          ok: remainingFromBatch.length === 0 && committedCount > 0,
          partial: committedCount > 0 && remainingFromBatch.length > 0,
          action,
          beforeCount,
          committedCount,
          remainingCount: afterDrafts.length,
        };
        if (committedCount === 0) {
          const firstReason = remainingFromBatch[0]?.metadata?.inputError || lastStatusText || '草稿未能通过核验或保存失败，原草稿与记忆均已保留';
          emitStory({ scope: RENDER_SCOPES.DRAFTS });
          throw new Error(firstReason);
        }
      }
    } else if (action === 'discardAll') {
      const owner = captureCurrentOwnership();
      await removeMissingSummaryDraftsAndTasks();
      state = summaryReviewState(owner);
      const draftIds = (state.drafts || []).map(draft => draft.id);
      for (const draftId of draftIds) {
        if (!verifyCapturedOwnership(owner).same) break;
        await discardDraft(draftId, { confirmed: true });
      }
      const liveState = summaryReviewState(owner);
      reviewResult.remainingCount = (liveState.drafts || []).length;
    } else if (action === 'edit' && id) {
      const draft = (state.drafts || []).find(item => item.id === id);
      if (!draft) throw new Error('找不到这条草稿');
      draft.content = String(content ?? '');
      if (draft.kind !== blockTypes.FACTS && !draft.metadata?.lockTitle) {
        draft.title = getBlockTitle(draft.content, draft.metadata?.suggestedTitle || summaryDraftService.getDefaultDraftTitle(draft.kind, state));
      }
      saveState();
      reviewResult.remainingCount = (state.drafts || []).length;
    } else if (action === 'reparse' && id) {
      const draft = (state.drafts || []).find(item => item.id === id && item.kind === blockTypes.FACTS);
      if (!draft) throw new Error('找不到这条事实草稿');
      const reparsed = factsController.reparseDraft(id, content !== undefined ? String(content) : undefined);
      reviewResult = {
        ok: Boolean(reparsed?.ok),
        action: 'reparse',
        beforeCount: reviewResult.beforeCount,
        committedCount: 0,
        remainingCount: (ensureState().drafts || []).length,
        repairs: reparsed?.repairs || [],
        quarantined: reparsed?.quarantined || [],
        ...(reparsed?.error ? { error: reparsed.error } : {}),
      };
    } else if ((action === 'apply' || action === 'applyValid') && id) {
      const draft = (state.drafts || []).find(item => item.id === id);
      if (!draft) throw new Error('找不到这条草稿');
      if (content !== undefined) {
        draft.content = String(content);
        if (draft.kind !== blockTypes.FACTS && !draft.metadata?.lockTitle) {
          draft.title = getBlockTitle(draft.content, draft.metadata?.suggestedTitle || summaryDraftService.getDefaultDraftTitle(draft.kind, state));
        }
      }
      const applied = await commitDraft(draft.id, content !== undefined ? String(content) : null, {
        callerReportsFailure: true,
        ...(action === 'applyValid' ? { acceptValidOnly: true } : {}),
      });
      const liveState = ensureState();
      const stillPending = (liveState.drafts || []).some(item => item.id === id);
      if (!applied || stillPending || isDetachedChatState(liveState)) {
        emitStory({ scope: RENDER_SCOPES.DRAFTS });
        const pendingDraft = (liveState.drafts || []).find(item => item.id === id) || draft;
        throw new Error(pendingDraft?.metadata?.inputError || lastStatusText || '草稿未能写入长期记忆（草稿与原有记忆均已完整保留）');
      }
      reviewResult = {
        ok: true,
        action,
        beforeCount: reviewResult.beforeCount,
        committedCount: 1,
        remainingCount: (liveState.drafts || []).length,
      };
    } else if (action === 'discard' && id) {
      await discardDraft(id, { confirmed: true });
      reviewResult.remainingCount = (ensureState().drafts || []).length;
    } else if (action === 'regenerate' && id) {
      await regenerateDraft(id);
      reviewResult.remainingCount = (ensureState().drafts || []).length;
    }
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return { ...snapshot(), reviewResult };
  }

  async function queueAction({ action, taskId } = {}) {
    requireActive();
    if (action === 'pause') summaryTaskQueue.pauseQueue();
    else if (action === 'resume') await summaryTaskQueue.resumeQueue();
    else if (action === 'stop') summaryTaskQueue.stopCurrentTask();
    else if (action === 'retry' && taskId) await summaryTaskQueue.retryQueueTask(taskId);
        else if (action === 'reparse' && taskId) await summaryTaskQueue.reparse(taskId);
    else if (action === 'remove' && taskId) summaryTaskQueue.removeQueueTask(taskId);
    else if (action === 'clearFinished') summaryTaskQueue.clearFinishedQueueTasks();
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return snapshot();
  }

  async function editSummary({ hash, title, content } = {}) {
    requireActive();
    const found = findSavedSummaryByHash(hash);
    if (!found) throw new Error('找不到这条已保存摘要');
    await saveEditedSummary(hash, title ?? found.summary.title, String(content ?? ''));
    emitStory({ scope: RENDER_SCOPES.SUMMARY });
    return snapshot();
  }

  async function deleteSummary({ hash, hashes } = {}) {
    requireActive();
    if (Array.isArray(hashes)) {
      const batchResult = await deleteSavedSummariesBatch(hashes, { confirmed: true });
      emitStory({ scope: RENDER_SCOPES.SUMMARY });
      return { ...snapshot(), batchResult };
    }
    await deleteSavedSummary(hash, { confirmed: true });
    emitStory({ scope: RENDER_SCOPES.SUMMARY });
    return snapshot();
  }

  async function undoSummary() {
    requireActive();
    await undoLastCommit();
    emitStory({ scope: RENDER_SCOPES.SUMMARY });
    return snapshot();
  }

  async function hideFloors({ action, preserveRecent, range } = {}) {
    const state = requireActive();
    if (action === 'hideCovered') {
      await hideCoveredMessages({ preserveRecent: state.automation?.autoHidePreserveRecent ?? 2 });
    } else if (action === 'hideBeforeRecent') {
      const keep = Math.max(2, Math.round(Number(preserveRecent ?? state.autoHideRecent?.preserveRecent) || 2));
      await hideBeforeRecentMessages({ keep });
    } else if (action === 'restoreAll') {
      await restoreHiddenMessages();
    } else if (action === 'restoreAuto') {
      await restoreAutoHiddenMessages();
    } else if ((action === 'rangeHide' || action === 'rangeRestore') && range) {
      const { ids } = parseMessageRangeInput(range);
      if (!ids.length) throw new Error('请填写有效的楼层范围，例如 1-20');
      const unhide = action === 'rangeRestore';
      for (const id of ids) await hideChatMessageRange(id, id, unhide, { save: false, emit: false });
      const idSet = new Set(ids);
      if (unhide) {
        state.hiddenMessageIds = (state.hiddenMessageIds || []).filter(id => !idSet.has(id));
        state.customHiddenMessageIds = (state.customHiddenMessageIds || []).filter(id => !idSet.has(id));
      } else {
        state.hiddenMessageIds = unique([...(state.hiddenMessageIds || []), ...ids]);
        state.customHiddenMessageIds = unique([...(state.customHiddenMessageIds || []), ...ids]);
      }
      await saveChatConditional();
      saveState();
      scanBakemonoBlocks({ persist: false, render: false });
    }
    emitStory({ scope: RENDER_SCOPES.ARCHIVE });
    return snapshot();
  }

    function factOutcome(state, task) {
        if (!task) return null;
        const groupId = task.metadata?.groupId || task.id;
        const group = (state.taskQueue || []).filter(t => (t.metadata?.groupId || t.id) === groupId)
            .sort((a,b) => String(a.createdAt).localeCompare(String(b.createdAt)));
        const last = group.at(-1) || task;
        const meta = last.metadata || {};
        const completed = group.filter(t => t.status === 'done' && !t.metadata?.factsDraftId);
        const stats = {added:0, edited:0, merged:0, retired:0};
        for (const t of completed) for (const key of Object.keys(stats)) stats[key] += t.metadata?.result?.[key] || 0;
        const prefix = completed.length && group.length > 1 ? '已完成 ' + completed.length + ' 批。' : '';
        const status = last.status === 'done' && meta.factsDraftId ? (state.drafts?.some(d => d.id === meta.factsDraftId) ? 'review' : 'discarded')
            : last.status === 'queued' && state.taskQueuePaused ? 'paused' : last.status;
        const message = {queued:'已排队 · ' + last.label, paused:'任务已排队，队列暂停中', running:(meta.phase || '正在处理') + ' · ' + last.label,
            discarded:'草稿已移除，未应用到卡片', review:'已生成草稿，等待确认', failed:last.error || '整理失败，请查看任务', cancelled:'整理已取消',
            done:meta.result?.message || '任务已完成'}[status];
        return {taskId:last.id, groupId, requestId:meta.requestId, status, completed:completed.length, stats,
            deep:!!meta.factsDeep, message:prefix + (message || last.label), parse:meta.parse, briefCount:meta.factsBriefCount || 0, included:meta.factsCardIds?.length || 0,
            repairs: meta.factsRepairsCount || meta.parse?.repairs?.length || 0,
            quarantined: meta.factsQuarantinedCount || meta.parse?.quarantinedCount || 0};
    }

    async function consolidateFacts({ deep = false, inspect = false } = {}, importedIds = null) {
        let state = requireActive();
        // A prior automatic save may rotate the tavern's metadata object.
        // Wait only for that write, then recheck ownership and material.
        if (!inspect && state.taskQueue.some(t => t.kind === blockTypes.FACTS && t.status === 'running' && t.metadata?.phase === '保存' && !t.trigger?.includes('manual'))) {
            const initialOwner = captureCurrentOwnership();
            await saveChatChain;
            await new Promise(resolve => setTimeout(resolve, 0));
            if (!initialOwner || !verifyCapturedOwnership(initialOwner)?.same) return {operation:{status:'chat_switched', message:'聊天已切换，未创建任务'}};
            state = requireActive();
        }
        const check = factsController.inspectSummaries(state, inspect);
        if (inspect) return {diagnostic:check.report};
        const result = operation => ({...snapshot(), operation});
        const blocker = check.report.blocker;
        if (blocker && (!deep || ['not_ready','disabled','busy'].includes(blocker))) {
            const active = (state.taskQueue || []).find(t => t.kind === blockTypes.FACTS && ['queued','running'].includes(t.status));
            return result({status:blocker, message:check.report.message, taskId:active?.id});
        }
        const owner = captureCurrentOwnership();
        const same = () => (!owner || verifyCapturedOwnership(owner)?.same) && isSameSaveState(state,ensureState());
        const switched = {operation:{status:'chat_switched',message:'聊天已切换，请回原聊天查看结果'}};
        const task = deep ? await factsController.runDeepManual() : await factsController.runManual(importedIds);
        if (!same()) return switched;
        if (!task) return result({status:'skipped', message:deep ? '没有可对账的在场卡片，或已有任务正在处理' : '未加入队列，请检查材料和任务状态'});
        let operation = factOutcome(ensureState(), task);
        // Wait only for this group, bounded so the phone can return to a live queue.
        for (let i = 0; i < 60 && ['running','queued'].includes(operation.status); i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            if (!same()) return switched;
            operation = factOutcome(ensureState(), task);
        }
        emitStory({ scope: RENDER_SCOPES.DRAFTS });
        return result(operation);
    }

  async function saveFactCard(card = {}) {
    requireActive();
    if (card.id) {
      factsController.saveCard(card.id, card);
    } else {
      factsController.addCard({ kind: 'person', ...card });
    }
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return snapshot();
  }

  async function deleteFactCard(id) {
    requireActive();
    await factsController.deleteCard(id, { confirmed: true });
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return snapshot();
  }

  async function mergeFactCards(targetId, sourceId) {
    requireActive();
    factsController.mergeInto(targetId, sourceId);
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return snapshot();
  }

  async function resolveFactConflict(conflictId, choice) {
    requireActive();
    factsController.resolveConflict(conflictId, choice === 'accept' ? 'accept' : 'dismiss');
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return snapshot();
  }

  async function resolveAllFactConflicts(choice) {
    requireActive();
    factsController.resolveAllConflicts(choice === 'accept' ? 'accept' : 'dismiss');
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return snapshot();
  }

  async function undoFacts() {
    requireActive();
    await factsController.undoLast();
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return snapshot();
  }

  function factCardHistory(cardId) {
    const state = requireActive();
    return factsController.cardHistory(cardId, state);
  }

  async function importLegacyFacts() {
    requireActive();
    await factsController.importLegacy();
    emitStory({ scope: RENDER_SCOPES.DRAFTS });
    return snapshot();
  }

  async function vectorIndex({ rebuild = false, hierarchyOnly = false } = {}) {
    const state = requireActive();
    if (hierarchyOnly) {
      await vectorMemoryService.rebuildHierarchyIndex(state, { silent: false });
      emitStory({ scope: RENDER_SCOPES.VECTOR });
      return snapshot();
    }
    if (rebuild) state.vectorMemory.dirty = true;
    await buildVectorMemoryIndex({ silent: false, rebuild });
    if (state.vectorMemory?.hierarchyRecallEnabled === true) {
      await vectorMemoryService.rebuildHierarchyIndex(state, {
        silent: true,
        forceRebuild: Boolean(rebuild),
        invalidateCache: Boolean(rebuild),
      });
    }
    emitStory({ scope: RENDER_SCOPES.VECTOR });
    return snapshot();
  }

  /**
   * Read-only, 0-API local search over saved summaries, archive cards/milestones,
   * and scoped visible chat floors. Works even when vector memory is disabled,
   * never mutates vectorMemory state, and strictly obeys current rollback/branch scope.
   */
  const {
    localSearch,
    resolveScopedArchiveView,
    toggleArchiveBookmark,
    setArchiveMotif,
    getCardDossier,
  } = createStoryArchiveSearchController({
    getCtx,
    getChat,
    getChatIdentity,
    isActivated,
    ensureState,
    requireActive,
    getFacts: state => factsController.facts(state),
    factCardHistory,
    buildSummariesSnapshot,
    collectScopedOverlayEntries,
    resolveScopedEpistemicFacts,
    getMessageVariantKey,
    saveState,
    emitStory,
    snapshot,
    renderScopeSummary: RENDER_SCOPES.SUMMARY,
  });

  async function vectorSearch(query = '', { previewOnly = false, allowLocalFallback = false } = {}) {
    const state = requireActive();
    if (allowLocalFallback && !state.vectorMemory?.enabled) {
      return localSearch(query);
    }
    if (previewOnly) {
      const trial = await vectorMemoryService.previewVectorSearch(String(query || ''), state);
      return {
        query, hits: vectorMemoryService.formatRecallHits(state, trial.hits).map(hit => ({ ...hit, ...recallDisplayDetails(hit) })),
        recallDiagnostics: trial.diagnostics || null, lastRewriteIntent: trial.rewriteIntent || '',
        lastRecallSkippedReason: trial.skippedReason, graphFunnel: trial.graphFunnel || null,
        hierarchyDiagnostics: trial.hierarchyDiagnostics || null,
        hierarchyStats: trial.hierarchyStats || vectorMemoryService.getHierarchyStats(state),
        temporalDiagnostics: trial.temporalDiagnostics || null,
      };
    }
    const hits = await retrieveVectorMemoryHits(String(query || ''), state);
    emitStory({ scope: RENDER_SCOPES.VECTOR });
    return {
      query: String(query || ''),
      recallDiagnostics: state.vectorMemory.lastDisplayRecall?.diagnostics || null,
      lastRewriteIntent: state.vectorMemory.lastRewriteIntent || '',
      lastRecallSkippedReason: state.vectorMemory.lastRecallSkippedReason || '',
      hits: vectorMemoryService.formatRecallHits(state, hits || []).map(hit => ({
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
        preview: hit.preview || toPlainPreview(hit.text || '', 220),
        text: hit.text || '',
        ...recallDisplayDetails(hit),
        matchedTerms: hit.matchedTerms || [],
        matchedKeywords: hit.matchedKeywords || [],
        decisionReason: hit.decisionReason || '',
        recallTier: hit.recallTier || '',
        ...(hit.isFactMilestone ? { isFactMilestone: true, immutable: !!hit.immutable } : {}),
        ...(hit.isSceneReadback ? {
          isSceneReadback: true,
          anchorFloor: hit.anchorFloor,
          sourceFloors: Array.isArray(hit.sourceFloors) ? [...hit.sourceFloors] : [],
          sceneComplete: !!hit.sceneComplete,
          ...(hit.degradedFromFullScene ? { degradedFromFullScene: true } : {}),
          ...(hit.sceneReadback ? { sceneReadback: hit.sceneReadback } : {}),
        } : {}),
      })),
      graphFunnel: state.vectorMemory?.lastGraphFunnel || null,
      hierarchyDiagnostics: state.vectorMemory?.lastHierarchyDiagnostics || null,
      hierarchyStats: vectorMemoryService.getHierarchyStats(state),
      temporalDiagnostics: state.vectorMemory?.lastTemporalDiagnostics || null,
    };
  }

  function getXraySources() {
    const validCap = isCapturedPromptValidForCurrentChat() ? capturedLastPrompt : null;
    if (isConflicted() || !isActivated() || !chatGate.isReady()) {
      return {
        storyActivated: false,
        storySources: null,
        sendTrim: null,
        maxContext: hostContextTokens(),
        capturedLastPrompt: validCap,
      };
    }
    const state = ensureState();
    let storySources = null;
    try { storySources = overviewTokenManifest.getOverviewInjectionSources(state); } catch {}
    let trimInfo = null;
    try { trimInfo = sendTrim.estimate(state, getChat()); } catch {}
    return {
      storyActivated: true,
      storySources,
      sendTrim: trimInfo,
      maxContext: hostContextTokens(),
      capturedLastPrompt: validCap,
    };
  }

  function inspectPrompt(extra = {}) {
    const state = requireActive();
    const sources = overviewTokenManifest.getOverviewInjectionSources(state);
    const items = [
      { key: 'facts', label: '剧情事实', text: sources.facts || '' },
      { key: 'summary', label: '阶段/多次总结', text: sources.summary || '' },
      { key: 'memory', label: '近期剧情摘要', text: sources.memory || '' },
      { key: 'vector', label: '向量召回', text: sources.vector || '' },
      { key: 'time', label: '时间锚点', text: sources.time || '' },
      { key: 'rule', label: '注入框架与规则', text: sources.rule || '' },
    ].filter(item => item.text.trim()).map(item => ({
      ...item,
      tokens: roughTokens(item.text),
      chars: item.text.length,
    }));

    const ctx = getCtx();
    const rawPrompts = ctx?.itemizedPrompts;
    const lastEntry = Array.isArray(rawPrompts) && rawPrompts.length ? rawPrompts.at(-1) : null;
    const validCap = isCapturedPromptValidForCurrentChat() ? capturedLastPrompt : null;
    const itemizedRaw = lastEntry?.rawPrompt ?? lastEntry?.prompt ?? lastEntry?.messages ?? null;
    const hasCaptured = Boolean(extra.rawPrompt || validCap?.raw);
    const raw = extra.rawPrompt ?? validCap?.raw ?? itemizedRaw ?? null;
    const captureSource = hasCaptured ? 'captured' : (itemizedRaw ? 'itemized' : 'none');
    let lastMessages = [];
    if (raw) {
      if (Array.isArray(raw)) {
        lastMessages = raw.map((msg, idx) => {
          const text = typeof msg === 'string'
            ? msg
            : typeof msg?.content === 'string'
              ? msg.content
              : Array.isArray(msg?.content)
                ? msg.content.map(p => (typeof p?.text === 'string' ? p.text : '')).join('')
                : String(msg?.text ?? '');
          return {
            index: idx,
            role: msg?.role || 'system',
            text,
            tokens: roughTokens(text),
            fromStory: text.includes('剧情事实') || text.includes('剧情剪辑台') || items.some(it => it.text.length >= 16 && text.includes(it.text.slice(0, 32))),
          };
        }).filter(m => m.text.trim());
      } else if (typeof raw === 'string' && raw.trim()) {
        lastMessages = [{ index: 0, role: 'prompt', text: raw, tokens: roughTokens(raw), fromStory: false }];
      }
    }

    const totalInjectedTokens = items.reduce((sum, i) => sum + i.tokens, 0);
    const totalLastTokens = lastMessages.reduce((sum, m) => sum + m.tokens, 0);
    let trimInfo = null;
    try { trimInfo = sendTrim.estimate(state, getChat()); } catch {}
    const ch = ctx?.characters?.[ctx?.characterId] || null;
    const xray = buildContextXray({
      rawPrompt: raw,
      capturedAt: extra.capturedAt || validCap?.at || 0,
      captureSource,
      model: extra.model || '',
      maxContext: extra.maxContext || hostContextTokens(),
      worldInfoEntries: extra.worldInfoEntries || [],
      storyActivated: true,
      storySources: sources,
      sendTrim: trimInfo,
      phonePrompts: extra.phonePrompts || [],
      chat: getChat(),
      characterName: String(ch?.name || ctx?.name2 || ''),
      characterDescription: String(ch?.description || ch?.data?.description || ''),
      userName: String(ctx?.name1 || ''),
    });
    const observationLayer = hasCaptured && lastMessages.length > 0
      ? 'captured_request_payload'
      : (captureSource === 'itemized' && lastMessages.length > 0
        ? 'itemized_history_fallback'
        : (items.length > 0 ? 'extension_slot_only' : 'unknown'));
    return {
      injected: items,
      totalInjectedTokens,
      lastMessages,
      totalLastTokens,
      hasLastPrompt: hasCaptured && lastMessages.length > 0,
      hasItemizedFallback: captureSource === 'itemized' && lastMessages.length > 0,
      captureSource,
      observationLayer,
      xray,
    };
  }

  function getFloorExcerpt(floor) {
    const idx = Number(floor);
    if (!Number.isInteger(idx) || idx < 0) return null;
    const chatList = getChat() || [];
    const msg = chatList[idx];
    if (!msg) return null;
    const state = ensureState();
    const cleaned = cleanFloorEvidenceText(msg.mes || '', state?.scanRules?.excludeTags);
    return {
      floor: idx,
      name: String(msg.name || (msg.is_user ? '你' : '角色')),
      isUser: !!msg.is_user,
      hidden: !!msg.is_system,
      text: cleaned || String(msg.mes || '').trim(),
    };
  }

  function scrollToFloor(floor) {
    const idx = Number(floor);
    if (!Number.isInteger(idx) || idx < 0 || typeof document === 'undefined') return false;
    const el = document.querySelector(`#chat .mes[mesid="${idx}"]`);
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return true;
  }

  const {
    getCarryOverCapsuleSummary,
    packCarryOverCapsule,
    applyCarryOverCapsule,
    clearCarryOverCapsule,
    carryOverToNewChat,
  } = createStoryCarryOverController({
    constants: {
      storageKey: STORY_STORAGE_KEY,
      capsuleKey: STORY_CARRY_CAPSULE_KEY,
      blockTypes,
      renderScopes: RENDER_SCOPES,
    },
    env: {
      getCtx,
      getChat,
      getChatMetadata,
      getChatIdentity,
      getRecoveryStorage,
      hasOpenChat,
      isConflicted,
      isActivated,
      isRawStoredStateForeign,
      isChatReady: () => chatGate.isReady(),
      markLoadedIfSettled: () => chatGate.markLoadedIfSettled(),
      markLoaded: () => chatGate.markLoaded(),
    },
    store: {
      ensureState,
      requireActive,
      getFacts: state => factsController.facts(state),
      getActiveGlobalConfig,
      getConfigPayloadFromState,
      applySharedConfigToState,
      saveState,
      saveChatConditional,
      snapshot,
    },
    summaries: {
      scanBakemonoBlocks,
      getUnsummarizedStoryBlocks,
      getActiveEpicMemoryBlocks,
      getStageMemoryBlocks,
      generateStageBatchTasks,
      generateStageDraft,
      waitQueueIdle,
      commitDraft,
    },
    runtime: {
      readLiveMvuSnapshot,
      syncInjection,
      clearAllStoryPrompts,
    },
    emitters: {
      recordStoryDiagnostic,
      emitStory,
      emitJournalCarriedOver: () => backend?.emit?.('journal', { carriedOver: true }),
      clone,
    },
  });

  return {
    initialize,
    isActivated,
    isConflicted,
    chatChanged,
    chatLoaded,
    scheduleMessageReceived,
    messageReceived,
    messageSent,
    messageChanged,
    generationStarted,
    generationEnded,
    generationStopped,
    noteCompletionSettingsReady,
    finalizeChatPrompt,
    recordLastPrompt,
    intercept,
    foregroundResume: () => scheduleForegroundResume('返回前台'),
    flushVectorSidecar: () => vectorMemoryService.flushSidecarSave?.(),
    waitCardEmbeddingsWarm: () => vectorMemoryService.waitFactCardEmbeddingWarm?.(),
    getCardEmbeddingCacheStats: () => vectorMemoryService.getCardEmbeddingCacheStats?.(),
    dispose,
    snapshot,
    diagnostics: () => [...storyDiagnostics],
    getFactCards() {
      if (!isActivated()) return [];
      const rawMeta = getChatMetadata();
      const state = rawMeta?.[STORY_STORAGE_KEY];
      const chat = getChat();
      if (!state || isRawStoredStateForeign(state, getCtx(), rawMeta, chat)) return [];
      if (!Array.isArray(state?.facts?.cards) || !state.facts.cards.length) return [];
      const scope = buildSourceValidityScope({ chat, state });
      let scopedFacts = scope.buildScopedFactsState(state.facts);
      const explicitPov = resolveExplicitPerspective(state);
      if (explicitPov) {
        scopedFacts = filterFactsForPerspective(scopedFacts, explicitPov, { chat, scope });
      }
      return Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    },
    getChronicleSummaries() {
      if (!isActivated()) return [];
      const rawMeta = getChatMetadata();
      const state = rawMeta?.[STORY_STORAGE_KEY];
      const chat = getChat();
      if (!state || isRawStoredStateForeign(state, getCtx(), rawMeta, chat)) return [];
      const maxLiveFloor = Array.isArray(chat) && chat.length ? chat.length - 1 : -1;
      const scope = buildSourceValidityScope({ chat, state, chatIdentity: getChatIdentity() });
      const scopedFacts = scope.buildScopedFactsState(state.facts);
      const explicitPov = resolveExplicitPerspective(state);
      const { knownPeople, povAliases } = explicitPov ? resolvePerspectivePeople(scopedFacts, explicitPov) : { knownPeople: [], povAliases: [] };
      const rawItems = Array.isArray(state?.summaries) && state.summaries.length
        ? state.summaries
        : (Array.isArray(state?.storySummaries) ? state.storySummaries : []);
      const inRange = rawItems
        .filter(item => {
          if (!item || item.status === 'draft' || item.status === 'deleted') return false;
          const body = String(item.text || item.content || '').trim();
          if (!body) return false;
          if (item.carriedOver || item.externalImport || item.metadata?.carriedOver || item.metadata?.externalImport) return true;
          const declared = collectSummaryDeclaredFloors(state, item, scope.summaryGraph);
          if (declared.maxFloor !== null && maxLiveFloor >= 0 && declared.maxFloor > maxLiveFloor) return false;
          const fl = Number.isInteger(item.toFloor) ? item.toFloor
            : Number.isInteger(item.sourceEnd) ? item.sourceEnd
              : Number.isInteger(item.floorEnd) ? item.floorEnd
                : Number.isInteger(item.floor) ? item.floor
                  : Number.isInteger(item.messageId) ? item.messageId
                    : (Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.length ? Math.max(...item.sourceMessageIds.filter(Number.isInteger)) : null);
          if (fl !== null && maxLiveFloor >= 0 && fl > maxLiveFloor) return false;
          if (item.hash && !scope.isSummaryValidForUse(item, { allowDriftEdit: true })) return false;
          return true;
        })
        .slice(-80);
      const safeItems = explicitPov
        ? (() => {
            const forbiddenAudit = computeForbiddenFloorsForPerspective(chat, explicitPov, { knownPeople, povAliases, scope });
            return filterSummariesForPerspective(inRange, explicitPov, {
              knownPeople,
              povAliases,
              chat,
              scopedFacts,
              forbiddenFloors: forbiddenAudit.forbiddenFloors,
              forbiddenAudit: explicitPov.mode === 'group_intersection' ? null : forbiddenAudit,
            });
          })()
        : inRange;
      return safeItems.map(item => ({
        id: String(item.id || ''),
        title: String(item.title || item.label || '').slice(0, 60),
        text: String(item.text || item.content || '').slice(0, 220),
        time: String(item.storyTime || item.time || item.sceneTime || '').slice(0, 60),
        floor: Number.isInteger(item.toFloor) ? item.toFloor
          : Number.isInteger(item.sourceEnd) ? item.sourceEnd
            : Number.isInteger(item.floor) ? item.floor
              : Number.isInteger(item.messageId) ? item.messageId
                : (Array.isArray(item.sourceMessageIds) && item.sourceMessageIds.length ? item.sourceMessageIds[0] : null),
      }));
    },
    floorStoryTimeDetail(floor) {
      if (!isActivated() || !Number.isInteger(floor) || floor < 0) return { time: '', snippet: '' };
      const rawMeta = getChatMetadata();
      const state = rawMeta?.[STORY_STORAGE_KEY];
      const chat = getChat();
      if (!state || isRawStoredStateForeign(state, getCtx(), rawMeta, chat)) return { time: '', snippet: '' };
      registerSummaryChat(state, chat);
      const graph = resolveSummaryGraph(state);
      return resolveFloorStoryTimeDetail(state, floor, chat, {
        isSummaryValid: item => {
          const st = getSummaryStatus(state, item, graph);
          return Boolean(st?.valid && !st?.drift);
        },
      });
    },
    floorStoryTime(floor) {
      return this.floorStoryTimeDetail(floor).time;
    },
    getAudiencePeopleInfo() {
      if (!isActivated()) return { knownPeople: [], aliasesByName: new Map(), homonymNames: new Set(), boundNames: new Set() };
      const rawMeta = getChatMetadata();
      const state = rawMeta?.[STORY_STORAGE_KEY];
      const chat = getChat();
      const chatIdentity = getChatIdentity();
      if (!state || isRawStoredStateForeign(state, getCtx(), rawMeta, chat)) {
        return { knownPeople: [], aliasesByName: new Map(), homonymNames: new Set(), boundNames: new Set() };
      }
      const scope = buildSourceValidityScope({ chat, state, chatIdentity });
      const peopleKey = `${chatIdentity}|${scope.historyAnchor}|${scope.cleaningKey}|${state.facts?.revision ?? 0}`;
      if (this._audiencePeopleCache?.key === peopleKey) {
        return this._audiencePeopleCache.value;
      }
      const scopedFacts = scope.buildScopedFactsState(state.facts);
      const value = resolveAudiencePeople(scopedFacts);
      this._audiencePeopleCache = { key: peopleKey, value };
      return value;
    },
    getStoryMemoryResultForAudience(audience = null, { cap = 4000 } = {}) {
      const makeResult = (status, text = '', reason = '', extra = {}) => ({
        status,
        text,
        reason,
        hasSummaries: Boolean(extra.hasSummaries),
        hasFacts: Boolean(extra.hasFacts),
        chatIdentity: String(extra.chatIdentity || ''),
      });
      if (!isActivated()) return makeResult('unavailable', '', 'inactive');
      const rawMeta = getChatMetadata();
      const state = rawMeta?.[STORY_STORAGE_KEY];
      const chat = getChat();
      const chatIdentity = getChatIdentity();
      if (!state || isRawStoredStateForeign(state, getCtx(), rawMeta, chat)) {
        return makeResult('unavailable', '', 'foreign_chat', { chatIdentity });
      }
      if (state.injection?.enabled === false) {
        return makeResult('unavailable', '', 'injection_disabled', { chatIdentity });
      }
      try {
        const graph = resolveSummaryGraph(state);
        const scope = buildSourceValidityScope({ chat, state, chatIdentity, summaryGraph: graph });
        const audKey = audience && typeof audience === 'object'
          ? JSON.stringify([
            audience.mode || '',
            audience.character || '',
            audience.characterId || '',
            Array.isArray(audience.characters) ? audience.characters.map(String) : [],
            Array.isArray(audience.characterIds) ? audience.characterIds.map(String) : [],
            Array.isArray(audience.members)
              ? audience.members.map(m => (typeof m === 'string' ? m : `${m?.character || m?.name || ''}:${m?.characterId || m?.id || ''}`)).sort()
              : [],
            audience.maxFloor ?? '',
            audience.app || '',
          ])
          : String(audience || 'omniscient');
        const overlaySig = state.summaryOverlay?.epistemicFacts && Object.keys(state.summaryOverlay.epistemicFacts).length
          ? getHash(JSON.stringify(state.summaryOverlay.epistemicFacts))
          : '0';
        const projKey = `${chatIdentity}|${scope.historyAnchor}|${scope.cleaningKey}|${state.memoryStrategy || ''}|${state.facts?.revision ?? 0}:${state.facts?.cards?.length ?? 0}|${graph.signature}|${state.summaryOverlay?.lastSyncRevision ?? 0}:${overlaySig}|${cap}|${audKey}`;
        const cache = (this._audienceProjCache ||= new Map());
        if (cache.has(projKey)) {
          return { ...cache.get(projKey) };
        }
        const scopedFacts = scope.buildScopedFactsState(state.facts);
        const peopleInfo = resolveAudiencePeople(scopedFacts);
        const validEpics = (getActiveEpicMemoryBlocks(state) || []).filter(item => scope.isSummaryValidForUse(item));
        const epicCovered = getActiveCoveredStageHashes(state) || new Set();
        const validStages = (getStageMemoryBlocks(state, graph) || [])
          .filter(item => !epicCovered.has(item.hash) && scope.isSummaryValidForUse(item));
        const validStories = (state.storySummaries || [])
          .filter(item => item && scope.isSummaryValidForUse(item))
          .filter(item => !validStages.some(st => Array.isArray(st.sourceStoryHashes) && st.sourceStoryHashes.includes(item.hash)));
        const projected = projectAudienceStoryMemory({
          state,
          chat,
          chatIdentity,
          audience,
          cap,
          scope,
          scopedFacts,
          peopleInfo,
          validEpics,
          validStages,
          validStories,
        });
        if (cache.size >= 24) cache.delete(cache.keys().next().value);
        cache.set(projKey, projected);
        return { ...projected };
      } catch (error) {
        return makeResult('error', '', String(error?.message || 'projection_error'), { chatIdentity });
      }
    },
    getStoryMemoryForAudience(audience = null, { cap = 4000 } = {}) {
      const res = this.getStoryMemoryResultForAudience(audience, { cap });
      return res.status === 'ok' ? res.text : '';
    },
    activate,
    applyMode,
    disableForChat,
    carryOverToNewChat,
    packCarryOverCapsule,
    applyCarryOverCapsule,
    clearCarryOverCapsule,
    saveSettings,
    savePreset,
    applyPreset,
    deletePreset,
    scanNow,
    previewGeneration,
    generateSummary,
    sendPlan,
    previewTagRules,
    testStoryModel,
    fetchModels,
    previewBackfill,
    backfill,
    importExternalMemory,
    reviewDraft,
    queueAction,
    editSummary,
    deleteSummary,
    undoSummary,
    hideFloors,
    consolidateFacts,
    saveFactCard,
    deleteFactCard,
    mergeFactCards,
    resolveFactConflict,
    resolveAllFactConflicts,
    undoFacts,
    factCardHistory,
    importLegacyFacts,
    vectorIndex,
    vectorSearch,
    localSearch,
    getCardDossier,
    toggleArchiveBookmark,
    setArchiveMotif,
    getXraySources,
    inspectPrompt,
    getFloorExcerpt,
    scrollToFloor,
    exportConfig,
    importConfig,
    commitEconomyAction,
    ingestTurnEconomyFromFloor,
    bindEconomyFieldAuthority,
    retractEconomyEvent,
    resolvePendingEconomyItem,
    getEconomyState,
    getEconomyJournalView,
    getEconomyInspector,
    applyEconomyTemplate,
    setEconomyFieldLock,
    exportEconomyBackup: exportEconomyBackupState,
    importEconomyBackup: importEconomyBackupState,
    getSummaryVeins(summaryHashOrKey, { maxFloor = Infinity, perspective = undefined } = {}) {
      const state = ensureState();
      if (!state || state.vectorMemory?.summaryVeinsEnabled !== true) {
        return { enabled: false, found: false, events: [], causes: [], followUps: [], totalLinks: 0, confirmedCount: 0, tentativeCount: 0, verificationHints: [] };
      }
      const chat = getChat();
      syncPlotVeinLinks(state, {
        chat,
        chatId: getChatIdentity(),
        getSwipeKey: msg => getMessageVariantKey(msg),
      });
      const resolvedPov = perspective !== undefined
        ? (typeof perspective === 'string' ? (perspective.trim() ? { mode: 'character', character: perspective.trim() } : null) : perspective)
        : resolveExplicitPerspective(state);
      const liveMaxFloor = Number.isFinite(Number(maxFloor)) ? Number(maxFloor) : (chat.length ? chat.length - 1 : Infinity);
      const veinScope = buildSourceValidityScope({
        state,
        chat,
        chatIdentity: getChatIdentity(),
        ...(Number.isFinite(liveMaxFloor) ? { maxFloor: liveMaxFloor } : {}),
      });
      const scopedVeinFacts = veinScope.buildScopedFactsState(state.facts);
      const povPeople = resolvedPov ? resolvePerspectivePeople(scopedVeinFacts, resolvedPov) : { knownPeople: [], povAliases: [] };
      return {
        enabled: true,
        ...querySummaryVeinsView({ ...state, facts: scopedVeinFacts }, summaryHashOrKey, {
          maxFloor: liveMaxFloor,
          perspective: resolvedPov,
          knownPeople: povPeople.knownPeople,
          povAliases: povPeople.povAliases,
        }),
      };
    },
    rejectSummaryVeinLink(linkId, { reason = '用户已解除关联' } = {}) {
      const state = requireActive();
      const res = rejectVeinLink(state, linkId, { reason });
      if (res.ok) {
        saveState();
        emitStory({ scope: RENDER_SCOPES.SUMMARIES });
      }
      return res;
    },
    correctSummaryVeinLink(linkId, patch = {}) {
      const state = requireActive();
      const res = correctVeinLink(state, linkId, patch);
      if (res.ok) {
        saveState();
        emitStory({ scope: RENDER_SCOPES.SUMMARIES });
      }
      return res;
    },
    async preparePerspectiveRequest({
      perspective = null,
      query = '',
      includeRawText = true,
      includeOmniscientBoundaries = true,
      runRecall = true,
      includePlaintextTrace = false,
      applyToExtensionPrompts = false,
      modelSelector = null,
    } = {}) {
      const state = ensureState();
      const chat = getChat();
      const rawMeta = getChatMetadata();
      if (!state || !isActivated() || isRawStoredStateForeign(state, getCtx(), rawMeta, chat)) {
        return {
          ok: false,
          reason: 'inactive_or_foreign',
          perspective: perspective || { mode: 'omniscient' },
          isolationMode: 'unavailable',
          homonymAmbiguous: false,
          observationLayer: 'unknown',
          slots: { bakemono_memory: { chars: 0, text: '' }, bakemono_memory_facts: { chars: 0, text: '' } },
          epistemicProjection: null,
          recallTrace: null,
          audit: { forbiddenFloors: [], hostLeakRisks: HOST_LEAK_RISK_CHANNELS },
        };
      }
      const normalizedPov = resolveExplicitPerspective(null, { perspective });
      const prevPov = state.vectorMemory?.temporalPerspective;
      const prevOmniBound = state.vectorMemory?.includeOmniscientBoundaries;
      const prevHits = Array.isArray(state.vectorMemory?.lastHits) ? [...state.vectorMemory.lastHits] : [];
      const prevDisplay = state.vectorMemory?.lastDisplayRecall;
      const prevTrace = state.vectorMemory?.lastRecallTrace;
      const prevSkipped = state.vectorMemory?.lastRecallSkippedReason;
      const prevEst = state.vectorMemory?.estimatedChars;
      const prevQuery = state.vectorMemory?.lastRecallQuery;
      const prevTempDiag = state.vectorMemory?.lastTemporalDiagnostics;
      const prevAdaptDiag = state.vectorMemory?.lastAdaptiveDiagnostics;
      const prevVerificationNotices = state.vectorMemory?.lastVerificationNotices ?? null;

      try {
        state.vectorMemory.temporalPerspective = normalizedPov || null;
        state.vectorMemory.includeOmniscientBoundaries = !normalizedPov && includeOmniscientBoundaries === true;
        if (runRecall && state.vectorMemory?.enabled === true) {
          await vectorMemoryService.retrieveVectorMemoryHits(
            String(query || '').trim(),
            state,
            {
              perspective: normalizedPov || null,
              previewOnly: !applyToExtensionPrompts,
              includePlaintextTrace: includePlaintextTrace === true,
              observationLayer: 'plugin_injection_payload',
              ...(typeof modelSelector === 'function' ? { modelSelector } : {}),
            },
          );
        }
        const parts = injectionService.getInjectionMemoryParts(state);
        const memRendered = state.injection?.enabled !== false
          ? injectionService.renderInjectionContent(state, parts)
          : '';
        const factsRendered = state.injection?.enabled !== false
          ? String(parts.sources?.facts || '')
          : '';
        if (applyToExtensionPrompts) {
          injectionService.syncInjection();
        }
        const epProj = parts.epistemicProjection || (() => {
          const scope = buildSourceValidityScope({ chat, state, chatIdentity: getChatIdentity() });
          const rawScopedFacts = scope.buildScopedFactsState(state.facts);
          const epState = buildGranularEpistemicState({
            chat,
            scope,
            scopedFacts: rawScopedFacts,
            summaryOverlay: state.summaryOverlay || null,
          });
          return projectEpistemicStateForPerspective(epState, normalizedPov, {
            scopedFacts: rawScopedFacts,
            includeOmniscientBoundaries: !normalizedPov && includeOmniscientBoundaries === true,
          });
        })();
        const allowRaw = includeRawText === true;
        const mask = (s, label) => (allowRaw ? s : (s ? `[脱敏预览·${label}共 ${s.length} 字]` : ''));
        const forbiddenSet = new Set([
          ...(Array.isArray(parts.forbiddenFloors) ? parts.forbiddenFloors : []),
          ...(Array.isArray(state.vectorMemory?.lastRecallTrace?.perspectiveAudit?.forbiddenFloors)
            ? state.vectorMemory.lastRecallTrace.perspectiveAudit.forbiddenFloors
            : []),
        ]);
        const isolationMode = epProj?.isolationMode
          || (!normalizedPov
            ? 'soft_omniscient_annotated'
            : (normalizedPov.mode === 'public_only'
              ? 'hard_plugin_public_only'
              : (normalizedPov.mode === 'group_intersection'
                ? 'hard_plugin_group_intersection'
                : 'hard_plugin_single_pov')));
        const traceCopy = state.vectorMemory?.lastRecallTrace
          ? { ...state.vectorMemory.lastRecallTrace }
          : null;
        return {
          ok: true,
          perspective: normalizedPov || { mode: 'omniscient' },
          isolationMode,
          homonymAmbiguous: Boolean(epProj?.homonymAmbiguous),
          observationLayer: applyToExtensionPrompts ? 'extension_slot_applied' : 'plugin_injection_payload',
          totalChars: memRendered.length + factsRendered.length,
          estimatedTokens: roughTokens(memRendered + factsRendered),
          slots: {
            bakemono_memory: {
              depth: normalizeInjectionDepth(state.injection?.depth, defaultState.injection.depth),
              role: Number(state.injection?.role ?? PROMPT_ROLES.SYSTEM),
              chars: memRendered.length,
              text: mask(memRendered, '长期记忆'),
            },
            bakemono_memory_facts: {
              depth: Number(parts.factsDepth ?? state.facts?.settings?.injectDepth ?? 2),
              role: Number(state.injection?.role ?? PROMPT_ROLES.SYSTEM),
              chars: factsRendered.length,
              text: mask(factsRendered, '当前局面'),
            },
          },
          epistemicProjection: epProj,
          recallTrace: traceCopy,
          audit: {
            forbiddenFloors: [...forbiddenSet].sort((a, b) => a - b),
            hostLeakRisks: HOST_LEAK_RISK_CHANNELS,
          },
        };
      } finally {
        if (!applyToExtensionPrompts) {
          state.vectorMemory.temporalPerspective = prevPov;
          state.vectorMemory.includeOmniscientBoundaries = prevOmniBound;
          state.vectorMemory.lastHits = prevHits;
          state.vectorMemory.lastDisplayRecall = prevDisplay;
          state.vectorMemory.lastRecallTrace = prevTrace;
          state.vectorMemory.lastRecallSkippedReason = prevSkipped;
          state.vectorMemory.estimatedChars = prevEst;
          state.vectorMemory.lastRecallQuery = prevQuery;
          state.vectorMemory.lastTemporalDiagnostics = prevTempDiag;
          state.vectorMemory.lastAdaptiveDiagnostics = prevAdaptDiag;
          state.vectorMemory.lastVerificationNotices = prevVerificationNotices;
        }
      }
    },
    async prepareMultiPerspectiveRequests(perspectives = [], options = {}) {
      const list = Array.isArray(perspectives) ? perspectives : [];
      const requests = [];
      for (const pov of list) {
        const req = await this.preparePerspectiveRequest({
          ...options,
          perspective: pov,
          applyToExtensionPrompts: false,
        });
        requests.push(req);
      }
      const totalChars = requests.reduce((sum, r) => sum + Number(r.totalChars || 0), 0);
      const totalEstimatedTokens = requests.reduce((sum, r) => sum + Number(r.estimatedTokens || 0), 0);
      return {
        ok: true,
        requests,
        costDisclosure: {
          extraPreparationLlmCalls: 0,
          executionLlmCallMultiplier: requests.length,
          totalPreparedChars: totalChars,
          totalEstimatedInputTokens: totalEstimatedTokens,
          perPerspective: requests.map(r => ({
            perspective: r.perspective,
            isolationMode: r.isolationMode,
            chars: Number(r.totalChars || 0),
            estimatedTokens: Number(r.estimatedTokens || 0),
          })),
          note: requests.length > 1
            ? `本地准备分视角载荷不消耗额外模型请求（0 次）；实际分别发送给正文模型执行时，需要发起 ${requests.length} 次独立请求（约为单次共同视角或全知请求的 ${requests.length} 倍调用成本）。若只需共享公开信息，可选单次 group_intersection 请求。`
            : '单视角请求无需额外倍增调用成本。',
        },
        hostLeakRisks: HOST_LEAK_RISK_CHANNELS,
      };
    },
    previewLocalInjection({ includeRawText = false } = {}) {
      const state = ensureState();
      if (!state || !isActivated()) {
        return {
          localOnly: true,
          observationLayer: 'unknown',
          capturedRequestPayloadPresent: false,
          expressionMode: 'structured',
          totalChars: 0,
          budget: null,
          slots: { bakemono_memory: { chars: 0, text: '' }, bakemono_memory_facts: { chars: 0, text: '' } },
          deliveryTrace: null,
        };
      }
      // Purely local read-only preview: NEVER mutates summaries, facts, chat, or persisted memory!
      const parts = injectionService.getInjectionMemoryParts(state);
      const memRendered = state.injection?.enabled !== false
        ? injectionService.renderInjectionContent(state, parts)
        : '';
      const factsRendered = state.injection?.enabled !== false
        ? String(parts.sources?.facts || '')
        : '';
      const hasCaptured = isCapturedPromptValidForCurrentChat();
      // previewLocalInjection recomputes plugin extension slots locally on demand (never returns the raw
      // captured host request itself), so its own observationLayer stays 'extension_slot_only' (or 'unknown'
      // when empty), while capturedRequestPayloadPresent reports whether a valid capture exists for this chat.
      const observationLayer = (memRendered || factsRendered) ? 'extension_slot_only' : 'unknown';
      const allowRaw = includeRawText === true;
      const mask = (s, label) => (allowRaw ? s : (s ? `[仅本地按需预览·${label}共 ${s.length} 字]` : ''));
      return {
        localOnly: true,
        observationLayer,
        capturedRequestPayloadPresent: hasCaptured,
        expressionMode: state.vectorMemory?.memoryExpressionMode === 'legacy' ? 'legacy' : 'structured',
        totalChars: memRendered.length + factsRendered.length,
        budget: parts.budget ? { ...parts.budget } : null,
        slots: {
          bakemono_memory: {
            depth: normalizeInjectionDepth(state.injection?.depth, defaultState.injection.depth),
            role: Number(state.injection?.role ?? PROMPT_ROLES.SYSTEM),
            chars: memRendered.length,
            text: mask(memRendered, '长期记忆'),
          },
          bakemono_memory_facts: {
            depth: Number(parts.factsDepth ?? state.facts?.settings?.injectDepth ?? 2),
            role: Number(state.injection?.role ?? PROMPT_ROLES.SYSTEM),
            chars: factsRendered.length,
            text: mask(factsRendered, '当前局面'),
          },
        },
        deliveryTrace: parts.plan?.deliveryTrace
          ? {
            counts: { ...(parts.plan.deliveryTrace.counts || {}) },
            vectorHits: (parts.plan.deliveryTrace.vectorHits || []).map(v => ({
              floor: v.floor ?? null,
              tier: v.tier || '',
              status: v.status || '',
              reason: v.reason || '',
            })),
          }
          : null,
      };
    },
    exportDiagnosticReport({ includePrivateProse = false } = {}) {
      const snap = snapshot();
      const liveState = isActivated() ? ensureState() : null;
      const extraSecrets = liveState
        ? collectStoryConfigSecrets({ automation: liveState.automation, vectorMemory: liveState.vectorMemory })
        : [];
      const hasValidCaptured = isCapturedPromptValidForCurrentChat();
      snap.hasCapturedRequestPayload = hasValidCaptured;
      snap.observationLayer = hasValidCaptured
        ? 'captured_request_payload'
        : (snap.injectionPreview || snap.vector?.lastInjectedMemoryText ? 'extension_slot_only' : 'unknown');
      return buildLocalDiagnosticReport({ snapshot: snap, includePrivateProse: includePrivateProse === true, extraSecrets });
    },
  };
}
