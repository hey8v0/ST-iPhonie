// Pure evidence/swipe/segment normalization, effective field/reflection/milestone readers,
// and thread lifecycle classifiers.
import { EVIDENCE_VERIFICATION_LEVELS } from './evidence-verify.js';
import {
    factFields,
    pastLimit,
    text,
    clip,
    normalizeName,
    normalizeConfidence,
    floorList,
    extractFloorRefs,
    hearsayMarker,
    cardMentions,
    cardTriggerHits,
    MAX_ACTIVE_FIELD_SEGMENTS,
    REFLECTION_FIELD_KEYS,
    KEY_TRANSITION_FIELD_SET,
} from './schema.js';

export function normalizeSwipeVariantKey(rawKey = '') {
    const s = String(rawKey || '').trim();
    if (!s) return '';
    if (s.startsWith('swipe:')) return s;
    // Legacy format `${swipeId}:${swipeCount}` (e.g. `0:1`, `0:2`, `-1:0`) -> normalize to stable `swipe:<id>`
    // so regenerating extra candidate swipes and switching back to swipe 0 preserves the original variant identity.
    const legacy = /^(-?\d+):(\d+)$/.exec(s);
    if (legacy) {
        const id = Number(legacy[1]);
        return `swipe:${id >= 0 ? id : 0}`;
    }
    if (/^\d+$/.test(s)) return `swipe:${Number(s)}`;
    return s;
}

export function sameSwipeVariant(savedKey, liveKey) {
    const a = normalizeSwipeVariantKey(savedKey);
    if (!a) return true;
    const b = normalizeSwipeVariantKey(liveKey);
    return a === b;
}


function normalizeSegmentMatchText(value) {
    return String(value || '')
        .replace(/[\s；;，,\n]+/g, '')
        .trim();
}

export function segmentsMatchFieldText(rawVal, segments) {
    if (!Array.isArray(segments) || !segments.length) return false;
    const rawNorm = normalizeSegmentMatchText(rawVal);
    if (!rawNorm) return false;
    const segNorm = normalizeSegmentMatchText(segments.map(s => s?.text || '').join(''));
    return rawNorm === segNorm;
}

export function isSourceListStale(list) {
    return Array.isArray(list) && list.length > 0 && list.every(s => s && s.stale === true);
}

export function isSegmentStale(seg) {
    if (!seg || typeof seg !== 'object' || seg.userLocked) return false;
    if (Array.isArray(seg.sources) && seg.sources.length) {
        return seg.sources.every(s => s && s.stale === true);
    }
    return seg.stale === true;
}

export function normalizeFieldEvidenceSegment(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const segText = text(raw.text, 600);
    if (!segText) return null;
    const excerpt = text(raw.excerpt ?? '', 64);
    const note = text(raw.note ?? '', 64);
    const quote = text(raw.quote ?? raw.excerpt ?? raw.snippet ?? raw.source ?? '', 64);
    const sourceChatId = typeof raw.sourceChatId === 'string' && raw.sourceChatId.trim() ? raw.sourceChatId.trim().slice(0, 120) : '';
    const parsedSourceFloor = Number.isInteger(raw.sourceFloor) ? raw.sourceFloor
        : (raw.sourceFloor !== '' && raw.sourceFloor != null && Number.isInteger(Number(raw.sourceFloor)) ? Number(raw.sourceFloor) : null);
    const parsedFloor = raw.floor === null ? null
        : (Number.isInteger(raw.floor) ? raw.floor
            : (raw.floor !== '' && raw.floor != null && Number.isInteger(Number(raw.floor)) ? Number(raw.floor) : null));
    const floor = sourceChatId && parsedFloor == null ? null : parsedFloor;
    const textHash = typeof raw.textHash === 'string' && raw.textHash.trim() ? raw.textHash.trim().slice(0, 32) : '';
    const swipeKey = typeof raw.swipeKey === 'string' && raw.swipeKey.trim()
        ? normalizeSwipeVariantKey(raw.swipeKey.trim()).slice(0, 24)
        : '';
    const sources = normalizeReflectionSourceList(raw.sources);
    const confidence = typeof raw.confidence === 'string' ? normalizeConfidence(raw.confidence) : '';
    const userLocked = raw.userLocked === true;
    const stale = userLocked ? false : (sources.length ? isSourceListStale(sources) : raw.stale === true);
    return {
        text: segText,
        ...(quote ? { quote } : {}),
        ...(excerpt && excerpt !== quote ? { excerpt } : {}),
        ...(note && note !== quote ? { note } : {}),
        ...(floor != null ? { floor } : {}),
        ...(sourceChatId ? { sourceChatId } : {}),
        ...(parsedSourceFloor != null && parsedSourceFloor >= 0 ? { sourceFloor: parsedSourceFloor } : {}),
        ...(textHash ? { textHash } : {}),
        ...(swipeKey ? { swipeKey } : {}),
        ...(sources.length ? { sources } : {}),
        ...(confidence ? { confidence } : {}),
        ...(stale ? { stale: true } : {}),
        ...(userLocked ? { userLocked: true } : {}),
    };
}

