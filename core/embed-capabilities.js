const limits = { maxTokens: 1024, maxBatch: 8, totalTokens: 4096, dimensions: 0 };
const MODEL_PROFILES = [
  // Qwen3-Embedding (0.6B / 4B / 8B): 32K context across SiliconFlow, OpenRouter, vLLM, and relays.
  [/(?:^|[/:])qwen3-embedding(?:-(?:0\.6b|4b|8b))?(?:$|[^a-z0-9])/i, { maxTokens: 8192, maxBatch: 32, totalTokens: 24576 }],
  // OpenAI text-embedding-3-* / ada-002: 8191 context on official and compatible relays.
  [/(?:^|[/:])text-embedding-(?:3-(?:small|large)|ada-002)\b/i, { maxTokens: 8191, maxBatch: 32, totalTokens: 24000 }],
  // BAAI BGE-M3: 8192 context, common for Chinese RAG.
  [/(?:^|[/:])bge-m3\b/i, { maxTokens: 8192, maxBatch: 32, totalTokens: 24000 }],
  // Google Gemini / text-embedding-004.
  [/(?:^|[/:])(?:gemini-embedding|text-embedding-004)/i, { maxTokens: 2048, maxBatch: 32, totalTokens: 16384 }],
  // Popular long-context open/commercial embedding families.
  [/(?:^|[/:])(?:jina-embeddings-v[34]|nomic-embed-text|gte-qwen2|multilingual-e5-large|doubao-embedding)/i, { maxTokens: 4096, maxBatch: 32, totalTokens: 16384 }],
];

export function normalizeEmbedLimits(value = {}) {
  const out = {};
  for (const [key, ceiling] of Object.entries({ maxTokens: 131072, maxBatch: 128, totalTokens: 262144, dimensions: 16384 })) {
    const n = Number(value?.[key]);
    if (Number.isSafeInteger(n) && n > 0) out[key] = Math.min(n, ceiling);
  }
  if (['array', 'string'].includes(value?.inputFormat)) out.inputFormat = value.inputFormat;
  if (value?.protocol === 'ollama') out.protocol = 'ollama';
  return out;
}

// Model-list metadata is optional and provider-specific. Only explicit embedding limits are used.
export function readEmbeddingCapabilities(model) {
  const data = model?.embedding_capabilities;
  return normalizeEmbedLimits({
    maxTokens: data?.max_input_tokens, maxBatch: data?.max_batch_size,
    totalTokens: data?.max_batch_tokens, dimensions: data?.dimensions,
    inputFormat: data?.input_format,
  });
}

export function embeddingCapabilities(host, model, advertised, overrides) {
  const cleanModel = String(model || '').trim();
  const siliconQwen = /^(?:api\.siliconflow\.cn|api\.siliconflow\.com)$/.test(host)
    && /^Qwen\/Qwen3-Embedding-(?:0\.6B|4B|8B)$/i.test(cleanModel);
  let known = {};
  if (siliconQwen) {
    known = { maxTokens: 32768, maxBatch: 32, totalTokens: 32768 };
  } else {
    for (const [pattern, profile] of MODEL_PROFILES) {
      if (pattern.test(cleanModel)) { known = profile; break; }
    }
  }
  return { ...limits, ...known, ...normalizeEmbedLimits(advertised), ...normalizeEmbedLimits(overrides) };
}

const isCjk = cp => (
  (cp >= 0x3000 && cp <= 0x9FFF)
  || (cp >= 0xF900 && cp <= 0xFAFF)
  || (cp >= 0xFF00 && cp <= 0xFFEF)
  || (cp >= 0xAC00 && cp <= 0xD7AF)
  || (cp >= 0x20000 && cp <= 0x2FA1F)
);
// Safe upper-bound token weights in tenths (×10) so integer math avoids float drift:
// ASCII ~0.5 tok/char (5), CJK/Kana/Hangul ~1.1 tok/char (11), other multi-byte scripts ~1.0–1.5 tok/char.
const codePointWeight = cp => (cp < 128 ? 5 : isCjk(cp) ? 11 : cp < 2048 ? 10 : 15);
export function estimateEmbeddingTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let units = 0;
  for (let i = 0; i < s.length; ) {
    const cp = s.codePointAt(i);
    units += codePointWeight(cp);
    i += cp > 0xFFFF ? 2 : 1;
  }
  return Math.ceil(units / 10);
}
export function cleanEmbeddingText(value) {
  if (typeof value !== 'string') throw Error('向量模型：输入必须是文字');
  return (value.toWellFormed?.() ?? value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, m => m.length === 2 ? m : '\uFFFD')).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
}

// Conservative token budget with whole code points; prefer paragraph, sentence and word boundaries near the end.
export function splitEmbeddingText(text, budget) {
  if (!text || estimateEmbeddingTokens(text) <= budget) return text ? [text] : [];
  const unitBudget = Math.max(1, Math.floor(Number(budget) || 0)) * 10;
  const parts = [];
  let start = 0, end = 0, units = 0, paragraph = 0, sentence = 0, word = 0;
  while (end < text.length) {
    const cp = text.codePointAt(end);
    const cost = codePointWeight(cp);
    if (cost + units > unitBudget && end > start) {
      const floor = start + Math.floor((end - start) / 2);
      const split = [paragraph, sentence, word].find(pos => pos > floor) || end;
      const part = text.slice(start, split).trim();
      if (part) parts.push(part);
      start = end = split;
      units = paragraph = sentence = word = 0;
      continue;
    }
    const char = String.fromCodePoint(cp);
    end += char.length;
    units += cost;
    if (char === '\n') paragraph = end;
    else if (/[。！？!?；;.]/.test(char)) sentence = end;
    else if (/\s/.test(char)) word = end;
  }
  const last = text.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}
