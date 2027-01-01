// Built-in magazine-style display beautifier for <bakemono> story / stage / epic summaries.
// Runs non-destructively on rendered host .mes_text DOM: hides the original <bakemono> (or matching <details>)
// and mounts a sibling <details class="sttts-ps-notes" data-sttts-owned="summary-card"> using one shared CSS block
// in style.css. Automatically yields if a user-installed regex (.ps-notes / .custom-ps-notes) already rendered it.
// Strictly avoids JS regex lookbehinds and raw innerHTML injection.

const KIND_SPECS = [
  {
    kind: 'story',
    badgeZh: '剧情摘要',
    badgeEn: 'PLOT NOTES',
    unitLabel: 'CH',
    stampEn: 'STORY ARCHIVE',
    ariaLabel: '剧情摘要分类',
    headerRe: /【\s*[☆★]\s*『(?:\s*第\s*([^』\n：:<>]{1,32}?)\s*(?:章|楼|话|节|回)\s*[：:]\s*)?([^』<\n]+?)』\s*★\s*([^★<☆\n]*?)★\s*([^☆<\n]*?)☆\s*】/,
    sections: [
      {index: '01', tab: '场记', mark: '01 · SCENE RECORD', heading: '场记打板', aliases: ['场记打板'], style: ''},
      {index: '02', tab: '收音', mark: '02 · VOICE LOG', heading: '高光收音', aliases: ['高光收音'], style: ''},
      {index: '03', tab: '连戏', mark: '03 · CONTINUITY', heading: '连戏记录', aliases: ['连戏记录'], style: ''},
      {index: '04', tab: '监视', mark: '04 · WORLD WATCH', heading: '副镜监视器', aliases: ['副镜监视器'], style: ''},
      {index: '05', tab: '暗线', mark: '05 · HIDDEN THREAD', heading: '剧本暗线', aliases: ['剧本暗线'], style: 'thread'},
      {index: '06', tab: '墙外', mark: '06 · OUTSIDE FRAME', heading: '第四面墙', aliases: ['第四面墙'], style: 'aside'},
    ],
  },
  {
    kind: 'stage',
    badgeZh: '阶段总结',
    badgeEn: 'STAGE ARCHIVE',
    unitLabel: 'VOL',
    stampEn: 'ARC SUMMARY',
    ariaLabel: '阶段总结分类',
    headerRe: /【\s*(?:👑|[☆★])\s*『(?:\s*第\s*([^』\n：:<>]{1,32}?)\s*(?:卷|阶段|季|辑)\s*[：:]\s*)?([^』<\n]+?)』\s*★\s*([^★<☆\n]*?)★\s*([^☆<\n]*?)☆\s*】/,
    sections: [
      {index: '01', tab: '长焦', mark: '01 · LONG SHOT', heading: '剧情长焦', aliases: ['剧情长焦'], style: ''},
      {index: '02', tab: '进化', mark: '02 · CHARACTER ARC', heading: '角色进化录', aliases: ['角色进化录'], style: ''},
      {index: '03', tab: '连戏', mark: '03 · CONTINUITY', heading: '连戏记录', aliases: ['连戏记录'], style: ''},
      {index: '04', tab: '金句', mark: '04 · HIGHLIGHTS', heading: '金句名人堂', aliases: ['金句名人堂'], style: ''},
      {index: '05', tab: '谜题', mark: '05 · OPEN THREADS', heading: '未解之谜', aliases: ['未解之谜'], style: 'thread'},
      {index: '06', tab: '墙外', mark: '06 · OUTSIDE FRAME', heading: '第四面墙·终极笔记', aliases: ['第四面墙·终极笔记', '第四面墙 · 终极笔记', '第四面墙'], style: 'aside'},
    ],
  },
  {
    kind: 'epic',
    badgeZh: '长期总览',
    badgeEn: 'LONG-TERM ARCHIVE',
    unitLabel: 'EPIC',
    stampEn: 'CHRONICLE',
    ariaLabel: '长期总览分类',
    headerRe: /【\s*(?:🪐|[☆★])\s*『(?:\s*(?:长期总览|多次总结)\s*[：:]\s*)?([^』<\n]+?)』\s*★\s*([^★<☆\n]*?)★\s*([^☆<\n]*?)☆\s*】/,
    sections: [
      {index: '01', tab: '时间线', mark: '01 · TIMELINE', heading: '时间线总览', aliases: ['时间线总览'], style: ''},
      {index: '02', tab: '锚点', mark: '02 · KEY ANCHORS', heading: '关键锚点', aliases: ['关键锚点'], style: ''},
      {index: '03', tab: '角色', mark: '03 · CHARACTER STATE', heading: '角色状态', aliases: ['角色状态'], style: ''},
      {index: '04', tab: '未解', mark: '04 · UNRESOLVED', heading: '未解事项', aliases: ['未解事项'], style: 'thread'},
      {index: '05', tab: '长期', mark: '05 · LONG-TERM NOTES', heading: '第四面墙·长期笔记', aliases: ['第四面墙·长期笔记', '第四面墙 · 长期笔记', '第四面墙'], style: 'aside'},
    ],
  },
];

