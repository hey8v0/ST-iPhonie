/**
 * Phase 4D: Incremental Growable Plot Veins & Time/POV-Safe View Projection.
 *
 * Design principles:
 * - Reuses 3B `state-ledger` transitions, existing fact-card threads/relations, and 4B `summaryOverlay` —
 *   NEVER builds a disconnected parallel memory database, NEVER duplicates summaries per character,
 *   NEVER runs O(N^2) all-pairs comparison, and uses 0 LLM calls.
 * - Supports 6 directed plot relation types:
 *   `continuation` (延续), `causal` (因果), `correction` (纠正),
 *   `plan_fulfilled` (计划兑现), `plan_cancelled` (计划取消), `epistemic_shift` (认知变化).
 * - Separates `confirmed` (已证实) vs `tentative` (待确认), tracks direction (`from -> to`),
 *   `evidence`, `establishedAtFloor`, and persistent user rejection tombstones (`rejectedLinks`).
 * - Anti-false-merge guard: two similar items (e.g. two ginkgo hairpins owned by different people
 *   or marked "另一枚"/"新买") are NEVER auto-linked or merged on object name alone.
 * - Strict early-history / branch-rewind / restricted-POV view filtering: filters out future or
 *   unauthorized titles, counts, tags, snippets, and jump targets completely.
 *
 * Pure module: no DOM, no host, no persistence, zero regex lookbehinds (iOS < 16.4 safe).
 */

import { getHash } from '../shared/text.js';
import { matchKnownNamesInText } from '../shared/entity-match.js';
import { analyzeProseEpistemicProfile, isAllowedForPerspective } from '../temporal/conflict-epistemic.js';
import { computeAsyncSourceFingerprint, ensureSummaryOverlay, SUMMARY_OVERLAY_VERSION, syncSummaryOverlay, syncSummaryOverlayAsync } from './summary-events.js';

export const PLOT_LINK_TYPES = Object.freeze({
    CONTINUATION: 'continuation',
    CAUSAL: 'causal',
    CORRECTION: 'correction',
    PLAN_FULFILLED: 'plan_fulfilled',
    PLAN_CANCELLED: 'plan_cancelled',
    EPISTEMIC_SHIFT: 'epistemic_shift',
});

export const PLOT_LINK_LABELS = Object.freeze({
    continuation: '延续',
    causal: '因果',
    correction: '纠正',
    plan_fulfilled: '计划兑现',
    plan_cancelled: '计划取消',
    epistemic_shift: '认知变化',
});

const MAX_CANDIDATES_PER_SUMMARY = 20;
const MAX_LINKS_PER_SUMMARY_OUT = 6;

const PLAN_INTENT_RE = /(?:约定|计划|打算|准备|答应|承诺|拟于|约好|说好|决定明|将在|将于|明日|次日|三日后|稍后去|回头再)/;
const PLAN_FULFILL_RE = /(?:如约|履行|兑现|赴约|按约|按照计划|依约|终于完成|完成了约定|实现了承诺|准时到达|按期|如期)/;
const PLAN_CANCEL_RE = /(?:取消|作废|毁约|爽约|放弃计划|取消了约定|改期|未能如约|计划落空|中止|搁置|吹了|泡汤)/;
const CAUSAL_CUE_RE = /(?:因此|所以|因为|为了|导致|引发|引出|查出|对应|由此|顺着这条线索|追查到|循着|正是因为|起因|结果是)/;
const CORRECTION_CUE_RE = /(?:其实并非|其实不是|纠正|澄清|更正|搞错了|误会|并非如此|推翻|还给|归还|拿回|收回|改口|辟谣|证实是假|原来不是|纯属谣言|谣言误报|恢复|痊愈|康复|停药|好转|复裂)/;
const EPISTEMIC_EARLY_RE = /(?:隐瞒|秘密|未知|以为|误以为|怀疑|猜测|不知道|尚不知情|暗中|瞒着|不明|只有.{1,8}知道)/;
const EPISTEMIC_SHIFT_RE = /(?:发现真相|终于得知|揭开|坦白|识破|看穿|查明真相|真相大白|才明白|才知道|告知真相|说出实情|曝光|揭露)/;

const GENERIC_OBJECT_RE = /(?:发卡|玉佩|钥匙|怀表|戒指|项链|手帕|信封|木匣|匕首|铜锁|船票|账本|书信|徽章|茶壶|茶盏|杯子|外套|伞|钱包|手机|日记|照片|音乐盒|耳坠|领带夹|乐谱|小提琴)$/;
const SPECIFIC_ITEM_OR_CASE_RE = /(?:发卡|玉佩|钥匙|怀表|戒指|项链|手帕|木匣|密匣|密信|匕首|铜锁|船票|车票|机票|账本|账册|书信|徽章|印章|地图|档案库|档案|名单|药方|药瓶|药钵|颗粒|纸条|合同|契约|案件|失窃案|水闸|灯塔|密室|暗门|地窖|音乐盒|耳坠|胸针|挂坠|玉坠|领带夹|乐谱|小提琴|茶盏|门牌|铁箱|铁牌|虎符|玉印|佩刀|长枪|望远镜|罗盘|手风琴|胶片|遗嘱|密本|温泉|银铺|染坊|失忆|心律不齐|沉船|失踪|火灾)$|^[A-Za-z]{1,6}[-_#]?\d{1,6}$/;
const DISTINCT_INSTANCE_RE = /(?:另一枚|另一把|另一件|另一只|另一个|另一条|另一份|新买的|新打的|仿品|仿制|赝品|同款|不同的一|并非同一|不是同一|毫无关系|无关|新换的|另外一枚|另外一把)/;
const TRANSFER_BRIDGE_RE = /(?:借给|交给|转交|托付|归还|还给|拿回|收回|偷走|盗走|失窃|捡到|寻回|找回|递给|交出|抢走|夺回|藏进|放进|锁进)/;
const SALIENT_LINK_CUE_RE = /(?:约定|计划|承诺|答应|取消|作废|如约|兑现|履行|隐瞒|秘密|瞒着|发现真相|真相大白|揭开|坦白|识破|归还|还给|纠正|澄清|推翻|借给|交给|偷走|失窃|藏进|放进|锁进|因此|追查到|顺着这条线索)/;

const LINK_TYPE_RANK = Object.freeze({
    epistemic_shift: 0,
    plan_fulfilled: 1,
    plan_cancelled: 2,
    correction: 3,
    causal: 4,
    continuation: 5,
});

function clip(raw, max = 90) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    if (s.length <= max) return s;
    return `${s.slice(0, Math.max(8, max - 1)).trim()}…`;
}

export function makePlotLinkPairKey(fromSummaryKey, toSummaryKey, type) {
    return `${String(fromSummaryKey || '')}->${String(toSummaryKey || '')}|${String(type || '')}`;
}

export function makePlotLinkWildcardPairKey(fromSummaryKey, toSummaryKey) {
    return `${String(fromSummaryKey || '')}->${String(toSummaryKey || '')}|*`;
}

function isPairRejected(rejectedLinks, fromSummaryKey, toSummaryKey, type) {
    if (!rejectedLinks || typeof rejectedLinks !== 'object') return false;
    return Boolean(
        rejectedLinks[makePlotLinkPairKey(fromSummaryKey, toSummaryKey, type)]
        || rejectedLinks[makePlotLinkWildcardPairKey(fromSummaryKey, toSummaryKey)],
    );
}

const PLOT_INDEX_CACHE = new WeakMap();

function textTopicBigrams(text = '', excludeNames = []) {
    let cleaned = String(text || '');
    for (const name of excludeNames) {
        if (name && name.length >= 2) cleaned = cleaned.split(name).join(' ');
    }
    const norm = cleaned.replace(/[^\p{L}\p{N}]+/gu, '');
    const out = new Set();
    for (let i = 0; i < norm.length - 1; i += 1) out.add(norm.slice(i, i + 2));
    return out;
}

function bigramOverlapFromSets(aBi, bBi) {
    if (!aBi || !bBi || !aBi.size || !bBi.size) return 0;
    const [small, large] = aBi.size <= bBi.size ? [aBi, bBi] : [bBi, aBi];
    let shared = 0;
    for (const g of small) if (large.has(g)) shared += 1;
    return shared / small.size;
}

function topicOverlapScore(textA, textB, excludeNames = []) {
    return bigramOverlapFromSets(textTopicBigrams(textA, excludeNames), textTopicBigrams(textB, excludeNames));
}

function textCitesFutureFloor(text = '', maxFloor = Infinity) {
    if (!Number.isFinite(maxFloor)) return false;
    const raw = String(text || '');
    for (const m of raw.matchAll(/第\s*(\d{1,6})\s*楼/g)) {
        const n = Number(m[1]);
        if (Number.isInteger(n) && n > maxFloor) return true;
    }
    return false;
}

function entrySummaryText(entry, overlay) {
    const parts = [entry?.title || '', entry?.overview || ''];
    for (const evId of (entry?.eventIds || [])) {
        const ev = overlay?.events?.[evId];
        if (!ev) continue;
        const srcs = ev.sources;
        let src = null;
        if (Array.isArray(srcs) && srcs.length) {
            if (srcs.length === 1 && srcs[0]?.summaryKey === entry.summaryKey) src = srcs[0];
            else {
                for (let i = srcs.length - 1; i >= 0; i -= 1) {
                    if (srcs[i]?.summaryKey === entry.summaryKey) { src = srcs[i]; break; }
                }
            }
        }
        if (src?.evidenceSnippet) parts.push(src.evidenceSnippet);
        else if (ev.overview) parts.push(ev.overview);
    }
    return parts.filter(Boolean).join(' ');
}

function entryEntities(entry, overlay) {
    const set = new Set();
    for (const p of (entry?.participants || [])) {
        if (p?.name && p.name.length >= 2) set.add(p.name);
    }
    for (const evId of (entry?.eventIds || [])) {
        const ev = overlay?.events?.[evId];
        if (!ev) continue;
        const srcs = Array.isArray(ev.sources) ? ev.sources : [];
        let ownSrc = null;
        if (srcs.length === 1 && srcs[0]?.summaryKey === entry.summaryKey) ownSrc = srcs[0];
        else {
            for (let i = srcs.length - 1; i >= 0; i -= 1) {
                if (srcs[i]?.summaryKey === entry.summaryKey) { ownSrc = srcs[i]; break; }
            }
        }
        const entPool = (Array.isArray(ownSrc?.entities) && ownSrc.entities.length) ? ownSrc.entities : (ev.entities || []);
        for (const ent of entPool) {
            if (ent && ent.length >= 2) set.add(ent);
        }
    }
    if (entry?.location && entry.location.length >= 2) set.add(entry.location);
    return [...set];
}

function entryPeopleSet(entry, knownPeopleList = [], fullText = '') {
    const set = new Set();
    for (const p of (entry?.participants || [])) {
        if (p?.name && p.name.length >= 2) set.add(p.name);
    }
    if (Array.isArray(knownPeopleList) && knownPeopleList.length) {
        const txt = fullText || `${entry?.title || ''} ${entry?.overview || ''}`;
        // Fast pre-check: skip regex scanning when no unrecorded known person substring exists in txt.
        let needScan = false;
        for (let i = 0; i < knownPeopleList.length; i += 1) {
            const name = knownPeopleList[i];
            if (name && name.length >= 2 && !set.has(name) && txt.includes(name)) {
                needScan = true;
                break;
            }
        }
        if (needScan) {
            for (const name of matchKnownNamesInText(txt, knownPeopleList, { minLength: 2 })) {
                set.add(name);
            }
        }
    }
    return set;
}

