// Shared webpage cards and character web-search settings (Browser × Chat).
const clip = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

const SENSITIVE_PARAMS = /^(?:access[-_]?token|refresh[-_]?token|id[-_]?token|token|api[-_]?key|apikey|key|session(?:id)?|sid|password|passwd|auth|credential|signature|sig|code|state|authorization|x-amz-.+)$/i;

const PRIVATE_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])(?:\.\d{1,3}){2}|\[.*\])$/i;
const INTERNAL_SUFFIX = /\.(?:local|localhost|internal|lan|home|arpa)$/i;

/** Validates an ordinary HTTP/HTTPS web URL. When publicOnly is true, rejects loopback, private IPs and non-standard ports. */
export function publicWebUrl(value, {publicOnly = false} = {}) {
  try {
    const url = new URL(clip(value, 2048));
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (!host) return null;
    if (publicOnly) {
      if (url.port !== '') return null;
      if (PRIVATE_HOST.test(host) || INTERNAL_SUFFIX.test(host) || !host.includes('.')) return null;
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;
    }
    return url;
  } catch {
    return null;
  }
}

/** Strips OAuth/session/API tokens from query strings and URL fragments while keeping normal anchors and article params. */
export function sanitizeShareUrl(value) {
  const url = publicWebUrl(value);
  if (!url) return '';
  for (const name of [...url.searchParams.keys()]) {
    if (SENSITIVE_PARAMS.test(name)) url.searchParams.delete(name);
  }
  if (url.hash.includes('=')) {
    const hashParams = new URLSearchParams(url.hash.slice(1));
    if ([...hashParams.keys()].some(name => SENSITIVE_PARAMS.test(name))) url.hash = '';
  }
  return url.href;
}

export function normalizeWebPage(value = {}) {
  if (!value || typeof value !== 'object') return null;
  const cleanUrl = sanitizeShareUrl(value.url);
  if (!cleanUrl) return null;
  const url = new URL(cleanUrl);
  const mediaKind = ['video', 'article', 'page'].includes(value.mediaKind) ? value.mediaKind : '';
  return {
    url: url.href,
    title: clip(value.title, 160) || url.hostname,
    site: clip(value.site, 80) || url.hostname.replace(/^www\./i, ''),
    author: clip(value.author, 80),
    duration: clip(value.duration, 40),
    timepoint: clip(value.timepoint, 40),
    summary: clip(value.summary, 500),
    text: clip(value.text, 2200),
    selection: clip(value.selection, 800),
    captions: clip(value.captions, 1400),
    note: clip(value.note, 400),
    coverUrl: publicWebUrl(value.coverUrl, {publicOnly: true})?.href || '',
    coverId: clip(value.coverId, 512),
    screenshotId: clip(value.screenshotId, 512),
    ...(mediaKind ? {mediaKind} : {}),
    source: value.source === 'search' ? 'search' : 'user',
  };
}

/** Structured, prompt-injection-guarded representation of a shared webpage for chat prompts. */
export function pageContext(page, seenScreenshot) {
  if (!page) return '';
  const payload = {
    type: page.mediaKind === 'video' ? '视频页面（仅包含已提取的标题/简介/字幕或单帧画面，未观看完整视频流）' : '网页分享卡片',
    url: page.url,
    site: page.site,
    title: page.title,
  };
  if (page.author) payload.author = page.author;
  if (page.duration) payload.duration = page.duration;
  if (page.timepoint) payload.currentTime = page.timepoint;
  if (page.summary) payload.summary = page.summary;
  if (page.selection) payload.selectedQuote = page.selection;
  if (page.text) payload.extractedExcerpt = page.text;
  if (page.captions) payload.captionsExcerpt = page.captions;
  if (seenScreenshot) payload.screenshot = '附图' + seenScreenshot;
  if (page.note) payload.senderNote = page.note;
  return JSON.stringify(payload);
}

export const WEB_SEARCH_MODES = Object.freeze(['off', 'demand', 'auto']);
export const WEB_SEARCH_PROVIDERS = Object.freeze(['auto', 'tavily', 'serper', 'zai', 'brave']);
export const WEB_SEARCH_JUDGE_MODES = Object.freeze(['inline', 'preset']);

export function defaultWebSearch() {
  return {mode: 'off', provider: 'auto', judgeMode: 'inline', judgePresetId: '', disabledThreads: []};
}

