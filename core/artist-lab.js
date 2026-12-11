// NovelAI artist string lab: parsing messy artist lists, extracting real artists from styles,
// verifying tags against the bundled + updatable Danbooru artist dictionary (83k+ artists, 0 Anlas)
// plus strict NovelAI artist: fallback, balanced blind-box rolling, and iterative recipe remixing.

export const DEFAULT_LAB_CONFIG = Object.freeze({
  minCount: 2,
  maxCount: 4,
  weightMode: 'random', // 'random' | 'decay' | 'none'
  minWeight: 0.65,
  maxWeight: 1.35,
  weightStep: 0.05,
  balanceWeights: true,
  usePrefix: true,
  onlyVerified: false,
  batchSize: 4,
  lockSeed: true,
  seed: -1,
  testPrompt: '',
  activeGroup: '',
});

export const SAMPLE_TEST_PROMPT = '1girl, solo, upper body, looking at viewer, smile, simple background';
export const LEGACY_DICT_SYNC_URL = 'https://huggingface.co/datasets/Jio7/danbooru-tags-classified/resolve/main/artist.csv';
export const DEFAULT_DICT_SYNC_URL = 'https://raw.githubusercontent.com/DraconicDragon/dbr-e621-lists-archive/main/tag-lists/danbooru/danbooru_2026-10-01_pt20-ia-dd.csv';
export const DICT_ARCHIVE_API_URL = 'https://api.github.com/repos/DraconicDragon/dbr-e621-lists-archive/contents/tag-lists/danbooru';

/** Resolves the latest Danbooru pt20-ia-dd CSV from the public archive when using the default sync source. */
export async function resolveLatestDictUrl(url = '', fetchFn = fetch) {
  const clean = String(url || '').trim();
  const isDefault = !clean || clean === DEFAULT_DICT_SYNC_URL || clean === LEGACY_DICT_SYNC_URL;
  if (!isDefault) return clean;
  try {
    const resp = await fetchFn(DICT_ARCHIVE_API_URL);
    if (resp?.ok) {
      const files = await resp.json();
      if (Array.isArray(files)) {
        const latest = files
          .filter(f => typeof f?.name === 'string' && /^danbooru_\d{4}-\d{2}-\d{2}_pt20-ia-dd\.csv$/i.test(f.name) && f.download_url)
          .sort((a, b) => b.name.localeCompare(a.name))[0];
        if (latest?.download_url) return latest.download_url;
      }
    }
  } catch { /* fall back to pinned latest snapshot URL */ }
  return DEFAULT_DICT_SYNC_URL;
}

/** Common quality, aesthetic, era, meta, lighting, and medium tags often mixed into style artist boxes. */
const NON_ARTIST_EXACT = new Set([
  'masterpiece', 'best quality', 'amazing quality', 'great quality', 'good quality',
  'normal quality', 'bad quality', 'worst quality', 'high quality', 'low quality',
  'very aesthetic', 'aesthetic', 'displeasing', 'very displeasing',
  'absurdres', 'highres', 'incredibly absurdres', 'lowres', 'ultra detailed', 'ultra-detailed',
  'highly detailed', 'highly-detailed', 'extremely detailed', 'hyper detailed', 'hyper-detailed',
  'detailed', 'intricate', 'intricate details', 'detailed background', 'detailed eyes', 'detailed face',
  '8k', '4k', '2k', 'uhd', 'hdr', '8k wallpaper', '4k wallpaper', 'unity 8k wallpaper',
  'newest', 'recent', 'early', 'mid', 'late', 'old', 'modern', 'retro artstyle',
  'no text', 'text', 'watermark', 'signature', 'username', 'artist name', 'logo', 'dated',
  'official art', 'official style', 'key visual', 'cover', 'cover art', 'promotional art',
  'anime', 'anime style', 'anime coloring', 'anime screenshot', 'manga', 'manga style',
  'cel shading', 'flat color', 'flat colors', 'impasto', 'sketch', 'lineart', 'clean lineart',
  'monochrome', 'greyscale', 'grayscale', 'colorful', 'vibrant', 'vibrant colors', 'pastel colors',
  'high contrast', 'low contrast', 'muted colors', 'warm lighting', 'cool lighting',
  'cinematic lighting', 'dramatic lighting', 'soft lighting', 'natural lighting', 'rim lighting',
  'volumetric lighting', 'backlighting', 'backlight', 'ambient occlusion', 'ray tracing',
  'depth of field', 'bokeh', 'lens flare', 'chromatic aberration', 'film grain', 'bloom',
  'vignetting', 'motion blur', 'soft focus', 'sharp focus', 'glowing', 'light particles',
  'watercolor (medium)', 'oil painting (medium)', 'ink (medium)', 'gouache (medium)',
  'colored pencil (medium)', 'acrylic paint (medium)', 'pastel (medium)', 'graphite (medium)',
  'painting (medium)', 'traditional media', 'digital media', 'digital painting', 'illustration',
  'food illustration', 'character illustration', 'background illustration', 'book illustration',
  'photorealistic', 'realistic', 'semi-realistic', '3d', '2.5d', 'pixel art', 'chibi',
  'cute', 'kawaii', 'beautiful', 'gorgeous', 'pretty', 'lovely', 'adorable', 'cool',
  'dark', 'bright', 'soft', 'sharp', 'clean', 'simple', 'complex', 'cinematic', 'photographic',
  'art', 'drawing', 'painting', 'wallpaper', 'cg', 'best', 'high', 'low',
  '1girl', '1boy', '2girls', '2boys', 'solo', 'multiple girls', 'multiple boys', 'couple',
  'upper body', 'portrait', 'bust', 'cowboy shot', 'full body', 'close-up', 'looking at viewer',
  'smile', 'blush', 'simple background', 'white background', 'transparent background', 'outdoors', 'indoors',
  'nsfw', 'sfw', 'explicit', 'questionable', 'sensitive', 'general', 'censored', 'uncensored',
  'fur dataset', 'background dataset', 'ai-generated', 'novelai', 'stable diffusion',
  'location', 'character', 'copyright', 'meta', 'style', 'artstyle', 'concept art',
  'studio lighting', 'sunlight', 'moonlight', 'dappled sunlight', 'tyndall effect',
  'rich colors', 'soft shading', 'smooth shading', 'painterly', 'brushstrokes',
]);

