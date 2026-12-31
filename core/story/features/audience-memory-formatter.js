// Pure cross-App audience story memory projection & formatting extracted from host-story.js.
// Preserves all temporal epistemic permission rules, strict thread guards, order-independent group
// intersection, live disclosure bridge, and budget caps without touching host state or global chat.
import { normalizeVariantKey } from '../memory/source-validity.js';
import { memoryStrategies } from '../core/workflow-mode.js';
import { renderFactsSection } from '../facts/injection.js';
import { normalizeName } from '../facts/model.js';
import { resolveValidEpistemicFactsForScope } from '../veins/summary-events.js';
import {
  computeForbiddenFloorsForPerspective,
  extractEpistemicAudience,
  filterFactsForPerspective,
  filterSummariesForPerspective,
  PUBLIC_OUTSIDER_SENTINEL,
  redactTextForPerspective,
  resolveEffectiveAudiencePerspectives,
  scanEpistemicCandidateFloors,
} from '../temporal/conflict-epistemic.js';
import { buildGranularEpistemicState } from '../temporal/epistemic-ledger.js';

const cleanMarkup = raw => String(raw || '')
  .replace(/<bakemono[^>]*>|<\/bakemono>|<details[^>]*>|<\/details>|<summary[^>]*>[\s\S]*?<\/summary>/gi, '')
  .replace(/<[^>]+>/g, '')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

