/**
 * Shared entity/alias matching & explicit character perspective resolution utilities (Phase 3C-0).
 * Eliminates duplicated name/alias/perspective helpers across `vector-memory-service.js`,
 * `injection-service.js`, `temporal-selector.js`, and `conflict-epistemic.js`.
 * Pure: no DOM, no host, no persistence.
 */
import { normalizeName } from '../facts/model.js';

const NON_CHARACTER_PERSPECTIVES = new Set([
    'omniscient',
    'all',
    'auto',
    'none',
    'global',
    'ensemble',
    'default',
]);

/**
 * Normalizes an explicit character perspective configuration.
 * Accepts both `{ mode: 'character', character }` and a direct non-empty character name string
 * (while rejecting `'omniscient'` / `'all'` / `'auto'` / `'none'` / `'global'` / empty values so
 * ordinary RP is NEVER forced into single-character restriction).
 */
export function resolveExplicitPerspective(state = null, options = null) {
    const raw = options?.perspective !== undefined
        ? options.perspective
        : (state?.vectorMemory?.temporalPerspective || state?.vectorMemory?.perspective || state?.perspective);
    if (!raw) return null;
    if (typeof raw === 'string') {
        const character = raw.trim();
        if (!character || NON_CHARACTER_PERSPECTIVES.has(character.toLowerCase())) return null;
        return { mode: 'character', character };
    }
    if (typeof raw !== 'object') return null;
    if (raw.mode !== 'character') return null;
    const character = String(raw.character || raw.viewer || '').trim();
    if (!character) return null;
    return { mode: 'character', character };
}

/**
 * Extracts known person names and the exact alias set of a POV character from fact cards.
 */
export function resolvePerspectivePeople(scopedFacts = null, perspective = null) {
    const cards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const knownPeople = [];
    const seenPeople = new Set();
    const povRaw = perspective?.mode === 'character' ? String(perspective.character || '').trim() : '';
    const povNorm = povRaw ? normalizeName(povRaw) : '';
    const povAliases = [];
    const seenAliases = new Set();
    if (povRaw) {
        seenPeople.add(povRaw);
        knownPeople.push(povRaw);
        seenAliases.add(povRaw);
        povAliases.push(povRaw);
    }

    for (let i = 0; i < cards.length; i++) {
        const c = cards[i];
        if (!c || c.kind !== 'person' || !c.name) continue;
        const cleanName = String(c.name).trim();
        if (cleanName && !seenPeople.has(cleanName)) {
            seenPeople.add(cleanName);
            knownPeople.push(cleanName);
        }
        if (povNorm) {
            const names = [c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])];
            if (names.some(n => normalizeName(n) === povNorm)) {
                for (const n of names) {
                    const trimmed = String(n || '').trim();
                    if (trimmed && !seenAliases.has(trimmed)) {
                        seenAliases.add(trimmed);
                        povAliases.push(trimmed);
                    }
                }
            }
        }
    }
    return { knownPeople, povAliases };
}

/**
 * Collects distinct non-empty surface names (`name` + `aliases`) for any fact card.
 */
export function cardSurfaceNames(card, { minLength = 2 } = {}) {
    if (!card || !card.name) return [];
    const out = [];
    const seen = new Set();
    for (const raw of [card.name, ...(Array.isArray(card.aliases) ? card.aliases : [])]) {
        const s = String(raw || '').trim();
        if (s.length < minLength) continue;
        const norm = normalizeName(s);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        out.push(s);
    }
    return out;
}

/**
 * Matches known names/aliases against text with longest-surface masking and ASCII word boundaries
 * (zero regex lookbehinds — iOS < 16.4 safe).
 * Prevents short CJK names from matching inside longer names (`林晚` inside `林晚晴`, `姜宁` inside `姜宁儿`)
 * and prevents short ASCII names from matching inside English words (`Ann` inside `planned`, `Al` inside `already`).
 *
 * Accepts an array of strings or `{ name, aliases }` objects. Returns deduplicated canonical names.
 */
export function matchKnownNamesInText(text = '', entries = [], { minLength = 2 } = {}) {
    const raw = String(text || '');
    if (!raw || !Array.isArray(entries) || !entries.length) return [];

    const candidates = [];
    const seenSurface = new Set();
    for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (!entry) continue;
        const canonical = typeof entry === 'string' ? entry.trim() : String(entry.name || '').trim();
        if (!canonical) continue;
        const surfaces = typeof entry === 'string'
            ? [canonical]
            : [canonical, ...(Array.isArray(entry.aliases) ? entry.aliases : [])];
        for (const rawSurf of surfaces) {
            const surface = String(rawSurf || '').trim();
            if (surface.length < minLength) continue;
            const key = `${surface.toLowerCase()}\u0000${canonical.toLowerCase()}`;
            if (seenSurface.has(key)) continue;
            seenSurface.add(key);
            candidates.push({
                surface,
                lower: surface.toLowerCase(),
                canonical,
                isAscii: /^[A-Za-z0-9_.\-'\s]+$/.test(surface),
            });
        }
    }
    if (!candidates.length) return [];

    // Longest surface first so `林晚晴` is matched and masked before `林晚` is tested!
    candidates.sort((a, b) => b.surface.length - a.surface.length);

    let masked = raw;
    let maskedLower = raw.toLowerCase();
    const isAsciiWordChar = ch => Boolean(ch && /[A-Za-z0-9_]/.test(ch));
    const found = [];
    const foundKeys = new Set();

    for (let i = 0; i < candidates.length; i += 1) {
        const cand = candidates[i];
        const needle = cand.isAscii ? cand.lower : cand.surface;
        const haystack = cand.isAscii ? maskedLower : masked;
        const len = needle.length;
        let pos = 0;
        let matched = false;
        const matchIndices = [];

        while (pos <= haystack.length - len) {
            const idx = haystack.indexOf(needle, pos);
            if (idx < 0) break;
            let boundaryOk = true;
            if (cand.isAscii) {
                const prev = idx > 0 ? haystack[idx - 1] : '';
                const next = idx + len < haystack.length ? haystack[idx + len] : '';
                if (isAsciiWordChar(prev) || isAsciiWordChar(next)) boundaryOk = false;
            }
            if (boundaryOk) {
                matched = true;
                matchIndices.push(idx);
                pos = idx + len;
            } else {
                pos = idx + 1;
            }
        }

        if (matched) {
            const canonKey = cand.canonical.toLowerCase();
            if (!foundKeys.has(canonKey)) {
                foundKeys.add(canonKey);
                found.push(cand.canonical);
            }
            // Mask matched spans with spaces so shorter names cannot match inside longer matched names!
            const chars = masked.split('');
            const charsLower = maskedLower.split('');
            for (const idx of matchIndices) {
                for (let k = idx; k < idx + len; k += 1) {
                    chars[k] = ' ';
                    charsLower[k] = ' ';
                }
            }
            masked = chars.join('');
            maskedLower = charsLower.join('');
        }
    }
    return found;
}

/**
 * Builds a deterministic cache key fragment for an explicit perspective (independent of `temporalResolutionEnabled`).
 */
export function perspectiveCacheKey(perspective = null) {
    if (!perspective || perspective.mode !== 'character' || !perspective.character) return 'pov:omni';
    return `pov:char:${normalizeName(perspective.character)}`;
}
