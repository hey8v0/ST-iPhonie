// Context X-Ray / Token Checkup analyzer (pure, zero DOM / host dependencies).
// Combines SillyTavern's captured last prompt, WORLD_INFO_ACTIVATED entries,
// ST-iPhonie extension prompts, Story injection sources, and live chat floors into
// a non-overlapping 6-bucket Token breakdown + automated health diagnostics.

export const XRAY_BUCKETS = Object.freeze([
  { key: 'system', label: '角色与设定', tone: 'indigo' },
  { key: 'preset', label: '预设提示词', tone: 'slate' },
  { key: 'worldinfo', label: '世界书命中', tone: 'emerald' },
  { key: 'plugin', label: '小手机注入', tone: 'accent' },
  { key: 'history', label: '聊天历史', tone: 'amber' },
  { key: 'latest', label: '最新输入', tone: 'rose' },
]);

const PHONE_PROMPT_LABELS = Object.freeze({
  'sttts.entry.voice': '正文语音规则',
  'sttts.entry.draw': '正文配图规则',
  'sttts.entry.bring': '带进剧情的手机聊天',
  'sttts.entry.chat-bring': '带进剧情的手机聊天',
  'sttts.entry.chat-story': '正文与手机联动',
  'sttts.entry.phone': '正文与手机联动',
  'sttts.entry.friends': '手机好友关系',
  'sttts.entry.wardrobe': '衣柜当前穿着',
  'sttts.entry.outfit': '衣柜穿搭规则',
  'sttts.entry.journal': '手账行动提示',
  'sttts.entry.journal-cal': '世界历与日程',
  'sttts.entry.generator': '生成器指令',
  'sttts.entry.direction': '生成器剧情走向',
  'sttts.entry.memory': '手机聊天记忆',
  'sttts.entry.sound': '正文音效规则',
  'sttts.entry.music': '背景音乐规则',
  'sttts.entry.bgm': '背景音乐规则',
  'sttts.entry.zz-keep': '兼容保底提示',
  stTtsBiliWatch: '一起看 B 站',
});

