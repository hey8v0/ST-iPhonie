import { captureChronicle } from '../memory/story-state.js';
import { normalizeVariantKey } from '../memory/source-validity.js';
import { stageEconomyWrite } from '../core/persisted-chat-state.js';
import { normalizeChatId, resolveChatId } from '../core/chat-ready.js';
import { getHash } from '../shared/text.js';
import { extractMvuFromChat, parseMvuState } from '../../journal/mvu-parser.js';
import {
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
  syncMvuBindingSnapshots,
} from '../economy/index.js';

/**
 * Story Economy Runtime Controller: owns per-chat commit serialization, MVU snapshot sync,
 * atomic durable ledger persistence, floor turn ingestion, authority binding, pending review,
 * backup import/export, templates, and manual field locks.
 */
export function createStoryEconomyController({
  getCtx,
  getChat,
  getChatMetadata,
  getChatIdentity,
  isDisposed,
  isConflicted,
  isActivated,
  isChatReady,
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
  renderScopeAll,
  clone,
}) {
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
      if (isDisposed() || isConflicted() || !isChatReady()) {
        throw Object.assign(new Error('当前聊天尚未就绪或已切换，本次结算已中止'), { code: 'CHAT_SWITCHED' });
      }
      if (ownership?.hasOwner && !verifyCapturedOwnership(ownership).same) {
        throw Object.assign(new Error('当前聊天已切换，本次结算结果已丢弃，未写入新档'), { code: 'CHAT_SWITCHED' });
      }
      if (expectedChatScope && getChatIdentity() !== expectedChatScope) {
        throw Object.assign(new Error('当前聊天身份已变更，本次结算已中止'), { code: 'CHAT_SWITCHED' });
      }
      const live = ensureState();
      if (!isSameSaveState(state, live)) {
        throw Object.assign(new Error('当前聊天状态引用已变更，本次结算已中止'), { code: 'CHAT_SWITCHED' });
      }
      return live;
    };

    try {
      verifySameOwner();
      const saveRes = await saveChatConditional({
        requireDurable,
        stage: () => {
          const live = verifySameOwner();
          return stageEconomyWrite(live, nextLedger);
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
      const liveAfterSave = verifySameOwner();
      liveAfterSave.economyLedger = nextLedger;
      if (liveAfterSave !== state) state.economyLedger = nextLedger;
      try {
        saveState({ skipHostSave: true });
      } catch { /* WAL best-effort after durable save */ }
      syncInjection();
      scheduleEmit({ scope: renderScopeAll });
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
      if (!isSameSaveState(state, liveState) || getChatIdentity() !== chatScope) {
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

  return {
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
  };
}
