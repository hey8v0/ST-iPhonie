function floorNumber(value) {
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER ? value : -1;
}

export function getFiniteMessageIds(ids = []) {
    return (ids || []).map(floorNumber).filter(id => id >= 0);
}

// An explicit list can have gaps. Only legacy records without a list describe a continuous range.
export function summaryFloorCoverage(row) {
    const ids = getFiniteMessageIds(row.sourceMessageIds);
    if (ids.length) {
        let start = ids[0], end = ids[0];
        for (const id of ids) {
            start = Math.min(start, id);
            end = Math.max(end, id);
        }
        return { start, end, floors: new Set(ids) };
    }
    const start = floorNumber(row.sourceStart), end = floorNumber(row.sourceEnd);
    return start >= 0 && end >= start ? { start, end, floors: null } : null;
}

export function coversSummaryFloors(parent, child) {
    if (!parent || !child || parent.start > child.start || parent.end < child.end) return false;
    if (!parent.floors) return true;
    if (child.floors) {
        for (const floor of child.floors) if (!parent.floors.has(floor)) return false;
    } else {
        if (child.end - child.start + 1 > parent.floors.size) return false;
        for (let floor = child.start; floor <= child.end; floor++) if (!parent.floors.has(floor)) return false;
    }
    return true;
}

export function getSourceMessageIdsFromBlocks(blocks = []) {
    return [...new Set(blocks.flatMap(block => (
        getFiniteMessageIds([block?.messageId, ...(block?.sourceMessageIds || [])])
    )))];
}

export function getSourceStart(ids = []) {
    const finite = getFiniteMessageIds(ids);
    return finite.length ? Math.min(...finite) : Number.MAX_SAFE_INTEGER;
}

export function getSourceEnd(ids = []) {
    const finite = getFiniteMessageIds(ids);
    return finite.length ? Math.max(...finite) : Number.MAX_SAFE_INTEGER;
}

export function formatSourceRange(ids = []) {
    const start = getSourceStart(ids);
    const end = getSourceEnd(ids);
    if (!Number.isFinite(start) || start >= Number.MAX_SAFE_INTEGER) {
        return '来源楼层未知';
    }
    return start === end ? `楼层 ${start}` : `楼层 ${start}-${end}`;
}

export function getBlockSortKey(block) {
    const direct = Number(block?.messageId);
    if (Number.isFinite(direct) && direct < Number.MAX_SAFE_INTEGER) {
        return direct;
    }
    const sourceStart = getSourceStart(block?.sourceMessageIds || []);
    return Number.isFinite(sourceStart) ? sourceStart : Number.MAX_SAFE_INTEGER;
}

export function getSummarySortKey(summary) {
    const explicit = Number(summary?.sourceSortKey);
    if (Number.isFinite(explicit)) {
        return explicit;
    }
    return getBlockSortKey(summary);
}

export function sortSummariesBySource(summaries = []) {
    return summaries.sort((a, b) => (
        getSummarySortKey(a) - getSummarySortKey(b)
        || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
        || String(a.hash || '').localeCompare(String(b.hash || ''))
    ));
}