/**
 * Anti-false-merge guard (4D):
 * Prevents two similar items (e.g. two ginkgo hairpins owned by different characters or explicitly marked
 * as another/new copy) from being falsely linked or merged merely because they share an object noun.
 */
export function hasDistinctItemIdentityConflict(textA, textB, sharedEntities, {
    peopleA = new Set(),
    peopleB = new Set(),
    knownPeopleSet = new Set(),
} = {}) {
    const a = String(textA || '');
    const b = String(textB || '');
    if (!sharedEntities || !sharedEntities.length) return true;

    // 1. Explicit distinct-instance markers ("另一枚", "新买的", "仿品", "同款", "并非同一").
    if (DISTINCT_INSTANCE_RE.test(b) || DISTINCT_INSTANCE_RE.test(a)) {
        // Still allow explicit transfer/correction if text explicitly identifies the same item returning.
        if (!/(?:原来那枚|当初那枚|同一枚|之前那把|那把原版)/.test(b)) {
            return true;
        }
    }

    // 2. If ALL shared entities are generic object nouns (zero shared people, zero shared place/arc title):
    const sharedObjectsOnly = sharedEntities.every(ent => GENERIC_OBJECT_RE.test(ent) && !knownPeopleSet.has(ent));
    if (sharedObjectsOnly) {
        let sharedPerson = false;
        for (const p of peopleA) {
            if (peopleB.has(p)) { sharedPerson = true; break; }
        }
        if (!sharedPerson) {
            // Different owners with NO shared person and NO explicit handoff/transfer/theft verb -> distinct items!
            const hasTransferBridge = TRANSFER_BRIDGE_RE.test(a) && TRANSFER_BRIDGE_RE.test(b);
            if (!hasTransferBridge) {
                return true;
            }
        }
    }
    return false;
}

function classifyPairRelation(earlierEntry, laterEntry, textA, textB, sharedEntities, {
    ledgerEdges = null,
    threadEdges = null,
    sharedEventIds = [],
    knownPeopleSet = new Set(),
    metaA = null,
    metaB = null,
    knownPeopleList = null,
} = {}) {
    const floorA = earlierEntry.primaryFloor;
    const floorB = laterEntry.primaryFloor;

    // 1. Explicit 3B state-ledger transition or refutation between floors -> strong confirmed link!
    if (ledgerEdges && floorA != null && floorB != null) {
        const edge = ledgerEdges.get(`${floorA}->${floorB}`);
        if (edge) {
            return {
                type: edge.type,
                status: 'confirmed',
                establishedBy: 'ledger',
                evidence: clip(edge.evidence, 90),
            };
        }
    }

    // 2. Existing fact-card thread cause/result floor link -> confirmed causal/plan link!
    if (threadEdges && floorA != null && floorB != null) {
        const tEdge = threadEdges.get(`${floorA}->${floorB}`);
        if (tEdge) {
            return {
                type: tEdge.type,
                status: 'confirmed',
                establishedBy: 'causal_fact',
                evidence: clip(tEdge.evidence, 90),
            };
        }
    }

    const sharedNonPerson = sharedEntities.filter(e => !knownPeopleSet.has(e));
    const hasSpecificItemOrCase = sharedEntities.some(e => SPECIFIC_ITEM_OR_CASE_RE.test(e) && !knownPeopleSet.has(e));

    // Lazy cached bigram overlap: only computed when a cue matches AND cheaper structural anchors didn't already decide!
    let cachedOverlap = -1;
    const getNonPersonOverlap = () => {
        if (cachedOverlap >= 0) return cachedOverlap;
        const peopleExclude = knownPeopleList || [...knownPeopleSet];
        if (metaA && metaB) {
            if (!metaA.nonPersonBigrams) metaA.nonPersonBigrams = textTopicBigrams(textA, peopleExclude);
            if (!metaB.nonPersonBigrams) metaB.nonPersonBigrams = textTopicBigrams(textB, peopleExclude);
            cachedOverlap = bigramOverlapFromSets(metaA.nonPersonBigrams, metaB.nonPersonBigrams);
        } else {
            cachedOverlap = topicOverlapScore(textA, textB, peopleExclude);
        }
        return cachedOverlap;
    };
    const hasConcreteTopicLink = () => Boolean(
        sharedEventIds.length > 0
        || hasSpecificItemOrCase
        || sharedNonPerson.length >= 1
        || getNonPersonOverlap() >= 0.14,
    );

    // 3. Plan fulfilled / cancelled: earlier has plan/promise cue, later fulfills or cancels it.
    if (PLAN_INTENT_RE.test(textA) && (PLAN_CANCEL_RE.test(textB) || PLAN_FULFILL_RE.test(textB)) && hasConcreteTopicLink()) {
        if (PLAN_CANCEL_RE.test(textB)) {
            return {
                type: PLOT_LINK_TYPES.PLAN_CANCELLED,
                status: sharedEntities.length >= 2 || sharedEventIds.length > 0 || hasSpecificItemOrCase ? 'confirmed' : 'tentative',
                establishedBy: 'local_window',
                evidence: clip(`针对「${sharedEntities.slice(0, 2).join('、')}」的原定计划已取消/中止`, 90),
            };
        }
        return {
            type: PLOT_LINK_TYPES.PLAN_FULFILLED,
            status: sharedEntities.length >= 2 || sharedEventIds.length > 0 || hasSpecificItemOrCase ? 'confirmed' : 'tentative',
            establishedBy: 'local_window',
            evidence: clip(`围绕「${sharedEntities.slice(0, 2).join('、')}」的约定/计划已兑现`, 90),
        };
    }

    // 4. Epistemic shift: earlier concealed/misunderstood/secret -> later discovered/revealed.
    if (EPISTEMIC_EARLY_RE.test(textA) && EPISTEMIC_SHIFT_RE.test(textB) && hasConcreteTopicLink()) {
        return {
            type: PLOT_LINK_TYPES.EPISTEMIC_SHIFT,
            status: sharedEntities.length >= 2 || sharedEventIds.length > 0 || hasSpecificItemOrCase ? 'confirmed' : 'tentative',
            establishedBy: 'local_window',
            evidence: clip(`关于「${sharedEntities.slice(0, 2).join('、')}」的隐情/认知发生变化`, 90),
        };
    }

    // 5. Correction / state update / return: later explicitly clarifies, refutes, or returns earlier state.
    // Guard: never link solely on sharing a recurring protagonist's name with zero shared item/topic!
    if (CORRECTION_CUE_RE.test(textB)) {
        const strongTransfer = TRANSFER_BRIDGE_RE.test(textA) && TRANSFER_BRIDGE_RE.test(textB);
        if (sharedEventIds.length > 0 || hasSpecificItemOrCase || (strongTransfer && sharedNonPerson.length >= 1) || getNonPersonOverlap() >= 0.16) {
            return {
                type: PLOT_LINK_TYPES.CORRECTION,
                status: strongTransfer || hasSpecificItemOrCase || sharedEventIds.length > 0 ? 'confirmed' : 'tentative',
                establishedBy: 'local_window',
                evidence: clip(`后续对「${sharedEntities.slice(0, 2).join('、')}」作出纠正或状态变更`, 90),
            };
        }
    }

    // 6. Causal link: later explicitly references cause/discovery/consequence tied to earlier shared anchors.
    if (CAUSAL_CUE_RE.test(textB) && (sharedEventIds.length > 0 || (hasSpecificItemOrCase && sharedEntities.length >= 2) || (sharedNonPerson.length >= 1 && getNonPersonOverlap() >= 0.12))) {
        return {
            type: PLOT_LINK_TYPES.CAUSAL,
            status: sharedEventIds.length > 0 || hasSpecificItemOrCase ? 'confirmed' : 'tentative',
            establishedBy: 'local_window',
            evidence: clip(`基于「${sharedEntities.slice(0, 2).join('、')}」的因果推进与线索追查`, 90),
        };
    }

    // 7. Shared multi-floor event (4B) -> confirmed continuation!
    if (sharedEventIds.length > 0) {
        return {
            type: PLOT_LINK_TYPES.CONTINUATION,
            status: 'confirmed',
            establishedBy: 'local_window',
            evidence: clip(`同一事件跨楼延续（${sharedEntities.slice(0, 3).join('、')}）`, 90),
        };
    }

    // 8. Tentative continuation ONLY when sharing a specific item/case anchor (NEVER mere protagonist+place co-occurrence!).
    if (hasSpecificItemOrCase && (sharedEntities.length >= 2 || TRANSFER_BRIDGE_RE.test(textA) || TRANSFER_BRIDGE_RE.test(textB))) {
        return {
            type: PLOT_LINK_TYPES.CONTINUATION,
            status: 'tentative',
            establishedBy: 'local_window',
            evidence: clip(`涉及相同物件/线索「${sharedEntities.slice(0, 3).join('、')}」（待确认）`, 90),
        };
    }
    return null;
}

function collectFactAndLedgerEdges(state, ledger = null) {
    const ledgerEdges = new Map();
    const threadEdges = new Map();

    // 1. Reuse 3B state-ledger transition chains (if passed in) + card timelines!
    if (ledger && ledger.chains instanceof Map) {
        for (const chain of ledger.chains.values()) {
            const nodes = Array.isArray(chain?.nodes) ? chain.nodes : [];
            for (let i = 1; i < nodes.length; i += 1) {
                const prev = nodes[i - 1];
                const cur = nodes[i];
                if (!Number.isInteger(prev?.sourceFloor) || !Number.isInteger(cur?.sourceFloor)) continue;
                if (cur.sourceFloor <= prev.sourceFloor) continue;
                const key = `${prev.sourceFloor}->${cur.sourceFloor}`;
                const type = cur.isExplicitRefutation || cur.isSelfCorrection || cur.isClarificationOrProof
                    ? PLOT_LINK_TYPES.CORRECTION
                    : (prev.nature === 'plan_or_promise' ? PLOT_LINK_TYPES.PLAN_FULFILLED : PLOT_LINK_TYPES.CORRECTION);
                if (!ledgerEdges.has(key)) {
                    ledgerEdges.set(key, {
                        type,
                        evidence: `${chain.entityName || ''}·${chain.attribute || '状态'}演变：${prev.value || ''} → ${cur.value || ''}`,
                    });
                }
            }
        }
    }

    // 2. Reuse existing `state.facts.cards` timelines and thread causes/results.
    for (const card of (Array.isArray(state?.facts?.cards) ? state.facts.cards : [])) {
        if (!card || card.kind === 'note') continue;
        if (Array.isArray(card.timeline)) {
            for (const item of card.timeline) {
                if (!item || item.fromEvidence?.stale || item.toEvidence?.stale) continue;
                const fFrom = Number.isInteger(item.fromEvidence?.floor) ? item.fromEvidence.floor : null;
                const fTo = Number.isInteger(item.floor) ? item.floor : null;
                if (fFrom != null && fTo != null && fTo > fFrom) {
                    const key = `${fFrom}->${fTo}`;
                    if (!ledgerEdges.has(key)) {
                        ledgerEdges.set(key, {
                            type: PLOT_LINK_TYPES.CORRECTION,
                            evidence: `${card.name}·${item.field || '状态'}变更：${item.from || ''} → ${item.to || ''}`,
                        });
                    }
                }
            }
        }
        if (card.kind === 'thread' && Array.isArray(card.floors) && card.floors.length >= 2) {
            const sorted = [...new Set(card.floors.map(Number).filter(Number.isInteger))].sort((a, b) => a - b);
            const stVal = String(card.fields?.['状态'] || '');
            const type = /失效|取消/.test(stVal)
                ? PLOT_LINK_TYPES.PLAN_CANCELLED
                : (/已了|完成|兑现/.test(stVal) ? PLOT_LINK_TYPES.PLAN_FULFILLED : PLOT_LINK_TYPES.CAUSAL);
            for (let i = 1; i < sorted.length; i += 1) {
                const key = `${sorted[i - 1]}->${sorted[i]}`;
                if (!threadEdges.has(key)) {
                    threadEdges.set(key, {
                        type,
                        evidence: `线索「${card.name}」进展（${stVal || '延续'}）`,
                    });
                }
            }
        }
    }

    return { ledgerEdges, threadEdges };
}