const NON_ARTIST_PATTERNS = [
  /^year\s+\d{4}s?$/i,
  /^(?:19|20)\d{2}s?(?:\s*\(style\))?$/i,
  /^(?:80s|90s|2000s|2010s|2020s)(?:\s*\(style\))?$/i,
  /^\d+k$/i,
  /^(?:score|source|rating|character|copyright|series|meta|general|species|lora|lyco|embedding|hypernet)[\s_:]/i,
  /^!macro:/i,
  /^no\s+(?:text|humans|watermark|signature|background|lineart)$/i,
  /\((?:medium|style|theme|aesthetic)\)$/i,
  /(?:quality|aesthetic|absurdres|highres|lighting|shading|background|resolution|anatomy|proportions|illustration|wallpaper|detailed)$/i,
  /^(?:extremely|very|super|ultra|hyper|highly)[\s-]+(?:detailed|aesthetic|high|low|good|bad)/i,
];

/** Returns true if a tag is clearly a quality/aesthetic/meta modifier rather than an artist name. */
export function isLikelyNonArtistTag(raw) {
  const clean = cleanArtistName(raw).replace(/_/g, ' ').toLowerCase().replace(/[.。!！?？]+$/, '').trim();
  if (!clean || clean.length < 2) return true;
  if (NON_ARTIST_EXACT.has(clean)) return true;
  if (NON_ARTIST_PATTERNS.some(re => re.test(clean))) return true;
  if (/^[\u4e00-\u9fff\s，。！？、]+$/.test(clean)) return true;
  return false;
}

/** Canonical lookup key for an artist name: stripped of prefix, lowercase, Danbooru underscore format. */
export function artistKey(name) {
  return cleanArtistName(name).toLowerCase();
}

/**
 * Strips artist:/artist /by prefixes, NAI weight syntax (both `1.2::` and single-colon `0.8:` typos),
 * stray colons/brackets, normalizes spaces to Danbooru canonical underscores (`0k_sic`, `sheya_chen`),
 * and adds missing `_` before `(disambiguation)`.
 */
export function cleanArtistName(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/^["'`•·\-*]+|["'`]+$/g, '').trim();
  // Strip outer balanced weight braces/brackets first
  while ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/^[{[\s]+|[}\]\s]+$/g, '').trim();
  // Repeatedly strip stray leading weight markers ("1.2::", "0.8:", "::") and artist prefixes ("artist:", "artist ", "by ")
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(/^-?\d+(?:\.\d+)?\s*:{1,2}\s*/, '').trim();
    s = s.replace(/^:+/, '').replace(/:+$/, '').trim();
    s = s.replace(/^artist(?:\s*:\s*|\s+)/i, '').trim();
    s = s.replace(/^by\s+/i, '').trim();
    if (s === before) break;
  }
  // Normalize "shion(mirudakemann)" -> "shion_(mirudakemann)" for Danbooru disambiguation parens.
  s = s.replace(/([^\s_(])\(([A-Za-z0-9][^()]*)\)/g, '$1_($2)');
  // Keep Danbooru canonical underscore format (e.g. "0k_sic", "sheya_chen", "ask_(askzy)").
  s = s.replace(/[\s_]+/g, '_').replace(/^_+|_+$/g, '');
  return s;
}

/** Rounds a numeric weight to the given step cleanly without IEEE-754 trailing digits. */
export function quantizeWeight(value, step = 0.05, min = 0.1, max = 3) {
  const safeStep = Number(step) > 0 ? Number(step) : 0.05;
  const clamped = Math.min(max, Math.max(min, Number(value) || 1));
  const snapped = Math.round(clamped / safeStep) * safeStep;
  return Number(snapped.toFixed(2));
}

/** Formats a weight number cleanly: 1.20 -> "1.2", 0.85 -> "0.85". */
export function formatWeightNumber(w) {
  const n = Number(w);
  if (!Number.isFinite(n)) return '1';
  return Number(n.toFixed(2)).toString();
}

/** Formats one artist tag using Danbooru underscores and NovelAI `weight::tag ::` syntax when weight differs from 1. */
export function formatArtistTag(name, weight = 1, {prefix = true} = {}) {
  const clean = cleanArtistName(name);
  if (!clean) return '';
  const body = prefix ? `artist:${clean}` : clean;
  const w = Number(weight);
  if (!Number.isFinite(w) || Math.abs(w - 1) < 0.005) return body;
  return `${formatWeightNumber(w)}::${body} ::`;
}

/** Formats a list of artist items into a NovelAI-ready comma-separated artist string. */
export function formatArtistString(items = [], {prefix = true} = {}) {
  return items
    .map(item => formatArtistTag(typeof item === 'string' ? item : item.name, typeof item === 'string' ? 1 : item.weight, {prefix}))
    .filter(Boolean)
    .join(', ');
}

