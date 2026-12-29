/**
 * Shared entity/alias matching & explicit character perspective resolution utilities (Phase 3C-0).
 * Eliminates duplicated name/alias/perspective helpers across `vector-memory-service.js`,
 * `injection-service.js`, `temporal-selector.js`, and `conflict-epistemic.js`.
 * Pure: no DOM, no host, no persistence.
 */
import { normalizeName } from '../facts/schema.js';

const NON_CHARACTER_PERSPECTIVES = new Set([
    'omniscient',
    'all',
    'auto',
    'none',
    'global',
    'ensemble',
    'default',
]);

const PUBLIC_OUTSIDER_TOKEN = '__ST_PUBLIC_OUTSIDER__';

/**
 * Returns true when the normalized perspective restricts what memory may be exposed.
 */
export function isRestrictedPerspective(perspective = null) {
    if (!perspective || typeof perspective !== 'object') return false;
    return perspective.mode === 'character'
        || perspective.mode === 'group_intersection'
        || perspective.mode === 'public_only';
}

/**
 * Normalizes an explicit character / group / public-only perspective configuration.
 * Accepts:
 * - `'角色名'` -> `{ mode: 'character', character: '角色名' }`
 * - `{ mode: 'character', character, characterId? }`
 * - `{ mode: 'group_intersection', characters: [...], characterIds?: [...] }`
 * - `{ mode: 'public_only' }`
 * Rejects `'omniscient'` / `'all'` / `'auto'` / `'none'` / `'global'` / empty values to `null`
 * so ordinary omniscient RP is NEVER forced into single-character restriction.
 */