/**
 * Incrementally builds and maintains directed plot-vein links inside `state.summaryOverlay.links`.
 * - Only inspects bounded entity buckets + recency window (O(1) candidates per touched summary, zero O(N^2)!).
 * - Preserves user-rejected tombstones (`rejectedLinks`) and valid user-confirmed overrides.
 * - Matches full rebuild output identically across append, edit, delete, rewind, undo, and reload.
 */
export function syncPlotVeinLinks(state, {
    chat = [],
    chatId = '',
    getSwipeKey = null,
    scope = null,
    ledger = null,
    touchedSummaryKeys = null,
    forceRebuild = false,
} = {}) {
    const syncRes = syncSummaryOverlay(state, {
        chat,
        chatId,
        getSwipeKey,
        scope,
        forceRebuild,
    });
    const overlay = ensureSummaryOverlay(state);
    const effectiveTouched = new Set([
        ...(Array.isArray(touchedSummaryKeys) ? touchedSummaryKeys : []),
        ...(syncRes.touchedSummaryKeys || []),
    ]);
    const currentOverlayRev = Number(overlay.lastSyncRevision || 0);
    const hasSyncedBefore = overlay.linksSyncedRevision != null && Number.isFinite(Number(overlay.linksSyncedRevision));

    // O(1) fast-path: when nothing changed since last link sync (even with 0 links!), skip full rescan!
    if (!forceRebuild && hasSyncedBefore && Number(overlay.linksSyncedRevision) === currentOverlayRev && !effectiveTouched.size && !ledger) {
        return {
            added: 0,
            pruned: 0,
            totalLinks: Object.keys(overlay.links).length,
            overlay,
        };
    }

    const rejectedCount = Object.keys(overlay.rejectedLinks || {}).length;
    const cachedIdx = !forceRebuild ? PLOT_INDEX_CACHE.get(overlay) : null;
    const summaryCountNow = Object.keys(overlay.bySummary || {}).length;
    const fastPureTailAppend = Boolean(
        cachedIdx
        && hasSyncedBefore
        && !ledger
        && cachedIdx.linksByFrom
        && cachedIdx.linksByTo
        && cachedIdx.rejectedCount === rejectedCount
        && effectiveTouched.size > 0
        && effectiveTouched.size <= 16
        && summaryCountNow === cachedIdx.allEntries.length + effectiveTouched.size
        && [...effectiveTouched].every(k => {
            const e = overlay.bySummary[k];
            if (!e || cachedIdx.entryIndexMap.has(k)) return false;
            const lastCached = cachedIdx.allEntries[cachedIdx.allEntries.length - 1];
            if (!lastCached) return true;
            const lastFl = lastCached.primaryFloor ?? Number.MAX_SAFE_INTEGER;
            const fl = e.primaryFloor ?? Number.MAX_SAFE_INTEGER;
            return fl > lastFl || (fl === lastFl && e.summaryKey > lastCached.summaryKey);
        }),
    );

    const allEntries = fastPureTailAppend
        ? cachedIdx.allEntries
        : Object.values(overlay.bySummary)
            .filter(Boolean)
            .sort((a, b) => {
                const fa = a.primaryFloor ?? Number.MAX_SAFE_INTEGER;
                const fb = b.primaryFloor ?? Number.MAX_SAFE_INTEGER;
                if (fa !== fb) return fa - fb;
                return a.summaryKey.localeCompare(b.summaryKey);
            });

    const liveKeySet = fastPureTailAppend ? null : new Set(allEntries.map(e => e.summaryKey));

    // 1. Prune broken / deleted / revision-drifted auto links (skipped in O(1) on pure tail append!).
    let pruned = 0;
    const freedSourceKeys = new Set();
    if (!fastPureTailAppend) {
        for (const [linkId, link] of Object.entries(overlay.links)) {
            if (!link) { delete overlay.links[linkId]; pruned += 1; continue; }
            const fromEntry = overlay.bySummary[link.fromSummaryKey];
            const toEntry = overlay.bySummary[link.toSummaryKey];
            const missingEnd = !fromEntry || !toEntry || !liveKeySet.has(link.fromSummaryKey) || !liveKeySet.has(link.toSummaryKey);
            const revDrifted = Boolean(
                (fromEntry && link.fromRevision && fromEntry.sourceRevision !== link.fromRevision)
                || (toEntry && link.toRevision && toEntry.sourceRevision !== link.toRevision),
            );
            const exactRejected = Boolean(overlay.rejectedLinks?.[makePlotLinkPairKey(link.fromSummaryKey, link.toSummaryKey, link.type)]);
            const wildcardRejected = Boolean(overlay.rejectedLinks?.[makePlotLinkWildcardPairKey(link.fromSummaryKey, link.toSummaryKey)]);
            const isProtectedConfirmed = link.establishedBy === 'user' || (link.establishedBy === 'llm' && link.status === 'confirmed');
            const userRejected = exactRejected || (!isProtectedConfirmed && wildcardRejected);
            const shouldRecompute = forceRebuild || !hasSyncedBefore || effectiveTouched.has(link.fromSummaryKey) || effectiveTouched.has(link.toSummaryKey);

            if (missingEnd || revDrifted || userRejected || (shouldRecompute && !isProtectedConfirmed)) {
                if (fromEntry && liveKeySet.has(link.fromSummaryKey)) freedSourceKeys.add(link.fromSummaryKey);
                if (toEntry && liveKeySet.has(link.toSummaryKey)) freedSourceKeys.add(link.toSummaryKey);
                delete overlay.links[linkId];
                pruned += 1;
            }
        }
    }

    const needFullSweep = Boolean(forceRebuild || !hasSyncedBefore);
    const targets = fastPureTailAppend
        ? [...effectiveTouched].map(k => overlay.bySummary[k]).filter(Boolean)
        : (needFullSweep
            ? allEntries
            : allEntries.filter(e => effectiveTouched.has(e.summaryKey) || freedSourceKeys.has(e.summaryKey)));

    if (!targets.length) {
        overlay.linksSyncedRevision = Number(overlay.lastSyncRevision || 0);
        return {
            added: 0,
            pruned,
            totalLinks: Object.keys(overlay.links).length,
            overlay,
        };
    }

    // 2. Build or incrementally update cached chronological indices (O(1) tail append, cached meta on mid-edit!).
    const knownPeopleSet = new Set(
        (Array.isArray(state?.facts?.cards) ? state.facts.cards : [])
            .filter(c => c?.kind === 'person' && c.name)
            .map(c => c.name),
    );
    const isTailAppendOnly = fastPureTailAppend;

    if (isTailAppendOnly) {
        for (const p of cachedIdx.knownPeopleSet) knownPeopleSet.add(p);
        for (const entry of targets) {
            for (const p of (entry.participants || [])) {
                if (p?.name && p.name.length >= 2) knownPeopleSet.add(p.name);
            }
        }
    } else {
        for (const entry of allEntries) {
            for (const p of (entry.participants || [])) {
                if (p?.name && p.name.length >= 2) knownPeopleSet.add(p.name);
            }
        }
    }
    const knownPeopleList = [...knownPeopleSet];
    const knownPeopleKey = knownPeopleList.length <= 64 ? knownPeopleList.join('\u0001') : String(knownPeopleList.length);
    const canReuseTailCache = isTailAppendOnly && cachedIdx.knownPeopleKey === knownPeopleKey;

    let entityTimeline;
    let entitySalient;
    let eventBuckets;
    let floorEntriesMap;
    let entryIndexMap;
    let entryMetaCache;

    const computeMeta = entry => {
        const ents = entryEntities(entry, overlay);
        const text = entrySummaryText(entry, overlay);
        const people = entryPeopleSet(entry, knownPeopleList, text);
        const isSalient = SALIENT_LINK_CUE_RE.test(text);
        return { sourceRevision: entry.sourceRevision, ents, entSet: new Set(ents), text, people, isSalient, nonPersonBigrams: null };
    };

    const indexOneEntry = (entry, idx) => {
        entryIndexMap.set(entry.summaryKey, idx);
        const prevMeta = cachedIdx?.knownPeopleKey === knownPeopleKey ? cachedIdx.entryMetaCache.get(entry.summaryKey) : null;
        const meta = (prevMeta && prevMeta.sourceRevision === entry.sourceRevision && !effectiveTouched.has(entry.summaryKey))
            ? prevMeta
            : computeMeta(entry);
        entryMetaCache.set(entry.summaryKey, meta);
        if (Number.isInteger(entry.primaryFloor)) {
            let fArr = floorEntriesMap.get(entry.primaryFloor);
            if (!fArr) { fArr = []; floorEntriesMap.set(entry.primaryFloor, fArr); }
            fArr.push(entry);
        }
        for (const ent of meta.ents) {
            let arr = entityTimeline.get(ent);
            if (!arr) { arr = []; entityTimeline.set(ent, arr); }
            arr.push(entry);
            if (meta.isSalient) {
                let sArr = entitySalient.get(ent);
                if (!sArr) { sArr = []; entitySalient.set(ent, sArr); }
                sArr.push(entry);
            }
        }
        for (const evId of (entry.eventIds || [])) {
            let arr = eventBuckets.get(evId);
            if (!arr) { arr = []; eventBuckets.set(evId, arr); }
            arr.push(entry);
        }
    };

    let linksByFrom;
    let linksByTo;
    const addLinkToIndex = link => {
        if (!link?.linkId) return;
        let fSet = linksByFrom.get(link.fromSummaryKey);
        if (!fSet) { fSet = new Set(); linksByFrom.set(link.fromSummaryKey, fSet); }
        fSet.add(link.linkId);
        let tSet = linksByTo.get(link.toSummaryKey);
        if (!tSet) { tSet = new Set(); linksByTo.set(link.toSummaryKey, tSet); }
        tSet.add(link.linkId);
    };
    const removeLinkFromIndex = link => {
        if (!link?.linkId) return;
        linksByFrom.get(link.fromSummaryKey)?.delete(link.linkId);
        linksByTo.get(link.toSummaryKey)?.delete(link.linkId);
    };

    if (canReuseTailCache) {
        entityTimeline = cachedIdx.entityTimeline;
        entitySalient = cachedIdx.entitySalient;
        eventBuckets = cachedIdx.eventBuckets;
        floorEntriesMap = cachedIdx.floorEntriesMap;
        entryIndexMap = cachedIdx.entryIndexMap;
        entryMetaCache = cachedIdx.entryMetaCache;
        linksByFrom = cachedIdx.linksByFrom;
        linksByTo = cachedIdx.linksByTo;
        const sortedTargets = [...targets].sort((a, b) => {
            const fa = a.primaryFloor ?? Number.MAX_SAFE_INTEGER;
            const fb = b.primaryFloor ?? Number.MAX_SAFE_INTEGER;
            if (fa !== fb) return fa - fb;
            return a.summaryKey.localeCompare(b.summaryKey);
        });
        for (const entry of sortedTargets) {
            const idx = cachedIdx.allEntries.length;
            cachedIdx.allEntries.push(entry);
            indexOneEntry(entry, idx);
        }
    } else {
        entityTimeline = new Map();
        entitySalient = new Map();
        eventBuckets = new Map();
        floorEntriesMap = new Map();
        entryIndexMap = new Map();
        entryMetaCache = new Map();
        linksByFrom = new Map();
        linksByTo = new Map();
        for (let idx = 0; idx < allEntries.length; idx += 1) {
            indexOneEntry(allEntries[idx], idx);
        }
        for (const link of Object.values(overlay.links)) addLinkToIndex(link);
        PLOT_INDEX_CACHE.set(overlay, {
            knownPeopleSet,
            knownPeopleKey,
            allEntries,
            entityTimeline,
            entitySalient,
            eventBuckets,
            floorEntriesMap,
            entryIndexMap,
            entryMetaCache,
            linksByFrom,
            linksByTo,
            rejectedCount,
            linksSyncedRevision: -1,
        });
    }

    const { ledgerEdges, threadEdges } = collectFactAndLedgerEdges(state, ledger);
    const ledgerByTargetFloor = new Map();
    const ledgerBySourceFloor = new Map();
    const registerFloorMap = (edgeMap) => {
        for (const edgeKey of edgeMap.keys()) {
            const parts = edgeKey.split('->');
            const fA = Number(parts[0]);
            const fB = Number(parts[1]);
            if (!Number.isInteger(fA) || !Number.isInteger(fB)) continue;
            if (!ledgerByTargetFloor.has(fB)) ledgerByTargetFloor.set(fB, []);
            ledgerByTargetFloor.get(fB).push(fA);
            if (!ledgerBySourceFloor.has(fA)) ledgerBySourceFloor.set(fA, []);
            ledgerBySourceFloor.get(fA).push(fB);
        }
    };
    registerFloorMap(ledgerEdges);
    registerFloorMap(threadEdges);

    // Binary search for index of first item in chronological `list` with index >= targetIdx.
    const lowerBoundByOrder = (list, targetIdx) => {
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if ((entryIndexMap.get(list[mid].summaryKey) ?? 0) < targetIdx) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    };

    // Deterministic candidate selector for any target: depends ONLY on sorted `allEntries`, NEVER on insertion order!
    // Collects preceding peers (< tIdx) FIRST in a dedicated pass so later appended floors NEVER evict earlier peers!
    const collectDeterministicPeers = target => {
        const meta = entryMetaCache.get(target.summaryKey);
        if (!meta) return [];
        const tIdx = entryIndexMap.get(target.summaryKey) ?? 0;
        const beforePeers = new Map();
        const afterPeers = new Map();
        const addBefore = peer => {
            if (!peer || peer.summaryKey === target.summaryKey) return;
            if (beforePeers.size >= MAX_CANDIDATES_PER_SUMMARY * 2) return;
            beforePeers.set(peer.summaryKey, peer);
        };
        const addAfter = peer => {
            if (!peer || peer.summaryKey === target.summaryKey) return;
            if (afterPeers.size >= MAX_CANDIDATES_PER_SUMMARY) return;
            afterPeers.set(peer.summaryKey, peer);
        };
        // 1. Explicit shared multi-floor events (uniform lowerBoundByOrder window)
        for (const evId of (target.eventIds || [])) {
            const evList = eventBuckets.get(evId);
            if (!evList || evList.length < 2) continue;
            const pos = lowerBoundByOrder(evList, tIdx);
            for (let i = 0; i < Math.min(2, pos); i += 1) addBefore(evList[i]);
            for (let i = Math.max(0, pos - 4); i < pos; i += 1) addBefore(evList[i]);
            const afterStart = (pos < evList.length && evList[pos].summaryKey === target.summaryKey) ? pos + 1 : pos;
            for (let i = afterStart; i < Math.min(evList.length, afterStart + 2); i += 1) addAfter(evList[i]);
        }
        // 2. Explicit ledger / fact-thread floor edges
        if (Number.isInteger(target.primaryFloor)) {
            for (const srcFl of (ledgerByTargetFloor.get(target.primaryFloor) || [])) {
                for (const peer of (floorEntriesMap.get(srcFl) || [])) addBefore(peer);
            }
            for (const dstFl of (ledgerBySourceFloor.get(target.primaryFloor) || [])) {
                for (const peer of (floorEntriesMap.get(dstFl) || [])) addAfter(peer);
            }
        }
        // 3. Entity buckets: prioritize non-person specific items/anchors first, then other entities
        const sortedEnts = [...meta.ents].sort((a, b) => {
            const sa = SPECIFIC_ITEM_OR_CASE_RE.test(a) ? 0 : (knownPeopleSet.has(a) ? 2 : 1);
            const sb = SPECIFIC_ITEM_OR_CASE_RE.test(b) ? 0 : (knownPeopleSet.has(b) ? 2 : 1);
            if (sa !== sb) return sa - sb;
            return (entityTimeline.get(a)?.length || 0) - (entityTimeline.get(b)?.length || 0);
        });
        for (const ent of sortedEnts) {
            const list = entityTimeline.get(ent);
            if (!list || list.length < 2) continue;
            const pos = lowerBoundByOrder(list, tIdx);
            // Earliest 2 introductions of this entity before target (anti-eviction for 3000-floor chains!)
            for (let i = 0; i < Math.min(2, pos); i += 1) addBefore(list[i]);
            // Salient earlier milestones (first 2 + last 2 salient before target)
            const sList = entitySalient.get(ent);
            if (sList && sList.length) {
                const sPos = lowerBoundByOrder(sList, tIdx);
                for (let i = 0; i < Math.min(2, sPos); i += 1) addBefore(sList[i]);
                for (let i = Math.max(0, sPos - 2); i < sPos; i += 1) addBefore(sList[i]);
            }
            // Nearest 4 preceding occurrences before target
            for (let i = Math.max(0, pos - 4); i < pos; i += 1) addBefore(list[i]);
            // Nearest 2 following occurrences (only needed when editing/inserting mid-history)
            const afterStart = (pos < list.length && list[pos].summaryKey === target.summaryKey) ? pos + 1 : pos;
            for (let i = afterStart; i < Math.min(list.length, afterStart + 2); i += 1) addAfter(list[i]);
        }
        const merged = new Map(beforePeers);
        for (const [k, v] of afterPeers) if (!merged.has(k)) merged.set(k, v);
        return [...merged.values()];
    };

    const touchedSourcesForCap = new Set();
    let added = 0;

    const evaluatePair = (entryA, entryB) => {
        if (!entryA || !entryB || entryA.summaryKey === entryB.summaryKey) return;
        const floorA = entryA.primaryFloor;
        const floorB = entryB.primaryFloor;
        // Enforce strict chronological direction (earlier -> later).
        if (floorA != null && floorB != null && floorA >= floorB) return;
        if (floorA == null && floorB == null && entryA.summaryKey >= entryB.summaryKey) return;

        const metaA = entryMetaCache.get(entryA.summaryKey);
        const metaB = entryMetaCache.get(entryB.summaryKey);
        if (!metaA || !metaB) return;

        const sharedEntities = metaA.ents.filter(e => metaB.entSet.has(e));
        const sharedEventIds = (entryA.eventIds || []).filter(id => (entryB.eventIds || []).includes(id));

        // Anti-false-merge guard: prevent linking two distinct similar items (e.g. two hairpins).
        const hasLedgerOrThreadEdge = floorA != null && floorB != null
            && (ledgerEdges.has(`${floorA}->${floorB}`) || threadEdges.has(`${floorA}->${floorB}`));
        if (!hasLedgerOrThreadEdge && hasDistinctItemIdentityConflict(metaA.text, metaB.text, sharedEntities, {
            peopleA: metaA.people,
            peopleB: metaB.people,
            knownPeopleSet,
        })) {
            return;
        }

        const rel = classifyPairRelation(entryA, entryB, metaA.text, metaB.text, sharedEntities, {
            ledgerEdges,
            threadEdges,
            sharedEventIds,
            knownPeopleSet,
            metaA,
            metaB,
            knownPeopleList,
        });
        if (!rel) return;

        const pairKey = makePlotLinkPairKey(entryA.summaryKey, entryB.summaryKey, rel.type);
        // Never resurrect a user-rejected link (neither same type nor pair-level rejection tombstone)!
        if (isPairRejected(overlay.rejectedLinks, entryA.summaryKey, entryB.summaryKey, rel.type)) return;

        const linkId = `vl:${getHash(pairKey).slice(0, 12)}`;
        if (overlay.links[linkId]) return;

        const establishedAtFloor = floorA != null && floorB != null
            ? Math.max(floorA, floorB)
            : (floorB ?? floorA ?? null);

        const createdLink = {
            linkId,
            pairKey,
            fromSummaryKey: entryA.summaryKey,
            toSummaryKey: entryB.summaryKey,
            fromFloor: floorA,
            toFloor: floorB,
            type: rel.type,
            label: PLOT_LINK_LABELS[rel.type] || '关联',
            status: rel.status,
            evidence: rel.evidence,
            establishedAtFloor,
            establishedBy: rel.establishedBy,
            sharedEntities: sharedEntities.slice(0, 6),
            fromRevision: entryA.sourceRevision,
            toRevision: entryB.sourceRevision,
            updatedAt: new Date().toISOString(),
        };
        overlay.links[linkId] = createdLink;
        addLinkToIndex(createdLink);
        touchedSourcesForCap.add(entryA.summaryKey);
        added += 1;
    };

    const evaluatedPairs = new Set();
    const runPairOnce = (a, b) => {
        const k = `${a.summaryKey}=>${b.summaryKey}`;
        if (evaluatedPairs.has(k)) return;
        evaluatedPairs.add(k);
        evaluatePair(a, b);
    };

    for (const target of targets) {
        const peers = collectDeterministicPeers(target);
        const ft = target.primaryFloor ?? Number.MAX_SAFE_INTEGER;
        for (const peer of peers) {
            const fp = peer.primaryFloor ?? Number.MAX_SAFE_INTEGER;
            if (fp < ft) runPairOnce(peer, target);
            else if (ft < fp) runPairOnce(target, peer);
            else if (peer.summaryKey < target.summaryKey) runPairOnce(peer, target);
            else runPairOnce(target, peer);
        }
    }

    // 4. Deterministically enforce `MAX_LINKS_PER_SUMMARY_OUT` per source so incremental === cold full rebuild 100%!
    const compareOutLinks = (a, b) => {
        const userA = a.establishedBy === 'user' ? 0 : 1;
        const userB = b.establishedBy === 'user' ? 0 : 1;
        if (userA !== userB) return userA - userB;
        const stA = a.status === 'confirmed' ? 0 : 1;
        const stB = b.status === 'confirmed' ? 0 : 1;
        if (stA !== stB) return stA - stB;
        const trA = LINK_TYPE_RANK[a.type] ?? 9;
        const trB = LINK_TYPE_RANK[b.type] ?? 9;
        if (trA !== trB) return trA - trB;
        const toA = a.toFloor ?? Number.MAX_SAFE_INTEGER;
        const toB = b.toFloor ?? Number.MAX_SAFE_INTEGER;
        if (toA !== toB) return toA - toB;
        return String(a.linkId || '').localeCompare(String(b.linkId || ''));
    };
    if (touchedSourcesForCap.size) {
        for (const srcKey of touchedSourcesForCap) {
            const idSet = linksByFrom.get(srcKey);
            if (!idSet || idSet.size <= MAX_LINKS_PER_SUMMARY_OUT) continue;
            const list = [];
            for (const lid of idSet) {
                const l = overlay.links[lid];
                if (l) list.push(l);
            }
            if (list.length <= MAX_LINKS_PER_SUMMARY_OUT) continue;
            list.sort(compareOutLinks);
            for (let i = MAX_LINKS_PER_SUMMARY_OUT; i < list.length; i += 1) {
                if (list[i].establishedBy === 'user') continue;
                delete overlay.links[list[i].linkId];
                removeLinkFromIndex(list[i]);
                pruned += 1;
            }
        }
    }

    if (added > 0 || pruned > 0) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }
    overlay.linksSyncedRevision = Number(overlay.lastSyncRevision || 0);
    const activeCache = PLOT_INDEX_CACHE.get(overlay);
    if (activeCache) {
        activeCache.linksSyncedRevision = overlay.linksSyncedRevision;
        activeCache.rejectedCount = rejectedCount;
    }

    return {
        added,
        pruned,
        totalLinks: Object.keys(overlay.links).length,
        overlay,
    };
}