export function normalizeEvidenceEntry(raw, fallbackFloor = null) {
    if (typeof raw === 'string') {
        const quote = text(raw, 48);
        if (!quote) return null;
        const refs = extractFloorRefs(quote, { max: 1 });
        const floor = refs.length ? refs[0] : (Number.isInteger(fallbackFloor) ? fallbackFloor : null);
        return { quote, ...(floor != null ? { floor } : {}) };
    }
    if (!raw || typeof raw !== 'object') return null;
    const segments = Array.isArray(raw.segments)
        ? raw.segments.map(normalizeFieldEvidenceSegment).filter(Boolean).slice(0, MAX_ACTIVE_FIELD_SEGMENTS)
        : [];
    const sources = normalizeReflectionSourceList(raw.sources);
    const excerpt = text(raw.excerpt ?? '', 64);
    const note = text(raw.note ?? '', 64);
    const quote = text(raw.quote ?? raw.excerpt ?? raw.text ?? raw.snippet ?? raw.source ?? '', 64);
    const sourceChatId = typeof raw.sourceChatId === 'string' && raw.sourceChatId.trim() ? raw.sourceChatId.trim().slice(0, 120) : '';
    const parsedSourceFloor = Number.isInteger(raw.sourceFloor) ? raw.sourceFloor
        : (raw.sourceFloor !== '' && raw.sourceFloor != null && Number.isInteger(Number(raw.sourceFloor)) ? Number(raw.sourceFloor) : null);
    const parsedFloor = raw.floor === null ? null
        : (Number.isInteger(raw.floor) ? raw.floor
            : (raw.floor !== '' && raw.floor != null && Number.isInteger(Number(raw.floor)) ? Number(raw.floor) : null));
    const textHash = typeof raw.textHash === 'string' && raw.textHash.trim() ? raw.textHash.trim().slice(0, 32) : '';
    const hasDirectProof = Boolean(textHash || sourceChatId || parsedFloor != null);
    if (!quote && !segments.length && !sources.length && !hasDirectProof) return null;
    const refs = parsedFloor != null || sourceChatId ? (parsedFloor != null ? [parsedFloor] : []) : extractFloorRefs(note || quote, { max: 1 });
    const floor = sourceChatId && parsedFloor == null
        ? null
        : (refs.length ? refs[0] : (!segments.length && !sources.length && Number.isInteger(fallbackFloor) ? fallbackFloor : null));
    const swipeKey = typeof raw.swipeKey === 'string' && raw.swipeKey.trim()
        ? normalizeSwipeVariantKey(raw.swipeKey.trim()).slice(0, 24)
        : '';
    const stale = segments.length
        ? segments.every(isSegmentStale)
        : (sources.length ? isSourceListStale(sources) : raw.stale === true);
    const staleContradicted = stale && raw.staleContradicted === true;
    const rawVer = typeof raw.verification === 'string' ? raw.verification.trim().toLowerCase() : '';
    const verification = EVIDENCE_VERIFICATION_LEVELS.includes(rawVer) ? rawVer : '';
    return {
        ...(quote ? { quote } : {}),
        ...(excerpt && excerpt !== quote ? { excerpt } : {}),
        ...(note && note !== quote ? { note } : {}),
        ...(floor != null ? { floor } : {}),
        ...(sourceChatId ? { sourceChatId } : {}),
        ...(parsedSourceFloor != null && parsedSourceFloor >= 0 ? { sourceFloor: parsedSourceFloor } : {}),
        ...(textHash ? { textHash } : {}),
        ...(swipeKey ? { swipeKey } : {}),
        ...(verification ? { verification } : {}),
        ...(sources.length ? { sources } : {}),
        ...(segments.length ? { segments } : {}),
        ...(stale ? { stale: true } : {}),
        ...(staleContradicted ? { staleContradicted: true } : {}),
    };
}

export function effectiveValueWithEvidence(rawText, ev, { userLocked = false, fallbackCard = null, field = '' } = {}) {
    const clean = String(rawText || '').trim();
    if (!clean) return '';
    if (userLocked) return clean;
    if (ev && typeof ev === 'object') {
        if (Array.isArray(ev.segments) && ev.segments.length && segmentsMatchFieldText(clean, ev.segments)) {
            const valid = ev.segments.filter(seg => seg && seg.text && !isSegmentStale(seg));
            if (!valid.length) return '';
            if (valid.length === ev.segments.length) return clean;
            return valid.map(seg => seg.text).join('；');
        }
        if (Array.isArray(ev.sources) && ev.sources.length) {
            return isSourceListStale(ev.sources) ? '' : clean;
        }
        if (ev.stale === true) return '';
        return clean;
    }
    if (fallbackCard && field && String(fallbackCard.fields?.[field] || '').trim() === clean) {
        return effectiveFieldValue(fallbackCard, field);
    }
    return clean;
}

/**
 * Effective confidence and value of a card field: keeps stored `fieldConfidence` and raw `fields[key]`
 * separate from live evidence validity. Supports per-segment provenance (`fieldEvidence[key].segments`)
 * and multi-source provenance (`fieldEvidence[key].sources`), while enforcing strict consistency with
 * `card.fields[key]` and `card.userFields`.
 */