const SUMMARY_HINT_RE = /(?:剧情摘要|剧集终了|多次总结|长期总览)/;
const SECTION_LINE_RE = /^\s*(?:\*\*|__)?(?:[➤▶➣▸▹•·]\uFE0F?\s*)?(?:[\u2600-\u27BF\uFE0E\uFE0F\u200D]|[\uD83C-\uDBFF][\uDC00-\uDFFF])*\s*【\s*([^】\n]{2,24}?)\s*】(?:\*\*|__)?\s*(.*)$/;
const SKIP_NODE_TAGS = new Set(['SUMMARY', 'SCRIPT', 'STYLE', 'IFRAME', 'NOSCRIPT', 'TEMPLATE']);
const BLOCK_NODE_TAGS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'PRE']);

function normalizeHeadingKey(text) {
  return String(text || '').replace(/\s+/g, '').trim();
}

function hashText(text) {
  let h = 2166136261;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36) + ':' + s.length;
}

/** Walks a rendered <details> element (skipping <summary> and active script/style nodes) into clean structured lines. */
export function extractSummaryBodyText(detailsEl) {
  if (!detailsEl) return '';
  const chunks = [];
  const pushNewline = () => {
    const last = chunks[chunks.length - 1];
    if (last && !last.endsWith('\n')) chunks.push('\n');
  };
  const walk = node => {
    if (!node) return;
    if (node.nodeType === 3) {
      const value = String(node.nodeValue || '').replace(/\r\n?/g, '\n');
      if (value) chunks.push(value);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = String(node.tagName || '').toUpperCase();
    if (SKIP_NODE_TAGS.has(tag)) return;
    if (tag === 'BR') {
      chunks.push('\n');
      return;
    }
    if (tag === 'BLOCKQUOTE') {
      pushNewline();
      const inner = extractSummaryBodyText(node);
      for (const line of inner.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        chunks.push((/^>\s*/.test(trimmed) ? trimmed : '> ' + trimmed) + '\n');
      }
      pushNewline();
      return;
    }
    if (tag === 'UL' || tag === 'OL') {
      pushNewline();
      let idx = 1;
      for (const child of node.children || []) {
        if (String(child.tagName || '').toUpperCase() !== 'LI') {
          walk(child);
          continue;
        }
        const itemText = extractSummaryBodyText(child).replace(/\n+/g, ' ').trim();
        if (itemText) {
          const prefix = tag === 'OL' ? `${idx}. ` : '- ';
          chunks.push(prefix + itemText + '\n');
          idx++;
        }
      }
      pushNewline();
      return;
    }
    const isBlock = BLOCK_NODE_TAGS.has(tag);
    if (isBlock) pushNewline();
    for (const child of node.childNodes || []) walk(child);
    if (isBlock) pushNewline();
  };
  for (const child of detailsEl.childNodes || []) walk(child);
  return chunks.join('').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** Parses raw <bakemono> summary text into a structured magazine card model, or null if it does not match. */
export function parseBakemonoSummary(rawText) {
  const source = String(rawText || '').replace(/\r\n?/g, '\n').trim();
  if (!source) return null;

  let matchedSpec = null;
  let headerMatch = null;
  for (const spec of KIND_SPECS) {
    const m = spec.headerRe.exec(source);
    if (m) {
      matchedSpec = spec;
      headerMatch = m;
      break;
    }
  }
  if (!matchedSpec || !headerMatch) return null;

  const isEpic = matchedSpec.kind === 'epic';
  const unitNum = isEpic ? '' : String(headerMatch[1] || '').trim();
  const title = String(isEpic ? headerMatch[1] : headerMatch[2] || '').trim();
  const meta1 = String(isEpic ? headerMatch[2] : headerMatch[3] || '').trim();
  const meta2 = String(isEpic ? headerMatch[3] : headerMatch[4] || '').trim();
  if (!title) return null;

  const afterHeader = source.slice(headerMatch.index + headerMatch[0].length);
  const aliasMap = new Map();
  for (const def of matchedSpec.sections) {
    for (const alias of def.aliases) aliasMap.set(normalizeHeadingKey(alias), def);
  }

  const buffers = new Map();
  let activeDef = null;
  for (const rawLine of afterHeader.split('\n')) {
    const secMatch = SECTION_LINE_RE.exec(rawLine);
    if (secMatch) {
      const def = aliasMap.get(normalizeHeadingKey(secMatch[1]));
      if (def) {
        activeDef = def;
        if (!buffers.has(def.index)) buffers.set(def.index, []);
        const inlineRest = String(secMatch[2] || '').trim();
        if (inlineRest) buffers.get(def.index).push(inlineRest);
        continue;
      }
    }
    if (activeDef) buffers.get(activeDef.index).push(rawLine);
  }

  const sections = [];
  for (const def of matchedSpec.sections) {
    const lines = buffers.get(def.index);
    if (!lines) continue;
    const content = lines.join('\n').trim();
    if (!content) continue;
    sections.push({
      index: def.index,
      tab: def.tab,
      mark: def.mark,
      heading: def.heading,
      style: def.style,
      content,
    });
  }
  if (!sections.length) return null;

  return {
    kind: matchedSpec.kind,
    badgeZh: matchedSpec.badgeZh,
    badgeEn: matchedSpec.badgeEn,
    unitLabel: matchedSpec.unitLabel,
    unitNum,
    stampEn: matchedSpec.stampEn,
    ariaLabel: matchedSpec.ariaLabel,
    title,
    meta1,
    meta2,
    sections,
  };
}

/** Appends inline text safely via DOM nodes, formatting **bold** and *italic* without innerHTML. */
function appendFormattedInline(doc, parent, text) {
  const s = String(text || '');
  const tokenRe = /\*\*([^*\n]+?)\*\*|\*([^*\n]+?)\*/g;
  let last = 0;
  let m;
  while ((m = tokenRe.exec(s)) !== null) {
    if (m.index > last) parent.append(doc.createTextNode(s.slice(last, m.index)));
    const el = doc.createElement(m[1] !== undefined ? 'strong' : 'em');
    el.textContent = m[1] !== undefined ? m[1] : m[2];
    parent.append(el);
    last = m.index + m[0].length;
  }
  if (last < s.length) parent.append(doc.createTextNode(s.slice(last)));
}

/** Renders clean structured lines into semantic DOM (<p>, <blockquote>, <ul>, <ol>) using textContent only. */
function renderSectionContent(doc, container, text) {
  const lines = String(text || '').split('\n');
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }

    if (/^>\s*/.test(trimmed)) {
      const bq = doc.createElement('blockquote');
      while (i < lines.length && /^>\s*/.test(lines[i].trim())) {
        const qLine = lines[i].trim().replace(/^>\s*/, '').trim();
        if (qLine) {
          const p = doc.createElement('p');
          appendFormattedInline(doc, p, qLine);
          bq.append(p);
        }
        i++;
      }
      if (bq.childNodes.length) container.append(bq);
      continue;
    }

    if (/^[-*•·]\s+/.test(trimmed)) {
      const ul = doc.createElement('ul');
      while (i < lines.length && /^[-*•·]\s+/.test(lines[i].trim())) {
        const li = doc.createElement('li');
        appendFormattedInline(doc, li, lines[i].trim().replace(/^[-*•·]\s+/, ''));
        ul.append(li);
        i++;
      }
      if (ul.childNodes.length) container.append(ul);
      continue;
    }

    if (/^\d+[.、]\s+/.test(trimmed)) {
      const ol = doc.createElement('ol');
      while (i < lines.length && /^\d+[.、]\s+/.test(lines[i].trim())) {
        const li = doc.createElement('li');
        appendFormattedInline(doc, li, lines[i].trim().replace(/^\d+[.、]\s+/, ''));
        ol.append(li);
        i++;
      }
      if (ol.childNodes.length) container.append(ol);
      continue;
    }

    const p = doc.createElement('p');
    appendFormattedInline(doc, p, trimmed);
    container.append(p);
    i++;
  }
}

