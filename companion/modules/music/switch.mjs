// Cross-platform fallback song matcher (/music/api/v1/music/switch).
// When a track fails or is VIP-locked on one platform, finds the closest playable match on other platforms.

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[(（\[【][^)\]）】]*[)\]）】]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function scoreCandidate(want, item) {
  const wt = norm(want.name);
  const wa = norm(want.artist);
  const it = norm(item.name);
  const ia = norm(item.artist);
  if (!wt || !it) return 0;

  let score = 0;
  if (it === wt) score += 60;
  else if (it.includes(wt) || wt.includes(it)) score += 35;
  else return 0;

  if (wa && ia) {
    if (ia === wa) score += 30;
    else if (ia.includes(wa) || wa.includes(ia)) score += 18;
    else {
      const waTokens = wa.split(/\s+/).filter(Boolean);
      const hit = waTokens.some(t => t.length >= 2 && ia.includes(t));
      if (hit) score += 12;
    }
  }
  const wd = Number(want.duration) || 0;
  const id = Number(item.duration) || 0;
  if (wd > 20 && id > 20) {
    const diff = Math.abs(wd - id);
    if (diff <= 4) score += 15;
    else if (diff <= 12) score += 8;
    else if (diff > 45) score -= 20;
  }
  // Penalize cover/dj/remix unless requested
  const rawName = String(item.name || '').toLowerCase();
  if (!/cover|翻唱|dj|remix|伴奏|live/i.test(String(want.name || '')) && /翻唱|dj版|伴奏|降调|加速版/i.test(rawName)) {
    score -= 25;
  }
  return score;
}

export async function findSwitchCandidate({ adapters, excludeSource, name, artist = '', duration = 0 }) {
  const query = [String(name || '').trim(), String(artist || '').trim()].filter(Boolean).join(' ');
  if (!query) return null;

  // Prefer platforms with strong free full-length catalogs first
  const order = ['kuwo', 'migu', 'bilibili', 'netease', 'qq', 'fivesing', 'jamendo']
    .filter(id => id !== excludeSource && adapters.has(id));

  const results = await Promise.all(
    order.map(async id => {
      try {
        const list = await adapters.get(id).search(query, 'song', 8);
        return (list || []).map(item => ({ item, score: scoreCandidate({ name, artist, duration }, item) }));
      } catch {
        return [];
      }
    }),
  );

  const ranked = results
    .flat()
    .filter(x => x.score >= 30)
    .sort((a, b) => b.score - a.score);

  for (const cand of ranked.slice(0, 6)) {
    const adapter = adapters.get(cand.item.source);
    if (!adapter) continue;
    try {
      const resolved = await adapter.resolveUrl(cand.item);
      if (resolved?.url) return cand.item;
    } catch { /* try next candidate */ }
  }
  return null;
}
