import {isPlaceholderRole} from './protocol.js';
import {sameExact} from './draw.js';

export const ROLE_EXTRACT_LIMITS = Object.freeze({
  maxMaterial: 28000,
  maxRoles: 40,
  maxAliases: 8,
  maxRelation: 40,
  maxPersona: 600,
  maxAppearance: 500,
});

const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const validEnglishTags = value => typeof value === 'string' && /[a-z]/i.test(value) && !/\p{Script=Han}/u.test(value);
const GENERIC_NON_ROLE = /^(?:路人|众人|人群|群众|市民|民众|围观者|旁观者|旁白|系统|解说|未知|匿名|无名|某人|大家|全体|所有人|其他角色|passerby|crowd|narrator|system|unknown)(?:[甲乙丙丁戊己\d\s_-]+)?$/i;
const isIgnoredRoleName = name => !name || isPlaceholderRole(name) || GENERIC_NON_ROLE.test(name);

/**
 * Assembles character card, user persona, and selected world-info entries into a single budgeted source block.
 * Priority: character card + user persona first, then world-info entries in order until maxChars is reached.
 */
export function buildRoleExtractMaterial({charCards = [], userName = '', userPersona = '', loreEntries = [], maxChars = ROLE_EXTRACT_LIMITS.maxMaterial} = {}) {
  const limit = Math.max(1000, Number(maxChars) || ROLE_EXTRACT_LIMITS.maxMaterial);
  const sections = [];
  let used = 0, truncated = false, charChars = 0, userChars = 0, loreChars = 0, loreCount = 0;

  const pushSection = (header, body) => {
    const clean = String(body || '').trim();
    if (!clean) return 0;
    const room = limit - used;
    if (room <= header.length + 16) { truncated = true; return 0; }
    const avail = room - header.length - 4;
    const text = clean.length > avail ? (truncated = true, clean.slice(0, avail) + '……') : clean;
    const block = `${header}\n${text}`;
    sections.push(block);
    used += block.length + 2;
    return text.length;
  };

  for (const card of Array.isArray(charCards) ? charCards : []) {
    const name = clip(card?.name, 80);
    const body = [
      card?.description && `设定：${String(card.description).trim()}`,
      card?.personality && `性格：${String(card.personality).trim()}`,
      card?.scenario && `背景场景：${String(card.scenario).trim()}`,
      card?.creatorNotes && `作者备注：${String(card.creatorNotes).trim()}`,
    ].filter(Boolean).join('\n');
    if (body) charChars += pushSection(`【角色卡：${name || '当前角色'}】`, body);
  }

  if (String(userPersona || '').trim()) {
    userChars = pushSection(`【用户人设：${clip(userName, 60) || '主角'}】`, userPersona);
  }

  const seenLore = new Set();
  const loreBlocks = [];
  for (const entry of Array.isArray(loreEntries) ? loreEntries : []) {
    const content = String(entry?.content || '').trim();
    if (!content || seenLore.has(content)) continue;
    seenLore.add(content);
    const title = clip(entry?.title, 80);
    const book = clip(entry?.book, 60);
    const head = [book, title].filter(Boolean).join(' · ');
    const line = head ? `[${head}]\n${content}` : content;
    const room = limit - used - (loreBlocks.length ? 2 : 12);
    if (room <= 40) { truncated = true; break; }
    if (line.length > room) {
      loreBlocks.push(line.slice(0, room) + '……');
      loreChars += room;
      loreCount++;
      used = limit;
      truncated = true;
      break;
    }
    loreBlocks.push(line);
    loreChars += line.length;
    loreCount++;
    used += line.length + 2;
  }
  if (loreBlocks.length) sections.push(`【世界书条目】\n${loreBlocks.join('\n\n')}`);

  return {
    text: sections.join('\n\n'),
    truncated,
    totalChars: sections.join('\n\n').length,
    charChars,
    userChars,
    loreCount,
    loreChars,
  };
}

