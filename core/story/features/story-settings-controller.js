import { markActiveConfigApplied, migrateLegacySmartEnhanceDefaults, SMART_ENHANCE_FLAG_KEYS, SMART_ENHANCE_MIGRATION_VERSION } from '../core/config-sync.js';
import { outputModes, stageSourceModes } from '../core/workflow-mode.js';
import { normalizeInjectionDepth } from '../shared/injection-template.js';
import { normalizeTurnSummaryTriggerTiming } from './turn-trigger-policy.js';
import { normalizeEmbedLimits } from '../../embed.js';
import { normalizeCustomApiBaseUrl, rememberRecentModel } from '../vector/provider-config.js';
import { stripStoryConfigSecrets } from './configuration-service.js';

/**
 * Story Settings, Preset CRUD, Mode Switching & Redacted Config Import/Export Controller.
 * Accepts 6 cohesive domain ports instead of a flat 46-callback bag.
 */
export function createStorySettingsController({
  constants = {},
  store = {},
  presets = {},
  configSync = {},
  runtime = {},
  emitters = {},
} = {}) {
  const {
    storageKey,
    renderScopes,
    areaPresetScopes,
    defaultPrompts,
    defaultAutomation,
    defaultState,
    defaultPromptPreset,
    defaultGenericPromptPreset,
  } = constants;
  const {
    getExtensionRoot,
    getChatMetadata,
    isActivated,
    requireActive,
    ensureGlobalSettings,
    saveGlobalSettings,
    setAutoActivatePreference,
    saveState,
    saveChatConditional,
    snapshot,
  } = store;
  const {
    isBuiltInPresetId,
    makeAreaPresetId,
    makePresetId,
    getPromptPresets,
    getAreaPresets,
    setSelectedAreaPresetId,
    getSelectedAreaPresetId,
    setSelectedPromptPresetId,
    getSelectedPromptPresetId,
  } = presets;
  const {
    setActiveGlobalConfig,
    getConfigPayloadFromState,
    applySharedConfigToState,
    persistSharedConfigurationFromState,
    applyModeToState,
    updateFactsSettings,
  } = configSync;
  const {
    teardownChatRuntime,
    scanBakemonoBlocks,
    syncInlineGenerationPrompts,
    syncInjection,
    cancelAutoHideRecent,
    scheduleAutoHideRecent,
    cancelVectorRecall,
    invalidateRecallCache,
    markVectorIndexDirty,
    scheduleSidecarSave,
    getPhoneEmbedEndpoint,
  } = runtime;
  const { emitStory, clone } = emitters;
  async function savePreset({ id = '', name = '', asGlobal = true, styleOnly = false, prompts = null } = {}) {
    const state = requireActive();
    ensureGlobalSettings();
    const cleanName = String(name || '').trim();
    const nowIso = new Date().toISOString();
    const root = getExtensionRoot();
    if (styleOnly) {
      const styleList = root[storageKey].areaPresets[areaPresetScopes.PROMPTS] || [];
      if (id && isBuiltInPresetId(id)) throw new Error('内置风格不可覆盖，请另存为新风格');
      const source = prompts && typeof prompts === 'object' ? prompts : {};
      const nextPrompts = {
        story: String(source.story ?? state.generationPrompts?.story ?? defaultPrompts.story),
        missing: String(source.missing ?? state.generationPrompts?.missing ?? defaultPrompts.missing),
        stage: String(source.stage ?? state.generationPrompts?.stage ?? defaultPrompts.stage),
        epic: String(source.epic ?? state.generationPrompts?.epic ?? defaultPrompts.epic),
        facts: String(source.facts ?? state.generationPrompts?.facts ?? defaultPrompts.facts),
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
      root[storageKey].areaPresets[areaPresetScopes.PROMPTS] = styleList;
      setSelectedAreaPresetId(areaPresetScopes.PROMPTS, saved.id);
      saveGlobalSettings();
      emitStory({ scope: renderScopes.SETTINGS });
      return snapshot();
    }
    const presets = root[storageKey].promptPresets || [];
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
    root[storageKey].promptPresets = presets;
    setSelectedPromptPresetId(saved.id);
    if (asGlobal) {
      const active = setActiveGlobalConfig(saved);
      markActiveConfigApplied(state, active);
    }
    saveGlobalSettings();
    saveState({ skipHostSave: true });
    await saveChatConditional();
    emitStory({ scope: renderScopes.SETTINGS });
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
    emitStory({ scope: renderScopes.ALL });
    return snapshot();
  }

  async function deletePreset(id) {
    requireActive();
    ensureGlobalSettings();
    if (!id || isBuiltInPresetId(id)) throw new Error('内置预设不能删除');
    const root = getExtensionRoot();
    const styleList = root[storageKey].areaPresets[areaPresetScopes.PROMPTS] || [];
    const nextStyles = styleList.filter(item => item.id !== id);
    if (nextStyles.length !== styleList.length) {
      root[storageKey].areaPresets[areaPresetScopes.PROMPTS] = nextStyles;
      if (getSelectedAreaPresetId(areaPresetScopes.PROMPTS) === id) {
        setSelectedAreaPresetId(areaPresetScopes.PROMPTS, defaultGenericPromptPreset.id);
      }
      saveGlobalSettings();
      emitStory({ scope: renderScopes.SETTINGS });
      return snapshot();
    }
    const presets = root[storageKey].promptPresets || [];
    const next = presets.filter(item => item.id !== id);
    if (next.length === presets.length) throw new Error('找不到要删除的预设');
    root[storageKey].promptPresets = next;
    if (getSelectedPromptPresetId() === id) {
      setSelectedPromptPresetId(next[0]?.id || defaultPromptPreset.id);
    }
    saveGlobalSettings();
    emitStory({ scope: renderScopes.SETTINGS });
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
    emitStory({ scope: renderScopes.ALL });
    return snapshot();
  }

  async function disableForChat() {
    const meta = getChatMetadata();
    teardownChatRuntime({
      bumpDialog: true,
      clearCapturedPrompt: false,
      clearLastSnapshot: false,
      resetBusy: true,
      resetGeneration: false,
      clearPrompts: true,
    });
    if (meta?.[storageKey]) {
      meta[storageKey].disabledByUser = true;
      await saveChatConditional();
    }
    emitStory({ scope: renderScopes.ALL, activated: false });
    return snapshot();
  }

  async function saveSettings(patch = {}) {
    if (patch.autoActivateNewChats !== undefined) {
      setAutoActivatePreference(Boolean(patch.autoActivateNewChats), patch.autoActivateMode);
    }
    const patchKeys = Object.keys(patch).filter(k => k !== 'autoActivateNewChats' && k !== 'autoActivateMode');
    if (!patchKeys.length && !isActivated()) {
      emitStory({ scope: renderScopes.SETTINGS });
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
        nextAuto.mode = nextAuto.autoCommit ? (nextAuto.hideOnCommit === false ? 'commit' : 'commit_hide') : (['commit_hide', 'commit'].includes(nextAuto.mode) ? 'draft' : (nextAuto.mode || 'draft'));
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
      state.autoHideRecent = {
        ...previous,
        enabled: patch.autoHideRecent.enabled ?? previous.enabled,
        preserveRecent: Math.max(2, Math.min(200, Math.round(Number(patch.autoHideRecent.preserveRecent ?? previous.preserveRecent) || 2))),
      };
      if (!state.autoHideRecent.enabled) cancelAutoHideRecent();
      else if (!previous.enabled || previous.preserveRecent !== state.autoHideRecent.preserveRecent) scheduleAutoHideRecent('settings');
    }
    if (patch.generationPrompts && typeof patch.generationPrompts === 'object') {
      const nextPrompts = { ...state.generationPrompts, ...patch.generationPrompts };
      if (nextPrompts.summaryLength === 'standard') nextPrompts.summaryLength = 'balanced';
      state.generationPrompts = nextPrompts;
    }
    if (patch.facts && typeof patch.facts === 'object') {
      updateFactsSettings(patch.facts);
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
        const qUrl = next.baseUrl || state.vectorMemory.customApi?.baseUrl || getPhoneEmbedEndpoint()?.baseUrl || '';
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
        const rUrl = next.baseUrl || state.vectorMemory.customApi?.baseUrl || getPhoneEmbedEndpoint()?.baseUrl || '';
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
    else if (vectorDirty) scheduleSidecarSave(state);
    syncInlineGenerationPrompts();
    syncInjection();
    saveState({ skipHostSave: true });
    persistSharedConfigurationFromState(state);
    await saveChatConditional();
    emitStory({ scope: renderScopes.ALL });
    return snapshot();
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

  return {
    savePreset,
    applyPreset,
    deletePreset,
    applyMode,
    disableForChat,
    saveSettings,
    exportConfig,
    importConfig,
  };
}
