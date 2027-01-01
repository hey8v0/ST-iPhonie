const CJK_STOP_CHARACTERS = new Set(
    '的了是在与和及或也都而被把对从为有还就又很这那中上下来去后前着过于将并但则所其之吗呢啊吧呀哦嘛么',
);

const DEFAULT_FIELD_WEIGHTS = {
    title: 1.5,
    summary: 1.15,
    text: 1.0,
};

const RP_STATUS_BAR_HEAD_RE = /^[【\[（(]\s*(?:状态|属性|面板|角色状态|人物状态|当前状态|系统状态|hud|status|stats)(?:[\s：:|｜]|$)/i;
const RP_STATUS_BAR_FIELD_RE = /(?:^|[\s，,；;｜|【\[（(])(?:状态|属性|体力|精力|心情|天气|好感|金钱|银两|时间|地点|生命|魔力|理智|警戒|弹药|等级|坐标|日期|hud|hp|mp|sp|san|lv|stat|gold|mood|weather|status)\s*[：:]/gi;
const TABLE_HEADER_OR_STATUS_CELL_RE = /^(?:列|值|项|项目|属性|数值|状态|内容|名称|地点|时间|天气|体力|好感|心情|银两|金钱|生命|魔力|理智|key|value|stat|field)$/i;

const BAKEMONO_SLATE_HEAD_RE = /^【\s*[☆👑🪐]\s*『/;
const BAKEMONO_BOILERPLATE_LINE_RE = /^(?:[📋\s]*剧情摘要|➤\s*(?:🎬|🎙️?|📌|🌍|🪢|💡|🎞️?|🎭|🏆|🗃️?|👾|📜|🔗|🦋)?\s*【(?:场记打板|高光收音|连戏记录|副镜监视器|剧本暗线|第四面墙(?:·(?:终极|长期)笔记)?|剧情长焦|角色进化录|金句名人堂|未解之谜|时间线总览|关键锚点|角色状态|未解事项)】(?:\s*[（(][^）)]{0,80}[）)])?|\[\s*(?:未回收伏笔|✅\s*本(?:回合|批次)回收)\s*\]\s*[：:]\s*无|\*无\*|无)$/;

/**
 * Strips repeated RP status bars, Markdown table scaffolding, <bakemono> template boilerplate headings,
 * and inline formatting markup before lexical indexing/querying so template boilerplate cannot dominate
 * term frequencies or inflate document length, while preserving genuine story clues and <bakemono> slate titles.
 * Falls back cleanly to raw text when stripping would empty a short literal string.
 */
export function scrubLexicalNoise(value = '') {
    const raw = String(value || '');
    if (!raw) return '';
    const lines = raw.split(/\r?\n/);
    const kept = [];
    for (let i = 0; i < lines.length; i++) {
        const s = lines[i].trim();
        if (!s) continue;
        // Skip Markdown table separator lines (|---|---|)
        if (/^[\s|:-]{3,}$/.test(s)) continue;
        // Skip repetitive <bakemono> summary section labels / empty placeholders so floor summaries are not BM25-penalized
        if (BAKEMONO_BOILERPLATE_LINE_RE.test(s)) continue;
        // Preserve <bakemono> / stage / epic slate headers (title + time + location + characters), removing decorative symbols only!
        if (BAKEMONO_SLATE_HEAD_RE.test(s)) {
            const cleanedSlate = s
                .replace(/[【】☆👑🪐『』★|｜]/g, ' ')
                .replace(/时间(?:\/时间跨度)?\s*[：:]\s*未知/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (cleanedSlate) kept.push(cleanedSlate);
            continue;
        }
        // Markdown table rows: drop short 2-col status/header boilerplate, but keep multi-cell story clue text without pipe scaffolding!
        if (/^\|.*\|$/.test(s)) {
            const cells = s.replace(/^\|+|\|+$/g, '').split('|').map(c => c.trim()).filter(Boolean);
            const isShortStatusOrHeader = cells.length <= 2 && cells.some(c => TABLE_HEADER_OR_STATUS_CELL_RE.test(c));
            const allGenericHeader = cells.length > 0 && cells.every(c => TABLE_HEADER_OR_STATUS_CELL_RE.test(c));
            if (!cells.length || isShortStatusOrHeader || allGenericHeader) continue;
            const joined = cells.join(' ').replace(/[*_`~#>]+/g, ' ').replace(/\s+/g, ' ').trim();
            if (joined) kept.push(joined);
            continue;
        }
        // Skip bracketed RP status bars: pipe-delimited HUDs, explicit 【状态/属性/HUD】 bars, or >= 2 standalone status fields,
        // WITHOUT deleting genuine narrative clues such as 【密电：代号：青雀，接头地点：...，暗号：春江水暖，密匙：9527】!
        if (/^[【\[（(][^】\]）)]{4,140}[】\]）)]$/.test(s)) {
            const hasPipes = s.includes('｜') || s.includes('|');
            const colonCount = (s.match(/[：:]/g) || []).length;
            const statusFieldCount = (s.match(RP_STATUS_BAR_FIELD_RE) || []).length;
            if (hasPipes || (colonCount >= 2 && (RP_STATUS_BAR_HEAD_RE.test(s) || statusFieldCount >= 2))) {
                continue;
            }
        }
        const cleaned = s.replace(/[*_`~#>]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (cleaned) kept.push(cleaned);
    }
    return kept.length ? kept.join('\n') : raw;
}

export function normalizeLexicalText(value = '') {
    return String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function tokenizeBm25Text(value = '', { scrub = true, includeShortUnigrams = false } = {}) {
    const source = scrub ? scrubLexicalNoise(value) : String(value || '');
    const normalized = normalizeLexicalText(source);
    if (!normalized) return [];

    const terms = [];
    // Canonical Chinese weekday synonym tokens (星期五 / 礼拜五 <-> 周五, 周天 <-> 周日)
    for (const wm of normalized.matchAll(/(?:星期|礼拜)([一二三四五六日天])/g)) {
        terms.push(`周${wm[1] === '天' ? '日' : wm[1]}`);
    }
    if (normalized.includes('周天')) terms.push('周日');
    // Latin / numeric / hyphenated codes (e.g. locker-b7, B-17, silver-fox-92)
    for (const token of normalized.match(/[a-z0-9][a-z0-9_.-]+/g) || []) {
        terms.push(token);
        if (token.includes('-') || token.includes('_')) {
            for (const part of token.split(/[-_]+/)) {
                if (part.length >= 2 && part !== token) terms.push(part);
            }
        }
    }
    // CJK (Hanzi/Kanji) sequences — bigrams + short phrase preservation
    const useful = word => [...word].filter(char => !CJK_STOP_CHARACTERS.has(char)).length >= 2;
    for (const sequence of normalized.match(/[\u3400-\u9fff]+/g) || []) {
        if (sequence.length > 2 && sequence.length <= 12 && useful(sequence)) terms.push(sequence);
        // Bigrams retain Chinese name fragments without requiring a dictionary.
        for (let i = 0; i + 2 <= sequence.length; i++) {
            const gram = sequence.slice(i, i + 2);
            if (useful(gram)) terms.push(gram);
        }
        if (includeShortUnigrams && sequence.length <= 4) {
            for (const ch of sequence) {
                if (!CJK_STOP_CHARACTERS.has(ch)) terms.push(ch);
            }
        }
    }
    // Japanese Hiragana / Katakana runs so multilingual zh/ja/en RP matches cleanly
    for (const sequence of normalized.match(/[\u3040-\u30ffー]+/g) || []) {
        if (sequence.length >= 2 && sequence.length <= 12) terms.push(sequence);
        for (let i = 0; i + 2 <= sequence.length; i++) {
            terms.push(sequence.slice(i, i + 2));
        }
    }
    return terms;
}

export function createBm25Index({ tokenize = tokenizeBm25Text, fieldWeights = DEFAULT_FIELD_WEIGHTS } = {}) {
    const documents = new Map();
    const postings = new Map();
    let totalLength = 0, nonEmptyDocuments = 0, tokenizedDocuments = 0;
    let prepareVersion = 0;
    let lastSyncedRecords = null;
    let lastSyncedLen = -1;
    let lastSyncedFirst = null;
    let lastSyncedLast = null;
    let lastSyncedKeys = null;
    let lastSyncedIds = null;
    let lastSyncedDocs = null;
    let lastSyncedRefs = null;
    const fwTitle = Number(fieldWeights?.title ?? DEFAULT_FIELD_WEIGHTS.title);
    const fwSummary = Number(fieldWeights?.summary ?? DEFAULT_FIELD_WEIGHTS.summary);
    const fwText = Number(fieldWeights?.text ?? DEFAULT_FIELD_WEIGHTS.text);

    function remove(key) {
        const previous = documents.get(key);
        if (!previous) return;
        totalLength -= previous.length;
        if (previous.length) nonEmptyDocuments--;
        for (const term of previous.frequencies.keys()) {
            const posting = postings.get(term);
            if (!posting) continue;
            posting.delete(key);
            if (!posting.size) postings.delete(term);
        }
        documents.delete(key);
    }

    function recordMatchesPrepared(records) {
        if (!lastSyncedKeys || !lastSyncedDocs || !lastSyncedRefs || records !== lastSyncedRecords || records.length !== lastSyncedLen) return false;
        if (records.length > 0 && (records[0] !== lastSyncedFirst || records[records.length - 1] !== lastSyncedLast)) return false;
        for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            if (rec !== lastSyncedRefs[i]) return false;
            const doc = lastSyncedDocs[i];
            if (!doc
                || (rec?.text || '') !== doc.fields[0]
                || (rec?.summary || '') !== doc.fields[1]
                || (rec?.title || '') !== doc.fields[2]) {
                return false;
            }
        }
        return true;
    }

    function rememberSync(records, keys) {
        lastSyncedRecords = records;
        lastSyncedLen = records.length;
        lastSyncedFirst = records.length > 0 ? records[0] : null;
        lastSyncedLast = records.length > 0 ? records[records.length - 1] : null;
        lastSyncedKeys = keys;
        const ids = new Array(records.length);
        const docs = new Array(records.length);
        const refs = new Array(records.length);
        for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            refs[i] = rec;
            ids[i] = rec?.id;
            const d = documents.get(keys[i]) || null;
            if (d) d.lastIdx = i;
            docs[i] = d;
        }
        lastSyncedIds = ids;
        lastSyncedDocs = docs;
        lastSyncedRefs = refs;
    }

    function getKeys(records) {
        const len = records.length;
        // Zero-allocation pointer-comparison fast-path for identical ID sequence or pure append-only tail!
        if (lastSyncedKeys && lastSyncedIds) {
            const prevLen = lastSyncedIds.length;
            if (prevLen === len) {
                let sameIds = true;
                for (let i = 0; i < len; i++) {
                    if (records[i]?.id !== lastSyncedIds[i]) { sameIds = false; break; }
                }
                if (sameIds) return lastSyncedKeys;
            } else if (len > prevLen && prevLen > 0) {
                let prefixSame = true;
                for (let i = 0; i < prevLen; i++) {
                    if (records[i]?.id !== lastSyncedIds[i]) { prefixSame = false; break; }
                }
                if (prefixSame) {
                    let tailClean = true;
                    const keys = lastSyncedKeys.slice();
                    const seenTail = new Set();
                    for (let i = prevLen; i < len; i++) {
                        const rec = records[i];
                        if (rec?.id == null) { tailClean = false; break; }
                        const idStr = String(rec.id);
                        const k0 = `i:${idStr}\x000`;
                        if (seenTail.has(idStr) || documents.has(k0)) { tailClean = false; break; }
                        seenTail.add(idStr);
                        keys.push(k0);
                    }
                    if (tailClean) return keys;
                }
            }
        }
        const keys = new Array(len);
        const occurrences = new Map();
        for (let i = 0; i < len; i++) {
            const record = records[i];
            const identity = record?.id == null ? `p:${i}` : `i:${String(record.id)}`;
            const occurrence = occurrences.get(identity) || 0;
            occurrences.set(identity, occurrence + 1);
            keys[i] = `${identity}\x00${occurrence}`;
        }
        return keys;
    }

    function update(record, key) {
        const rawText = String(record?.text || '');
        const rawSummary = String(record?.summary || '');
        const rawTitle = String(record?.title || '');
        const previous = documents.get(key);
        if (previous && rawText === previous.fields[0] && rawSummary === previous.fields[1] && rawTitle === previous.fields[2]) return false;
        const fields = [rawText, rawSummary, rawTitle];

        const normText = normalizeLexicalText(rawText);
        const normSummary = normalizeLexicalText(rawSummary);
        const normTitle = normalizeLexicalText(rawTitle);
        const text = [...new Set([normText, normSummary, normTitle].filter(Boolean))].join('\n');

        // Field-weighted BM25F term accumulation (avoiding double counting when summary duplicates text)
        const frequencies = new Map();
        let docLength = 0;
        const addTokens = (toks, weight) => {
            docLength += toks.length;
            for (let i = 0; i < toks.length; i++) {
                const term = toks[i];
                frequencies.set(term, (frequencies.get(term) || 0) + weight);
            }
        };
        if (rawTitle) addTokens(tokenize(rawTitle), fwTitle);
        if (rawSummary && normSummary !== normText) addTokens(tokenize(rawSummary), fwSummary);
        if (rawText) addTokens(tokenize(rawText), fwText);

        remove(key);
        documents.set(key, { fields, text, frequencies, length: docLength });
        totalLength += docLength;
        if (docLength) nonEmptyDocuments++;
        tokenizedDocuments++;
        for (const [term, frequency] of frequencies) {
            let posting = postings.get(term);
            if (!posting) {
                posting = new Map();
                postings.set(term, posting);
            }
            posting.set(key, frequency);
        }
        return true;
    }

    function prune(keys) {
        // Fast-path: if `documents.size === keys.length` and every key is already in `documents`, nothing to prune!
        if (documents.size === keys.length) {
            let allPresent = true;
            for (let i = 0; i < keys.length; i++) {
                if (!documents.has(keys[i])) { allPresent = false; break; }
            }
            if (allPresent) return;
        }
        const seen = new Set(keys);
        for (const key of documents.keys()) if (!seen.has(key)) remove(key);
    }

    function sync(records) {
        if (recordMatchesPrepared(records)) return lastSyncedKeys;
        prepareVersion++;
        const prevDocs = lastSyncedDocs;
        const prevKeys = lastSyncedKeys;
        const keys = getKeys(records);
        const aligned = Boolean(prevDocs && prevKeys && (keys === prevKeys || (keys.length >= prevKeys.length && keys[0] === prevKeys[0])));
        const alignedLimit = aligned ? Math.min(prevDocs.length, records.length) : 0;
        let anyChanged = !aligned || records.length !== (prevKeys?.length || 0);
        for (let i = 0; i < records.length; i++) {
            if (i < alignedLimit) {
                const doc = prevDocs[i];
                const rec = records[i];
                if (doc && keys[i] === prevKeys[i]
                    && (rec?.text || '') === doc.fields[0]
                    && (rec?.summary || '') === doc.fields[1]
                    && (rec?.title || '') === doc.fields[2]) {
                    continue;
                }
            }
            if (update(records[i], keys[i])) anyChanged = true;
        }
        if (anyChanged || documents.size !== keys.length) prune(keys);
        rememberSync(records, keys);
        return keys;
    }

    async function prepare(records, {
        yieldEvery = 24,
        timeBudgetMs = 10,
        yieldToUi = () => new Promise(resolve => setTimeout(resolve, 0)),
        isCurrent = () => true,
    } = {}) {
        const version = ++prepareVersion;
        const prevDocs = lastSyncedDocs;
        const prevKeys = lastSyncedKeys;
        const keys = getKeys(records);
        const aligned = Boolean(prevDocs && prevKeys && (keys === prevKeys || (keys.length >= prevKeys.length && keys[0] === prevKeys[0])));
        const alignedLimit = aligned ? Math.min(prevDocs.length, records.length) : 0;
        const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
        let sliceStart = now();
        let changed = 0;
        if (!isCurrent()) return false;
        for (let i = 0; i < records.length; i++) {
            if (i < alignedLimit) {
                const doc = prevDocs[i];
                const rec = records[i];
                if (doc && keys[i] === prevKeys[i]
                    && (rec?.text || '') === doc.fields[0]
                    && (rec?.summary || '') === doc.fields[1]
                    && (rec?.title || '') === doc.fields[2]) {
                    continue;
                }
            }
            const didUpdate = update(records[i], keys[i]);
            if (didUpdate) changed++;
            // Yield ONLY when real elapsed slice time hits `timeBudgetMs` (avoids 800+ unnecessary 15.6ms Windows
            // timer ticks on 20k cold builds while still keeping single main-thread slices <= timeBudgetMs!).
            const shouldYield = changed > 0 && (
                (timeBudgetMs > 0 && (changed & 63) === 0 && now() - sliceStart >= timeBudgetMs)
                || (timeBudgetMs <= 0 && yieldEvery > 0 && didUpdate && changed % yieldEvery === 0)
            );
            if (shouldYield) {
                await yieldToUi();
                if (version !== prepareVersion || !isCurrent()) return false;
                sliceStart = now();
            }
        }
        if (version !== prepareVersion || !isCurrent()) return false;
        if (changed > 0 || documents.size !== keys.length) prune(keys);
        rememberSync(records, keys);
        return true;
    }

    function calibratedIdf(df, totalDocs, { disableIdfDampening = false } = {}) {
        const base = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
        if (disableIdfDampening || totalDocs < 20) return base;
        // High-DF dampening suppresses ubiquitous protagonists, hub locations, and repeated templates.
        const ratio = df / totalDocs;
        if (ratio >= 0.45) return base * 0.12;
        if (ratio >= 0.25) return base * 0.45;
        return base;
    }

    function score(records = [], queryTerms = [], keywords = [], options = {}) {
        const keys = sync(records);
        const averageLength = totalLength / Math.max(1, nonEmptyDocuments) || 1;
        // Calibrated for mixed-length RP logs (20-char user turns alongside 500-char assistant replies):
        // sublinear length scaling prevents long gold prose from being crushed 5x by short echo turns.
        const k1 = 1.2, b = 0.35;
        const idfOpts = { disableIdfDampening: options?.disableIdfDampening === true };
        const unseenIdf = Math.log(1 + (nonEmptyDocuments + 0.5) / 0.5);
        const unseenWeightFactor = nonEmptyDocuments >= 6 ? 0.22 : 0.14;

        const scoreSingleTermSet = termList => {
            const localScores = new Map();
            const localMatched = new Map();
            let qWeight = 0;
            let unseenWeight = 0;
            for (const rawTerm of new Set(termList)) {
                const term = normalizeLexicalText(rawTerm);
                if (!term) continue;
                const posting = postings.get(term);
                if (!posting) {
                    // Account for query tokens absent from the entire corpus so a single incidental
                    // overlap on a fabricated negative query cannot normalize to lexicalScore = 1.0!
                    unseenWeight += unseenIdf * unseenWeightFactor;
                    continue;
                }
                const baseIdf = Math.log(1 + (nonEmptyDocuments - posting.size + 0.5) / (posting.size + 0.5));
                const idf = calibratedIdf(posting.size, nonEmptyDocuments, idfOpts);
                if (idf <= 0) continue;
                // Keep undamped baseIdf in the denominator so an all-boilerplate sub-query cannot cancel
                // out high-DF dampening (0.12 / 0.12 = 1.0) and flood top candidates with routine filler!
                qWeight += Math.max(baseIdf, idf);
                for (const [key, frequency] of posting) {
                    const length = documents.get(key).length;
                    const rawRatio = length / averageLength;
                    const lenRatio = rawRatio <= 1
                        ? Math.max(0.55, rawRatio)
                        : (1 + Math.log1p(rawRatio - 1) * 0.65);
                    const contribution = idf * frequency * (k1 + 1)
                        / (frequency + k1 * (1 - b + b * lenRatio));
                    localScores.set(key, (localScores.get(key) || 0) + contribution);
                    let list = localMatched.get(key);
                    if (!list) {
                        list = [];
                        localMatched.set(key, list);
                    }
                    list.push(term);
                }
            }
            if (qWeight <= 0) return { localScores, localMatched, maxVal: 0 };
            const totalQueryDenom = qWeight + unseenWeight;
            let rawMax = 0;
            for (const value of localScores.values()) if (value > rawMax) rawMax = value;
            // Damp excess BM25 saturation from a single ultra-short repetitive doc so genuine long prose
            // matching all query terms once is not compressed below threshold.
            const maxVal = rawMax > totalQueryDenom
                ? totalQueryDenom + (rawMax - totalQueryDenom) * 0.35
                : totalQueryDenom;
            return { localScores, localMatched, maxVal };
        };

        const weightedQueries = Array.isArray(options?.weightedQueries) && options.weightedQueries.length
            ? options.weightedQueries
            : null;

        const finalBm25 = new Map();
        const finalLex = new Map();
        const finalMatched = new Map();

        function extractGuaranteedPostingTokens(normalizedPhrase) {
            if (tokenize !== tokenizeBm25Text) return null;
            const grams = [];
            for (const seq of normalizedPhrase.match(/[\u3400-\u9fff]+/g) || []) {
                for (let i = 0; i + 2 <= seq.length; i++) {
                    const c1 = seq[i], c2 = seq[i + 1];
                    if (!CJK_STOP_CHARACTERS.has(c1) && !CJK_STOP_CHARACTERS.has(c2)) {
                        grams.push(c1 + c2);
                    }
                }
            }
            for (const seq of normalizedPhrase.match(/[\u3040-\u30ffー]+/g) || []) {
                for (let i = 0; i + 2 <= seq.length; i++) {
                    grams.push(seq.slice(i, i + 2));
                }
            }
            return grams.length ? grams : null;
        }

        // Inverted-postings keyword lookup: uses ONLY mathematically guaranteed 2-char CJK/Kana bigrams
        // (zero false negatives on longer CJK compounds/Latin substrings), verifying exact `.text.includes(kw)`.
        function collectKeywordMatchesByDoc(kwList) {
            const byKey = new Map();
            if (!Array.isArray(kwList) || !kwList.length) return byKey;
            const normKeywords = [];
            const seenKw = new Set();
            for (const rawKw of kwList) {
                const kw = normalizeLexicalText(rawKw);
                if (!kw || seenKw.has(kw)) continue;
                seenKw.add(kw);
                normKeywords.push(kw);
            }
            for (const kw of normKeywords) {
                const guaranteed = extractGuaranteedPostingTokens(kw);
                let bestPosting = null;
                let missingToken = false;
                if (guaranteed) {
                    for (let ti = 0; ti < guaranteed.length; ti++) {
                        const p = postings.get(guaranteed[ti]);
                        if (!p) { missingToken = true; break; }
                        if (!bestPosting || p.size < bestPosting.size) bestPosting = p;
                    }
                }
                if (missingToken) continue;
                if (bestPosting) {
                    for (const key of bestPosting.keys()) {
                        const doc = documents.get(key);
                        if (doc && doc.text.includes(kw)) {
                            let arr = byKey.get(key);
                            if (!arr) { arr = []; byKey.set(key, arr); }
                            arr.push(kw);
                        }
                    }
                } else {
                    for (const [key, doc] of documents) {
                        if (doc.text.includes(kw)) {
                            let arr = byKey.get(key);
                            if (!arr) { arr = []; byKey.set(key, arr); }
                            arr.push(kw);
                        }
                    }
                }
            }
            return byKey;
        }

        const matchedKeywordsByKey = collectKeywordMatchesByDoc(keywords);
        const EMPTY_ARR = [];

        if (weightedQueries) {
            // Score each weighted sub-query independently against its OWN query-IDF denominator, then take MAX(norm_i * weight_i).
            // This mathematically guarantees a long decayed context query (weight=0.35-0.5) can NEVER swamp a short primary user question (weight=1.0)!
            for (const entry of weightedQueries) {
                const qText = String(entry?.text || '').trim();
                const qw = Math.max(0.05, Math.min(1.5, Number(entry?.weight ?? 1)));
                if (!qText) continue;
                const isShort = qText.length <= 12;
                const toks = tokenize === tokenizeBm25Text
                    ? tokenizeBm25Text(qText, { scrub: true, includeShortUnigrams: isShort })
                    : tokenize(qText);
                if (!toks.length) continue;
                const { localScores, localMatched, maxVal } = scoreSingleTermSet(toks);
                if (!maxVal) continue;
                for (const [key, rawScore] of localScores) {
                    const norm = Math.min(1, (rawScore / maxVal) * qw);
                    if (norm > (finalLex.get(key) || 0)) {
                        finalLex.set(key, norm);
                        finalBm25.set(key, rawScore * qw);
                    }
                    const termsHit = localMatched.get(key);
                    if (termsHit?.length) {
                        let acc = finalMatched.get(key);
                        if (!acc) { acc = new Set(); finalMatched.set(key, acc); }
                        for (const t of termsHit) acc.add(t);
                    }
                }
            }
            if (options?.sparse === true) {
                const sparse = new Map();
                const small = (finalLex.size + matchedKeywordsByKey.size) * 2 < keys.length;
                if (small) {
                    for (const [key, lex] of finalLex) {
                        const doc = documents.get(key);
                        const idx = doc?.lastIdx;
                        if (idx === undefined || keys[idx] !== key) continue;
                        const mk = matchedKeywordsByKey.get(key) || EMPTY_ARR;
                        sparse.set(idx, {
                            bm25Score: finalBm25.get(key) || 0,
                            lexicalScore: lex,
                            matchedTerms: finalMatched.has(key) ? [...finalMatched.get(key)] : EMPTY_ARR,
                            matchedKeywords: mk,
                            keywordHits: mk.length,
                        });
                    }
                    for (const [key, mk] of matchedKeywordsByKey) {
                        if (!mk.length || finalLex.has(key)) continue;
                        const doc = documents.get(key);
                        const idx = doc?.lastIdx;
                        if (idx === undefined || keys[idx] !== key) continue;
                        sparse.set(idx, {
                            bm25Score: 0,
                            lexicalScore: 0,
                            matchedTerms: EMPTY_ARR,
                            matchedKeywords: mk,
                            keywordHits: mk.length,
                        });
                    }
                    return sparse;
                }
                for (let i = 0; i < keys.length; i++) {
                    const key = keys[i];
                    const lex = finalLex.get(key) || 0;
                    const mk = matchedKeywordsByKey.get(key) || EMPTY_ARR;
                    if (lex > 0 || mk.length > 0) {
                        sparse.set(i, {
                            bm25Score: finalBm25.get(key) || 0,
                            lexicalScore: lex,
                            matchedTerms: finalMatched.has(key) ? [...finalMatched.get(key)] : EMPTY_ARR,
                            matchedKeywords: mk,
                            keywordHits: mk.length,
                        });
                    }
                }
                return sparse;
            }
            return keys.map(key => {
                const matchedKeywords = matchedKeywordsByKey.get(key) || EMPTY_ARR;
                return {
                    bm25Score: finalBm25.get(key) || 0,
                    lexicalScore: finalLex.get(key) || 0,
                    matchedTerms: finalMatched.has(key) ? [...finalMatched.get(key)] : EMPTY_ARR,
                    matchedKeywords,
                    keywordHits: matchedKeywords.length,
                };
            });
        }

        // Legacy unweighted string[] path (100% backward compatible)
        const { localScores, localMatched, maxVal } = scoreSingleTermSet(queryTerms || []);
        if (options?.sparse === true) {
            const sparse = new Map();
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                const bm25Score = localScores.get(key) || 0;
                const mk = matchedKeywordsByKey.get(key) || EMPTY_ARR;
                if (bm25Score > 0 || mk.length > 0) {
                    sparse.set(i, {
                        bm25Score,
                        lexicalScore: maxVal ? Math.min(1, bm25Score / maxVal) : 0,
                        matchedTerms: localMatched.get(key) || EMPTY_ARR,
                        matchedKeywords: mk,
                        keywordHits: mk.length,
                    });
                }
            }
            return sparse;
        }
        return keys.map(key => {
            const bm25Score = localScores.get(key) || 0;
            const matchedKeywords = matchedKeywordsByKey.get(key) || EMPTY_ARR;
            return {
                bm25Score,
                lexicalScore: maxVal ? Math.min(1, bm25Score / maxVal) : 0,
                matchedTerms: localMatched.get(key) || EMPTY_ARR,
                matchedKeywords,
                keywordHits: matchedKeywords.length,
            };
        });
    }

    function termDocumentFrequency(term = '') {
        const normalized = normalizeLexicalText(term);
        if (!normalized) return 0;
        return postings.get(normalized)?.size || 0;
    }

    function guaranteedPhraseBigrams(normalizedPhrase) {
        if (tokenize !== tokenizeBm25Text) return null;
        const grams = [];
        for (const seq of normalizedPhrase.match(/[\u3400-\u9fff]+/g) || []) {
            for (let i = 0; i + 2 <= seq.length; i++) {
                const c1 = seq[i], c2 = seq[i + 1];
                if (!CJK_STOP_CHARACTERS.has(c1) && !CJK_STOP_CHARACTERS.has(c2)) {
                    grams.push(c1 + c2);
                }
            }
        }
        for (const seq of normalizedPhrase.match(/[\u3040-\u30ffー]+/g) || []) {
            for (let i = 0; i + 2 <= seq.length; i++) {
                grams.push(seq.slice(i, i + 2));
            }
        }
        return grams.length ? grams : null;
    }

    function hasSubstringMatch(needle = '') {
        const normalized = normalizeLexicalText(needle);
        if (!normalized) return false;
        const guaranteed = guaranteedPhraseBigrams(normalized);
        let bestPosting = null;
        if (guaranteed) {
            for (let i = 0; i < guaranteed.length; i++) {
                const p = postings.get(guaranteed[i]);
                if (!p) return false;
                if (!bestPosting || p.size < bestPosting.size) bestPosting = p;
            }
        }
        if (bestPosting) {
            for (const key of bestPosting.keys()) {
                if (documents.get(key)?.text.includes(normalized)) return true;
            }
            return false;
        }
        for (const doc of documents.values()) {
            if (doc.text.includes(normalized)) return true;
        }
        return false;
    }

    /**
     * Inverted-postings substring count map across a synced record array (returns Map<index, count> only for matches > 0).
     */
    function countPhraseMatches(records = [], phrases = []) {
        const out = new Map();
        if (!Array.isArray(phrases) || !phrases.length || !Array.isArray(records) || !records.length) return out;
        const keys = sync(records);
        const normPhrases = [];
        const seen = new Set();
        for (const raw of phrases) {
            const p = normalizeLexicalText(raw);
            if (p && !seen.has(p)) { seen.add(p); normPhrases.push(p); }
        }
        if (!normPhrases.length) return out;
        const keyCounts = new Map();
        for (const phrase of normPhrases) {
            const guaranteed = guaranteedPhraseBigrams(phrase);
            let bestPosting = null;
            let missing = false;
            if (guaranteed) {
                for (let i = 0; i < guaranteed.length; i++) {
                    const p = postings.get(guaranteed[i]);
                    if (!p) { missing = true; break; }
                    if (!bestPosting || p.size < bestPosting.size) bestPosting = p;
                }
            }
            if (missing) continue;
            if (bestPosting) {
                for (const key of bestPosting.keys()) {
                    if (documents.get(key)?.text.includes(phrase)) {
                        keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
                    }
                }
            } else {
                for (const [key, doc] of documents) {
                    if (doc.text.includes(phrase)) {
                        keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
                    }
                }
            }
        }
        if (!keyCounts.size) return out;
        for (let i = 0; i < keys.length; i++) {
            const c = keyCounts.get(keys[i]);
            if (c) out.set(i, c);
        }
        return out;
    }

    /**
     * Discovers corpus-grounded rare 2-char CJK bigrams containing a single non-stop CJK morpheme
     * (e.g. resolving syntactic Chinese "那道疤" -> corpus bigrams like "伤疤"/"旧疤", or "刻的是什么" -> "刻字"/"实刻")
     * strictly from THIS chat's own BM25 postings without hardcoding any domain vocabulary.
     */
    function findRareBigramsContainingChar(ch, { maxResults = 3, maxDfRatio = 0.08 } = {}) {
        const c = normalizeLexicalText(String(ch || '').trim());
        if (c.length !== 1 || !/^[\u3400-\u9fff]$/.test(c) || CJK_STOP_CHARACTERS.has(c)) return [];
        const totalDocs = documents.size;
        if (!totalDocs || !postings.size) return [];
        const maxDf = totalDocs <= 15 ? 3 : Math.max(3, Math.floor(totalDocs * maxDfRatio));
        const matches = [];
        for (const [term, posting] of postings) {
            if (term.length !== 2 || !term.includes(c)) continue;
            if (!/^[\u3400-\u9fff]{2}$/.test(term)) continue;
            const df = posting?.size || 0;
            if (df >= 1 && df <= maxDf) {
                matches.push({ term, df });
            }
        }
        matches.sort((a, b) => a.df - b.df || a.term.localeCompare(b.term));
        return matches.slice(0, maxResults).map(m => m.term);
    }

    function clear() {
        prepareVersion++;
        documents.clear();
        postings.clear();
        lastSyncedRecords = null;
        lastSyncedLen = -1;
        lastSyncedFirst = null;
        lastSyncedLast = null;
        lastSyncedKeys = null;
        lastSyncedIds = null;
        lastSyncedDocs = null;
        lastSyncedRefs = null;
        totalLength = nonEmptyDocuments = tokenizedDocuments = 0;
    }

    return {
        score,
        sync,
        prepare,
        clear,
        termDocumentFrequency,
        hasSubstringMatch,
        findRareBigramsContainingChar,
        countPhraseMatches,
        stats: () => ({ documents: documents.size, terms: postings.size, totalLength, tokenizedDocuments }),
    };
}