/**
 * Persists a user tombstone rejecting a wrong plot-vein link so subsequent syncs or reloads NEVER auto-restore it.
 */
export function rejectSummaryVeinLink(state, linkId, { reason = '用户已解除关联' } = {}) {
    const overlay = ensureSummaryOverlay(state);
    const link = overlay.links[linkId];
    if (!link) return { ok: false, reason: 'link_not_found' };
    const pairKey = link.pairKey || makePlotLinkPairKey(link.fromSummaryKey, link.toSummaryKey, link.type);
    const wildcardKey = makePlotLinkWildcardPairKey(link.fromSummaryKey, link.toSummaryKey);
    const tombstone = {
        pairKey,
        fromSummaryKey: link.fromSummaryKey,
        toSummaryKey: link.toSummaryKey,
        type: link.type,
        reason: clip(reason, 64),
        rejectedAt: new Date().toISOString(),
    };
    overlay.rejectedLinks[pairKey] = tombstone;
    overlay.rejectedLinks[wildcardKey] = { ...tombstone, pairKey: wildcardKey, type: '*' };
    delete overlay.links[linkId];
    const cacheForReject = PLOT_INDEX_CACHE.get(overlay);
    if (cacheForReject) {
        cacheForReject.linksByFrom?.get(link.fromSummaryKey)?.delete(linkId);
        cacheForReject.linksByTo?.get(link.toSummaryKey)?.delete(linkId);
        cacheForReject.rejectedCount = Object.keys(overlay.rejectedLinks || {}).length;
        cacheForReject.linksSyncedRevision = -1;
    }
    overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    overlay.linksSyncedRevision = Number(overlay.lastSyncRevision || 0);
    return { ok: true, pairKey, linkId };
}