/** Splits a string on top-level commas / newlines / semicolons / pipes without breaking inside :: :: or () or {} or []. */
function splitTopLevel(text) {
  const out = [];
  let buf = '';
  let curly = 0;
  let square = 0;
  let paren = 0;
  let inNaiBlock = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === ':' && next === ':') {
      buf += '::';
      i++;
      if (!inNaiBlock && /(?:^|[\s,;，；|\n])-?\d+(?:\.\d+)?::$/.test(buf)) inNaiBlock = true;
      else if (inNaiBlock) inNaiBlock = false;
      continue;
    }
    if (ch === '{') curly++;
    else if (ch === '}' && curly > 0) curly--;
    else if (ch === '[') square++;
    else if (ch === ']' && square > 0) square--;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;

    const isSep = ch === '\n' || ch === '\r' || ch === ',' || ch === '，' || ch === ';' || ch === '；' || ch === '|';
    if (isSep && !inNaiBlock && curly === 0 && square === 0 && paren === 0) {
      if (buf.trim()) out.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/** Expands one weighted or bare token into [{name, weightHint, explicitArtist, negativeWeight}]. */
function expandToken(token, inheritedWeight = null, inheritedExplicit = false) {
  let s = String(token || '').trim();
  if (!s) return [];

  // Strip stray leading "::" (e.g. "::artist tacfigure")
  if (/^:+/.test(s)) {
    return expandToken(s.replace(/^:+/, '').trim(), inheritedWeight, inheritedExplicit);
  }

  // 1. NovelAI numeric weight block: "1.2::artist:a, artist:b::" or single-colon typo "0.8:artist:wlop" / "1.0:artist:foo:"
  const naiMatch = s.match(/^(-?\d+(?:\.\d+)?)\s*:{1,2}\s*([\s\S]+?)(?::{1,2})?$/);
  if (naiMatch) {
    const w = Number(naiMatch[1]);
    const inner = naiMatch[2].trim();
    const parts = splitTopLevel(inner);
    if (parts.length > 1) return parts.flatMap(p => expandToken(p, Number.isFinite(w) ? w : inheritedWeight, inheritedExplicit));
    return expandToken(inner, Number.isFinite(w) ? w : inheritedWeight, inheritedExplicit);
  }

  // 2. Curly braces {{...}} (+5% each) or square brackets [[...]] (-5% each)
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
    const open = s[0], close = open === '{' ? '}' : ']';
    let depth = 0;
    let cur = s;
    while (cur.startsWith(open) && cur.endsWith(close)) {
      let level = 0, wrapped = true;
      for (let i = 0; i < cur.length; i++) {
        if (cur[i] === open) level++;
        else if (cur[i] === close) level--;
        if (level === 0 && i < cur.length - 1) { wrapped = false; break; }
      }
      if (!wrapped || level !== 0) break;
      depth++;
      cur = cur.slice(1, -1).trim();
    }
    if (depth > 0) {
      const factor = open === '{' ? Math.pow(1.05, depth) : Math.pow(0.95, depth);
      const nextWeight = Number(((inheritedWeight ?? 1) * factor).toFixed(2));
      const parts = splitTopLevel(cur);
      if (parts.length > 1) return parts.flatMap(p => expandToken(p, nextWeight, inheritedExplicit));
      return expandToken(cur, nextWeight, inheritedExplicit);
    }
  }

  // 3. SD / A1111 numeric weight "(artist:wlop:1.25)"
  const sdMatch = s.match(/^\(([\s\S]+):(-?\d+(?:\.\d+)?)\)$/);
  if (sdMatch) {
    const w = Number(sdMatch[2]);
    const inner = sdMatch[1].trim();
    const parts = splitTopLevel(inner);
    if (parts.length > 1) return parts.flatMap(p => expandToken(p, Number.isFinite(w) ? w : inheritedWeight, inheritedExplicit));
    return expandToken(inner, Number.isFinite(w) ? w : inheritedWeight, inheritedExplicit);
  }

  const explicitArtist = inheritedExplicit || /^(?:artist(?:\s*:|\s+)|by\s+)/i.test(s);
  const name = cleanArtistName(s);
  if (!name || /^-?\d+(?:\.\d+)?$/.test(name)) return [];
  const negativeWeight = Number.isFinite(inheritedWeight) && inheritedWeight <= 0;
  return [{
    name,
    weightHint: Number.isFinite(inheritedWeight) && inheritedWeight > 0 ? Number(inheritedWeight.toFixed(2)) : null,
    explicitArtist,
    negativeWeight,
  }];
}

function dedupeEntries(entries) {
  const seen = new Map();
  for (const item of entries) {
    const key = artistKey(item.name);
    if (!key) continue;
    const prev = seen.get(key);
    if (prev) {
      if (prev.weightHint == null && item.weightHint != null) prev.weightHint = item.weightHint;
      continue;
    }
    seen.set(key, {
      key,
      name: item.name,
      weightHint: item.weightHint ?? null,
      group: item.group || '默认',
      enabled: true,
      locked: false,
      status: 'unchecked', // 'unchecked' | 'verified' | 'suggestion' | 'missing'
      count: 0,
      canonical: '',
      candidates: [],
      checkedModel: '',
    });
  }
  return [...seen.values()];
}

/**
 * Re-normalizes previously stored artist entries (cleaning legacy malformed names like `0.8:artist:wlop`,
 * `artist orexxxo`, `::artist tacfigure`, `shion(mirudakemann)`, and migrating legacy spaces to `_`)
 * while preserving verified status on clean space->underscore migrations.
 */
export function normalizeStoredPool(pool = []) {
  const seen = new Map();
  let changed = false;
  for (const rawItem of pool || []) {
    if (!rawItem || typeof rawItem !== 'object') { changed = true; continue; }
    const rawName = String(rawItem.name || '');
    const cleaned = cleanArtistName(rawName);
    const key = cleaned.toLowerCase();
    if (!key) { changed = true; continue; }
    const renamed = cleaned !== rawName || key !== rawItem.key;
    // Pure space<->underscore format migration preserves prior verification status without forcing re-check.
    const simpleSepMigration = rawName.trim().replace(/[\s_]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() === key;
    if (renamed) changed = true;

    const existing = seen.get(key);
    if (existing) {
      changed = true;
      if (rawItem.locked) existing.locked = true;
      if (existing.status !== 'verified' && rawItem.status === 'verified') {
        existing.status = 'verified';
        existing.canonical = cleanArtistName(rawItem.canonical) || cleaned;
        existing.count = Math.max(existing.count || 0, rawItem.count || 0);
      }
      continue;
    }
    if (!renamed) {
      seen.set(key, rawItem);
    } else if (simpleSepMigration) {
      const nextCanonical = rawItem.canonical ? cleanArtistName(rawItem.canonical) : '';
      const nextCands = Array.isArray(rawItem.candidates)
        ? rawItem.candidates.map(c => {
            const cn = cleanArtistName(c?.name);
            return cn ? {...c, name: cn, tag: `artist:${cn}`} : null;
          }).filter(Boolean)
        : [];
      seen.set(key, {
        ...rawItem,
        key,
        name: cleaned,
        canonical: nextCanonical,
        candidates: nextCands,
      });
    } else {
      seen.set(key, {
        ...rawItem,
        key,
        name: cleaned,
        status: 'unchecked',
        canonical: '',
        candidates: [],
        checkedModel: '',
      });
    }
  }
  return {pool: [...seen.values()], changed};
}

/**
 * Parses pasted text, CSV, or JSON artist lists into normalized deduplicated artist entries.
 */
export function parseArtistInput(raw, {group = '默认', filterNonArtists = false} = {}) {
  const source = String(raw || '').trim();
  if (!source) return [];

  let entries = [];
  if (source.startsWith('[') || source.startsWith('{')) {
    try {
      const parsed = JSON.parse(source);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') entries.push(...expandToken(item).map(x => ({...x, group})));
          else if (item && typeof item === 'object') {
            const rawName = item.artist || item.name || item.tag || '';
            const itemGroup = String(item.group || group || '默认').trim() || '默认';
            const hint = Number(item.weightHint ?? item.weight);
            entries.push(...expandToken(rawName, Number.isFinite(hint) && hint > 0 ? hint : null).map(x => ({...x, group: itemGroup})));
          }
        }
      } else if (parsed && typeof parsed === 'object') {
        const list = parsed.artists || parsed.styles || parsed.items || parsed.tags;
        if (Array.isArray(list)) {
          for (const item of list) {
            if (typeof item === 'string') entries.push(...expandToken(item).map(x => ({...x, group})));
            else if (item && typeof item === 'object') {
              const rawName = item.artist || item.name || item.tag || '';
              const itemGroup = String(item.group || group || '默认').trim() || '默认';
              for (const tok of splitTopLevel(String(rawName))) {
                entries.push(...expandToken(tok).map(x => ({...x, group: itemGroup})));
              }
            }
          }
        }
      }
    } catch {
      // Not JSON (e.g. "[mika pikazo]" or "{wlop}") — fall through to text parser.
    }
  }

  if (!entries.length) {
    const lines = source.split(/\r?\n/);
    const looksLikeCsvHeader = lines.length > 1 && /^(?:artist|name|tag|画师)\s*[,;\t]/i.test(lines[0].trim());
    const body = lines.slice(looksLikeCsvHeader ? 1 : 0).join('\n');
    for (const token of splitTopLevel(body)) {
      entries.push(...expandToken(token).map(x => ({...x, group: String(group || '默认').trim() || '默认'})));
    }
  }

  if (filterNonArtists) {
    entries = entries.filter(x => !x.negativeWeight && (x.explicitArtist || !isLikelyNonArtistTag(x.name)));
  } else {
    entries = entries.filter(x => !x.negativeWeight);
  }
  return dedupeEntries(entries);
}