export function isFieldEvidenceStale(card, key) {
    if (!card || !key) return false;
    if (Array.isArray(card.userFields) && card.userFields.includes(key)) return false;
    const ev = card.fieldEvidence?.[key];
    if (!ev) return false;
    const rawVal = String(card.fields?.[key] || '').trim();
    if (Array.isArray(ev.segments) && ev.segments.length) {
        if (rawVal && !segmentsMatchFieldText(rawVal, ev.segments)) {
            return Array.isArray(ev.sources) && ev.sources.length ? isSourceListStale(ev.sources) : ev.stale === true;
        }
        return ev.segments.every(isSegmentStale);
    }
    if (Array.isArray(ev.sources) && ev.sources.length) {
        return isSourceListStale(ev.sources);
    }
    return ev.stale === true;
}

export function effectiveFieldSegments(card, key) {
    if (!card || !key) return [];
    const rawVal = String(card.fields?.[key] || '').trim();
    if (!rawVal) return [];
    const userLocked = Array.isArray(card.userFields) && card.userFields.includes(key);
    const ev = card.fieldEvidence?.[key];
    if (userLocked) {
        return [{
            text: rawVal,
            confidence: '',
            floor: null,
            quote: '',
        }];
    }
    if (ev && Array.isArray(ev.segments) && ev.segments.length && segmentsMatchFieldText(rawVal, ev.segments)) {
        const out = [];
        for (const seg of ev.segments) {
            if (!seg || !seg.text || isSegmentStale(seg)) continue;
            out.push({
                text: seg.text,
                confidence: seg.userLocked ? '' : (seg.confidence || ''),
                floor: Number.isInteger(seg.floor) ? seg.floor : null,
                quote: seg.quote || '',
            });
        }
        return out;
    }
    if (isFieldEvidenceStale(card, key)) return [];
    return [{
        text: rawVal,
        confidence: card.fieldConfidence?.[key] || '',
        floor: Number.isInteger(ev?.floor) ? ev.floor : null,
        quote: ev?.quote || '',
    }];
}


export function recoverPriorRelationshipTransition(card) {
    if (!card || card.kind !== 'relationship' || !Array.isArray(card.timeline) || !card.timeline.length) return null;
    const ordered = storyOrder(card.timeline);
    for (let i = ordered.length - 1; i >= 0; i--) {
        const item = ordered[i];
        if (!item || item.field !== '当前关系') continue;
        const val = effectiveTimelineFrom(item);
        if (val) {
            return {
                value: val,
                item,
                confidence: item.fromUserLocked ? '' : (item.fromConfidence || ''),
            };
        }
    }
    return null;
}

/**
 * Resolves a relationship card's effective current relationship state (`当前关系`):
 * - Fresh or user-locked evidence returns the stored value directly.
 * - When the latest floor's evidence goes stale due to neutral rewrite/deletion, reliably replays to the newest
 *   still-valid prior state from `card.timeline`.
 * - When the edited floor explicitly contradicts the relationship (e.g. rewritten to a breakup), refuses to resurrect
 *   the prior positive state and marks `pendingCheck: true` instead.
 */
export function effectiveRelationshipState(card) {
    if (!card || card.kind !== 'relationship') {
        return { value: '', recovered: false, pendingCheck: false, prior: null };
    }
    const rawVal = String(card.fields?.['当前关系'] || '').trim();
    if (!rawVal) return { value: '', recovered: false, pendingCheck: false, prior: null };
    const userLocked = Array.isArray(card.userFields) && card.userFields.includes('当前关系');
    const ev = card.fieldEvidence?.['当前关系'];
    if (userLocked || !isFieldEvidenceStale(card, '当前关系')) {
        return {
            value: effectiveValueWithEvidence(rawVal, ev, { userLocked }),
            recovered: false,
            pendingCheck: false,
            prior: null,
        };
    }
    const prior = recoverPriorRelationshipTransition(card);
    if (ev?.staleContradicted === true) {
        return { value: '', recovered: false, pendingCheck: true, prior };
    }
    if (prior?.value) {
        return { value: prior.value, recovered: true, pendingCheck: false, prior };
    }
    return { value: '', recovered: false, pendingCheck: false, prior: null };
}

export function effectiveFieldValue(card, key) {
    if (!card || !key) return '';
    if (card.kind === 'relationship' && key === '当前关系') {
        return effectiveRelationshipState(card).value;
    }
    const rawVal = String(card.fields?.[key] || '').trim();
    if (!rawVal) return '';
    const userLocked = Array.isArray(card.userFields) && card.userFields.includes(key);
    return effectiveValueWithEvidence(rawVal, card.fieldEvidence?.[key], { userLocked });
}

