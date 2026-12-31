import { computeChatAnchor, resolveChatId, resolveChatScope } from '../core/chat-ready.js';
import { memoryStrategies } from '../core/workflow-mode.js';
import { unique } from '../shared/collections.js';
import { getHash, parseList, stripConfiguredTags } from '../shared/text.js';
import { getSummaryLevel } from '../summary/levels.js';
import { getFiniteMessageIds } from '../summary/source-metadata.js';
import { cleanFloorEvidenceText } from '../facts/evidence.js';
import { resolveFloorStoryTime } from '../facts/scene-frame.js';
import { buildSourceValidityScope } from '../memory/source-validity.js';
import { stripStoryConfigSecrets } from './configuration-service.js';
import { buildCarriedEconomySnapshot, hasActiveEconomyState, normalizeEconomyLedger, stripEconomyBlocks } from '../economy/index.js';
import {
  applyCharacterRenameAlignment,
  applyCrossStageFactsTransform,
  applyCrossStageJournalTransform,
  detectCharacterRenameCandidate,
  mergeCarriedFactsIntoState,
  mergeCarriedJournalIntoMeta,
  mergeCarriedSummariesList,
  normalizeCarryCutoffFloor,
  pruneCarriedFactsAfterFloor,
  pruneCarriedJournalAfterFloor,
  remapCarriedFactsPayload,
  summaryWithinCutoff,
} from './carry-over-mapper.js';

/**
 * Story Carry-Over Capsule & New-Chat Continuity Controller:
 * manages cross-card carry-over capsules (localStorage + memory fallback) and same-card
 * fresh-chat carry-over without ever touching the source chat history.
 * Accepts 6 cohesive domain ports instead of a flat 40-callback bag.
 */