/**
 * Smartly extracts real artist tags from saved DrawStyles without pulling in quality/aesthetic modifiers.
 */
export function extractArtistsFromStyles(styles = [], {group = '来自画风', localIndex = null} = {}) {
  const collected = [];
  const targetGroup = String(group || '来自画风').trim() || '来自画风';
  for (const s of styles || []) {
    const raw = String(s?.artist || '').trim();
    if (!raw) continue;
    const expanded = splitTopLevel(raw).flatMap(tok => expandToken(tok)).filter(x => !x.negativeWeight);
    if (!expanded.length) continue;
    const explicit = expanded.filter(x => x.explicitArtist && !isLikelyNonArtistTag(x.name));
    if (explicit.length > 0) {
      for (const x of expanded) {
        if (x.explicitArtist && !isLikelyNonArtistTag(x.name)) {
          collected.push({...x, group: targetGroup});
        } else if (localIndex && !isLikelyNonArtistTag(x.name) && localIndex.map.has(artistKey(x.name))) {
          collected.push({...x, group: targetGroup});
        }
      }
    } else {
      for (const x of expanded) {
        if (isLikelyNonArtistTag(x.name)) continue;
        if (localIndex && !localIndex.map.has(artistKey(x.name)) && !localIndex.aliases?.has(artistKey(x.name)) && x.name.split('_').length >= 3 && !x.name.includes('(')) {
          continue;
        }
        collected.push({...x, group: targetGroup});
      }
    }
  }
  return dedupeEntries(collected);
}

// ---------- Local + Updatable Danbooru Artist Dictionary (126k+ artists + 23k aliases, 0 Anlas, instant) ----------

let cachedIndexJob = null;

function buildIndexFromMap(map, aliasMap = new Map()) {
  const list = [];
  const byBase = new Map();
  for (const entry of map.values()) {
    list.push(entry);
    const parenIdx = entry.key.indexOf('_(');
    if (parenIdx > 0) {
      const base = entry.key.slice(0, parenIdx).trim();
      if (base) {
        let arr = byBase.get(base);
        if (!arr) { arr = []; byBase.set(base, arr); }
        arr.push(entry);
      }
    }
  }
  const aliases = new Map();
  for (const [aliasKey, targetKey] of aliasMap.entries()) {
    const canonical = typeof targetKey === 'string' ? map.get(targetKey) : map.get(targetKey?.key);
    if (canonical && aliasKey && aliasKey !== canonical.key && !map.has(aliasKey)) {
      aliases.set(aliasKey, canonical);
    }
  }
  return {map, list, byBase, aliases};
}

function splitAliasField(raw) {
  let s = String(raw || '').trim();
  if (!s) return [];
  if (s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
  return s.split(',').map(x => cleanArtistName(x.replace(/""/g, '"'))).filter(Boolean);
}

/**
 * Parses a dictionary text in:
 * - 3-col TSV (`name\tcount\talias1,alias2`) or 2-col TSV (`name\tcount`)
 * - 4-col tagcomplete CSV (`tag,category,count,"alias1,alias2"`) or 3-col CSV (`tag,category,count`)
 * - 2-col CSV (`tag,count`) or plain newline-separated artist names
 * into an indexed lookup object with official Danbooru alias redirects.
 */
export function parseArtistIndexText(text) {
  const map = new Map();
  const aliasMap = new Map();
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (i === 0 && /^(?:tag|name|artist)(?:\s*[,\t]|$)/i.test(line)) continue;

    let rawName = '';
    let count = 0;
    let aliasList = [];
    if (line.includes('\t')) {
      const cols = line.split('\t');
      rawName = cols[0];
      count = Number(cols[1]) || 0;
      if (cols.length >= 3 && cols[2]) aliasList = splitAliasField(cols.slice(2).join('\t'));
    } else if (line.includes(',')) {
      // Handle 3-col / 4-col Danbooru tagcomplete CSV: tag,category,count[,aliases]
      const dbrMatch = line.match(/^([^,]+),(\d+),(\d+)(?:,(.*))?$/);
      if (dbrMatch) {
        if (Number(dbrMatch[2]) !== 1) continue; // category 1 = artist only
        rawName = dbrMatch[1];
        count = Number(dbrMatch[3]) || 0;
        if (dbrMatch[4]) aliasList = splitAliasField(dbrMatch[4]);
      } else {
        const parts = line.split(',');
        const last = parts[parts.length - 1].trim();
        if (/^\d+$/.test(last)) {
          rawName = parts.slice(0, -1).join(',');
          count = Number(last) || 0;
        } else {
          rawName = parts[0];
        }
      }
    } else {
      rawName = line;
    }

    const name = cleanArtistName(rawName);
    if (!name) continue;
    const key = name.toLowerCase();
    const prev = map.get(key);
    if (prev) {
      if (count > prev.count) prev.count = count;
    } else {
      map.set(key, {key, name, count});
    }
    for (const a of aliasList) {
      const aKey = a.toLowerCase();
      if (aKey && aKey !== key && !aliasMap.has(aKey)) aliasMap.set(aKey, key);
    }
  }
  return buildIndexFromMap(map, aliasMap);
}