/**
 * Allows the user to confirm/correct an existing plot-vein link's type, status, or evidence note.
 */
export function correctSummaryVeinLink(state, linkId, patch = {}) {
    const overlay = ensureSummaryOverlay(state);
    const link = overlay.links[linkId];
    if (!link) return { ok: false, reason: 'link_not_found' };
    const nextType = patch.type && PLOT_LINK_LABELS[patch.type] ? patch.type : link.type;
    const nextStatus = patch.status === 'confirmed' || patch.status === 'tentative' ? patch.status : 'confirmed';
    const nextEvidence = typeof patch.evidence === 'string' && patch.evidence.trim()
        ? clip(patch.evidence, 90)
        : (typeof patch.reason === 'string' && patch.reason.trim() ? clip(patch.reason, 90) : link.evidence);
    const nextPairKey = makePlotLinkPairKey(link.fromSummaryKey, link.toSummaryKey, nextType);
    const wildcardKey = makePlotLinkWildcardPairKey(link.fromSummaryKey, link.toSummaryKey);
    // If changing type, remove any stale rejection tombstone for the newly chosen type and tombstone the old wrong type.
    if (nextType !== link.type) {
        const oldPairKey = link.pairKey || makePlotLinkPairKey(link.fromSummaryKey, link.toSummaryKey, link.type);
        overlay.rejectedLinks[oldPairKey] = {
            pairKey: oldPairKey,
            fromSummaryKey: link.fromSummaryKey,
            toSummaryKey: link.toSummaryKey,
            type: link.type,
            reason: `用户更正为「${PLOT_LINK_LABELS[nextType]}」`,
            rejectedAt: new Date().toISOString(),
        };
        delete overlay.rejectedLinks[nextPairKey];
        delete overlay.rejectedLinks[wildcardKey];
    }
    overlay.links[linkId] = {
        ...link,
        type: nextType,
        label: PLOT_LINK_LABELS[nextType] || link.label,
        status: nextStatus,
        evidence: nextEvidence,
        pairKey: nextPairKey,
        establishedBy: 'user',
        updatedAt: new Date().toISOString(),
    };
    overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    overlay.linksSyncedRevision = Number(overlay.lastSyncRevision || 0);
    return { ok: true, link: overlay.links[linkId] };
}

/**
 * Time-travel / branch-rewind / restricted-POV safe view projection for a summary's plot veins & events.
 *
 * Guarantees:
 * - Zero per-character summary duplication!
 * - When viewing early history (`maxFloor`), rewound timeline, or restricted character POV (`perspective`),
 *   ALL future or unauthorized titles, counts, tags, snippets, and jump targets are strictly filtered out!
 */
