// Arbitrary-depth place hierarchy parsing, ancestor chain resolution, and recursive forest builder
// extracted from core/story/facts/model.js (re-exported there for 100% backward compatibility).

const PLACE_SEP_RE = /\s*(?:→|->|›|>|\/|／|—|–|·|－|-)\s*/;
const text = (value, max = 4000) => String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const normalizeName = value => text(value, 200).toLowerCase().replace(/[\s「」『』“”"'·・,，。.、()（）]/g, '');

/** Splits a place's `所属` parent path into an ordered root-to-immediate-parent list (supports arbitrary depth). */
export function parsePlaceParentChain(raw) {
    const source = String(raw || '').trim();
    if (!source || /^(?:无|暂无|顶级|根节点|未知)$/.test(source)) return [];
    const seen = new Set();
    const out = [];
    for (const part of source.split(PLACE_SEP_RE)) {
        const clean = text(part, 80);
        const key = normalizeName(clean);
        if (!clean || !key || seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
    }
    return out;
}

/**
 * Resolves the full ancestor hierarchy for a `place` card across arbitrary nesting depth.
 * Follows both explicit path segments (`大梁 → 青丘城 → 城西街`) and chained card-to-card `所属` links,
 * safely breaking cycles.
 */
export function resolvePlaceHierarchyWith(card, allCards = [], { cardMatchesName, effectiveFieldValue }) {
    if (!card || card.kind !== 'place') return { ancestors: [], ancestorCards: [], chain: [], pathText: '', parentPathText: '', depth: 0 };
    const placeCards = (allCards || []).filter(item => item && item.kind === 'place');
    const findPlace = name => placeCards.find(item => cardMatchesName(item, name)) || null;
    const selfKey = normalizeName(card.name);
    const visited = new Set([selfKey, ...(card.aliases || []).map(normalizeName).filter(Boolean)]);

    const walk = targetCard => {
        const rawSegments = parsePlaceParentChain(effectiveFieldValue(targetCard, '所属'));
        if (!rawSegments.length) return [];
        const resolved = [];
        for (let i = 0; i < rawSegments.length; i++) {
            const seg = rawSegments[i];
            const segKey = normalizeName(seg);
            if (!segKey || visited.has(segKey)) continue;
            const matched = findPlace(seg);
            if (i === 0 && matched && !visited.has(normalizeName(matched.name))) {
                visited.add(normalizeName(matched.name));
                for (const al of matched.aliases || []) { const ak = normalizeName(al); if (ak) visited.add(ak); }
                const higher = walk(matched);
                resolved.push(...higher, { name: matched.name, card: matched });
            } else {
                visited.add(segKey);
                if (matched) {
                    visited.add(normalizeName(matched.name));
                    resolved.push({ name: matched.name, card: matched });
                } else {
                    resolved.push({ name: seg, card: null });
                }
            }
        }
        return resolved;
    };

    const items = walk(card);
    const dedup = [];
    const seenKeys = new Set();
    for (const item of items) {
        const k = normalizeName(item.name);
        if (!k || k === selfKey || seenKeys.has(k)) continue;
        seenKeys.add(k);
        dedup.push(item);
    }
    const ancestors = dedup.map(item => item.name);
    const ancestorCards = dedup.map(item => item.card).filter(Boolean);
    const chain = [...ancestors, card.name];
    return {
        ancestors,
        ancestorCards,
        chain,
        pathText: chain.join(' › '),
        parentPathText: ancestors.join(' › '),
        depth: ancestors.length,
    };
}

/**
 * Builds an arbitrary-depth recursive location forest from `place` fact cards.
 * Missing intermediate ancestors are represented as lightweight virtual folder nodes (`virtual: true`)
 * so deeply nested places stay neatly grouped even before every parent gets its own card.
 */
export function buildPlaceTreeWith(cards = [], helpers) {
    const placeCards = (cards || []).filter(item => item && item.kind === 'place');
    const roots = [];
    const rootByKey = new Map();

    const ensureChild = (list, map, name, depth, parentPath) => {
        const key = normalizeName(name);
        let node = map.get(key);
        if (!node) {
            const path = [...parentPath, name];
            node = { key, name, card: null, virtual: true, depth, path, pathText: path.join(' › '), children: [], childMap: new Map(), totalCards: 0 };
            map.set(key, node);
            list.push(node);
        }
        return node;
    };

    // Place shallow cards first so canonical card names populate before deeper virtual nodes.
    const enriched = placeCards.map(card => ({ card, hierarchy: resolvePlaceHierarchyWith(card, placeCards, helpers) }))
        .sort((a, b) => a.hierarchy.depth - b.hierarchy.depth);

    for (const { card, hierarchy } of enriched) {
        let list = roots, map = rootByKey, parentPath = [];
        for (let d = 0; d < hierarchy.ancestors.length; d++) {
            const ancName = hierarchy.ancestors[d];
            const folder = ensureChild(list, map, ancName, d, parentPath);
            list = folder.children;
            map = folder.childMap;
            parentPath = folder.path;
        }
        const leaf = ensureChild(list, map, card.name, hierarchy.ancestors.length, parentPath);
        leaf.name = card.name;
        leaf.card = card;
        leaf.virtual = false;
    }

    const finalize = nodes => {
        for (const node of nodes) {
            finalize(node.children);
            node.totalCards = (node.card ? 1 : 0) + node.children.reduce((sum, ch) => sum + ch.totalCards, 0);
            delete node.childMap;
        }
        nodes.sort((a, b) => {
            const aPin = a.card?.pinned ? 1 : 0, bPin = b.card?.pinned ? 1 : 0;
            if (aPin !== bPin) return bPin - aPin;
            const aRet = a.card?.status === 'retired' ? 1 : 0, bRet = b.card?.status === 'retired' ? 1 : 0;
            if (aRet !== bRet) return aRet - bRet;
            const aBranch = a.children.length > 0 ? 1 : 0, bBranch = b.children.length > 0 ? 1 : 0;
            if (aBranch !== bBranch) return bBranch - aBranch;
            return b.totalCards - a.totalCards;
        });
    };
    finalize(roots);
    return roots;
}