export function effectiveFieldConfidence(card, key) {
    if (!card || !key) return '';
    if (isFieldEvidenceStale(card, key)) return 'guess';
    const userLocked = Array.isArray(card.userFields) && card.userFields.includes(key);
    if (userLocked) return card.fieldConfidence?.[key] || '';
    const rawVal = String(card.fields?.[key] || '').trim();
    const ev = card.fieldEvidence?.[key];
    if (ev && Array.isArray(ev.segments) && ev.segments.length && segmentsMatchFieldText(rawVal, ev.segments)) {
        const valid = ev.segments.filter(seg => seg && seg.text && !isSegmentStale(seg));
        if (!valid.length) return 'guess';
        const levels = [...new Set(valid.map(seg => seg.userLocked ? '' : (seg.confidence || '')).filter(Boolean))];
        if (levels.length === 1) return levels[0];
        if (levels.length === 0) return '';
        if (levels.includes('guess')) return 'guess';
        if (levels.includes('claim')) return 'claim';
        return 'fact';
    }
    return card.fieldConfidence?.[key] || '';
}

export function effectiveTimelineFrom(item) {
    if (!item || typeof item !== 'object') return '';
    return effectiveValueWithEvidence(item.from, item.fromEvidence, { userLocked: item.fromUserLocked === true });
}

export function effectiveTimelineTo(item, card = null) {
    if (!item || typeof item !== 'object') return '';
    return effectiveValueWithEvidence(item.to, item.toEvidence, {
        userLocked: item.toUserLocked === true,
        fallbackCard: card,
        field: item.field || '',
    });
}

export function effectiveThreadStatus(card) {
    if (!card || card.kind !== 'thread') return '';
    if (!isFieldEvidenceStale(card, '状态')) {
        return effectiveFieldValue(card, '状态');
    }
    // Backing evidence for the current 状态 became stale: recover the newest still-valid prior 状态 from timeline,
    // or mark 待核查 when the thread still has valid active content without a settled valid prior status.
    const prior = storyOrder(card.timeline).reverse().find(item => item && item.field === '状态' && effectiveTimelineFrom(item));
    if (prior) return effectiveTimelineFrom(prior);
    const hasValidBody = Boolean(
        effectiveFieldValue(card, '内容')
        || effectiveFieldValue(card, '起因')
        || effectiveFieldValue(card, '参与者'),
    );
    return hasValidBody ? '待核查' : '';
}


export function normalizeReflectionSource(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const sourceChatId = typeof raw.sourceChatId === 'string' && raw.sourceChatId.trim() ? raw.sourceChatId.trim().slice(0, 120) : '';
    const parsedSourceFloor = Number.isInteger(raw.sourceFloor) ? raw.sourceFloor
        : (raw.sourceFloor !== '' && raw.sourceFloor != null && Number.isInteger(Number(raw.sourceFloor)) ? Number(raw.sourceFloor) : null);
    const parsedFloor = raw.floor === null ? null
        : (Number.isInteger(raw.floor) ? raw.floor
            : (raw.floor !== '' && raw.floor != null && Number.isInteger(Number(raw.floor)) ? Number(raw.floor) : null));
    const floor = sourceChatId && parsedFloor == null ? null : parsedFloor;
    const textHash = typeof raw.textHash === 'string' && raw.textHash.trim() ? raw.textHash.trim().slice(0, 32) : '';
    const swipeKey = typeof raw.swipeKey === 'string' && raw.swipeKey.trim()
        ? normalizeSwipeVariantKey(raw.swipeKey.trim()).slice(0, 24)
        : '';
    const stale = raw.stale === true;
    if (floor == null && !sourceChatId && !textHash && !stale) return null;
    return {
        ...(floor != null ? { floor } : {}),
        ...(sourceChatId ? { sourceChatId } : {}),
        ...(parsedSourceFloor != null && parsedSourceFloor >= 0 ? { sourceFloor: parsedSourceFloor } : {}),
        ...(textHash ? { textHash } : {}),
        ...(swipeKey ? { swipeKey } : {}),
        ...(stale ? { stale: true } : {}),
    };
}