/** CJK-aware token estimate aligned with Story overview-token-manifest.js. */
export function estimateXrayTokens(text) {
  const value = String(text || '');
  if (!value.trim()) return 0;
  const cjkCount = (value.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
  const remaining = Math.max(0, value.length - cjkCount);
  return Math.max(1, Math.round(cjkCount * 1.05 + remaining / 4));
}

export function labelPhonePromptKey(key) {
  const k = String(key || '').trim();
  if (!k) return '小手机注入';
  if (PHONE_PROMPT_LABELS[k]) return PHONE_PROMPT_LABELS[k];
  // Strip the shared `sttts.entry.` prefix before keyword matching — otherwise the
  // `tts` inside `sttts` falsely matches every non-exact key as `正文语音规则`.
  const sub = k.replace(/^sttts\.entry\./i, '').toLowerCase();
  if (/^\d+$/.test(sub)) return '正文语音规则';
  if (sub === 'draw' || sub.startsWith('draw.') || sub.includes('draw') || sub.includes('pic')) return '正文配图规则';
  if (sub === 'phone' || sub.startsWith('phone.')) return '正文与手机联动';
  if (sub === 'bring' || sub.startsWith('bring.') || sub.includes('bring')) return '带进剧情的手机聊天';
  if (sub === 'friends' || sub.startsWith('friends.') || sub.includes('friend')) return '手机好友关系';
  if (sub.includes('voice') || sub.includes('tts') || sub.includes('reading')) return '正文语音规则';
  if (sub.includes('journal-cal') || sub.includes('calendar')) return '世界历与日程';
  if (sub.includes('journal')) return '手账行动提示';
  if (sub.includes('wardrobe')) return '衣柜当前穿着';
  if (sub.includes('outfit')) return '衣柜穿搭规则';
  if (sub.includes('direction')) return '生成器剧情走向';
  if (sub.includes('generator')) return '生成器指令';
  if (sub.includes('sound')) return '正文音效规则';
  if (sub.includes('music') || sub.includes('bgm')) return '背景音乐规则';
  if (sub.includes('bili')) return '一起看 B 站';
  if (sub.includes('chat')) return '正文与手机联动';
  if (sub.includes('memory')) return '手机聊天记忆';
  if (sub.includes('keep')) return '兼容保底提示';
  return sub ? `小手机 · ${sub}` : '小手机注入';
}

export function normalizeWorldInfoEntries(raw) {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.entries)
      ? raw.entries
      : Array.isArray(raw?.worldInfo)
        ? raw.worldInfo
        : [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object' || entry.disable === true) continue;
    const content = String(entry.content || '').trim();
    if (!content) continue;
    const world = String(entry.world || entry.book || entry.worldName || '').trim();
    const uid = entry.uid ?? i;
    const rawKeys = entry.key ?? entry.keys;
    const keys = Array.isArray(rawKeys)
      ? rawKeys.map(k => String(k || '').trim()).filter(Boolean)
      : typeof rawKeys === 'string' && rawKeys.trim()
        ? rawKeys.split(/[,，]/).map(k => k.trim()).filter(Boolean)
        : [];
    const title = String(entry.comment || entry.title || entry.name || '').trim()
      || keys.slice(0, 3).join('、')
      || `条目 #${uid}`;
    const dedupKey = `${world}|${uid}|${content.slice(0, 80)}|${content.length}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const tokens = Number.isFinite(Number(entry.tokens)) && Number(entry.tokens) > 0
      ? Math.round(Number(entry.tokens))
      : estimateXrayTokens(content);
    out.push({
      id: `${world || 'wi'}:${uid}:${out.length}`,
      uid,
      world,
      title,
      keys: keys.slice(0, 6),
      constant: Boolean(entry.constant),
      content,
      chars: content.length,
      tokens,
    });
  }
  out.sort((a, b) => b.tokens - a.tokens || b.chars - a.chars);
  return out;
}

export function normalizePromptMessages(raw) {
  if (!raw) return [];
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return [];
    return [{ index: 0, role: 'system', name: '', text, chars: text.length, tokens: estimateXrayTokens(text) }];
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const msg = raw[i];
    const text = typeof msg === 'string'
      ? msg
      : typeof msg?.content === 'string'
        ? msg.content
        : Array.isArray(msg?.content)
          ? msg.content.map(p => (typeof p?.text === 'string' ? p.text : '')).join('')
          : String(msg?.text ?? '');
    if (!text.trim()) continue;
    out.push({
      index: i,
      role: String(msg?.role || 'system').toLowerCase(),
      name: String(msg?.name || '').trim(),
      text,
      chars: text.length,
      tokens: estimateXrayTokens(text),
    });
  }
  return out;
}

function normSnippet(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function textContainsPiece(haystack, needle) {
  if (!haystack || !needle) return false;
  const clean = needle.trim();
  if (!clean) return false;
  if (haystack.includes(clean)) return true;
  if (clean.length >= 40) {
    const head = clean.slice(0, Math.min(80, clean.length));
    if (haystack.includes(head)) return true;
    const normH = normSnippet(haystack);
    const normN = normSnippet(head);
    if (normN.length >= 24 && normH.includes(normN)) return true;
  }
  return false;
}

function findChatFloorMatch(msgText, role, chatList, usedFloors) {
  if (!Array.isArray(chatList) || !chatList.length) return -1;
  const wantUser = role === 'user';
  const target = normSnippet(msgText);
  if (!target) return -1;
  const targetHead = target.slice(0, 96);
  const targetTail = target.length > 96 ? target.slice(-96) : target;

  for (let i = chatList.length - 1; i >= 0; i--) {
    if (usedFloors.has(i)) continue;
    const m = chatList[i];
    if (!m || m.is_system) continue;
    if (Boolean(m.is_user) !== wantUser) continue;
    const raw = normSnippet(m.mes || '');
    if (!raw) continue;
    if (raw === target) return i;
    // Handle name prefix ("Char: ...") or stripped tags/blocks on covered floors.
    if (target.length >= 16 && (raw.includes(targetHead) || target.includes(raw.slice(0, Math.min(96, raw.length))))) {
      if (target.length < 160 || raw.includes(targetTail) || target.includes(raw.slice(-Math.min(96, raw.length)))) {
        return i;
      }
    }
  }
  return -1;
}

function formatShare(part, total) {
  if (!total || part <= 0) return 0;
  return Number(((part / total) * 100).toFixed(1));
}

function collectPluginItems(storySources, phonePrompts) {
  const items = [];
  if (storySources && typeof storySources === 'object') {
    const storyDefs = [
      ['facts', '剧情事实'],
      ['memory', '阶段/多次总结'],
      ['summary', '近期剧情摘要'],
      ['vector', '向量召回'],
      ['time', '时间锚点'],
      ['rule', '剧情注入框架'],
    ];
    for (const [key, label] of storyDefs) {
      const text = String(storySources[key] || '').trim();
      if (!text) continue;
      items.push({
        key: `story:${key}`,
        group: 'story',
        label,
        text,
        chars: text.length,
        tokens: estimateXrayTokens(text),
        inPrompt: false,
      });
    }
  }
  for (const p of Array.isArray(phonePrompts) ? phonePrompts : []) {
    const text = String(p?.text || p?.value || '').trim();
    if (!text) continue;
    const key = String(p?.key || '');
    const baseLabel = String(p?.label || labelPhonePromptKey(key));
    const subTitle = String(p?.title || '').trim();
    const label = subTitle && !baseLabel.includes(subTitle) ? `${baseLabel} · ${subTitle}` : baseLabel;
    items.push({
      key: `phone:${key || items.length}`,
      group: 'phone',
      label,
      text,
      chars: text.length,
      tokens: estimateXrayTokens(text),
      inPrompt: false,
    });
  }
  items.sort((a, b) => b.tokens - a.tokens);
  return items;
}

function detectDuplicateBlocks(messages) {
  const seen = new Map();
  const duplicates = [];
  for (const m of messages) {
    const paragraphs = String(m.text || '')
      .split(/\n{2,}/)
      .map(p => normSnippet(p))
      .filter(p => p.length >= 120);
    for (const p of paragraphs) {
      const sig = `${p.length}:${p.slice(0, 72)}|${p.slice(-48)}`;
      const prev = seen.get(sig);
      if (prev) {
        prev.count += 1;
        prev.floors.add(m.index + 1);
      } else {
        seen.set(sig, { count: 1, sample: p.slice(0, 90), tokens: estimateXrayTokens(p), floors: new Set([m.index + 1]) });
      }
    }
  }
  for (const entry of seen.values()) {
    if (entry.count >= 2) {
      duplicates.push({
        count: entry.count,
        tokens: entry.tokens,
        wastedTokens: entry.tokens * (entry.count - 1),
        sample: entry.sample,
        segments: [...entry.floors].slice(0, 6),
      });
    }
  }
  duplicates.sort((a, b) => b.wastedTokens - a.wastedTokens);
  return duplicates.slice(0, 5);
}

/**
 * Builds the complete Context X-Ray report.
 * Works both when Story is enabled and when Story is disabled.
 */
export function buildContextXray({
  rawPrompt = null,
  capturedAt = 0,
  captureSource = '',
  model = '',
  maxContext = 0,
  worldInfoEntries = [],
  storyActivated = false,
  storySources = null,
  sendTrim = null,
  phonePrompts = [],
  chat = [],
  characterName = '',
  characterDescription = '',
  userName = '',
} = {}) {
  const messages = normalizePromptMessages(rawPrompt);
  const hasCapture = messages.length > 0;
  const effectiveCaptureSource = !hasCapture
    ? 'none'
    : (captureSource === 'itemized' ? 'itemized' : 'captured');
  const wiList = normalizeWorldInfoEntries(worldInfoEntries);
  const pluginItems = collectPluginItems(storySources, phonePrompts);
  const totalEstimatedPluginTokens = pluginItems.reduce((sum, it) => sum + it.tokens, 0);

  const bucketTokens = { system: 0, preset: 0, worldinfo: 0, plugin: 0, history: 0, latest: 0 };
  const bucketCounts = { system: 0, preset: 0, worldinfo: 0, plugin: 0, history: 0, latest: 0 };
  const matchedWiIds = new Set();
  const matchedFloors = [];
  const usedFloors = new Set();
  const annotatedMessages = [];

  // Identify latest user message index near the tail of the prompt (last 3 messages).
  let latestUserPromptIdx = -1;
  for (let i = messages.length - 1; i >= Math.max(0, messages.length - 3); i--) {
    if (messages[i].role === 'user') {
      latestUserPromptIdx = i;
      break;
    }
  }

  const charDescProbe = normSnippet(characterDescription).slice(0, 64);
  const charNameClean = String(characterName || '').trim();

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const text = m.text;

    // 1. Check plugin pieces present in this message
    let pluginHitTokens = 0;
    const hitPluginLabels = [];
    for (const item of pluginItems) {
      if (textContainsPiece(text, item.text)) {
        item.inPrompt = true;
        pluginHitTokens += item.tokens;
        hitPluginLabels.push(item.label);
      }
    }
    const hasStoryMarker = text.includes('【剧情剪辑台：') || text.includes('剧情事实');
    const hasPhoneMarker = text.includes('【以上是插件补充的写法】') || text.includes('<i-tts') || text.includes('<i-img');

    // 2. Check World Info entries present in this message
    let wiHitTokens = 0;
    const hitWiTitles = [];
    for (const wi of wiList) {
      if (matchedWiIds.has(wi.id)) continue;
      if (textContainsPiece(text, wi.content)) {
        matchedWiIds.add(wi.id);
        wiHitTokens += wi.tokens;
        hitWiTitles.push(wi.title);
      }
    }

    // 3. Determine primary bucket & sub-split when SillyTavern merged multiple sources into one system message
    let bucket = 'preset';
    let floorId = -1;
    const isStoryOrPlugin = pluginHitTokens > 0 || hasStoryMarker || hasPhoneMarker;

    if (i === latestUserPromptIdx) {
      bucket = 'latest';
      floorId = findChatFloorMatch(text, 'user', chat, usedFloors);
      if (floorId >= 0) usedFloors.add(floorId);
    } else if (m.role === 'user' || m.role === 'assistant') {
      floorId = findChatFloorMatch(text, m.role, chat, usedFloors);
      if (floorId >= 0) {
        usedFloors.add(floorId);
        bucket = 'history';
        matchedFloors.push({
          floorId,
          role: m.role,
          name: String(chat[floorId]?.name || m.name || (m.role === 'user' ? (userName || '用户') : (charNameClean || '助手'))),
          tokens: m.tokens,
          chars: m.chars,
          preview: normSnippet(text).slice(0, 72),
        });
      } else if (isStoryOrPlugin && pluginHitTokens >= m.tokens * 0.6) {
        bucket = 'plugin';
      } else if (wiHitTokens >= m.tokens * 0.6) {
        bucket = 'worldinfo';
      } else {
        bucket = 'preset';
      }
    } else {
      // system role
      if (isStoryOrPlugin && (pluginHitTokens >= m.tokens * 0.65 || (hasStoryMarker && !wiHitTokens))) {
        bucket = 'plugin';
      } else if (wiHitTokens >= m.tokens * 0.65 && !pluginHitTokens) {
        bucket = 'worldinfo';
      } else if (
        i === 0
        || (charDescProbe.length >= 24 && textContainsPiece(text, charDescProbe))
        || (charNameClean.length >= 2 && /\[(?:Character|Persona|Scenario|角色|人设|场景)/i.test(text) && text.includes(charNameClean))
      ) {
        bucket = 'system';
      } else {
        bucket = 'preset';
      }
    }

    // Non-overlapping token accounting: if a system/preset message absorbed WI or plugin blocks,
    // carve out the exact matched sub-tokens so total always equals sum(m.tokens).
    if ((bucket === 'system' || bucket === 'preset') && (wiHitTokens > 0 || pluginHitTokens > 0)) {
      const cappedPlugin = Math.min(m.tokens, pluginHitTokens);
      const cappedWi = Math.min(Math.max(0, m.tokens - cappedPlugin), wiHitTokens);
      const remainder = Math.max(0, m.tokens - cappedPlugin - cappedWi);
      if (cappedPlugin > 0) { bucketTokens.plugin += cappedPlugin; bucketCounts.plugin++; }
      if (cappedWi > 0) { bucketTokens.worldinfo += cappedWi; bucketCounts.worldinfo++; }
      if (remainder > 0) { bucketTokens[bucket] += remainder; bucketCounts[bucket]++; }
    } else {
      bucketTokens[bucket] += m.tokens;
      bucketCounts[bucket]++;
    }

    annotatedMessages.push({
      index: m.index,
      role: m.role,
      bucket,
      floorId: floorId >= 0 ? floorId : null,
      tokens: m.tokens,
      chars: m.chars,
      text,
      fromStory: hasStoryMarker || hitPluginLabels.some(l => l.startsWith('剧情') || l.includes('总结') || l.includes('摘要') || l.includes('向量')),
      fromPlugin: bucket === 'plugin' || hitPluginLabels.length > 0 || hasStoryMarker || hasPhoneMarker,
      fromWorldInfo: bucket === 'worldinfo' || hitWiTitles.length > 0,
      tags: [...new Set([
        ...(floorId >= 0 ? [`#${floorId} 楼`] : []),
        ...hitPluginLabels.slice(0, 3),
        ...hitWiTitles.slice(0, 2).map(t => `世界书：${t}`),
      ])],
    });
  }

  // If WORLD_INFO_ACTIVATED had entries we couldn't substring-match (e.g. macro-expanded),
  // still expose them in the World Info drilldown list marked as triggered.
  const totalTokens = annotatedMessages.reduce((sum, m) => sum + m.tokens, 0);
  const worldInfoDetails = wiList.map(wi => ({
    ...wi,
    matchedInPrompt: matchedWiIds.has(wi.id),
    sharePct: formatShare(wi.tokens, totalTokens),
  }));

  const buckets = XRAY_BUCKETS.map(def => ({
    ...def,
    tokens: bucketTokens[def.key],
    count: bucketCounts[def.key],
    sharePct: formatShare(bucketTokens[def.key], totalTokens),
  }));

  const topFloors = [...matchedFloors]
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 5);

  const duplicates = hasCapture ? detectDuplicateBlocks(annotatedMessages) : [];
  const contextLimit = Number(maxContext) > 0 ? Math.round(Number(maxContext)) : 0;
  const usagePct = contextLimit > 0 && totalTokens > 0 ? formatShare(totalTokens, contextLimit) : null;

  // Build health findings (red/amber/ok)
  const findings = [];
  if (!hasCapture) {
    findings.push({
      level: 'info',
      code: 'no_capture',
      label: '尚未捕获到上一轮发送记录',
      detail: '在酒馆发一条消息或重 roll 一次后，这里会立刻呈现完整 Token 占比、世界书命中明细与异常排查。',
    });
  } else {
    if (usagePct !== null && usagePct >= 88) {
      findings.push({
        level: 'error',
        code: 'context_critical',
        label: `上下文已逼近上限（${usagePct}%）`,
        detail: `上一轮发出约 ${totalTokens.toLocaleString()} / ${contextLimit.toLocaleString()} tok，随时可能被截断或挤掉开头设定；建议开启剧情「发送精简」或调大上下文/精简世界书。`,
      });
    } else if (usagePct !== null && usagePct >= 75) {
      findings.push({
        level: 'warn',
        code: 'context_high',
        label: `上下文占用偏高（${usagePct}%）`,
        detail: `上一轮发出约 ${totalTokens.toLocaleString()} / ${contextLimit.toLocaleString()} tok，长聊下去很快会触顶。`,
      });
    }

    const wiBucket = buckets.find(b => b.key === 'worldinfo');
    const biggestWi = worldInfoDetails[0];
    if (wiBucket && wiBucket.sharePct >= 25) {
      findings.push({
        level: 'warn',
        code: 'wi_heavy',
        label: `世界书占了 ${wiBucket.sharePct}%（约 ${wiBucket.tokens.toLocaleString()} tok）`,
        detail: biggestWi
          ? `共命中 ${worldInfoDetails.length} 条，最大一条是「${biggestWi.title}」（约 ${biggestWi.tokens.toLocaleString()} tok）；检查是否有常驻大条目或关键词过宽误触发。`
          : '检查是否有过多常驻条目或关键词过宽。',
      });
    } else if (biggestWi && biggestWi.sharePct >= 15 && biggestWi.tokens >= 600) {
      findings.push({
        level: 'warn',
        code: 'wi_single_heavy',
        label: `单条世界书「${biggestWi.title}」占比 ${biggestWi.sharePct}%`,
        detail: `这一条就占了约 ${biggestWi.tokens.toLocaleString()} tok${biggestWi.constant ? '（常驻蓝灯）' : ''}，可核对是否需要一直常驻。`,
      });
    }

    if (duplicates.length) {
      const topDup = duplicates[0];
      findings.push({
        level: 'warn',
        code: 'duplicate_block',
        label: `检测到 ${duplicates.length} 处疑似重复注入内容`,
        detail: `片段「${topDup.sample}…」重复出现 ${topDup.count} 次（多花约 ${topDup.wastedTokens.toLocaleString()} tok），请核对是否同时开了两套记忆插件或重复世界书。`,
      });
    }

    const pluginBucket = buckets.find(b => b.key === 'plugin');
    const biggestPlugin = pluginItems.find(it => it.inPrompt) || pluginItems[0];
    if (pluginBucket && pluginBucket.sharePct >= 30 && pluginBucket.tokens >= 1200) {
      findings.push({
        level: 'warn',
        code: 'plugin_heavy',
        label: `小手机注入占了 ${pluginBucket.sharePct}%（约 ${pluginBucket.tokens.toLocaleString()} tok）`,
        detail: biggestPlugin
          ? `其中最大项是「${biggestPlugin.label}」（约 ${biggestPlugin.tokens.toLocaleString()} tok）；可在剧情设置调低注入预算或开启「阶段总结按需召回」。`
          : '可在剧情或正文设置里按需精简注入项。',
      });
    }

    const giantFloor = topFloors[0];
    if (giantFloor && giantFloor.tokens >= 1800) {
      findings.push({
        level: 'warn',
        code: 'giant_floor',
        label: `第 #${giantFloor.floorId} 楼单楼高达 ${giantFloor.tokens.toLocaleString()} tok`,
        detail: '单条楼层过长（常见于未排除的大段 HTML 状态栏或小剧场代码）会快速吃光上下文并拉高费用。',
      });
    }

    if (sendTrim && (sendTrim.skippedFloors > 0 || sendTrim.strippedChars > 0)) {
      const savedChars = (Number(sendTrim.skippedChars) || 0) + (Number(sendTrim.strippedChars) || 0);
      findings.push({
        level: 'ok',
        code: 'send_trim',
        label: `发送精简已省下约 ${savedChars.toLocaleString()} 字`,
        detail: sendTrim.skippedFloors
          ? `跳过了 ${sendTrim.skippedFloors} 层已总结旧楼，当前发送 ${sendTrim.sentFloors || matchedFloors.length} 层正文。`
          : '已从旧楼层剥离冗余摘要块。',
      });
    }

    if (!findings.some(f => f.level === 'error' || f.level === 'warn')) {
      findings.unshift({
        level: 'ok',
        code: 'healthy',
        label: '上下文结构健康',
        detail: `未发现重复注入、超重世界书或上下文触顶风险。`,
      });
    }
  }

  return {
    hasCapture,
    captureSource: effectiveCaptureSource,
    capturedAt: capturedAt || 0,
    model: String(model || '').trim(),
    storyActivated: Boolean(storyActivated),
    totalTokens,
    maxContext: contextLimit,
    usagePct,
    messageCount: annotatedMessages.length,
    sentHistoryFloors: matchedFloors.length,
    totalChatFloors: Array.isArray(chat) ? chat.length : 0,
    totalEstimatedPluginTokens,
    buckets,
    worldInfo: worldInfoDetails,
    pluginItems,
    topFloors,
    duplicates,
    findings,
    sendTrim: sendTrim || null,
    messages: annotatedMessages,
  };
}