const epFactMatchesText = (ep, rawText) => {
  const clean = String(rawText || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const factClean = String(ep.fact || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (clean.length < 4 || factClean.length < 4) return false;
  if (clean.includes(factClean)) return true;
  const fBi = new Set();
  for (let i = 0; i < factClean.length - 1; i++) fBi.add(factClean.slice(i, i + 2));
  let hits = 0;
  for (const bg of fBi) if (clean.includes(bg)) hits++;
  return fBi.size >= 2 && (hits / fBi.size) >= 0.45;
};

const intersectPartialKnownParts = (partialTexts = []) => {
  const splitAtomic = str => String(str || '')
    .split(/[；;，,、。！？!?\n]+/)
    .map(s => s.trim())
    .filter(s => s.length >= 2);
  const segLists = partialTexts.map(splitAtomic);
  if (!segLists.length || segLists.some(l => !l.length)) return '';
  if (segLists.length === 1) return segLists[0].join('；');
  const sortedLists = [...segLists].sort((a, b) => a.join('|').localeCompare(b.join('|'), 'zh-Hans-CN'));
  const normSeg = s => s.toLowerCase().replace(/[\s·・\-_]+/g, '');
  const common = [];
  const seenNorm = new Set();
  for (const cand of sortedLists[0]) {
    const cn = normSeg(cand);
    if (!cn || seenNorm.has(cn)) continue;
    let bestCore = cand;
    let inAll = true;
    for (let i = 1; i < sortedLists.length; i++) {
      const match = sortedLists[i].find(other => {
        const on = normSeg(other);
        return on === cn || (on.length >= 4 && cn.includes(on)) || (cn.length >= 4 && on.includes(cn));
      });
      if (!match) { inAll = false; break; }
      if (normSeg(match).length < normSeg(bestCore).length) bestCore = match;
    }
    if (inAll) {
      seenNorm.add(normSeg(bestCore));
      common.push(bestCore);
    }
  }
  return common.join('；');
};

export function projectAudienceStoryMemory({
  state,
  chat = [],
  chatIdentity = '',
  audience = null,
  cap = 4000,
  scope,
  scopedFacts,
  peopleInfo,
  validEpics = [],
  validStages = [],
  validStories = [],
} = {}) {
  const makeResult = (status, text = '', reason = '', extra = {}) => ({
    status,
    text,
    reason,
    hasSummaries: Boolean(extra.hasSummaries),
    hasFacts: Boolean(extra.hasFacts),
    chatIdentity: String(extra.chatIdentity || ''),
  });

  const resolved = resolveEffectiveAudiencePerspectives(audience, peopleInfo);
  const maxFloor = Number.isInteger(scope?.effectiveMaxFloor) ? scope.effectiveMaxFloor : (Array.isArray(chat) ? chat.length - 1 : -1);
  const liveSwipeByFloor = new Map();
  if (Array.isArray(chat)) {
    for (let fl = 0; fl <= maxFloor && fl < chat.length; fl++) {
      const msg = chat[fl];
      if (msg) liveSwipeByFloor.set(fl, normalizeVariantKey(msg));
    }
  }

  const validEpistemicFacts = (resolved.mode !== 'omniscient' && resolved.perspectives.length)
    ? resolveValidEpistemicFactsForScope(state, {
      maxFloor,
      chatId: String(state.chatId || ''),
      validSummaries: [...validStories, ...validStages, ...validEpics],
      liveSwipeByFloor,
    })
    : [];

  const evaluateEpistemicFactForPov = (ep, pov) => {
    const isPublicOnly = resolved.mode === 'public_only' || pov.character === PUBLIC_OUTSIDER_SENTINEL;
    const unlockNames = pov.isHomonymCanonical
      ? [...(pov.exclusiveAliases || []), ...(pov.characterId ? [pov.characterId] : [])]
      : [pov.character, ...(pov.povAliases || []), ...(pov.characterId ? [pov.characterId] : [])];
    const hideNames = pov.isHomonymCanonical
      ? [pov.character, ...(pov.exclusiveAliases || [])]
      : [pov.character, ...(pov.povAliases || [])];
    const unlockSet = new Set(unlockNames.map(normalizeName).filter(Boolean));
    const hideSet = new Set(hideNames.map(normalizeName).filter(Boolean));
    const unlockHit = n => {
      const nn = normalizeName(n);
      return Boolean(nn && unlockSet.has(nn));
    };
    const hideHit = n => {
      const nn = normalizeName(n);
      return Boolean(nn && hideSet.has(nn));
    };
    if (isPublicOnly) {
      return ep.effectivePublic
        ? { status: 'full', floor: ep.publicFloor, text: ep.fact, hiddenPart: '' }
        : { status: 'hidden', floor: null, text: '', hiddenPart: ep.fact };
    }
    const matchedKnower = (ep.knowers || []).find(k =>
      (k.characterId && pov.characterId && String(k.characterId) === String(pov.characterId)) || unlockHit(k.person),
    ) || null;
    if (matchedKnower) {
      if (matchedKnower.way === 'guessed' || matchedKnower.way === 'misled' || matchedKnower.scope === 'unaware' || matchedKnower.scope === 'misled') {
        return ep.effectivePublic
          ? { status: 'full', floor: ep.publicFloor, text: ep.fact, hiddenPart: '' }
          : { status: 'hidden', floor: matchedKnower.learnedFloor, text: '', hiddenPart: matchedKnower.hiddenPart || ep.fact };
      }
      if (matchedKnower.scope === 'partial') {
        return {
          status: 'partial',
          floor: matchedKnower.learnedFloor,
          text: matchedKnower.knownPart || ep.fact,
          hiddenPart: matchedKnower.hiddenPart || '',
        };
      }
      return {
        status: 'full',
        floor: matchedKnower.learnedFloor,
        text: matchedKnower.knownPart || ep.fact,
        hiddenPart: '',
      };
    }
    if ((ep.hiddenFrom || []).some(hideHit)) {
      return ep.effectivePublic
        ? { status: 'full', floor: ep.publicFloor, text: ep.fact, hiddenPart: '' }
        : { status: 'hidden', floor: null, text: '', hiddenPart: ep.fact };
    }
    if (ep.effectivePublic) {
      return { status: 'full', floor: ep.publicFloor, text: ep.fact, hiddenPart: '' };
    }
    return { status: 'hidden', floor: null, text: '', hiddenPart: ep.fact };
  };

  const audienceEpistemicState = resolved.mode !== 'omniscient' && resolved.perspectives.length
    ? buildGranularEpistemicState({
      chat,
      scope,
      scopedFacts,
      summaryOverlay: state.summaryOverlay || null,
      knownPeople: peopleInfo.knownPeople,
    })
    : null;

  // Single-pass candidate floor pre-scan shared across all perspectives and all 4 filter passes
  // (epics, stages, stories, facts), avoiding O(people * tiers * chat.length) main-thread freezes.
  const floorScanCache = resolved.mode !== 'omniscient' && resolved.perspectives.length
    ? scanEpistemicCandidateFloors(chat, { knownPeople: peopleInfo.knownPeople, scope })
    : null;
  const povEntries = resolved.mode !== 'omniscient' && resolved.perspectives.length
    ? resolved.perspectives.map(pov => {
      const povObj = {
        mode: 'character',
        character: pov.character,
        ...(pov.characterId ? { characterId: pov.characterId } : {}),
        ...(pov.isHomonymCanonical ? { isHomonymCanonical: true } : {}),
        ...(Array.isArray(pov.exclusiveAliases) ? { exclusiveAliases: pov.exclusiveAliases } : {}),
      };
      const audit = computeForbiddenFloorsForPerspective(chat, povObj, {
        knownPeople: peopleInfo.knownPeople,
        povAliases: pov.povAliases,
        scopedFacts,
        scope,
        floorScanCache,
      });
      return { pov, povObj, audit };
    })
    : [];

  const applySummaryPerspectives = list => {
    if (resolved.mode === 'omniscient' || !povEntries.length || !list.length) return list;
    let cur = list;
    for (const { pov, povObj, audit } of povEntries) {
      cur = filterSummariesForPerspective(cur, povObj, {
        knownPeople: peopleInfo.knownPeople,
        povAliases: pov.povAliases,
        chat,
        scopedFacts,
        forbiddenFloors: audit.forbiddenFloors,
        forbiddenAudit: audit,
      });
      if (!cur.length) break;
    }
    if (validEpistemicFacts.length && cur.length) {
      cur = cur.filter(item => {
        const txt = cleanMarkup(item?.content || item?.text || '');
        for (const ep of validEpistemicFacts) {
          const sameSource = Boolean((ep.summaryHash && item?.hash && ep.summaryHash === item.hash) || epFactMatchesText(ep, txt));
          if (!sameSource) continue;
          const verdicts = resolved.perspectives.map(pov => evaluateEpistemicFactForPov(ep, pov));
          if (verdicts.some(v => v.status === 'hidden' || v.status === 'partial')) return false;
        }
        return true;
      });
    }
    return cur;
  };

  const safeEpics = applySummaryPerspectives(validEpics);
  const safeStages = applySummaryPerspectives(validStages);
  const safeStories = applySummaryPerspectives(validStories);

  let safeFacts = scopedFacts;
  if (resolved.mode !== 'omniscient' && povEntries.length) {
    for (const { povObj, audit } of povEntries) {
      safeFacts = filterFactsForPerspective(safeFacts, povObj, {
        epistemicState: audienceEpistemicState,
        chat,
        scope,
        forbiddenFloors: audit.forbiddenFloors,
        forbiddenAudit: audit,
      });
    }
    if (Array.isArray(safeFacts?.cards) && safeFacts.cards.length) {
      const allCards = Array.isArray(scopedFacts?.cards) ? scopedFacts.cards : [];
      const normKey = s => String(s || '').trim().toLowerCase();
      const PUBLIC_THREAD_RE = /(?:公开|全员|全城|众人皆知|公告)/;
      const SECRET_THREAD_RE = /(?:秘密|隐瞒|瞒着|暗中|密室|暗道|暗语|接头|血书|私下|背地里|绝不让|不让.{0,8}知)/;
      const EXCLUSIVE_THREAD_RE = /(?:单独|独自|私自|亲自|专属|仅限)/;
      const personFloorsByNorm = new Map();
      const personFloorsById = new Map();
      for (const c of allCards) {
        if (c?.kind !== 'person') continue;
        const flSet = new Set((Array.isArray(c.floors) ? c.floors : []).map(Number).filter(Number.isInteger));
        if (c.id) personFloorsById.set(String(c.id), flSet);
        for (const nm of [c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])]) {
          const nk = normKey(nm);
          if (nk && !personFloorsByNorm.has(nk)) personFloorsByNorm.set(nk, flSet);
        }
      }
      const keepThreadForPov = (card, pov) => {
        const isPublicOnly = resolved.mode === 'public_only' || pov.character === PUBLIC_OUTSIDER_SENTINEL;
        const unlockList = pov.isHomonymCanonical
          ? [...(pov.exclusiveAliases || [])]
          : [pov.character, ...(pov.povAliases || [])];
        const povSet = new Set(unlockList.map(normKey).filter(Boolean));
        const matchesPov = name => {
          const nk = normKey(name);
          return Boolean(nk && povSet.has(nk));
        };
        const fields = card.fields || {};
        const vis = normKey(card.visibility || fields['可见范围'] || fields['范围']);
        const combined = [card.name, fields['内容'], fields['说明'], fields['备注']].filter(Boolean).join(' ');
        const combinedNorm = normKey(combined);
        const isExplicitPublic = vis === 'public' || card.public === true || PUBLIC_THREAD_RE.test(combined);
        const isExplicitSecret = vis === 'private' || vis === 'secret' || card.isSecret === true || SECRET_THREAD_RE.test(combined);
        if (isPublicOnly) return isExplicitPublic && !isExplicitSecret;

        const rawParts = [
          ...(Array.isArray(card.participants) ? card.participants : typeof card.participants === 'string' ? [card.participants] : []),
          fields['参与者'],
          fields['人物'],
        ].filter(Boolean).join('、');
        const participants = rawParts.split(/[、,，/／\s;；|｜]+/).map(s => s.trim()).filter(Boolean);
        if (participants.length > 0) {
          if (participants.some(matchesPov)) return true;
          return isExplicitPublic && !isExplicitSecret;
        }
        if (isExplicitPublic && !isExplicitSecret) return true;
        const mentionsPov = [...povSet].some(a => a.length >= 2 && combinedNorm.includes(a));
        if (mentionsPov && !isExplicitSecret) return true;
        if (isExplicitSecret) return false;
        const mentionsOtherKnown = (peopleInfo.knownPeople || []).some(p => {
          const pn = normKey(p);
          return pn.length >= 2 && !povSet.has(pn) && combinedNorm.includes(pn);
        });
        if (mentionsOtherKnown || EXCLUSIVE_THREAD_RE.test(combined)) return false;
        const threadFloors = (Array.isArray(card.floors) ? card.floors : []).map(Number).filter(Number.isInteger);
        const povFloors = pov.characterId && personFloorsById.has(String(pov.characterId))
          ? personFloorsById.get(String(pov.characterId))
          : (!pov.isHomonymCanonical ? personFloorsByNorm.get(normKey(pov.character)) : null);
        if (threadFloors.length && povFloors && threadFloors.some(f => povFloors.has(f))) return true;
        return false;
      };
      const origCardById = new Map(allCards.filter(c => c?.id).map(c => [c.id, c]));
      const countNonEmptyFields = f => Object.values(f && typeof f === 'object' ? f : {}).filter(v => String(v ?? '').trim()).length;
      safeFacts = {
        ...safeFacts,
        cards: safeFacts.cards.filter(card => {
          if (!card) return false;
          if (card.kind === 'thread' && !resolved.perspectives.every(pov => keepThreadForPov(card, pov))) {
            return false;
          }
          if (validEpistemicFacts.length && card.kind !== 'person') {
            const cardBlob = [card.name, ...Object.values(card.fields || {})].filter(Boolean).join(' ');
            for (const ep of validEpistemicFacts) {
              if (!epFactMatchesText(ep, cardBlob)) continue;
              const verdicts = resolved.perspectives.map(pov => evaluateEpistemicFactForPov(ep, pov));
              if (verdicts.some(v => v.status === 'hidden')) return false;
              if (verdicts.some(v => v.status === 'partial' && v.hiddenPart && cardBlob.includes(v.hiddenPart))) return false;
            }
          }
          const keptFields = countNonEmptyFields(card.fields);
          const keptNotes = Array.isArray(card.notes) ? card.notes.filter(n => String(n?.text || n || '').trim()).length : 0;
          const keptRels = Array.isArray(card.relations) ? card.relations.length : 0;
          const keptTimeline = Array.isArray(card.timeline) ? card.timeline.length : 0;
          if (keptFields === 0 && keptNotes === 0 && keptRels === 0 && keptTimeline === 0) {
            const orig = card.id ? origCardById.get(card.id) : null;
            if (card.kind !== 'thread' || (orig && countNonEmptyFields(orig.fields) > 0)) return false;
          }
          return true;
        }),
      };
    }
  }

  const memSections = [];
  if (safeEpics.length) {
    const body = safeEpics.map(x => cleanMarkup(x.content || x.text)).filter(Boolean).join('\n\n');
    if (body) memSections.push(`## 长期总览\n${body}`);
  }
  if (safeStages.length) {
    const body = safeStages.map(x => cleanMarkup(x.content || x.text)).filter(Boolean).join('\n\n');
    if (body) memSections.push(`## 阶段总结\n${body}`);
  }
  if (safeStories.length && (!safeStages.length || state.memoryStrategy === memoryStrategies.GENERIC)) {
    const body = safeStories.slice(-12).map(x => cleanMarkup(x.content || x.text)).filter(Boolean).join('\n\n');
    if (body) memSections.push(`## 剧情摘要\n${body}`);
  }

  if (validEpistemicFacts.length && resolved.mode !== 'omniscient' && resolved.perspectives.length) {
    const existingCombined = memSections.join('\n');
    const structuredLines = [];
    for (const ep of validEpistemicFacts) {
      const verdicts = resolved.perspectives.map(pov => evaluateEpistemicFactForPov(ep, pov));
      if (verdicts.some(v => v.status === 'hidden')) continue;
      const partialVerdicts = verdicts.filter(v => v.status === 'partial');
      let deliverable = partialVerdicts.length
        ? intersectPartialKnownParts(partialVerdicts.map(v => v.text || ''))
        : ep.fact;
      for (const v of verdicts) {
        if (v.hiddenPart && deliverable.includes(v.hiddenPart)) {
          deliverable = deliverable.split(v.hiddenPart).join('').replace(/[，,、；;\s]{2,}/g, '，').trim();
        }
      }
      if (!deliverable || existingCombined.includes(deliverable)) continue;
      const maxLearned = Math.max(ep.factFloor, ...verdicts.map(v => Number.isInteger(v.floor) ? v.floor : ep.factFloor));
      structuredLines.push(`- 第 ${maxLearned} 楼已知：${deliverable}`);
    }
    if (structuredLines.length) {
      memSections.push(`## 已知线索\n${structuredLines.slice(-8).join('\n')}`);
    }
  }

  if (resolved.mode !== 'omniscient' && resolved.mode !== 'public_only' && resolved.perspectives.length && Array.isArray(chat) && chat.length) {
    const coveredMaxFloor = [...validStages, ...validStories].reduce((mx, item) => {
      const ids = Array.isArray(item?.sourceMessageIds) ? item.sourceMessageIds.map(Number).filter(Number.isInteger) : [];
      const end = Number.isInteger(Number(item?.sourceEnd)) ? Number(item.sourceEnd) : (ids.length ? Math.max(...ids) : -1);
      return Math.max(mx, end);
    }, -1);
    const MAX_UNCOVERED_LIVE_EPISTEMIC_SCAN = 120;
    const scanStart = Math.max(0, coveredMaxFloor + 1, maxFloor - (MAX_UNCOVERED_LIVE_EPISTEMIC_SCAN - 1));
    const LIVE_DISCLOSE_CUE_RE = /(?:坦白|说漏嘴|告知了?|告诉了?|转告了?|透露|揭晓|澄清|和盘托出|偷听|旁听|窃听|当着[^，,。！？!?；;\n]{1,12}的面|亲眼(?:看见|目睹|发现)|亲耳听见|终于(?:得知|知道|明白)|全校广播|校园广播|公开(?:通知|宣布|公布)|【公告】)/;
    const LIVE_PURE_DECEPTION_RE = /(?:故意骗|谎称|撒谎|编造|糊弄)(?!.*(?:坦白|说漏嘴|揭穿|拆穿|真相大白))/;
    const liveDisclosures = [];
    for (let fl = scanStart; fl <= maxFloor && fl < chat.length; fl++) {
      const msg = chat[fl];
      if (!msg || msg.is_system || msg.extra?.isHidden || !msg.mes) continue;
      const plain = cleanMarkup(String(msg.mes).replace(/<bakemono\b[^>]*>[\s\S]*?<\/bakemono\s*>/gi, ''));
      if (!plain || !LIVE_DISCLOSE_CUE_RE.test(plain) || LIVE_PURE_DECEPTION_RE.test(plain)) continue;
      const aud = extractEpistemicAudience(plain, peopleInfo.knownPeople, { speaker: String(msg.name || '') });
      const isPublicLive = aud.visibility === 'public' && !aud.isSecret;
      if (!isPublicLive && !aud.disclosedTo.length) continue;
      if (!isPublicLive) {
        const allPovsDisclosed = resolved.perspectives.every(pov => {
          const unlockNames = pov.isHomonymCanonical
            ? [...(pov.exclusiveAliases || []), ...(pov.characterId ? [pov.characterId] : [])]
            : [pov.character, ...(pov.povAliases || [])];
          const hideNames = pov.isHomonymCanonical
            ? [pov.character, ...(pov.exclusiveAliases || [])]
            : [pov.character, ...(pov.povAliases || [])];
          const unlockSet = new Set(unlockNames.map(normalizeName).filter(Boolean));
          const hideSet = new Set(hideNames.map(normalizeName).filter(Boolean));
          const isHidden = (aud.hiddenFrom || []).some(n => hideSet.has(normalizeName(n)));
          const isDisclosed = (aud.disclosedTo || []).some(n => unlockSet.has(normalizeName(n)));
          return isDisclosed && !isHidden;
        });
        if (!allPovsDisclosed) continue;
      }
      let safeLine = plain;
      let allowed = true;
      for (const { pov, povObj } of povEntries) {
        const red = redactTextForPerspective(safeLine, povObj, {
          knownPeople: peopleInfo.knownPeople,
          povAliases: pov.povAliases,
          scopedFacts,
          speaker: String(msg.name || ''),
        });
        if (!red.allowed || !String(red.text || '').trim()) { allowed = false; break; }
        safeLine = String(red.text).trim();
      }
      if (allowed && safeLine) liveDisclosures.push(`- 第 ${fl} 楼：${safeLine.slice(0, 180)}`);
    }
    if (liveDisclosures.length) {
      memSections.push(`## 近期已知进展\n${liveDisclosures.slice(-6).join('\n')}`);
    }
  }
  const baseMem = memSections.join('\n\n').trim();

  let factsText = '';
  if (safeFacts?.settings?.enabled !== false && Array.isArray(safeFacts?.cards) && safeFacts.cards.length) {
    const forbiddenUnion = new Set();
    for (const { audit } of povEntries) {
      for (const fl of audit?.forbiddenFloors || []) forbiddenUnion.add(fl);
    }
    const cappedChat = Array.isArray(chat)
      ? (Number.isInteger(maxFloor) && maxFloor >= 0 ? chat.slice(0, maxFloor + 1) : chat)
      : [];
    const safeVisibleChat = [];
    for (let fl = 0; fl < cappedChat.length; fl++) {
      const m = cappedChat[fl];
      if (!m || m.is_system || m.extra?.isHidden || forbiddenUnion.has(fl)) continue;
      safeVisibleChat.push(m);
    }
    const rendered = renderFactsSection(safeFacts, {
      scene: safeVisibleChat.slice(-2).map(m => String(m?.mes || '')).join('\n'),
      recent: safeVisibleChat.slice(-6).map(m => String(m?.mes || '')).join('\n'),
      previewOnly: true,
    });
    factsText = cleanMarkup(rendered?.text || '');
  }

  let finalText = '';
  if (!factsText) {
    finalText = baseMem.length > cap ? '……' + baseMem.slice(-cap) : baseMem;
  } else if (!baseMem) {
    finalText = factsText.length > cap ? factsText.slice(0, cap) : factsText;
  } else if (baseMem.length + 2 + factsText.length <= cap) {
    finalText = `${baseMem}\n\n${factsText}`;
  } else {
    const factsCap = Math.min(factsText.length, Math.max(800, Math.floor(cap * 0.45)));
    const baseCap = Math.max(0, cap - factsCap - 2);
    const keptBase = baseCap > 0 ? (baseMem.length > baseCap ? '……' + baseMem.slice(-baseCap) : baseMem) : '';
    const keptFacts = factsText.length > factsCap ? factsText.slice(0, factsCap) : factsText;
    finalText = [keptBase, keptFacts].filter(Boolean).join('\n\n');
  }
  if (!finalText.trim()) {
    return makeResult('empty', '', 'filtered_empty', { hasSummaries: false, hasFacts: false, chatIdentity });
  }
  return makeResult('ok', finalText, '', { hasSummaries: Boolean(baseMem), hasFacts: Boolean(factsText), chatIdentity });
}