/** Merges multiple artist indexes (bundled + online updated CSV + personal confirmed whitelist). */
export function mergeArtistIndexes(...indexes) {
  const map = new Map();
  const aliasMap = new Map();
  for (const idx of indexes) {
    if (!idx) continue;
    if (Array.isArray(idx)) {
      for (const raw of idx) {
        const name = cleanArtistName(typeof raw === 'string' ? raw : raw?.name);
        if (!name) continue;
        const key = name.toLowerCase();
        const prev = map.get(key);
        const count = Number(raw?.count) || 0;
        if (!prev) map.set(key, {key, name, count});
        else if (count > prev.count) prev.count = count;
        aliasMap.delete(key);
      }
    } else if (idx.map) {
      for (const entry of idx.map.values()) {
        const prev = map.get(entry.key);
        if (!prev) map.set(entry.key, {...entry});
        else if ((entry.count || 0) > (prev.count || 0)) prev.count = entry.count;
      }
      if (idx.aliases) {
        for (const [aliasKey, target] of idx.aliases.entries()) {
          if (!target?.key) continue;
          // Newer synced index renaming an older standalone tag takes precedence.
          if (!idx.map.has(aliasKey) && map.has(aliasKey)) map.delete(aliasKey);
          aliasMap.set(aliasKey, target.key);
        }
      }
    }
  }
  return buildIndexFromMap(map, aliasMap);
}

/** Lazy-loads the bundled Danbooru artist dictionary once (browser fetch or Node fs fallback). */
export function loadArtistIndex({read} = {}) {
  if (!read && cachedIndexJob) return cachedIndexJob;
  const loader = read || (async () => {
    const url = new URL('../data/danbooru-artists.txt', import.meta.url);
    if (url.protocol === 'file:') {
      const fs = await import('node:fs/promises');
      return fs.readFile(url, 'utf8');
    }
    const r = await fetch(url);
    if (!r.ok) throw Error('读不到本地画师词库');
    return r.text();
  });
  const job = Promise.resolve(loader()).then(parseArtistIndexText);
  if (!read) {
    cachedIndexJob = job;
    job.catch(() => { cachedIndexJob = null; });
  }
  return job;
}

/** Bounded Levenshtein edit distance (returns maxDist + 1 early when exceeding threshold). */
function editDistance(a, b, maxDist = 3) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  let prev = Array.from({length: n + 1}, (_, j) => j);
  let cur = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

/**
 * Strict similarity check between target artist key and a candidate tag key.
 * Returns a positive score (higher = better) or 0 if unrelated.
 */
export function candidateSimilarityScore(targetKey, candKey) {
  if (!targetKey || !candKey) return 0;
  if (candKey === targetKey) return 1000;
  const targetBase = targetKey.split('_(')[0].trim();
  const candBase = candKey.split('_(')[0].trim();
  if (candBase === targetKey || (targetBase.length >= 2 && candBase === targetBase)) return 650;
  if (candKey.startsWith(targetKey + '_(')) return 580;
  // Reverse first-word match: e.g. "sheya_foo" -> "sheya"
  const firstWord = targetKey.split('_')[0];
  if (firstWord.length >= 4 && firstWord !== targetKey && (candKey === firstWord || candBase === firstWord)) return 540;
  if (targetKey.length >= 5 && candKey.startsWith(targetKey + '_')) return 460;
  if (targetKey.length >= 4 && candKey.startsWith(targetKey)) return 400;
  if (targetKey.length >= 5 && candKey.includes(targetKey)) return 260;
  if (targetKey.length >= 4 && candKey[0] === targetKey[0]) {
    const maxLen = Math.max(targetKey.length, candKey.length);
    const maxAllowed = maxLen >= 8 ? 2 : 1;
    const dist = editDistance(targetKey, candKey, maxAllowed);
    if (dist <= maxAllowed) {
      const sim = 1 - dist / maxLen;
      if (sim >= 0.76) return Math.round(sim * 360);
    }
  }
  return 0;
}

/** Looks up one artist in the local Danbooru artist index. Returns verified, alias rename, genuine suggestion, or null. */
export function lookupLocalArtist(name, index) {
  const target = artistKey(name);
  if (!target || !index?.map) return null;

  const exact = index.map.get(target);
  if (exact) {
    return {status: 'verified', canonical: exact.name, count: exact.count, source: 'danbooru', candidates: []};
  }

  // Authoritative Danbooru tag alias redirect (e.g. "sheya_tin" -> "sheya_chen")
  const aliased = index.aliases?.get(target);
  if (aliased) {
    return {
      status: 'suggestion',
      canonical: aliased.name,
      count: aliased.count,
      source: 'danbooru-alias',
      candidates: [{name: aliased.name, tag: `artist:${aliased.name}`, count: aliased.count, aliasFrom: target}],
    };
  }

  // Never generate artist suggestions for clear quality/meta words (like "cute", "amazing quality.").
  if (isLikelyNonArtistTag(target)) return null;

  const hits = new Map();
  const addHit = (entry, score) => {
    const prev = hits.get(entry.key);
    if (!prev || score > prev.score) hits.set(entry.key, {entry, score});
  };

  // 1. Disambiguation base hits: "ask" -> "ask_(askzy)", "sidu" -> "sidu_(dsd_kgn)"
  const targetBase = target.split('_(')[0].trim();
  for (const e of index.byBase?.get(target) || []) addHit(e, 700);
  if (targetBase && targetBase !== target) {
    const exactBase = index.map.get(targetBase);
    if (exactBase) addHit(exactBase, 640);
    for (const e of index.byBase?.get(targetBase) || []) addHit(e, 620);
  }

  // 2. Reverse first-word match for 2-word names like "sheya_foo" -> exact artist "sheya"
  const words = targetBase.split('_').filter(Boolean);
  if (words.length === 2 && words[0].length >= 4) {
    const first = words[0];
    const exactFirst = index.map.get(first);
    if (exactFirst && exactFirst.count >= 50) addHit(exactFirst, 600);
    for (const e of index.byBase?.get(first) || []) {
      if (e.count >= 50) addHit(e, 560);
    }
  }

  // 3. Strong prefix or 1–2 edit typo matches (strictly avoids matching short generic words to unrelated names).
  const firstCh = target[0];
  const targetLen = target.length;
  const maxAllowed = targetLen >= 8 ? 2 : 1;
  for (let i = 0; i < index.list.length; i++) {
    const entry = index.list[i];
    const k = entry.key;
    if (k[0] !== firstCh) continue;
    if (targetLen >= 3 && k.startsWith(target + '_(')) {
      addHit(entry, 580);
      continue;
    }
    if (targetLen >= 5 && k.startsWith(target + '_')) {
      addHit(entry, 460);
      continue;
    }
    if (targetLen >= 4 && k.startsWith(target) && !k.slice(targetLen).startsWith('_')) {
      addHit(entry, 400);
      continue;
    }
    if (targetLen >= 4 && Math.abs(k.length - targetLen) <= maxAllowed) {
      const dist = editDistance(target, k, maxAllowed);
      if (dist <= maxAllowed) {
        const sim = 1 - dist / Math.max(targetLen, k.length);
        if (sim >= 0.78) addHit(entry, Math.round(sim * 360));
      }
    }
  }

  if (!hits.size) return null;
  const ranked = [...hits.values()]
    .sort((a, b) => b.score - a.score || b.entry.count - a.entry.count)
    .slice(0, 4)
    .map(({entry}) => ({name: entry.name, tag: `artist:${entry.name}`, count: entry.count}));

  return {
    status: 'suggestion',
    canonical: ranked[0].name,
    count: ranked[0].count,
    source: 'danbooru',
    candidates: ranked,
  };
}