export function querySummaryVeinsView(state, summaryKeyOrHash, {
    maxFloor = Infinity,
    perspective = '',
    knownPeople = [],
    povAliases = [],
} = {}) {
    const overlay = state?.summaryOverlay;
    if (!overlay || typeof overlay !== 'object') {
        return {
            found: false,
            summaryKey: '',
            events: [],
            causes: [],
            followUps: [],
            totalLinks: 0,
            confirmedCount: 0,
            tentativeCount: 0,
            verificationHints: [],
        };
    }

    let entry = overlay.bySummary?.[summaryKeyOrHash] || null;
    if (!entry) {
        entry = Object.values(overlay.bySummary || {}).find(e => e && (e.summaryHash === summaryKeyOrHash || e.summaryKey === `story:${summaryKeyOrHash}`)) || null;
    }
    if (!entry) {
        return {
            found: false,
            summaryKey: '',
            events: [],
            causes: [],
            followUps: [],
            totalLinks: 0,
            confirmedCount: 0,
            tentativeCount: 0,
            verificationHints: [],
        };
    }

    // Strict maxFloor guard on the target summary itself (prevent viewing future or cross-boundary summaries on rewound timelines!).
    const entryFloors = Array.isArray(entry.sourceFloors) ? entry.sourceFloors.filter(Number.isInteger) : [];
    const entryOutOfScope = !entry.carriedOver && !entry.externalImport && Boolean(
        (Number.isInteger(entry.primaryFloor) && entry.primaryFloor > maxFloor)
        || (entryFloors.length > 0 && entryFloors.some(fl => fl > maxFloor)),
    );
    if (entryOutOfScope) {
        return {
            found: false,
            summaryKey: '',
            events: [],
            causes: [],
            followUps: [],
            totalLinks: 0,
            confirmedCount: 0,
            tentativeCount: 0,
            verificationHints: [],
        };
    }

    const povObj = (() => {
        if (!perspective) return null;
        if (typeof perspective === 'string') {
            const p = perspective.trim();
            if (!p || /^(?:omniscient|all|auto|none|global)$/i.test(p)) return null;
            return { mode: 'character', character: p };
        }
        if (typeof perspective === 'object') {
            const mode = String(perspective.mode || '').trim().toLowerCase();
            if (!mode || mode === 'omniscient' || mode === 'all' || mode === 'global') return null;
            if (mode === 'character' || mode === 'group_intersection' || mode === 'public_only') return perspective;
            return { mode: 'public_only' };
        }
        return { mode: 'public_only' };
    })();
    const effectiveScopedFacts = state?.facts || null;

    const cardPeople = (Array.isArray(state?.facts?.cards) ? state.facts.cards : [])
        .filter(c => {
            if (!c || c.kind !== 'person' || !c.name) return false;
            if (c.carriedOver || c.externalImport || !Number.isFinite(maxFloor)) return true;
            const cFloors = Array.isArray(c.floors) ? c.floors.filter(Number.isInteger) : [];
            return !cFloors.length || cFloors.some(fl => fl <= maxFloor);
        })
        .map(c => String(c.name).trim());
    const effectiveKnownPeople = [...new Set([
        ...(Array.isArray(knownPeople) ? knownPeople : []),
        ...cardPeople,
        ...(povObj?.character ? [povObj.character] : []),
    ])];

    const liveRawContentByHash = new Map();
    for (const list of [state?.storySummaries, state?.blocks]) {
        for (const item of (Array.isArray(list) ? list : [])) {
            if (item?.hash && item?.content) liveRawContentByHash.set(item.hash, String(item.content));
        }
    }

    const isTextAllowed = (text, meta = {}) => {
        if (!povObj) return true;
        const cleanText = String(text || '');
        const ep = analyzeProseEpistemicProfile(cleanText, { knownPeople: effectiveKnownPeople });
        const mergedKnown = [...new Set([...(meta.knownBy || []), ...(ep.secretInfo.knownBy || [])])];
        const mergedHidden = [...new Set([...(meta.hiddenFrom || []), ...(ep.secretInfo.hiddenFrom || [])])];
        const isPriv = Boolean(meta.privacyRestricted || ep.secretInfo.isSecret);
        const verdict = isAllowedForPerspective(
            {
                text: cleanText,
                knownBy: mergedKnown,
                uninformedBy: mergedHidden,
                povRestriction: isPriv
                    ? { secret: true, restrictedTo: mergedKnown, hiddenFrom: mergedHidden }
                    : null,
            },
            povObj,
            { knownPeople: effectiveKnownPeople, povAliases, scopedFacts: effectiveScopedFacts },
        );
        return Boolean(verdict?.allowed && !verdict?.redacted);
    };

    // 1. Visible events on this summary (strictly filtered by maxFloor & perspective).
    const events = [];
    const totalDeclaredEvents = Array.isArray(entry.eventIds) ? entry.eventIds.length : 0;
    for (const evId of (entry.eventIds || [])) {
        const ev = overlay.events?.[evId];
        if (!ev) continue;
        const src = (ev.sources || []).find(s => s.summaryKey === entry.summaryKey);
        if (!src) continue;
        if (Number.isInteger(src.floor) && src.floor > maxFloor) continue;
        if (!isTextAllowed(src.evidenceSnippet || ev.overview, src)) continue;

        // Visible cross-floor sources of this event (filtering out any future or POV-forbidden floors!).
        const visibleFloors = (ev.sources || [])
            .filter(s => !(Number.isInteger(s.floor) && s.floor > maxFloor) && isTextAllowed(s.evidenceSnippet, s))
            .map(s => s.floor)
            .filter(Number.isInteger);

        events.push({
            eventId: ev.eventId,
            title: ev.title,
            overview: textCitesFutureFloor(ev.overview, maxFloor) ? clip(src.evidenceSnippet || ev.title, 120) : ev.overview,
            snippet: src.evidenceSnippet,
            time: src.time || ev.time || '',
            location: src.location || ev.location || '',
            entities: [...(ev.entities || [])],
            floors: [...new Set(visibleFloors)].sort((a, b) => a - b),
            derivedBy: ev.derivedBy || 'local',
        });
    }

    // If restricted POV / maxFloor hid ALL events on this summary, hide the summary completely (zero title/overview leak!).
    if ((totalDeclaredEvents > 0 && events.length === 0)
        || (totalDeclaredEvents === 0 && !isTextAllowed(`${entry.title || ''} ${entry.overview || ''} ${liveRawContentByHash.get(entry.summaryHash) || ''}`, {}))) {
        return {
            found: false,
            summaryKey: '',
            events: [],
            causes: [],
            followUps: [],
            totalLinks: 0,
            confirmedCount: 0,
            tentativeCount: 0,
            verificationHints: [],
        };
    }

    // 2. Visible incoming (causes) & outgoing (followUps) links — O(degree) via cached link index when fresh!
    const causes = [];
    const followUps = [];
    const viewCache = PLOT_INDEX_CACHE.get(overlay);
    let linkPool;
    if (viewCache && viewCache.linksByFrom && viewCache.linksByTo && viewCache.linksSyncedRevision === Number(overlay.linksSyncedRevision)) {
        const ids = new Set();
        const inSet = viewCache.linksByTo.get(entry.summaryKey);
        if (inSet) for (const lid of inSet) ids.add(lid);
        const outSet = viewCache.linksByFrom.get(entry.summaryKey);
        if (outSet) for (const lid of outSet) ids.add(lid);
        linkPool = [];
        for (const lid of ids) {
            const l = overlay.links?.[lid];
            if (l) linkPool.push(l);
        }
    } else {
        linkPool = Object.values(overlay.links || {});
    }

    for (const link of linkPool) {
        if (!link) continue;
        const isIncoming = link.toSummaryKey === entry.summaryKey;
        const isOutgoing = link.fromSummaryKey === entry.summaryKey;
        if (!isIncoming && !isOutgoing) continue;

        // Time-travel / branch-rewind filter: NO link established after `maxFloor` or pointing past `maxFloor`!
        if (Number.isInteger(link.establishedAtFloor) && link.establishedAtFloor > maxFloor) continue;
        if (Number.isInteger(link.fromFloor) && link.fromFloor > maxFloor) continue;
        if (Number.isInteger(link.toFloor) && link.toFloor > maxFloor) continue;
        if (textCitesFutureFloor(link.evidence, maxFloor)) continue;

        const peerKey = isIncoming ? link.fromSummaryKey : link.toSummaryKey;
        const peer = overlay.bySummary?.[peerKey];
        if (!peer) continue;
        if (Number.isInteger(peer.primaryFloor) && peer.primaryFloor > maxFloor) continue;
        if (!peer.carriedOver && !peer.externalImport && Array.isArray(peer.sourceFloors) && peer.sourceFloors.some(fl => Number.isInteger(fl) && fl > maxFloor)) continue;

        // Restricted POV check on link evidence, peer overlay text, peer live raw summary text, AND peer events!
        if (povObj) {
            const peerRaw = liveRawContentByHash.get(peer.summaryHash) || '';
            const peerText = `${entrySummaryText(peer, overlay)} ${peerRaw}`.trim();
            const peerKnown = new Set();
            const peerHidden = new Set();
            let peerPrivacy = false;
            let visiblePeerEvents = 0;
            const totalPeerEvents = Array.isArray(peer.eventIds) ? peer.eventIds.length : 0;
            for (const id of (peer.eventIds || [])) {
                const ev = overlay.events?.[id];
                const src = (ev?.sources || []).find(s => s.summaryKey === peer.summaryKey);
                if (!src) continue;
                if (src.privacyRestricted) peerPrivacy = true;
                for (const k of (src.knownBy || [])) peerKnown.add(k);
                for (const h of (src.hiddenFrom || [])) peerHidden.add(h);
                if (isTextAllowed(src.evidenceSnippet || ev.overview, src)) visiblePeerEvents += 1;
            }
            if ((totalPeerEvents > 0 && visiblePeerEvents === 0)
                || !isTextAllowed(link.evidence, {})
                || !isTextAllowed(peerText, {
                    privacyRestricted: peerPrivacy,
                    knownBy: [...peerKnown],
                    hiddenFrom: [...peerHidden],
                })) {
                continue;
            }
        }

        const safePeerOverview = textCitesFutureFloor(peer.overview, maxFloor) ? '' : (peer.overview || '');
        const item = {
            linkId: link.linkId,
            direction: isIncoming ? 'cause' : 'followUp',
            type: link.type,
            label: link.label || PLOT_LINK_LABELS[link.type] || '关联',
            status: link.status === 'confirmed' ? 'confirmed' : 'tentative',
            statusLabel: link.status === 'confirmed' ? '已证实' : '待确认',
            evidence: link.evidence || '',
            establishedAtFloor: link.establishedAtFloor ?? null,
            establishedBy: link.establishedBy || 'local_window',
            peerSummaryKey: peer.summaryKey,
            peerSummaryHash: peer.summaryHash,
            peerTitle: peer.title || '剧情摘要',
            peerOverview: safePeerOverview,
            peerFloor: peer.primaryFloor ?? null,
            peerTime: peer.time || '',
            sharedEntities: [...(link.sharedEntities || [])],
        };
        if (isIncoming) causes.push(item);
        else followUps.push(item);
    }

    causes.sort((a, b) => (a.peerFloor ?? 0) - (b.peerFloor ?? 0));
    followUps.sort((a, b) => (a.peerFloor ?? 0) - (b.peerFloor ?? 0));

    const someEventFiltered = totalDeclaredEvents > 0 && events.length < totalDeclaredEvents;
    const rawOverview = String(entry.overview || '');
    const safeOverview = (someEventFiltered || textCitesFutureFloor(rawOverview, maxFloor) || !isTextAllowed(rawOverview, {}))
        ? clip(events.map(e => e.overview || e.snippet || e.title).filter(Boolean).join('；'), 140)
        : rawOverview;
    const visibleEventsText = events.map(e => `${e.title} ${e.overview} ${e.snippet}`).join(' ');
    const safeParticipants = (Array.isArray(entry.participants) ? entry.participants : []).filter(p => {
        if (!p?.name) return false;
        if (!someEventFiltered) return true;
        return visibleEventsText.includes(p.name);
    });
    const isEntryHiddenForPov = targetEntry => {
        if (!povObj || !targetEntry) return false;
        const rawText = liveRawContentByHash.get(targetEntry.summaryHash) || '';
        const fullText = `${entrySummaryText(targetEntry, overlay)} ${rawText}`.trim();
        const kSet = new Set();
        const hSet = new Set();
        let priv = false;
        let visEvs = 0;
        const totEvs = Array.isArray(targetEntry.eventIds) ? targetEntry.eventIds.length : 0;
        for (const id of (targetEntry.eventIds || [])) {
            const ev = overlay.events?.[id];
            const src = (ev?.sources || []).find(s => s.summaryKey === targetEntry.summaryKey);
            if (!src) continue;
            if (src.privacyRestricted) priv = true;
            for (const k of (src.knownBy || [])) kSet.add(k);
            for (const h of (src.hiddenFrom || [])) hSet.add(h);
            if (isTextAllowed(src.evidenceSnippet || ev.overview, src)) visEvs += 1;
        }
        return (totEvs > 0 && visEvs === 0)
            || !isTextAllowed(fullText, { privacyRestricted: priv, knownBy: [...kSet], hiddenFrom: [...hSet] });
    };
    const citesHiddenFloorForPov = note => {
        if (!povObj || !note) return false;
        for (const m of String(note).matchAll(/第\s*(\d{1,6})\s*楼/g)) {
            const fl = Number(m[1]);
            if (!Number.isInteger(fl)) continue;
            for (const cand of Object.values(overlay.bySummary || {})) {
                if (!cand) continue;
                const onFloor = cand.primaryFloor === fl || (Array.isArray(cand.sourceFloors) && cand.sourceFloors.includes(fl));
                if (onFloor && isEntryHiddenForPov(cand)) return true;
            }
        }
        return false;
    };
    const safeVerificationHints = (Array.isArray(entry.verificationHints) ? entry.verificationHints : []).filter(vh => {
        if (!vh || typeof vh !== 'object') return false;
        const note = String(vh.note || '');
        if (textCitesFutureFloor(note, maxFloor)) return false;
        if (!isTextAllowed(note, {})) return false;
        if (citesHiddenFloorForPov(note)) return false;
        return true;
    });

    const allVisible = [...causes, ...followUps];
    return {
        found: true,
        summaryKey: entry.summaryKey,
        summaryHash: entry.summaryHash,
        title: entry.title || '',
        overview: safeOverview,
        time: entry.time || '',
        location: entry.location || '',
        sourceKind: entry.sourceKind || 'generic',
        derivedBy: entry.derivedBy || 'local',
        participants: safeParticipants,
        events,
        causes,
        followUps,
        totalLinks: allVisible.length,
        confirmedCount: allVisible.filter(l => l.status === 'confirmed').length,
        tentativeCount: allVisible.filter(l => l.status === 'tentative').length,
        verificationHints: safeVerificationHints,
    };
}