/** Plain-text summary for copying or troubleshooting. */
export function formatXrayReportText(report) {
  if (!report) return '（暂无上下文体检数据）';
  const lines = [
    `ST-iPhonie 提示词检查器报告${report.model ? ` · ${report.model}` : ''}`,
    report.hasCapture
      ? `总上下文：约 ${report.totalTokens.toLocaleString()} tok${report.maxContext ? ` / ${report.maxContext.toLocaleString()} tok（${report.usagePct}%）` : ''} · 共 ${report.messageCount} 段`
      : `尚未捕获酒馆上一轮完整提示词（小手机当前预计注入约 ${(report.totalEstimatedPluginTokens || 0).toLocaleString()} tok）`,
    '',
  ];
  if (report.hasCapture) {
    lines.push('【Token 占比】');
    for (const b of report.buckets || []) {
      if (!b.tokens) continue;
      lines.push(`- ${b.label}：约 ${b.tokens.toLocaleString()} tok（${b.sharePct}%）`);
    }
    lines.push('');
  }
  if (report.worldInfo?.length) {
    lines.push(`【世界书命中（${report.worldInfo.length} 条）】`);
    for (const wi of report.worldInfo.slice(0, 15)) {
      lines.push(`- ${wi.title}${wi.world ? `（${wi.world}）` : ''}：约 ${wi.tokens.toLocaleString()} tok${wi.constant ? ' · 常驻' : ''}`);
    }
    lines.push('');
  }
  if (report.pluginItems?.length) {
    lines.push('【小手机注入明细】');
    for (const p of report.pluginItems) {
      lines.push(`- ${p.label}：约 ${p.tokens.toLocaleString()} tok`);
    }
    lines.push('');
  }
  if (report.findings?.length) {
    lines.push('【体检结论】');
    for (const f of report.findings) {
      const mark = f.level === 'error' ? '✗' : f.level === 'warn' ? '⚠' : f.level === 'ok' ? '✓' : '·';
      lines.push(`${mark} ${f.label}：${f.detail}`);
    }
  }
  return lines.join('\n');
}