/**
 * Evaluates NovelAI suggest-tags results for a single artist name.
 * Strictly requires `artist:` prefix on returned tags AND positive similarity score so general tags
 * (like `amazing quality`) and unrelated museum painters (like `elias van nijmegen`) are never matched.
 */
export function matchSuggestResult(name, suggestions = []) {
  const target = artistKey(name);
  if (!target || isLikelyNonArtistTag(target)) return {status: 'missing', canonical: '', count: 0, candidates: []};

  const normalized = [];
  const seen = new Set();
  for (const raw of suggestions || []) {
    const tag = String(raw?.tag || '').trim();
    if (!tag || !/^artist:/i.test(tag)) continue;
    const bare = cleanArtistName(tag);
    const key = bare.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const sim = candidateSimilarityScore(target, key);
    normalized.push({tag, name: bare, key, count: Number(raw?.count) || 0, sim});
  }

  const exact = normalized.find(x => x.key === target);
  const ranked = normalized
    .filter(x => x.sim > 0)
    .sort((a, b) => b.sim - a.sim || b.count - a.count)
    .slice(0, 4)
    .map(x => ({name: x.name, tag: x.tag, count: x.count}));

  if (exact) {
    return {status: 'verified', canonical: exact.name, count: exact.count, source: 'nai', candidates: ranked};
  }
  if (ranked.length) {
    return {status: 'suggestion', canonical: ranked[0].name, count: ranked[0].count, source: 'nai', candidates: ranked};
  }
  return {status: 'missing', canonical: '', count: 0, candidates: []};
}

/** Verifies one artist via suggestFn(word, {signal}) with smart fallbacks and strict filtering. */
export async function verifyOneArtist(name, suggestFn, {signal} = {}) {
  const clean = cleanArtistName(name);
  if (!clean || isLikelyNonArtistTag(clean)) return {status: 'missing', canonical: '', count: 0, candidates: []};

  const first = await suggestFn(`artist:${clean}`, {signal});
  const matched = matchSuggestResult(clean, first);
  if (matched.status === 'verified') return matched;

  const merged = [...(first || [])];
  const fallbacks = [];
  if (clean.includes('_')) {
    fallbacks.push(`artist:${clean.replace(/_/g, ' ')}`);
  }
  if (clean.includes('(')) {
    const base = clean.split('(')[0].replace(/_+$/, '').trim();
    if (base && base.length >= 2) fallbacks.push(`artist:${base}`);
  }
  for (const word of fallbacks) {
    if (signal?.aborted) break;
    try {
      const extra = await suggestFn(word, {signal});
      if (Array.isArray(extra)) merged.push(...extra);
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw err;
    }
  }
  return matchSuggestResult(clean, merged);
}

/**
 * Verifies a batch of artists:
 * 1. Instant local lookup against bundled + updated Danbooru index + personal whitelist.
 * 2. Optional strict NovelAI `artist:` suggest-tags fallback ONLY for items not exact-matched locally.
 */
