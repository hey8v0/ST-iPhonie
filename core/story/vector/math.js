/**
 * Local feature-hashing embedding & cosine utilities.
 *
 * Phase 3A hardening:
 * - Fixes the bit-0 parity correlation bug (`index = h % evenDim` previously shared bit 0 with
 *   `sign = h & 1`, forcing all even dims <= 0 and all odd dims >= 0 and collapsing signed hashing
 *   into non-negative collision accumulation).
 * - Preserves clause/punctuation/status-bar boundaries instead of concatenating text across lines
 *   and emitting cross-sentence n-grams or giant CJK clause tokens.
 * - Uses sublinear TF (`1 + log(tf)`) with independent Murmur3-finalizer sign bits.
 *
 * Note: Pure-local retrieval uses Weighted BM25F + PPR + Directory + Causal rather than relying on
 * local hash pseudo-vectors for semantic similarity; this module remains valid, normalized, and
 * collision-balanced for backward compatibility and diagnostic tooling.
 */

export const LOCAL_EMBEDDING_VERSION = 2;

const CJK_STOP_CHARS = new Set(
    '的了是在与和及或也都而被把对从为有还就又很这那中上下来去后前着过于将并但则所其之吗呢啊吧呀哦嘛么什么怎么为何哪里时候东西已经还是就是可以没有不是一个一些一下自己我们你们他们她们',
);

function scrubLocalVectorNoise(text = '') {
    const lines = String(text || '').split(/\r?\n/);
    const kept = [];
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        // Skip Markdown table rows and separators
        if (/^\|.*\|$/.test(line) || /^[\s|:-]{3,}$/.test(line)) continue;
        // Skip bracketed RP status bars with multiple pipe or colon-separated status fields
        if (/^[【\[（(][^】\]）)]{4,120}[】\]）)]$/.test(line)
            && (line.includes('｜') || line.includes('|') || (line.match(/[：:]/g) || []).length >= 2)) {
            continue;
        }
        const cleaned = line.replace(/[*_`~#>]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (cleaned) kept.push(cleaned);
    }
    return kept.join('\n').trim();
}

function fnv1a32(str, seed = 2166136261) {
    let hash = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function mix32(x) {
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
    return (x ^ (x >>> 16)) >>> 0;
}

export function tokenizeForVector(text = '') {
    const cleaned = scrubLocalVectorNoise(text);
    const normalized = cleaned.normalize('NFKC').toLowerCase().trim();
    if (!normalized) return [];

    const tokens = [];
    // Latin / numeric / hyphenated identifiers (e.g. B-17, locker-b7)
    for (const word of normalized.match(/[a-z0-9][a-z0-9_.-]{1,}/g) || []) {
        tokens.push(word);
        if (word.includes('-') || word.includes('_')) {
            for (const part of word.split(/[-_]+/)) {
                if (part.length >= 2) tokens.push(part);
            }
        }
    }
    // CJK sequences — strictly bounded within contiguous Hanzi runs (never across punctuation/newlines)
    const usefulCjk = seg => [...seg].filter(ch => !CJK_STOP_CHARS.has(ch)).length >= 2;
    for (const seq of normalized.match(/[\u3400-\u9fff]+/g) || []) {
        if (seq.length === 1) {
            if (!CJK_STOP_CHARS.has(seq)) tokens.push(seq);
            continue;
        }
        if (seq.length <= 6 && usefulCjk(seq)) tokens.push(seq);
        for (let i = 0; i + 2 <= seq.length; i++) {
            const bi = seq.slice(i, i + 2);
            if (usefulCjk(bi)) tokens.push(bi);
        }
    }
    // Japanese Hiragana / Katakana runs
    for (const seq of normalized.match(/[\u3040-\u30ffー]+/g) || []) {
        if (seq.length >= 2 && seq.length <= 10) tokens.push(seq);
        for (let i = 0; i + 2 <= seq.length; i++) {
            tokens.push(seq.slice(i, i + 2));
        }
    }
    // Fallback if scrubbing removed everything from a very short literal string
    if (!tokens.length && normalized.length >= 1) {
        for (const seq of normalized.match(/[\p{L}\p{N}]+/gu) || []) {
            tokens.push(seq.slice(0, 16));
        }
    }
    return tokens;
}

export function createLocalEmbedding(text = '', dimensions = 192) {
    const dim = Math.max(32, Math.floor(Number(dimensions) || 192));
    const vector = new Float64Array(dim);
    const tokens = tokenizeForVector(text);
    const tf = new Map();
    for (const token of tokens) {
        tf.set(token, (tf.get(token) || 0) + 1);
    }
    for (const [token, count] of tf) {
        const hash = fnv1a32(token);
        const mixed = mix32(hash);
        const index = hash % dim;
        // Independent sign bit derived from mixed avalanche bits (uncorrelated with `index % 2`).
        const sign = (mixed & 1) ? 1 : -1;
        const weight = (1 + Math.log(count)) * (1 + Math.min(token.length, 6) / 10);
        vector[index] += sign * weight;
    }
    let norm = 0;
    for (let i = 0; i < dim; i++) norm += vector[i] * vector[i];
    norm = Math.sqrt(norm);
    const out = new Array(dim);
    if (!norm) {
        out.fill(0);
        return out;
    }
    for (let i = 0; i < dim; i++) out[i] = vector[i] / norm;
    return out;
}

export function cosineSimilarity(a = [], b = []) {
    const len = Math.min(a.length, b.length);
    if (!len) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < len; i++) {
        const av = Number(a[i]) || 0;
        const bv = Number(b[i]) || 0;
        dot += av * bv;
        normA += av * av;
        normB += bv * bv;
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom ? dot / denom : 0;
}
