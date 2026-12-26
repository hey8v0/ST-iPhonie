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
import { installCompactStateSerializer, stageEconomyWrite, stageFactWrite } from './core/story/core/persisted-chat-state.js';
import { extractMvuFromChat, parseMvuState } from './core/journal/mvu-parser.js';
import {
  buildCarriedEconomySnapshot,
  buildEconomyInspectorSummary,
  buildEconomyJournalView,
  createEmptyEconomyLedger,
  exportEconomyBackup,
  extractProseEconomyCandidates,
  hasActiveEconomyState,
  importEconomyBackup,
  normalizeEconomyLedger,
  parseInlineEconomyBlocks,
  planAtomicEconomyCommit,
  planEconomyAuthorityBinding,
  planEconomyRetraction,
  replayEconomyLedger,
  stripEconomyBlocks,
  syncMvuBindingSnapshots,
} from './core/story/economy/index.js';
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
import { embedSpaceKey, normalizeEmbedLimits, rememberEmbeddingModels } from './core/embed.js';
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
import { buildTavernCustomRequest, extractCustomModelIds, extractEmbeddingModelCandidates, extractRerankModelCandidates, formatApiFailure, getArkModelCatalog, getCustomChatCompletionsUrl, getCustomEmbeddingsUrl, getCustomModelsUrl, getCustomRerankUrl, getQianfanPersonalModelCatalog, getRecentModels, mergeModelCandidates, normalizeCustomApiBaseUrl, rememberRecentModel, tavernModelsUrl } from './core/story/vector/provider-config.js';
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
import { normalizeTurnSummaryTriggerTiming, shouldRunTurnProcessing } from './core/story/features/turn-trigger-policy.js';
import { createGenerationClient } from './core/story/features/generation-client.js';
import { createSummaryDraftService } from './core/story/features/summary-draft-service.js';
import { createContentBlockService } from './core/story/features/content-block-service.js';
import { createScanController } from './core/story/features/scan-controller.js';
import { createSummaryGenerationController, selectEpicSourcePool } from './core/story/features/summary-generation-controller.js';
import { createSummaryBackfillController } from './core/story/features/summary-backfill-controller.js';
import { distributeFloorIds, parseExternalMemoryInput } from './core/story/features/external-memory-import.js';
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
import { createBm25Index, tokenizeBm25Text } from './core/story/vector/bm25-index.js';
import { buildTemporalStateLedger } from './core/story/temporal/state-ledger.js';
import { buildCardDossier, evaluateEpistemicForPerson, formatSearchHitReadableText, parseSummaryReadableMeta } from './core/story/shared/archive-view.js';
import { isValidSouvenirId } from './core/story/shared/souvenir-art-catalog.js';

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

  const emitStory = (detail = {}) => {
    if (disposed) return;
    backend?.emit?.('story', { ...detail, at: Date.now() });
  };
  const scheduleEmit = (detail = {}) => {
    if (disposed || emitTimer) return;
    emitTimer = setTimeout(() => {
      emitTimer = null;
      emitStory(detail);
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
          account.removeItem(key);
        } catch (error) {
          const isQuota = error?.name === 'QuotaExceededError' || Number(error?.code) === 22 || Number(error?.code) === 1014;
          if (isQuota) throw error;
          try { local.removeItem(key); } catch {}
          account.setItem(key, value);
        }
      },
      removeItem(key) {
        try { local.removeItem(key); } finally { account.removeItem(key); }
      },
      keys() {
        return Array.from({ length: local.length }, (_, i) => local.key(i));
      },
    };
  }

  const storyDiagnostics = [];
  const MAX_STORY_DIAGNOSTICS = 80;
  const stateOwners = new WeakMap();
  let lastVerifiedSnapshot = null;
  let memoryCarryCapsule = null;
  let cachedCarryCapsuleRaw = null;

  function readCarryOverCapsule() {
    const storage = getRecoveryStorage();
    if (storage) {
      try {
        const raw = storage.getItem(STORY_CARRY_CAPSULE_KEY);
        if (raw) {
          if (raw === cachedCarryCapsuleRaw && memoryCarryCapsule) return memoryCarryCapsule;
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && parsed.version === 1) {
            cachedCarryCapsuleRaw = raw;
            memoryCarryCapsule = parsed;
            return parsed;
          }
        } else if (!memoryCarryCapsule?._memoryOnly) {
          cachedCarryCapsuleRaw = null;
          memoryCarryCapsule = null;
          return null;
        }
      } catch {
        /* ignore corrupted storage and fall back to memory capsule if any */
      }
    }
    return memoryCarryCapsule && memoryCarryCapsule.version === 1 ? memoryCarryCapsule : null;
  }

  function writeCarryOverCapsule(payload) {
    const clean = { ...payload, version: 1 };
    delete clean._memoryOnly;
    const storage = getRecoveryStorage();
    if (!storage) {
      memoryCarryCapsule = { ...clean, _memoryOnly: true };
      cachedCarryCapsuleRaw = null;
      return true;
    }
    try {
      const serialized = JSON.stringify(clean);
      storage.setItem(STORY_CARRY_CAPSULE_KEY, serialized);
      cachedCarryCapsuleRaw = serialized;
      memoryCarryCapsule = clean;
      return true;
    } catch {
      memoryCarryCapsule = { ...clean, _memoryOnly: true };
      cachedCarryCapsuleRaw = null;
      return false;
    }
  }

  function deleteCarryOverCapsule() {
    memoryCarryCapsule = null;
    cachedCarryCapsuleRaw = null;
    const storage = getRecoveryStorage();
    if (storage) {
      try { storage.removeItem(STORY_CARRY_CAPSULE_KEY); } catch { /* ignore */ }
    }
  }

  function detectCharacterRenameCandidate(capsule, currentCardName, isGroup = false) {
    if (isGroup || !capsule || !Array.isArray(capsule.facts?.cards)) return null;
    const fromCard = String(capsule.sourceCardName || '').trim();
    const toCard = String(currentCardName || '').trim();
    const normFrom = normalizeName(fromCard);
    const normTo = normalizeName(toCard);
    if (!normFrom || !normTo || normFrom === normTo) return null;
    const activePeople = capsule.facts.cards.filter(c => c && c.kind === 'person' && c.status !== 'retired');
    if (activePeople.some(c => normalizeName(c.name) === normTo)) return null;
    const matched = activePeople.find(c => normalizeName(c.name) === normFrom);
    if (!matched) return null;
    return {
      cardId: matched.id,
      fromName: matched.name,
      toName: toCard,
    };
  }

  function inspectTargetExistingMemory(ctx = getCtx(), currentState = null) {
    const meta = ctx?.chatMetadata || null;
    const chatList = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const visibleMessages = chatList.filter(m => m && !m.is_system && String(m.mes || '').trim()).length;
    const rawStored = currentState || meta?.[STORY_STORAGE_KEY] || null;
    const usableState = rawStored && typeof rawStored === 'object' && !isRawStoredStateForeign(rawStored, ctx, meta, chatList)
      ? rawStored
      : null;
    const summaryCount = usableState
      ? (usableState.epicSummaries || []).length + (usableState.stageSummaries || []).length + (usableState.storySummaries || []).length
      : 0;
    const factCount = usableState
      ? (usableState.facts?.cards || []).filter(c => c && c.status !== 'retired').length
      : 0;
    const rawJournal = meta?.stIphonieJournal && typeof meta.stIphonieJournal === 'object' ? meta.stIphonieJournal : null;
    const hasJournal = Boolean(
      rawJournal
      && ((rawJournal.items || []).length || (rawJournal.quests || []).length || (rawJournal.places || []).length)
    );
    return {
      summaryCount,
      factCount,
      hasMemory: summaryCount > 0 || factCount > 0,
      hasJournal,
      visibleMessages,
    };
  }

  function getCarryOverCapsuleSummary(ctx = getCtx(), currentState = null) {
    const capsule = readCarryOverCapsule();
    if (!capsule) return null;
    const currentChatId = getChatIdentity();
    const currentScope = resolveChatScope(ctx);
    const isGroup = Boolean(ctx?.groupId !== undefined && ctx?.groupId !== null && ctx.groupId !== '');
    const currentCardName = String(ctx?.name2 || ctx?.characters?.[ctx?.characterId]?.name || (isGroup ? '群聊' : '') || '').trim();
    const epicCount = (capsule.summaries?.epic || []).length;
    const stageCount = (capsule.summaries?.stage || []).length;
    const uncoveredCount = (capsule.summaries?.story || []).length;
    const summaryCount = epicCount + stageCount + uncoveredCount;
    const factCount = (capsule.facts?.cards || []).filter(c => c && c.status !== 'retired').length;
    const journalItemCount = (capsule.journal?.items || []).length;
    const journalQuestCount = (capsule.journal?.quests || []).length;
    const journalPlaceCount = (capsule.journal?.places || []).length;
    return {
      id: capsule.id || '',
      createdAt: capsule.createdAt || '',
      sourceCardName: capsule.sourceCardName || '原角色卡',
      sourceChatId: capsule.sourceChatId || '',
      sourceScope: capsule.sourceScope || '',
      isSameChat: Boolean(currentChatId && capsule.sourceChatId && capsule.sourceChatId === currentChatId),
      isSameCard: Boolean(currentScope && capsule.sourceScope && capsule.sourceScope === currentScope),
      crossStage: capsule.crossStage !== false,
      hasSummaries: summaryCount > 0,
      hasFacts: factCount > 0,
      hasJournal: Boolean(capsule.journal),
      summaryCount,
      stageCount: epicCount + stageCount,
      uncoveredCount,
      factCount,
      journalItemCount,
      journalQuestCount,
      journalPlaceCount,
      stagedBeforeCarry: Number(capsule.stagedBeforeCarry || 0),
      persisted: capsule._memoryOnly !== true,
      renameCandidate: detectCharacterRenameCandidate(capsule, currentCardName, isGroup),
      targetExisting: inspectTargetExistingMemory(ctx, currentState),
    };
  }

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
          return stageFactWrite(state, write);
        }});
        if (result?.ok && ensureState() === state) {
          try { verify(); }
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

  function readLiveMvuSnapshot(chatList = getChat()) {
    try {
      const ext = extractMvuFromChat(chatList, getChatMetadata());
      if (!ext || ext.source !== 'mvu' || !ext.current) {
        return { available: false, statData: null, floor: -1, parsedItems: [], signature: 'nomvu' };
      }
      const userNameNow = String(getCtx()?.name1 || '').trim();
      const parsed = parseMvuState(ext.current, ext.previous, {
        userName: userNameNow,
        floor: ext.floor,
        source: 'mvu',
      });
      return {
        available: true,
        statData: ext.current,
        floor: ext.floor,
        parsedItems: Array.isArray(parsed?.items) ? parsed.items : [],
        signature: `mvu:${ext.floor}:${getHash(JSON.stringify(ext.current))}`,
      };
    } catch {
      return { available: false, statData: null, floor: -1, parsedItems: [], signature: 'nomvu' };
    }
  }

  const economyCommitQueues = new Map();
  let localEconomyOpCounter = 0;
  function nextEconomyOpToken(state) {
    localEconomyOpCounter += 1;
    const seq = Number(state?.economyLedger?.nextSequence || 0);
    return `${seq}-${localEconomyOpCounter}`;
  }
  function runSerializedEconomyCommit(chatKey, taskFn) {
    const key = String(chatKey || 'default');
    const prev = economyCommitQueues.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(taskFn);
    const tail = next.then(() => {
      if (economyCommitQueues.get(key) === tail) economyCommitQueues.delete(key);
    }, () => {
      if (economyCommitQueues.get(key) === tail) economyCommitQueues.delete(key);
    });
    economyCommitQueues.set(key, tail);
    return next;
  }

  function buildLocalEconomySource(state, chat, { floor = null, operation = '', excerpt = '', manual = false, anchorOnly = false } = {}) {
    const list = Array.isArray(chat) ? chat : [];
    let resolvedFloor = Number.isInteger(floor) ? floor : (manual ? -1 : (list.length - 1));
    if (resolvedFloor >= list.length) resolvedFloor = list.length - 1;
    if (anchorOnly) {
      return {
        floor: resolvedFloor >= 0 ? resolvedFloor : -1,
        messageId: 'manual',
        swipeKey: '',
        revision: '',
        operation: String(operation || `manual-${resolvedFloor}-${state?.economyLedger?.nextSequence || 1}`),
        ...(excerpt ? { excerpt: String(excerpt).slice(0, 200) } : {}),
      };
    }
    if (resolvedFloor < 0 || !list[resolvedFloor]) {
      return {
        floor: -1,
        messageId: manual ? 'manual' : 'floor:none',
        swipeKey: '0',
        revision: '',
        operation: String(operation || `op-${nextEconomyOpToken(state)}`),
        ...(excerpt ? { excerpt: String(excerpt).slice(0, 200) } : {}),
      };
    }
    const msg = list[resolvedFloor];
    const swipeKey = normalizeVariantKey(msg);
    // P0-1 (D-02): Hash the full message text (including <economyEvents>/<storySettlement>) so editing
    // only a structured settlement block changes `revision` and cleanly supersedes the prior event.
    const revision = getHash(`${String(msg.mes || '')}|${swipeKey}|${!!msg.is_user}`);
    const srcs = Array.isArray(state?.chronicle?.sources) ? state.chronicle.sources : [];
    const chr = srcs[resolvedFloor]?.floor === resolvedFloor ? srcs[resolvedFloor] : srcs.find(s => s?.floor === resolvedFloor);
    return {
      floor: resolvedFloor,
      messageId: String(chr?.id || msg.id || `floor:${resolvedFloor}`),
      swipeKey,
      revision,
      operation: String(operation || `op-${resolvedFloor}-${state?.economyLedger?.nextSequence || 1}`),
      ...(excerpt ? { excerpt: String(excerpt).slice(0, 200) } : {}),
    };
  }

  function syncEconomyMvuIfPresent(state, chatList = getChat()) {
    if (!state?.economyLedger || !Object.keys(state.economyLedger.bindings || {}).length) return false;
    const mvuSnap = readLiveMvuSnapshot(chatList);
    const synced = syncMvuBindingSnapshots(state.economyLedger, {
      mvuStatData: mvuSnap.statData,
      mvuParsedItems: mvuSnap.parsedItems,
      mvuFloor: mvuSnap.floor,
      mvuAvailable: mvuSnap.available,
    });
    if (synced.mutated) {
      state.economyLedger = synced.ledger;
      return true;
    }
    return false;
  }

  async function persistPlannedEconomyLedger(state, nextLedger, ownership, expectedChatScope, { requireDurable = true } = {}) {
    const verifySameOwner = () => {
      if (disposed || isConflicted() || !chatGate.isReady()) {
        throw Object.assign(new Error('当前聊天尚未就绪或已切换，本次结算已中止'), { code: 'CHAT_SWITCHED' });
      }
      if (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same) {
        throw Object.assign(new Error('当前聊天已切换，本次结算结果已丢弃，未写入新档'), { code: 'CHAT_SWITCHED' });
      }
      if (expectedChatScope && getChatIdentity() !== expectedChatScope) {
        throw Object.assign(new Error('当前聊天身份已变更，本次结算已中止'), { code: 'CHAT_SWITCHED' });
      }
      if (ensureState() !== state) {
        throw Object.assign(new Error('当前聊天状态引用已变更，本次结算已中止'), { code: 'CHAT_SWITCHED' });
      }
    };

    try {
      verifySameOwner();
      const saveRes = await saveChatConditional({
        requireDurable,
        stage: () => {
          verifySameOwner();
          return stageEconomyWrite(state, nextLedger);
        },
      });
      if (!saveRes || (requireDurable && !saveRes.ok)) {
        const switched = saveRes?.code === 'CHAT_SWITCHED' || saveRes?.code === 'CHAT_NOT_READY';
        return {
          ok: false,
          code: switched ? 'CHAT_SWITCHED' : 'PERSISTENCE_FAILED',
          retryable: !switched,
          reason: saveRes?.reason || '持久化保存失败，本次结算整组未生效，可重试',
        };
      }
      verifySameOwner();
      state.economyLedger = nextLedger;
      try {
        saveState({ skipHostSave: true });
      } catch { /* WAL best-effort after durable save */ }
      syncInjection();
      scheduleEmit({ scope: RENDER_SCOPES.ALL });
      return { ok: true };
    } catch (error) {
      const code = error?.code === 'CHAT_SWITCHED' ? 'CHAT_SWITCHED' : 'PERSISTENCE_FAILED';
      return {
        ok: false,
        code,
        retryable: code !== 'CHAT_SWITCHED',
        reason: String(error?.message || error || '持久化保存失败，本次结算未生效'),
      };
    }
  }

  async function commitEconomyAction(input, options = {}) {
    syncIfChatDrifted();
    const state = requireActive({ mutating: true });
    const chatScope = getChatIdentity();
    const ownership = captureCurrentOwnership();
    const requireDurable = options.requireDurable !== false;
    return runSerializedEconomyCommit(chatScope, async () => {
      if (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same) {
        return { ok: false, status: 'rejected', code: 'CHAT_SWITCHED', retryable: false, reason: '当前聊天已切换，未执行结算' };
      }
      const liveState = ensureState();
      if (liveState !== state || getChatIdentity() !== chatScope) {
        return { ok: false, status: 'rejected', code: 'CHAT_SWITCHED', retryable: false, reason: '当前聊天已切换，未执行结算' };
      }
      const chat = getChat();
      try { captureChronicle(liveState, chat); } catch {}
      const mvuSnap = readLiveMvuSnapshot(chat);
      const currentLedger = liveState.economyLedger
        ? normalizeEconomyLedger(liveState.economyLedger, { chatScope })
        : createEmptyEconomyLedger(chatScope);
      const syncedMvu = syncMvuBindingSnapshots(currentLedger, {
        mvuStatData: mvuSnap.statData,
        mvuParsedItems: mvuSnap.parsedItems,
        mvuFloor: mvuSnap.floor,
        mvuAvailable: mvuSnap.available,
      }).ledger;

      const isManualOpening = options.manual === true
        || input?.origin === 'manual'
        || (options.floor === undefined && input?.source?.floor === undefined && ['wallet_init', 'wallet_set', 'item_init', 'item_set', 'actor_stats_init', 'clock_init', 'resource_init', 'template_apply'].includes(input?.action));
      const explicitFloor = Number.isInteger(options.floor)
        ? options.floor
        : (Number.isInteger(input?.source?.floor) ? input.source.floor : null);
      const localSource = buildLocalEconomySource(liveState, chat, {
        floor: explicitFloor,
        operation: options.operation || input?.source?.operation || input?.operation || '',
        excerpt: options.excerpt || input?.source?.excerpt || '',
        manual: isManualOpening && explicitFloor === null && !options.anchorOnly,
        anchorOnly: options.anchorOnly === true,
      });

      const cleanInput = {
        action: input?.action,
        actor: input?.actor,
        args: input?.args,
        narrativeContext: input?.narrativeContext,
        baseRevision: input?.baseRevision,
        origin: options.origin || input?.origin || (isManualOpening ? 'manual' : 'story'),
        authority: options.authority || input?.authority || (isManualOpening ? 'manual' : 'story'),
      };

      const planned = planAtomicEconomyCommit(syncedMvu, cleanInput, {
        chatScope,
        branch: String(getChatMetadata()?.main_chat ? (normalizeChatId(resolveChatId(getCtx())) || 'branch') : 'main'),
        userName: String(getCtx()?.name1 || '').trim(),
        source: localSource,
        liveChat: chat,
        chronicleSources: liveState.chronicle?.sources || null,
        mvuStatData: mvuSnap.statData,
        mvuParsedItems: mvuSnap.parsedItems,
        mvuAvailable: mvuSnap.available,
        mvuFloor: mvuSnap.floor,
        origin: cleanInput.origin,
        authority: cleanInput.authority,
      });

      if (planned.idempotent || planned.skippedByAuthority) {
        if (planned.nextLedger !== currentLedger && (planned.skippedByAuthority || syncedMvu !== currentLedger)) {
          liveState.economyLedger = planned.nextLedger;
          try { saveState(); } catch {}
        }
        return planned;
      }

      if (!planned.ok) {
        if (planned.mutated) {
          const saved = await persistPlannedEconomyLedger(liveState, planned.nextLedger, ownership, chatScope, { requireDurable });
          if (!saved.ok) {
            return { ...planned, persistedPending: false, persistError: saved.reason };
          }
        } else if (planned.nextLedger && planned.nextLedger !== syncedMvu) {
          // Record non-mutating audit reason (e.g. ignored dream/quote/question or rejected insufficient funds)
          // for the inspection view without altering confirmed revision, wallets, or inventory.
          liveState.economyLedger = {
            ...syncedMvu,
            auditLog: planned.nextLedger.auditLog,
          };
        }
        return planned;
      }

      const persisted = await persistPlannedEconomyLedger(liveState, planned.nextLedger, ownership, chatScope, { requireDurable });
      if (!persisted.ok) {
        return {
          ok: false,
          status: 'failed',
          code: persisted.code,
          retryable: persisted.retryable,
          reason: persisted.reason,
          suggestion: '资产与库存均未发生变更，请在保存通道恢复后重试。',
        };
      }
      return planned;
    });
  }

  async function ingestTurnEconomyFromFloor(floorIndex = null, options = {}) {
    syncIfChatDrifted();
    const state = requireActive({ mutating: true });
    const chat = getChat();
    const targetFloor = Number.isInteger(floorIndex)
      ? floorIndex
      : (() => {
        for (let i = chat.length - 1; i >= 0; i -= 1) {
          if (chat[i] && !chat[i].is_system) return i;
        }
        return -1;
      })();
    if (targetFloor < 0 || !chat[targetFloor]) {
      return { ok: true, floor: targetFloor, results: [], issues: [] };
    }
    // P0-4 (D-07): Never re-ingest carried-over tail floors already folded into `baseline.snapshot`!
    const ecoBase = state.economyLedger?.baseline;
    const inheritedTailCutoff = ecoBase?.inheritedFromSnapshot && Number.isInteger(ecoBase.inheritedTailMaxFloor)
      ? ecoBase.inheritedTailMaxFloor
      : -1;
    if (inheritedTailCutoff >= 0 && targetFloor <= inheritedTailCutoff) {
      return { ok: true, floor: targetFloor, skippedInheritedTail: true, results: [], issues: [] };
    }
    const msg = chat[targetFloor];
    const text = String(msg.mes || '');
    const parsed = parseInlineEconomyBlocks(text);
    const results = [];
    const issues = [...parsed.issues];
    const chatScope = getChatIdentity();
    const ownership = captureCurrentOwnership();

    if (issues.length) {
      await runSerializedEconomyCommit(chatScope, async () => {
        const liveState = ensureState();
        if (liveState !== state || (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same)) return;
        const cur = liveState.economyLedger
          ? normalizeEconomyLedger(liveState.economyLedger, { chatScope })
          : createEmptyEconomyLedger(chatScope);
        const nextLedger = clone(cur);
        const nowIso = new Date().toISOString();
        let added = false;
        for (let i = 0; i < issues.length; i += 1) {
          const iss = issues[i];
          const src = buildLocalEconomySource(liveState, chat, {
            floor: targetFloor,
            operation: `parse-issue-${targetFloor}-${i + 1}`,
            excerpt: iss.excerpt || '',
          });
          const id = `ep-${getHash(`${iss.code}|${src.floor}|${src.swipeKey}|${src.revision}|${i}`)}`;
          if (!nextLedger.pending.some(p => p.id === id)) {
            nextLedger.pending.push({
              id,
              code: iss.code,
              reason: iss.reason,
              suggestion: iss.suggestion || '',
              status: 'pending',
              narrativeContext: 'current',
              action: 'parse_inline_block',
              args: {},
              source: src,
              createdAt: nowIso,
              resolvedAt: '',
            });
            nextLedger.auditLog.push({
              at: nowIso,
              status: 'pending',
              code: iss.code,
              action: 'parse_inline_block',
              reason: iss.reason,
              source: src,
            });
            added = true;
          }
        }
        if (added) {
          nextLedger.revision = Number(cur.revision || 0) + 1;
          await persistPlannedEconomyLedger(liveState, nextLedger, ownership, chatScope, {
            requireDurable: options.requireDurable !== false,
          });
        }
      });
    }

    for (const proposal of parsed.proposals) {
      const res = await commitEconomyAction(proposal, {
        floor: targetFloor,
        operation: proposal.operation,
        origin: 'inline_proposal',
        authority: 'story',
        requireDurable: options.requireDurable !== false,
      });
      results.push(res);
    }

    const shouldScanProse = !parsed.hasBlocks && !parsed.hasUnclosed && (
      options.includeProseCandidates === true || state.economyLedger?.settings?.autoExtractProse === true
    );
    if (shouldScanProse) {
      const candidates = extractProseEconomyCandidates(text, {
        actor: options.actor || 'me',
        defaultCurrency: options.defaultCurrency || '金币',
      });
      for (const cand of candidates) {
        if (cand.narrativeContext !== 'current' || options.autoConfirmProse === true) {
          const res = await commitEconomyAction(cand, {
            floor: targetFloor,
            operation: cand.operation,
            excerpt: cand.excerpt || '',
            origin: 'prose_candidate',
            authority: 'story',
            requireDurable: options.requireDurable !== false,
          });
          results.push(res);
        } else {
          await runSerializedEconomyCommit(chatScope, async () => {
            const liveState = ensureState();
            if (liveState !== state || (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same)) return;
            const cur = liveState.economyLedger
              ? normalizeEconomyLedger(liveState.economyLedger, { chatScope })
              : createEmptyEconomyLedger(chatScope);
            const nextLedger = clone(cur);
            const nowIso = new Date().toISOString();
            const src = buildLocalEconomySource(liveState, chat, {
              floor: targetFloor,
              operation: cand.operation,
              excerpt: cand.excerpt || '',
            });
            const id = `ep-${getHash(`PROSE_CANDIDATE|${src.floor}|${src.swipeKey}|${src.revision}|${cand.operation}`)}`;
            if (!nextLedger.pending.some(p => p.id === id)) {
              nextLedger.pending.push({
                id,
                code: 'PROSE_CANDIDATE_UNCONFIRMED',
                reason: `自由正文检测到可能的资产变动（${cand.excerpt || cand.action}），默认需确认后才落账`,
                suggestion: '核对数量与单价后确认结算，或忽略该候选。',
                status: 'pending',
                narrativeContext: 'current',
                action: cand.action,
                args: cand.args || {},
                source: src,
                createdAt: nowIso,
                resolvedAt: '',
              });
              nextLedger.revision = Number(cur.revision || 0) + 1;
              await persistPlannedEconomyLedger(liveState, nextLedger, ownership, chatScope, {
                requireDurable: options.requireDurable !== false,
              });
            }
          });
        }
      }
    }

    return { ok: true, floor: targetFloor, results, issues };
  }

  async function bindEconomyFieldAuthority(spec = {}, options = {}) {
    syncIfChatDrifted();
    const state = requireActive({ mutating: true });
    const chatScope = getChatIdentity();
    const ownership = captureCurrentOwnership();
    const requireDurable = options.requireDurable !== false;
    return runSerializedEconomyCommit(chatScope, async () => {
      const liveState = ensureState();
      if (liveState !== state || (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same)) {
        return { ok: false, code: 'CHAT_SWITCHED', reason: '当前聊天已切换，未更新字段绑定' };
      }
      const chat = getChat();
      const mvuSnap = readLiveMvuSnapshot(chat);
      const cur = liveState.economyLedger
        ? normalizeEconomyLedger(liveState.economyLedger, { chatScope })
        : createEmptyEconomyLedger(chatScope);
      const synced = syncMvuBindingSnapshots(cur, {
        mvuStatData: mvuSnap.statData,
        mvuParsedItems: mvuSnap.parsedItems,
        mvuFloor: mvuSnap.floor,
        mvuAvailable: mvuSnap.available,
      }).ledger;
      const planned = planEconomyAuthorityBinding(synced, spec, {
        chatScope,
        currentFloor: Math.max(-1, chat.length - 1),
        liveChat: chat,
        chronicleSources: liveState.chronicle?.sources || null,
        mvuStatData: mvuSnap.statData,
        mvuParsedItems: mvuSnap.parsedItems,
        mvuAvailable: mvuSnap.available,
        mvuFloor: mvuSnap.floor,
      });
      if (!planned.ok) return planned;
      const saved = await persistPlannedEconomyLedger(liveState, planned.nextLedger, ownership, chatScope, { requireDurable });
      if (!saved.ok) return { ok: false, code: saved.code, retryable: saved.retryable, reason: saved.reason };
      return planned;
    });
  }

  async function retractEconomyEvent(eventId, options = {}) {
    syncIfChatDrifted();
    const state = requireActive({ mutating: true });
    const chatScope = getChatIdentity();
    const ownership = captureCurrentOwnership();
    const requireDurable = options.requireDurable !== false;
    return runSerializedEconomyCommit(chatScope, async () => {
      const liveState = ensureState();
      if (liveState !== state || (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same)) {
        return { ok: false, code: 'CHAT_SWITCHED', reason: '当前聊天已切换，未撤销结算记录' };
      }
      const chat = getChat();
      const cur = liveState.economyLedger
        ? normalizeEconomyLedger(liveState.economyLedger, { chatScope })
        : createEmptyEconomyLedger(chatScope);
      const planned = planEconomyRetraction(cur, eventId, {
        reason: options.reason || '用户撤销',
        floor: Number.isInteger(options.floor) ? options.floor : Math.max(-1, chat.length - 1),
        chatScope,
        liveChat: chat,
        chronicleSources: liveState.chronicle?.sources || null,
      });
      if (!planned.ok || !planned.mutated) return planned;
      const saved = await persistPlannedEconomyLedger(liveState, planned.nextLedger, ownership, chatScope, { requireDurable });
      if (!saved.ok) return { ok: false, code: saved.code, retryable: saved.retryable, reason: saved.reason };
      return planned;
    });
  }

  async function resolvePendingEconomyItem(pendingId, { decision = 'ignore', correctionArgs = null, requireDurable = true } = {}) {
    syncIfChatDrifted();
    const state = requireActive({ mutating: true });
    const chatScope = getChatIdentity();
    const ownership = captureCurrentOwnership();
    return runSerializedEconomyCommit(chatScope, async () => {
      const liveState = ensureState();
      if (liveState !== state || (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same)) {
        return { ok: false, code: 'CHAT_SWITCHED', reason: '当前聊天已切换' };
      }
      const cur = liveState.economyLedger
        ? normalizeEconomyLedger(liveState.economyLedger, { chatScope })
        : createEmptyEconomyLedger(chatScope);
      const item = cur.pending.find(p => p.id === pendingId && p.status === 'pending');
      if (!item) return { ok: false, code: 'PENDING_NOT_FOUND', reason: '未找到对应的待核实记录' };
      const nowIso = new Date().toISOString();
      if (decision === 'confirm') {
        const chat = getChat();
        const mvuSnap = readLiveMvuSnapshot(chat);
        const planned = planAtomicEconomyCommit(cur, {
          action: item.action,
          args: correctionArgs && typeof correctionArgs === 'object' ? { ...item.args, ...correctionArgs } : item.args,
          narrativeContext: 'current',
          origin: 'manual',
          authority: 'manual',
        }, {
          chatScope,
          userName: String(getCtx()?.name1 || '').trim(),
          source: item.source,
          liveChat: chat,
          chronicleSources: liveState.chronicle?.sources || null,
          mvuStatData: mvuSnap.statData,
          mvuParsedItems: mvuSnap.parsedItems,
          mvuAvailable: mvuSnap.available,
          mvuFloor: mvuSnap.floor,
          origin: 'manual',
          authority: 'manual',
        });
        if (!planned.ok) return planned;
        const nextLedger = clone(planned.nextLedger);
        const target = nextLedger.pending.find(p => p.id === pendingId);
        if (target) { target.status = 'resolved'; target.resolvedAt = nowIso; }
        const saved = await persistPlannedEconomyLedger(liveState, nextLedger, ownership, chatScope, { requireDurable });
        if (!saved.ok) return { ok: false, code: saved.code, retryable: saved.retryable, reason: saved.reason };
        return { ...planned, resolvedPendingId: pendingId };
      }
      const nextLedger = clone(cur);
      const target = nextLedger.pending.find(p => p.id === pendingId);
      if (target) {
        target.status = decision === 'reject' ? 'ignored' : 'resolved';
        target.resolvedAt = nowIso;
      }
      nextLedger.revision = Number(cur.revision || 0) + 1;
      const saved = await persistPlannedEconomyLedger(liveState, nextLedger, ownership, chatScope, { requireDurable });
      if (!saved.ok) return { ok: false, code: saved.code, retryable: saved.retryable, reason: saved.reason };
      return { ok: true, resolvedPendingId: pendingId, status: target?.status || 'resolved' };
    });
  }

  function getEconomyState({ asOfFloor = Infinity, includeAudit = false } = {}) {
    if (!isActivated()) {
      return replayEconomyLedger(createEmptyEconomyLedger(''), { asOfFloor });
    }
    const state = ensureState();
    const chat = getChat();
    const isHistorical = Number.isInteger(asOfFloor) && asOfFloor >= 0 && asOfFloor < chat.length - 1;
    const mvuChatSlice = isHistorical ? chat.slice(0, asOfFloor + 1) : chat;
    const mvuSnap = readLiveMvuSnapshot(mvuChatSlice);
    if (!isHistorical) {
      syncEconomyMvuIfPresent(state, chat);
    }
    const ledger = state.economyLedger
      ? normalizeEconomyLedger(state.economyLedger, { chatScope: getChatIdentity() })
      : createEmptyEconomyLedger(getChatIdentity());
    const proj = replayEconomyLedger(ledger, {
      asOfFloor,
      liveChat: chat,
      chronicleSources: state.chronicle?.sources || null,
      chatScope: getChatIdentity(),
      mvuStatData: mvuSnap.statData,
      mvuParsedItems: mvuSnap.parsedItems,
      mvuAvailable: mvuSnap.available,
      mvuFloor: mvuSnap.floor,
    });
    return includeAudit ? { ...proj, auditLog: [...(ledger.auditLog || [])] } : proj;
  }

  function getEconomyJournalView({ asOfFloor = Infinity } = {}) {
    if (!isActivated()) return buildEconomyJournalView(null);
    const state = ensureState();
    if (!hasActiveEconomyState(state.economyLedger)) return buildEconomyJournalView(null);
    const proj = getEconomyState({ asOfFloor });
    return buildEconomyJournalView(proj);
  }

  function getEconomyInspector({ asOfFloor = Infinity } = {}) {
    if (!isActivated()) return buildEconomyInspectorSummary(null, null);
    const state = ensureState();
    const proj = getEconomyState({ asOfFloor });
    return buildEconomyInspectorSummary(proj, state.economyLedger);
  }

  function exportEconomyBackupState() {
    const state = requireActive({ mutating: false });
    const ledger = state.economyLedger
      ? normalizeEconomyLedger(state.economyLedger, { chatScope: getChatIdentity() })
      : createEmptyEconomyLedger(getChatIdentity());
    return exportEconomyBackup(ledger);
  }

  async function importEconomyBackupState(payload, { requireDurable = true } = {}) {
    syncIfChatDrifted();
    const state = requireActive({ mutating: true });
    const chatScope = getChatIdentity();
    const ownership = captureCurrentOwnership();
    return runSerializedEconomyCommit(chatScope, async () => {
      const liveState = ensureState();
      if (liveState !== state || (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same)) {
        return { ok: false, code: 'CHAT_SWITCHED', reason: '当前聊天已切换，未导入账本' };
      }
      let imported;
      try {
        imported = importEconomyBackup(payload, { targetChatScope: chatScope });
      } catch (error) {
        return {
          ok: false,
          code: 'IMPORT_REJECTED',
          reason: String(error?.message || error || '账本备份校验失败，已保留原存档'),
        };
      }
      const saved = await persistPlannedEconomyLedger(liveState, imported, ownership, chatScope, { requireDurable });
      if (!saved.ok) return { ok: false, code: saved.code, retryable: saved.retryable, reason: saved.reason };
      return { ok: true, revision: imported.revision, projection: getEconomyState() };
    });
  }

  async function applyEconomyTemplate(template, options = {}) {
    const hasExplicitFloor = Number.isInteger(options.floor);
    const liveState = isActivated() ? ensureState() : null;
    return commitEconomyAction({
      action: 'template_apply',
      args: {
        template,
        overwriteNames: options.overwriteNames === true,
        allowDowngrade: options.allowDowngrade === true,
      },
      origin: options.origin || 'manual',
      authority: options.authority || 'manual',
    }, {
      ...(hasExplicitFloor ? { floor: options.floor, anchorOnly: true } : { manual: true }),
      operation: options.operation || `template-apply-${template?.templateId || 'custom'}-v${template?.version || 1}-${nextEconomyOpToken(liveState)}`,
      requireDurable: options.requireDurable !== false,
    });
  }

  async function setEconomyFieldLock(fieldKey, locked = true, options = {}) {
    const chat = getChat();
    const liveState = isActivated() ? ensureState() : null;
    const anchorFloor = Number.isInteger(options.floor) ? options.floor : Math.max(-1, chat.length - 1);
    return commitEconomyAction({
      action: 'field_lock_set',
      args: {
        fieldKey,
        locked: locked !== false,
        reason: options.reason || '',
      },
      origin: 'manual',
      authority: 'manual',
    }, {
      floor: anchorFloor,
      anchorOnly: true,
      operation: options.operation || `lock-${fieldKey}-${locked ? 'on' : 'off'}-${nextEconomyOpToken(liveState)}`,
      requireDurable: options.requireDurable !== false,
    });
  }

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
      if (disposed || !isActivated() || !chatGate.isReady() || owner !== ensureState() || isConflicted()) return;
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

  function chatChanged() {
    storyDialogEpoch++;
    capturedLastPrompt = null;
    if (lastVerifiedSnapshot) {
      const verdict = verifyCapturedOwnership(lastVerifiedSnapshot.ownership);
      if (!verdict.same) lastVerifiedSnapshot = null;
    }
    recordStoryDiagnostic('chat_changed_hook');
    // Immediately cancel timers, in-flight requests, and stale prompts from the previous chat to prevent cross-chat leakage.
    clearTimeout(foregroundResumeTimer); foregroundResumeTimer = null;
    clearTimeout(mergeTimer);
    clearTimeout(metadataSaveTimer); metadataSaveTimer = null; metadataSaveTimerOwner = null;
    clearPostReplySettle({ resetGeneration: true });
    foregroundResumeWhenIdle = false;
    factsController.clearIdle?.();
    cancelAutoHideRecent?.();
    cancelInlineCapture?.();
    cancelVectorTimers?.();
    vectorMemoryService.cancelOverlayWarmup?.();
    summaryTaskQueue.resetRunning();
    if (isBusy) setBusy(false);
    activeExcludeMessageId = null;
    cancelVectorRecall();
    clearAllStoryPrompts();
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
        capturedLastPrompt = null;
        lastVerifiedSnapshot = null;
        clearTimeout(foregroundResumeTimer); foregroundResumeTimer = null;
    clearTimeout(mergeTimer);
        clearTimeout(metadataSaveTimer); metadataSaveTimer = null;
        clearPostReplySettle({ resetGeneration: true });
        foregroundResumeWhenIdle = false;
        factsController.clearIdle?.();
        cancelAutoHideRecent?.();
        cancelInlineCapture?.();
        cancelVectorTimers?.();
        summaryTaskQueue.resetRunning();
        if (isBusy) setBusy(false);
        cancelVectorRecall();
        clearAllStoryPrompts();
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
    clearTimeout(emitTimer); emitTimer = null;
    clearTimeout(metadataSaveTimer); metadataSaveTimer = null; metadataSaveTimerOwner = null;
    clearTimeout(foregroundResumeTimer); foregroundResumeTimer = null;
    clearTimeout(mergeTimer);
    clearPostReplySettle({ resetGeneration: true });
    for (const id of factsTimers) clearTimeout(id);
    factsTimers.clear();
    cancelAutoHideRecent?.();
    cancelInlineCapture?.();
    cancelVectorTimers?.();
    vectorMemoryService.clearHierarchyRuntimeCache?.();
    vectorAutoRecall.dispose();
    clearAllStoryPrompts();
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

  function cleanSummaryTitle(rawTitle, content, fallbackLabel, { userTitle = '' } = {}) {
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
      const fromBlock = getBlockTitle(String(content), '');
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

  function cleanSectionPreview(text, max = 96) {
    const noiseLine = /^(?:【剧情剪辑台[:：]|以下是记录的现状|以下为截至当前的剧情记录|以下内容是已经压缩|只作参考|[（(]【】里是传闻|剧情事实$|当前局面$|阶段[\/／]多次总结$|近期剧情摘要$)/;
    const lines = String(text || '')
      .split(/\r?\n/)
      .map(line => line.replace(/^#{1,6}\s*/, '').trim())
      .filter(line => line && !noiseLine.test(line));
    const joined = (lines.length ? lines.join(' · ') : String(text || '').trim()).replace(/\s+/g, ' ');
    return joined.length > max ? `${joined.slice(0, max)}…` : joined;
  }

  function collectScopedOverlayEntries(state, activeScope = null) {
    const overlay = state?.summaryOverlay;
    if (!overlay || typeof overlay !== 'object') return [];
    const byMap = overlay.bySummary && typeof overlay.bySummary === 'object' ? overlay.bySummary : null;
    const legacyMap = overlay.entries && typeof overlay.entries === 'object' ? overlay.entries : null;
    const rawList = byMap && Object.keys(byMap).length
      ? Object.values(byMap)
      : (legacyMap ? Object.values(legacyMap) : []);
    if (!rawList.length) return [];
    const chatId = String(state.chatId || getChatIdentity() || '');
    const maxFloor = Number.isInteger(activeScope?.effectiveMaxFloor) ? activeScope.effectiveMaxFloor : Infinity;
    const chatList = getChat() || [];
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

  function resolveScopedEpistemicFacts(state, activeScope = null) {
    const rawMap = state?.summaryOverlay?.epistemicFacts;
    const hasObjectEntries = Boolean(rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) && Object.keys(rawMap).length);
    const hasLegacyArray = Boolean(Array.isArray(rawMap) && rawMap.length);
    if (!hasObjectEntries && !hasLegacyArray) return [];
    const chatList = getChat() || [];
    const graph = resolveSummaryGraph(state);
    const scope = activeScope || buildSourceValidityScope({
      state,
      chat: chatList,
      chatIdentity: getChatIdentity(),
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
        chatId: String(state.chatId || getChatIdentity() || ''),
        validSummaries,
        liveSwipeByFloor,
      });
    }
    // Legacy array fixture compatibility (still respects rollback floor cap)
    return rawMap.filter(ep => {
      if (!ep || typeof ep !== 'object') return false;
      const fl = Number.isInteger(Number(ep.factFloor)) ? Number(ep.factFloor)
        : (Number.isInteger(Number(ep.learnedFloor)) ? Number(ep.learnedFloor)
          : (Number.isInteger(Number(ep.floor)) ? Number(ep.floor) : null));
      return fl === null || fl <= maxFloor;
    });
  }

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

  function buildSummariesSnapshot(state, validityScope = null) {
    const graph = resolveSummaryGraph(state);
    const activeScope = validityScope || buildSourceValidityScope({
      state,
      chat: getChat() || [],
      chatIdentity: getChatIdentity(),
      summaryGraph: graph,
    });
    const isHiddenFutureSummary = item => {
      if (!item || item.carriedOver || item.metadata?.carriedOver || item.externalImport || item.metadata?.externalImport) return false;
      if (activeScope.effectiveMaxFloor < 0) return false;
      const declared = collectSummaryDeclaredFloors(state, item, graph);
      return declared.maxFloor !== null && declared.maxFloor > activeScope.effectiveMaxFloor;
    };
    const overlayEntries = collectScopedOverlayEntries(state, activeScope);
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
      const chatListForRow = getChat() || [];
      const rowSwipeVariants = unique(ids.map(fl => {
        const msg = chatListForRow[fl];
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
        title: cleanSummaryTitle(item.title || getBlockTitle(item.content || '', kindLabel), item.content || '', kindLabel, { userTitle: item.metadata?.userTitle || '' }),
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
    const sections = [
      { key: 'facts', label: '剧情事实', text: sources.facts || '' },
      { key: 'memory', label: '阶段/多次总结', text: sources.memory || '' },
      { key: 'summary', label: '近期剧情摘要', text: sources.summary || '' },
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
      ? filterFactsForPerspective(rawScopedFactsData, explicitSnapshotPov)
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
    const drafts = (state.drafts || []).map(draft => {
      const kindLabel = draft.kind === blockTypes.FACTS ? '剧情事实草案' : getKindLabel(draft.kind);
      const rawDraftTitle = draft.title || draft.metadata?.label || kindLabel;
      return {
        id: draft.id,
        kind: draft.kind,
        kindLabel,
        title: draft.kind === blockTypes.FACTS
          ? rawDraftTitle
          : cleanSummaryTitle(rawDraftTitle, draft.content || '', kindLabel, { userTitle: draft.metadata?.lockTitle ? draft.title : '' }),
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
        epistemicByPerson: (() => {
          const validEps = resolveScopedEpistemicFacts(state, snapshotScope);
          if (!validEps.length) return {};
          const povMode = explicitSnapshotPov ? 'character' : 'omniscient';
          const map = {};
          const personCards = (factsData.cards || []).filter(c => c && c.kind === 'person');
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
          // Also index any named knower not yet turned into a person card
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
        })(),
        sceneFrame: {
          location: sceneFrame.location || '',
          locationPath: sceneFrame.locationPath || '',
          presentNames: sceneFrame.presentNames || [],
        },
        kinds: factKinds.map(k => ({ id: k, label: factKindLabels[k], fields: factFields[k], hints: factFieldHints[k] })),
        cards: (factsData.cards || []).map(card => ({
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
        })),
        conflicts: Array.isArray(factsData.conflicts)
          ? factsData.conflicts.filter(item => item?.status === 'open')
          : factsController.openConflicts(state),
        history: [...(factsData.history || [])].reverse().slice(0, 30),
        canUndo: (factsData.history || []).some(item => !item.undone && item.trigger !== 'user'),
        legacy: factsController.legacySummary(state),
      },
      vector: {
        enabled: !!vector.enabled,
        autoIndex: vector.autoIndex !== false,
        autoRecall: vector.autoRecall !== false,
        embeddingProvider: vector.embeddingProvider || 'local',
        effectiveProvider: vector.embeddingProvider === 'phone'
          ? (phoneEmbedBridge.isReady() ? 'phone' : 'local')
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
        hierarchyStats: vectorMemoryService.getHierarchyStats(state),
        topK: vector.topK ?? defaultVectorMemory.topK,
        maxInjectChars: vector.maxInjectChars ?? defaultVectorMemory.maxInjectChars,
        minScore: vector.minScore ?? defaultVectorMemory.minScore,
        keywordTriggers: vector.keywordTriggers || '',
        dirty: !!vector.dirty,
        dirtyReason: vector.dirtyReason || '',
        indexing: vectorMemoryService.isVectorIndexing(),
        progress: vectorMemoryService.getVectorIndexProgress(),
        indexedCount: (vector.records || []).length || Number(vector.localSidecar?.count || vector.sidecar?.count || 0),
        sourceCount: vectorSources.length,
        lastIndexAt: vector.lastIndexAt || '',
        lastIndexError: vector.lastIndexError || '',
        ...(() => {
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
              ? (injectionService.getLastInjectedVectorHits(state) ?? vector.lastHits ?? vector.lastRecallHits)
              : (vector.lastHits || vector.lastRecallHits)) || []);
          return {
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
            lastRecallHits: vectorMemoryService.formatRecallHits(state, rawHits).map(hit => ({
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
        })(),
      },
      settings: {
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
      },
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

  async function savePreset({ id = '', name = '', asGlobal = true, styleOnly = false, prompts = null } = {}) {
    const state = requireActive();
    ensureGlobalSettings();
    const cleanName = String(name || '').trim();
    const nowIso = new Date().toISOString();
    if (styleOnly) {
      const styleList = extensionSettingsProxy[STORY_STORAGE_KEY].areaPresets[areaPresetScopes.PROMPTS] || [];
      if (id && isBuiltInPresetId(id)) throw new Error('内置风格不可覆盖，请另存为新风格');
      const source = prompts && typeof prompts === 'object' ? prompts : {};
      const nextPrompts = {
        story: String(source.story ?? state.generationPrompts?.story ?? defaultStoryGenerationPrompt),
        missing: String(source.missing ?? state.generationPrompts?.missing ?? defaultMissingSummaryPrompt),
        stage: String(source.stage ?? state.generationPrompts?.stage ?? defaultStageGenerationPrompt),
        epic: String(source.epic ?? state.generationPrompts?.epic ?? defaultEpicGenerationPrompt),
        facts: String(source.facts ?? state.generationPrompts?.facts ?? defaultFactsPrompt),
        summaryLength: String(source.summaryLength || state.generationPrompts?.summaryLength || 'balanced'),
      };
      const existing = id ? styleList.find(item => item.id === id) : null;
      let saved;
      if (existing) {
        Object.assign(existing, {
          name: cleanName || existing.name || '未命名风格',
          prompts: nextPrompts,
          updatedAt: nowIso,
        });
        saved = existing;
      } else {
        if (!cleanName) throw new Error('请给新风格起一个名字');
        saved = {
          id: makeAreaPresetId(areaPresetScopes.PROMPTS, cleanName),
          name: cleanName,
          prompts: nextPrompts,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        styleList.push(saved);
      }
      extensionSettingsProxy[STORY_STORAGE_KEY].areaPresets[areaPresetScopes.PROMPTS] = styleList;
      setSelectedAreaPresetId(areaPresetScopes.PROMPTS, saved.id);
      saveGlobalSettings();
      emitStory({ scope: RENDER_SCOPES.SETTINGS });
      return snapshot();
    }
    const presets = extensionSettingsProxy[STORY_STORAGE_KEY].promptPresets || [];
    const payload = getConfigPayloadFromState(state);
    const existing = id ? presets.find(item => item.id === id) : null;
    if (existing && isBuiltInPresetId(existing.id)) {
      throw new Error('内置预设不能直接覆盖，请点「存为新预设」另存一份。');
    }
    let saved;
    if (existing) {
      const prevId = existing.id;
      const prevCreatedAt = existing.createdAt || nowIso;
      Object.assign(existing, payload, {
        id: prevId,
        name: cleanName || existing.name || '未命名预设',
        createdAt: prevCreatedAt,
        updatedAt: nowIso,
      });
      saved = existing;
    } else {
      if (!cleanName) throw new Error('请给新预设起一个名字');
      saved = {
        ...payload,
        id: makePresetId(cleanName),
        name: cleanName,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      presets.push(saved);
    }
    extensionSettingsProxy[STORY_STORAGE_KEY].promptPresets = presets;
    setSelectedPromptPresetId(saved.id);
    if (asGlobal) {
      const active = setActiveGlobalConfig(saved);
      markActiveConfigApplied(state, active);
    }
    saveGlobalSettings();
    saveState({ skipHostSave: true });
    await saveChatConditional();
    emitStory({ scope: RENDER_SCOPES.SETTINGS });
    return snapshot();
  }

  async function applyPreset({ id, asGlobal = true, styleOnly = false } = {}) {
    const state = requireActive();
    ensureGlobalSettings();
    const presets = getPromptPresets() || [];
    const stylePresets = getAreaPresets(areaPresetScopes.PROMPTS) || [];
    const customStyle = stylePresets.find(item => item.id === id);
    const preset = customStyle || presets.find(item => item.id === id);
    if (!preset) throw new Error('找不到这套配置预设');
    const style = Boolean(customStyle) || styleOnly || isBuiltInPresetId(id);
    if (style) {
      const prompts = { ...(preset.prompts || preset.generationPrompts || {}) };
      for (const [key, field] of Object.entries({ story: 'story', missing: 'missing', stage: 'stage', epic: 'epic', facts: 'factsPrompt', summaryLength: 'summaryLength' })) {
        if (preset[field]) prompts[key] = preset[field];
      }
      state.generationPrompts = { ...state.generationPrompts, ...prompts };
      setSelectedAreaPresetId(areaPresetScopes.PROMPTS, preset.id);
    } else {
      applySharedConfigToState(preset, { state, skipScan: true });
      setSelectedPromptPresetId(preset.id);
    }
    if (asGlobal && style) persistSharedConfigurationFromState(state);
    else if (asGlobal) markActiveConfigApplied(state, setActiveGlobalConfig(preset));
    saveGlobalSettings();
    scanBakemonoBlocks({ persist: false, render: false });
    syncInlineGenerationPrompts();
    syncInjection();
    saveState({ skipHostSave: true });
    await saveChatConditional();
    emitStory({ scope: RENDER_SCOPES.ALL });
    return snapshot();
  }

  async function deletePreset(id) {
    requireActive();
    ensureGlobalSettings();
    if (!id || isBuiltInPresetId(id)) throw new Error('内置预设不能删除');
    const styleList = extensionSettingsProxy[STORY_STORAGE_KEY].areaPresets[areaPresetScopes.PROMPTS] || [];
    const nextStyles = styleList.filter(item => item.id !== id);
    if (nextStyles.length !== styleList.length) {
      extensionSettingsProxy[STORY_STORAGE_KEY].areaPresets[areaPresetScopes.PROMPTS] = nextStyles;
      if (getSelectedAreaPresetId(areaPresetScopes.PROMPTS) === id) {
        setSelectedAreaPresetId(areaPresetScopes.PROMPTS, defaultGenericPromptPreset.id);
      }
      saveGlobalSettings();
      emitStory({ scope: RENDER_SCOPES.SETTINGS });
      return snapshot();
    }
    const presets = extensionSettingsProxy[STORY_STORAGE_KEY].promptPresets || [];
    const next = presets.filter(item => item.id !== id);
    if (next.length === presets.length) throw new Error('找不到要删除的预设');
    extensionSettingsProxy[STORY_STORAGE_KEY].promptPresets = next;
    if (getSelectedPromptPresetId() === id) {
      setSelectedPromptPresetId(next[0]?.id || defaultPromptPreset.id);
    }
    saveGlobalSettings();
    emitStory({ scope: RENDER_SCOPES.SETTINGS });
    return snapshot();
  }

  async function applyMode(mode) {
    const state = requireActive();
    applyModeToState(state, mode);
    scanBakemonoBlocks({ persist: false, render: false });
    syncInjection();
    saveState({ skipHostSave: true });
    persistSharedConfigurationFromState(state);
    await saveChatConditional();
    emitStory({ scope: RENDER_SCOPES.ALL });
    return snapshot();
  }

  async function disableForChat() {
    const meta = getChatMetadata();
    clearPostReplySettle();
    if (meta?.[STORY_STORAGE_KEY]) {
      meta[STORY_STORAGE_KEY].disabledByUser = true;
      cancelAutoHideRecent?.();
      cancelInlineCapture?.();
      cancelVectorTimers?.();
      cancelVectorRecall();
      clearAllStoryPrompts();
      await saveChatConditional();
    }
    emitStory({ scope: RENDER_SCOPES.ALL, activated: false });
    return snapshot();
  }

  async function saveSettings(patch = {}) {
    if (patch.autoActivateNewChats !== undefined) {
      setAutoActivatePreference(Boolean(patch.autoActivateNewChats), patch.autoActivateMode);
    }
    const patchKeys = Object.keys(patch).filter(k => k !== 'autoActivateNewChats' && k !== 'autoActivateMode');
    if (!patchKeys.length && !isActivated()) {
      emitStory({ scope: RENDER_SCOPES.SETTINGS });
      return snapshot();
    }
    const state = requireActive();
    let rescan = false;
    let vectorDirty = false;
    if (Object.values(outputModes).includes(patch.outputMode)) state.outputMode = patch.outputMode;
    if (patch.workflowMode) { state.workflowMode = patch.workflowMode; rescan = true; }
    if (patch.memoryStrategy) { state.memoryStrategy = patch.memoryStrategy; rescan = true; }
    if (patch.stageSourceMode && Object.values(stageSourceModes).includes(patch.stageSourceMode)) { state.stageSourceMode = patch.stageSourceMode; rescan = true; }
    if (patch.scanRules && typeof patch.scanRules === 'object') {
      const before = state.scanRules;
      state.scanRules = { ...before, ...patch.scanRules };
      vectorDirty = before.includeTags !== state.scanRules.includeTags
        || before.excludeTags !== state.scanRules.excludeTags
        || (before.includeHidden !== false) !== (state.scanRules.includeHidden !== false);
      rescan = true;
    }
    if (patch.turnSummary && typeof patch.turnSummary === 'object') {
      const nextTurn = { ...state.turnSummary, ...patch.turnSummary };
      if ('enabled' in patch.turnSummary && !('auto' in patch.turnSummary)) {
        nextTurn.auto = Boolean(patch.turnSummary.enabled);
      }
      if ('triggerTiming' in patch.turnSummary) {
        nextTurn.triggerTiming = normalizeTurnSummaryTriggerTiming(patch.turnSummary.triggerTiming);
      }
      if ('retryCount' in patch.turnSummary) {
        const rawRetry = Number(patch.turnSummary.retryCount);
        nextTurn.retryCount = Number.isFinite(rawRetry) ? Math.max(0, Math.min(3, Math.round(rawRetry))) : 2;
      }
      if ('autoHealGaps' in patch.turnSummary) {
        nextTurn.autoHealGaps = patch.turnSummary.autoHealGaps !== false;
      }
      if (nextTurn.enabled && !state.turnSummary?.enabled && !('saveMode' in patch.turnSummary)) nextTurn.saveMode = 'commit';
      delete nextTurn.mode;
      state.turnSummary = nextTurn;
    }
    if (patch.inlineGeneration && typeof patch.inlineGeneration === 'object') {
      state.inlineGeneration = { ...state.inlineGeneration, ...patch.inlineGeneration };
    }
    if (patch.automation && typeof patch.automation === 'object') {
      const { customApi, ...rest } = patch.automation;
      const nextAuto = { ...state.automation, ...rest };
      if ('enabled' in rest || 'autoSummary' in rest) {
        const on = Boolean('enabled' in rest ? rest.enabled : rest.autoSummary);
        nextAuto.enabled = on;
        nextAuto.autoSummary = on;
      }
      if ('mode' in rest && ['remind', 'draft', 'commit', 'commit_hide'].includes(rest.mode)) {
        nextAuto.mode = rest.mode;
        nextAuto.autoCommit = rest.mode === 'commit_hide' || rest.mode === 'commit';
        if (!('hideOnCommit' in rest)) {
          if (rest.mode === 'commit_hide') nextAuto.hideOnCommit = true;
          else if (rest.mode === 'commit') nextAuto.hideOnCommit = false;
        }
      } else if ('autoCommit' in rest) {
        nextAuto.autoCommit = !!rest.autoCommit;
        nextAuto.mode = rest.autoCommit ? (nextAuto.hideOnCommit === false ? 'commit' : 'commit_hide') : (['commit_hide', 'commit'].includes(nextAuto.mode) ? 'draft' : (nextAuto.mode || 'draft'));
      }
      if ('hideOnCommit' in rest) {
        nextAuto.hideOnCommit = Boolean(rest.hideOnCommit);
      }
      if ('autoHidePreserveRecent' in rest) {
        nextAuto.autoHidePreserveRecent = Math.max(2, Math.min(200, Math.round(Number(rest.autoHidePreserveRecent) || 2)));
      }
      if ('epicEnabled' in rest) {
        nextAuto.epicEnabled = rest.epicEnabled !== false;
      }
      if ('epicAfterStages' in rest) {
        nextAuto.epicAfterStages = Math.max(2, Math.min(50, Math.round(Number(rest.epicAfterStages) || defaultAutomation.epicAfterStages)));
      }
      state.automation = nextAuto;
      if (customApi && typeof customApi === 'object') {
        const nextCustom = { ...state.automation.customApi, ...customApi };
        if (customApi.apiKey === undefined) {
          nextCustom.apiKey = normalizeCustomApiBaseUrl(nextCustom.baseUrl || '') === normalizeCustomApiBaseUrl(state.automation.customApi?.baseUrl || '')
            ? (state.automation.customApi?.apiKey || '')
            : '';
        }
        state.automation.customApi = nextCustom;
        if (nextCustom.baseUrl && nextCustom.model) rememberRecentModel(nextCustom.baseUrl, nextCustom.model, 'chat');
      }
    }
    if (patch.injection && typeof patch.injection === 'object') {
      const nextInj = { ...state.injection, ...patch.injection };
      if (patch.injection.stageOnDemand === undefined && state.injection?.stageOnDemand !== undefined) {
        nextInj.stageOnDemand = state.injection.stageOnDemand;
      }
      if ('depth' in patch.injection) {
        nextInj.depth = normalizeInjectionDepth(patch.injection.depth, defaultState.injection.depth);
      }
      state.injection = nextInj;
      vectorDirty = true;
    }
    if (patch.sendTrim && typeof patch.sendTrim === 'object') {
      state.sendTrim = { ...state.sendTrim, ...patch.sendTrim };
    }
    if (patch.autoHideRecent && typeof patch.autoHideRecent === 'object') {
      const previous = state.autoHideRecent;
      state.autoHideRecent = { ...previous, enabled: patch.autoHideRecent.enabled ?? previous.enabled,
        preserveRecent: Math.max(2, Math.min(200, Math.round(Number(patch.autoHideRecent.preserveRecent ?? previous.preserveRecent) || 2))) };
      if (!state.autoHideRecent.enabled) cancelAutoHideRecent();
      else if (!previous.enabled || previous.preserveRecent !== state.autoHideRecent.preserveRecent) scheduleAutoHideRecent('settings');
    }
    if (patch.generationPrompts && typeof patch.generationPrompts === 'object') {
      const nextPrompts = { ...state.generationPrompts, ...patch.generationPrompts };
      if (nextPrompts.summaryLength === 'standard') nextPrompts.summaryLength = 'balanced';
      state.generationPrompts = nextPrompts;
    }
    if (patch.facts && typeof patch.facts === 'object') {
      factsController.updateSettings(patch.facts);
    }
    if (patch.vector && typeof patch.vector === 'object') {
      const { customApi, queryCustomApi, rerankCustomApi, ...rest } = patch.vector;
      if (typeof rest.rerankEnabled === 'boolean') {
        rest.rerankMode = rest.rerankEnabled ? 'api' : 'hybrid';
      }
      const hasExplicitTier = Object.hasOwn(rest, 'maxSummaryRecall') || Object.hasOwn(rest, 'fullRecallCount');
      if (hasExplicitTier) {
        rest.explicitTierLimits = rest.maxSummaryRecall != null || rest.fullRecallCount != null;
      } else if (Object.hasOwn(rest, 'topK')) {
        // Updating Top-K from preferences unlocks legacy hidden tier caps so Top-K controls recall ceiling.
        rest.maxSummaryRecall = null;
        rest.fullRecallCount = null;
        rest.explicitTierLimits = false;
      }
      if (typeof rest.smartEnhanceEnabled === 'boolean') {
        const on = rest.smartEnhanceEnabled;
        for (const key of SMART_ENHANCE_FLAG_KEYS) {
          if (!Object.hasOwn(rest, key)) rest[key] = on;
        }
        delete rest.smartEnhanceEnabled;
        rest.smartEnhanceVersion = SMART_ENHANCE_MIGRATION_VERSION;
      }
      if (SMART_ENHANCE_FLAG_KEYS.some(key => Object.hasOwn(rest, key))) {
        rest.smartEnhanceVersion = SMART_ENHANCE_MIGRATION_VERSION;
      }
      state.vectorMemory = { ...state.vectorMemory, ...rest };
      if (customApi && typeof customApi === 'object') {
        const next = { ...state.vectorMemory.customApi, ...customApi };
        if (customApi.limits !== undefined) next.limits = normalizeEmbedLimits(customApi.limits);
        if (customApi.apiKey === undefined) {
          next.apiKey = normalizeCustomApiBaseUrl(next.baseUrl || '') === normalizeCustomApiBaseUrl(state.vectorMemory.customApi?.baseUrl || '')
            ? (state.vectorMemory.customApi?.apiKey || '')
            : '';
        }
        state.vectorMemory.customApi = next;
        if (next.baseUrl && next.model) rememberRecentModel(next.baseUrl, next.model, 'embedding');
      }
      if (queryCustomApi && typeof queryCustomApi === 'object') {
        const next = { ...state.vectorMemory.queryCustomApi, ...queryCustomApi };
        if (queryCustomApi.apiKey === undefined) {
          next.apiKey = normalizeCustomApiBaseUrl(next.baseUrl || '') === normalizeCustomApiBaseUrl(state.vectorMemory.queryCustomApi?.baseUrl || '')
            ? (state.vectorMemory.queryCustomApi?.apiKey || '')
            : '';
        }
        state.vectorMemory.queryCustomApi = next;
        const qUrl = next.baseUrl || state.vectorMemory.customApi?.baseUrl || phoneEmbedBridge.endpoint?.().baseUrl || '';
        if (qUrl && next.model) rememberRecentModel(qUrl, next.model, 'chat');
      }
      if (rerankCustomApi && typeof rerankCustomApi === 'object') {
        const next = { ...state.vectorMemory.rerankCustomApi, ...rerankCustomApi };
        if (rerankCustomApi.apiKey === undefined) {
          next.apiKey = normalizeCustomApiBaseUrl(next.baseUrl || '') === normalizeCustomApiBaseUrl(state.vectorMemory.rerankCustomApi?.baseUrl || '')
            ? (state.vectorMemory.rerankCustomApi?.apiKey || '')
            : '';
        }
        state.vectorMemory.rerankCustomApi = next;
        const rUrl = next.baseUrl || state.vectorMemory.customApi?.baseUrl || phoneEmbedBridge.endpoint?.().baseUrl || '';
        if (rUrl && next.model) rememberRecentModel(rUrl, next.model, 'rerank');
      }
      vectorDirty = true;
    }
    if (rescan) scanBakemonoBlocks({ persist: false, render: false });
    if (vectorDirty || rescan) {
      cancelVectorRecall();
      invalidateRecallCache(state);
    }
    if (vectorDirty && state.vectorMemory?.enabled) markVectorIndexDirty('设置已变更', state);
    else if (vectorDirty) vectorMemoryService.scheduleSidecarSave(state);
    syncInlineGenerationPrompts();
    syncInjection();
    saveState({ skipHostSave: true });
    persistSharedConfigurationFromState(state);
    await saveChatConditional();
    emitStory({ scope: RENDER_SCOPES.ALL });
    return snapshot();
  }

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
    if (action === 'applyAll') {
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
          await commitDraft(draft.id, null, { callerReportsFailure: true });
        }
        state = summaryReviewState(owner);
        const afterDrafts = Array.isArray(state.drafts) ? state.drafts : [];
        const remainingFromBatch = afterDrafts.filter(d => beforeIds.has(d.id));
        const committedCount = Math.max(0, beforeCount - remainingFromBatch.length);
        reviewResult = {
          ok: remainingFromBatch.length === 0 && committedCount > 0,
          partial: committedCount > 0 && remainingFromBatch.length > 0,
          action: 'applyAll',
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
    factsController.deleteCard(id);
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
    const scopedFacts = scope.buildScopedFactsState(factsController.facts(state));
    const explicitPov = resolveExplicitPerspective(state);
    const visibleFacts = explicitPov ? filterFactsForPerspective(scopedFacts, explicitPov) : scopedFacts;

    // Optional direct floor lookup (`#42` or `第42楼`)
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

    // Bound visible prose floor scan to keep 10k+ floor chats instantaneous (< 25 ms)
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
    emitStory({ scope: RENDER_SCOPES.SUMMARY });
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
      emitStory({ scope: RENDER_SCOPES.SUMMARY });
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
    emitStory({ scope: RENDER_SCOPES.SUMMARY });
    return { motifId: cleanMotif, snapshot: snapshot() };
  }

  /**
   * On-demand read-only grounded story dossier for a single Archive card.
   * Zero API calls; strictly respects rollback/branch scope and explicit POV.
   */
  function getCardDossier(cardId = '') {
    const state = ensureState();
    if (!state || !isActivated()) return null;
    const chatList = getChat() || [];
    const scope = buildSourceValidityScope({
      state,
      chat: chatList,
      chatIdentity: getChatIdentity(),
    });
    const scopedFacts = scope.buildScopedFactsState(factsController.facts(state));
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
      { key: 'memory', label: '阶段/多次总结', text: sources.memory || '' },
      { key: 'summary', label: '近期剧情摘要', text: sources.summary || '' },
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

  function preserveImportedEndpoint(incomingApi, existingApi) {
    if (!incomingApi || typeof incomingApi !== 'object') return incomingApi;
    const next = clone(incomingApi);
    const rawKey = typeof next.apiKey === 'string' ? next.apiKey.trim() : '';
    const isRedacted = !rawKey || rawKey === '[已隐藏]' || rawKey === '[REDACTED]' || rawKey === '[REDACTED_CREDENTIAL]';
    if (isRedacted) {
      delete next.apiKey;
      const incomingUrl = String(next.baseUrl || '').trim();
      const existingUrl = String(existingApi?.baseUrl || '').trim();
      const existingKey = String(existingApi?.apiKey || '').trim();
      if (!incomingUrl && existingUrl && existingKey) {
        next.baseUrl = existingUrl;
        if (!String(next.model || '').trim() && String(existingApi?.model || '').trim()) {
          next.model = existingApi.model;
        }
      }
    }
    return next;
  }

  function exportConfig(options = {}) {
    const state = requireActive();
    const payload = getConfigPayloadFromState(state);
    const out = options?.includeSecrets === true ? payload : stripStoryConfigSecrets(payload);
    return JSON.stringify(out, null, 2);
  }

  async function importConfig(jsonText) {
    const state = requireActive();
    let parsed;
    try {
      parsed = typeof jsonText === 'string' ? JSON.parse(jsonText) : clone(jsonText);
    } catch {
      throw new Error('配置内容不是有效的 JSON 格式');
    }
    if (!parsed || typeof parsed !== 'object') throw new Error('配置格式不正确');
    const patch = {};
    for (const key of ['stageSourceMode', 'outputMode', 'workflowMode', 'memoryStrategy', 'scanRules', 'turnSummary', 'inlineGeneration', 'automation', 'injection', 'sendTrim', 'autoHideRecent', 'generationPrompts']) {
      if (parsed[key] !== undefined) patch[key] = clone(parsed[key]);
    }
    if (patch.automation?.customApi && typeof patch.automation.customApi === 'object') {
      patch.automation = {
        ...patch.automation,
        customApi: preserveImportedEndpoint(patch.automation.customApi, state.automation?.customApi),
      };
    }
    const flatPrompts = {};
    for (const [srcKey, dstKey] of [['story', 'story'], ['missing', 'missing'], ['stage', 'stage'], ['epic', 'epic'], ['factsPrompt', 'facts'], ['summaryLength', 'summaryLength']]) {
      if (typeof parsed[srcKey] === 'string' && parsed[srcKey].trim()) flatPrompts[dstKey] = parsed[srcKey];
    }
    if (Object.keys(flatPrompts).length) {
      patch.generationPrompts = { ...(patch.generationPrompts || {}), ...flatPrompts };
    }
    if (parsed.factsSettings) patch.facts = clone(parsed.factsSettings);
    else if (parsed.facts?.settings) patch.facts = clone(parsed.facts.settings);
    else if (parsed.facts && typeof parsed.facts === 'object' && !Array.isArray(parsed.facts.cards)) patch.facts = clone(parsed.facts);
    if (parsed.vectorMemory && typeof parsed.vectorMemory === 'object') {
      const nextVec = clone(parsed.vectorMemory);
      migrateLegacySmartEnhanceDefaults(nextVec);
      if (nextVec.customApi && typeof nextVec.customApi === 'object') {
        nextVec.customApi = preserveImportedEndpoint(nextVec.customApi, state.vectorMemory?.customApi);
      }
      if (nextVec.queryCustomApi && typeof nextVec.queryCustomApi === 'object') {
        nextVec.queryCustomApi = preserveImportedEndpoint(nextVec.queryCustomApi, state.vectorMemory?.queryCustomApi);
      }
      if (nextVec.rerankCustomApi && typeof nextVec.rerankCustomApi === 'object') {
        nextVec.rerankCustomApi = preserveImportedEndpoint(nextVec.rerankCustomApi, state.vectorMemory?.rerankCustomApi);
      }
      patch.vector = nextVec;
    }
    return await saveSettings(patch);
  }

  /**
   * 打包当前聊天的记忆快照，供「本卡开新窗」与「跨卡记忆胶囊」共用。
   */
  function normalizeCarryCutoffFloor(maxFloor, chatLen) {
    if (maxFloor === null || maxFloor === undefined || maxFloor === '') return null;
    const n = Number(maxFloor);
    if (!Number.isFinite(n) || n < 0) return null;
    if (!chatLen || chatLen <= 0) return Math.floor(n);
    return Math.min(chatLen - 1, Math.floor(n));
  }

  function summaryWithinCutoff(item, cutoffFloor) {
    if (cutoffFloor === null || !item || typeof item !== 'object') return true;
    const rawIds = getFiniteMessageIds(item.sourceMessageIds || (Number.isInteger(item.messageId) ? [item.messageId] : []));
    const hasEnd = Number.isInteger(Number(item.sourceEnd)) && Number(item.sourceEnd) > 0;
    const hasStart = Number.isInteger(Number(item.sourceStart)) && Number(item.sourceStart) > 0;
    if (!rawIds.length && !hasEnd && !hasStart) {
      return Boolean(item.carriedOver || item.externalImport || item.metadata?.carriedOver || item.metadata?.externalImport);
    }
    const maxFromIds = rawIds.length ? Math.max(...rawIds) : -1;
    const end = Math.max(maxFromIds, hasEnd ? Number(item.sourceEnd) : -1, hasStart ? Number(item.sourceStart) : -1);
    return end >= 0 && end <= cutoffFloor;
  }

  function pruneCarriedFactsAfterFloor(rawFacts, cutoffFloor) {
    if (!rawFacts || typeof rawFacts !== 'object' || cutoffFloor === null) return rawFacts;
    const f = clone(rawFacts);
    const within = fl => !Number.isInteger(fl) || fl <= cutoffFloor;
    const keepEvidence = (ev, locked = false) => {
      if (!ev || typeof ev !== 'object') return null;
      if (locked) return ev;
      if (Number.isInteger(ev.floor) && ev.floor > cutoffFloor) return null;
      const next = { ...ev };
      if (Array.isArray(ev.sources)) {
        next.sources = ev.sources.filter(s => s && within(s.floor));
        if (ev.sources.length && !next.sources.length && !Number.isInteger(ev.floor)) return null;
      }
      if (Array.isArray(ev.segments)) {
        next.segments = ev.segments
          .filter(seg => seg && (seg.userLocked || within(seg.floor)))
          .map(seg => Array.isArray(seg.sources)
            ? { ...seg, sources: seg.sources.filter(s => s && (seg.userLocked || within(s.floor))) }
            : seg);
        if (ev.segments.length && !next.segments.length) return null;
        const lastSeg = [...next.segments].reverse().find(seg => seg?.quote);
        if (lastSeg?.quote) next.quote = lastSeg.quote;
      }
      return next;
    };
    if (f.reflection && typeof f.reflection === 'object' && f.reflection.evidence && typeof f.reflection.evidence === 'object') {
      const nextRef = {};
      for (const [k, ev] of Object.entries(f.reflection.evidence)) {
        const kept = keepEvidence(ev, false);
        if (kept) nextRef[k] = kept;
      }
      if (Object.keys(nextRef).length) f.reflection.evidence = nextRef;
      else delete f.reflection.evidence;
    }
    if (Array.isArray(f.history)) {
      f.history = f.history.filter(item => item && within(item.floor));
    }
    if (Array.isArray(f.conflicts)) {
      f.conflicts = f.conflicts.filter(item => item && within(item.floor));
    }
    f.cards = (f.cards || []).map(card => {
      if (!card || typeof card !== 'object') return null;
      const origFloors = Array.isArray(card.floors) ? card.floors.filter(Number.isInteger) : [];
      const keptFloors = origFloors.filter(within);
      if (origFloors.length > 0 && keptFloors.length === 0 && !card.carriedOver && card.source !== 'user') return null;
      const userFieldSet = new Set(Array.isArray(card.userFields) ? card.userFields : []);
      const timeline = (Array.isArray(card.timeline) ? card.timeline : [])
        .filter(t => t && within(t.floor))
        .map(t => Array.isArray(t.floors) ? { ...t, floors: t.floors.filter(within) } : t);
      const nextFields = { ...(card.fields || {}) };
      const nextAsOf = {};
      for (const [k, fl] of Object.entries(card.asOf || {})) {
        if (Number.isInteger(fl) && fl > cutoffFloor) {
          if (!userFieldSet.has(k)) {
            const prev = [...timeline].reverse().find(t => t.field === k && String(t.to || '').trim());
            if (prev) nextFields[k] = String(prev.to).trim();
            else delete nextFields[k];
          }
        } else {
          nextAsOf[k] = fl;
        }
      }
      const nextEv = {};
      for (const [k, ev] of Object.entries(card.fieldEvidence || {})) {
        const kept = keepEvidence(ev, userFieldSet.has(k));
        if (kept) nextEv[k] = kept;
      }
      const filterMs = list => (Array.isArray(list) ? list : [])
        .filter(ms => ms && within(ms.floor))
        .map(ms => keepEvidence(ms, ms.userLocked === true) || ms)
        .filter(Boolean);
      return {
        ...card,
        fields: nextFields,
        floors: keptFloors,
        causalFloors: (Array.isArray(card.causalFloors) ? card.causalFloors : []).filter(within),
        asOf: nextAsOf,
        timeline,
        ...(card.fieldEvidence ? { fieldEvidence: nextEv } : {}),
        ...(Array.isArray(card.milestones) ? { milestones: filterMs(card.milestones) } : {}),
        ...(Array.isArray(card.milestoneArchive) ? { milestoneArchive: filterMs(card.milestoneArchive) } : {}),
      };
    }).filter(Boolean);
    return f;
  }

  function pruneCarriedJournalAfterFloor(journal, cutoffFloor) {
    if (!journal || typeof journal !== 'object' || cutoffFloor === null) return journal;
    const within = e => {
      if (!e || typeof e !== 'object') return false;
      const fl = Number.isInteger(e.floor) ? e.floor : (Number.isInteger(e.sourceFloor) ? e.sourceFloor : null);
      return fl === null || fl <= cutoffFloor;
    };
    return {
      ...journal,
      items: Array.isArray(journal.items) ? journal.items.filter(within) : journal.items,
      quests: Array.isArray(journal.quests) ? journal.quests.filter(within) : journal.quests,
      places: Array.isArray(journal.places) ? journal.places.filter(within) : journal.places,
    };
  }

  async function prepareCarryOverSource({
    includeFacts = true,
    includeSummaries = true,
    includeJournal = true,
    keepRecentMessages = 0,
    uncoveredMode = 'carry',
    maxFloor = null,
    sourceRangeLabel = '前情继承',
  } = {}) {
    const state = requireActive();
    const oldCtx = getCtx();
    const oldIdentity = getChatIdentity();
    const oldMeta = getChatMetadata();
    const oldChat = [...getChat()];
    const cutoffFloor = normalizeCarryCutoffFloor(maxFloor, oldChat.length);
    const effectiveRangeLabel = cutoffFloor !== null ? `${sourceRangeLabel}（截止第 ${cutoffFloor} 楼）` : sourceRangeLabel;
    const nowIso = new Date().toISOString();
    const isGroup = Boolean(oldCtx?.groupId !== undefined && oldCtx?.groupId !== null && oldCtx.groupId !== '');
    const sourceCardName = String(
      oldCtx?.name2
      || oldCtx?.characters?.[oldCtx?.characterId]?.name
      || (isGroup ? (oldCtx?.groups?.find?.(g => String(g?.id) === String(oldCtx.groupId))?.name || '群聊') : '')
      || ''
    ).trim();
    const sourceScope = resolveChatScope(oldCtx);

    // Always scan the current chat using the user's configured custom tags / rules so no custom summary blocks are missed.
    scanBakemonoBlocks({ persist: false, render: false });

    // Optional: consolidate uncovered recent summaries (including custom-tagged blocks) into stage summary before carrying over.
    // Never mutate the original chat when branching from an intermediate cutoffFloor.
    let stagedBeforeCarry = 0;
    const normalizedUncoveredMode = (cutoffFloor === null && uncoveredMode === 'stage') ? 'stage' : 'carry';
    if (includeSummaries && normalizedUncoveredMode === 'stage') {
      const uncoveredBefore = getUnsummarizedStoryBlocks({ includeCovered: false });
      if (uncoveredBefore.length > 0) {
        const prevDraftIds = new Set((state.drafts || []).map(d => d.id));
        const prevStageHashes = new Set((state.stageSummaries || []).map(s => s.hash));
        const perBatch = Math.max(10, Number(state.generationTargets?.stage?.count || 10));
        const targetConfig = {
          mode: 'all',
          batch: uncoveredBefore.length > perBatch,
          count: perBatch,
          includeCovered: false,
          validOnly: true,
        };
        if (targetConfig.batch) await generateStageBatchTasks({ targetConfig });
        else await generateStageDraft({ targetConfig });
        await waitQueueIdle();
        for (const draft of [...(state.drafts || [])]) {
          if (!prevDraftIds.has(draft.id) && draft.kind === blockTypes.STAGE) {
            await commitDraft(draft.id);
          }
        }
        const addedStages = (state.stageSummaries || []).filter(s => s?.hash && !prevStageHashes.has(s.hash));
        stagedBeforeCarry = addedStages.length;
        if (!stagedBeforeCarry) {
          throw new Error('阶段总结生成未完成，尚未开启新窗口（原聊天未受影响）。请检查文字模型配置后重试，或改选「一起原样带进新窗口」。');
        }
        saveState({ skipHostSave: true });
        await saveChatConditional();
      }
    }

    const configPayload = getConfigPayloadFromState(state);
    const rawCarriedFacts = includeFacts
      ? pruneCarriedFactsAfterFloor(clone(factsController.facts(state)), cutoffFloor)
      : null;
    const oldSourceChatId = String(oldIdentity || resolveChatId(oldCtx) || 'previous-chat').trim();
    const oldExcludeTags = state.scanRules?.excludeTags;
    // Lazily fingerprint only floors actually referenced by carried facts/evidence (O(referenced) instead of O(chat.length)).
    const oldFloorFp = new Map();
    const getOldFloorFp = fl => {
      if (!Number.isInteger(fl) || fl < 0 || fl >= oldChat.length) return null;
      if (oldFloorFp.has(fl)) return oldFloorFp.get(fl);
      const msg = oldChat[fl];
      if (!msg || typeof msg.mes !== 'string') {
        oldFloorFp.set(fl, null);
        return null;
      }
      const cleaned = cleanFloorEvidenceText(msg.mes, oldExcludeTags);
      const rawId = msg.swipe_id ?? msg.swipeId;
      let swipeKey = 'swipe:0';
      if (Number.isInteger(rawId) && rawId >= 0) swipeKey = `swipe:${rawId}`;
      else if (typeof rawId === 'string' && /^\d+$/.test(rawId.trim())) swipeKey = `swipe:${Number(rawId.trim())}`;
      else if (Array.isArray(msg.swipes) && msg.swipes.length) {
        const idx = msg.swipes.indexOf(msg.mes);
        if (idx >= 0) swipeKey = `swipe:${idx}`;
      }
      const fp = { textHash: getHash(cleaned), swipeKey };
      oldFloorFp.set(fl, fp);
      return fp;
    };
    const oldFloorStoryTime = new Map();
    const getOldFloorStoryTime = fl => {
      if (!Number.isInteger(fl) || fl < 0 || fl >= oldChat.length) return '';
      if (oldFloorStoryTime.has(fl)) return oldFloorStoryTime.get(fl);
      const t = resolveFloorStoryTime(state, fl, oldChat);
      oldFloorStoryTime.set(fl, t);
      return t;
    };

    const carriedSummaries = { story: [], stage: [], epic: [] };
    if (includeSummaries) {
      const makeCarried = (item, kind) => {
        const level = getSummaryLevel({ ...item, type: kind });
        const content = String(item.content || '').trim();
        if (!content) return null;
        const hash = getHash(`carry|${kind}|${level}|${item.hash || content}`);
        return {
          id: `carry-${hash}`,
          hash,
          type: kind,
          level,
          title: item.title || '',
          content,
          carriedOver: true,
          sourceMessageIds: [],
          sourceHashes: [],
          sourceStageHashes: [],
          sourceStart: 0,
          sourceEnd: 0,
          createdAt: item.createdAt || nowIso,
          updatedAt: nowIso,
          metadata: { ...(item.metadata || {}), carriedOver: true, level, sourceRange: effectiveRangeLabel },
        };
      };
      const allEpics = (getActiveEpicMemoryBlocks(state) || []).filter(item => summaryWithinCutoff(item, cutoffFloor));
      const keptEpicCoveredStages = new Set();
      for (const ep of allEpics) {
        for (const h of [...(ep.sourceStageHashes || []), ...(ep.sourceHashes || [])]) {
          if (h) keptEpicCoveredStages.add(h);
        }
      }
      const epics = allEpics.map(item => makeCarried(item, blockTypes.EPIC)).filter(Boolean);
      const stagesRaw = (getStageMemoryBlocks(state) || [])
        .filter(item => summaryWithinCutoff(item, cutoffFloor))
        .filter(item => !keptEpicCoveredStages.has(item.hash));
      const stages = stagesRaw.map(item => makeCarried(item, blockTypes.STAGE)).filter(Boolean);
      // Recompute covered story hashes strictly from kept epics/stages within cutoffFloor so a spanning
      // excluded stage (e.g. 300-360 at cutoffFloor=340) never hides its valid <=340 L0 summaries.
      const keptCoveredStoryHashes = new Set();
      for (const st of [...allEpics, ...stagesRaw]) {
        for (const h of st.sourceHashes || []) if (h) keptCoveredStoryHashes.add(h);
      }
      const allStoryCandidates = cutoffFloor !== null
        ? [
            ...(state.storySummaries || []),
            ...((state.blocks || []).filter(b => b && b.type === blockTypes.STORY)),
          ]
        : getUnsummarizedStoryBlocks({ includeCovered: false });
      const seenStory = new Set();
      const uncoveredStories = allStoryCandidates
        .filter(item => {
          const content = String(item?.content || '').trim();
          if (!content) return false;
          if (cutoffFloor !== null) {
            if (!summaryWithinCutoff(item, cutoffFloor)) return false;
            if (item.hash && keptCoveredStoryHashes.has(item.hash)) return false;
          }
          const key = item.hash || content;
          if (seenStory.has(key)) return false;
          seenStory.add(key);
          return true;
        })
        .slice(-60);
      const stories = uncoveredStories.map(item => makeCarried(item, blockTypes.STORY)).filter(Boolean);
      carriedSummaries.epic = epics;
      carriedSummaries.stage = stages;
      carriedSummaries.story = stories;
    }

    const eligibleChat = cutoffFloor !== null ? oldChat.slice(0, cutoffFloor + 1) : oldChat;
    const recentN = Math.max(0, Math.min(12, Math.round(Number(keepRecentMessages) || 0)));
    const tailEntries = recentN > 0
      ? eligibleChat
          .map((m, floorId) => ({ m, floorId }))
          .filter(({ m }) => m && !m.is_system && String(m.mes || '').trim())
          .slice(-recentN)
      : [];
    const tailFloorIdSet = new Set(tailEntries.map(e => e.floorId));
    // If tail messages carry inline summary tags in TAGGED mode (or were already consolidated into a stage summary),
    // avoid double-injecting the same floor summary in both carriedSummaries.story and the copied tail message text.
    if (includeSummaries && tailFloorIdSet.size > 0 && configPayload.memoryStrategy !== memoryStrategies.GENERIC) {
      carriedSummaries.story = carriedSummaries.story.filter(item => {
        const origin = normalizedUncoveredMode !== 'stage'
          ? getUnsummarizedStoryBlocks({ includeCovered: false }).find(b => item.hash === getHash(`carry|${blockTypes.STORY}|${item.level}|${b.hash || String(b.content || '').trim()}`))
          : null;
        if (!origin) return true;
        const fIds = getFiniteMessageIds(origin.sourceMessageIds || (Number.isInteger(origin.messageId) ? [origin.messageId] : []));
        return !(fIds.length > 0 && fIds.every(fid => tailFloorIdSet.has(fid) && origin.sourceKind === 'tag'));
      });
    }
    const summaryTagsForTailStrip = stagedBeforeCarry > 0
      ? unique([...parseList(state.scanRules?.includeTags || ''), 'bakemono'])
      : [];
    const tailMessages = tailEntries.map(({ m }) => {
      let mesText = stripEconomyBlocks(String(m.mes || ''), { stripUnclosed: true });
      if (summaryTagsForTailStrip.length && !m.is_user) {
        const stripped = stripConfiguredTags(mesText, summaryTagsForTailStrip).trim();
        if (stripped) mesText = stripped;
      }
      const cleanedSwipes = Array.isArray(m.swipes)
        ? m.swipes.map(sw => stripEconomyBlocks(String(sw || ''), { stripUnclosed: true }))
        : undefined;
      return {
        name: m.name,
        is_user: !!m.is_user,
        is_system: false,
        send_date: m.send_date || nowIso,
        mes: mesText,
        ...(cleanedSwipes ? { swipes: cleanedSwipes, swipe_id: Number.isInteger(m.swipe_id) ? m.swipe_id : 0 } : {}),
        extra: m.extra?.sttts_pics ? { sttts_pics: clone(m.extra.sttts_pics) } : {},
      };
    });

    const carriedJournal = includeJournal && oldMeta?.stIphonieJournal && typeof oldMeta.stIphonieJournal === 'object'
      ? pruneCarriedJournalAfterFloor({ ...clone(oldMeta.stIphonieJournal), extractedFloor: -1, updatedAt: Date.now() }, cutoffFloor)
      : null;

    const oldMvuSnap = readLiveMvuSnapshot(eligibleChat);
    const carriedEconomy = hasActiveEconomyState(state.economyLedger)
      ? buildCarriedEconomySnapshot(state.economyLedger, {
          asOfFloor: cutoffFloor !== null ? cutoffFloor : Infinity,
          liveChat: eligibleChat,
          chronicleSources: state.chronicle?.sources || null,
          mvuStatData: oldMvuSnap.statData,
          mvuParsedItems: oldMvuSnap.parsedItems,
          mvuAvailable: oldMvuSnap.available,
          sourceChatId: oldSourceChatId,
        })
      : null;

    return {
      oldCtx,
      oldIdentity,
      oldMeta,
      oldSourceChatId,
      sourceCardName,
      sourceScope,
      nowIso,
      stagedBeforeCarry,
      cutoffFloor,
      configPayload,
      rawCarriedFacts,
      getOldFloorFp,
      getOldFloorStoryTime,
      carriedSummaries,
      tailEntries,
      tailMessages,
      carriedJournal,
      carriedEconomy,
    };
  }

  function remapCarriedFactsPayload(rawCarriedFacts, {
    oldSourceChatId,
    getOldFloorFp,
    getOldFloorStoryTime = () => '',
    carriedFloorMap = new Map(),
    liveFpForNewFloor = () => null,
  } = {}) {
    if (!rawCarriedFacts || typeof rawCarriedFacts !== 'object') return null;
    const isEvidenceValidInOldChat = item => {
      if (!item || typeof item !== 'object') return false;
      if (item.stale === true) return false;
      if (!Number.isInteger(item.floor)) return true;
      const oldFp = typeof getOldFloorFp === 'function' ? getOldFloorFp(item.floor) : null;
      if (!oldFp) return false;
      if (item.textHash && oldFp.textHash !== item.textHash) return false;
      if (typeof item.swipeKey === 'string' && item.swipeKey && !sameSwipeVariant(item.swipeKey, oldFp.swipeKey)) {
        return false;
      }
      return true;
    };
    const remapEvidenceOrMilestone = item => {
      if (!item || typeof item !== 'object') return item;
      const next = { ...item };
      if (Number.isInteger(next.floor)) {
        const oldFloor = next.floor;
        if (!next.storyTime && typeof getOldFloorStoryTime === 'function') {
          const resolvedTime = getOldFloorStoryTime(oldFloor);
          if (resolvedTime) next.storyTime = resolvedTime;
        }
        const validBeforeCarry = isEvidenceValidInOldChat(item);
        if (carriedFloorMap.has(oldFloor)) {
          const mappedFloor = carriedFloorMap.get(oldFloor);
          const liveFp = liveFpForNewFloor(mappedFloor);
          if (validBeforeCarry) {
            next.floor = mappedFloor;
            delete next.sourceChatId;
            delete next.sourceFloor;
            delete next.stale;
            if (liveFp) {
              next.textHash = liveFp.textHash;
              next.swipeKey = liveFp.swipeKey;
            }
          } else {
            // Evidence was already stale/mismatched against the edited old floor:
            // never overwrite textHash/swipeKey with the edited floor's fingerprint,
            // so invalidated evidence & milestones stay stale instead of resurrecting as verified facts.
            next.stale = true;
            const wouldAccidentalMatch = Boolean(
              liveFp
              && next.textHash
              && liveFp.textHash === next.textHash
              && (!next.swipeKey || sameSwipeVariant(next.swipeKey, liveFp.swipeKey))
            );
            if (wouldAccidentalMatch) {
              next.sourceChatId = next.sourceChatId || oldSourceChatId;
              next.sourceFloor = Number.isInteger(next.sourceFloor) ? next.sourceFloor : oldFloor;
              next.floor = null;
            } else {
              next.floor = mappedFloor;
              delete next.sourceChatId;
              delete next.sourceFloor;
            }
          }
        } else {
          // Preserve origin chat + floor provenance without pointing to a nonexistent floor in the new chat,
          // so carried-over verified evidence & milestones stay valid and recallable instead of turning stale.
          next.sourceChatId = next.sourceChatId || oldSourceChatId;
          next.sourceFloor = Number.isInteger(next.sourceFloor) ? next.sourceFloor : oldFloor;
          next.floor = null;
          if (!validBeforeCarry) next.stale = true;
        }
      }
      return next;
    };
    const f = clone(rawCarriedFacts);
    f.lastIntegratedFloor = -1;
    f.integrated = {};
    f.history = [];
    f.conflicts = [];
    f.doneStages = [];
    f.deepDoneStages = [];
    f.lastRunAt = null;
    f.lastActivityAt = null;
    // Never compare old-chat reflection floor numbers against new-chat floor numbers:
    // remap only floors physically carried into the new chat, dropping unmapped old-chat floors.
    if (f.reflection && typeof f.reflection === 'object') {
      if (f.reflection.asOf && typeof f.reflection.asOf === 'object') {
        const nextRefAsOf = {};
        for (const [k, fl] of Object.entries(f.reflection.asOf)) {
          if (Number.isInteger(fl) && carriedFloorMap.has(fl)) nextRefAsOf[k] = carriedFloorMap.get(fl);
        }
        if (Object.keys(nextRefAsOf).length) f.reflection.asOf = nextRefAsOf;
        else delete f.reflection.asOf;
      }
      if (f.reflection.evidence && typeof f.reflection.evidence === 'object') {
        const nextRefEv = {};
        for (const [k, ev] of Object.entries(f.reflection.evidence)) {
          if (!ev || typeof ev !== 'object') continue;
          const nextEv = { ...ev };
          if (Array.isArray(ev.sources)) {
            nextEv.sources = ev.sources.map(remapEvidenceOrMilestone).filter(Boolean);
          }
          if (Array.isArray(ev.segments)) {
            nextEv.segments = ev.segments.map(seg => {
              if (!seg || typeof seg !== 'object') return seg;
              const nextSeg = { ...seg };
              if (Array.isArray(seg.sources)) {
                nextSeg.sources = seg.sources.map(remapEvidenceOrMilestone).filter(Boolean);
                if (nextSeg.sources.length && nextSeg.sources.every(s => s.stale)) nextSeg.stale = true;
                else delete nextSeg.stale;
              }
              return nextSeg;
            });
          }
          if (!nextEv.userLocked) {
            if (Array.isArray(nextEv.segments) && nextEv.segments.length) {
              if (nextEv.segments.every(s => s?.stale)) nextEv.stale = true;
              else delete nextEv.stale;
            } else if (Array.isArray(nextEv.sources) && nextEv.sources.length) {
              if (nextEv.sources.every(s => s?.stale)) nextEv.stale = true;
              else delete nextEv.stale;
            }
          }
          nextRefEv[k] = nextEv;
        }
        if (Object.keys(nextRefEv).length) f.reflection.evidence = nextRefEv;
        else delete f.reflection.evidence;
      }
    }
    const remapFieldEvidenceEntry = (ev, locked = false) => {
      if (!ev || typeof ev !== 'object') return ev;
      const nextEv = remapEvidenceOrMilestone(ev);
      if (Array.isArray(ev.sources) && ev.sources.length) {
        nextEv.sources = ev.sources.map(remapEvidenceOrMilestone).filter(Boolean);
        if (!locked && nextEv.sources.every(s => s?.stale === true)) nextEv.stale = true;
        else delete nextEv.stale;
      }
      if (Array.isArray(ev.segments) && ev.segments.length) {
        nextEv.segments = ev.segments.map(seg => {
          if (!seg || typeof seg !== 'object') return seg;
          const nextSeg = remapEvidenceOrMilestone(seg);
          if (Array.isArray(seg.sources) && seg.sources.length) {
            nextSeg.sources = seg.sources.map(remapEvidenceOrMilestone).filter(Boolean);
            if (!locked && !nextSeg.userLocked && nextSeg.sources.every(s => s?.stale === true)) nextSeg.stale = true;
            else delete nextSeg.stale;
          }
          if (locked || nextSeg.userLocked) delete nextSeg.stale;
          return nextSeg;
        });
        const allSegsStale = !locked && nextEv.segments.every(s => s?.stale === true && !s?.userLocked);
        const latestValidSeg = [...nextEv.segments].reverse().find(s => !(s?.stale === true && !s?.userLocked));
        if (latestValidSeg?.quote) nextEv.quote = latestValidSeg.quote;
        else if (allSegsStale) delete nextEv.quote;
        if (allSegsStale) nextEv.stale = true;
        else delete nextEv.stale;
      }
      return nextEv;
    };
    const remapMilestone = ms => {
      const nextMs = remapFieldEvidenceEntry(ms, false);
      if (nextMs && typeof nextMs === 'object') {
        if (nextMs.fromEvidence && typeof nextMs.fromEvidence === 'object') {
          nextMs.fromEvidence = remapFieldEvidenceEntry(nextMs.fromEvidence, nextMs.fromUserLocked === true);
        }
        const effBody = effectiveMilestoneText(nextMs);
        if (effBody) nextMs.text = effBody;
      }
      return nextMs;
    };
    f.cards = (f.cards || []).map(card => {
      const nextFloors = (card.floors || [])
        .filter(fl => carriedFloorMap.has(fl))
        .map(fl => carriedFloorMap.get(fl));
      const nextCausal = (card.causalFloors || [])
        .filter(fl => carriedFloorMap.has(fl))
        .map(fl => carriedFloorMap.get(fl));
      const nextAsOf = {};
      for (const [k, fl] of Object.entries(card.asOf || {})) {
        if (carriedFloorMap.has(fl)) nextAsOf[k] = carriedFloorMap.get(fl);
      }
      const userFieldSet = new Set(Array.isArray(card.userFields) ? card.userFields : []);
      const nextFieldEvidence = card.fieldEvidence && typeof card.fieldEvidence === 'object'
        ? Object.fromEntries(Object.entries(card.fieldEvidence).map(([k, ev]) => [k, remapFieldEvidenceEntry(ev, userFieldSet.has(k))]))
        : undefined;
      const nextMilestones = Array.isArray(card.milestones)
        ? card.milestones.map(remapMilestone)
        : undefined;
      const nextMilestoneArchive = Array.isArray(card.milestoneArchive)
        ? card.milestoneArchive.map(remapMilestone)
        : undefined;
      return {
        ...card,
        carriedOver: true,
        floors: nextFloors,
        asOf: nextAsOf,
        causalFloors: nextCausal,
        ...(nextFieldEvidence ? { fieldEvidence: nextFieldEvidence } : {}),
        ...(nextMilestones ? { milestones: nextMilestones } : {}),
        ...(nextMilestoneArchive ? { milestoneArchive: nextMilestoneArchive } : {}),
        timeline: (card.timeline || []).map(t => {
          const rawFloors = Array.isArray(t.floors) ? t.floors.filter(Number.isInteger) : [];
          const mappedFloors = [];
          const unmappedFloors = [];
          for (const fl of rawFloors) {
            if (carriedFloorMap.has(fl)) mappedFloors.push(carriedFloorMap.get(fl));
            else unmappedFloors.push(fl);
          }
          const hasLocalFloor = Number.isInteger(t.floor) && carriedFloorMap.has(t.floor);
          const mappedFloor = hasLocalFloor ? carriedFloorMap.get(t.floor) : null;
          const nextT = {
            ...t,
            floor: mappedFloor,
            past: true,
          };
          if (mappedFloors.length) {
            nextT.floors = [...new Set(mappedFloors)].sort((a, b) => a - b);
          } else {
            delete nextT.floors;
          }
          const prevSourceFloors = Array.isArray(t.sourceFloors) ? t.sourceFloors.filter(Number.isInteger) : [];
          const unmappedFloor = Number.isInteger(t.floor) && !hasLocalFloor ? t.floor : null;
          const mergedSourceFloors = [...new Set([...prevSourceFloors, ...unmappedFloors, ...(unmappedFloor != null ? [unmappedFloor] : [])])].sort((a, b) => a - b);
          if (mergedSourceFloors.length || t.sourceChatId) {
            nextT.sourceChatId = t.sourceChatId || oldSourceChatId;
            if (Number.isInteger(t.sourceFloor)) nextT.sourceFloor = t.sourceFloor;
            else if (unmappedFloor != null) nextT.sourceFloor = unmappedFloor;
            if (mergedSourceFloors.length) nextT.sourceFloors = mergedSourceFloors;
          }
          if (t.fromEvidence && typeof t.fromEvidence === 'object') {
            nextT.fromEvidence = remapFieldEvidenceEntry(t.fromEvidence, t.fromUserLocked === true);
          }
          if (t.toEvidence && typeof t.toEvidence === 'object') {
            nextT.toEvidence = remapFieldEvidenceEntry(t.toEvidence, t.toUserLocked === true);
          }
          return nextT;
        }),
      };
    });
    return f;
  }

  function applyCrossStageFactsTransform(factsPayload, { sourceChatId = '' } = {}) {
    if (!factsPayload || typeof factsPayload !== 'object') return factsPayload;
    const out = clone(factsPayload);
    out.cards = (out.cards || []).map(card => {
      if (!card || card.kind !== 'person') return card;
      const userFieldSet = new Set(Array.isArray(card.userFields) ? card.userFields : []);
      if (userFieldSet.has('处境')) return card;
      const oldSituation = String(card.fields?.['处境'] || '').trim();
      if (!oldSituation) return card;
      const nextCard = { ...card, fields: { ...(card.fields || {}) } };
      const oldEv = card.fieldEvidence?.['处境'];
      const oldConf = card.fieldConfidence?.['处境'];
      if (!oldEv?.stale) {
        const timeline = Array.isArray(card.timeline) ? [...card.timeline] : [];
        const alreadyArchived = timeline.some(t => t && t.field === '处境' && String(t.from || '').trim() === oldSituation && t.past === true);
        if (!alreadyArchived) {
          timeline.push({
            field: '处境',
            from: oldSituation,
            to: '',
            floor: null,
            past: true,
            ...(sourceChatId ? { sourceChatId } : {}),
            ...(Number.isInteger(oldEv?.sourceFloor) ? { sourceFloor: oldEv.sourceFloor } : {}),
            ...(oldEv && typeof oldEv === 'object' ? { fromEvidence: clone(oldEv) } : {}),
            ...(oldConf ? { fromConfidence: oldConf } : {}),
          });
        }
        nextCard.timeline = timeline;
      }
      delete nextCard.fields['处境'];
      if (nextCard.fieldEvidence && typeof nextCard.fieldEvidence === 'object') {
        nextCard.fieldEvidence = { ...nextCard.fieldEvidence };
        delete nextCard.fieldEvidence['处境'];
      }
      if (nextCard.fieldConfidence && typeof nextCard.fieldConfidence === 'object') {
        nextCard.fieldConfidence = { ...nextCard.fieldConfidence };
        delete nextCard.fieldConfidence['处境'];
      }
      return nextCard;
    });
    return out;
  }

  function applyCharacterRenameAlignment(factsPayload, { fromName, toName } = {}) {
    if (!factsPayload || typeof factsPayload !== 'object') return { facts: factsPayload, renamed: false };
    const cleanFrom = String(fromName || '').trim();
    const cleanTo = String(toName || '').trim();
    const normFrom = normalizeName(cleanFrom);
    const normTo = normalizeName(cleanTo);
    if (!normFrom || !normTo || normFrom === normTo) return { facts: factsPayload, renamed: false };
    const out = clone(factsPayload);
    const cards = Array.isArray(out.cards) ? out.cards : [];
    const activePeople = cards.filter(c => c && c.kind === 'person' && c.status !== 'retired');
    if (activePeople.some(c => normalizeName(c.name) === normTo)) return { facts: out, renamed: false };
    const targetPerson = activePeople.find(c => normalizeName(c.name) === normFrom);
    if (!targetPerson) return { facts: out, renamed: false };
    const prevName = targetPerson.name;
    targetPerson.name = cleanTo;
    const aliases = Array.isArray(targetPerson.aliases) ? [...targetPerson.aliases] : [];
    if (!aliases.some(a => normalizeName(a) === normalizeName(prevName))) aliases.unshift(prevName);
    targetPerson.aliases = aliases.filter(a => normalizeName(a) && normalizeName(a) !== normTo);
    for (const card of cards) {
      if (!card || card.kind !== 'relationship') continue;
      if (typeof card.fields?.['双方'] === 'string' && card.fields['双方'].trim()) {
        const parts = card.fields['双方'].split(/(\s*(?:与|和|、|&|\/)\s*)/);
        let changed = false;
        const nextParts = parts.map(part => {
          if (normalizeName(part) === normFrom) { changed = true; return cleanTo; }
          return part;
        });
        if (changed) card.fields['双方'] = nextParts.join('');
      }
      if (typeof card.name === 'string' && card.name.includes(prevName)) {
        const relAliases = Array.isArray(card.aliases) ? [...card.aliases] : [];
        if (!relAliases.some(a => normalizeName(a) === normalizeName(card.name))) relAliases.push(card.name);
        card.name = card.name.split(prevName).join(cleanTo);
        card.aliases = relAliases.filter(a => normalizeName(a) && normalizeName(a) !== normalizeName(card.name));
      }
    }
    return { facts: out, renamed: true, fromName: prevName, toName: cleanTo };
  }

  function applyCrossStageJournalTransform(journalPayload) {
    if (!journalPayload || typeof journalPayload !== 'object') return null;
    const out = clone(journalPayload);
    out.world = { time: '', weather: '', location: '' };
    out.extractedFloor = -1;
    delete out.extractedFloorAnchor;
    if (Array.isArray(out.places)) {
      out.places = out.places.map(p => (p && typeof p === 'object' ? { ...p, isCurrent: false } : p));
    }
    return out;
  }

  function mergeCarriedSummariesList(existingList = [], carriedList = []) {
    const existing = Array.isArray(existingList) ? existingList : [];
    const carried = Array.isArray(carriedList) ? carriedList : [];
    if (!carried.length) return [...existing];
    const existingHashes = new Set(existing.map(item => item?.hash).filter(Boolean));
    const added = [];
    const seen = new Set();
    for (const item of carried) {
      if (!item || !item.hash || existingHashes.has(item.hash) || seen.has(item.hash)) continue;
      seen.add(item.hash);
      added.push(clone(item));
    }
    return [...added, ...existing];
  }

  function mergeCarriedFactsIntoState(existingFacts, carriedFacts) {
    const base = clone(existingFacts || {});
    if (!Array.isArray(base.cards)) base.cards = [];
    if (!carriedFacts || typeof carriedFacts !== 'object') return base;
    const usedIds = new Set(base.cards.map(c => c?.id).filter(Boolean));
    const findExistingCard = incoming => {
      const nName = normalizeName(incoming?.name);
      if (!nName) return null;
      return base.cards.find(c => {
        if (!c || c.kind !== incoming.kind) return false;
        if (normalizeName(c.name) === nName) return true;
        if (['person', 'place', 'item'].includes(c.kind) && Array.isArray(c.aliases)) {
          return c.aliases.some(a => normalizeName(a) === nName);
        }
        return false;
      }) || null;
    };
    for (const incoming of carriedFacts.cards || []) {
      if (!incoming || typeof incoming !== 'object') continue;
      const match = findExistingCard(incoming);
      if (match) {
        const lockedSet = new Set(Array.isArray(match.userFields) ? match.userFields : []);
        if (!match.fields || typeof match.fields !== 'object') match.fields = {};
        for (const [k, v] of Object.entries(incoming.fields || {})) {
          if (lockedSet.has(k)) continue;
          if (String(match.fields[k] || '').trim()) continue;
          if (!String(v || '').trim()) continue;
          match.fields[k] = v;
          if (incoming.fieldEvidence?.[k]) {
            if (!match.fieldEvidence || typeof match.fieldEvidence !== 'object') match.fieldEvidence = {};
            match.fieldEvidence[k] = clone(incoming.fieldEvidence[k]);
          }
          if (incoming.fieldConfidence?.[k]) {
            if (!match.fieldConfidence || typeof match.fieldConfidence !== 'object') match.fieldConfidence = {};
            match.fieldConfidence[k] = incoming.fieldConfidence[k];
          }
        }
        if (Array.isArray(incoming.aliases) && incoming.aliases.length) {
          const curAliases = Array.isArray(match.aliases) ? [...match.aliases] : [];
          for (const a of incoming.aliases) {
            const na = normalizeName(a);
            if (!na || na === normalizeName(match.name) || curAliases.some(x => normalizeName(x) === na)) continue;
            curAliases.push(a);
          }
          match.aliases = curAliases;
        }
        if (Array.isArray(incoming.timeline) && incoming.timeline.length) {
          const curTl = Array.isArray(match.timeline) ? [...match.timeline] : [];
          const tlKey = t => `${t?.field || ''}|${t?.from || ''}|${t?.to || ''}|${t?.sourceChatId || ''}|${t?.sourceFloor ?? ''}`;
          const seenTl = new Set(curTl.map(tlKey));
          const prepended = [];
          for (const t of incoming.timeline) {
            const key = tlKey(t);
            if (seenTl.has(key)) continue;
            seenTl.add(key);
            prepended.push({ ...clone(t), past: true });
          }
          match.timeline = [...prepended, ...curTl];
        }
        for (const listKey of ['milestones', 'milestoneArchive']) {
          if (!Array.isArray(incoming[listKey]) || !incoming[listKey].length) continue;
          const curList = Array.isArray(match[listKey]) ? [...match[listKey]] : [];
          const msKey = m => `${m?.field || ''}|${m?.text || ''}|${m?.sourceChatId || ''}|${m?.sourceFloor ?? ''}`;
          const seenMs = new Set(curList.map(msKey));
          for (const m of incoming[listKey]) {
            const key = msKey(m);
            if (seenMs.has(key)) continue;
            seenMs.add(key);
            curList.push(clone(m));
          }
          match[listKey] = curList;
        }
      } else {
        const copy = clone(incoming);
        copy.carriedOver = true;
        if (!copy.id || usedIds.has(copy.id)) {
          copy.id = `carry-${getHash(`${copy.kind}|${copy.name}|${usedIds.size}`)}`;
        }
        usedIds.add(copy.id);
        base.cards.push(copy);
      }
    }
    if (carriedFacts.reflection && typeof carriedFacts.reflection === 'object') {
      if (!base.reflection || typeof base.reflection !== 'object') base.reflection = {};
      for (const k of ['mainline', 'arcs', 'tensions', 'threads']) {
        if (!String(base.reflection[k] || '').trim() && String(carriedFacts.reflection[k] || '').trim()) {
          base.reflection[k] = carriedFacts.reflection[k];
          if (carriedFacts.reflection.evidence?.[k]) {
            if (!base.reflection.evidence || typeof base.reflection.evidence !== 'object') base.reflection.evidence = {};
            base.reflection.evidence[k] = clone(carriedFacts.reflection.evidence[k]);
          }
        }
      }
    }
    return base;
  }

  function mergeCarriedJournalIntoMeta(existingJournal, carriedJournal) {
    if (!carriedJournal || typeof carriedJournal !== 'object') return existingJournal;
    if (!existingJournal || typeof existingJournal !== 'object') return clone(carriedJournal);
    const merged = clone(existingJournal);
    const mergeEntries = (cur = [], inc = [], isPlace = false) => {
      const list = Array.isArray(cur) ? [...cur] : [];
      const keyOf = e => normalizeName(e?.name || e?.title || e?.label || '');
      const seen = new Set(list.map(keyOf).filter(Boolean));
      for (const item of Array.isArray(inc) ? inc : []) {
        if (!item || typeof item !== 'object') continue;
        const k = keyOf(item);
        if (k && seen.has(k)) continue;
        if (k) seen.add(k);
        list.push(isPlace ? { ...clone(item), isCurrent: false } : clone(item));
      }
      return list;
    };
    merged.items = mergeEntries(merged.items, carriedJournal.items, false);
    merged.quests = mergeEntries(merged.quests, carriedJournal.quests, false);
    merged.places = mergeEntries(merged.places, carriedJournal.places, true);
    merged.updatedAt = Date.now();
    return merged;
  }

  /**
   * 方案 A：将当前窗口的长期记忆、事实卡与手账打包成跨卡「记忆胶囊」，
   * 玩家手动切换到目标角色卡（并选好开场白）后可一键承接，不触碰原聊天也不覆盖新卡开场白。
   */
  async function packCarryOverCapsule({
    includeFacts = true,
    includeSummaries = true,
    includeJournal = true,
    uncoveredMode = 'carry',
    crossStage = true,
    maxFloor = null,
  } = {}) {
    if (!includeFacts && !includeSummaries && !includeJournal) {
      throw new Error('请至少勾选一项要打包的内容');
    }
    const prepared = await prepareCarryOverSource({
      includeFacts,
      includeSummaries,
      includeJournal,
      keepRecentMessages: 0,
      uncoveredMode,
      maxFloor,
      sourceRangeLabel: '前情继承（跨卡）',
    });
    const remappedFacts = prepared.rawCarriedFacts
      ? remapCarriedFactsPayload(prepared.rawCarriedFacts, {
          oldSourceChatId: prepared.oldSourceChatId,
          getOldFloorFp: prepared.getOldFloorFp,
          carriedFloorMap: new Map(),
          liveFpForNewFloor: () => null,
        })
      : null;
    const summaryCount = prepared.carriedSummaries.epic.length + prepared.carriedSummaries.stage.length + prepared.carriedSummaries.story.length;
    const factCount = (remappedFacts?.cards || []).filter(c => c && c.status !== 'retired').length;
    const hasJournal = Boolean(prepared.carriedJournal);
    const hasEconomy = Boolean(prepared.carriedEconomy);
    if (summaryCount === 0 && factCount === 0 && !hasJournal && !hasEconomy) {
      throw new Error('当前窗口没有可打包的总结、事实卡、手账或资产账本内容');
    }
    const capsulePayload = {
      version: 1,
      id: `capsule-${getHash(`${prepared.oldSourceChatId}|${prepared.nowIso}|${summaryCount}|${factCount}`)}`,
      createdAt: prepared.nowIso,
      sourceChatId: prepared.oldSourceChatId,
      sourceIdentity: prepared.oldIdentity,
      sourceScope: prepared.sourceScope,
      sourceCardName: prepared.sourceCardName || '原角色卡',
      crossStage: Boolean(crossStage),
      stagedBeforeCarry: prepared.stagedBeforeCarry,
      config: stripStoryConfigSecrets(prepared.configPayload),
      summaries: prepared.carriedSummaries,
      facts: remappedFacts,
      journal: prepared.carriedJournal,
      economy: prepared.carriedEconomy || null,
    };
    const persisted = writeCarryOverCapsule(capsulePayload);
    recordStoryDiagnostic('carry_capsule_packed', {
      summaryCount,
      factCount,
      hasJournal,
      crossStage: Boolean(crossStage),
      persisted,
    });
    emitStory({ scope: RENDER_SCOPES.ALL, capsulePacked: true });
    return {
      capsule: getCarryOverCapsuleSummary(),
      summaryCount,
      stageCount: prepared.carriedSummaries.epic.length + prepared.carriedSummaries.stage.length,
      uncoveredCarriedCount: prepared.carriedSummaries.story.length,
      stagedBeforeCarry: prepared.stagedBeforeCarry,
      factCount,
      hasJournal,
      persisted,
    };
  }

  /**
   * 方案 A：在目标角色卡的当前窗口承接已打包的跨卡「记忆胶囊」。
   * - 绝不改动目标窗口的开场白或已有对话消息；
   * - 目标窗口已有剧情记忆时默认安全合并（除非显式选择 mode: 'replace'）；
   * - crossStage 模式下自动清空旧时间锚点与旧场景状态（将非锁定的旧「处境」归档进时间线），避免与新卡时间段设定冲突。
   */
  async function applyCarryOverCapsule({
    includeSummaries = true,
    includeFacts = true,
    includeJournal = true,
    crossStage = undefined,
    mode = 'auto',
    alignCharacterName = false,
    keepCapsule = false,
  } = {}) {
    if (isConflicted()) throw new Error('检测到独立版「剧情剪辑台」正在运行，无法承接记忆');
    if (!hasOpenChat()) throw new Error('请先打开目标角色卡的聊天窗口再承接记忆');
    const capsule = readCarryOverCapsule();
    if (!capsule) throw new Error('当前没有待承接的前情记忆胶囊，请先在原角色卡中打包');
    chatGate.markLoadedIfSettled();
    if (!chatGate.isReady()) throw new Error('当前聊天正在载入中，请稍候几秒再试');

    const ctx = getCtx();
    const meta = getChatMetadata();
    if (!meta || typeof meta !== 'object') throw new Error('当前聊天元数据尚未就绪，请稍候再试');

    const wantSummaries = Boolean(includeSummaries) && Boolean(
      (capsule.summaries?.epic || []).length
      || (capsule.summaries?.stage || []).length
      || (capsule.summaries?.story || []).length
    );
    const wantFacts = Boolean(includeFacts) && Boolean(capsule.facts);
    const wantJournal = Boolean(includeJournal) && Boolean(capsule.journal);
    const wantEconomy = Boolean(capsule.economy);
    if (!wantSummaries && !wantFacts && !wantJournal && !wantEconomy) {
      throw new Error('请至少勾选一项胶囊内已有的记忆内容');
    }

    const hadStoryKey = Object.prototype.hasOwnProperty.call(meta, STORY_STORAGE_KEY);
    const prevStorySnapshot = hadStoryKey ? clone(meta[STORY_STORAGE_KEY]) : undefined;
    const hadJournalKey = Object.prototype.hasOwnProperty.call(meta, 'stIphonieJournal');
    const prevJournalSnapshot = hadJournalKey ? clone(meta.stIphonieJournal) : undefined;
    const wasActivated = isActivated();

    const targetExisting = inspectTargetExistingMemory(ctx);
    const effectiveMode = !targetExisting.hasMemory
      ? 'fresh'
      : (mode === 'replace' ? 'replace' : 'merge');
    const effectiveCrossStage = crossStage === undefined ? (capsule.crossStage !== false) : Boolean(crossStage);
    const nowIso = new Date().toISOString();
    const isGroup = Boolean(ctx?.groupId !== undefined && ctx?.groupId !== null && ctx.groupId !== '');
    const currentCardName = String(ctx?.name2 || ctx?.characters?.[ctx?.characterId]?.name || (isGroup ? '群聊' : '') || '').trim();
    const renameCandidate = alignCharacterName ? detectCharacterRenameCandidate(capsule, currentCardName, isGroup) : null;

    let factsToApply = wantFacts ? clone(capsule.facts) : null;
    if (factsToApply && effectiveCrossStage) {
      factsToApply = applyCrossStageFactsTransform(factsToApply, { sourceChatId: capsule.sourceChatId || '' });
    }
    let renamedFrom = '';
    let renamedTo = '';
    if (factsToApply && renameCandidate) {
      const aligned = applyCharacterRenameAlignment(factsToApply, {
        fromName: renameCandidate.fromName,
        toName: renameCandidate.toName,
      });
      factsToApply = aligned.facts;
      if (aligned.renamed) {
        renamedFrom = aligned.fromName;
        renamedTo = aligned.toName;
      }
    }

    const journalToApply = wantJournal
      ? (effectiveCrossStage ? applyCrossStageJournalTransform(capsule.journal) : clone(capsule.journal))
      : null;

    const summariesToApply = wantSummaries ? clone(capsule.summaries) : { epic: [], stage: [], story: [] };

    try {
      const nextState = ensureState();
      delete nextState.disabledByUser;
      if (!wasActivated) {
        const configToUse = getActiveGlobalConfig() || capsule.config;
        if (configToUse) applySharedConfigToState(configToUse, { state: nextState, skipScan: true });
      }
      nextState.carriedOver = true;
      nextState.carriedFromChatId = capsule.sourceIdentity || capsule.sourceChatId || '';
      nextState.carriedFromCardName = capsule.sourceCardName || '';
      nextState.carriedAt = nowIso;

      if (effectiveMode === 'merge') {
        nextState.carriedCrossStage = Boolean(nextState.carriedCrossStage || effectiveCrossStage);
        if (wantSummaries) {
          nextState.epicSummaries = mergeCarriedSummariesList(nextState.epicSummaries, summariesToApply.epic);
          nextState.stageSummaries = mergeCarriedSummariesList(nextState.stageSummaries, summariesToApply.stage);
          nextState.storySummaries = mergeCarriedSummariesList(nextState.storySummaries, summariesToApply.story);
        }
        if (factsToApply) {
          const curFacts = factsController.facts(nextState);
          nextState.facts = mergeCarriedFactsIntoState(curFacts, factsToApply);
          nextState.facts.revision = Number(nextState.facts.revision || 0) + 1;
        }
        if (journalToApply) {
          const mergedJournal = mergeCarriedJournalIntoMeta(meta.stIphonieJournal, journalToApply);
          meta.stIphonieJournal = {
            ...mergedJournal,
            carriedOver: true,
            ownerScope: resolveChatScope(ctx),
            ownerChatId: resolveChatId(ctx),
            ownerAnchor: computeChatAnchor(ctx?.chat),
          };
        }
      } else {
        nextState.carriedCrossStage = effectiveCrossStage;
        nextState.epicSummaries = wantSummaries ? summariesToApply.epic : [];
        nextState.stageSummaries = wantSummaries ? summariesToApply.stage : [];
        nextState.storySummaries = wantSummaries ? summariesToApply.story : [];
        if (factsToApply) {
          const prevSettings = wasActivated && nextState.facts?.settings ? clone(nextState.facts.settings) : null;
          nextState.facts = factsToApply;
          if (prevSettings) nextState.facts.settings = prevSettings;
          nextState.facts.revision = Number(nextState.facts.revision || 0) + 1;
        } else if (effectiveMode === 'replace') {
          const resetFacts = factsController.facts(nextState);
          resetFacts.cards = [];
          resetFacts.reflection = {};
          resetFacts.conflicts = [];
          resetFacts.history = [];
          resetFacts.revision = Number(resetFacts.revision || 0) + 1;
          nextState.facts = resetFacts;
        }
        if (effectiveCrossStage && nextState.chronicle && typeof nextState.chronicle === 'object') {
          nextState.chronicle.clock = { label: '', date: '', precision: 'unknown' };
        }
        if (journalToApply) {
          meta.stIphonieJournal = {
            ...journalToApply,
            carriedOver: true,
            ownerScope: resolveChatScope(ctx),
            ownerChatId: resolveChatId(ctx),
            ownerAnchor: computeChatAnchor(ctx?.chat),
          };
        }
      }

      if (capsule.economy && typeof capsule.economy === 'object') {
        nextState.economyLedger = normalizeEconomyLedger(clone(capsule.economy), {
          chatScope: getChatIdentity(),
        });
      }

      nextState.chatGuard = {
        ...(nextState.chatGuard || {}),
        ownerIntegrity: String(meta.integrity || '').trim(),
        ownerChatId: resolveChatId(ctx),
        ownerScope: resolveChatScope(ctx),
        ownerAnchor: computeChatAnchor(ctx?.chat),
        carriedAt: nowIso,
      };

      syncInjection();
      saveState({ skipHostSave: true });
      const saveRes = await saveChatConditional({ requireDurable: true });
      const hardFailure = !saveRes?.ok && saveRes?.code !== 'SAVE_DEFERRED_ONLY' && saveRes?.code !== 'SAVE_UNAVAILABLE';
      if (hardFailure) {
        if (hadStoryKey) meta[STORY_STORAGE_KEY] = prevStorySnapshot;
        else delete meta[STORY_STORAGE_KEY];
        if (hadJournalKey) meta.stIphonieJournal = prevJournalSnapshot;
        else delete meta.stIphonieJournal;
        if (wasActivated) syncInjection();
        else clearAllStoryPrompts();
        throw new Error(saveRes?.reason || '承接记忆保存失败，原胶囊已保留，请重试');
      }

      const shouldKeepCapsule = Boolean(keepCapsule) || !saveRes?.ok;
      if (!shouldKeepCapsule) deleteCarryOverCapsule();

      recordStoryDiagnostic('carry_capsule_applied', {
        mode: effectiveMode,
        crossStage: effectiveCrossStage,
        wantSummaries,
        wantFacts,
        wantJournal,
        renamed: Boolean(renamedTo),
        keptCapsule: shouldKeepCapsule,
      });

      emitStory({ scope: RENDER_SCOPES.ALL, carriedOver: true, capsuleApplied: true });
      if (journalToApply) {
        try { backend?.emit?.('journal', { carriedOver: true }); } catch { /* ignore */ }
      }
      return {
        snapshot: snapshot(),
        summaryCount: wantSummaries
          ? (summariesToApply.epic.length + summariesToApply.stage.length + summariesToApply.story.length)
          : 0,
        stageCount: wantSummaries ? (summariesToApply.epic.length + summariesToApply.stage.length) : 0,
        uncoveredCarriedCount: wantSummaries ? summariesToApply.story.length : 0,
        factCount: factsToApply ? (factsToApply.cards || []).filter(c => c && c.status !== 'retired').length : 0,
        journalApplied: Boolean(journalToApply),
        mode: effectiveMode,
        crossStage: effectiveCrossStage,
        renamedFrom,
        renamedTo,
        keptCapsule: shouldKeepCapsule,
      };
    } catch (error) {
      throw error;
    }
  }

  function clearCarryOverCapsule() {
    deleteCarryOverCapsule();
    recordStoryDiagnostic('carry_capsule_cleared', {});
    emitStory({ scope: RENDER_SCOPES.ALL, capsuleCleared: true });
    return { cleared: true, snapshot: snapshot() };
  }

  /**
   * 带着当前聊天的浓缩长期记忆与事实卡片，为当前角色/群聊开启一个全新清爽的聊天窗口。
   * 原聊天完整留在历史记录中，新窗口以干净的楼层基线承接前情，不会再因为几百上千楼卡顿。
   */
  async function carryOverToNewChat({
    includeFacts = true,
    includeSummaries = true,
    includeJournal = true,
    keepRecentMessages = 2,
    uncoveredMode = 'carry',
    maxFloor = null,
  } = {}) {
    const {
      oldCtx,
      oldIdentity,
      oldMeta,
      oldSourceChatId,
      nowIso,
      stagedBeforeCarry,
      cutoffFloor,
      configPayload,
      rawCarriedFacts,
      getOldFloorFp,
      getOldFloorStoryTime,
      carriedSummaries,
      tailEntries,
      tailMessages,
      carriedJournal,
      carriedEconomy,
    } = await prepareCarryOverSource({
      includeFacts,
      includeSummaries,
      includeJournal,
      keepRecentMessages,
      uncoveredMode,
      maxFloor,
      sourceRangeLabel: '前情继承',
    });

    // 2. Ask SillyTavern to open a brand-new chat for the current character / group
    const openNewChat = async () => {
      if (typeof oldCtx?.doNewChat === 'function') {
        await oldCtx.doNewChat({ deleteCurrentChat: false });
        return true;
      }
      try {
        const mod = await import('/script.js');
        if (typeof mod?.doNewChat === 'function') {
          await mod.doNewChat({ deleteCurrentChat: false });
          return true;
        }
      } catch { /* fallback below */ }
      if (typeof oldCtx?.executeSlashCommandsWithOptions === 'function') {
        await oldCtx.executeSlashCommandsWithOptions('/newchat', { handleExecutionErrors: true });
        return true;
      }
      if (typeof document !== 'undefined') {
        const btnEl = document.querySelector('#option_start_new_chat');
        if (btnEl) {
          await new Promise(resolve => {
            let done = false;
            const finish = () => { if (!done) { done = true; resolve(); } };
            const timer = setTimeout(finish, 2500);
            const ev = oldCtx?.eventTypes?.CHAT_CHANGED;
            const onChanged = () => { clearTimeout(timer); oldCtx?.eventSource?.removeListener?.(ev, onChanged); finish(); };
            if (ev && oldCtx?.eventSource?.on) oldCtx.eventSource.on(ev, onChanged);
            btnEl.click();
          });
          return true;
        }
      }
      return false;
    };

    const opened = await openNewChat();
    if (!opened) throw new Error('当前酒馆版本不支持自动新建聊天，请先手动新建聊天后再试');

    const newCtx = getCtx();
    const newIdentity = getChatIdentity();
    const newMeta = getChatMetadata();
    if (!newMeta || (oldIdentity && newIdentity && newIdentity === oldIdentity && newMeta === oldMeta)) {
      throw new Error('未能切换到新聊天窗口，原聊天内容未做任何改动');
    }

    // 3. Optionally bring the last N turns into the new chat first so anchor & chronicle reflect the settled chat
    const carriedFloorMap = new Map();
    let carriedTailMaxFloor = -1;
    if (tailMessages.length && Array.isArray(newCtx?.chat)) {
      let baseNewFloor = 0;
      if (newCtx.chat.length <= 1) {
        newCtx.chat.splice(0, newCtx.chat.length, ...tailMessages);
        baseNewFloor = 0;
      } else {
        baseNewFloor = newCtx.chat.length;
        newCtx.chat.push(...tailMessages);
      }
      carriedTailMaxFloor = baseNewFloor + tailMessages.length - 1;
      tailEntries.forEach((entry, idx) => {
        if (Number.isInteger(entry.floorId)) carriedFloorMap.set(entry.floorId, baseNewFloor + idx);
      });
    }

    // 4. Populate the brand-new chat with the clean carried-over memory
    chatGate.markLoaded();
    const nextState = ensureState();
    delete nextState.disabledByUser;
    applySharedConfigToState(configPayload, { state: nextState, skipScan: true });
    nextState.carriedOver = true;
    nextState.carriedFromChatId = oldIdentity;
    nextState.carriedAt = nowIso;
    nextState.epicSummaries = carriedSummaries.epic;
    nextState.stageSummaries = carriedSummaries.stage;
    nextState.storySummaries = carriedSummaries.story;
    if (rawCarriedFacts) {
      const excludeTags = nextState.scanRules?.excludeTags;
      const liveFpForNewFloor = newFloor => {
        const msg = Array.isArray(newCtx?.chat) ? newCtx.chat[newFloor] : null;
        if (!msg || typeof msg.mes !== 'string') return null;
        const cleaned = cleanFloorEvidenceText(msg.mes, excludeTags);
        const rawId = msg.swipe_id ?? msg.swipeId;
        const swipeKey = Number.isInteger(rawId) && rawId >= 0 ? `swipe:${rawId}` : 'swipe:0';
        return { textHash: getHash(cleaned), swipeKey };
      };
      nextState.facts = remapCarriedFactsPayload(rawCarriedFacts, {
        oldSourceChatId,
        getOldFloorFp,
        getOldFloorStoryTime,
        carriedFloorMap,
        liveFpForNewFloor,
      });
    }
    if (carriedEconomy) {
      const carriedNorm = normalizeEconomyLedger(clone(carriedEconomy), {
        chatScope: getChatIdentity(),
      });
      if (carriedNorm.baseline?.inheritedFromSnapshot) {
        carriedNorm.baseline.inheritedTailMaxFloor = carriedTailMaxFloor;
        carriedNorm.baseline.floor = Math.max(0, carriedTailMaxFloor);
      }
      nextState.economyLedger = carriedNorm;
    }
    nextState.chatGuard = {
      ...(nextState.chatGuard || {}),
      ownerIntegrity: String(newMeta.integrity || '').trim(),
      ownerChatId: resolveChatId(newCtx),
      ownerScope: resolveChatScope(newCtx),
      ownerAnchor: computeChatAnchor(newCtx?.chat),
      carriedAt: nowIso,
    };

    if (carriedJournal) {
      newMeta.stIphonieJournal = {
        ...carriedJournal,
        carriedOver: true,
        ownerScope: resolveChatScope(newCtx),
        ownerChatId: resolveChatId(newCtx),
        ownerAnchor: computeChatAnchor(newCtx?.chat),
      };
    }

    if (tailMessages.length && typeof newCtx?.reloadCurrentChat === 'function') {
      saveState({ skipHostSave: true });
      await saveChatConditional();
      try { await newCtx.reloadCurrentChat(); } catch { /* ignore */ }
      chatGate.markLoaded();
    }

    syncInjection();
    saveState({ skipHostSave: true });
    await saveChatConditional();
    emitStory({ scope: RENDER_SCOPES.ALL, carriedOver: true });
    return {
      snapshot: snapshot(),
      summaryCount: carriedSummaries.epic.length + carriedSummaries.stage.length + carriedSummaries.story.length,
      stageCount: carriedSummaries.epic.length + carriedSummaries.stage.length,
      uncoveredCarriedCount: carriedSummaries.story.length,
      stagedBeforeCarry,
      factCount: rawCarriedFacts?.cards?.length || 0,
      tailCount: tailMessages.length,
    };
  }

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
        scopedFacts = filterFactsForPerspective(scopedFacts, explicitPov);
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
        ? filterSummariesForPerspective(inRange, explicitPov, { knownPeople, povAliases, chat })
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
      if (!state || isRawStoredStateForeign(state, getCtx(), rawMeta, chat)) {
        return { knownPeople: [], aliasesByName: new Map(), homonymNames: new Set(), boundNames: new Set() };
      }
      const scope = buildSourceValidityScope({ chat, state, chatIdentity: getChatIdentity() });
      const scopedFacts = scope.buildScopedFactsState(state.facts);
      return resolveAudiencePeople(scopedFacts);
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
        const scopedFacts = scope.buildScopedFactsState(state.facts);
        const peopleInfo = resolveAudiencePeople(scopedFacts);
        const resolved = resolveEffectiveAudiencePerspectives(audience, peopleInfo);

        const cleanMarkup = raw => String(raw || '')
          .replace(/<bakemono[^>]*>|<\/bakemono>|<details[^>]*>|<\/details>|<summary[^>]*>[\s\S]*?<\/summary>/gi, '')
          .replace(/<[^>]+>/g, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim();

        const validEpics = (getActiveEpicMemoryBlocks(state) || []).filter(item => scope.isSummaryValidForUse(item));
        const epicCovered = getActiveCoveredStageHashes(state) || new Set();
        const validStages = (getStageMemoryBlocks(state, graph) || [])
          .filter(item => !epicCovered.has(item.hash) && scope.isSummaryValidForUse(item));
        const validStories = (state.storySummaries || [])
          .filter(item => item && scope.isSummaryValidForUse(item))
          .filter(item => !validStages.some(st => Array.isArray(st.sourceStoryHashes) && st.sourceStoryHashes.includes(item.hash)));

        const maxFloor = Number.isInteger(scope?.effectiveMaxFloor) ? scope.effectiveMaxFloor : (Array.isArray(chat) ? chat.length - 1 : -1);
        const liveSwipeByFloor = new Map();
        if (Array.isArray(chat)) {
          for (let fl = 0; fl <= maxFloor && fl < chat.length; fl++) {
            const msg = chat[fl];
            if (msg) liveSwipeByFloor.set(fl, normalizeVariantKey(msg));
          }
        }
        // P0-3: Runtime consumption of verified, scope-valid `summaryOverlay.epistemicFacts`
        // (validates saveScope, factFloor/learnedFloor <= maxFloor, live summary revision, and swipe).
        const validEpistemicFacts = (resolved.mode !== 'omniscient' && resolved.perspectives.length)
          ? resolveValidEpistemicFactsForScope(state, {
            maxFloor,
            chatId: String(state.chatId || ''),
            validSummaries: [...validStories, ...validStages, ...validEpics],
            liveSwipeByFloor,
          })
          : [];
        const evaluateEpistemicFactForPov = (ep, pov) => {
          const isPublicOnly = resolved.mode === 'public_only' || pov.character === PUBLIC_OUTSIDER_SENTINEL;
          const povSet = new Set([pov.character, ...(pov.povAliases || [])].map(normalizeName).filter(Boolean));
          const nameHit = n => {
            const nn = normalizeName(n);
            return Boolean(nn && povSet.has(nn));
          };
          if (isPublicOnly) {
            return ep.effectivePublic
              ? { status: 'full', floor: ep.publicFloor, text: ep.fact, hiddenPart: '' }
              : { status: 'hidden', floor: null, text: '', hiddenPart: ep.fact };
          }
          const matchedKnower = (ep.knowers || []).find(k => nameHit(k.person)) || null;
          if (matchedKnower) {
            if (matchedKnower.way === 'guessed' || matchedKnower.way === 'misled' || matchedKnower.scope === 'unaware' || matchedKnower.scope === 'misled') {
              return ep.effectivePublic
                ? { status: 'full', floor: ep.publicFloor, text: ep.fact, hiddenPart: '' }
                : { status: 'hidden', floor: matchedKnower.learnedFloor, text: '', hiddenPart: matchedKnower.hiddenPart || ep.fact };
            }
            if (matchedKnower.scope === 'partial') {
              return {
                status: 'partial',
                floor: matchedKnower.learnedFloor,
                text: matchedKnower.knownPart || ep.fact,
                hiddenPart: matchedKnower.hiddenPart || '',
              };
            }
            return {
              status: 'full',
              floor: matchedKnower.learnedFloor,
              text: matchedKnower.knownPart || ep.fact,
              hiddenPart: '',
            };
          }
          if ((ep.hiddenFrom || []).some(nameHit)) {
            return ep.effectivePublic
              ? { status: 'full', floor: ep.publicFloor, text: ep.fact, hiddenPart: '' }
              : { status: 'hidden', floor: null, text: '', hiddenPart: ep.fact };
          }
          if (ep.effectivePublic) {
            return { status: 'full', floor: ep.publicFloor, text: ep.fact, hiddenPart: '' };
          }
          return { status: 'hidden', floor: null, text: '', hiddenPart: ep.fact };
        };
        const epFactMatchesText = (ep, rawText) => {
          const clean = String(rawText || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
          const factClean = String(ep.fact || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
          if (clean.length < 4 || factClean.length < 4) return false;
          if (clean.includes(factClean)) return true;
          const fBi = new Set();
          for (let i = 0; i < factClean.length - 1; i++) fBi.add(factClean.slice(i, i + 2));
          let hits = 0;
          for (const bg of fBi) if (clean.includes(bg)) hits++;
          return fBi.size >= 2 && (hits / fBi.size) >= 0.45;
        };

        const audienceEpistemicState = resolved.mode !== 'omniscient' && resolved.perspectives.length
          ? buildGranularEpistemicState({
            chat,
            scope,
            scopedFacts,
            summaryOverlay: state.summaryOverlay || null,
            knownPeople: peopleInfo.knownPeople,
          })
          : null;
        const applySummaryPerspectives = list => {
          if (resolved.mode === 'omniscient' || !resolved.perspectives.length) return list;
          let cur = list;
          for (const pov of resolved.perspectives) {
            const povObj = { mode: 'character', character: pov.character, ...(pov.characterId ? { characterId: pov.characterId } : {}) };
            const povForb = computeForbiddenFloorsForPerspective(chat, povObj, {
              knownPeople: peopleInfo.knownPeople,
              povAliases: pov.povAliases,
              scope,
            }).forbiddenFloors;
            cur = filterSummariesForPerspective(cur, povObj, {
              knownPeople: peopleInfo.knownPeople,
              povAliases: pov.povAliases,
              chat,
              forbiddenFloors: povForb,
            });
            if (!cur.length) break;
          }
          if (validEpistemicFacts.length && cur.length) {
            cur = cur.filter(item => {
              const txt = cleanMarkup(item?.content || item?.text || '');
              for (const ep of validEpistemicFacts) {
                const sameSource = Boolean((ep.summaryHash && item?.hash && ep.summaryHash === item.hash) || epFactMatchesText(ep, txt));
                if (!sameSource) continue;
                const verdicts = resolved.perspectives.map(pov => evaluateEpistemicFactForPov(ep, pov));
                if (verdicts.some(v => v.status === 'hidden' || v.status === 'partial')) return false;
              }
              return true;
            });
          }
          return cur;
        };

        const safeEpics = applySummaryPerspectives(validEpics);
        const safeStages = applySummaryPerspectives(validStages);
        const safeStories = applySummaryPerspectives(validStories);

        let safeFacts = scopedFacts;
        if (resolved.mode !== 'omniscient' && resolved.perspectives.length) {
          for (const pov of resolved.perspectives) {
            const povObj = { mode: 'character', character: pov.character, ...(pov.characterId ? { characterId: pov.characterId } : {}) };
            safeFacts = filterFactsForPerspective(safeFacts, povObj, {
              epistemicState: audienceEpistemicState,
              chat,
              scope,
            });
          }
          // Strict participation guard for `thread` cards in cross-App audience projection:
          // empty `participants` must never be blindly treated as public info, and threads owned by
          // other characters must not leak into an uninformed contact's DM/Call/Group/Forum prompt.
          if (Array.isArray(safeFacts?.cards) && safeFacts.cards.length) {
            const allCards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
            const normKey = s => String(s || '').trim().toLowerCase();
            const PUBLIC_THREAD_RE = /(?:公开|全员|全城|众人皆知|公告)/;
            const SECRET_THREAD_RE = /(?:秘密|隐瞒|瞒着|暗中|密室|暗道|暗语|接头|血书|私下|背地里|绝不让|不让.{0,8}知)/;
            const EXCLUSIVE_THREAD_RE = /(?:单独|独自|私自|亲自|专属|仅限)/;
            const personFloorsByNorm = new Map();
            for (const c of allCards) {
              if (c?.kind !== 'person') continue;
              const flSet = new Set((Array.isArray(c.floors) ? c.floors : []).map(Number).filter(Number.isInteger));
              for (const nm of [c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])]) {
                const nk = normKey(nm);
                if (nk) personFloorsByNorm.set(nk, flSet);
              }
            }
            const keepThreadForPov = (card, pov) => {
              const isPublicOnly = resolved.mode === 'public_only' || pov.character === '__PUBLIC_OUTSIDER__';
              const povSet = new Set([pov.character, ...(pov.povAliases || [])].map(normKey).filter(Boolean));
              const matchesPov = name => {
                const nk = normKey(name);
                return Boolean(nk && povSet.has(nk));
              };
              const fields = card.fields || {};
              const vis = normKey(card.visibility || fields['可见范围'] || fields['范围']);
              const combined = [card.name, fields['内容'], fields['说明'], fields['备注']].filter(Boolean).join(' ');
              const combinedNorm = normKey(combined);
              const isExplicitPublic = vis === 'public' || card.public === true || PUBLIC_THREAD_RE.test(combined);
              const isExplicitSecret = vis === 'private' || vis === 'secret' || card.isSecret === true || SECRET_THREAD_RE.test(combined);
              if (isPublicOnly) return isExplicitPublic && !isExplicitSecret;

              const rawParts = [
                ...(Array.isArray(card.participants) ? card.participants : typeof card.participants === 'string' ? [card.participants] : []),
                fields['参与者'],
                fields['人物'],
              ].filter(Boolean).join('、');
              const participants = rawParts.split(/[、,，/／\s;；|｜]+/).map(s => s.trim()).filter(Boolean);
              if (participants.length > 0) {
                if (participants.some(matchesPov)) return true;
                return isExplicitPublic && !isExplicitSecret;
              }
              if (isExplicitPublic && !isExplicitSecret) return true;
              const mentionsPov = [...povSet].some(a => a.length >= 2 && combinedNorm.includes(a));
              if (mentionsPov && !isExplicitSecret) return true;
              if (isExplicitSecret) return false;
              const mentionsOtherKnown = (peopleInfo.knownPeople || []).some(p => {
                const pn = normKey(p);
                return pn.length >= 2 && !povSet.has(pn) && combinedNorm.includes(pn);
              });
              if (mentionsOtherKnown || EXCLUSIVE_THREAD_RE.test(combined)) return false;
              // Conservative legacy fallback: only allow unmarked empty-participants thread if POV shares a recorded floor
              const threadFloors = (Array.isArray(card.floors) ? card.floors : []).map(Number).filter(Number.isInteger);
              const povFloors = personFloorsByNorm.get(normKey(pov.character));
              if (threadFloors.length && povFloors && threadFloors.some(f => povFloors.has(f))) return true;
              return false;
            };
            const origCardById = new Map(allCards.filter(c => c?.id).map(c => [c.id, c]));
            const countNonEmptyFields = f => Object.values(f && typeof f === 'object' ? f : {}).filter(v => String(v ?? '').trim()).length;
            safeFacts = {
              ...safeFacts,
              cards: safeFacts.cards.filter(card => {
                if (!card) return false;
                if (card.kind === 'thread' && !resolved.perspectives.every(pov => keepThreadForPov(card, pov))) {
                  return false;
                }
                if (validEpistemicFacts.length && card.kind !== 'person') {
                  const cardBlob = [card.name, ...Object.values(card.fields || {})].filter(Boolean).join(' ');
                  for (const ep of validEpistemicFacts) {
                    if (!epFactMatchesText(ep, cardBlob)) continue;
                    const verdicts = resolved.perspectives.map(pov => evaluateEpistemicFactForPov(ep, pov));
                    if (verdicts.some(v => v.status === 'hidden')) return false;
                    if (verdicts.some(v => v.status === 'partial' && v.hiddenPart && cardBlob.includes(v.hiddenPart))) return false;
                  }
                }
                // Drop skeleton cards whose fields are empty / completely redacted away by restricted-audience filtering,
                // so a legitimately empty audience projection returns `status: 'empty'` instead of bare card headings.
                const keptFields = countNonEmptyFields(card.fields);
                const keptNotes = Array.isArray(card.notes) ? card.notes.filter(n => String(n?.text || n || '').trim()).length : 0;
                const keptRels = Array.isArray(card.relations) ? card.relations.length : 0;
                const keptTimeline = Array.isArray(card.timeline) ? card.timeline.length : 0;
                if (keptFields === 0 && keptNotes === 0 && keptRels === 0 && keptTimeline === 0) {
                  const orig = card.id ? origCardById.get(card.id) : null;
                  if (card.kind !== 'thread' || (orig && countNonEmptyFields(orig.fields) > 0)) return false;
                }
                return true;
              }),
            };
          }
        }

        const memSections = [];
        if (safeEpics.length) {
          const body = safeEpics.map(x => cleanMarkup(x.content || x.text)).filter(Boolean).join('\n\n');
          if (body) memSections.push(`## 长期总览\n${body}`);
        }
        if (safeStages.length) {
          const body = safeStages.map(x => cleanMarkup(x.content || x.text)).filter(Boolean).join('\n\n');
          if (body) memSections.push(`## 阶段总结\n${body}`);
        }
        if (safeStories.length && (!safeStages.length || state.memoryStrategy === memoryStrategies.GENERIC)) {
          const body = safeStories.slice(-12).map(x => cleanMarkup(x.content || x.text)).filter(Boolean).join('\n\n');
          if (body) memSections.push(`## 剧情摘要\n${body}`);
        }
        // P0-3 & FC-2: Deliver verified structured epistemic knowledge (`summaryOverlay.epistemicFacts`) for authorized POVs
        // (including order-independent intersection across multiple `partial` knowers in shared groups — if member A knows
        // only time and member B knows only place with incomplete hiddenPart, NEITHER leaks to the other regardless of order!).
        if (validEpistemicFacts.length && resolved.mode !== 'omniscient' && resolved.perspectives.length) {
          const intersectPartialKnownParts = (partialTexts = []) => {
            const splitAtomic = str => String(str || '')
              .split(/[；;，,、。！？!?\n]+/)
              .map(s => s.trim())
              .filter(s => s.length >= 2);
            const segLists = partialTexts.map(splitAtomic);
            if (!segLists.length || segLists.some(l => !l.length)) return '';
            if (segLists.length === 1) return segLists[0].join('；');
            // Canonicalize list order so `[甲, 乙]` and `[乙, 甲]` always yield the exact same common core!
            const sortedLists = [...segLists].sort((a, b) => a.join('|').localeCompare(b.join('|'), 'zh-Hans-CN'));
            const normSeg = s => s.toLowerCase().replace(/[\s·・\-_]+/g, '');
            const common = [];
            const seenNorm = new Set();
            for (const cand of sortedLists[0]) {
              const cn = normSeg(cand);
              if (!cn || seenNorm.has(cn)) continue;
              let bestCore = cand;
              let inAll = true;
              for (let i = 1; i < sortedLists.length; i++) {
                const match = sortedLists[i].find(other => {
                  const on = normSeg(other);
                  return on === cn || (on.length >= 4 && cn.includes(on)) || (cn.length >= 4 && on.includes(cn));
                });
                if (!match) { inAll = false; break; }
                if (normSeg(match).length < normSeg(bestCore).length) bestCore = match;
              }
              if (inAll) {
                seenNorm.add(normSeg(bestCore));
                common.push(bestCore);
              }
            }
            return common.join('；');
          };
          const existingCombined = memSections.join('\n');
          const structuredLines = [];
          for (const ep of validEpistemicFacts) {
            const verdicts = resolved.perspectives.map(pov => evaluateEpistemicFactForPov(ep, pov));
            if (verdicts.some(v => v.status === 'hidden')) continue;
            const partialVerdicts = verdicts.filter(v => v.status === 'partial');
            let deliverable = partialVerdicts.length
              ? intersectPartialKnownParts(partialVerdicts.map(v => v.text || ''))
              : ep.fact;
            for (const v of verdicts) {
              if (v.hiddenPart && deliverable.includes(v.hiddenPart)) {
                deliverable = deliverable.split(v.hiddenPart).join('').replace(/[，,、；;\s]{2,}/g, '，').trim();
              }
            }
            if (!deliverable || existingCombined.includes(deliverable)) continue;
            const maxLearned = Math.max(ep.factFloor, ...verdicts.map(v => Number.isInteger(v.floor) ? v.floor : ep.factFloor));
            structuredLines.push(`- 第 ${maxLearned} 楼已知：${deliverable}`);
          }
          if (structuredLines.length) {
            memSections.push(`## 已知线索\n${structuredLines.slice(-8).join('\n')}`);
          }
        }
        // Unconsolidated live disclosure bridge (bounded strictly by `scope.effectiveMaxFloor` and capped to 120
        // uncovered floors so 24/25+ floor summary gaps never silently miss confessions while preventing unbounded scans):
        // captures fresh genuine disclosures / confessions / slips / eavesdropping / public broadcasts that occurred AFTER
        // the latest summarized floor while ignoring deceptions/hidden clauses and instantly reverting on rewind/delete/swipe.
        if (resolved.mode !== 'omniscient' && resolved.mode !== 'public_only' && resolved.perspectives.length && Array.isArray(chat) && chat.length) {
          const coveredMaxFloor = [...validStages, ...validStories].reduce((mx, item) => {
            const ids = Array.isArray(item?.sourceMessageIds) ? item.sourceMessageIds.map(Number).filter(Number.isInteger) : [];
            const end = Number.isInteger(Number(item?.sourceEnd)) ? Number(item.sourceEnd) : (ids.length ? Math.max(...ids) : -1);
            return Math.max(mx, end);
          }, -1);
          const MAX_UNCOVERED_LIVE_EPISTEMIC_SCAN = 120;
          const scanStart = Math.max(0, coveredMaxFloor + 1, maxFloor - (MAX_UNCOVERED_LIVE_EPISTEMIC_SCAN - 1));
          const LIVE_DISCLOSE_CUE_RE = /(?:坦白|说漏嘴|告知了?|告诉了?|转告了?|透露|揭晓|澄清|和盘托出|偷听|旁听|窃听|当着[^，,。！？!?；;\n]{1,12}的面|亲眼(?:看见|目睹|发现)|亲耳听见|终于(?:得知|知道|明白)|全校广播|校园广播|公开(?:通知|宣布|公布)|【公告】)/;
          const LIVE_PURE_DECEPTION_RE = /(?:故意骗|谎称|撒谎|编造|糊弄)(?!.*(?:坦白|说漏嘴|揭穿|拆穿|真相大白))/;
          const liveDisclosures = [];
          for (let fl = scanStart; fl <= maxFloor && fl < chat.length; fl++) {
            const msg = chat[fl];
            if (!msg || msg.is_system || msg.extra?.isHidden || !msg.mes) continue;
            const plain = cleanMarkup(String(msg.mes).replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, ''));
            if (!plain || !LIVE_DISCLOSE_CUE_RE.test(plain) || LIVE_PURE_DECEPTION_RE.test(plain)) continue;
            const aud = extractEpistemicAudience(plain, peopleInfo.knownPeople, { speaker: String(msg.name || '') });
            const isPublicLive = aud.visibility === 'public' && !aud.isSecret;
            if (!isPublicLive && !aud.disclosedTo.length) continue;
            if (!isPublicLive) {
              const allPovsDisclosed = resolved.perspectives.every(pov => {
                const povSet = new Set([pov.character, ...(pov.povAliases || [])].map(normalizeName).filter(Boolean));
                const isHidden = (aud.hiddenFrom || []).some(n => povSet.has(normalizeName(n)));
                const isDisclosed = (aud.disclosedTo || []).some(n => povSet.has(normalizeName(n)));
                return isDisclosed && !isHidden;
              });
              if (!allPovsDisclosed) continue;
            }
            let safeLine = plain;
            let allowed = true;
            for (const pov of resolved.perspectives) {
              const red = redactTextForPerspective(safeLine, { mode: 'character', character: pov.character }, {
                knownPeople: peopleInfo.knownPeople,
                povAliases: pov.povAliases,
                speaker: String(msg.name || ''),
              });
              if (!red.allowed || !String(red.text || '').trim()) { allowed = false; break; }
              safeLine = String(red.text).trim();
            }
            if (allowed && safeLine) liveDisclosures.push(`- 第 ${fl} 楼：${safeLine.slice(0, 180)}`);
          }
          if (liveDisclosures.length) {
            memSections.push(`## 近期已知进展\n${liveDisclosures.slice(-6).join('\n')}`);
          }
        }
        const baseMem = memSections.join('\n\n').trim();

        let factsText = '';
        if (safeFacts?.settings?.enabled !== false && Array.isArray(safeFacts?.cards) && safeFacts.cards.length) {
          const rendered = renderFactsSection(safeFacts, {
            scene: chat.slice(-2).map(m => String(m?.mes || '')).join('\n'),
            recent: chat.slice(-6).map(m => String(m?.mes || '')).join('\n'),
            previewOnly: true,
          });
          factsText = cleanMarkup(rendered?.text || '');
        }

        let finalText = '';
        if (!factsText) {
          finalText = baseMem.length > cap ? '……' + baseMem.slice(-cap) : baseMem;
        } else if (!baseMem) {
          finalText = factsText.length > cap ? factsText.slice(0, cap) : factsText;
        } else if (baseMem.length + 2 + factsText.length <= cap) {
          finalText = `${baseMem}\n\n${factsText}`;
        } else {
          const factsCap = Math.min(factsText.length, Math.max(800, Math.floor(cap * 0.45)));
          const baseCap = Math.max(0, cap - factsCap - 2);
          const keptBase = baseCap > 0 ? (baseMem.length > baseCap ? '……' + baseMem.slice(-baseCap) : baseMem) : '';
          const keptFacts = factsText.length > factsCap ? factsText.slice(0, factsCap) : factsText;
          finalText = [keptBase, keptFacts].filter(Boolean).join('\n\n');
        }
        if (!finalText.trim()) {
          return makeResult('empty', '', 'filtered_empty', { hasSummaries: false, hasFacts: false, chatIdentity });
        }
        return makeResult('ok', finalText, '', { hasSummaries: Boolean(baseMem), hasFacts: Boolean(factsText), chatIdentity });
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