export function resolveExplicitPerspective(state = null, options = null) {
    const raw = options?.perspective !== undefined
        ? options.perspective
        : (state?.vectorMemory?.temporalPerspective || state?.vectorMemory?.perspective || state?.perspective);
    if (!raw) return null;
    if (typeof raw === 'string') {
        const character = raw.trim();
        if (!character || NON_CHARACTER_PERSPECTIVES.has(character.toLowerCase())) return null;
        if (character.toLowerCase() === 'public_only') return { mode: 'public_only' };
        return { mode: 'character', character };
    }
    if (typeof raw !== 'object') return null;
    const mode = String(raw.mode || '').trim().toLowerCase();
    if (!mode || NON_CHARACTER_PERSPECTIVES.has(mode)) return null;
    if (mode === 'public_only') {
        return { mode: 'public_only' };
    }
    if (mode === 'character') {
        const character = String(raw.character || raw.viewer || raw.name || '').trim();
        const characterId = String(raw.characterId || raw.cardId || raw.id || '').trim();
        if (!character && !characterId) return null;
        return {
            mode: 'character',
            character,
            ...(characterId ? { characterId } : {}),
        };
    }
    if (mode === 'group_intersection' || mode === 'group' || mode === 'shared') {
        const rawList = Array.isArray(raw.members) && raw.members.length
            ? raw.members
            : (Array.isArray(raw.characters) ? raw.characters : []);
        const rawIds = Array.isArray(raw.characterIds) ? raw.characterIds : [];
        const members = [];
        const seen = new Set();
        for (let i = 0; i < rawList.length; i += 1) {
            const entry = rawList[i];
            const character = typeof entry === 'string'
                ? entry.trim()
                : String(entry?.character || entry?.name || entry?.viewer || '').trim();
            const characterId = typeof entry === 'object' && entry
                ? String(entry.characterId || entry.cardId || entry.id || rawIds[i] || '').trim()
                : String(rawIds[i] || '').trim();
            if (!character && !characterId) continue;
            const key = `${characterId || ''}|${normalizeName(character)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            members.push({ character, ...(characterId ? { characterId } : {}) });
        }
        if (!members.length) return { mode: 'public_only' };
        return {
            mode: 'group_intersection',
            characters: members.map(m => m.character).filter(Boolean),
            ...(members.some(m => m.characterId) ? { characterIds: members.map(m => m.characterId || '') } : {}),
            members,
        };
    }
    return null;
}

/**
 * Extracts known person names, homonym collision metadata, and exact alias set(s) of a POV
 * character or group from fact cards.
 * - Supports `characterId` disambiguation so homonyms NEVER auto-merge!
 * - When a name-only character perspective collides with 2+ distinct person cards, flags
 *   `homonymAmbiguous: true` and conservatively downgrades that viewer to `public_only`.
 */
export function resolvePerspectivePeople(scopedFacts = null, perspective = null) {
    const cards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
    const personCards = cards.filter(c => c && c.kind === 'person' && String(c.name || '').trim());
    const knownPeople = [];
    const seenPeople = new Set();
    const addKnown = raw => {
        const clean = String(raw || '').trim();
        if (clean && !seenPeople.has(clean)) {
            seenPeople.add(clean);
            knownPeople.push(clean);
        }
    };

    const cardsByNormName = new Map();
    const cardsById = new Map();
    const aliasOwners = new Map();
    for (let i = 0; i < personCards.length; i += 1) {
        const c = personCards[i];
        const cleanName = String(c.name || '').trim();
        const normName = normalizeName(cleanName);
        if (!normName) continue;
        addKnown(cleanName);
        if (c.id) cardsById.set(String(c.id), c);
        if (!cardsByNormName.has(normName)) cardsByNormName.set(normName, []);
        cardsByNormName.get(normName).push(c);
        const ownerKey = String(c.id || `idx:${i}:${normName}`);
        for (const n of [cleanName, ...(Array.isArray(c.aliases) ? c.aliases : [])]) {
            const nt = String(n || '').trim();
            const nn = normalizeName(nt);
            if (!nn) continue;
            if (!aliasOwners.has(nn)) aliasOwners.set(nn, new Set());
            aliasOwners.get(nn).add(ownerKey);
        }
    }

    const homonymNames = new Set();
    for (const [norm, list] of cardsByNormName.entries()) {
        if (list.length >= 2) homonymNames.add(norm);
    }
    for (const [norm, owners] of aliasOwners.entries()) {
        if (owners.size >= 2) homonymNames.add(norm);
    }
    // Always expose every person card's unambiguous exclusive aliases (including homonym cards'
    // exclusive aliases such as `阿舟` / `老林`) to `knownPeople` so epistemic parsers recognize
    // distinct disambiguated actors even when viewing from another character's perspective.
    for (const c of personCards) {
        for (const a of (Array.isArray(c.aliases) ? c.aliases : [])) {
            const at = String(a || '').trim();
            const an = normalizeName(at);
            if (!at || !an || homonymNames.has(an)) continue;
            const owners = aliasOwners.get(an);
            if (!owners || owners.size <= 1) addKnown(at);
        }
    }

    const resolveSingleMember = (rawChar, rawId) => {
        const charTrim = String(rawChar || '').trim();
        const idTrim = String(rawId || '').trim();
        if (charTrim) addKnown(charTrim);
        if (idTrim && cardsById.has(idTrim)) {
            const card = cardsById.get(idTrim);
            const canonical = String(card.name || charTrim).trim();
            const canonicalNorm = normalizeName(canonical);
            const canonicalIsHomonym = Boolean(canonicalNorm && homonymNames.has(canonicalNorm));
            const aliases = [canonical];
            const exclusiveAliases = canonicalIsHomonym ? [] : [canonical];
            const seenA = new Set([canonical]);
            const seenE = new Set(exclusiveAliases);
            const ownerKey = String(card.id);
            for (const a of (Array.isArray(card.aliases) ? card.aliases : [])) {
                const at = String(a || '').trim();
                const an = normalizeName(at);
                if (!at || !an || seenA.has(at)) continue;
                const owners = aliasOwners.get(an);
                // Only inherit unambiguous aliases owned exclusively by this card ID.
                if (!owners || owners.size <= 1 || (owners.size === 1 && owners.has(ownerKey))) {
                    seenA.add(at);
                    aliases.push(at);
                    addKnown(at);
                    if (!homonymNames.has(an) && !seenE.has(at)) {
                        seenE.add(at);
                        exclusiveAliases.push(at);
                    }
                }
            }
            if (charTrim && !seenA.has(charTrim)) {
                seenA.add(charTrim);
                aliases.push(charTrim);
                const chNorm = normalizeName(charTrim);
                if (chNorm && !homonymNames.has(chNorm) && !seenE.has(charTrim)) {
                    seenE.add(charTrim);
                    exclusiveAliases.push(charTrim);
                }
            }
            return {
                character: canonical,
                characterId: idTrim,
                povAliases: aliases,
                exclusiveAliases,
                isHomonymCanonical: canonicalIsHomonym,
                ambiguous: false,
                matchedCardId: String(card.id),
            };
        }
        const norm = normalizeName(charTrim);
        if (!norm) {
            return { character: PUBLIC_OUTSIDER_TOKEN, characterId: '', povAliases: [], exclusiveAliases: [], isHomonymCanonical: false, ambiguous: true, matchedCardId: '' };
        }
        const exactNameCards = cardsByNormName.get(norm) || [];
        const aliasMatchedCards = personCards.filter(c =>
            [c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])].some(n => normalizeName(n) === norm),
        );
        const matchingCards = exactNameCards.length ? exactNameCards : aliasMatchedCards;
        // Homonym collision without explicit characterId -> NEVER auto-merge! Conservatively downgrade to public_only.
        if (matchingCards.length >= 2 || (homonymNames.has(norm) && !idTrim)) {
            return {
                character: PUBLIC_OUTSIDER_TOKEN,
                rawCharacter: charTrim,
                characterId: '',
                povAliases: [],
                exclusiveAliases: [],
                isHomonymCanonical: true,
                ambiguous: true,
                matchedCardId: '',
            };
        }
        const card = matchingCards[0] || null;
        const aliases = [];
        const seenA = new Set();
        const pushA = v => {
            const t = String(v || '').trim();
            if (t && !seenA.has(t)) {
                seenA.add(t);
                aliases.push(t);
            }
        };
        pushA(charTrim);
        if (card) {
            pushA(card.name);
            for (const a of (Array.isArray(card.aliases) ? card.aliases : [])) {
                const an = normalizeName(a);
                const owners = aliasOwners.get(an);
                if (!owners || owners.size <= 1) {
                    pushA(a);
                    addKnown(a);
                }
            }
        }
        const exclusiveAliases = aliases.filter(a => !homonymNames.has(normalizeName(a)));
        const resolvedName = card ? String(card.name || charTrim).trim() : charTrim;
        return {
            character: resolvedName,
            characterId: card?.id ? String(card.id) : idTrim,
            povAliases: aliases,
            exclusiveAliases,
            isHomonymCanonical: homonymNames.has(normalizeName(resolvedName)),
            ambiguous: false,
            matchedCardId: card?.id ? String(card.id) : '',
        };
    };

    let resolvedMembers = [];
    let effectiveMode = 'omniscient';
    let homonymAmbiguous = false;
    if (perspective?.mode === 'public_only') {
        effectiveMode = 'public_only';
        resolvedMembers = [{ character: PUBLIC_OUTSIDER_TOKEN, characterId: '', povAliases: [], ambiguous: false, matchedCardId: '' }];
    } else if (perspective?.mode === 'character') {
        const m = resolveSingleMember(perspective.character, perspective.characterId);
        resolvedMembers = [m];
        homonymAmbiguous = Boolean(m.ambiguous);
        effectiveMode = m.ambiguous ? 'public_only' : 'character';
    } else if (perspective?.mode === 'group_intersection') {
        const rawMembers = Array.isArray(perspective.members) && perspective.members.length
            ? perspective.members
            : (Array.isArray(perspective.characters)
                ? perspective.characters.map((c, idx) => ({ character: c, characterId: perspective.characterIds?.[idx] || '' }))
                : []);
        resolvedMembers = rawMembers.map(m => resolveSingleMember(m.character, m.characterId));
        homonymAmbiguous = resolvedMembers.some(m => m.ambiguous);
        effectiveMode = resolvedMembers.length ? 'group_intersection' : 'public_only';
        if (!resolvedMembers.length) {
            resolvedMembers = [{ character: PUBLIC_OUTSIDER_TOKEN, characterId: '', povAliases: [], ambiguous: false, matchedCardId: '' }];
        }
    }

    const povAliases = resolvedMembers.length === 1 && !resolvedMembers[0].ambiguous
        ? [...resolvedMembers[0].povAliases]
        : [];
    return {
        knownPeople,
        povAliases,
        homonymNames,
        resolvedMembers,
        homonymAmbiguous,
        effectiveMode,
    };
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
    if (!perspective || typeof perspective !== 'object') return 'pov:omni';
    if (perspective.mode === 'public_only') return 'pov:public';
    if (perspective.mode === 'character' && (perspective.character || perspective.characterId)) {
        const idPart = perspective.characterId ? `:id:${String(perspective.characterId).trim()}` : '';
        return `pov:char:${normalizeName(perspective.character || '')}${idPart}`;
    }
    if (perspective.mode === 'group_intersection') {
        const rawMembers = Array.isArray(perspective.members) && perspective.members.length
            ? perspective.members
            : (Array.isArray(perspective.characters)
                ? perspective.characters.map((c, idx) => ({ character: c, characterId: perspective.characterIds?.[idx] || '' }))
                : []);
        const keys = rawMembers
            .map(m => `${normalizeName(m?.character || '')}${m?.characterId ? `#${String(m.characterId).trim()}` : ''}`)
            .filter(Boolean)
            .sort();
        return keys.length ? `pov:group:${keys.join(',')}` : 'pov:public';
    }
    return 'pov:omni';
}