export async function verifyArtists(
  items,
  suggestFn,
  {concurrency = 3, signal, modelKey = '', force = false, localIndex = null, onItem, onProgress} = {}
) {
  const queue = items.filter(item => force || item.status === 'unchecked' || (modelKey && item.checkedModel !== modelKey));
  const total = queue.length;
  const stats = {done: 0, total, verified: 0, suggestion: 0, missing: 0, failed: 0, aborted: false, fatalError: ''};
  if (!total) {
    onProgress?.({...stats});
    return stats;
  }

  const remoteQueue = [];
  const localSuggestions = new Map();

  // Stage 1: Instant local dictionary lookup
  if (localIndex) {
    for (const item of queue) {
      if (signal?.aborted) { stats.aborted = true; return stats; }
      const hit = lookupLocalArtist(item.name, localIndex);
      if (hit?.status === 'verified' || hit?.source === 'danbooru-alias') {
        stats.done++;
        if (hit.status === 'verified') stats.verified++;
        else stats.suggestion++;
        onItem?.(item, {...hit, checkedModel: modelKey});
      } else {
        if (hit?.status === 'suggestion') localSuggestions.set(item.key, hit);
        if (suggestFn && !isLikelyNonArtistTag(item.name)) {
          remoteQueue.push(item);
        } else {
          const res = hit || {status: 'missing', canonical: '', count: 0, candidates: []};
          stats.done++;
          if (res.status === 'suggestion') stats.suggestion++;
          else stats.missing++;
          onItem?.(item, {...res, checkedModel: modelKey});
        }
      }
    }
    onProgress?.({...stats});
  } else {
    remoteQueue.push(...queue);
  }

  if (!remoteQueue.length || !suggestFn) {
    return stats;
  }

  // Stage 2: Strict NAI artist: fallback for remaining unmatched tags
  let cursor = 0;
  let fatalStop = false;
  const limit = Math.max(1, Math.min(5, Number(concurrency) || 3));

  const worker = async () => {
    while (cursor < remoteQueue.length && !fatalStop && !signal?.aborted) {
      const idx = cursor++;
      const item = remoteQueue[idx];
      const localSugg = localSuggestions.get(item.key) || null;
      try {
        const remote = await verifyOneArtist(item.name, suggestFn, {signal});
        if (signal?.aborted) { stats.aborted = true; return; }
        let res = remote;
        if (remote.status !== 'verified' && localSugg) {
          const merged = [...localSugg.candidates];
          for (const c of remote.candidates || []) {
            if (!merged.some(m => artistKey(m.name) === artistKey(c.name))) merged.push(c);
          }
          res = {...localSugg, candidates: merged.slice(0, 4)};
        }
        stats.done++;
        if (res.status === 'verified') stats.verified++;
        else if (res.status === 'suggestion') stats.suggestion++;
        else stats.missing++;
        onItem?.(item, {...res, checkedModel: modelKey});
        onProgress?.({...stats});
      } catch (err) {
        if (signal?.aborted || err?.name === 'AbortError') {
          stats.aborted = true;
          return;
        }
        if (localSugg) {
          stats.done++;
          stats.suggestion++;
          onItem?.(item, {...localSugg, checkedModel: modelKey});
          onProgress?.({...stats});
          continue;
        }
        stats.done++;
        stats.failed++;
        const status = Number(err?.status) || 0;
        const msg = String(err?.message || '查证失败');
        if (status === 401 || status === 403 || status === 404 || (stats.done === 1 && stats.failed === 1 && /密钥|key|未配置|不支持/i.test(msg))) {
          fatalStop = true;
          stats.fatalError = msg;
        }
        onProgress?.({...stats});
      }
    }
  };

  await Promise.all(Array.from({length: Math.min(limit, remoteQueue.length)}, () => worker()));
  if (signal?.aborted) stats.aborted = true;
  return stats;
}

/** Fisher-Yates shuffle returning a new array. */
function shuffle(list, rng = Math.random) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Weighted sampling without replacement. */
function pickWeighted(candidates, count, weightFn, rng = Math.random) {
  const pool = [...candidates];
  const picked = [];
  while (picked.length < count && pool.length) {
    const weights = pool.map(item => Math.max(0.01, Number(weightFn(item)) || 1));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = rng() * total;
    let chosen = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) { chosen = i; break; }
    }
    picked.push(pool.splice(chosen, 1)[0]);
  }
  return picked;
}

/** Softly balances weights so their average stays near 1.0 (avoiding overcooked or washed-out rolls). */
export function balanceWeightList(weights, {minWeight = 0.65, maxWeight = 1.35, weightStep = 0.05} = {}) {
  if (weights.length < 2) return weights.map(w => quantizeWeight(w, weightStep, minWeight, maxWeight));
  const avg = weights.reduce((a, b) => a + b, 0) / weights.length;
  const shift = (1 - avg) * 0.78;
  return weights.map(w => quantizeWeight(w + shift, weightStep, minWeight, maxWeight));
}

function sanitizeConfig(raw = {}) {
  const cfg = {...DEFAULT_LAB_CONFIG, ...raw};
  const minCount = Math.max(1, Math.min(12, Math.round(Number(cfg.minCount) || 2)));
  const maxCount = Math.max(minCount, Math.min(12, Math.round(Number(cfg.maxCount) || minCount)));
  const minWeight = Math.max(0.2, Math.min(2.5, Number(cfg.minWeight) || 0.65));
  const maxWeight = Math.max(minWeight, Math.min(2.5, Number(cfg.maxWeight) || 1.35));
  const weightStep = [0.05, 0.1].includes(Number(cfg.weightStep)) ? Number(cfg.weightStep) : 0.05;
  const weightMode = ['random', 'decay', 'none'].includes(cfg.weightMode) ? cfg.weightMode : 'random';
  return {...cfg, minCount, maxCount, minWeight, maxWeight, weightStep, weightMode};
}

function filterActivePool(pool = [], cfg) {
  return pool.filter(a => {
    if (!a || a.enabled === false) return false;
    if (cfg.activeGroup && a.group !== cfg.activeGroup) return false;
    if (cfg.onlyVerified && a.status !== 'verified') return false;
    return !!cleanArtistName(a.name);
  });
}

function assignWeights(picked, cfg, rng) {
  if (cfg.weightMode === 'none') {
    return picked.map(a => ({key: a.key || artistKey(a.name), name: cleanArtistName(a.name), weight: 1, locked: !!a.locked}));
  }
  const span = cfg.maxWeight - cfg.minWeight;
  let rawWeights;
  if (cfg.weightMode === 'decay') {
    const n = picked.length;
    rawWeights = picked.map((_, idx) => {
      const frac = n <= 1 ? 0.5 : 1 - idx / (n - 1);
      const jitter = (rng() - 0.5) * Math.min(0.14, span * 0.25);
      return quantizeWeight(cfg.minWeight + span * frac + jitter, cfg.weightStep, cfg.minWeight, cfg.maxWeight);
    });
  } else {
    rawWeights = picked.map(() => quantizeWeight(cfg.minWeight + rng() * span, cfg.weightStep, cfg.minWeight, cfg.maxWeight));
  }
  if (cfg.balanceWeights) {
    rawWeights = balanceWeightList(rawWeights, cfg);
  }
  return picked.map((a, idx) => ({
    key: a.key || artistKey(a.name),
    name: cleanArtistName(a.name),
    weight: rawWeights[idx],
    locked: !!a.locked,
  }));
}

/** Rolls one random artist string from the active pool, honoring locked anchors and weight settings. */
export function rollArtistString(pool = [], config = {}, rng = Math.random) {
  const cfg = sanitizeConfig(config);
  const active = filterActivePool(pool, cfg);
  if (!active.length) return {items: [], text: ''};

  const locked = active.filter(a => a.locked);
  const unlocked = active.filter(a => !a.locked);
  const maxPossible = active.length;
  const lo = Math.min(maxPossible, Math.max(cfg.minCount, locked.length));
  const hi = Math.min(maxPossible, Math.max(lo, cfg.maxCount));
  const targetCount = lo + Math.floor(rng() * (hi - lo + 1));

  const anchors = locked.slice(0, targetCount);
  const rest = shuffle(unlocked, rng).slice(0, Math.max(0, targetCount - anchors.length));
  const ordered = cfg.weightMode === 'decay'
    ? [...anchors, ...rest]
    : shuffle([...anchors, ...rest], rng);

  const items = assignWeights(ordered, cfg, rng);
  return {items, text: formatArtistString(items, {prefix: cfg.usePrefix})};
}