export function normalizeReflectionSourceList(rawList) {
    if (!Array.isArray(rawList) || !rawList.length) return [];
    const seen = new Set();
    const out = [];
    for (const raw of rawList) {
        const item = normalizeReflectionSource(raw);
        if (!item) continue;
        const sig = `${item.sourceChatId || ''}|${item.floor ?? ''}|${item.sourceFloor ?? ''}|${item.textHash || ''}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        out.push(item);
        if (out.length >= 12) break;
    }
    return out;
}

export function normalizeReflectionEvidence(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const key of REFLECTION_FIELD_KEYS) {
        const entry = raw[key];
        if (!entry || typeof entry !== 'object') continue;
        const userLocked = entry.userLocked === true;
        const sources = normalizeReflectionSourceList(entry.sources);
        const segments = Array.isArray(entry.segments)
            ? entry.segments
                .map(seg => {
                    if (!seg || typeof seg !== 'object') return null;
                    const segText = text(seg.text, 600);
                    if (!segText) return null;
                    const segSources = normalizeReflectionSourceList(seg.sources);
                    return {
                        text: segText,
                        ...(segSources.length ? { sources: segSources } : {}),
                        ...(seg.stale === true ? { stale: true } : {}),
                    };
                })
                .filter(Boolean)
                .slice(0, 12)
            : [];
        const stale = entry.stale === true;
        if (!userLocked && !sources.length && !segments.length && !stale) continue;
        out[key] = {
            ...(userLocked ? { userLocked: true } : {}),
            ...(sources.length ? { sources } : {}),
            ...(segments.length ? { segments } : {}),
            ...(stale ? { stale: true } : {}),
        };
    }
    return out;
}

export function isReflectionFieldStale(factsOrReflection, key) {
    const reflection = factsOrReflection?.reflection ?? factsOrReflection;
    if (!reflection || !key) return false;
    const ev = reflection.evidence?.[key];
    if (!ev || ev.userLocked) return false;
    if (Array.isArray(ev.segments) && ev.segments.length) {
        return ev.segments.every(seg => seg.stale === true || (Array.isArray(seg.sources) && seg.sources.length > 0 && seg.sources.every(s => s.stale === true)));
    }
    if (ev.stale === true) return true;
    if (Array.isArray(ev.sources) && ev.sources.length) {
        return ev.sources.every(s => s.stale === true);
    }
    return false;
}

export function effectiveReflectionValue(factsOrReflection, key) {
    const reflection = factsOrReflection?.reflection ?? factsOrReflection;
    if (!reflection || !key) return '';
    const rawVal = String(reflection[key] || '').trim();
    if (!rawVal) return '';
    const ev = reflection.evidence?.[key];
    if (!ev || ev.userLocked) return rawVal;
    if (Array.isArray(ev.segments) && ev.segments.length) {
        const valid = ev.segments.filter(seg => {
            if (seg.stale === true) return false;
            if (Array.isArray(seg.sources) && seg.sources.length > 0 && seg.sources.every(s => s.stale === true)) return false;
            return true;
        });
        if (!valid.length) return '';
        if (valid.length === ev.segments.length) return rawVal;
        return valid.map(seg => seg.text).filter(Boolean).join('；');
    }
    if (isReflectionFieldStale(reflection, key)) return '';
    return rawVal;
}

export function effectiveMilestoneText(ms) {
    if (!ms || typeof ms !== 'object') return '';
    if (Array.isArray(ms.segments) && ms.segments.length) {
        const valid = ms.segments.filter(seg => seg && seg.text && !isSegmentStale(seg));
        if (!valid.length) return '';
        return valid.map(seg => seg.text).join('；');
    }
    if (Array.isArray(ms.sources) && ms.sources.length && isSourceListStale(ms.sources)) return '';
    if (ms.stale === true) return '';
    const field = String(ms.field || '').trim();
    const rawFrom = String(ms.from || '').trim();
    const fromVal = rawFrom ? effectiveValueWithEvidence(rawFrom, ms.fromEvidence, { userLocked: ms.fromUserLocked === true }) : '';
    const toVal = String(ms.to || '').trim();
    if (field && (rawFrom || toVal) && KEY_TRANSITION_FIELD_SET.has(field)) {
        if (!fromVal) {
            return `${field}：${toVal || '（清空）'}`;
        }
        const fromConf = ms.fromUserLocked ? '' : (ms.fromConfidence || '');
        const fromPrefix = fromConf && !hearsayMarker.test(fromVal)
            ? (fromConf === 'guess' ? '【推测】' : fromConf === 'claim' ? '【自述】' : '')
            : '';
        return `${field}：${fromPrefix}${fromVal} → ${toVal || '（清空）'}`;
    }
    return String(ms.text || '').trim();
}

export function effectiveMilestoneExcerpt(ms) {
    if (!ms || typeof ms !== 'object') return '';
    if (Array.isArray(ms.segments) && ms.segments.length) {
        const valid = ms.segments.filter(seg => seg && seg.text && !isSegmentStale(seg));
        const quotes = [...new Set(valid.map(seg => String(seg.quote || '').trim()).filter(Boolean))];
        return quotes.length ? clip(quotes.at(-1), 64) : '';
    }
    return String(ms.excerpt || '').trim();
}


export function normalizeFieldEvidence(raw, kind, fallbackFloor = null) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const allowed = factFields[kind] || [];
    const out = {};
    for (const [key, val] of Object.entries(raw)) {
        if (!allowed.includes(key)) continue;
        const entry = normalizeEvidenceEntry(val, fallbackFloor);
        if (entry) out[key] = entry;
    }
    return out;
}

const CLOSED_THREAD_TOKEN_RE = /(?:已了|了结|失效|过期|完成|结束|放弃|作废|取消|兑现|达成|履行|破案|解决|结案|关闭|终止|落幕|已结|告终|\b(?:completed|cancelled|canceled|finished|resolved|closed|settled|expired|abandoned|fulfilled|done)\b)/gi;
const NON_NEGATING_STATUS_ADVERB_RE = /(?:不顾|不惜|毫不|无视|不管|无论|不仅|不止|不但|不过|不久|不料|不得不)/g;
const NEGATED_STATUS_MARKER_RE = /(?:尚未|还未|还没|还没有|仍未|暂未|并未|没有|并未曾|未曾|绝未|远未|还没能|未能|未|不曾|没|不|\b(?:not|never|not\s+yet|still\s+not|yet\s+to)\b)/gi;
const POSITIVE_OVERRIDE_AFTER_NEG_RE = /(?:已|已经|终于|现已|终究还是|最终还是|还是|仍然|还是按时|\b(?:already|finally|now)\b)/i;
const OPEN_ASPECT_BEFORE_RE = /(?:正在|正准备|正打算|正试图|正尝试|尚待|有待|亟待|亟需|等待|待|准备|打算|计划|预计|拟于|拟在|将在|将于|即将|快要|将要|将|准备于|打算在|会在|还要|仍需|尚需|需要|试图|尝试|继续|部分|一半|半数|初步|只|仅|\b(?:being|pending|to\s+be|will|going\s+to|scheduled\s+to|in\s+progress|partially|half)\b)/i;
const OPEN_ASPECT_AFTER_RE = /^(?:中|着|之中|当中|过程|度|了一半|一半|了部分|部分|了半数|半数|了大半|大半|了少半|少半|了少许|少许|了一点|了一小部分|了前[一二三两几]步|了第[一二三四五六七八九十\d]+步|第[一二三四五六七八九十\d]+步|了步骤[一二三四五六七八九十\d]+|步骤[一二三四五六七八九十\d]+|了首步|首步|了第一阶段|进展|了?[一二三四五六七八九半]成)/;
const OPEN_THREAD_OVERRIDE_RE = /^(?:未了|进行中|推进中|待办|待完成|待解决|待确认|待核查|未决|悬而未决|搁置中|有效|开启中|尚未开始|open|pending|ongoing|active|in\s+progress|incomplete|unfinished|unresolved|unfulfilled)$/i;
const PARTIAL_ZH_RATIO_RE = /(?:[一二三四五六七八九半]成|一半|半数|大半|小半|少半|少许|部分|初步|第一阶段|前[一二三两几]步|第[一二三四五六七八九十\d]+步|步骤[一二三四五六七八九十\d]+|首步)/;

function hasNegatedStatusPrefix(nearBefore) {
    const cleaned = String(nearBefore || '').replace(NON_NEGATING_STATUS_ADVERB_RE, '').trim();
    if (!cleaned) return false;
    NEGATED_STATUS_MARKER_RE.lastIndex = 0;
    let lastMatch = null;
    let m;
    while ((m = NEGATED_STATUS_MARKER_RE.exec(cleaned))) lastMatch = m;
    if (!lastMatch) return false;
    const between = cleaned.slice(lastMatch.index + lastMatch[0].length).trim();
    // Allow intervening adverbial/deadline modifiers (e.g. "未按期完成", "未能及时兑现", "尚未彻底解决"),
    // unless a positive completion marker breaks out of the negation scope ("未通知别人便已完成").
    if (between.length > 8) return false;
    if (POSITIVE_OVERRIDE_AFTER_NEG_RE.test(between)) return false;
    return true;
}

function hasPartialProgressIndicator(clause) {
    const raw = String(clause || '');
    if (!raw) return false;
    for (const m of raw.matchAll(/(\d+(?:\.\d+)?)\s*[%％]/g)) {
        const pct = Number(m[1]);
        if (Number.isFinite(pct) && pct < 100) return true;
    }
    for (const m of raw.matchAll(/(\d{1,3})\s*[\/／]\s*(\d{1,3})(?!\d)/g)) {
        const num = Number(m[1]), den = Number(m[2]);
        if (Number.isFinite(num) && Number.isFinite(den) && den > 1 && num < den) return true;
    }
    if (PARTIAL_ZH_RATIO_RE.test(raw) && !/(?:全部|完全|彻底|100\s*[%％])/.test(raw)) return true;
    return false;
}

const REOPEN_CONTRAST_CLAUSE_RE = /^(?:但|但是|不过|可是|然而|却|现已|后来|随后|又|重新|but\b|yet\b|however\b)/i;
const REOPEN_STATUS_ACTION_RE = /(?:重启|重新开启|重新启动|重新开始|恢复进行|再次开启|仍未了|继续推进|仍在推进|继续进行|reopened|restarted|resumed)/i;

export function isThreadStatusSettled(statusValue) {
    const raw = String(statusValue || '').trim();
    if (!raw || OPEN_THREAD_OVERRIDE_RE.test(raw)) return false;
    const clauses = raw.split(/[，,；;。！？!?\n]+/).map(s => s.trim()).filter(Boolean);
    let settled = false;
    for (const clause of clauses) {
        let clauseHasSettled = false;
        let clauseHasOpenAspect = false;
        const clausePartial = hasPartialProgressIndicator(clause);
        CLOSED_THREAD_TOKEN_RE.lastIndex = 0;
        let m;
        while ((m = CLOSED_THREAD_TOKEN_RE.exec(clause))) {
            const fullBefore = clause.slice(0, m.index).trim();
            const nearBefore = clause.slice(Math.max(0, m.index - 12), m.index).trim();
            const after = clause.slice(m.index + m[0].length).trim();
            // Reject negated (including deadline/manner modifiers like "未按期完成"), ongoing/progressive,
            // pending, prospective/future, or partial completion aspects ("已完成50%", "完成2/5", "第一步已完成").
            if (hasNegatedStatusPrefix(nearBefore)
                || OPEN_ASPECT_BEFORE_RE.test(fullBefore)
                || OPEN_ASPECT_AFTER_RE.test(after)
                || clausePartial) {
                clauseHasOpenAspect = true;
                continue;
            }
            clauseHasSettled = true;
        }
        if (clauseHasSettled) {
            settled = true;
        } else if ((clauseHasOpenAspect || REOPEN_STATUS_ACTION_RE.test(clause)) && REOPEN_CONTRAST_CLAUSE_RE.test(clause)) {
            settled = false;
        }
    }
    return settled;
}

const EXPIRED_THREAD_STATUS_RE = /(?:已过期|过期|已逾期|逾期|超期|失效(?![于因])|\b(?:expired|overdue)\b)/i;
const CANCELLED_THREAD_STATUS_RE = /(?:已取消|取消|作废|放弃|撤回|告吹|终止|\b(?:cancelled|canceled|abandoned)\b)/i;

/**
 * Classifies a thread card or status text cleanly into separated lifecycle states
 * (`open` | `in_progress` | `completed` | `expired` | `cancelled`).
 * - Partial step completions (e.g. "第一步已完成", "完成1/3") stay `in_progress`, NEVER `completed`.
 * - `expired` is ONLY reported when explicitly marked expired/overdue (NEVER invented from passage of days without deadline evidence).
 */
export function classifyThreadLifecycleStatus(cardOrStatus) {
    const isCard = Boolean(cardOrStatus && typeof cardOrStatus === 'object');
    const statusRaw = isCard ? effectiveThreadStatus(cardOrStatus) : String(cardOrStatus || '').trim();
    const contentRaw = isCard ? String(effectiveFieldValue(cardOrStatus, '内容') || '') : '';
    const deadlineRaw = isCard ? String(effectiveFieldValue(cardOrStatus, '期限') || '').trim() : '';
    const hasExplicitDeadline = Boolean(deadlineRaw && !/^(?:无|暂无|未知|未定|无期限)$/.test(deadlineRaw));
    const settled = isThreadStatusSettled(statusRaw);

    // Multi-step card guard: if content still explicitly lists unfinished steps alongside partial completion,
    // never classify as `completed` unless the card itself is explicitly settled as all-done/expired/cancelled.
    const contentHasRemainingStep = /(?:未完成|待完成|尚未完成|还未完成|还没完成|待办)/.test(contentRaw);
    const statusIsPartial = hasPartialProgressIndicator(statusRaw) || /(?:进行中|推进中|部分完成|仅完成)/.test(statusRaw);

    const wrap = state => ({ state, status: state, hasExplicitDeadline, deadline: deadlineRaw });
    if (settled) {
        if (EXPIRED_THREAD_STATUS_RE.test(statusRaw) && !hasNegatedStatusPrefix(statusRaw)) {
            return wrap('expired');
        }
        if (CANCELLED_THREAD_STATUS_RE.test(statusRaw) && !hasNegatedStatusPrefix(statusRaw)) {
            return wrap('cancelled');
        }
        if (!contentHasRemainingStep) {
            return wrap('completed');
        }
        return wrap('in_progress');
    }
    if (statusIsPartial || contentHasRemainingStep || /(?:已取|已拿|已找|已完成第|已做到)/.test(`${statusRaw} ${contentRaw}`)) {
        return wrap('in_progress');
    }
    return wrap('open');
}

export function normalizeTimelineEvidence(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const segments = Array.isArray(raw.segments)
        ? raw.segments.map(normalizeFieldEvidenceSegment).filter(Boolean).slice(0, MAX_ACTIVE_FIELD_SEGMENTS)
        : [];
    const sources = normalizeReflectionSourceList(raw.sources);
    const sourceChatId = typeof raw.sourceChatId === 'string' && raw.sourceChatId.trim() ? raw.sourceChatId.trim().slice(0, 120) : '';
    const parsedSourceFloor = Number.isInteger(raw.sourceFloor) ? raw.sourceFloor
        : (raw.sourceFloor !== '' && raw.sourceFloor != null && Number.isInteger(Number(raw.sourceFloor)) ? Number(raw.sourceFloor) : null);
    const parsedFloor = raw.floor === null ? null
        : (Number.isInteger(raw.floor) ? raw.floor
            : (raw.floor !== '' && raw.floor != null && Number.isInteger(Number(raw.floor)) ? Number(raw.floor) : null));
    const floor = sourceChatId && parsedFloor == null ? null : parsedFloor;
    const textHash = typeof raw.textHash === 'string' && raw.textHash.trim() ? raw.textHash.trim().slice(0, 32) : '';
    const swipeKey = typeof raw.swipeKey === 'string' && raw.swipeKey.trim()
        ? normalizeSwipeVariantKey(raw.swipeKey.trim()).slice(0, 24)
        : '';
    const stale = segments.length
        ? segments.every(isSegmentStale)
        : (sources.length ? isSourceListStale(sources) : raw.stale === true);
    if (floor == null && !sourceChatId && !textHash && !stale && !segments.length && !sources.length) return null;
    return {
        ...(floor != null ? { floor } : {}),
        ...(sourceChatId ? { sourceChatId } : {}),
        ...(parsedSourceFloor != null && parsedSourceFloor >= 0 ? { sourceFloor: parsedSourceFloor } : {}),
        ...(textHash ? { textHash } : {}),
        ...(swipeKey ? { swipeKey } : {}),
        ...(sources.length ? { sources } : {}),
        ...(segments.length ? { segments } : {}),
        ...(stale ? { stale: true } : {}),
    };
}


export function cardCausalFloors(card) {
    if (!card) return [];
    const explicit = Array.isArray(card.causalFloors) ? card.causalFloors : [];
    const effCause = effectiveFieldValue(card, '起因');
    const fromCause = effCause ? extractFloorRefs(effCause) : [];
    return floorList([...explicit, ...fromCause], 16);
}

export function cardEffectFloors(card) {
    const effResult = effectiveFieldValue(card, '结果');
    if (!effResult) return [];
    return extractFloorRefs(effResult);
}

// The transitions worth keeping per card: the current-state fields changing from one value to another, and the
// card ending. Capped; the oldest give way. The first value of a field is not a transition. A value is kept short:
// the whole of it is in the history entry, and 经过 goes into every request and injected line.

export const storyOrder = timeline => (timeline || []).map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.floor ?? Infinity) - (b.item.floor ?? Infinity) || a.index - b.index).map(({ item }) => item);
export function describeTransition(item, { max = 0, card = null } = {}) {
    if (item.field === '已结束' || item.field === '恢复') return item.field;
    const show = value => max ? clip(value, max) : value;
    const effFrom = effectiveTimelineFrom(item);
    const effTo = effectiveTimelineTo(item, card);
    const hadRawFrom = Boolean(String(item.from || '').trim());
    const hadRawTo = Boolean(String(item.to || '').trim());
    if (item.past) {
        return effFrom ? `${item.field}：${show(effFrom)}（当时）` : '';
    }
    if (hadRawFrom && !effFrom && (!hadRawTo || !effTo)) return '';
    if (hadRawTo && !effTo) {
        return effFrom ? `${item.field}：${show(effFrom)}（当时）` : '';
    }
    if (hadRawFrom && !effFrom) {
        return effTo ? `${item.field}：${show(effTo)}` : '';
    }
    return `${item.field}：${show(effFrom) || '（空）'} → ${show(effTo) || '（清空）'}`;
}
// A 线索 still standing: active and its effective 状态 (recovering the newest still-valid prior status if the latest
// completion evidence became stale) does not settle/close it.
export function isOpenThread(card) {
    if (!card || card.kind !== 'thread' || card.status !== 'active') return false;
    const status = effectiveThreadStatus(card);
    if (isFieldEvidenceStale(card, '状态') && !status) return false;
    return !isThreadStatusSettled(status);
}
// The latest floor a card was touched at, for putting recent threads first.
export function isTimelineItemActive(item, card = null) {
    if (!item || typeof item !== 'object') return false;
    if (item.field === '已结束' || item.field === '恢复') return true;
    const effFrom = effectiveTimelineFrom(item);
    if (item.past) return Boolean(effFrom);
    const effTo = effectiveTimelineTo(item, card);
    return Boolean(effFrom || effTo);
}

export const latestFloor = card => Math.max(
    -1,
    ...(card?.floors || []),
    ...Object.values(card?.asOf || {}).filter(Number.isInteger),
    ...(card?.timeline || []).filter(item => isTimelineItemActive(item, card)).map(item => item.floor).filter(Number.isInteger),
);


export const overlongFields = card => card.updatedBy === 'import' ? []
    : factFields[card.kind].filter(key => !card.userFields?.includes(key) && pastLimit(card.kind, key, effectiveFieldValue(card, key)));
export const cardTextLength = card => factFields[card?.kind || 'note']
    ? factFields[card.kind].reduce((sum, key) => sum + effectiveFieldValue(card, key).length, 0)
    : Object.values(card?.fields || {}).reduce((sum, value) => sum + String(value || '').length, 0);

export const cardInvolvesPerson = (person, card) => cardMentions(person, [
    card.name,
    ...(card.aliases || []),
    ...(factFields[card?.kind] || []).map(k => effectiveFieldValue(card, k)),
].join('\n')) > 0;

// Cards to send or inject for a piece of text: the ones it names (or triggers), pinned ones, and open 线索. Notes are the
// user's own guidance and come along too. A card that ended (a death, a closed 约定) comes only when the text
// names it. Ordered by how often the text names them. `namedOnly`: just the ones it names or triggers (a 整理 request).
export function selectRelevantCards(cards, textValue, { max = 40, includeNotes = true, namedOnly = false } = {}) {
    const scored = cards.map(card => ({ card,
        score: cardMentions(card, textValue) + (card.status === 'active' ? cardTriggerHits(card, textValue) * 0.5 : 0) + (namedOnly || card.status !== 'active' ? 0
            : (card.pinned ? 1000 : 0) + (isOpenThread(card) ? 100 : 0) + (includeNotes && card.kind === 'note' ? 500 : 0)) }));
    return scored.filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.max(1, max)).map(item => item.card);
}
