import { factFields, applyFactsUpdate, auditStaleFieldEvidence, cardMentions, cardTriggerHits, createCard, injectionBudget as budgetFor, editCard, isSentChatMessage, mergeCards, normalizeFacts, pruneIntegrated, removeCard, resolveConflict as settleConflict, sameSwipeVariant, seedTimelines, undoFactsUpdate } from '../facts/model.js';
import { adaptFactOutput } from '../facts/parser.js';
import { summarizeFactsChanges } from '../facts/diff.js';
import { buildLegacyImport, importCards } from '../facts/migration.js';
import { buildDeepFactsPrompt, buildFactsPrompt, effectiveFactsPrompt } from '../facts/prompt.js';
import { cleanFloorEvidenceText, selectBatchEvidenceExcerpts, selectEvidenceSnippets } from '../facts/evidence.js';
import { findPotentialDuplicateCards } from '../vector/ppr-graph.js';
import { storyTimeContext as defaultStoryTimeContext } from '../memory/story-state.js';
import { getHash, normalizeChineseWeekdays } from '../shared/text.js';
import { applyValidatedSummaryEnrichment, buildSummaryEnrichmentRequest, parseAndValidateSummaryEnrichment } from '../veins/llm-enrichment.js';

// 整理事实 runs on its own cadence, not the chapter's: once `everySummaries` new 剧情摘要 have gathered, or after
// the chat has been idle for `idleMinutes` with anything pending. Each run reads a batch of summaries not yet
// integrated (by summary id and text version, so a backfilled or edited summary gets its turn; the latest reply is
// left out while it can still be rerolled), rewrites the cards they touch, and records them as read. Results go
// through the summary task queue; the diff lands in facts.history for undo.
export function createFactsController({
    getState,
    getChat = () => [],
    saveState,
    persistFacts,
    enqueueSummaryTask,
    blockTypes,
    getBlockPlainText = value => String(value || ''),
    storyTimeContext = defaultStoryTimeContext,
    toastr = {},
    renderWorkbenchScope = () => {},
    workbenchRenderScopes = {},
    syncInjection = () => {},
    confirm = async () => true,
    persistSharedConfigurationFromState = () => {},
    createDraft = null,
    isChatReady = () => true,
    // Whether a summary's source floors are still the ones it was written from (summary-provenance); a stale one
    // is left for the user to rebuild rather than read into the cards.
    summaryStatus = () => ({ valid: true }),
    getSummaryGraph = () => undefined,
    // The older 剧情状态 projection and 表格 rows of the chat, for the one-time import.
    getLegacy = () => ({ projection: null, information: [], tables: [] }),
    // The model's context size in tokens (0 when it cannot be read), for the automatic injection budget.
    getContextTokens = () => 0,
    getUserName = () => '',
    getChatIdentity = () => '',
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = id => clearTimeout(id),
    now = () => new Date().toISOString(),
    ensureScannedBlocks = null,
    isSameSaveState = (expected, current) => expected === current,
    isGenerating = () => false,
    deepSettleMs = 6000,
    getCardEmbeddings = null,
    prepareCardEmbeddings = null,
    onFactsMutated = null,
} = {}) {
    // One request reads at most this many summaries; a longer backlog is worked through batch by batch.
    const maxBatch = 20;
    // An automatic batch that failed this often on the same material waits for the user instead of costing a request per message.
    const maxAutoFailures = 2;
    let idleTimer = null;
    let deepSettleTimer = null;
    const revisions = new WeakMap();
    // The text version of a summary: saved ones carry it; a block read from a reply is hashed once per content string.
    const revisionOf = item => {
        const content = String(item?.content || '');
        const cached = revisions.get(item);
        if (cached && cached.content === content) return cached.hash;
        const hash = getHash(content);
        if (item && typeof item === 'object') revisions.set(item, { content, hash });
        return hash;
    };
    const ms = value => { const parsed = Date.parse(String(value || '')); return Number.isFinite(parsed) ? parsed : NaN; };
    const resolveChatIdForState = target => {
        const liveId = typeof getChatIdentity === 'function' ? String(getChatIdentity() || '').trim() : '';
        return liveId || String(target?.chatId || '').trim();
    };

    function facts(state = getState()) {
        if (!state.facts || state.facts.version !== 1 || !Array.isArray(state.facts.cards)) state.facts = normalizeFacts(state.facts);
        const current = state.facts;
        // Chats consolidated per stage (v1.29–v1.33) carry the stages done, not a floor: the cursor starts after them.
        if (current.lastIntegratedFloor < 0 && current.doneStages.length) {
            const done = new Set(current.doneStages);
            const ends = (state.stageSummaries || []).filter(stage => done.has(stage.hash))
                .flatMap(stage => (stage.sourceMessageIds || []).map(Number).filter(Number.isInteger));
            if (ends.length) current.lastIntegratedFloor = Math.max(...ends);
        }
        // Chats from before v1.34.1 know only how far they got. Once the chat is loaded, every summary up to there is
        // recorded as integrated at its current text; while the chat is still loading nothing is judged, because an
        // empty chat would record nothing and then read everything again.
        if (current.integrated == null && isChatReady()) {
            current.integrated = {};
            if (current.lastIntegratedFloor >= 0) {
                for (const entry of summaryEntries(state)) if (entry.floorEnd != null && entry.floorEnd <= current.lastIntegratedFloor) current.integrated[entry.item.hash] = entry.revision;
            }
        }
        // Pre-v1.45 chats have no deepDoneStages: mark already-saved stage summaries once so loading an old chat never triggers sweeps on old chapters.
        if (current.deepDoneStages == null && isChatReady()) {
            current.deepDoneStages = [...new Set((state.stageSummaries || []).map(stage => stage?.hash).filter(Boolean))];
        }
        // Cards from before v1.36.0 get their 经过 from the history already there, once.
        if (current.timelineVersion !== 1) seedTimelines(current);
        return current;
    }

    const floorsOf = item => [...new Set([...(Array.isArray(item.sourceMessageIds) ? item.sourceMessageIds : []), item.messageId]
        .filter(v => v !== null && v !== '').map(Number).filter(value => Number.isInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER))];
    // The last reply can still be rerolled (SillyTavern swipes only the last message), so its summary waits.
    function openFloor() {
        const chat = getChat() || [];
        const last = chat.length - 1;
        return last > 0 && chat[last] && !chat[last].is_user ? last : -1;
    }

    // Every 剧情摘要 of the chat with its floors and text version: saved summaries and the summary blocks read from replies.
    function summaryEntries(state, excluded) {
        if (typeof ensureScannedBlocks === 'function'
            && isChatReady()
            && !state?.__detached
            && !(state?.blocks || []).some(block => block && !block.isGeneratedSummary)
            && (getChat()?.length || 0) > 0) {
            try { ensureScannedBlocks(state); } catch { /* ignore scan errors */ }
        }
        const byHash = new Map();
        for (const item of [...(state.storySummaries || []), ...(state.blocks || []).filter(b => b?.type === blockTypes.STORY && !b.isGeneratedSummary && b.sourceKind !== 'raw')]) {
            const isExternal = Boolean(item?.externalImport || item?.metadata?.externalImport);
            const floors = floorsOf(item);
            const entry = {
                item,
                floors,
                floorStart: floors.length ? Math.min(...floors) : null,
                floorEnd: floors.length ? Math.max(...floors) : null,
                revision: revisionOf(item),
            };
            if (!item?.hash || (!floors.length && !isExternal)) { excluded?.(entry, 'invalid'); continue; }
            if (!item.content) { excluded?.(entry, 'empty'); continue; }
            const prev = byHash.get(item.hash);
            if (prev) {
                const replace = (summaryStatus(state, prev.item)?.valid === false || !getBlockPlainText(prev.item.content).trim())
                    && summaryStatus(state, item)?.valid !== false && getBlockPlainText(item.content).trim();
                excluded?.(replace ? prev : entry, 'duplicate');
                if (!replace) continue;
            }
            byHash.set(item.hash, entry);
        }
        return [...byHash.values()];
    }

    function inspectSummaries(state = getState(), details = false) {
        const current = facts(state), open = openFloor(), graph = getSummaryGraph(state);
        const tasks = new Set((state.taskQueue || []).filter(t => t.kind === blockTypes.FACTS && ['queued','running'].includes(t.status)).flatMap(t => t.sourceHashes || []));
        const drafts = new Set((state.drafts || []).filter(d => d.kind === blockTypes.FACTS).flatMap(d => d.sourceHashes || []));
        const counts = {total:0, valid:0, integrated:0, unprocessed:0, revised:0, backfill:0, latest:0, invalid:0, task:0, draft:0, empty:0, duplicate:0, ready:0};
        const rows = [], pending = [];
        const note = (entry, reason) => {
            counts.total++;
            counts[reason]++;
            if (details) rows.push({hash:entry.item?.hash || '', floor:entry.floorEnd, reason});
        };
        const entries = summaryEntries(state, note);
        for (const entry of entries) {
            const {item, floorEnd, revision} = entry;
            if (summaryStatus(state, item, graph)?.valid === false) { note(entry, 'invalid'); continue; }
            const plain = getBlockPlainText(item.content).trim();
            if (!plain) { note(entry, 'empty'); continue; }
            counts.valid++;
            if (current.integrated?.[item.hash] === revision) { note(entry, 'integrated'); continue; }
            counts.unprocessed++;
            const revised = Object.hasOwn(current.integrated || {}, item.hash), backfill = floorEnd != null && floorEnd <= current.lastIntegratedFloor;
            if (revised) counts.revised++;
            if (backfill && !revised) counts.backfill++;
            const isExternal = Boolean(item?.externalImport || item?.metadata?.externalImport);
            const reason = tasks.has(item.hash) ? 'task' : drafts.has(item.hash) ? 'draft' : (!isExternal && floorEnd === open) ? 'latest' : 'ready';
            note(entry, reason);
            if (reason === 'ready' && current.integrated) pending.push({...entry, revised, backfill});
        }
        pending.sort((a,b) => a.floorEnd - b.floorEnd || a.floorStart - b.floorStart);
        const blocker = !isChatReady() || state.__detached || !current.integrated ? 'not_ready'
            : !current.settings.enabled ? 'disabled' : hasOpenTask(state) ? 'busy'
            : pending.length ? '' : counts.draft ? 'draft' : counts.latest ? 'latest'
            : counts.invalid ? 'invalid' : counts.empty ? 'empty' : counts.integrated ? 'integrated' : 'missing';
        const message = {not_ready:'聊天正在同步，请稍后重试', disabled:'剧情事实尚未开启', busy:'已有事实任务在队列中',
            draft:'有 ' + counts.draft + ' 条摘要等待确认，先查看草稿', latest:'最新一楼还可以重抽，收到下一条消息后再整理',
            invalid:'摘要来源已变化，请先核对失效摘要', empty:'摘要提取后正文为空，请检查读取和排除标签',
            integrated:'已有摘要都整理过了，没有新内容', missing:'没有找到剧情摘要，请先扫描或补写摘要'}[blocker] || '';
        return {pending, report:{counts, blocker, message, rows, cursor:current.lastIntegratedFloor, lastRunAt:current.lastRunAt}};
    }

    function pendingSummaries(state = getState()) {
        return inspectSummaries(state).pending;
    }

    // Blind-spot fallback only: summaries newer than `lastIntegratedFloor` whose source floors are all hidden (`is_system`)
    // and not covered by any stage/epic summary or generic story injection. Visible floors (including X-floor summary-only
    // regex setups) already follow right after the dynamically placed 剧情事实 block and are never duplicated here.
    function unconsolidatedSummaries(state = getState(), { coveredHashes = null, genericInjected = false, validityScope = null } = {}) {
        const current = facts(state);
        if (!current.settings.enabled || !current.integrated) return [];
        const chat = getChat() || [];
        const cursor = current.lastIntegratedFloor;
        const covered = coveredHashes instanceof Set ? coveredHashes : new Set(coveredHashes || []);
        const savedIds = genericInjected ? new Set((state.storySummaries || []).map(item => item?.hash).filter(Boolean)) : null;
        const graph = getSummaryGraph(state);
        return summaryEntries(state)
            .filter(entry => entry.floorEnd > cursor
                && current.integrated[entry.item.hash] !== entry.revision
                && !covered.has(entry.item.hash)
                && !(savedIds && savedIds.has(entry.item.hash))
                && entry.floors.every(floor => !isSentChatMessage(chat[floor]))
                && summaryStatus(state, entry.item, graph)?.valid !== false
                && (!validityScope || validityScope.isSummaryValidForUse(entry.item)))
            .sort((a, b) => a.floorEnd - b.floorEnd || a.floorStart - b.floorStart)
            .map(entry => ({ floorStart: entry.floorStart, floorEnd: entry.floorEnd, text: getBlockPlainText(entry.item.content).trim() }))
            .filter(item => item.text);
    }

    // `exceptTaskId`: the task whose result is being written is still marked running while the next batch is decided.
    function hasOpenTask(state = getState(), exceptTaskId = null) {
        return (state.taskQueue || []).some(task => task.kind === blockTypes.FACTS && task.id !== exceptTaskId && ['queued', 'running'].includes(task.status));
    }

    const batchSignature = entries => JSON.stringify(entries.map(entry => [entry.item.hash, entry.revision]));
    const stageBodyText = stage => {
        const plain = getBlockPlainText(stage?.content || '').trim();
        if (!plain) return '';
        if (/<details\b/i.test(plain)) {
            return plain
                .replace(/<\/?(?:bakemono|details)[^>]*>/gi, '')
                .replace(/<summary[^>]*>[\s\S]*?<\/summary>/gi, '')
                .replace(/<[^>]+>/g, '')
                .trim();
        }
        return plain;
    };
    function heldDeepStages(state, exceptTaskId = null) {
        const held = new Set();
        for (const task of state.taskQueue || []) {
            if (task.kind === blockTypes.FACTS && task.id !== exceptTaskId && ['queued', 'running'].includes(task.status)) {
                for (const hash of task.metadata?.factsDeepStages || []) held.add(hash);
                if (task.metadata?.factsDeepChunkProgress?.hash) held.add(task.metadata.factsDeepChunkProgress.hash);
            }
        }
        for (const draft of state.drafts || []) {
            if (draft.kind === blockTypes.FACTS) {
                for (const hash of draft.metadata?.factsDeepStages || []) held.add(hash);
                if (draft.metadata?.factsDeepChunkProgress?.hash) held.add(draft.metadata.factsDeepChunkProgress.hash);
            }
        }
        return held;
    }
    function emptyPendingDeepStages(state = getState()) {
        const current = facts(state);
        if (!Array.isArray(current.deepDoneStages)) return [];
        const done = new Set(current.deepDoneStages);
        const graph = getSummaryGraph(state);
        return (state.stageSummaries || [])
            .filter(stage => stage?.hash && stage.content && !done.has(stage.hash) && summaryStatus(state, stage, graph)?.valid !== false && !stageBodyText(stage));
    }
    function pendingDeepStages(state = getState(), { exceptTaskId = null } = {}) {
        const current = facts(state);
        if (!Array.isArray(current.deepDoneStages)) return [];
        const done = new Set(current.deepDoneStages), held = heldDeepStages(state, exceptTaskId);
        const graph = getSummaryGraph(state);
        return (state.stageSummaries || [])
            .filter(stage => stage?.hash && stage.content && !done.has(stage.hash) && !held.has(stage.hash) && summaryStatus(state, stage, graph)?.valid !== false && !!stageBodyText(stage))
            .sort((a, b) => Math.max(-1, ...floorsOf(a)) - Math.max(-1, ...floorsOf(b)));
    }
    // What the task queue compares before and after the request: the summaries (or stage summaries / borrowed sources for 深度整理) the task read.
    function sourceSignature(task, state = getState()) {
        if (task.metadata?.factsDeep) {
            const stages = new Map((state.stageSummaries || []).map(stage => [
                stage.hash,
                summaryStatus(state, stage)?.valid === false ? '__invalid__' : revisionOf(stage),
            ]));
            const readStages = Array.isArray(task.metadata?.factsDeepReadStages) && task.metadata.factsDeepReadStages.length
                ? task.metadata.factsDeepReadStages.map(item => item.hash)
                : (task.metadata?.factsDeepStages || []);
            const readSources = Array.isArray(task.metadata?.factsDeepReadSources)
                ? task.metadata.factsDeepReadSources.map(item => item?.hash).filter(Boolean)
                : [];
            if (readSources.length) {
                const graph = getSummaryGraph(state);
                const byHash = new Map(summaryEntries(state).map(entry => [
                    entry.item.hash,
                    summaryStatus(state, entry.item, graph)?.valid === false ? '__invalid__' : entry.revision,
                ]));
                return JSON.stringify({
                    stages: readStages.map(hash => [hash, stages.get(hash) ?? null]),
                    sources: readSources.map(hash => [hash, byHash.get(hash) ?? null]),
                });
            }
            return JSON.stringify(readStages.map(hash => [hash, stages.get(hash) ?? null]));
        }
        const byHash = new Map(summaryEntries(state).map(entry => [entry.item.hash, entry.revision]));
        return JSON.stringify((task.sourceHashes || []).map(hash => [hash, byHash.get(hash) ?? null]));
    }
    function failures(state, signature) {
        return (state.taskQueue || []).filter(task => task.kind === blockTypes.FACTS && task.status === 'failed' && task.metadata?.factsBatch === signature).length;
    }
    // Older material (backfilled or edited below the cursor) and new material never share a batch, so a batch's floors
    // say how old its material is and the cards' time order holds (see applyFactsUpdate).
    const selectBatch = (trigger, pending, every) => {
        const run = pending.findIndex(entry => !!entry.backfill !== !!pending[0]?.backfill);
        const same = run < 0 ? pending : pending.slice(0, run);
        return same.slice(0, trigger === 'auto' ? Math.max(1, every) : maxBatch);
    };
    // A request that ran into the output limit would run into it again, with a retry costing as much as the first try:
    // that batch, or a longer one starting with it, is not sent on its own.
    const overLimitTasks = state => (state.taskQueue || []).filter(task => task.kind === blockTypes.FACTS && task.status === 'failed' && task.errorCode === 'output_limit' && task.metadata?.factsBatch);
    const overLimit = (state, signature) => overLimitTasks(state).some(task => signature.startsWith(task.metadata.factsBatch.slice(0, -1)));
    // By hand it goes in half the size of what did not fit, when it starts where that batch did.
    function shrunkBatchSize(state, pending) {
        const start = `[${JSON.stringify([pending[0].item.hash, pending[0].revision])}`;
        const sizes = overLimitTasks(state).filter(task => task.metadata.factsBatch.startsWith(start)).map(task => Number(task.metadata.factsCount)).filter(count => count > 0);
        return sizes.length ? Math.max(1, Math.floor(Math.min(...sizes) / 2)) : 0;
    }
    // The automatic batch that is due but was given up on, for the page to explain: after the output limit, or repeated failures.
    function blockedBatch(state = getState()) {
        const current = facts(state);
        if (!current.integrated) return null;
        const pending = pendingSummaries(state);
        if (!pending.length) return null;
        const every = current.settings.everySummaries, due = !current.settings.stageOnly && pending.length >= every;
        const batch = selectBatch(due ? 'auto' : 'idle', pending, every), signature = batchSignature(batch);
        const count = failures(state, signature);
        const reason = overLimit(state, signature) ? 'output_limit' : due && count >= maxAutoFailures ? 'failures' : '';
        return reason ? { reason, failures: count, summaries: batch.length, floorFrom: batch[0].floorStart, floorTo: batch.at(-1).floorEnd } : null;
    }
    // A branch or deleted floors left the chat shorter than the consolidation got: the cards may hold what happened after.
    function chatShorterThanProgress(state = getState()) {
        const current = facts(state);
        const lastFloor = (getChat() || []).length - 1;
        return isChatReady() && lastFloor >= 0 && current.lastIntegratedFloor > lastFloor ? { cursor: current.lastIntegratedFloor, lastFloor } : null;
    }

    // What one result would change, computed on a copy; shown in 待确认 when results are held for review.
    function previewUpdate(current, parsed, { floorFrom = null, floorTo = null, taskId = null, sources = [], batchSourceTexts = null, deep = false, deepStages = [], deepChunkProgress = null, evidence = null, evidenceFloors = null, fingerprintForFloor = null } = {}) {
        const copy = structuredClone(current);
        return applyFactsUpdate(copy, parsed, { trigger: 'review', deep, floorFrom, floorTo, taskId, sources, batchSourceTexts, deepStages, deepChunkProgress, evidence, evidenceFloors, fingerprintForFloor, now: now() }) || { changes: [], warnings: [], reflectionAfter: null, floorTo, sources, deepStages };
    }

    // Build authorized floor -> summary plain-text map for semantic source verification inside applyFactsUpdate.
    function buildBatchSourceTexts(state, sources = []) {
        const map = new Map();
        const byHash = new Map(summaryEntries(state).map(entry => [entry.item.hash, entry]));
        for (const source of (Array.isArray(sources) ? sources : [])) {
            const entry = byHash.get(source?.hash);
            if (!entry) continue;
            const plain = getBlockPlainText(entry.item?.content || '').trim();
            if (!plain) continue;
            const fls = Array.isArray(entry.floors) && entry.floors.length
                ? entry.floors
                : (Number.isInteger(source?.floorEnd) ? [source.floorEnd] : []);
            for (const fl of fls) {
                const prev = map.get(fl) || '';
                map.set(fl, prev ? `${prev}\n${plain}` : plain);
            }
        }
        return map;
    }

    // The floors of a result's material that mention or trigger a card, read from the summaries themselves.
    function mentionFloorsFor(state, sources = []) {
        const byHash = new Map(summaryEntries(state).map(entry => [entry.item.hash, entry]));
        const texts = sources.map(source => ({ floor: source.floorEnd, text: getBlockPlainText(byHash.get(source.hash)?.item.content || '') }))
            .filter(item => Number.isInteger(item.floor) && item.text);
        return card => texts.filter(item => {
            if (cardMentions(card, item.text) > 0 || cardTriggerHits(card, item.text) > 0) return true;
            if (card?.kind !== 'thread') return false;
            const normText = normalizeChineseWeekdays(item.text);
            const parts = String(card.fields?.['参与者'] || '').split(/[与和跟同、,，/&+；;\s]+/).map(s => s.trim()).filter(s => s.length >= 2);
            const partHits = parts.filter(p => normText.includes(p)).length;
            if (parts.length >= 2 && partHits >= 2 && /(?:约|碰头|会面|见面|取消|改|推迟|延期)/.test(normText)) return true;
            const body = normalizeChineseWeekdays([card.fields?.['内容'], card.fields?.['期限']].filter(Boolean).join(' '));
            const cues = [...new Set([
                ...(body.match(/周[一二三四五六日]/g) || []),
                ...[...body.matchAll(/(?:在|于|到|去)([\u4e00-\u9fa5]{2,5}?)(?:碰头|见面|会面|喝茶|相见|相约|见)/g)].map(m => m[1]),
            ].filter(s => s && s.length >= 2))];
            const cueHits = cues.filter(c => normText.includes(c)).length;
            return cueHits >= 2 && /(?:约|碰头|会面|见面|取消|改|推迟|延期)/.test(normText);
        }).map(item => item.floor);
    }

    // Whether the summaries a result was made from are still there at the text that was read. A held result whose
    // material changed (an edit, a reroll that rewrote the summary, a deletion, a branch) must not be applied.
    function staleSources(state, sources = []) {
        if (!sources.length) return '';
        const byHash = new Map(summaryEntries(state).map(entry => [entry.item.hash, entry]));
        for (const source of sources) {
            const entry = byHash.get(source.hash);
            const where = Number.isInteger(source.floorEnd) ? `第 ${source.floorEnd} 楼` : '一条';
            if (!entry) return `${where}的摘要已经改写、重 roll 或删除`;
            if (entry.revision !== source.revision) return `${where}的摘要在整理之后改过`;
            if (summaryStatus(state, entry.item)?.valid === false) return `${where}的摘要来源失效了`;
        }
        return '';
    }

    function staleDeepStages(state, stageRevs = []) {
        if (!Array.isArray(stageRevs) || !stageRevs.length) return '';
        const byHash = new Map((state.stageSummaries || []).filter(s => s?.hash).map(stage => [stage.hash, stage]));
        for (const item of stageRevs) {
            if (!item?.hash) continue;
            const stage = byHash.get(item.hash);
            if (!stage) return '深度整理依赖的阶段总结已删除';
            if (item.revision && revisionOf(stage) !== item.revision) return '深度整理依赖的阶段总结在整理之后改过';
            if (summaryStatus(state, stage)?.valid === false) return '深度整理依赖的阶段总结来源失效了';
        }
        return '';
    }

    function floorVariantKey(msg) {
        if (!msg || typeof msg !== 'object') return '';
        const rawId = msg.swipe_id ?? msg.swipeId;
        if (Number.isInteger(rawId) && rawId >= 0) return `swipe:${rawId}`;
        if (typeof rawId === 'string' && /^\d+$/.test(rawId.trim())) return `swipe:${Number(rawId.trim())}`;
        if (Array.isArray(msg.swipes) && msg.swipes.length) {
            const idx = msg.swipes.indexOf(msg.mes);
            if (idx >= 0) return `swipe:${idx}`;
        }
        return 'swipe:0';
    }

    function evidenceFloorFingerprint(msg, excludeTags) {
        if (!msg || typeof msg.mes !== 'string') return null;
        const cleaned = cleanFloorEvidenceText(msg.mes, excludeTags);
        return { textHash: getHash(cleaned), swipeKey: floorVariantKey(msg), cleaned };
    }

    function revalidateDeepEvidence(state, evidenceSnapshot = null, fallbackFloors = null) {
        if (!Array.isArray(evidenceSnapshot)) {
            return { validEvidence: null, validEvidenceFloors: fallbackFloors, staleFloors: [] };
        }
        const chatList = getChat() || [];
        const excludeTags = state.scanRules?.excludeTags;
        const validEvidence = [];
        const staleFloors = [];
        for (const item of evidenceSnapshot) {
            if (!item || !Number.isInteger(item.floor)) continue;
            const msg = chatList[item.floor];
            const fp = evidenceFloorFingerprint(msg, excludeTags);
            if (!fp) {
                staleFloors.push(item.floor);
                continue;
            }
            if (item.textHash) {
                const variantChanged = typeof item.swipeKey === 'string' && !sameSwipeVariant(item.swipeKey, fp.swipeKey);
                if (fp.textHash !== item.textHash || variantChanged) {
                    staleFloors.push(item.floor);
                    continue;
                }
            } else if (item.text) {
                const probe = String(item.text).replace(/^…|…$/g, '').trim();
                if (probe && !fp.cleaned.includes(probe)) {
                    staleFloors.push(item.floor);
                    continue;
                }
            }
            validEvidence.push(item);
        }
        return {
            validEvidence,
            validEvidenceFloors: validEvidence.map(item => item.floor),
            staleFloors: [...new Set(staleFloors)].sort((a, b) => a - b),
        };
    }

    function splitStageTextChunks(plain, maxChars) {
        const textVal = String(plain || '').trim();
        const cap = Math.max(60, Math.floor(Number(maxChars) || 2000));
        if (!textVal) return [];
        if (textVal.length <= cap) return [textVal];
        const paragraphs = textVal.split(/\n+/).map(p => p.trim()).filter(Boolean);
        const pieces = [];
        const pushOversized = seg => {
            let rest = seg;
            while (rest.length > cap) {
                let cut = -1;
                for (const mark of ['。', '！', '？', '；', '\n', '!', '?', ';', '，', ',']) {
                    const idx = rest.lastIndexOf(mark, cap - 1);
                    if (idx >= Math.floor(cap * 0.45)) { cut = idx + 1; break; }
                }
                if (cut < 0) cut = cap;
                pieces.push(rest.slice(0, cut).trim());
                rest = rest.slice(cut).trim();
            }
            if (rest) pieces.push(rest);
        };
        let currentBuf = '';
        for (const para of paragraphs) {
            if (para.length > cap) {
                if (currentBuf) { pieces.push(currentBuf); currentBuf = ''; }
                pushOversized(para);
                continue;
            }
            if (currentBuf && currentBuf.length + para.length + 1 > cap) {
                pieces.push(currentBuf);
                currentBuf = para;
            } else {
                currentBuf = currentBuf ? `${currentBuf}\n${para}` : para;
            }
        }
        if (currentBuf) pieces.push(currentBuf);
        return pieces.filter(Boolean);
    }

    // Exact character-offset slicer for oversized stage summaries: starts directly at `startOffset` in `plain`
    // so changing `materialChars` mid-stage never skips or drops text at a chunk boundary.
    function sliceNextStageChunk(plain, startOffset, maxChars) {
        const textVal = String(plain || '');
        const total = textVal.length;
        let start = Math.max(0, Math.min(total, Number(startOffset) || 0));
        while (start < total && /\s/.test(textVal[start])) start++;
        if (start >= total) return { chunkText: '', startOffset: total, nextReadChars: total, remainingChunks: 0, done: true };
        const cap = Math.max(80, Math.floor(Number(maxChars) || 2000));
        const restLen = total - start;
        if (restLen <= cap) {
            return {
                chunkText: textVal.slice(start).trim(),
                startOffset: start,
                nextReadChars: total,
                remainingChunks: 0,
                done: true,
            };
        }
        const windowEnd = start + cap;
        const minCut = start + Math.floor(cap * 0.45);
        let cut = -1;
        const nlIdx = textVal.lastIndexOf('\n', windowEnd - 1);
        if (nlIdx >= minCut) {
            cut = nlIdx + 1;
        }
        if (cut < 0) {
            for (const mark of ['。', '！', '？', '；', '!', '?', ';', '，', ',']) {
                const idx = textVal.lastIndexOf(mark, windowEnd - 1);
                if (idx >= minCut) { cut = idx + 1; break; }
            }
        }
        if (cut < 0) cut = windowEnd;
        const chunkText = textVal.slice(start, cut).trim();
        let nextReadChars = cut;
        while (nextReadChars < total && /\s/.test(textVal[nextReadChars])) nextReadChars++;
        const done = nextReadChars >= total;
        const remainingChunks = done ? 0 : Math.max(1, Math.ceil((total - nextReadChars) / cap));
        return { chunkText, startOffset: start, nextReadChars, remainingChunks, done };
    }

    function selectDeepStageBatch(stages, materialChars, deepStageCursor = null) {
        const budget = Math.max(200, Number(materialChars) || 24000);
        const nonEmptyStages = (Array.isArray(stages) ? stages : [])
            .map(stage => ({ stage, plain: stageBodyText(stage) }))
            .filter(item => item.plain);
        const includedStages = [];
        const completedStages = [];
        const pieces = [];
        let chunkProgress = null;
        let used = 0;

        for (let idx = 0; idx < nonEmptyStages.length; idx++) {
            const { stage, plain } = nonEmptyStages[idx];
            const floors = floorsOf(stage);
            const range = !floors.length ? '' : Math.min(...floors) === Math.max(...floors) ? `第 ${floors[0]} 楼` : `第 ${Math.min(...floors)}–${Math.max(...floors)} 楼`;
            const header = `${range ? `${range}阶段总结` : '阶段总结'}`;
            const rev = revisionOf(stage);
            const cursor = deepStageCursor?.[stage.hash];
            const startOffset = cursor && cursor.revision === rev
                && Number.isInteger(cursor.readChars) && cursor.readChars > 0 && cursor.readChars < plain.length
                ? cursor.readChars
                : 0;

            // Oversized single stage summary (or resuming a partially read stage): advance by exact character offset
            // so reload, undo, and mid-stage budget adjustments never lose or skip any characters.
            if (!pieces.length && (plain.length > budget || startOffset > 0)) {
                const chunkCap = Math.max(80, budget - header.length - 24);
                const slice = sliceNextStageChunk(plain, startOffset, chunkCap);
                const pctStart = Math.min(99, Math.floor((slice.startOffset / Math.max(1, plain.length)) * 100));
                const pctEnd = slice.done ? 100 : Math.min(99, Math.max(pctStart + 1, Math.round((slice.nextReadChars / Math.max(1, plain.length)) * 100)));
                includedStages.push(stage);
                if (slice.done) completedStages.push(stage);
                pieces.push(`${header}（进度 ${pctStart}%–${pctEnd}%）：\n${slice.chunkText}`);
                chunkProgress = {
                    hash: stage.hash,
                    revision: rev,
                    prevReadChars: slice.startOffset,
                    nextReadChars: slice.nextReadChars,
                    totalChars: plain.length,
                    pctStart,
                    pctEnd,
                    done: slice.done,
                };
                return {
                    includedStages,
                    completedStages,
                    pieces,
                    chunkProgress,
                    remainingCount: slice.remainingChunks + (nonEmptyStages.length - 1),
                };
            }

            const piece = `${header}：\n${plain}`;
            if (pieces.length && used + piece.length + 2 > budget) break;
            used += piece.length + 2;
            includedStages.push(stage);
            completedStages.push(stage);
            pieces.push(piece);
        }
        return {
            includedStages,
            completedStages,
            pieces,
            chunkProgress,
            remainingCount: Math.max(0, nonEmptyStages.length - completedStages.length),
        };
    }

    function auditStaleEvidence(state = getState()) {
        const current = facts(state);
        const chatList = getChat() || [];
        const excludeTags = state?.scanRules?.excludeTags;
        const perAuditCache = new Map();
        return auditStaleFieldEvidence(current, floor => {
            if (!Number.isInteger(floor)) return null;
            if (perAuditCache.has(floor)) return perAuditCache.get(floor);
            const fp = evidenceFloorFingerprint(chatList[floor], excludeTags);
            perAuditCache.set(floor, fp);
            return fp;
        });
    }

    // One request over a run of pending summaries. Material longer than the budget is cut at a summary boundary;
    // `pendingTotal` is how many were pending, so the task can say how many are left. Each summary is labelled with
    // its floors; one older than the cursor (backfilled, or edited since it was read) is marked, and the model is
    // told not to turn the current state back to that time.
    const templateIsStock = state => effectiveFactsPrompt(state.generationPrompts?.facts) === effectiveFactsPrompt('');
    const canonicalJson = value => {
        if (value === null || typeof value !== 'object') return JSON.stringify(value);
        if (Array.isArray(value)) return '[' + value.map(item => item === undefined ? 'null' : canonicalJson(item)).join(',') + ']';
        const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
        return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
    };
    const factStamp = f => getHash(canonicalJson([f?.revision ?? 0, f?.cards || [], f?.reflection || null, f?.conflicts || [], f?.integrated ?? null, f?.deepStageCursor ?? null]));
    const fault = (code, message, stage = 'validation') => Object.assign(new Error(message), { code, stage });

    // Purely cosmetic / auxiliary metadata format hiccups that never alter fact assertions or merge/conflict semantics:
    // when manual review is off and valid fact updates exist, skip these automatically instead of interrupting players with raw JSON.
    const AUTO_SKIP_MINOR_QUARANTINE_CODES = new Set([
        'unknown_field_confidence', 'unknown_confidence', 'invalid_confidence', 'invalid_field_confidence',
        'unknown_evidence_field', 'invalid_causes', 'invalid_cause_floor',
        'invalid_relations', 'invalid_relation_item', 'invalid_relation_target', 'invalid_relation_rel',
    ]);

    function serializeQuarantinedOps(list = []) {
        return (Array.isArray(list) ? list : []).map(op => ({
            id: op.id,
            type: op.type,
            status: op.status,
            path: op.path,
            summary: op.summary,
            reason: op.reason,
            code: op.code,
            ...(op.raw !== undefined ? { raw: op.raw } : {}),
            ...(op.candidate ? { candidate: op.candidate } : {}),
        }));
    }

    function adaptAndValidate(rawResult, current, diagnostic, { deep = false, requireConfirmation = false, mode = 'smart' } = {}) {
        const adapted = adaptFactOutput(rawResult, {
            currentFacts: current,
            deep,
            requireConfirmation: Boolean(requireConfirmation),
            mode,
            diagnostic,
        });
        if (adapted.verdict === 'empty_unconfirmed') {
            throw fault('empty_update', '模型只返回空结果，未明确确认没有变化。保留本批材料，未推进进度。');
        }
        if (adapted.verdict === 'failed') {
            const first = adapted.quarantined[0];
            throw fault('invalid_fields', first?.reason || '返回了没有可用字段的卡片，未消费本批材料。请检查卡片类型和字段名。');
        }
        return adapted;
    }

    // Preview, direct write and later approval must agree when all proposals were filtered.
    function validateAppliedPlan(entry, diagnostic) {
        if (!diagnostic.empty && !entry?.changes?.length && !entry?.reflectionAfter && !entry?.resolvedConflicts?.length && !entry?.conflicts?.length
            && entry?.warnings?.length && entry.warnings.every(w => /已跳过|类型不明|找不到|模板占位/.test(w)))
            throw fault('invalid_fields', '没有可应用的事实，原有进度已保留。');
    }

    // Stage mutations on a copy. The host must acknowledge the same save before
    // publishing a successful result, scheduling follow-ups or injecting facts.
    async function commitFacts(state, next, {task, removeDraft, addDraft} = {}) {
        const current = state.facts;
        if (!isChatReady() || !isSameSaveState(state, getState())) throw fault('chat_switched', '聊天已切换，结果未写入。');
        const hasDraft = (targetState, draft) => Boolean(draft && Array.isArray(targetState?.drafts)
            && targetState.drafts.some(d => d === draft || (d?.id && draft.id && d.id === draft.id)));
        const dropDraft = (targetState, draft) => {
            if (!draft || !Array.isArray(targetState?.drafts)) return;
            targetState.drafts = targetState.drafts.filter(d => d !== draft && (!draft.id || d?.id !== draft.id));
        };
        if (addDraft) dropDraft(state, addDraft);
        if (persistFacts) {
            const initialLive = getState();
            const stamp = factStamp(current);
            const nextStamp = next ? factStamp(next) : '';
            const verify = ({ postSave = false } = {}) => {
                const live = getState();
                if (!live || !isChatReady() || !isSameSaveState(state, live))
                    throw fault('stale_facts', '正在保存时聊天或事实已变化，请重新检查。');
                const liveFacts = live.facts || current;
                const liveStamp = factStamp(liveFacts);
                const swappedWithStaged = postSave && live !== initialLive && (next ? liveStamp === nextStamp : liveStamp === stamp);
                if (liveStamp !== stamp && !swappedWithStaged)
                    throw fault('stale_facts', '正在保存时聊天或事实已变化，请重新检查。');
                if (removeDraft && !hasDraft(live, removeDraft) && !(postSave && live !== initialLive))
                    throw fault('stale_source', '草稿已移除。');
                if (task?.metadata?.sourceFingerprint && sourceSignature(task, live) !== task.metadata.sourceFingerprint)
                    throw fault('stale_source', '材料已改变，未应用旧结果。');
                if (task) checkMaterials(task, live);
                if (removeDraft) checkMaterials(removeDraft, live);
            };
            const result = await persistFacts(state, {next, task, removeDraft, addDraft}, verify);
            if (!result?.ok || !result.durable) throw fault('save_failed',result?.reason || '酒馆没有确认保存，未应用整理结果。','save');
        }
        const liveAfter = getState();
        const applyDraftsTo = target => {
            if (!target || typeof target !== 'object') return;
            target.drafts = Array.isArray(target.drafts) ? target.drafts : [];
            if (addDraft) {
                dropDraft(target, addDraft);
                target.drafts.unshift(addDraft);
            }
            if (removeDraft) dropDraft(target, removeDraft);
        };
        applyDraftsTo(state);
        if (next) {
            // Preserve references used by callers and the active projection.
            const prior = new Map(current.cards.map(c => [c.id,c]));
            for (const [index, card] of next.cards.entries()) {
                const original = prior.get(card.id);
                if (!original) continue;
                for (const k of Object.keys(original)) if (!(k in card)) delete original[k];
                next.cards[index] = Object.assign(original, card);
            }
            Object.assign(current,next);
            for (const k of Object.keys(current)) if (!(k in next)) delete current[k];
            state.facts = current;
        }
        if (liveAfter && liveAfter !== state && isSameSaveState(state, liveAfter)) {
            applyDraftsTo(liveAfter);
            if (next) liveAfter.facts = structuredClone(current);
        }
        if (task) task.metadata.persistence = persistFacts ? '已保存' : '已提交';
        if (!persistFacts) saveState();
    }

    function recordResult(task, entry, message, extra = {}) {
        const changes = entry?.changes || [];
        task.metadata.result = {
            message, changes:changes.length,
            added:changes.filter(c => c.created).length,
            edited:changes.filter(c => !c.created && Object.keys(c.after || {}).length).length,
            merged:changes.reduce((n,c) => n + (c.mergedFrom?.length || 0), 0),
            retired:changes.filter(c => c.statusAfter === 'retired' && c.statusBefore !== 'retired').length,
            ...(extra.repairs ? { repairs: extra.repairs } : {}),
            ...(extra.quarantined ? { quarantined: extra.quarantined } : {}),
        };
    }

    function enqueueBatch(entries, { trigger = 'auto', pendingTotal = entries.length, groupId, importScope } = {}) {
        const state = getState();
        const current = facts(state), settings = current.settings;
        auditStaleEvidence(state);
        const taken = [];
        let length = 0;
        for (const entry of entries.slice(0, maxBatch)) {
            const plain = getBlockPlainText(entry.item.content).trim();
            if (!plain) continue;
            if (taken.length && length + plain.length + 2 > settings.materialChars) break;
            length += plain.length + 2;
            taken.push({ ...entry, plain });
        }
        if (!taken.some(entry => entry.plain)) return null;
        const floors = taken.flatMap(entry => entry.floors);
        const floorFrom = floors.length ? Math.min(...floors) : null;
        const floorTo = floors.length ? Math.max(...floors) : null;
        const range = (from, to) => from == null ? '外部记忆' : `第 ${from === to ? from : from + '–' + to} 楼`;
        const older = taken.filter(entry => entry.floorEnd != null && entry.floorEnd <= current.lastIntegratedFloor);
        const note = older.length
            ? `（注意：标了“补写”或“改过”的 ${older.length} 条摘要早于已整理到的第 ${current.lastIntegratedFloor} 楼。卡片可能已有更晚的即时更新，这些材料只用来补充当时的信息或改正记错的地方，不要把处境、持有者等现状改回更早的样子。）\n\n`
            : '';
        const baseMaterial = note + taken.filter(entry => entry.plain)
            .map(entry => `${range(entry.floorStart, entry.floorEnd)}${entry.revised ? '（改过）' : entry.backfill ? '（补写）' : ''}：${entry.plain}`).join('\n\n');
        const chatList = getChat() || [];
        // On-demand, strictly budget-bounded raw-prose excerpts ONLY for high-impact batch floors
        // (ownership/custody, epistemic boundary, relationship/promise changes, or terse summaries). 0 extra requests.
        const excerptHeadroom = Math.max(0, Number(settings.materialChars || 24000) - baseMaterial.length - 80);
        const batchExcerpts = excerptHeadroom >= 120
            ? selectBatchEvidenceExcerpts(taken, chatList, {
                excludeTags: state.scanRules?.excludeTags,
                maxFloors: 3,
                perFloorChars: 240,
                maxTotalChars: Math.min(720, excerptHeadroom),
            })
            : [];
        const excerptBlock = batchExcerpts.length
            ? `\n\n【本批关键楼层原文核对节选（仅用于核实物品归属、人物知情、关系与约定，禁止编造未出现内容）】\n${batchExcerpts.map(ex => `- 第 ${ex.floor} 楼${ex.role || '正文'}${ex.reason ? `（${ex.reason}）` : ''}：${ex.text}`).join('\n')}`
            : '';
        const material = `${baseMaterial}${excerptBlock}`;
        const userName = String(getUserName() || [...chatList].reverse().find(m => m?.is_user && typeof m.name === 'string' && m.name.trim())?.name || '').trim();
        const sources = taken.map(entry => ({ hash: entry.item.hash, revision: entry.revision, floorEnd: entry.floorEnd }));
        const remaining = Math.max(0, pendingTotal - taken.length);
        const batchSig = batchSignature(taken);
        const maxTotalPromptChars = Math.max(6000, Number(settings.materialChars || 24000) + 12000);
        const effectiveTpl = effectiveFactsPrompt(state.generationPrompts?.facts);
        const allowEnrichmentByTpl = templateIsStock(state) || /<summaryEnrichment>/i.test(effectiveTpl);
        const draftPromptCheck = buildFactsPrompt(current, material, {
            template: effectiveTpl, timeContext: storyTimeContext(state), directory: true, userName });
        const enrichmentReq = allowEnrichmentByTpl
            ? buildSummaryEnrichmentRequest(state, taken, {
                basePromptChars: draftPromptCheck.prompt.length + String(draftPromptCheck.systemPrompt || '').length,
                maxTotalPromptChars,
                chat: chatList,
                chatId: resolveChatIdForState(state),
                batchStamp: batchSig,
            })
            : { included: false, reason: 'custom_template_incompatible', mode: 'none', promptAddendum: '', extraInputChars: 0, extraOutputBudgetChars: 0, estimatedInputTokensDelta: 0, requestMeta: null };
        const { prompt: basePrompt, systemPrompt, cardIds } = enrichmentReq.included
            ? buildFactsPrompt(current, material, {
                template: effectiveTpl, timeContext: storyTimeContext(state), directory: true, userName, allowEnrichmentBlock: true })
            : draftPromptCheck;
        const prompt = enrichmentReq.included ? `${basePrompt}${enrichmentReq.promptAddendum}` : basePrompt;
        return enqueueSummaryTask({
            kind: blockTypes.FACTS,
            label: `整理事实 · ${range(floorFrom, floorTo)} · ${taken.length} 条摘要${remaining ? ` · 还剩 ${remaining} 条` : ''}`,
            prompt, systemPrompt,
            sourceHashes: sources.map(source => source.hash),
            sourceMessageIds: [...new Set(taken.flatMap(entry => entry.floors))].sort((a, b) => a - b),
            trigger: `facts_${trigger}`,
            metadata: {
                groupId,
                ...(importScope ? { importScope } : {}),
                factsStamp: factStamp(current),
                requireConfirmation: templateIsStock(state),
                factsFloorFrom: floorFrom,
                factsFloorTo: floorTo,
                factsCount: taken.length,
                factsRemaining: remaining,
                factsCardIds: cardIds,
                factsSources: sources,
                factsBatch: batchSig,
                ...(batchExcerpts.length ? { batchEvidenceFloors: batchExcerpts.map(e => e.floor), batchEvidenceChars: excerptBlock.length } : {}),
                promptChars: prompt.length + String(systemPrompt || '').length,
                ...(enrichmentReq.included ? { summaryEnrichmentReq: enrichmentReq.requestMeta } : {}),
                ...(state.vectorMemory?.summaryVeinsEnabled === true ? { summaryEnrichmentBudgetReason: enrichmentReq.reason } : {}),
            },
            silent: trigger !== 'manual',
        });
    }

    // Sends one batch of what is pending: `auto` exactly everySummaries of them, idle and manual up to maxBatch.
    function runBatch(trigger, { state = getState(), exceptTaskId = null, pending = null, limit = 0, groupId, importScope } = {}) {
        if (hasOpenTask(state, exceptTaskId)) return null;
        const list = pending || scopedPending(state, importScope);
        if (!list.length) return null;
        const batch = selectBatch(trigger, list, facts(state).settings.everySummaries);
        const task = enqueueBatch(limit ? batch.slice(0, limit) : batch, { trigger, groupId, importScope, pendingTotal: list.length });
        if (task && isSameSaveState(state, getState())) saveState();
        return task;
    }

    // The automatic cadence: enough new summaries (auto), or anything pending once the chat went quiet (idle).
    function maybeRun({ trigger = 'auto', exceptTaskId = null } = {}) {
        if (!isChatReady()) return null;
        const state = getState();
        const settings = facts(state).settings;
        if (!settings.enabled || !settings.auto || hasOpenTask(state, exceptTaskId)) return null;
        if (!!settings.stageOnly !== (trigger === 'stage')) return null;
        let pending = pendingSummaries(state);
        if (trigger === 'stage') {
            // A slow model may finish after several more turns. Only drain chapters already saved.
            const covered = getSummaryGraph(state)?.coveredStoryHashes;
            if (!covered?.size) return null;
            pending = pending.filter(entry => covered.has(entry.item.hash));
        }
        if (!pending.length) return null;
        if (trigger === 'auto' && pending.length < settings.everySummaries) return null;
        const signature = batchSignature(selectBatch(trigger, pending, settings.everySummaries));
        if (failures(state, signature) >= maxAutoFailures || overLimit(state, signature)) return null;
        if (trigger === 'idle' && isGenerating()) {
            armIdle(state, 5000);
            return null;
        }
        return runBatch(trigger, { state, exceptTaskId, pending });
    }

    function clearIdle() {
        if (idleTimer != null) { clearTimer(idleTimer); idleTimer = null; }
        if (deepSettleTimer != null) { clearTimer(deepSettleTimer); deepSettleTimer = null; }
    }
    // The idle timer fires only for the chat it was set in; `delay` shortens the wait after a resume.
    function armIdle(state, delay = null) {
        if (idleTimer != null) { clearTimer(idleTimer); idleTimer = null; }
        const settings = facts(state).settings;
        if (!settings.enabled || !settings.auto || !(settings.idleMinutes > 0)) return;
        const wait = Number.isFinite(delay) ? Math.max(1000, delay) : settings.idleMinutes * 60 * 1000;
        idleTimer = setTimer(() => {
            idleTimer = null;
            if (!isSameSaveState(state, getState())) return;
            if (isGenerating()) {
                armIdle(state, 5000);
                return;
            }
            maybeRun({ trigger: 'idle' }) || maybeRunDeep();
        }, wait);
    }
    function armDeepSettle(state) {
        if (deepSettleTimer != null) { clearTimer(deepSettleTimer); deepSettleTimer = null; }
        const wait = Math.max(500, Number(deepSettleMs) || 6000);
        deepSettleTimer = setTimer(() => {
            deepSettleTimer = null;
            if (!isSameSaveState(state, getState())) return;
            maybeRunDeep();
        }, wait);
    }
    // A message sent or received is activity: the time is kept, live floor evidence is re-checked, and the idle timer starts over.
    function noteActivity() {
        const state = getState();
        facts(state).lastActivityAt = now();
        auditStaleEvidence(state);
        armIdle(state);
    }
    // After a reload, a chat switch or a return to the foreground. The browser timer may never have fired (phones
    // freeze background pages), so the idle check is made against the time of the last message instead; coming back
    // is not activity. Nothing runs while the chat is still loading.
    function resume() {
        if (!isChatReady()) return null;
        const state = getState();
        const current = facts(state), settings = current.settings;
        auditStaleEvidence(state);
        if (!settings.enabled || !settings.auto) { clearIdle(); return null; }
        if (!(settings.idleMinutes > 0)) {
            if (idleTimer != null) { clearTimer(idleTimer); idleTimer = null; }
            return maybeRunDeep();
        }
        const wait = settings.idleMinutes * 60 * 1000;
        const since = ms(current.lastActivityAt);
        if (!Number.isFinite(since)) { armIdle(state); return null; }
        const elapsed = ms(now()) - since;
        if (elapsed < wait) { armIdle(state, wait - elapsed); return null; }
        clearIdle();
        return maybeRun({ trigger: 'idle' }) || maybeRunDeep();
    }

    // A summary saved through the plugin (per-turn, inline, backfill, stage) may complete a batch or trigger a global deep sweep.
    function enqueueDeep(state, { trigger = 'deep', stages = [], cardEmbeddings = null, groupId } = {}) {
        const current = facts(state), settings = current.settings;
        const activeCards = current.cards.filter(card => card.status === 'active' && card.kind !== 'note');
        if (!activeCards.length) return null;
        // Re-check persisted fieldEvidence fingerprints against live chat floors before selecting evidence snippets.
        auditStaleEvidence(state);
        let pieces = [];
        let includedStages = [];
        let deepRemaining = 0;
        let deepStages = [];
        let deepReadStages = [];
        let deepReadSources = [];
        let deepChunkProgress = null;
        if (stages.length) {
            const batch = selectDeepStageBatch(stages, settings.materialChars, current.deepStageCursor);
            if (!batch.includedStages.length && trigger !== 'deep_manual') return null;
            includedStages = batch.includedStages;
            pieces = batch.pieces;
            deepRemaining = batch.remainingCount;
            deepChunkProgress = batch.chunkProgress;
            deepStages = batch.completedStages.map(stage => stage.hash);
            deepReadStages = includedStages.map(stage => ({ hash: stage.hash, revision: revisionOf(stage) }));
        } else {
            const budget = Math.max(200, Number(settings.materialChars) || 24000);
            const graph = getSummaryGraph(state);
            const bgStages = (state.stageSummaries || [])
                .filter(stage => stage?.hash && stage.content && summaryStatus(state, stage, graph)?.valid !== false && !!stageBodyText(stage))
                .slice(-2);
            let used = 0;
            for (const stage of [...bgStages].reverse()) {
                const plain = stageBodyText(stage);
                if (!plain) continue;
                const floors = floorsOf(stage);
                const range = !floors.length ? '' : Math.min(...floors) === Math.max(...floors) ? `第 ${floors[0]} 楼` : `第 ${Math.min(...floors)}–${Math.max(...floors)} 楼`;
                const header = `${range ? `${range}阶段总结` : '阶段总结'}`;
                let piece = `${header}：\n${plain}`;
                if (pieces.length && used + piece.length + 2 > budget) break;
                if (!pieces.length && piece.length > budget) {
                    const chunks = splitStageTextChunks(plain, Math.max(160, budget - header.length - 16));
                    piece = `${header}（节选最新段）：\n${chunks.at(-1)}`;
                }
                used += piece.length + 2;
                includedStages.unshift(stage);
                pieces.unshift(piece);
            }
            deepReadStages = includedStages.map(stage => ({ hash: stage.hash, revision: revisionOf(stage) }));
        }
        if (!pieces.length) {
            const graph = getSummaryGraph(state);
            const recent = summaryEntries(state).filter(entry => summaryStatus(state, entry.item, graph)?.valid !== false)
                .sort((a, b) => a.floorEnd - b.floorEnd).slice(-8);
            const budget = Math.max(200, Number(settings.materialChars) || 24000);
            let used = 0;
            for (const entry of [...recent].reverse()) {
                const plain = stageBodyText(entry.item);
                if (!plain) continue;
                const floorLabel = entry.floorStart == null ? '外部记忆' : `第 ${entry.floorStart === entry.floorEnd ? entry.floorEnd : `${entry.floorStart}–${entry.floorEnd}`} 楼`;
                let line = `${floorLabel}：${plain}`;
                if (pieces.length && used + line.length + 2 > budget) break;
                if (!pieces.length && line.length > budget) {
                    const clipPrefix = `${floorLabel}（节选最新段）：`;
                    const clipCap = Math.max(60, budget - clipPrefix.length);
                    const chunks = splitStageTextChunks(plain, clipCap);
                    line = `${clipPrefix}${chunks.at(-1) || plain.slice(-clipCap)}`;
                }
                used += line.length + 2;
                pieces.unshift(line);
                deepReadSources.unshift({ hash: entry.item.hash, revision: entry.revision, floorEnd: entry.floorEnd });
            }
        }
        const sigItems = deepReadStages.map(item => [item.hash, item.revision, deepChunkProgress?.hash === item.hash ? deepChunkProgress.prevReadChars : -1]);
        const signature = `deep:${JSON.stringify(sigItems)}`;
        const horizon = current.lastIntegratedFloor >= 0 ? current.lastIntegratedFloor : null;
        const chatList = getChat() || [];
        const userName = String(getUserName() || [...chatList].reverse().find(m => m?.is_user && typeof m.name === 'string' && m.name.trim())?.name || '').trim();
        const evidence = selectEvidenceSnippets(current, chatList, { excludeTags: state.scanRules?.excludeTags });
        let resolvedEmbeddings = cardEmbeddings;
        if (!resolvedEmbeddings && typeof getCardEmbeddings === 'function') {
            try { resolvedEmbeddings = getCardEmbeddings(state) || null; } catch { resolvedEmbeddings = null; }
        }
        const duplicateHints = findPotentialDuplicateCards(current, { cardEmbeddings: resolvedEmbeddings, maxPairs: 6 });
        const { prompt, systemPrompt, cardIds, briefCount, evidenceFloors, duplicateHintCount, openConflictCount, dormantThreadCount } = buildDeepFactsPrompt(current, pieces.join('\n\n'), {
            currentFloor: current.lastIntegratedFloor,
            stableFloor: chatList.length - (openFloor() >= 0 ? 2 : 1),
            stageRange: includedStages.map(s => floorsOf(s)).filter(a => a.length).map(a => Math.min(...a) + "–" + Math.max(...a)).join("、"),
            timeContext: storyTimeContext(state),
            evidence,
            duplicateHints,
            userName,
        });
        const labelBits = [
            `${cardIds.length} 张卡片${briefCount ? "，其中 " + briefCount + " 张仅简表" : ""}`,
            deepChunkProgress ? `进度 ${deepChunkProgress.pctStart ?? 0}%–${deepChunkProgress.pctEnd ?? 100}%` : '',
            evidenceFloors.length ? `原文核查 ${evidenceFloors.length} 处` : '',
            openConflictCount ? `冲突 ${openConflictCount}` : '',
            duplicateHintCount ? `疑似重卡 ${duplicateHintCount}` : '',
            dormantThreadCount ? `沉睡线索 ${dormantThreadCount}` : '',
        ].filter(Boolean).join(' · ');
        const evidenceSnapshot = evidence.map(item => {
            const fp = evidenceFloorFingerprint(chatList[item.floor], state.scanRules?.excludeTags);
            return {
                floor: item.floor,
                reason: item.reason,
                text: item.text,
                ...(fp ? { textHash: fp.textHash, swipeKey: fp.swipeKey } : {}),
            };
        });
        const task = enqueueSummaryTask({
            kind: blockTypes.FACTS,
            label: `深度整理 · 全局对账（${labelBits}）`,
            prompt, systemPrompt,
            sourceHashes: [],
            sourceStageHashes: deepStages,
            sourceMessageIds: [...new Set([...includedStages.flatMap(floorsOf), ...evidenceFloors])].sort((a, b) => a - b),
            trigger: trigger === 'deep_manual' ? 'facts_deep_manual' : 'facts_deep',
            metadata: {
                factsDeep: true,
                groupId, factsStamp:factStamp(current), factsBriefCount:briefCount, requireConfirmation:true,
                factsDeepStages: deepStages,
                ...(deepReadStages.length ? { factsDeepStageRevs: deepReadStages, factsDeepReadStages: deepReadStages } : {}),
                ...(deepReadSources.length ? { factsDeepReadSources: deepReadSources } : {}),
                ...(deepChunkProgress ? { factsDeepChunkProgress: deepChunkProgress } : {}),
                ...(deepRemaining ? { factsDeepRemaining: deepRemaining } : {}),
                ...(evidenceFloors.length ? { factsEvidenceFloors: evidenceFloors } : {}),
                ...(evidenceSnapshot.length ? { factsEvidence: evidenceSnapshot } : {}),
                ...(duplicateHintCount ? { factsDuplicateHints: duplicateHintCount } : {}),
                ...(openConflictCount ? { factsOpenConflicts: openConflictCount } : {}),
                ...(dormantThreadCount ? { factsDormantThreads: dormantThreadCount } : {}),
                factsFloorFrom: horizon, factsFloorTo: horizon, factsCardIds: cardIds, factsBatch: signature,
                promptChars: prompt.length + String(systemPrompt || '').length,
            },
            silent: trigger !== 'deep_manual',
        });
        if (task && isSameSaveState(state, getState())) saveState();
        return task;
    }

    function maybeRunDeep({ exceptTaskId = null, deferIfGenerating = true } = {}) {
        if (!isChatReady()) return null;
        const state = getState();
        const current = facts(state), settings = current.settings;
        if (!settings.enabled || !settings.auto || settings.stageOnly || !settings.deepAuto || hasOpenTask(state, exceptTaskId)) return null;
        if (!current.cards.some(card => card.status === 'active' && card.kind !== 'note')) return null;
        const stages = pendingDeepStages(state, { exceptTaskId });
        if (!stages.length) {
            const empties = emptyPendingDeepStages(state);
            if (empties.length) {
                const names = empties.slice(0, 2).map(s => s.title || `第 ${Math.min(...(floorsOf(s).length ? floorsOf(s) : [0]))} 楼阶段总结`).join('、');
                renderWorkbenchScope(workbenchRenderScopes.DRAFTS, `阶段总结「${names}」缺少正文内容，已跳过自动深度整理。`);
            }
            return null;
        }
        const batch = selectDeepStageBatch(stages, settings.materialChars, current.deepStageCursor);
        if (!batch.includedStages.length) return null;
        const signature = `deep:${JSON.stringify(batch.includedStages.map(stage => [stage.hash, revisionOf(stage), batch.chunkProgress?.hash === stage.hash ? batch.chunkProgress.prevReadChars : -1]))}`;
        if (failures(state, signature) >= maxAutoFailures || overLimit(state, signature)) return null;
        if (deferIfGenerating && isGenerating()) {
            armDeepSettle(state);
            return null;
        }
        if (deepSettleTimer != null) { clearTimer(deepSettleTimer); deepSettleTimer = null; }
        return enqueueDeep(state, { trigger: 'deep', stages });
    }

    function onSummaryCommitted(summary) {
        if (facts(getState()).settings.stageOnly && summary?.type === blockTypes.STAGE) {
            return maybeRun({ trigger: 'stage' });
        }
        const shallow = maybeRun({ trigger: 'auto' });
        if (shallow) return shallow;
        if (summary?.type === blockTypes.STAGE) return maybeRunDeep();
        return null;
    }

    async function runDeepManual() {
        const state = getState();
        const current = facts(state);
        if (!current.settings.enabled) {
            toastr.info?.('先在这一页打开"记录剧情事实"。', '剧情剪辑台');
            return null;
        }
        if (hasOpenTask(state)) { toastr.info?.('已经有一个整理任务在队列里。', '剧情剪辑台'); return null; }
        const activeCount = current.cards.filter(card => card.status === 'active' && card.kind !== 'note').length;
        if (!activeCount) {
            toastr.info?.('还没有在场卡片可以做深度整理，先整理一批剧情摘要吧。', '剧情剪辑台');
            return null;
        }
        const stages = pendingDeepStages(state);
        let cardEmbeddings = null;
        if (typeof prepareCardEmbeddings === 'function') {
            try { cardEmbeddings = await prepareCardEmbeddings(state); } catch { cardEmbeddings = null; }
        }
        if (!isSameSaveState(state, getState())) return null;
        if (hasOpenTask(getState())) { toastr.info?.('已经有一个整理任务在队列里。', '剧情剪辑台'); return null; }
        const task = enqueueDeep(getState(), { trigger: 'deep_manual', stages, cardEmbeddings });
        if (task && isSameSaveState(state, getState())) {
            const message = "已加入队列 · " + task.label;
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, message);
            toastr.info?.(message, '剧情剪辑台');
        }
        return task;
    }

    // 整理事实 by hand: up to maxBatch now; the rest follows batch by batch through the queue (pause the queue to stop),
    // except with 先审再用, where the next batch waits until this one is applied or discarded.
    function scopedPending(state, importScope) {
        const pending = pendingSummaries(state);
        if (!importScope) return pending;
        const ids = new Set(importScope);
        return pending.filter(entry => ids.has(entry.item.id));
    }

    async function runManual(importScope = null) {
        const state = getState();
        if (!facts(state).settings.enabled) {
            toastr.info?.('先在这一页打开"记录剧情事实"。', '剧情剪辑台');
            return null;
        }
        if (hasOpenTask(state)) { toastr.info?.('已经有一个整理任务在队列里。', '剧情剪辑台'); return null; }
        const pending = scopedPending(state, importScope);
        if (!pending.length) {
            toastr.info?.('没有新的剧情摘要要整理；最新一楼会等下一条消息后再算。', '剧情剪辑台');
            return null;
        }
        const task = runBatch('manual', { state, pending, importScope, limit: shrunkBatchSize(state, pending) });
        if (task && isSameSaveState(state, getState())) {
            const { factsCount: count, factsRemaining: remaining } = task.metadata;
            const message = !remaining ? `已加入整理：${count} 条摘要。`
                : facts(state).settings.review ? `已加入整理：本次 ${count} 条，还剩 ${remaining} 条。先审再用时一次只整理一批，这批确认后再点一次。`
                : `已加入整理：本次 ${count} 条，还剩 ${remaining} 条会接着排；想停就在队列里暂停。`;
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, message);
            toastr.info?.(message, '剧情剪辑台');
        }
        return task;
    }

    function checkMaterials(task,state) {
        const meta = task.metadata || {};
        const stale = staleSources(state, meta.factsSources) || staleDeepStages(state, meta.factsDeepReadStages || meta.factsDeepStageRevs)
            || staleSources(state, meta.factsDeepReadSources);
        if (stale) throw fault('stale_source', stale + '，请重新整理。');
        if (meta.factsStamp && revalidateDeepEvidence(state,meta.factsEvidence).staleFloors.length)
            throw fault('stale_evidence','原文证据版本已变化，请重新对账。');
    }

    // The queue hands the model's reply here; fatal syntax or zero-valid results fail the task and change nothing.
    // Mixed valid + questionable results never silently drop questionable ops or advance cursors: they route to a warning review draft.
    async function handleTaskResult(rawResult, task, { local = false, mode = 'smart' } = {}) {
        const state = getState();
        task.metadata = { ...(task.metadata || {}), replyChars: String(rawResult || '').length };
        const diagnostic = task.metadata.parse = {};
        const current = facts(state);
        const isDeep = !!task.metadata?.factsDeep;
        const compatMode = mode || task.metadata?.factsCompatMode || 'smart';
        task.metadata.phase = '解析';
        if (current.history.some(e => e.taskId === task.id && !e.undone)) throw fault('duplicate', '本批已应用，未重复写入。');
        if (task.metadata.factsStamp && task.metadata.factsStamp !== factStamp(current))
            throw fault('stale_facts', '整理期间卡片或反思已更新，请使用当前材料重新整理。');
        const adapted = adaptAndValidate(rawResult, current, diagnostic, {
            deep: isDeep,
            requireConfirmation: task.metadata.requireConfirmation,
            mode: compatMode,
        });
        const parsed = adapted.plan;
        task.metadata.phase = '校验';
        const floorTo = Number.isInteger(task.metadata?.factsFloorTo) ? task.metadata.factsFloorTo : null;
        const floorFrom = Number.isInteger(task.metadata?.factsFloorFrom) ? task.metadata.factsFloorFrom : null;
        const sources = Array.isArray(task.metadata?.factsSources) ? task.metadata.factsSources : [];
        const deepStages = Array.isArray(task.metadata?.factsDeepStages) ? task.metadata.factsDeepStages : [];
        const deepReadStages = Array.isArray(task.metadata?.factsDeepReadStages) ? task.metadata.factsDeepReadStages : (Array.isArray(task.metadata?.factsDeepStageRevs) ? task.metadata.factsDeepStageRevs : []);
        const deepReadSources = Array.isArray(task.metadata?.factsDeepReadSources) ? task.metadata.factsDeepReadSources : [];
        const deepChunkProgress = task.metadata?.factsDeepChunkProgress || null;
        const deepRemaining = Number(task.metadata?.factsDeepRemaining) || 0;
        const rawEvidence = Array.isArray(task.metadata?.factsEvidence) ? task.metadata.factsEvidence : null;
        const rawEvidenceFloors = Array.isArray(task.metadata?.factsEvidenceFloors) ? task.metadata.factsEvidenceFloors : null;
        const { validEvidence: evidence, validEvidenceFloors: evidenceFloors, staleFloors } = isDeep
            ? revalidateDeepEvidence(state, rawEvidence, rawEvidenceFloors)
            : { validEvidence: rawEvidence, validEvidenceFloors: rawEvidenceFloors, staleFloors: [] };
        const stale = staleSources(state, sources) || staleDeepStages(state, deepReadStages) || staleSources(state, deepReadSources);
        if (stale) throw fault('stale_source', stale + '，未写入。');
        if (staleFloors.length && task.metadata.factsStamp) throw fault('stale_evidence', '原文版本已经改变，请重新对账。');
        const remaining = Number(task.metadata?.factsRemaining) || 0;
        const floorFingerprint = floor => evidenceFloorFingerprint((getChat() || [])[floor], state.scanRules?.excludeTags);
        const batchSourceTexts = buildBatchSourceTexts(state, sources);
        const hasMinorOnlyQuarantine = Boolean(
            !current.settings.review
            && adapted.verdict === 'partial_review'
            && adapted.hasValidMutations
            && adapted.quarantined.length > 0
            && adapted.quarantined.every(op => AUTO_SKIP_MINOR_QUARANTINE_CODES.has(op.code)),
        );
        const needsQuarantineReview = adapted.verdict === 'partial_review' && adapted.quarantined.length > 0 && !hasMinorOnlyQuarantine;
        if (needsQuarantineReview && !createDraft) {
            throw fault('needs_review', `结果包含 ${adapted.quarantined.length} 条存疑操作（${adapted.quarantined[0]?.reason || '待核对'}），当前无草稿审核入口，未自动写入。`);
        }
        if ((current.settings.review || needsQuarantineReview) && createDraft) {
            const preview = previewUpdate(current, parsed, { floorFrom, floorTo, taskId: task.id, sources, batchSourceTexts, deep: isDeep, deepStages, deepChunkProgress: isDeep ? deepChunkProgress : null, evidence, evidenceFloors, fingerprintForFloor: floorFingerprint });
            validateAppliedPlan(preview, diagnostic);
            if (staleFloors.length) preview.warnings = [...(preview.warnings || []), `第 ${staleFloors.join('、')} 楼正文或回复版本已变化，基于该楼的自动裁决未生效，请重新核查`];
            const serializedQuarantined = serializeQuarantinedOps(adapted.quarantined);
            const draft = createDraft({
                kind: blockTypes.FACTS,
                content: typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult, null, 2),
                sourceHashes: task.sourceHashes || [],
                sourceStageHashes: deepStages,
                sourceMessageIds: [],
                prompt: task.prompt,
                trigger: task.trigger,
                metadata: {
                    requireConfirmation: task.metadata.requireConfirmation,
                    factsStamp: task.metadata.factsStamp,
                    queueTaskId: task.id,
                    factsDeep: isDeep,
                    factsDeepStages: deepStages,
                    ...(deepReadStages.length ? { factsDeepStageRevs: deepReadStages, factsDeepReadStages: deepReadStages } : {}),
                    ...(deepReadSources.length ? { factsDeepReadSources: deepReadSources } : {}),
                    ...(deepChunkProgress ? { factsDeepChunkProgress: deepChunkProgress } : {}),
                    ...(deepRemaining ? { factsDeepRemaining: deepRemaining } : {}),
                    factsFloorFrom: floorFrom,
                    factsFloorTo: floorTo,
                    factsSources: sources,
                    ...(evidenceFloors?.length ? { factsEvidenceFloors: evidenceFloors } : {}),
                    ...(evidence?.length ? { factsEvidence: evidence } : {}),
                    factsPreview: preview,
                    factsRevision: current.revision,
                    factsCompatMode: compatMode,
                    factsValidCount: adapted.validOps.length,
                    ...(adapted.repairs.length ? { factsRepairs: adapted.repairs } : {}),
                    ...(serializedQuarantined.length ? { factsQuarantined: serializedQuarantined, factsPartialReview: true } : {}),
                    ...(task.metadata?.summaryEnrichmentReq ? { summaryEnrichmentReq: task.metadata.summaryEnrichmentReq, summaryEnrichmentBatchStamp: String(task.metadata.factsBatch || '') } : {}),
                    suggestedTitle: needsQuarantineReview ? `${task.label} · 含 ${serializedQuarantined.length} 项待审` : task.label,
                    lockTitle: true,
                },
            });
            task.metadata = {
                ...(task.metadata || {}),
                factsDraftId: draft.id,
                factsChanges: preview.changes.length,
                ...(adapted.repairs.length ? { factsRepairsCount: adapted.repairs.length } : {}),
                ...(serializedQuarantined.length ? { factsQuarantinedCount: serializedQuarantined.length } : {}),
            };
            await commitFacts(state, null, { task, addDraft: draft });
            delete task.metadata.factsEvidence;
            delete task.metadata.summaryEnrichmentReq;
            task.metadata.result = {
                message: needsQuarantineReview
                    ? `已保留 ${adapted.validOps.length} 项有效提案并隔离 ${serializedQuarantined.length} 项存疑操作，等待审核`
                    : '已生成待确认草稿，尚未应用到记忆',
                ...(adapted.repairs.length ? { repairs: adapted.repairs.length } : {}),
                ...(serializedQuarantined.length ? { quarantined: serializedQuarantined.length } : {}),
            };
            const scopeMsg = needsQuarantineReview
                ? `${isDeep ? '深度整理' : '整理'}结果有 ${serializedQuarantined.length} 条存疑操作已隔离，保留的有效改动（${summarizeFactsChanges(preview)}）已进入草稿待审核。`
                : `${isDeep ? '深度整理' : '整理'}结果已进入待确认：${summarizeFactsChanges(preview)}。${remaining ? `还有 ${remaining} 条摘要等这批确认后再整理。` : ''}`;
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, scopeMsg);
            return draft;
        }
        const entryTrigger = isDeep ? (task.trigger === 'facts_deep_manual' ? 'deep_manual' : 'deep') : (task.trigger === 'facts_manual' ? 'manual' : 'facts');
        const nextFacts = structuredClone(current);
        const entry = applyFactsUpdate(nextFacts, parsed, { trigger: entryTrigger, deep: isDeep, deepStages, deepChunkProgress: isDeep ? deepChunkProgress : null, floorFrom, floorTo, taskId: task.id, sources, batchSourceTexts, mentionFloors: mentionFloorsFor(state, sources), evidence, evidenceFloors, fingerprintForFloor: floorFingerprint, now: now() });
        if (entry && hasMinorOnlyQuarantine) {
            const skippedMinor = serializeQuarantinedOps(adapted.quarantined);
            entry.skippedQuarantined = skippedMinor.map(q => ({ path: q.path, type: q.type, summary: q.summary, reason: q.reason, code: q.code }));
            entry.warnings.push(`已自动跳过 ${skippedMinor.length} 处辅助格式异常，其余有效记忆已正常保存`);
        }
        const chunkAdvanced = !!(isDeep && deepChunkProgress && entry && !entry.noOp);
        if (entry && staleFloors.length) entry.warnings.push(`第 ${staleFloors.join('、')} 楼正文或回复版本在整理期间已变化，基于该楼的自动裁决未应用，请重新核查`);
        validateAppliedPlan(entry, diagnostic);
        pruneIntegrated(nextFacts, summaryEntries(state).map(item => item.item.hash));
        task.metadata.phase = '保存';
        await commitFacts(state, nextFacts, { task });
        task.metadata = {
            ...task.metadata,
            factsChanges: entry?.changes.length || 0,
            factsWarnings: entry?.warnings || [],
            ...(adapted.repairs.length ? { factsRepairsCount: adapted.repairs.length } : {}),
        };
        delete task.metadata.factsEvidence;
        const postCommitState = getState();
        if (!isSameSaveState(state, postCommitState)) return entry;
        const liveTask = postCommitState !== state
            ? (postCommitState.taskQueue || []).find(t => t && t.id === task.id)
            : null;
        if (liveTask) {
            liveTask.metadata = { ...(liveTask.metadata || {}), ...task.metadata };
            delete liveTask.metadata.factsEvidence;
        }
        // Phase 4C: Parse & apply optional piggybacked summary enrichment in a strict fault-isolated block.
        // Failure here NEVER rolls back valid facts, NEVER overwrites original summaries, NEVER retries or stalls the queue!
        if (task.metadata?.summaryEnrichmentReq) {
            try {
                const enrichVerdict = parseAndValidateSummaryEnrichment(
                    rawResult,
                    task.metadata.summaryEnrichmentReq,
                    postCommitState,
                    {
                        chat: getChat() || [],
                        chatId: resolveChatIdForState(postCommitState),
                        currentBatchStamp: String(task.metadata.factsBatch || ''),
                        cancelled: task.status === 'cancelled',
                    },
                );
                const appliedEnrich = enrichVerdict.ok
                    ? applyValidatedSummaryEnrichment(postCommitState, enrichVerdict)
                    : { appliedCount: 0, touchedSummaryKeys: [] };
                task.metadata.summaryEnrichmentMetrics = {
                    status: enrichVerdict.status,
                    reason: enrichVerdict.reason,
                    detail: enrichVerdict.detail,
                    appliedCount: appliedEnrich.appliedCount,
                    rejectedCount: enrichVerdict.rejected.length,
                    rejectedCodes: [...new Set(enrichVerdict.rejected.map(r => r.code).filter(Boolean))],
                    ...enrichVerdict.metrics,
                };
                if (liveTask?.metadata) liveTask.metadata.summaryEnrichmentMetrics = task.metadata.summaryEnrichmentMetrics;
                if (postCommitState.vectorMemory) {
                    postCommitState.vectorMemory.lastVeinsDiagnostics = {
                        ...(postCommitState.vectorMemory.lastVeinsDiagnostics || {}),
                        lastEnrichment: task.metadata.summaryEnrichmentMetrics,
                    };
                }
                if (appliedEnrich.appliedCount > 0) saveState();
            } catch (enrichErr) {
                task.metadata.summaryEnrichmentMetrics = {
                    status: 'error_isolated',
                    reason: 'exception_isolated',
                    detail: String(enrichErr?.message || '增强解析异常已隔离'),
                    appliedCount: 0,
                };
                if (liveTask?.metadata) liveTask.metadata.summaryEnrichmentMetrics = task.metadata.summaryEnrichmentMetrics;
            }
            delete task.metadata.summaryEnrichmentReq;
            if (liveTask?.metadata) delete liveTask.metadata.summaryEnrichmentReq;
        }
        try { onFactsMutated?.(postCommitState, { reason: 'consolidation' }); } catch {}
        syncInjection();
        const labelPrefix = isDeep ? '深度整理完成' : '整理完成';
        const message = !entry?.changes.length && !entry?.reflectionAfter && !entry?.resolvedConflicts?.length
            ? (isDeep ? '深度整理完成：全局核对无须改动。' : `整理完成：卡片没有变化（${sources.length} 条摘要已记为整理过）。`)
            : `${labelPrefix}：${summarizeFactsChanges(entry)}。`;
        recordResult(task, entry, message, { repairs: adapted.repairs.length });
        if (liveTask) recordResult(liveTask, entry, message, { repairs: adapted.repairs.length });
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, message);
        if (entry?.warnings.length) toastr.warning?.(entry.warnings.slice(0, 3).join('；'), '整理事实');
        // A backlog (an older chat, a long run with 整理 off) is worked through batch by batch, the way this one started.
        if (!isSameSaveState(state, getState())) return entry;
        if (local) return entry; // Local recovery never authorizes the next paid batch.
        const liveState = getState();
        if (task.trigger === 'facts_manual') { if (remaining > 0) runBatch('manual', { state: liveState, exceptTaskId: task.id, importScope: task.metadata.importScope, groupId: task.metadata.groupId || task.id }); }
        else if (isDeep) {
            // Hard stop condition: only continue auto-queuing when this batch actually completed at least one stage or advanced a chunk!
            if (task.trigger === 'facts_deep' && deepRemaining > 0 && (deepStages.length > 0 || chunkAdvanced)) {
                maybeRunDeep({ exceptTaskId: task.id });
            } else if (task.trigger === 'facts_deep_manual' && deepRemaining > 0 && (deepStages.length > 0 || chunkAdvanced)) {
                const nextStages = pendingDeepStages(liveState, { exceptTaskId: task.id });
                if (nextStages.length && !hasOpenTask(liveState, task.id)) {
                    enqueueDeep(liveState, { trigger: 'deep_manual', stages: nextStages, groupId: task.metadata.groupId || task.id });
                }
            }
        } else {
            const next = maybeRun({ trigger: task.trigger === 'facts_stage' ? 'stage' : task.trigger === 'facts_idle' ? 'idle' : 'auto', exceptTaskId: task.id });
            if (!next) maybeRunDeep({ exceptTaskId: task.id });
        }
        return entry;
    }

    async function undoLast() {
        const state = getState();
        const latest = [...facts(state).history].reverse().find(item => !item.undone && item.trigger !== 'user');
        if (!latest) { toastr.info?.('没有可以撤回的整理。', '剧情剪辑台'); return null; }
        const summary = `${latest.changes.length} 张卡片${latest.reflectionAfter ? '和反思' : ''}会回到整理前的样子（你后来改过的字段保留）`;
        const reopened = latest.sources?.length ? `这 ${latest.sources.length} 条摘要会重新算作没整理。` : latest.floorTo != null ? '这些摘要会重新算作没整理。' : '';
        if (!await confirm('撤回上一次整理？', [summary + '。', reopened])) return null;
        if (!isSameSaveState(state,getState())) return null;
        const nextFacts = structuredClone(facts(state));
        const entry = undoFactsUpdate(nextFacts, latest.id, now());
        if (!entry) return null;
        await commitFacts(state, nextFacts);
        try { onFactsMutated?.(state, { reason: 'undo' }); } catch {}
        syncInjection();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '已撤回上一次整理。');
        return entry;
    }

    // Re-evaluate an edited draft locally with zero API requests to update repairs, preview, and quarantined ops.
    function reparseDraft(draftId, content = undefined) {
        const state = getState();
        const draft = (state.drafts || []).find(item => item.id === draftId && item.kind === blockTypes.FACTS);
        if (!draft) return null;
        if (content !== undefined) draft.content = String(content);
        const current = facts(state);
        const isDeep = !!draft.metadata?.factsDeep;
        const floorTo = Number.isInteger(draft.metadata?.factsFloorTo) ? draft.metadata.factsFloorTo : null;
        const floorFrom = Number.isInteger(draft.metadata?.factsFloorFrom) ? draft.metadata.factsFloorFrom : null;
        const sources = Array.isArray(draft.metadata?.factsSources) ? draft.metadata.factsSources : [];
        const deepStages = Array.isArray(draft.metadata?.factsDeepStages) ? draft.metadata.factsDeepStages : [];
        const deepChunkProgress = draft.metadata?.factsDeepChunkProgress || null;
        const rawEvidence = Array.isArray(draft.metadata?.factsEvidence) ? draft.metadata.factsEvidence : null;
        const rawEvidenceFloors = Array.isArray(draft.metadata?.factsEvidenceFloors) ? draft.metadata.factsEvidenceFloors : null;
        const { validEvidence: evidence, validEvidenceFloors: evidenceFloors } = isDeep
            ? revalidateDeepEvidence(state, rawEvidence, rawEvidenceFloors)
            : { validEvidence: rawEvidence, validEvidenceFloors: rawEvidenceFloors };
        const floorFingerprint = floor => evidenceFloorFingerprint((getChat() || [])[floor], state.scanRules?.excludeTags);
        const batchSourceTexts = buildBatchSourceTexts(state, sources);
        const diagnostic = {};
        try {
            const adapted = adaptAndValidate(draft.content, current, diagnostic, {
                deep: isDeep,
                requireConfirmation: draft.metadata?.requireConfirmation,
                mode: draft.metadata?.factsCompatMode || 'smart',
            });
            const preview = previewUpdate(current, adapted.plan, {
                floorFrom, floorTo, taskId: draft.metadata?.queueTaskId || null, sources, batchSourceTexts, deep: isDeep,
                deepStages, deepChunkProgress: isDeep ? deepChunkProgress : null, evidence, evidenceFloors, fingerprintForFloor: floorFingerprint,
            });
            const serializedQuarantined = serializeQuarantinedOps(adapted.quarantined);
            draft.metadata = {
                ...(draft.metadata || {}),
                inputError: '',
                factsPreview: preview,
                factsValidCount: adapted.validOps.length,
                factsRepairs: adapted.repairs,
                factsQuarantined: serializedQuarantined,
                factsPartialReview: serializedQuarantined.length > 0,
            };
            saveState();
            return { ok: true, adapted, preview, quarantined: serializedQuarantined, repairs: adapted.repairs };
        } catch (error) {
            draft.metadata = { ...(draft.metadata || {}), inputError: error.message };
            saveState();
            return { ok: false, error: error.message, code: error.code || 'invalid_fields' };
        }
    }

    // 待确认 → 应用到卡片. The cards may have moved on since the preview, so the result is applied afresh.
    async function applyDraft(draftId, options = {}) {
        const state = getState();
        const index = (state.drafts || []).findIndex(draft => draft.id === draftId && draft.kind === blockTypes.FACTS);
        if (index < 0) return null;
        const draft = state.drafts[index];
        const floorTo = Number.isInteger(draft.metadata?.factsFloorTo) ? draft.metadata.factsFloorTo : null;
        const floorFrom = Number.isInteger(draft.metadata?.factsFloorFrom) ? draft.metadata.factsFloorFrom : null;
        const sources = Array.isArray(draft.metadata?.factsSources) ? draft.metadata.factsSources : [];
        const deepStages = Array.isArray(draft.metadata?.factsDeepStages) ? draft.metadata.factsDeepStages : [];
        const deepReadStages = Array.isArray(draft.metadata?.factsDeepReadStages) ? draft.metadata.factsDeepReadStages : (Array.isArray(draft.metadata?.factsDeepStageRevs) ? draft.metadata.factsDeepStageRevs : []);
        const deepReadSources = Array.isArray(draft.metadata?.factsDeepReadSources) ? draft.metadata.factsDeepReadSources : [];
        const deepChunkProgress = draft.metadata?.factsDeepChunkProgress || null;
        const isDeep = !!draft.metadata?.factsDeep;
        const rawEvidence = Array.isArray(draft.metadata?.factsEvidence) ? draft.metadata.factsEvidence : null;
        const rawEvidenceFloors = Array.isArray(draft.metadata?.factsEvidenceFloors) ? draft.metadata.factsEvidenceFloors : null;
        const current = facts(state);
        const draftSig = `${draft.id}|${draft.createdAt || ''}|${getHash(String(draft.content || ''))}`;
        if (current.history.some(e => e.draftSig === draftSig && !e.undone)) {
            draft.metadata = { ...(draft.metadata || {}), inputError: '这份草稿已经应用过，未重复写入。' };
            saveState();
            if (!options.silent) toastr.warning?.('这份草稿已经应用过，未重复写入。', '整理事实');
            return null;
        }
        const stale = (draft.metadata?.factsStamp && draft.metadata.factsStamp !== factStamp(current) ? '等待确认期间卡片已变化' : '') || staleSources(state, sources)
            || (isDeep ? staleDeepStages(state, deepReadStages) : '')
            || (isDeep && deepReadSources.length ? staleSources(state, deepReadSources) : '');
        if (stale) {
            draft.metadata = { ...(draft.metadata || {}), inputError: `${stale}，这份结果没有应用。丢弃它，这些摘要会按现在的内容重新整理` };
            saveState();
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, `整理结果没有应用：${stale}。`);
            toastr.warning?.(`整理结果没有应用：${stale}。丢弃它后会按新内容重新整理。`, '整理事实');
            return null;
        }
        const { validEvidence: evidence, validEvidenceFloors: evidenceFloors, staleFloors } = isDeep
            ? revalidateDeepEvidence(state, rawEvidence, rawEvidenceFloors)
            : { validEvidence: rawEvidence, validEvidenceFloors: rawEvidenceFloors, staleFloors: [] };
        const revisionBefore = current.revision;
        const floorFingerprint = floor => evidenceFloorFingerprint((getChat() || [])[floor], state.scanRules?.excludeTags);
        const batchSourceTexts = buildBatchSourceTexts(state, sources);
        if (staleFloors.length && draft.metadata?.factsStamp) {
            const warning = '第 ' + staleFloors.join('、') + ' 楼原文有变化，未应用。请丢弃后重新对账。';
            draft.metadata.inputError = warning;
            saveState();
            if (!options.silent) toastr.info?.('没有实际改动。' + warning, '整理事实');
            return { changes: [], warnings: [warning], rejected: true };
        }
        let adapted;
        const diagnostic = {};
        try {
            adapted = adaptAndValidate(draft.content, current, diagnostic, {
                deep: isDeep,
                requireConfirmation: draft.metadata?.requireConfirmation,
                mode: options.mode || draft.metadata?.factsCompatMode || 'smart',
            });
        } catch (error) {
            draft.metadata = { ...(draft.metadata || {}), inputError: error.message };
            saveState();
            if (!options.silent) toastr.warning?.(error.message, '整理事实');
            return null;
        }
        const serializedQuarantined = serializeQuarantinedOps(adapted.quarantined);
        if (adapted.verdict === 'partial_review' && serializedQuarantined.length && !options.acceptValidOnly) {
            const refreshedPreview = previewUpdate(current, adapted.plan, {
                floorFrom, floorTo, taskId: draft.metadata?.queueTaskId || null, sources, batchSourceTexts, deep: isDeep,
                deepStages, deepChunkProgress: isDeep ? deepChunkProgress : null, evidence, evidenceFloors, fingerprintForFloor: floorFingerprint,
            });
            const holdMsg = `仍有 ${serializedQuarantined.length} 条存疑操作未处理：请在下方编辑修正，或明确点击“仅应用有效部分”`;
            draft.metadata = {
                ...(draft.metadata || {}),
                inputError: holdMsg,
                factsPreview: refreshedPreview,
                factsRepairs: adapted.repairs,
                factsQuarantined: serializedQuarantined,
                factsPartialReview: true,
                factsValidCount: adapted.validOps.length,
            };
            saveState();
            if (!options.silent) toastr.warning?.(holdMsg, '整理事实');
            return null;
        }
        const parsed = adapted.plan;
        const nextFacts = structuredClone(current);
        const entry = applyFactsUpdate(nextFacts, parsed, { trigger: 'review', deep: isDeep, deepStages, deepChunkProgress: isDeep ? deepChunkProgress : null, floorFrom, floorTo, taskId: null, sources, batchSourceTexts, mentionFloors: mentionFloorsFor(state, sources), evidence, evidenceFloors, fingerprintForFloor: floorFingerprint, now: now() });
        if (entry) entry.draftSig = draftSig;
        validateAppliedPlan(entry, diagnostic);
        if (entry && serializedQuarantined.length && options.acceptValidOnly) {
            entry.warnings.push(`已按你的确认仅应用有效部分，跳过 ${serializedQuarantined.length} 条存疑操作：${serializedQuarantined.map(q => q.summary).slice(0, 3).join('；')}`);
            entry.skippedQuarantined = serializedQuarantined.map(q => ({ path: q.path, type: q.type, summary: q.summary, reason: q.reason, code: q.code }));
        }
        // The cards moved on while the result waited (another 整理, an edit): it was applied to the cards as they are now.
        if (entry && Number.isInteger(draft.metadata?.factsRevision) && draft.metadata.factsRevision !== revisionBefore) entry.warnings.push('卡片在审阅期间有改动，已按现在的卡片重新计算');
        if (entry && staleFloors.length) entry.warnings.push(`第 ${staleFloors.join('、')} 楼正文或回复版本在审阅期间已变化，基于该楼的自动裁决未应用，请重新核查`);
        pruneIntegrated(nextFacts, summaryEntries(state).map(item => item.item.hash));
        await commitFacts(state, nextFacts, { removeDraft: draft });
        const liveApplyState = getState();
        const targetApplyState = liveApplyState && isSameSaveState(state, liveApplyState) ? liveApplyState : state;
        const sourceTask = targetApplyState.taskQueue?.find(t => t.metadata?.factsDraftId === draftId);
        if (sourceTask) {
            delete sourceTask.metadata.factsDraftId;
            recordResult(sourceTask, entry, '草稿已应用 · ' + summarizeFactsChanges(entry || { changes: [] }), {
                repairs: adapted.repairs.length,
                quarantined: serializedQuarantined.length,
            });
            saveState();
        }
        // Phase 4C: When `review: true` draft is confirmed, apply any piggybacked `<summaryEnrichment>` in strict fault isolation!
        if (draft.metadata?.summaryEnrichmentReq && isSameSaveState(state, liveApplyState)) {
            try {
                const enrichVerdict = parseAndValidateSummaryEnrichment(
                    draft.content,
                    draft.metadata.summaryEnrichmentReq,
                    targetApplyState,
                    {
                        chat: getChat() || [],
                        chatId: resolveChatIdForState(targetApplyState),
                        currentBatchStamp: String(draft.metadata.summaryEnrichmentBatchStamp || ''),
                        cancelled: false,
                    },
                );
                const appliedEnrich = enrichVerdict.ok
                    ? applyValidatedSummaryEnrichment(targetApplyState, enrichVerdict)
                    : { appliedCount: 0, touchedSummaryKeys: [] };
                const metrics = {
                    status: enrichVerdict.status,
                    reason: enrichVerdict.reason,
                    detail: enrichVerdict.detail,
                    appliedCount: appliedEnrich.appliedCount,
                    rejectedCount: enrichVerdict.rejected.length,
                    rejectedCodes: [...new Set(enrichVerdict.rejected.map(r => r.code).filter(Boolean))],
                    ...enrichVerdict.metrics,
                };
                if (sourceTask?.metadata) sourceTask.metadata.summaryEnrichmentMetrics = metrics;
                if (targetApplyState.vectorMemory) {
                    targetApplyState.vectorMemory.lastVeinsDiagnostics = {
                        ...(targetApplyState.vectorMemory.lastVeinsDiagnostics || {}),
                        lastEnrichment: metrics,
                    };
                }
                if (appliedEnrich.appliedCount > 0) saveState();
            } catch (enrichErr) {
                if (sourceTask?.metadata) {
                    sourceTask.metadata.summaryEnrichmentMetrics = {
                        status: 'error_isolated',
                        reason: 'exception_isolated',
                        detail: String(enrichErr?.message || '增强解析异常已隔离'),
                        appliedCount: 0,
                    };
                }
            }
            delete draft.metadata.summaryEnrichmentReq;
        }
        try { onFactsMutated?.(state, { reason: 'draft_apply' }); } catch {}
        syncInjection();
        const finalWarnings = entry?.warnings?.length
            ? entry.warnings
            : (staleFloors.length ? [`第 ${staleFloors.join('、')} 楼正文或回复版本在审阅期间已变化，基于该楼的自动裁决未应用，请重新核查`] : []);
        const hasRealMutation = !!(entry?.changes?.length || entry?.reflectionAfter || entry?.resolvedConflicts?.length || entry?.conflicts?.length);
        if (!options.silent) {
            const msg = hasRealMutation
                ? `已应用到卡片：${summarizeFactsChanges(entry)}。`
                : '审阅草稿已核对：没有实际改动写入卡片。';
            renderWorkbenchScope(workbenchRenderScopes.DRAFTS, msg);
            if (hasRealMutation) toastr.success?.(msg, '剧情剪辑台');
            else toastr.info?.(msg, '剧情剪辑台');
            if (finalWarnings.length) toastr.warning?.(finalWarnings.slice(0, 3).join('；'), '整理事实');
        }
        return entry || { changes: [], sources, ...(finalWarnings.length ? { warnings: finalWarnings } : {}) };
    }

    function discardDraft(draftId) {
        const state = getState();
        const before = (state.drafts || []).length;
        state.drafts = (state.drafts || []).filter(draft => !(draft.id === draftId && draft.kind === blockTypes.FACTS));
        if (state.drafts.length === before) return false;
        saveState();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, '整理结果已丢弃；这些摘要可以重新整理。');
        return true;
    }

    function afterCardChange(message, reason = 'card_edit') {
        const state = getState();
        saveState();
        try { onFactsMutated?.(state, { reason }); } catch {}
        syncInjection();
        if (message) renderWorkbenchScope(workbenchRenderScopes.DRAFTS, message);
    }
    function saveCard(cardId, patch) {
        const chatLen = Array.isArray(getChat?.()) ? getChat().length : 0;
        const withFloor = patch && typeof patch === 'object' && patch.lockFloor === undefined && chatLen > 0
            ? { ...patch, lockFloor: chatLen - 1 }
            : patch;
        const card = editCard(facts(getState()), cardId, withFloor, now());
        if (card) afterCardChange(`已保存「${card.name}」。`);
        return card;
    }
    function addCard(data) {
        const card = createCard(facts(getState()), data, now());
        if (card) afterCardChange(`已添加「${card.name}」。`);
        return card;
    }
    function mergeInto(keepId, removeId) {
        const card = mergeCards(facts(getState()), keepId, removeId, now());
        if (card) afterCardChange(`已合并到「${card.name}」。`);
        return card;
    }
    // `confirmed`: the page already asked (in its action sheet).
    async function deleteCard(cardId, { confirmed = false } = {}) {
        const current = facts(getState());
        const card = current.cards.find(item => item.id === cardId);
        if (!card) return false;
        if (!confirmed && !await confirm(`删除「${card.name}」？`, ['这张卡片会从剧情事实里去掉，之后的整理可能会按材料重新建一张。', '想暂时不注入的话，用"标记结束"就够了。'])) return false;
        const removed = removeCard(current, cardId);
        if (removed) afterCardChange(`已删除「${card.name}」。`);
        return removed;
    }
    // How much the facts may inject this round: a share of the model's context, or the fixed number the user set.
    function injectionBudget(state = getState()) {
        let context = 0;
        try { context = Number(getContextTokens()) || 0; } catch { context = 0; }
        return budgetFor(facts(state).settings, context);
    }
    // What the last round injected (full, one line, by name, left out), for the page to show. Not saved.
    const injections = new WeakMap();
    function noteInjection(state, result) { if (state && result?.plan) injections.set(state, result.plan); }
    function lastInjection(state = getState()) { return injections.get(state) || null; }

    // What the latest finished 整理 cost: the API's numbers when it gave them, otherwise the text lengths. By time: a
    // reload puts failed tasks ahead of finished ones in the queue.
    function lastRequest(state = getState()) {
        const finished = (state.taskQueue || []).filter(task => task.kind === blockTypes.FACTS && ['done', 'failed'].includes(task.status));
        const task = finished.reduce((latest, item) => !latest || (Date.parse(item.updatedAt) || 0) >= (Date.parse(latest.updatedAt) || 0) ? item : latest, null);
        if (!task) return null;
        const { usage, promptChars, replyChars, factsFloorFrom, factsFloorTo, factsDeep, factsEvidenceFloors } = task.metadata || {};
        if (!usage && !Number(promptChars)) return null;
        return { status: task.status, floorFrom: factsFloorFrom ?? null, floorTo: factsFloorTo ?? null, input: usage?.input ?? (Number(promptChars) || 0), output: usage?.output ?? (Number(replyChars) || 0),
            reasoning: usage?.reasoning || 0, estimated: !usage, ...(factsDeep ? { deep: true, ...(Array.isArray(factsEvidenceFloors) && factsEvidenceFloors.length ? { evidenceFloors: factsEvidenceFloors } : {}) } : {}) };
    }

    function openConflicts(state = getState()) {
        return (facts(state).conflicts || []).filter(item => item.status === 'open');
    }
    // 采用材料 / 保留现状 for one conflict the model left to the user.
    function resolveConflict(conflictId, choice) {
        const conflict = settleConflict(facts(getState()), conflictId, choice, now());
        if (conflict) afterCardChange(choice === 'accept' ? `已采用材料的说法：「${conflict.name}」的${conflict.field}。` : `已保留「${conflict.name}」的现状。`);
        return conflict;
    }
    function resolveAllConflicts(choice) {
        const f = facts(getState());
        const open = (f.conflicts || []).filter(item => item.status === 'open');
        if (!open.length) return 0;
        let settled = 0;
        const ts = now();
        for (const item of open) {
            if (settleConflict(f, item.id, choice, ts)) settled += 1;
        }
        if (settled > 0) {
            afterCardChange(choice === 'accept' ? `已按新剧情更新全部 ${settled} 处变动。` : `已保留全部 ${settled} 处原记录。`);
        }
        return settled;
    }
    function cardHistory(cardId, state = getState()) {
        return [...facts(state).history].reverse().filter(entry => entry.changes?.some(change => change.cardId === cardId))
            .map(entry => ({ ...entry, changes: entry.changes.filter(change => change.cardId === cardId) }));
    }

    function legacySummary(state = getState()) {
        let legacy;
        try { legacy = getLegacy(state) || {}; } catch { legacy = {}; }
        const people = legacy.projection?.people?.length || 0;
        const rows = (legacy.tables || []).reduce((sum, table) => sum + (table.rows || []).filter(row => Array.isArray(row) && row.some(value => String(value ?? '').trim())).length, 0);
        return { people, rows, available: people > 0 || rows > 0, legacy };
    }

    async function importLegacy() {
        const state = getState();
        const { people, rows, available, legacy } = legacySummary(state);
        if (!available) { toastr.info?.('这个聊天没有旧的剧情状态或表格内容可以导入。', '剧情剪辑台'); return null; }
        const cards = buildLegacyImport(legacy);
        if (!cards.length) { toastr.info?.('旧数据里没有能变成卡片的内容。', '剧情剪辑台'); return null; }
        const ok = await confirm(`把旧的剧情状态和表格导入成 ${cards.length} 张卡片？`, [
            [people ? `剧情状态里有 ${people} 个人物` : '', rows ? `表格里有 ${rows} 行` : ''].filter(Boolean).join('，') + '。',
            '已有同名卡片只补上空着的字段，不会覆盖。旧的剧情状态和表格本身不动。',
            '自定义表格每行变成一张设定卡，列名和内容逐项写在说明里。']);
        if (!ok) return null;
        const entry = importCards(facts(state), cards, now());
        saveState();
        try { onFactsMutated?.(state, { reason: 'import_legacy' }); } catch {}
        syncInjection();
        renderWorkbenchScope(workbenchRenderScopes.DRAFTS, entry ? `已导入：${summarizeFactsChanges(entry)}。` : '没有新内容需要导入。');
        return entry;
    }

    function updateSettings(patch) {
        const state = getState();
        const current = facts(state);
        current.settings = normalizeFacts({ ...current, settings: { ...current.settings, ...patch } }).settings;
        saveState();
        persistSharedConfigurationFromState(state);
        syncInjection();
        resume();
        return current.settings;
    }

    return { facts, checkMaterials, inspectSummaries, factStamp, pendingSummaries, unconsolidatedSummaries, pendingDeepStages, emptyPendingDeepStages, auditStaleEvidence, enqueueBatch, runBatch, maybeRun, maybeRunDeep, noteActivity, resume, clearIdle, onSummaryCommitted, runManual, runDeepManual, handleTaskResult, previewUpdate, reparseDraft, applyDraft, discardDraft,
        undoLast, updateSettings, saveCard, addCard, mergeInto, deleteCard, cardHistory, legacySummary, importLegacy, sourceSignature, blockedBatch, chatShorterThanProgress,
        openConflicts, resolveConflict, resolveAllConflicts, injectionBudget, noteInjection, lastInjection, lastRequest };
}
