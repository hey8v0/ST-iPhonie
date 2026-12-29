// Pure mixed-floor corroboration, forbidden-token scanning & title/clause sanitization helpers
// extracted from core/story/temporal/conflict-epistemic.js.
import { normalizeChineseWeekdays } from '../shared/text.js';

const SYNTHETIC_MARKER_RE = /\b[A-Za-z]{2,10}[-_#]\d{2,8}\b/g;
const FLOOR_REF_TOKEN_RE = /(?:第\s*(\d+)\s*楼|#(\d+)\b)/g;
const GENERIC_CARD_TITLE_SUFFIX_RE = /(?:约定|碰头|会面|见面|线索|事件|计划|安排|记录|任务|委托|事项|备忘|档案)$/;

export const MIXED_CARD_STATIC_META_KEYS = new Set(['状态', '参与者']);
export const MIXED_PERSON_PROFILE_KEYS = new Set(['身份', '性格', '外貌', '年龄', '性别', '职业']);

export function proseOverlapBigrams(raw = '') {
    const norm = String(raw || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const set = new Set();
    for (let i = 0; i < norm.length - 1; i += 1) set.add(norm.slice(i, i + 2));
    return set;
}

export function extractForbiddenSyntheticTokens(liveChat, forbiddenSet, redactedMap = null) {
    const out = new Set();
    if (!Array.isArray(liveChat)) return out;
    const hasForb = Boolean(forbiddenSet && forbiddenSet.size);
    const hasRed = Boolean(redactedMap && redactedMap.size);
    if (!hasForb && !hasRed) return out;
    const allowedTokens = new Set();
    for (let fl = 0; fl < liveChat.length; fl += 1) {
        if (hasForb && forbiddenSet.has(fl)) continue;
        const safeMes = hasRed && redactedMap.has(fl)
            ? String(redactedMap.get(fl) || '')
            : String(liveChat[fl]?.mes || '');
        if (!safeMes) continue;
        SYNTHETIC_MARKER_RE.lastIndex = 0;
        let m;
        while ((m = SYNTHETIC_MARKER_RE.exec(safeMes))) allowedTokens.add(m[0]);
    }
    const secretSourceFloors = new Set([
        ...(hasForb ? forbiddenSet : []),
        ...(hasRed ? redactedMap.keys() : []),
    ]);
    for (const fl of secretSourceFloors) {
        if (!Number.isInteger(fl) || fl < 0 || fl >= liveChat.length) continue;
        const mes = String(liveChat[fl]?.mes || '');
        if (!mes) continue;
        SYNTHETIC_MARKER_RE.lastIndex = 0;
        let m;
        while ((m = SYNTHETIC_MARKER_RE.exec(mes))) {
            if (!allowedTokens.has(m[0])) out.add(m[0]);
        }
    }
    return out;
}

export function isCorroboratedBySafeProse(candidateText = '', safeProse = '', knownPeople = [], minRatio = 0.30) {
    let cand = normalizeChineseWeekdays(String(candidateText || '').replace(/<[^>]+>/g, ' ').trim());
    let safe = normalizeChineseWeekdays(String(safeProse || '').replace(/<[^>]+>/g, ' ').trim());
    if (!cand || !safe) return false;
    for (const p of (Array.isArray(knownPeople) ? knownPeople : [])) {
        if (p && p.length >= 2) {
            cand = cand.split(p).join(' ');
            safe = safe.split(p).join(' ');
        }
    }
    const candBi = proseOverlapBigrams(cand);
    const safeBi = proseOverlapBigrams(safe);
    if (!candBi.size || !safeBi.size) return false;
    let shared = 0;
    for (const g of candBi) if (safeBi.has(g)) shared += 1;
    return (shared / Math.min(candBi.size, safeBi.size)) >= minRatio;
}

export function isClauseCorroboratedBySafeCorpus(clause = '', safeCorpus = '', normSafeCorpus = '', knownPeople = [], minRatio = 0.30) {
    const clean = String(clause || '').trim();
    if (!clean) return false;
    const normClause = normalizeChineseWeekdays(clean);
    if (normClause.length >= 2 && normSafeCorpus.includes(normClause)) return true;
    return isCorroboratedBySafeProse(clean, safeCorpus, knownPeople, minRatio);
}

export function filterMixedCardClausesBySafeCorpus(rawVal = '', safeCorpus = '', normSafeCorpus = '', knownPeople = []) {
    const text = String(rawVal || '').trim();
    if (!text) return '';
    if (!safeCorpus) return '';
    const clauses = text.split(/[；;。\n]+/).map(c => c.trim()).filter(Boolean);
    if (!clauses.length) return '';
    const kept = [];
    for (const clause of clauses) {
        const commaParts = clause.split(/[，,]+/).map(p => p.trim()).filter(Boolean);
        if (commaParts.length >= 2) {
            const subKept = [];
            let droppedSub = false;
            for (const sub of commaParts) {
                let strippedSub = sub;
                for (const p of (Array.isArray(knownPeople) ? knownPeople : [])) {
                    if (p && p.length >= 2) strippedSub = strippedSub.split(p).join('');
                }
                const substantiveLen = strippedSub.replace(/[\s、：:（）()「」『』""''—\-]/g, '').length;
                if (substantiveLen < 4) {
                    if (isClauseCorroboratedBySafeCorpus(sub, safeCorpus, normSafeCorpus, knownPeople, 0.25)) {
                        subKept.push(sub);
                    } else {
                        droppedSub = true;
                    }
                    continue;
                }
                if (isClauseCorroboratedBySafeCorpus(sub, safeCorpus, normSafeCorpus, knownPeople, 0.25)) {
                    subKept.push(sub);
                } else {
                    droppedSub = true;
                }
            }
            if (droppedSub) {
                if (subKept.length) kept.push(subKept.join('，'));
                continue;
            }
        }
        if (isClauseCorroboratedBySafeCorpus(clause, safeCorpus, normSafeCorpus, knownPeople, 0.30)) {
            kept.push(clause);
        }
    }
    return kept.join('；');
}

export function sanitizeMixedCardTitle(rawTitle = '', safeCorpus = '', normSafeCorpus = '', knownPeople = []) {
    const title = String(rawTitle || '').trim();
    if (!title) return { safe: true, title: '', droppedSegments: [] };
    const checkPart = part => {
        const clean = String(part || '').trim();
        if (!clean) return false;
        const normPart = normalizeChineseWeekdays(clean);
        if (normPart.length >= 2 && normSafeCorpus.includes(normPart)) return true;
        if (isCorroboratedBySafeProse(clean, safeCorpus, knownPeople, 0.45)) return true;
        const core = clean.replace(GENERIC_CARD_TITLE_SUFFIX_RE, '').trim();
        if (core.length >= 2 && core !== clean) {
            const normCore = normalizeChineseWeekdays(core);
            if (normSafeCorpus.includes(normCore) || isCorroboratedBySafeProse(core, safeCorpus, knownPeople, 0.45)) {
                return true;
            }
        }
        return false;
    };

    const rawSegments = title.split(/[与和及跟同、,，/／&+；;：:·—\-]+/).map(s => s.trim()).filter(Boolean);
    if (rawSegments.length >= 2) {
        const safeSegs = [];
        const droppedSegs = [];
        for (const seg of rawSegments) {
            if (checkPart(seg)) safeSegs.push(seg);
            else if (seg.length >= 2) droppedSegs.push(seg);
        }
        if (droppedSegs.length === 0) return { safe: true, title, droppedSegments: [] };
        return {
            safe: safeSegs.length > 0,
            title: safeSegs.join('、'),
            droppedSegments: [title, ...droppedSegs],
        };
    }
    if (checkPart(title)) return { safe: true, title, droppedSegments: [] };
    return { safe: false, title: '', droppedSegments: [title] };
}

export function citesUncorroboratedRedactedFloor(text = '', redactedMap = null, knownPeople = []) {
    if (!text || !redactedMap || !redactedMap.size) return false;
    FLOOR_REF_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = FLOOR_REF_TOKEN_RE.exec(text))) {
        const fl = Number(m[1] ?? m[2]);
        if (Number.isInteger(fl) && redactedMap.has(fl)) {
            if (!isCorroboratedBySafeProse(text, redactedMap.get(fl), knownPeople)) return true;
        }
    }
    return false;
}

export function citesForbiddenFloor(text = '', forbiddenSet = null) {
    if (!text || !forbiddenSet || !forbiddenSet.size) return false;
    FLOOR_REF_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = FLOOR_REF_TOKEN_RE.exec(text))) {
        const fl = Number(m[1] ?? m[2]);
        if (Number.isInteger(fl) && forbiddenSet.has(fl)) return true;
    }
    return false;
}

export function containsAnyToken(text = '', tokenSet = null) {
    if (!text || !tokenSet || !tokenSet.size) return false;
    for (const tok of tokenSet) {
        if (tok && text.includes(tok)) return true;
    }
    return false;
}

export function extractSummaryBackingFloors(item, liveChatLen = 0) {
    if (!item || typeof item !== 'object') return [];
    const floors = [];
    const seen = new Set();
    const pushFl = v => {
        const n = Number(v);
        if (Number.isInteger(n) && n >= 0 && (!liveChatLen || n < liveChatLen) && !seen.has(n)) {
            seen.add(n);
            floors.push(n);
        }
    };
    if (Array.isArray(item.sourceMessageIds)) {
        for (const id of item.sourceMessageIds) pushFl(id);
    }
    if (!floors.length && Number.isInteger(Number(item.messageId))) {
        pushFl(item.messageId);
    }
    if (!floors.length && Number.isInteger(Number(item.sourceStart)) && Number.isInteger(Number(item.sourceEnd))) {
        const s = Number(item.sourceStart);
        const e = Number(item.sourceEnd);
        if (s >= 0 && e >= s && e - s <= 80) {
            for (let fl = s; fl <= e; fl += 1) pushFl(fl);
        }
    }
    return floors;
}