/**
 * Remixes the next round of artist strings from 1+ starred reference results.
 */
export function breedArtistString(parents = [], fullPool = [], config = {}, {mode = 'crossover'} = {}, rng = Math.random) {
  const cfg = sanitizeConfig(config);
  const validParents = (parents || []).filter(p => Array.isArray(p?.items) && p.items.length > 0);
  if (!validParents.length) return rollArtistString(fullPool, cfg, rng);

  const activePool = filterActivePool(fullPool, cfg);
  const lockedMap = new Map(activePool.filter(a => a.locked).map(a => [a.key || artistKey(a.name), a]));

  const geneMap = new Map();
  for (const parent of validParents) {
    const seenInParent = new Set();
    for (const item of parent.items) {
      const name = cleanArtistName(item.name);
      const key = item.key || artistKey(name);
      if (!key || seenInParent.has(key)) continue;
      seenInParent.add(key);
      const w = Number.isFinite(Number(item.weight)) ? Number(item.weight) : 1;
      const cur = geneMap.get(key) || {key, name, freq: 0, weightSum: 0, locked: lockedMap.has(key)};
      cur.freq += 1;
      cur.weightSum += w;
      geneMap.set(key, cur);
    }
  }
  const genes = [...geneMap.values()].map(g => ({...g, avgWeight: g.weightSum / g.freq}));
  const perturb = (base, radius = 0.16) => {
    if (cfg.weightMode === 'none') return 1;
    const delta = (rng() + rng() - 1) * radius;
    return quantizeWeight(base + delta, cfg.weightStep, cfg.minWeight, cfg.maxWeight);
  };

  if (mode === 'refine') {
    const parent = validParents[Math.floor(rng() * validParents.length)];
    const cloned = shuffle(parent.items.map(it => ({
      key: it.key || artistKey(it.name),
      name: cleanArtistName(it.name),
      weight: perturb(Number(it.weight) || 1, 0.18),
      locked: !!it.locked || lockedMap.has(it.key || artistKey(it.name)),
    })), rng);
    if (cfg.weightMode !== 'none' && cfg.balanceWeights && cloned.length >= 2) {
      const balanced = balanceWeightList(cloned.map(x => x.weight), cfg);
      cloned.forEach((x, idx) => { x.weight = balanced[idx]; });
    }
    return {items: cloned, text: formatArtistString(cloned, {prefix: cfg.usePrefix}), mode, parentCount: validParents.length};
  }

  const lo = cfg.minCount;
  const hi = cfg.maxCount;
  const targetCount = lo + Math.floor(rng() * (hi - lo + 1));

  const chosen = [];
  const chosenKeys = new Set();
  for (const anchor of lockedMap.values()) {
    if (chosen.length >= targetCount) break;
    const gene = geneMap.get(anchor.key);
    const w = gene ? perturb(gene.avgWeight, 0.15) : (cfg.weightMode === 'none' ? 1 : quantizeWeight(cfg.minWeight + rng() * (cfg.maxWeight - cfg.minWeight), cfg.weightStep, cfg.minWeight, cfg.maxWeight));
    chosen.push({key: anchor.key, name: cleanArtistName(anchor.name), weight: w, locked: true});
    chosenKeys.add(anchor.key);
  }

  const remainingSlots = Math.max(0, targetCount - chosen.length);
  const availGenes = genes.filter(g => !chosenKeys.has(g.key));
  const freshPool = activePool.filter(a => !geneMap.has(a.key) && !chosenKeys.has(a.key));

  if (mode === 'mutate' && remainingSlots > 0 && freshPool.length > 0) {
    const freshCount = Math.min(freshPool.length, Math.max(1, Math.round(remainingSlots * 0.35)));
    const parentKeepCount = Math.max(0, remainingSlots - freshCount);
    const kept = pickWeighted(availGenes, parentKeepCount, g => Math.pow(g.freq, 1.5), rng);
    for (const g of kept) {
      chosen.push({key: g.key, name: g.name, weight: perturb(g.avgWeight, 0.16), locked: false});
      chosenKeys.add(g.key);
    }
    const fresh = shuffle(freshPool, rng).slice(0, Math.max(0, targetCount - chosen.length));
    for (const f of fresh) {
      const w = cfg.weightMode === 'none' ? 1 : quantizeWeight(cfg.minWeight + rng() * (cfg.maxWeight - cfg.minWeight), cfg.weightStep, cfg.minWeight, cfg.maxWeight);
      chosen.push({key: f.key, name: cleanArtistName(f.name), weight: w, locked: false});
      chosenKeys.add(f.key);
    }
  } else {
    const kept = pickWeighted(availGenes, remainingSlots, g => Math.pow(g.freq, 1.6), rng);
    for (const g of kept) {
      chosen.push({key: g.key, name: g.name, weight: perturb(g.avgWeight, 0.16), locked: false});
      chosenKeys.add(g.key);
    }
    if (chosen.length < targetCount && freshPool.length > 0) {
      const extra = shuffle(freshPool, rng).slice(0, targetCount - chosen.length);
      for (const f of extra) {
        const w = cfg.weightMode === 'none' ? 1 : quantizeWeight(cfg.minWeight + rng() * (cfg.maxWeight - cfg.minWeight), cfg.weightStep, cfg.minWeight, cfg.maxWeight);
        chosen.push({key: f.key, name: cleanArtistName(f.name), weight: w, locked: false});
      }
    }
  }

  const ordered = cfg.weightMode === 'decay'
    ? [...chosen].sort((a, b) => b.weight - a.weight)
    : shuffle(chosen, rng);

  if (cfg.weightMode !== 'none' && cfg.balanceWeights && ordered.length >= 2) {
    const balanced = balanceWeightList(ordered.map(x => x.weight), cfg);
    ordered.forEach((x, idx) => { x.weight = balanced[idx]; });
  }

  return {
    items: ordered,
    text: formatArtistString(ordered, {prefix: cfg.usePrefix}),
    mode,
    parentCount: validParents.length,
  };
}
