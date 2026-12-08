import { coversSummaryFloors, summaryFloorCoverage } from './source-metadata.js';

export function isActiveSummary(row) {
    return row.valid !== false && !row.covered;
}

export function getSummaryLevel(item) {
    const explicit = Number(item?.level ?? item?.metadata?.level);
    if (Number.isFinite(explicit)) return Math.max(0, explicit);
    if (item?.type === 'epic' || item?.kind === 'epic') return 2;
    if (item?.type === 'stage' || item?.kind === 'stage') return 1;
    return 0;
}

export function getNextMultiSummaryLevel(targets = []) {
    const maxLevel = targets.reduce((max, block) => Math.max(max, getSummaryLevel(block)), 1);
    return Math.max(2, maxLevel + 1);
}

export function getMultiSummaryLabel(levelOrItem = 2) {
    const level = typeof levelOrItem === 'number' ? levelOrItem : getSummaryLevel(levelOrItem);
    if (level <= 2) return '多次总结';
    if (level === 3) return '长期总览';
    return `再总结 L${level}`;
}

export function getSummaryLevelMeta(levelOrItem = 0) {
    const level = typeof levelOrItem === 'number' ? Math.max(0, Math.floor(levelOrItem)) : getSummaryLevel(levelOrItem);
    if (level === 0) return { level: 0, badge: 'L0', label: '剧情摘要', short: '摘要' };
    if (level === 1) return { level: 1, badge: 'L1', label: '阶段总结', short: '阶段' };
    if (level === 2) return { level: 2, badge: 'L2', label: '多次总结', short: '多次' };
    if (level === 3) return { level: 3, badge: 'L3', label: '长期总览', short: '总览' };
    return { level, badge: `L${level}`, label: `再总结 L${level}`, short: `L${level}` };
}

export function getSummaryKindLabel(kind, blockTypes) {
    if (kind === blockTypes.STORY) return '剧情摘要';
    if (kind === blockTypes.EPIC) return '多次总结';
    if (kind === blockTypes.FACTS) return '整理事实';
    return '阶段总结';
}

/**
 * Builds an arbitrary-depth Summary Tree (L0 摘要 → L1 阶段总结 → L2 多次总结 → L3 长期总览 → L4+ 再总结…)
 * from snapshot rows using provenance childHashes/parentHashes (with tightest-range fallback for legacy items).
 */
