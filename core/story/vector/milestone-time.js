// Floor numbers remain evidence keys. Only convert provenance labels in the recall copy.
const anchor = /第\s*(\d{1,6})(?:\s*[-–—~至到]\s*第?\s*(\d{1,6}))?\s*楼|(?:楼层\s*[:：]?\s*)?[#＃]\s*(-?\d{1,6})(?!\d)|(\d{1,6})\s*楼/g;
const marker = /(?:第\s*)?\d+\s*楼|[#＃]\s*-?\d+/;

export function milestoneTime(ms, resolve) {
    const saved = String(ms.storyTime || '').trim();
    if (saved && !marker.test(saved) && !/^(?:未知|不详|未说明|暂无|无|早先|\d+)$/.test(saved)) return saved;
    // A carried sourceFloor belongs to the previous chat, never look it up in this one.
    if (!Number.isInteger(ms.floor) || ms.floor < 0) return '';
    const time = resolve(ms.floor);
    return time && !marker.test(time) ? time : '';
}

export function milestoneCopy(value, floor, resolve) {
    const source = String(value || '');
    if (!marker.test(source)) return source;
    return source.replace(anchor, (match, start, end, hash, bare, offset) => {
        const id = Number(start ?? hash ?? bare);
        const prefix = source.slice(0, offset);
        const leading = /(?:^|[；;【\[（(：:])\s*$/.test(prefix);
        // Preserve ordinary building locations and identifiers such as “住在42楼” or “房号#42”.
        if (bare && (!leading || /\d$/.test(prefix))) return match;
        if (hash && !leading && !match.startsWith('楼层') && !/[\s，,、]$/.test(prefix)) return match;
        if (leading && floor === id && !end) return '';
        const from = resolve(id);
        const to = end ? resolve(Number(end)) : '';
        if (!end) return from || '早先';
        if (!from || !to) return '早先';
        return from === to ? from : from + '至' + to;
    }).replace(/【\s*】|\[\s*\]|（\s*）|\(\s*\)/g, '')
      .replace(/(^|[；;])\s*[:：、，,·-]?\s*/g, '$1').replace(/：\s*：/g, '：').trim();
}

// Updating the index doesn't rerun the previous generation. Relabel its display
// snapshot without changing the underlying event, evidence or stored prompt.
export function displayMilestoneHit(hit, resolve) {
    if (!hit.isFactMilestone && !/^历史里程碑[：:]/.test(hit.title || '')) return hit;
    const local = Number.isInteger(hit.messageId) && hit.messageId >= 0;
    const lookup = id => local && id >= 0 ? milestoneTime({floor: id}, resolve) : '';
    const floor = local ? hit.messageId : null;
    const label = id => lookup(Number(id)) || (local ? '早先' : '前情记忆');
    const path = s => String(s || '').replace(/#(-?\d+)(?!\d)|第\s*(\d+)\s*楼/g, (_, hash, n) => label(hash ?? n));
    const title = String(hit.title || '历史里程碑')
        .replace(/\s*(?:（(?:前情\s*)?)?(?:#(-?\d+)|第\s*(\d+)\s*楼)）?$/, (_, hash, n) => '（' + label(hash ?? n) + '）');
    const format = s => {
        const text = String(s || '');
        if (!marker.test(text)) return text;
        const parts = text.match(/^(.*?（[^）]*）[：:])([\s\S]*)$/);
        if (!parts) return milestoneCopy(text, floor, lookup);
        const head = parts[1].replace(/[，,]\s*(?:前情)?第\s*(\d+)\s*楼/g, (_, id) => ' · ' + label(id));
        return head + milestoneCopy(parts[2], floor, lookup);
    };
    const text = format(hit.text);
    return { ...hit, isFactMilestone: true, title, text, preview: text ? text.slice(0, 220) : format(hit.preview),
        graphPathText: path(hit.graphPathText), graphPath: Array.isArray(hit.graphPath) ? hit.graphPath.map(path) : [] };
}