/** Switches the active tab inside a rendered magazine summary card. */
export function selectSummaryCardTab(card, tabIndex) {
  if (!card) return false;
  const tabs = [...card.querySelectorAll('[data-sttts-summary-tab]')];
  const panels = [...card.querySelectorAll('[data-sttts-summary-panel]')];
  if (!tabs.length || tabIndex < 0 || tabIndex >= tabs.length) return false;
  for (let i = 0; i < tabs.length; i++) {
    const active = i === tabIndex;
    tabs[i].setAttribute('aria-selected', active ? 'true' : 'false');
    tabs[i].tabIndex = active ? 0 : -1;
    tabs[i].classList.toggle('is-active', active);
  }
  for (let i = 0; i < panels.length; i++) {
    const active = i === tabIndex;
    panels[i].hidden = !active;
    panels[i].classList.toggle('is-active', active);
  }
  return true;
}

/** Builds the accessible magazine summary <details> card element from a parsed summary model. */
export function buildSummaryCardElement(doc, parsed, key = '') {
  const details = doc.createElement('details');
  details.className = 'sttts-ps-notes';
  details.dataset.stttsOwned = 'summary-card';
  details.dataset.stttsSummaryKind = parsed.kind;
  if (key) details.dataset.stttsSummaryKey = key;

  const summary = doc.createElement('summary');
  summary.className = 'sttts-ps-toggle';

  const label = doc.createElement('span');
  label.className = 'sttts-ps-toggle-label';
  const zh = doc.createElement('span');
  zh.textContent = parsed.badgeZh;
  const sep = doc.createElement('span');
  sep.className = 'sttts-ps-sep';
  sep.textContent = '·';
  const en = doc.createElement('span');
  en.textContent = parsed.badgeEn;
  label.append(zh, sep, en);

  const state = doc.createElement('span');
  state.className = 'sttts-ps-toggle-state';
  summary.append(label, state);

  const corner = doc.createElement('div');
  corner.className = 'sttts-ps-corner';
  corner.setAttribute('aria-hidden', 'true');

  const sheet = doc.createElement('div');
  sheet.className = 'sttts-ps-sheet';

  const header = doc.createElement('header');
  header.className = 'sttts-ps-header';

  const head = doc.createElement('div');
  head.className = 'sttts-ps-head';

  const chapter = doc.createElement('div');
  chapter.className = 'sttts-ps-chapter';
  if (!parsed.unitNum && parsed.kind !== 'epic') chapter.classList.add('is-empty');
  const unitSpan = doc.createElement('span');
  unitSpan.textContent = parsed.unitLabel;
  chapter.append(unitSpan);
  if (parsed.unitNum) {
    const cSep = doc.createElement('span');
    cSep.className = 'sttts-ps-sep';
    cSep.textContent = '·';
    const numSpan = doc.createElement('span');
    numSpan.className = 'sttts-ps-chapter-num';
    numSpan.textContent = parsed.unitNum;
    chapter.append(cSep, numSpan);
  }

  const archive = doc.createElement('div');
  archive.className = 'sttts-ps-archive';
  archive.textContent = parsed.stampEn;
  head.append(chapter, archive);

  const titleWrap = doc.createElement('div');
  titleWrap.className = 'sttts-ps-title-wrap';
  const h2 = doc.createElement('h2');
  h2.className = 'sttts-ps-title';
  h2.textContent = parsed.title;
  titleWrap.append(h2);

  if (parsed.meta1 || parsed.meta2) {
    const meta = doc.createElement('div');
    meta.className = 'sttts-ps-meta';
    if (parsed.meta1) {
      const tDiv = doc.createElement('div');
      tDiv.className = 'sttts-ps-time';
      tDiv.textContent = parsed.meta1;
      meta.append(tDiv);
    }
    if (parsed.meta2) {
      const cDiv = doc.createElement('div');
      cDiv.className = 'sttts-ps-context';
      cDiv.textContent = parsed.meta2;
      meta.append(cDiv);
    }
    titleWrap.append(meta);
  }
  header.append(head, titleWrap);

  const rule = doc.createElement('div');
  rule.className = 'sttts-ps-rule';

  const tabsWrap = doc.createElement('div');
  tabsWrap.className = 'sttts-ps-tabs';

  const nav = doc.createElement('div');
  nav.className = 'sttts-ps-tab-nav';
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-label', parsed.ariaLabel);

  const content = doc.createElement('div');
  content.className = 'sttts-ps-content';

  parsed.sections.forEach((sec, idx) => {
    const tabBtn = doc.createElement('button');
    tabBtn.type = 'button';
    tabBtn.className = 'sttts-ps-tab' + (idx === 0 ? ' is-active' : '');
    tabBtn.setAttribute('role', 'tab');
    tabBtn.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');
    tabBtn.tabIndex = idx === 0 ? 0 : -1;
    tabBtn.dataset.stttsSummaryTab = String(idx);
    const idxSpan = doc.createElement('span');
    idxSpan.className = 'sttts-ps-tab-index';
    idxSpan.textContent = sec.index;
    tabBtn.append(idxSpan, doc.createTextNode(sec.tab));
    nav.append(tabBtn);

    const panel = doc.createElement('div');
    panel.className = 'sttts-ps-panel' + (idx === 0 ? ' is-active' : '');
    panel.setAttribute('role', 'tabpanel');
    panel.dataset.stttsSummaryPanel = String(idx);
    if (idx !== 0) panel.hidden = true;

    const mark = doc.createElement('div');
    mark.className = 'sttts-ps-panel-mark';
    mark.textContent = sec.mark;

    const body = doc.createElement('div');
    body.className = 'sttts-ps-text' + (sec.style === 'thread' ? ' sttts-ps-thread' : sec.style === 'aside' ? ' sttts-ps-aside' : '');
    renderSectionContent(doc, body, sec.content);

    panel.append(mark, body);
    content.append(panel);
  });

  tabsWrap.append(nav, content);
  sheet.append(header, rule, tabsWrap);
  details.append(summary, corner, sheet);
  return details;
}