const nowMsLinks = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const defaultYieldLinks = () => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Phase 5E-4: Frame-sliced, cancellable async cold/incremental plot-vein builder.
 *
 * Guarantees:
 * - Builds strictly onto a detached draft overlay (0 mutation to live `state.summaryOverlay` mid-build).
 * - Yields cooperatively whenever a micro-batch exceeds `timeBudgetMs` (default 12 ms).
 * - Produces 100% identical links/events/bySummary output to synchronous `syncPlotVeinLinks`.
 * - Discards draft cleanly on `signal?.aborted`, `!isCurrent()`, or chat-length/revision drift.
 * - Atomically swaps `state.summaryOverlay = draft` and primes `PLOT_INDEX_CACHE` ONLY after
 *   complete validation, so half-built state NEVER enters recall!
 */
export async function syncPlotVeinLinksAsync(state, {
    chat = [],
    chatId = '',
    getSwipeKey = null,
    scope = null,
    ledger = null,
    touchedSummaryKeys = null,
    forceRebuild = false,
    timeBudgetMs = 12,
    signal = null,
    isCurrent = () => true,
    yieldToUi = defaultYieldLinks,
    onProgress = null,
} = {}) {
    const startLiveOverlay = state?.summaryOverlay || null;
    const startRev = Number(startLiveOverlay?.lastSyncRevision || 0);
    const startChatLen = Array.isArray(chat) ? chat.length : 0;
    const startSourceFp = computeAsyncSourceFingerprint(state, chat);
    const budget = Math.max(2, Number(timeBudgetMs) || 12);
    const shouldAbort = () => Boolean(
        signal?.aborted
        || !isCurrent()
        || (state?.summaryOverlay !== startLiveOverlay && startLiveOverlay !== null)
        || Number(state?.summaryOverlay?.lastSyncRevision || 0) !== startRev
        || (Array.isArray(chat) && chat.length !== startChatLen)
        || computeAsyncSourceFingerprint(state, chat) !== startSourceFp,
    );
    const cancelledRes = (reason = 'cancelled') => ({
        cancelled: true,
        reason,
        added: 0,
        pruned: 0,
        totalLinks: Object.keys(state?.summaryOverlay?.links || {}).length,
        overlay: state?.summaryOverlay || null,
        sliceCount: 0,
        maxSliceMs: 0,
    });

    if (shouldAbort()) return cancelledRes();

    const syncRes = await syncSummaryOverlayAsync(state, {
        chat,
        chatId,
        getSwipeKey,
        scope,
        forceRebuild,
        timeBudgetMs: budget,
        signal,
        isCurrent,
        yieldToUi,
        commitToState: false,
        onProgress,
    });
    if (syncRes.cancelled || shouldAbort()) return cancelledRes(syncRes.reason || 'cancelled');

    const overlay = syncRes.overlay;
    const effectiveTouched = new Set([
        ...(Array.isArray(touchedSummaryKeys) ? touchedSummaryKeys : []),
        ...(syncRes.touchedSummaryKeys || []),
    ]);
    const currentOverlayRev = Number(overlay.lastSyncRevision || 0);
    const hasSyncedBefore = overlay.linksSyncedRevision != null && Number.isFinite(Number(overlay.linksSyncedRevision));

    if (!forceRebuild && hasSyncedBefore && Number(overlay.linksSyncedRevision) === currentOverlayRev && !effectiveTouched.size && !ledger) {
        return {
            cancelled: false,
            added: 0,
            pruned: 0,
            totalLinks: Object.keys(overlay.links || {}).length,
            overlay: state?.summaryOverlay || overlay,
            sliceCount: syncRes.sliceCount || 0,
            maxSliceMs: syncRes.maxSliceMs || 0,
        };
    }

    let sliceStart = nowMsLinks();
    let sliceCount = (syncRes.sliceCount || 0) + 1;
    let maxSliceMs = syncRes.maxSliceMs || 0;
    const maybeYield = async (phase, done, total) => {
        const elapsed = nowMsLinks() - sliceStart;
        if (elapsed >= budget) {
            if (elapsed > maxSliceMs) maxSliceMs = elapsed;
            onProgress?.({ phase, done, total });
            await yieldToUi();
            sliceCount += 1;
            sliceStart = nowMsLinks();
            return true;
        }
        return false;
    };

    const rejectedCount = Object.keys(overlay.rejectedLinks || {}).length;
    const allEntries = Object.values(overlay.bySummary)
        .filter(Boolean)
        .sort((a, b) => {
            const fa = a.primaryFloor ?? Number.MAX_SAFE_INTEGER;
            const fb = b.primaryFloor ?? Number.MAX_SAFE_INTEGER;
            if (fa !== fb) return fa - fb;
            return a.summaryKey.localeCompare(b.summaryKey);
        });
    const liveKeySet = new Set(allEntries.map(e => e.summaryKey));

    // 1. Prune broken/drifted auto links on detached draft.
    let pruned = 0;
    const freedSourceKeys = new Set();
    const existingLinkEntries = Object.entries(overlay.links);
    for (let i = 0; i < existingLinkEntries.length; i += 1) {
        const [linkId, link] = existingLinkEntries[i];
        if (!link) { delete overlay.links[linkId]; pruned += 1; continue; }
        const fromEntry = overlay.bySummary[link.fromSummaryKey];
        const toEntry = overlay.bySummary[link.toSummaryKey];
        const missingEnd = !fromEntry || !toEntry || !liveKeySet.has(link.fromSummaryKey) || !liveKeySet.has(link.toSummaryKey);
        const revDrifted = Boolean(
            (fromEntry && link.fromRevision && fromEntry.sourceRevision !== link.fromRevision)
            || (toEntry && link.toRevision && toEntry.sourceRevision !== link.toRevision),
        );
        const exactRejected = Boolean(overlay.rejectedLinks?.[makePlotLinkPairKey(link.fromSummaryKey, link.toSummaryKey, link.type)]);
        const wildcardRejected = Boolean(overlay.rejectedLinks?.[makePlotLinkWildcardPairKey(link.fromSummaryKey, link.toSummaryKey)]);
        const isProtectedConfirmed = link.establishedBy === 'user' || (link.establishedBy === 'llm' && link.status === 'confirmed');
        const userRejected = exactRejected || (!isProtectedConfirmed && wildcardRejected);
        const shouldRecompute = forceRebuild || !hasSyncedBefore || effectiveTouched.has(link.fromSummaryKey) || effectiveTouched.has(link.toSummaryKey);
        if (missingEnd || revDrifted || userRejected || (shouldRecompute && !isProtectedConfirmed)) {
            if (fromEntry && liveKeySet.has(link.fromSummaryKey)) freedSourceKeys.add(link.fromSummaryKey);
            if (toEntry && liveKeySet.has(link.toSummaryKey)) freedSourceKeys.add(link.toSummaryKey);
            delete overlay.links[linkId];
            pruned += 1;
        }
        if ((i & 63) === 63) {
            await maybeYield('prune_links', i + 1, existingLinkEntries.length);
            if (shouldAbort()) return cancelledRes();
        }
    }

    const needFullSweep = Boolean(forceRebuild || !hasSyncedBefore);
    const targets = needFullSweep
        ? allEntries
        : allEntries.filter(e => effectiveTouched.has(e.summaryKey) || freedSourceKeys.has(e.summaryKey));

    if (!targets.length) {
        if (shouldAbort()) return cancelledRes();
        overlay.linksSyncedRevision = Number(overlay.lastSyncRevision || 0);
        if (state && typeof state === 'object') state.summaryOverlay = overlay;
        return {
            cancelled: false,
            added: 0,
            pruned,
            totalLinks: Object.keys(overlay.links).length,
            overlay,
            sliceCount,
            maxSliceMs: Number(Math.max(maxSliceMs, nowMsLinks() - sliceStart).toFixed(2)),
        };
    }

    const knownPeopleSet = new Set(
        (Array.isArray(state?.facts?.cards) ? state.facts.cards : [])
            .filter(c => c?.kind === 'person' && c.name)
            .map(c => c.name),
    );
    for (const entry of allEntries) {
        for (const p of (entry.participants || [])) {
            if (p?.name && p.name.length >= 2) knownPeopleSet.add(p.name);
        }
    }
    const knownPeopleList = [...knownPeopleSet];
    const knownPeopleKey = knownPeopleList.length <= 64 ? knownPeopleList.join('\u0001') : String(knownPeopleList.length);

    const entityTimeline = new Map();
    const entitySalient = new Map();
    const eventBuckets = new Map();
    const floorEntriesMap = new Map();
    const entryIndexMap = new Map();
    const entryMetaCache = new Map();
    const linksByFrom = new Map();
    const linksByTo = new Map();

    const addLinkToIndex = link => {
        if (!link?.linkId) return;
        let fSet = linksByFrom.get(link.fromSummaryKey);
        if (!fSet) { fSet = new Set(); linksByFrom.set(link.fromSummaryKey, fSet); }
        fSet.add(link.linkId);
        let tSet = linksByTo.get(link.toSummaryKey);
        if (!tSet) { tSet = new Set(); linksByTo.set(link.toSummaryKey, tSet); }
        tSet.add(link.linkId);
    };
    const removeLinkFromIndex = link => {
        if (!link?.linkId) return;
        linksByFrom.get(link.fromSummaryKey)?.delete(link.linkId);
        linksByTo.get(link.toSummaryKey)?.delete(link.linkId);
    };

    // 2. Time-sliced entry indexing.
    for (let idx = 0; idx < allEntries.length; idx += 1) {
        const entry = allEntries[idx];
        entryIndexMap.set(entry.summaryKey, idx);
        const ents = entryEntities(entry, overlay);
        const text = entrySummaryText(entry, overlay);
        const people = entryPeopleSet(entry, knownPeopleList, text);
        const isSalient = SALIENT_LINK_CUE_RE.test(text);
        const meta = { sourceRevision: entry.sourceRevision, ents, entSet: new Set(ents), text, people, isSalient, nonPersonBigrams: null };
        entryMetaCache.set(entry.summaryKey, meta);
        if (Number.isInteger(entry.primaryFloor)) {
            let fArr = floorEntriesMap.get(entry.primaryFloor);
            if (!fArr) { fArr = []; floorEntriesMap.set(entry.primaryFloor, fArr); }
            fArr.push(entry);
        }
        for (const ent of meta.ents) {
            let arr = entityTimeline.get(ent);
            if (!arr) { arr = []; entityTimeline.set(ent, arr); }
            arr.push(entry);
            if (meta.isSalient) {
                let sArr = entitySalient.get(ent);
                if (!sArr) { sArr = []; entitySalient.set(ent, sArr); }
                sArr.push(entry);
            }
        }
        for (const evId of (entry.eventIds || [])) {
            let arr = eventBuckets.get(evId);
            if (!arr) { arr = []; eventBuckets.set(evId, arr); }
            arr.push(entry);
        }
        if ((idx & 31) === 31) {
            await maybeYield('index_entries', idx + 1, allEntries.length);
            if (shouldAbort()) return cancelledRes();
        }
    }
    for (const link of Object.values(overlay.links)) addLinkToIndex(link);

    const { ledgerEdges, threadEdges } = collectFactAndLedgerEdges(state, ledger);
    const ledgerByTargetFloor = new Map();
    const ledgerBySourceFloor = new Map();
    const registerFloorMap = edgeMap => {
        for (const edgeKey of edgeMap.keys()) {
            const parts = edgeKey.split('->');
            const fA = Number(parts[0]);
            const fB = Number(parts[1]);
            if (!Number.isInteger(fA) || !Number.isInteger(fB)) continue;
            if (!ledgerByTargetFloor.has(fB)) ledgerByTargetFloor.set(fB, []);
            ledgerByTargetFloor.get(fB).push(fA);
            if (!ledgerBySourceFloor.has(fA)) ledgerBySourceFloor.set(fA, []);
            ledgerBySourceFloor.get(fA).push(fB);
        }
    };
    registerFloorMap(ledgerEdges);
    registerFloorMap(threadEdges);

    const lowerBoundByOrder = (list, targetIdx) => {
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if ((entryIndexMap.get(list[mid].summaryKey) ?? 0) < targetIdx) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    };

    const collectDeterministicPeers = target => {
        const meta = entryMetaCache.get(target.summaryKey);
        if (!meta) return [];
        const tIdx = entryIndexMap.get(target.summaryKey) ?? 0;
        const beforePeers = new Map();
        const afterPeers = new Map();
        const addBefore = peer => {
            if (!peer || peer.summaryKey === target.summaryKey) return;
            if (beforePeers.size >= MAX_CANDIDATES_PER_SUMMARY * 2) return;
            beforePeers.set(peer.summaryKey, peer);
        };
        const addAfter = peer => {
            if (!peer || peer.summaryKey === target.summaryKey) return;
            if (afterPeers.size >= MAX_CANDIDATES_PER_SUMMARY) return;
            afterPeers.set(peer.summaryKey, peer);
        };
        for (const evId of (target.eventIds || [])) {
            const evList = eventBuckets.get(evId);
            if (!evList || evList.length < 2) continue;
            const pos = lowerBoundByOrder(evList, tIdx);
            for (let i = 0; i < Math.min(2, pos); i += 1) addBefore(evList[i]);
            for (let i = Math.max(0, pos - 4); i < pos; i += 1) addBefore(evList[i]);
            const afterStart = (pos < evList.length && evList[pos].summaryKey === target.summaryKey) ? pos + 1 : pos;
            for (let i = afterStart; i < Math.min(evList.length, afterStart + 2); i += 1) addAfter(evList[i]);
        }
        if (Number.isInteger(target.primaryFloor)) {
            for (const srcFl of (ledgerByTargetFloor.get(target.primaryFloor) || [])) {
                for (const peer of (floorEntriesMap.get(srcFl) || [])) addBefore(peer);
            }
            for (const dstFl of (ledgerBySourceFloor.get(target.primaryFloor) || [])) {
                for (const peer of (floorEntriesMap.get(dstFl) || [])) addAfter(peer);
            }
        }
        const sortedEnts = [...meta.ents].sort((a, b) => {
            const sa = SPECIFIC_ITEM_OR_CASE_RE.test(a) ? 0 : (knownPeopleSet.has(a) ? 2 : 1);
            const sb = SPECIFIC_ITEM_OR_CASE_RE.test(b) ? 0 : (knownPeopleSet.has(b) ? 2 : 1);
            if (sa !== sb) return sa - sb;
            return (entityTimeline.get(a)?.length || 0) - (entityTimeline.get(b)?.length || 0);
        });
        for (const ent of sortedEnts) {
            const list = entityTimeline.get(ent);
            if (!list || list.length < 2) continue;
            const pos = lowerBoundByOrder(list, tIdx);
            for (let i = 0; i < Math.min(2, pos); i += 1) addBefore(list[i]);
            const sList = entitySalient.get(ent);
            if (sList && sList.length) {
                const sPos = lowerBoundByOrder(sList, tIdx);
                for (let i = 0; i < Math.min(2, sPos); i += 1) addBefore(sList[i]);
                for (let i = Math.max(0, sPos - 2); i < sPos; i += 1) addBefore(sList[i]);
            }
            for (let i = Math.max(0, pos - 4); i < pos; i += 1) addBefore(list[i]);
            const afterStart = (pos < list.length && list[pos].summaryKey === target.summaryKey) ? pos + 1 : pos;
            for (let i = afterStart; i < Math.min(list.length, afterStart + 2); i += 1) addAfter(list[i]);
        }
        const merged = new Map(beforePeers);
        for (const [k, v] of afterPeers) if (!merged.has(k)) merged.set(k, v);
        return [...merged.values()];
    };

    const touchedSourcesForCap = new Set();
    let added = 0;
    const evaluatedPairs = new Set();

    const evaluatePair = (entryA, entryB) => {
        if (!entryA || !entryB || entryA.summaryKey === entryB.summaryKey) return;
        const floorA = entryA.primaryFloor;
        const floorB = entryB.primaryFloor;
        if (floorA != null && floorB != null && floorA >= floorB) return;
        if (floorA == null && floorB == null && entryA.summaryKey >= entryB.summaryKey) return;
        const metaA = entryMetaCache.get(entryA.summaryKey);
        const metaB = entryMetaCache.get(entryB.summaryKey);
        if (!metaA || !metaB) return;
        const sharedEntities = metaA.ents.filter(e => metaB.entSet.has(e));
        const sharedEventIds = (entryA.eventIds || []).filter(id => (entryB.eventIds || []).includes(id));
        const hasLedgerOrThreadEdge = floorA != null && floorB != null
            && (ledgerEdges.has(`${floorA}->${floorB}`) || threadEdges.has(`${floorA}->${floorB}`));
        if (!hasLedgerOrThreadEdge && hasDistinctItemIdentityConflict(metaA.text, metaB.text, sharedEntities, {
            peopleA: metaA.people,
            peopleB: metaB.people,
            knownPeopleSet,
        })) {
            return;
        }
        const rel = classifyPairRelation(entryA, entryB, metaA.text, metaB.text, sharedEntities, {
            ledgerEdges,
            threadEdges,
            sharedEventIds,
            knownPeopleSet,
            metaA,
            metaB,
            knownPeopleList,
        });
        if (!rel) return;
        const pairKey = makePlotLinkPairKey(entryA.summaryKey, entryB.summaryKey, rel.type);
        if (isPairRejected(overlay.rejectedLinks, entryA.summaryKey, entryB.summaryKey, rel.type)) return;
        const linkId = `vl:${getHash(pairKey).slice(0, 12)}`;
        if (overlay.links[linkId]) return;
        const establishedAtFloor = floorA != null && floorB != null
            ? Math.max(floorA, floorB)
            : (floorB ?? floorA ?? null);
        const createdLink = {
            linkId,
            pairKey,
            fromSummaryKey: entryA.summaryKey,
            toSummaryKey: entryB.summaryKey,
            fromFloor: floorA,
            toFloor: floorB,
            type: rel.type,
            label: PLOT_LINK_LABELS[rel.type] || '关联',
            status: rel.status,
            evidence: rel.evidence,
            establishedAtFloor,
            establishedBy: rel.establishedBy,
            sharedEntities: sharedEntities.slice(0, 6),
            fromRevision: entryA.sourceRevision,
            toRevision: entryB.sourceRevision,
            updatedAt: new Date().toISOString(),
        };
        overlay.links[linkId] = createdLink;
        addLinkToIndex(createdLink);
        touchedSourcesForCap.add(entryA.summaryKey);
        added += 1;
    };

    // 3. Time-sliced deterministic pair evaluation.
    for (let ti = 0; ti < targets.length; ti += 1) {
        const target = targets[ti];
        const peers = collectDeterministicPeers(target);
        const ft = target.primaryFloor ?? Number.MAX_SAFE_INTEGER;
        for (const peer of peers) {
            const fp = peer.primaryFloor ?? Number.MAX_SAFE_INTEGER;
            const [first, second] = (fp < ft || (fp === ft && peer.summaryKey < target.summaryKey))
                ? [peer, target]
                : [target, peer];
            const k = `${first.summaryKey}=>${second.summaryKey}`;
            if (evaluatedPairs.has(k)) continue;
            evaluatedPairs.add(k);
            evaluatePair(first, second);
        }
        if ((ti & 15) === 15) {
            await maybeYield('evaluate_links', ti + 1, targets.length);
            if (shouldAbort()) return cancelledRes();
        }
    }

    // 4. Deterministic out-degree cap enforcement.
    const compareOutLinks = (a, b) => {
        const userA = a.establishedBy === 'user' ? 0 : 1;
        const userB = b.establishedBy === 'user' ? 0 : 1;
        if (userA !== userB) return userA - userB;
        const stA = a.status === 'confirmed' ? 0 : 1;
        const stB = b.status === 'confirmed' ? 0 : 1;
        if (stA !== stB) return stA - stB;
        const trA = LINK_TYPE_RANK[a.type] ?? 9;
        const trB = LINK_TYPE_RANK[b.type] ?? 9;
        if (trA !== trB) return trA - trB;
        const toA = a.toFloor ?? Number.MAX_SAFE_INTEGER;
        const toB = b.toFloor ?? Number.MAX_SAFE_INTEGER;
        if (toA !== toB) return toA - toB;
        return String(a.linkId || '').localeCompare(String(b.linkId || ''));
    };
    if (touchedSourcesForCap.size) {
        for (const srcKey of touchedSourcesForCap) {
            const idSet = linksByFrom.get(srcKey);
            if (!idSet || idSet.size <= MAX_LINKS_PER_SUMMARY_OUT) continue;
            const list = [];
            for (const lid of idSet) {
                const l = overlay.links[lid];
                if (l) list.push(l);
            }
            if (list.length <= MAX_LINKS_PER_SUMMARY_OUT) continue;
            list.sort(compareOutLinks);
            for (let i = MAX_LINKS_PER_SUMMARY_OUT; i < list.length; i += 1) {
                if (list[i].establishedBy === 'user') continue;
                delete overlay.links[list[i].linkId];
                removeLinkFromIndex(list[i]);
                pruned += 1;
            }
        }
    }

    const tailElapsed = nowMsLinks() - sliceStart;
    if (tailElapsed > maxSliceMs) maxSliceMs = tailElapsed;

    if (shouldAbort()) return cancelledRes('stale_state');
    if (overlay.version !== SUMMARY_OVERLAY_VERSION || typeof overlay.links !== 'object') {
        return cancelledRes('integrity_failed');
    }

    if (added > 0 || pruned > 0) {
        overlay.lastSyncRevision = Number(overlay.lastSyncRevision || 0) + 1;
    }
    overlay.linksSyncedRevision = Number(overlay.lastSyncRevision || 0);
    PLOT_INDEX_CACHE.set(overlay, {
        knownPeopleSet,
        knownPeopleKey,
        allEntries,
        entityTimeline,
        entitySalient,
        eventBuckets,
        floorEntriesMap,
        entryIndexMap,
        entryMetaCache,
        linksByFrom,
        linksByTo,
        rejectedCount,
        linksSyncedRevision: overlay.linksSyncedRevision,
    });

    // Atomic commit into live state!
    if (state && typeof state === 'object') {
        state.summaryOverlay = overlay;
    }
    return {
        cancelled: false,
        added,
        pruned,
        totalLinks: Object.keys(overlay.links).length,
        overlay,
        sliceCount,
        maxSliceMs: Number(maxSliceMs.toFixed(2)),
    };
}