export function createStoryCarryOverController({
  constants = {},
  env = {},
  store = {},
  summaries = {},
  runtime = {},
  emitters = {},
} = {}) {
  const { storageKey, capsuleKey, blockTypes, renderScopes } = constants;
  const {
    getCtx,
    getChat,
    getChatMetadata,
    getChatIdentity,
    getRecoveryStorage,
    hasOpenChat,
    isConflicted,
    isActivated,
    isRawStoredStateForeign,
    isChatReady,
    markLoadedIfSettled,
    markLoaded,
  } = env;
  const {
    ensureState,
    requireActive,
    getFacts,
    getActiveGlobalConfig,
    getConfigPayloadFromState,
    applySharedConfigToState,
    saveState,
    saveChatConditional,
    snapshot,
  } = store;
  const {
    scanBakemonoBlocks,
    getUnsummarizedStoryBlocks,
    getActiveEpicMemoryBlocks,
    getStageMemoryBlocks,
    generateStageBatchTasks,
    generateStageDraft,
    waitQueueIdle,
    commitDraft,
  } = summaries;
  const { readLiveMvuSnapshot, syncInjection, clearAllStoryPrompts } = runtime;
  const { recordStoryDiagnostic, emitStory, emitJournalCarriedOver, clone } = emitters;
  let memoryCarryCapsule = null;
  let cachedCarryCapsuleRaw = null;

  function readCarryOverCapsule() {
    const storage = getRecoveryStorage();
    if (storage) {
      try {
        const raw = storage.getItem(capsuleKey);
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
      storage.setItem(capsuleKey, serialized);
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
      try { storage.removeItem(capsuleKey); } catch { /* ignore */ }
    }
  }

  function inspectTargetExistingMemory(ctx = getCtx(), currentState = null) {
    const meta = ctx?.chatMetadata || null;
    const chatList = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const visibleMessages = chatList.filter(m => m && !m.is_system && String(m.mes || '').trim()).length;
    const rawStored = currentState || meta?.[storageKey] || null;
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
    const hasEconomy = Boolean(usableState?.economyLedger && hasActiveEconomyState(usableState.economyLedger));
    return {
      summaryCount,
      factCount,
      hasEconomy,
      hasMemory: summaryCount > 0 || factCount > 0 || hasEconomy,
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

    scanBakemonoBlocks({ persist: false, render: false });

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

    const eligibleChat = cutoffFloor !== null ? oldChat.slice(0, cutoffFloor + 1) : oldChat;
    const configPayload = getConfigPayloadFromState(state);
    const baseCarriedFacts = includeFacts
      ? (cutoffFloor !== null
        ? buildSourceValidityScope({ state, chat: oldChat, maxFloor: cutoffFloor }).buildScopedFactsState(clone(getFacts(state)))
        : clone(getFacts(state)))
      : null;
    const rawCarriedFacts = includeFacts
      ? pruneCarriedFactsAfterFloor(baseCarriedFacts, cutoffFloor)
      : null;
    const oldSourceChatId = String(oldIdentity || resolveChatId(oldCtx) || 'previous-chat').trim();
    const oldExcludeTags = state.scanRules?.excludeTags;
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

    const recentN = Math.max(0, Math.min(12, Math.round(Number(keepRecentMessages) || 0)));
    const tailEntries = recentN > 0
      ? eligibleChat
          .map((m, floorId) => ({ m, floorId }))
          .filter(({ m }) => m && !m.is_system && String(m.mes || '').trim())
          .slice(-recentN)
      : [];
    const tailFloorIdSet = new Set(tailEntries.map(e => e.floorId));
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
      ? {
          ...pruneCarriedJournalAfterFloor(clone(oldMeta.stIphonieJournal), cutoffFloor),
          extractedFloor: -1,
          updatedAt: Date.now(),
        }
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

  async function packCarryOverCapsule({
    includeFacts = true,
    includeSummaries = true,
    includeJournal = true,
    includeEconomy = true,
    uncoveredMode = 'carry',
    crossStage = true,
    maxFloor = null,
  } = {}) {
    if (!includeFacts && !includeSummaries && !includeJournal && !includeEconomy) {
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
    const carriedEconomy = includeEconomy ? (prepared.carriedEconomy || null) : null;
    const hasEconomy = Boolean(carriedEconomy);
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
      economy: carriedEconomy,
    };
    const persisted = writeCarryOverCapsule(capsulePayload);
    recordStoryDiagnostic('carry_capsule_packed', {
      summaryCount,
      factCount,
      hasJournal,
      crossStage: Boolean(crossStage),
      persisted,
    });
    emitStory({ scope: renderScopes.ALL, capsulePacked: true });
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

  async function applyCarryOverCapsule({
    includeSummaries = true,
    includeFacts = true,
    includeJournal = true,
    includeEconomy = true,
    overwriteEconomy = false,
    crossStage = undefined,
    mode = 'auto',
    alignCharacterName = false,
    keepCapsule = false,
  } = {}) {
    if (isConflicted()) throw new Error('检测到独立版「剧情剪辑台」正在运行，无法承接记忆');
    if (!hasOpenChat()) throw new Error('请先打开目标角色卡的聊天窗口再承接记忆');
    const capsule = readCarryOverCapsule();
    if (!capsule) throw new Error('当前没有待承接的前情记忆胶囊，请先在原角色卡中打包');
    markLoadedIfSettled();
    if (!isChatReady()) throw new Error('当前聊天正在载入中，请稍候几秒再试');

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
    const wantEconomy = Boolean(includeEconomy) && Boolean(capsule.economy && typeof capsule.economy === 'object');
    if (!wantSummaries && !wantFacts && !wantJournal && !wantEconomy) {
      throw new Error('请至少勾选一项胶囊内已有的记忆内容');
    }

    const hadStoryKey = Object.prototype.hasOwnProperty.call(meta, storageKey);
    const prevStorySnapshot = hadStoryKey ? clone(meta[storageKey]) : undefined;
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
        const curFacts = getFacts(nextState);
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
        const resetFacts = getFacts(nextState);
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

    let economyApplied = false;
    let economyPreserved = false;
    if (wantEconomy) {
      const targetHasActiveEconomy = Boolean(nextState.economyLedger && hasActiveEconomyState(nextState.economyLedger));
      if (effectiveMode === 'merge' && targetHasActiveEconomy && !overwriteEconomy) {
        economyPreserved = true;
      } else {
        nextState.economyLedger = normalizeEconomyLedger(clone(capsule.economy), {
          chatScope: getChatIdentity(),
        });
        economyApplied = true;
      }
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
      if (hadStoryKey) meta[storageKey] = prevStorySnapshot;
      else delete meta[storageKey];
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

    emitStory({ scope: renderScopes.ALL, carriedOver: true, capsuleApplied: true });
    if (journalToApply) {
      try { emitJournalCarriedOver?.(); } catch { /* ignore */ }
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
      economyApplied,
      economyPreserved,
      mode: effectiveMode,
      crossStage: effectiveCrossStage,
      renamedFrom,
      renamedTo,
      keptCapsule: shouldKeepCapsule,
    };
  }

  function clearCarryOverCapsule() {
    deleteCarryOverCapsule();
    recordStoryDiagnostic('carry_capsule_cleared', {});
    emitStory({ scope: renderScopes.ALL, capsuleCleared: true });
    return { cleared: true, snapshot: snapshot() };
  }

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

    markLoaded();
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
      markLoaded();
    }

    syncInjection();
    saveState({ skipHostSave: true });
    await saveChatConditional();
    emitStory({ scope: renderScopes.ALL, carriedOver: true });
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
    readCarryOverCapsule,
    writeCarryOverCapsule,
    deleteCarryOverCapsule,
    inspectTargetExistingMemory,
    getCarryOverCapsuleSummary,
    packCarryOverCapsule,
    applyCarryOverCapsule,
    clearCarryOverCapsule,
    carryOverToNewChat,
  };
}