/** Builds a structured extraction prompt asking the text model for all concrete named characters. */
export function buildRoleExtractRequest({material, existingNames = [], includeAppearance = false, userName = ''} = {}) {
  const existing = [...new Set((Array.isArray(existingNames) ? existingNames : []).map(n => clip(n, 60)).filter(Boolean))].slice(0, 60);
  const fields = [
    '- name: 人物最常用的名字（严格按原文，不要编造，不要带括号注释）',
    '- aliases: 字符串数组，该人物在原文里的其他称呼、全名、昵称或头衔（没有则为空数组）',
    '- gender: "女"、"男"、"其他" 或 ""（未知留空）',
    '- relation: 与主角或核心角色的关系（如 姐姐、同学、挚友、上司、宿敌，20字以内）',
    '- persona: 80-200字人物资料，概括身份、性格、背景、关系和说话风格（用于手机聊天与朋友圈）',
    ...(includeAppearance ? ['- appearance: 仅当原文有明确外貌描述时，输出英文 danbooru 外貌 tag（发色、发型、瞳色、特征，逗号分隔，不含衣服）；原文没写外貌则留空字符串 ""'] : []),
  ];
  const system = [
    '你是角色资料整理助手。请从提供的人设和世界书资料中，提取所有具名或明确独立存在的相关人物（包括核心角色、用户的家人、朋友、同事、恋人、对手/敌人以及世界书中的具名 NPC）。',
    '',
    '规则：',
    '1. 只输出合法的 JSON 数组（不要输出任何额外说明或前后缀文字），每项包含以下字段：',
    ...fields,
    '2. 同一个人若有全名、小名、外号，只保留 1 条主记录，其余称呼放进 aliases，不要拆成多条。',
    '3. 不要提取泛指群体或非人物条目（如 路人、众人、店员、市民、组织名、地名、系统、旁白、道具、设定词条）。',
    userName ? `4. 用户本人「${clip(userName, 60)}」只有在资料里明确是独立人物且需要作为角色卡保存时才可列入，优先提取其身边的家人、朋友、敌人和其他相关人物。` : '4. 优先提取所有具名相关人物。',
    existing.length ? `5. 现有角色库已有：${existing.join('、')}。若原文出现同一人请尽量使用一致的名字以便去重，不要漏掉其他新人物。` : '',
    `6. 最多输出 ${ROLE_EXTRACT_LIMITS.maxRoles} 位人物；如果资料里没有任何具名人物，返回空数组 []。`,
  ].filter(Boolean).join('\n');

  return [
    {role: 'system', content: system},
    {role: 'user', content: `请从以下资料中提取所有相关人物，返回 JSON 数组：\n\n${String(material || '').trim()}`},
  ];
}

function tryParseJsonArray(raw) {
  const cleaned = String(raw ?? '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  const candidates = [cleaned];
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.unshift(fenced[1].trim());
  const firstBracket = cleaned.indexOf('['), lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) candidates.push(cleaned.slice(firstBracket, lastBracket + 1));
  const firstBrace = cleaned.indexOf('{'), lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
  for (const candidate of candidates) {
    if (!candidate) continue;
    const attempts = [candidate, candidate.replace(/,\s*([}\]])/g, '$1')];
    for (const attempt of attempts) {
      try {
        const parsed = JSON.parse(attempt);
        if (Array.isArray(parsed)) return parsed;
        if (Array.isArray(parsed?.roles)) return parsed.roles;
        if (Array.isArray(parsed?.characters)) return parsed.characters;
      } catch { /* try next */ }
    }
  }
  return null;
}

function matchExisting(candidate, existingRoles) {
  const names = [candidate.name, ...(candidate.aliases || [])].filter(Boolean);
  for (const role of existingRoles || []) {
    if (!role?.name) continue;
    const roleNames = [role.name, ...(Array.isArray(role.aliases) ? role.aliases : [])].filter(Boolean);
    if (names.some(n => roleNames.some(r => sameExact(n, r)))) return role;
  }
  return null;
}

/** Parses model JSON output, cleans fields, deduplicates within the batch, and flags roles already in the current card. */
export function parseRoleExtractReply(reply, {existingRoles = [], includeAppearance = false} = {}) {
  const list = tryParseJsonArray(reply);
  if (!list) throw Error('模型没有返回有效的角色列表 JSON，请再试一次');
  const out = [], seenNames = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = clip(item.name, 40);
    if (isIgnoredRoleName(name)) continue;
    const rawAliases = Array.isArray(item.aliases)
      ? item.aliases
      : typeof item.aliases === 'string'
        ? item.aliases.split(/[,，、;；]/)
        : [];
    const aliases = [];
    for (const alias of rawAliases) {
      const cleanAlias = clip(alias, 40);
      if (isIgnoredRoleName(cleanAlias) || sameExact(cleanAlias, name)) continue;
      if (!aliases.some(a => sameExact(a, cleanAlias))) aliases.push(cleanAlias);
      if (aliases.length >= ROLE_EXTRACT_LIMITS.maxAliases) break;
    }
    const allNames = [name, ...aliases];
    if (seenNames.some(prev => allNames.some(n => sameExact(prev, n)))) continue;
    seenNames.push(...allNames);

    const genderRaw = clip(item.gender, 12);
    const gender = /^女|female|girl/i.test(genderRaw) ? '女' : /^男|male|boy/i.test(genderRaw) ? '男' : /其他|非二元|other/i.test(genderRaw) ? '其他' : '';
    const relation = clip(item.relation, ROLE_EXTRACT_LIMITS.maxRelation);
    const persona = clip(item.persona || item.description || item.summary, ROLE_EXTRACT_LIMITS.maxPersona);
    const rawLook = includeAppearance ? clip(item.appearance, ROLE_EXTRACT_LIMITS.maxAppearance) : '';
    const appearance = rawLook && validEnglishTags(rawLook) ? rawLook : '';

    const hit = matchExisting({name, aliases}, existingRoles);
    out.push({
      name,
      aliases,
      gender,
      relation,
      persona,
      ...(appearance ? {appearance} : {}),
      exists: !!hit,
      existingName: hit?.name || '',
    });
    if (out.length >= ROLE_EXTRACT_LIMITS.maxRoles) break;
  }
  return {roles: out, rawCount: list.length};
}