export function buildSummaryTree(summariesOrRows, { order = 'desc' } = {}) {
    const allRows = Array.isArray(summariesOrRows)
        ? summariesOrRows.filter(Boolean)
        : [
            ...(summariesOrRows?.epic || []),
            ...(summariesOrRows?.stage || []),
            ...(summariesOrRows?.story || []),
        ].filter(Boolean);

    const byKey = new Map();
    const byHash = new Map();
    const entries = allRows.map((row, idx) => {
        const level = getSummaryLevel(row);
        const key = String(row.key || row.id || `${row.kind || 'story'}:${row.hash || idx}`);
        const coverage = summaryFloorCoverage(row);
        const entry = {
            key,
            row,
            level,
            coverage,
            start: coverage?.start ?? -1,
            end: coverage?.end ?? -1,
            parentKey: null,
            children: [],
        };
        byKey.set(key, entry);
        if (row.hash) {
            if (!byHash.has(row.hash)) byHash.set(row.hash, []);
            byHash.get(row.hash).push(entry);
        }
        return entry;
    });

    const candidateParents = new Map();
    const addParentCandidate = (child, parent) => {
        if (!child || !parent || child.key === parent.key) return;
        if (parent.level <= child.level) return;
        if (!candidateParents.has(child.key)) candidateParents.set(child.key, new Set());
        candidateParents.get(child.key).add(parent);
    };

    // 1. Explicit provenance edges (childHashes on parents, parentHashes on children)
    for (const entry of entries) {
        for (const chHash of entry.row.childHashes || []) {
            for (const child of byHash.get(chHash) || []) addParentCandidate(child, entry);
        }
        for (const pHash of entry.row.parentHashes || []) {
            for (const parent of byHash.get(pHash) || []) addParentCandidate(entry, parent);
        }
    }

    // 2. Legacy fallback: range containment ONLY when a child has no explicit parent and a higher node has no explicit childHashes
    const legacyParents = entries.filter(e => e.level > 0 && e.row.valid !== false && !e.row.childHashes?.length && e.coverage);
    if (legacyParents.length) {
        for (const child of entries) {
            if (candidateParents.has(child.key) || child.row.parentHashes?.length || !child.coverage) continue;
            const listed = [];
            const byRange = [];
            for (const parent of legacyParents) {
                if (parent.level > child.level && coversSummaryFloors(parent.coverage, child.coverage)) {
                    (parent.coverage.floors ? listed : byRange).push(parent);
                }
            }
            for (const parent of listed.length ? listed : byRange) addParentCandidate(child, parent);
        }
    }

    // 3. Pick each node's single immediate parent (smallest positive level delta, then tightest floor span) with cycle guard
    const createsCycle = (childKey, parentKey) => {
        let cur = byKey.get(parentKey);
        const seen = new Set([childKey]);
        while (cur) {
            if (seen.has(cur.key)) return true;
            seen.add(cur.key);
            cur = cur.parentKey ? byKey.get(cur.parentKey) : null;
        }
        return false;
    };

    for (const child of entries) {
        const parents = [...(candidateParents.get(child.key) || [])];
        if (!parents.length) continue;
        parents.sort((a, b) => {
            const dl = (a.level - child.level) - (b.level - child.level);
            if (dl !== 0) return dl;
            const spanA = a.end >= a.start ? (a.end - a.start) : Infinity;
            const spanB = b.end >= b.start ? (b.end - b.start) : Infinity;
            if (spanA !== spanB) return spanA - spanB;
            return String(b.row.updatedAt || b.row.createdAt || '').localeCompare(String(a.row.updatedAt || a.row.createdAt || ''));
        });
        const chosen = parents.find(p => !createsCycle(child.key, p.key));
        if (chosen) {
            child.parentKey = chosen.key;
            chosen.children.push(child);
        }
    }

    const compareChrono = (a, b, sign = 1) => {
        const endDiff = (a.end - b.end) * sign;
        if (endDiff !== 0) return endDiff;
        const startDiff = (a.start - b.start) * sign;
        if (startDiff !== 0) return startDiff;
        const levelDiff = (b.level - a.level);
        if (levelDiff !== 0) return levelDiff;
        return String(a.row.updatedAt || a.row.createdAt || '').localeCompare(String(b.row.updatedAt || b.row.createdAt || '')) * sign;
    };

    const decorate = (entry, depth) => {
        // Children inside an expanded branch always read chronologically from earliest to latest
        entry.children.sort((a, b) => compareChrono(a, b, 1));
        const children = entry.children.map(ch => decorate(ch, depth + 1));
        let descendantCount = 0;
        let leafCount = children.length ? 0 : 1;
        let maxDescendantLevel = entry.level;
        for (const ch of children) {
            descendantCount += 1 + ch.descendantCount;
            leafCount += ch.leafCount;
            if (ch.maxDescendantLevel > maxDescendantLevel) maxDescendantLevel = ch.maxDescendantLevel;
        }
        return {
            key: entry.key,
            row: entry.row,
            level: entry.level,
            meta: getSummaryLevelMeta(entry.level),
            depth,
            children,
            descendantCount,
            leafCount,
            maxDescendantLevel,
        };
    };

    const rootSign = order === 'asc' ? 1 : -1;
    const roots = entries
        .filter(e => !e.parentKey)
        .sort((a, b) => compareChrono(a, b, rootSign))
        .map(e => decorate(e, 0));

    // Level ladder stats (L0 -> L1 -> L2 -> L3 -> L4 ...)
    const levelMap = new Map();
    for (const e of entries) {
        if (!levelMap.has(e.level)) {
            levelMap.set(e.level, { ...getSummaryLevelMeta(e.level), count: 0, activeCount: 0 });
        }
        const bucket = levelMap.get(e.level);
        bucket.count += 1;
        if (!e.parentKey && isActiveSummary(e.row)) bucket.activeCount += 1;
    }
    const levels = [...levelMap.values()].sort((a, b) => a.level - b.level);
    const maxLevel = levels.length ? levels.at(-1).level : 0;

    return { roots, levels, maxLevel, total: entries.length };
}