/** Handles capture-phase click on magazine summary card tabs. Returns true when consumed. */
export function handleSummaryCardClick(event) {
  const tab = event?.target?.closest?.('[data-sttts-summary-tab]');
  if (!tab) return false;
  const card = tab.closest('[data-sttts-owned="summary-card"]');
  if (!card) return false;
  const idx = Number(tab.dataset.stttsSummaryTab);
  if (!Number.isInteger(idx)) return false;
  event.preventDefault();
  selectSummaryCardTab(card, idx);
  return true;
}

/** Handles Left/Right/Home/End keyboard navigation when focus is on a magazine summary card tab. */
export function handleSummaryCardKeydown(event) {
  const key = event?.key;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return false;
  const tab = event?.target?.closest?.('[data-sttts-summary-tab]');
  if (!tab) return false;
  const card = tab.closest('[data-sttts-owned="summary-card"]');
  if (!card) return false;
  const tabs = [...card.querySelectorAll('[data-sttts-summary-tab]')];
  if (tabs.length <= 1) return false;
  const cur = tabs.indexOf(tab);
  if (cur < 0) return false;
  const next = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1 : (cur + (key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  selectSummaryCardTab(card, next);
  tabs[next]?.focus?.();
  return true;
}

/** Removes all built-in summary cards under root and restores original hidden <bakemono>/<details> nodes losslessly. */
export function clearSummaryCards(root) {
  if (!root?.querySelectorAll) return;
  for (const card of root.querySelectorAll('[data-sttts-owned="summary-card"]')) card.remove();
  for (const src of root.querySelectorAll('[data-sttts-summary-src]')) {
    src.removeAttribute('data-sttts-summary-src');
    src.hidden = false;
  }
}

function findSummaryCandidates(box) {
  const candidates = [];
  const seenDetails = new Set();
  for (const bakemono of box.querySelectorAll('bakemono')) {
    if (bakemono.closest('pre,code,textarea,.ps-notes,.custom-ps-notes,[data-sttts-owned="summary-card"]')) continue;
    const details = bakemono.querySelector('details');
    if (details) {
      seenDetails.add(details);
      candidates.push({sourceEl: bakemono, detailsEl: details});
    }
  }
  for (const details of box.querySelectorAll('details')) {
    if (seenDetails.has(details)) continue;
    if (details.closest('pre,code,textarea,.ps-notes,.custom-ps-notes,[data-sttts-owned="summary-card"]')) continue;
    if (details.classList.contains('ps-notes') || details.classList.contains('custom-ps-notes') || details.classList.contains('sttts-lint')) continue;
    const sumText = String(details.querySelector(':scope > summary')?.textContent || '').trim();
    if (!SUMMARY_HINT_RE.test(sumText)) continue;
    candidates.push({sourceEl: details, detailsEl: details});
  }
  return candidates;
}

/**
 * Decorates any raw <bakemono> summary blocks inside a message element (or .mes_text) into magazine cards.
 * Automatically yields when disabled or when a user regex already produced .ps-notes / .custom-ps-notes.
 */
export function decorateSummaryCards(element, {enabled = true} = {}) {
  if (!element?.querySelector) return 0;
  const box = element.classList?.contains?.('mes_text') ? element : element.querySelector('.mes_text');
  if (!box) return 0;
  if (!enabled) {
    clearSummaryCards(box);
    return 0;
  }
  // Respect user-installed magazine/custom regexes on this message: never double-render or fight them.
  if (box.querySelector('.ps-notes, .custom-ps-notes')) {
    clearSummaryCards(box);
    return 0;
  }
  const doc = box.ownerDocument || document;
  const candidates = findSummaryCandidates(box);
  const keptCards = new Set();
  let rendered = 0;

  for (const {sourceEl, detailsEl} of candidates) {
    const bodyText = extractSummaryBodyText(detailsEl);
    const parsed = parseBakemonoSummary(bodyText);
    if (!parsed) continue;
    const key = hashText(bodyText);
    const next = sourceEl.nextElementSibling;
    if (next?.dataset?.stttsOwned === 'summary-card' && next.dataset.stttsSummaryKey === key) {
      sourceEl.setAttribute('data-sttts-summary-src', '1');
      sourceEl.hidden = true;
      keptCards.add(next);
      rendered++;
      continue;
    }
    if (next?.dataset?.stttsOwned === 'summary-card') next.remove();
    const card = buildSummaryCardElement(doc, parsed, key);
    sourceEl.setAttribute('data-sttts-summary-src', '1');
    sourceEl.hidden = true;
    sourceEl.insertAdjacentElement('afterend', card);
    keptCards.add(card);
    rendered++;
  }

  for (const card of box.querySelectorAll('[data-sttts-owned="summary-card"]')) {
    if (!keptCards.has(card)) card.remove();
  }
  for (const src of box.querySelectorAll('[data-sttts-summary-src]')) {
    const next = src.nextElementSibling;
    if (!next || !keptCards.has(next)) {
      src.removeAttribute('data-sttts-summary-src');
      src.hidden = false;
    }
  }
  return rendered;
}
