/**
 * Format-agnostic importer & smart splitter for external memory sources
 * (SillyTavern Worldbooks, other memory plugins' JSON/Markdown tables, plain text summaries).
 * Pure module with zero DOM or network dependencies.
 */

const MAX_SINGLE_CHARS = 60000;
const MIN_CHUNK_CHARS = 1200;
const MAX_CHUNK_CHARS = 12000;
const DEFAULT_CHUNK_CHARS = 3600;
const MAX_CHUNKS = 512;

const cleanText = v => String(v ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();

function clampChunkChars(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CHUNK_CHARS;
  return Math.max(MIN_CHUNK_CHARS, Math.min(MAX_CHUNK_CHARS, n));
}

function tryParseStructuredJson(raw) {
  const trimmed = cleanText(raw);
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
  let parsed;
  try { parsed = JSON.parse(trimmed); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;

  // 1. SillyTavern Worldbook JSON: { entries: { "0": { comment, key, content, disable } } } or { entries: [...] }
  if (parsed.entries && typeof parsed.entries === 'object') {
    const list = Array.isArray(parsed.entries) ? parsed.entries : Object.values(parsed.entries);
    const items = list
      .filter(e => e && typeof e === 'object' && e.disable !== true && e.disabled !== true && e.enabled !== false)
      .sort((a, b) => (Number(a.order ?? a.displayIndex ?? a.uid ?? 0) - Number(b.order ?? b.displayIndex ?? b.uid ?? 0)))
      .map((e, idx) => {
        const body = cleanText(e.content ?? e.text ?? e.summary ?? '');
        if (!body) return null;
        const keys = Array.isArray(e.key) ? e.key.filter(Boolean).slice(0, 3).join(' / ') : '';
        const heading = cleanText(e.comment || e.title || e.name || keys || `条目 ${idx + 1}`).slice(0, 60);
        return { heading, body };
      })
      .filter(Boolean);
    return { format: 'worldbook', formatLabel: '世界书 JSON', items };
  }

  // 2. Generic memory plugin exports: array of rows/summaries or object wrapping them
  const candidates = Array.isArray(parsed)
    ? parsed
    : (parsed.summaries || parsed.storySummaries || parsed.stageSummaries || parsed.memories || parsed.items || parsed.records || parsed.tables || null);

  if (Array.isArray(candidates) && candidates.length) {
    const items = [];
    for (let i = 0; i < candidates.length; i++) {
      const row = candidates[i];
      if (typeof row === 'string') {
        const body = cleanText(row);
        if (body) items.push({ heading: `片段 ${i + 1}`, body });
        continue;
      }
      if (!row || typeof row !== 'object') continue;
      // Table-style export: { name/title, headers/columns, rows/content: [[...]] }
      if (Array.isArray(row.rows || row.data) && (row.rows || row.data).some(Array.isArray)) {
        const tableRows = (row.rows || row.data).filter(Array.isArray);
        const header = Array.isArray(row.headers || row.columns) ? (row.headers || row.columns) : tableRows[0];
        const dataRows = Array.isArray(row.headers || row.columns) ? tableRows : tableRows.slice(1);
        const heading = cleanText(row.name || row.title || `表格 ${i + 1}`).slice(0, 60);
        const lines = [];
        if (header?.length) {
          lines.push('| ' + header.map(c => cleanText(c).replace(/\|/g, '/')).join(' | ') + ' |');
          lines.push('| ' + header.map(() => '---').join(' | ') + ' |');
        }
        for (const r of dataRows) {
          const cells = r.map(c => cleanText(c).replace(/\n+/g, ' ').replace(/\|/g, '/'));
          if (cells.some(Boolean)) lines.push('| ' + cells.join(' | ') + ' |');
        }
        const body = lines.join('\n').trim();
        if (body) items.push({ heading, body });
        continue;
      }
      const body = cleanText(row.content ?? row.text ?? row.summary ?? row.plain ?? row.body ?? row.value ?? '');
      if (body) {
        const heading = cleanText(row.title || row.name || row.comment || row.label || row.range || `片段 ${i + 1}`).slice(0, 60);
        items.push({ heading, body });
      }
    }
    if (items.length) return { format: 'json', formatLabel: '结构化 JSON 记忆', items };
  }

  return null;
}

/** Splits text into atomic blocks while keeping Markdown tables intact (never splits mid-row). */
function toAtomicBlocks(text) {
  const lines = text.split('\n');
  const blocks = [];
  let buf = [];
  let inTable = false;
  const flush = () => {
    const joined = buf.join('\n').trim();
    if (joined) blocks.push(joined);
    buf = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    const isTableLine = /^\|.*\|$/.test(trimmed) || (/^[^|]+\|[^|]+/.test(trimmed) && (inTable || /^\s*\|?\s*:?-{2,}/.test(trimmed)));
    const isHeading = /^#{1,4}\s+\S/.test(trimmed);
    const isRule = /^(?:---+|\*\*\*+|===+)\s*$/.test(trimmed);

    if (isRule) {
      flush();
      inTable = false;
      continue;
    }
    if (isHeading) {
      flush();
      inTable = false;
      buf.push(line);
      continue;
    }
    if (!trimmed) {
      flush();
      inTable = false;
      continue;
    }
    if (isTableLine) {
      if (!inTable && buf.length && !/^#{1,4}\s+/.test(buf[0].trim())) flush();
      inTable = true;
      buf.push(line);
      continue;
    }
    if (inTable) {
      flush();
      inTable = false;
    }
    buf.push(line);
  }
  flush();
  return blocks;
}


function splitPlain(line, limit) {
  const pieces = [];
  for (let i = 0; i < line.length;) {
    let end = Math.min(i + limit, line.length);
    if (end < line.length && /[\uD800-\uDBFF]/.test(line[end - 1])) end--;
    pieces.push(line.slice(i, end));
    i = end;
  }
  return pieces;
}

function splitOversizedBlock(block, maxChars) {
  if (block.length <= maxChars) return [block];
  const lines = block.split('\n');
  // Preserve leading Markdown table header (+ optional heading) across continuation chunks so every chunk stays self-contained.
  let tableHeader = '';
  let startIndex = 0;
  const hOffset = /^#{1,4}\s+\S/.test(lines[0]?.trim() || '') ? 1 : 0;
  if (
    lines.length > hOffset + 2
    && /^\s*\|.+\|\s*$/.test(lines[hOffset])
    && /^\s*\|[\s:|-]+\|\s*$/.test(lines[hOffset + 1])
  ) {
    tableHeader = lines.slice(0, hOffset + 2).join('\n');
    startIndex = hOffset + 2;
  }
  if (tableHeader.length + 8 > maxChars) return splitPlain(block, maxChars);
  const parts = [];
  let cur = tableHeader;
  for (let idx = startIndex; idx < lines.length; idx++) {
    const line = lines[idx];
    const room = maxChars - (tableHeader ? tableHeader.length + 1 : 0);
    if (line.length > room) {
      if (cur.trim() && cur !== tableHeader) parts.push(cur.trim());
      cur = tableHeader;
      // Repeat the header and the row key when a single cell spans multiple chunks.
      const key = tableHeader && line.match(/^\s*\|[^|]*\|/)?.[0];
      const prefix = key && key.length + 4 < room ? key : '';
      const suffix = prefix ? ' |' : '';
      const body = prefix ? line.slice(prefix.length).replace(/\|\s*$/, '') : line;
      for (const part of splitPlain(body, room - prefix.length - suffix.length)) {
        const row = prefix + part + suffix;
        parts.push(tableHeader ? tableHeader + '\n' + row : row);
      }
      continue;
    }
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length > maxChars && cur.trim() && cur !== tableHeader) {
      parts.push(cur.trim());
      cur = tableHeader ? `${tableHeader}\n${line}` : line;
    } else {
      cur = next;
    }
  }
  if (cur.trim() && (!parts.length || cur !== tableHeader)) parts.push(cur.trim());
  return parts;
}

function extractHeadingFromBlock(block) {
  const firstLine = block.split('\n')[0]?.trim() || '';
  const m = firstLine.match(/^#{1,4}\s+(.+)$/);
  return m ? m[1].trim().slice(0, 48) : '';
}

function detectPlainFormat(text) {
  const hasMdTable = /(?:^|\n)\s*\|.+\|\s*\n\s*\|[\s:|-]+\|/m.test(text);
  if (hasMdTable) return { format: 'table', formatLabel: 'Markdown 表格 / 文本' };
  if (/(?:^|\n)#{1,4}\s+\S/m.test(text)) return { format: 'markdown', formatLabel: 'Markdown 文本' };
  return { format: 'text', formatLabel: '纯文本总结' };
}

/**
 * Parses and splits external memory input into ready-to-save chunks.
 */
export function parseExternalMemoryInput(rawText, { title = '', splitMode = 'auto', maxChunkChars = DEFAULT_CHUNK_CHARS } = {}) {
  const text = cleanText(rawText);
  if (!text) return { format: 'empty', formatLabel: '空内容', chunks: [], totalChars: 0 };

  const baseTitle = cleanText(title).slice(0, 48) || '外部导入记忆';
  const limit = clampChunkChars(maxChunkChars);

  const structured = tryParseStructuredJson(text);
  const rejected = error => ({ format: structured?.format || 'text', formatLabel: structured?.formatLabel || '文本', error, chunks: [], totalChars: 0 });
  if (structured && !structured.items.length) return rejected('世界书没有可导入的启用条目，请检查开关和内容。');

  if (splitMode === 'single') {
    const body = structured
      ? structured.items.map(it => `### ${it.heading}\n${it.body}`).join('\n\n')
      : text;
    if (body.length > MAX_SINGLE_CHARS) return rejected('单条记忆超过 6 万字，请改用自动切分。');
    return {
      format: structured?.format || detectPlainFormat(text).format,
      formatLabel: structured?.formatLabel || detectPlainFormat(text).formatLabel,
      truncated: false,
      chunks: [{ title: baseTitle, content: body, chars: body.length }],
      totalChars: body.length,
    };
  }

  // Auto-split mode
  const chunks = [];
  if (structured) {
    let curLines = [];
    let curHeadings = [];
    let curLen = 0;
    const flushStructured = () => {
      if (!curLines.length) return;
      const body = curLines.join('\n\n').trim();
      const chunkTitle = curHeadings.length === 1
        ? `${baseTitle} · ${curHeadings[0]}`.slice(0, 56)
        : baseTitle;
      chunks.push({ title: chunkTitle, content: body, chars: body.length });
      curLines = [];
      curHeadings = [];
      curLen = 0;
    };
    for (const item of structured.items) {
      const entryText = `### ${item.heading}\n${item.body}`;
      if (entryText.length > limit) {
        flushStructured();
        for (const piece of splitOversizedBlock(entryText, limit)) {
          chunks.push({ title: `${baseTitle} · ${item.heading}`.slice(0, 56), content: piece, chars: piece.length });
        }
        continue;
      }
      if (curLen > 0 && curLen + entryText.length + 2 > limit) {
        flushStructured();
      }
      curLines.push(entryText);
      curHeadings.push(item.heading);
      curLen += entryText.length + 2;
    }
    flushStructured();
  } else {
    const blocks = toAtomicBlocks(text).flatMap(b => splitOversizedBlock(b, limit));
    let cur = [];
    let curLen = 0;
    const flushPlain = () => {
      if (!cur.length) return;
      const body = cur.join('\n\n').trim();
      const h = extractHeadingFromBlock(cur[0]);
      chunks.push({ title: h ? `${baseTitle} · ${h}`.slice(0, 56) : baseTitle, content: body, chars: body.length });
      cur = [];
      curLen = 0;
    };
    for (const block of blocks) {
      const startsHeading = /^#{1,4}\s+\S/.test(block);
      if (curLen > 0 && (curLen + block.length + 2 > limit || (startsHeading && curLen >= limit * 0.45))) {
        flushPlain();
      }
      cur.push(block);
      curLen += block.length + 2;
    }
    flushPlain();
  }

  if (chunks.length > MAX_CHUNKS) return rejected('导入内容过多，请分成几个文件再导入。');

  if (chunks.length > 1) {
    chunks.forEach((c, idx) => {
      if (c.title === baseTitle) c.title = `${baseTitle}（${idx + 1}/${chunks.length}）`;
    });
  }

  const fmt = structured || detectPlainFormat(text);
  const totalChars = chunks.reduce((sum, c) => sum + c.chars, 0);
  return { format: fmt.format, formatLabel: fmt.formatLabel, truncated: false, chunks, totalChars };
}

/**
 * Evenly distributes an array of covered floor IDs across N imported chunks
 * so every floor is covered once (no N× duplication) in chronological order.
 */
export function distributeFloorIds(rangeIds, chunkCount) {
  const count = Math.max(1, Number(chunkCount) || 1);
  const clean = [...new Set((Array.isArray(rangeIds) ? rangeIds : []).map(Number).filter(n => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b);
  if (!clean.length) return Array.from({ length: count }, () => []);
  if (count === 1) return [clean];
  const slices = [];
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * clean.length) / count);
    const to = Math.floor(((i + 1) * clean.length) / count);
    slices.push(clean.slice(from, to));
  }
  return slices;
}

export const EXTERNAL_MEMORY_LIMITS = Object.freeze({
  MAX_SINGLE_CHARS,
  MIN_CHUNK_CHARS,
  MAX_CHUNK_CHARS,
  DEFAULT_CHUNK_CHARS,
  MAX_CHUNKS,
});