export function normalizeWebSearch(value) {
  if (value === true) return {mode: 'demand', provider: 'auto', judgeMode: 'inline', judgePresetId: '', disabledThreads: []};
  if (!value || typeof value !== 'object') return defaultWebSearch();
  const mode = WEB_SEARCH_MODES.includes(value.mode) ? value.mode : 'off';
  const provider = WEB_SEARCH_PROVIDERS.includes(value.provider) ? value.provider : 'auto';
  const judgeMode = WEB_SEARCH_JUDGE_MODES.includes(value.judgeMode) ? value.judgeMode : 'inline';
  const judgePresetId = clip(value.judgePresetId, 80);
  const disabledThreads = [...new Set((Array.isArray(value.disabledThreads) ? value.disabledThreads : [])
    .map(id => clip(id, 120)).filter(Boolean))].slice(0, 200);
  return {mode, provider, judgeMode, judgePresetId, disabledThreads};
}

/**
 * Parses an inline `[联网搜索] query` directive emitted by the model on Pass 1.
 * Allows optional speaker prefix (`名字：[联网搜索] query`) and Chinese/ASCII brackets.
 */
export function parseInlineSearchRequest(raw) {
  const lines = String(raw ?? '').split(/\r?\n/);
  const re = /^(?:[^\r\n:：]{1,32}[:：]\s*)?(?:\[联网搜索\]|【联网搜索】)\s*(.*)$/;
  let query = '';
  const kept = [];
  let hasOtherContent = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) { kept.push(line); continue; }
    const m = re.exec(trimmed);
    if (m) {
      if (!query) query = cleanSearchQuery(m[1] || '');
      continue;
    }
    hasOtherContent = true;
    kept.push(line);
  }
  return {
    query,
    hasOtherContent,
    strippedText: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
  };
}

/** Conservative local fast-skip for `preset` + `demand` mode on short pure social replies. */
export function isTrivialNoSearchMessage(text) {
  const s = String(text ?? '').trim();
  if (!s) return true;
  if (s.length > 14) return false;
  if (/[?？]/.test(s)) return false;
  if (/(怎么|什么|为什么|为何|哪|多少|谁|几|查|搜|推荐|攻略|天气|新闻|百科|最新|价格|时间|官网|意思|是不是|有没有|能否|可以吗|真的吗)/.test(s)) return false;
  return true;
}

export function threadWebSearchMode(chatSettings, threadId) {
  const ws = normalizeWebSearch(chatSettings?.webSearch);
  if (ws.mode === 'off') return 'off';
  if (threadId && ws.disabledThreads.includes(threadId)) return 'off';
  return ws.mode;
}

/** Sanitizes a model-proposed search query; rejects queries containing URLs, emails, long tokens or phone numbers. */
export function cleanSearchQuery(value) {
  const query = clip(value, 120).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!query) return '';
  if (/https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:api[_ -]?key|bearer|password|token|secret)\b|[a-z\d_-]{36,}|\b\d{8,}\b/i.test(query)) return '';
  return query;
}

/** Parses a strict JSON object from model output (tolerating optional markdown code fences). */
export function parseSearchDecision(raw) {
  const trimmed = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf('{'), end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const data = JSON.parse(trimmed.slice(start, end + 1));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/** Normalizes and filters candidate search results so only genuine public URLs survive. */
export function normalizeSearchResults(items, limit = 6) {
  const out = [], seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const target = publicWebUrl(item?.url, {publicOnly: true});
    if (!target) continue;
    const clean = sanitizeShareUrl(target.href);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    const page = normalizeWebPage({
      url: clean,
      title: item.title || target.hostname,
      site: item.site || target.hostname.replace(/^www\./i, ''),
      summary: item.summary || item.description || item.snippet || '',
      source: 'search',
    });
    if (!page) continue;
    out.push({...page, index: out.length + 1});
    if (out.length >= limit) break;
  }
  return out;
}

/** Formats a compact, non-intrusive record of a completed search run stored on a reply message. */
export function normalizeSearchTrace(trace) {
  if (!trace || typeof trace !== 'object') return null;
  const queries = (Array.isArray(trace.queries) ? trace.queries : [])
    .map(q => clip(q, 120)).filter(Boolean).slice(0, 3);
  const pages = (Array.isArray(trace.pages) ? trace.pages : []).map(p => {
    const url = publicWebUrl(p?.url, {publicOnly: true});
    if (!url) return null;
    return {
      url: sanitizeShareUrl(url.href),
      title: clip(p.title, 140) || url.hostname,
      site: clip(p.site, 80) || url.hostname.replace(/^www\./i, ''),
      status: ['read', 'listed', 'failed'].includes(p.status) ? p.status : 'listed',
    };
  }).filter(Boolean).slice(0, 6);
  const state = ['done', 'partial', 'empty', 'limited', 'failed', 'cancelled'].includes(trace.state) ? trace.state : 'done';
  if (!queries.length && !pages.length && state === 'done') return null;
  return {
    state,
    queries,
    pages,
    readCount: Math.max(0, Math.min(6, Math.round(Number(trace.readCount) || pages.filter(p => p.status === 'read').length))),
    error: clip(trace.error, 160),
  };
}
