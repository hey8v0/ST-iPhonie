const limits = { maxTokens: 1024, maxBatch: 8, totalTokens: 4096, dimensions: 0 };
const profiles = {
  'api.openai.com': { maxTokens: 8191, maxBatch: 32, totalTokens: 24000 },
};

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
  const siliconQwen = /^(?:api\.siliconflow\.cn|api\.siliconflow\.com)$/.test(host) && /^Qwen\/Qwen3-Embedding-(?:0\.6B|4B|8B)$/.test(model);
  const known = siliconQwen ? { maxTokens: 32768, totalTokens: 32768 }
    : host === 'api.openai.com' && /^text-embedding-3-/.test(model) ? profiles[host] : {};
  return { ...limits, ...known, ...normalizeEmbedLimits(advertised), ...normalizeEmbedLimits(overrides) };
}

const encoder = new TextEncoder();
export const estimateEmbeddingTokens = text => encoder.encode(text).length;
export function cleanEmbeddingText(value) {
  if (typeof value !== 'string') throw Error('向量模型：输入必须是文字');
  return (value.toWellFormed?.() ?? value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, m => m.length === 2 ? m : '\uFFFD')).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
}

// UTF-8 bytes are a conservative budget for common byte-based tokenizers. Keep whole code points
// and prefer paragraph, sentence and word boundaries near the end of each budget window.
export function splitEmbeddingText(text, budget) {
  if (!text || estimateEmbeddingTokens(text) <= budget) return text ? [text] : [];
  const parts = [];
  let start = 0, end = 0, bytes = 0, paragraph = 0, sentence = 0, word = 0;
  while (end < text.length) {
    const cp = text.codePointAt(end);
    const cost = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    if (cost + bytes > budget && end > start) {
      const floor = start + Math.floor((end - start) / 2);
      const split = [paragraph, sentence, word].find(pos => pos > floor) || end;
      const part = text.slice(start, split).trim();
      if (part) parts.push(part);
      start = end = split;
      bytes = paragraph = sentence = word = 0;
      continue;
    }
    const char = String.fromCodePoint(cp);
    end += char.length;
    bytes += cost;
    if (char === '\n') paragraph = end;
    else if (/[。！？!?；;.]/.test(char)) sentence = end;
    else if (/\s/.test(char)) word = end;
  }
  const last = text.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}
