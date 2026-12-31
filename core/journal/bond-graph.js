// Pure radial constellation bond graph builder for the Journal (手账) UI.
// Leaf module: zero imports from core/journal/model.js or core/story/*.

const normName = s => String(s || '').trim().toLowerCase().replace(/[\s「」『』“”"'·・•‧,，。.、()（）【】[\]]+/g, '');
const clip = (s, max = 260) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
};

/** Builds a lightweight radial constellation graph centered on `focusId` (hero or character). */
export function buildBondGraph(view, focusId = '') {
  if (!view) return { center: { id: 'me', kind: 'hero', label: '我', sub: '' }, nodes: [], edges: [] };
  const hiddenKeys = new Set((view.hiddenCharacters || []).map(normName).filter(Boolean));
  const isHiddenName = name => Boolean(name && hiddenKeys.has(normName(name)));
  const chars = (view.characters || []).filter(c => c && !isHiddenName(c.name));
  const focusChar = focusId && focusId !== 'me' ? chars.find(c => c.id === focusId) : null;
  const center = focusChar
    ? { id: focusChar.id, kind: 'char', label: focusChar.name, sub: focusChar.primaryMeter?.display || focusChar.relation || '', sprite: focusChar.sprite || '', engine: focusChar.engine || 'none' }
    : { id: 'me', kind: 'hero', label: view.userName || '我', sub: view.world?.location || '主角', sprite: '', engine: 'none' };

  const nodes = [], edges = [], seen = new Set([`${center.kind}:${center.id}`]);
  const addNode = (node, rel) => {
    const k = `${node.kind}:${node.id}`;
    if (seen.has(k) || nodes.length >= 8) return;
    seen.add(k);
    nodes.push(node);
    edges.push({ to: node.id, toKind: node.kind, rel: clip(rel || '', 12) });
  };

  if (!focusChar) {
    for (const c of chars.slice(0, 6)) {
      const label = c.relation || (c.primaryMeter ? `${c.primaryMeter.label} ${c.primaryMeter.value}` : c.present ? '在场' : '同行');
      addNode({ id: c.id, kind: 'char', label: c.name, sub: c.primaryMeter?.display || '', sprite: c.sprite || '', engine: c.engine || 'none' }, label);
    }
    if (view.world?.location) {
      addNode({ id: normName(view.world.location), kind: 'place', label: view.world.location, sub: '当前所在' }, '身处');
    }
    for (const it of (view.items || []).filter(i => i.owner === 'me').slice(0, 2)) {
      addNode({ id: it.id, kind: 'item', label: it.name, sub: it.count > 1 ? `×${it.count}` : '' }, '持有');
    }
  } else {
    if (focusChar.relation || focusChar.primaryMeter) {
      addNode({ id: 'me', kind: 'hero', label: view.userName || '我', sub: '主角' }, focusChar.relation || `${focusChar.primaryMeter.label} ${focusChar.primaryMeter.value}`);
    }
    for (const r of (focusChar.relations || [])) {
      if (isHiddenName(r?.target)) continue;
      const targetKind = r.targetKind || 'other';
      const targetChar = targetKind === 'char' ? chars.find(x => x.id === r.targetId) : null;
      if (targetKind === 'char' && !targetChar && r.targetId && hiddenKeys.size) continue;
      addNode({
        id: r.targetId || normName(r.target),
        kind: targetKind,
        label: r.target,
        sub: targetChar?.primaryMeter?.display || '',
        sprite: targetChar?.sprite || '',
        engine: targetChar?.engine || 'none',
      }, r.rel);
    }
    if (focusChar.location) {
      addNode({ id: normName(focusChar.location), kind: 'place', label: focusChar.location, sub: '所在' }, '位于');
    }
    for (const it of (view.items || []).filter(i => normName(i.owner) === normName(focusChar.name)).slice(0, 2)) {
      addNode({ id: it.id, kind: 'item', label: it.name, sub: it.count > 1 ? `×${it.count}` : '' }, '持有');
    }
  }
  return { center, nodes, edges };
}
