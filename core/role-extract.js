import {isPlaceholderRole} from './protocol.js';
import {sameExact} from './draw.js';

export const ROLE_EXTRACT_LIMITS = Object.freeze({
  maxMaterial: 28000,
  maxRoles: 40,
  maxAliases: 8,
  maxRelation: 40,
  maxPersona: 600,
  maxAppearance: 900,
});

export const GROUP_SUGGEST_LIMITS = Object.freeze({
  maxGroups: 12,
  maxName: 40,
  maxScene: 240,
  maxReason: 80,
  maxMembers: 16,
  maxWish: 500,
});

const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const validEnglishTags = value => typeof value === 'string' && /[a-z]/i.test(value) && !/\p{Script=Han}/u.test(value);
const GENERIC_NON_ROLE = /^(?:路人|众人|人群|群众|市民|民众|围观者|旁观者|旁白|系统|解说|未知|匿名|无名|某人|大家|全体|所有人|其他角色|passerby|crowd|narrator|system|unknown)(?:[甲乙丙丁戊己\d\s_-]+)?$/i;
const COLLECTIVE_GROUP_RE = /(?:班级?|年级|学院|学校|社团|学生会|宿舍|寝室|部门|公司|团队|项目组|工作室|同事|通知|业主|社区|小区|同好|粉丝|后援|交流|大群|论坛|广场|校友|家长|老师|同学)/;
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

/** Builds a structured extraction prompt asking the text model for all concrete named characters (and optionally matched group chats). */
export function buildRoleExtractRequest({material, existingNames = [], existingGroups = [], charNames = [], includeAppearance = false, includeGroups = false, userName = ''} = {}) {
  const existing = [...new Set((Array.isArray(existingNames) ? existingNames : []).map(n => clip(n, 60)).filter(Boolean))].slice(0, 60);
  const existingGroupList = [...new Set((Array.isArray(existingGroups) ? existingGroups : []).map(n => clip(n, 40)).filter(Boolean))].slice(0, 40);
  const mainChars = [...new Set((Array.isArray(charNames) ? charNames : []).map(n => clip(n, 40)).filter(Boolean))].slice(0, 10);
  const fields = [
    '- name: 人物最常用的名字（严格按原文，不要编造，不要带括号注释）',
    '- aliases: 字符串数组，该人物在原文里的其他称呼、全名、昵称或头衔（没有则为空数组）',
    '- gender: "女"、"男"、"其他" 或 ""（未知留空）',
    '- relation: 与主角或核心角色的关系（如 姐姐、同学、挚友、上司、宿敌，20字以内）',
    '- persona: 80-200字人物资料，概括身份、性格、背景、关系和说话风格（用于手机聊天与朋友圈）',
    ...(includeAppearance ? [
      '- appearance: 为该人物生成尽量详细、完整的英文 danbooru 固定外貌 tag（逗号分隔，不含衣服、配饰和临时表情动作），不要写人种或国籍词（如 east asian、japanese、chinese）。按以下顺序尽量写全原文给出的固定特征：① 主体性别（1girl / 1boy）；② 具体年龄与年龄段（如 19yo, teenage / young woman / mature female / child / middle-aged man，务必与原文岁数一致）；③ 肤色（如 fair skin / pale skin / tan / dark skin）；④ 发色、发长、发型、刘海（如 black hair, long hair, straight hair, blunt bangs, sidelocks）；⑤ 瞳色与眼型（如 brown eyes, tareme / tsurime）；⑥ 脸型与五官气质（如 sweet face, delicate features, sharp eyes）；⑦ 体型、身高与身材特征（如 petite, slender, tall, medium breasts, long legs, muscular）；⑧ 固定身体标记（如 mole under eye, beauty mark, glasses, scar, animal ears）。跨条目继承规则：若原文写到「与某某长得一模一样」「双胞胎」「继承某人的发色瞳色」等，必须结合同批资料里对应人物的发色、瞳色与五官特征补齐，不可留空或只写零碎局部；仅当原文完全没有任何外貌、性别、年龄或可继承线索时才留空字符串 ""',
    ] : []),
  ];
  if (!includeGroups) {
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

  const userLabel = clip(userName, 60) || '用户';
  const system = [
    '你是角色资料与社交群聊整理助手。请从提供的人设和世界书资料中：',
    '1. 提取所有具名或明确独立存在的相关人物；',
    '2. 基于人物关系和世界观背景，顺便推荐一批适合放在手机聊天里的群聊（包含用户在群里的群、旁观群和氛围大群）。',
    '',
    '只输出一个合法的 JSON 对象（不要输出任何额外说明或前后缀文字），格式为：{"roles": [...], "groups": [...]}',
    '',
    '【roles 规则】每项包含：',
    ...fields,
    '- 同一个人若有全名、小名、外号，只保留 1 条主记录，其余称呼放进 aliases。',
    '- 不要提取泛指群体或非人物条目（如 路人、众人、班长、辅导员、店员、组织名、地名、道具）。',
    userName ? `- 用户本人「${userLabel}」一般不需要作为角色卡提取，优先提取其身边的家人、朋友、同学、同事、敌人和其他相关人物。` : '- 优先提取所有具名相关人物。',
    existing.length ? `- 现有角色库已有：${existing.join('、')}。若原文出现同一人请尽量使用一致的名字以便去重。` : '',
    `- 最多输出 ${ROLE_EXTRACT_LIMITS.maxRoles} 位人物。`,
    '',
    '【groups 规则】每项包含：',
    '- name: 群名（简洁真实，如「林家一家亲」「三班通知群」「周五摸鱼小分队」，40字内）',
    `- watch: 布尔值。true 表示旁观群（${userLabel}不在群里，例如${mainChars.length ? mainChars.join('、') : '核心角色'}的家族群、损友群、工作/同僚群，他们私下聊天或议论${userLabel}）；false 表示${userLabel}自己在群里的群（例如${userLabel}的家族群、父母群、朋友群、共同好友群、工作群、学校群）`,
    `- crowd: 布尔值。true 表示氛围大群（如班级群、公司部门群、社团群、业主群：群里除了少量具名角色，还允许未建卡的普通老师、班长、同学、同事等背景路人自然发通知或插话，明面上甚至可以只有${userLabel}自己而没有固定具名成员）；false 表示常规熟人群`,
    `- members: 字符串数组，填群里的具名角色名字（必须来自本次 roles 或已有角色库；绝对不要把「${userLabel}」自己写进 members，也不要把「辅导员」「同学A」这类路人称呼写进 members）。非氛围群至少需要 2 位具名成员；氛围群可以有 0 位、1 位或多位具名成员。`,
    '- scene: 群背景与氛围说明（80字内，交代群的性质、平时聊什么；氛围群请写明常见背景身份如辅导员、班长、普通同学等）',
    '- reason: 一句话说明为什么推荐这个群（40字内）',
    existingGroupList.length ? `- 已有群聊：${existingGroupList.join('、')}，不要重复推荐同名群。` : '',
    `- 最多推荐 ${GROUP_SUGGEST_LIMITS.maxGroups} 个最有代入感的群聊，宁缺毋滥；没有合适群聊则返回空数组 []。`,
  ].filter(Boolean).join('\n');

  return [
    {role: 'system', content: system},
    {role: 'user', content: `请从以下资料中提取所有相关人物，并推荐匹配的手机群聊（包含普通群、旁观群和合适的氛围大群），返回 JSON 对象：\n\n${String(material || '').trim()}`},
  ];
}

function tryParseJsonPayload(raw) {
  const cleaned = String(raw ?? '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
  const candidates = [];
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(cleaned);
  const firstBrace = cleaned.indexOf('{'), lastBrace = cleaned.lastIndexOf('}');
  const firstBracket = cleaned.indexOf('['), lastBracket = cleaned.lastIndexOf(']');
  const braceSlice = firstBrace >= 0 && lastBrace > firstBrace ? cleaned.slice(firstBrace, lastBrace + 1) : '';
  const bracketSlice = firstBracket >= 0 && lastBracket > firstBracket ? cleaned.slice(firstBracket, lastBracket + 1) : '';
  if (braceSlice && bracketSlice) {
    if (firstBrace < firstBracket) candidates.push(braceSlice, bracketSlice);
    else candidates.push(bracketSlice, braceSlice);
  } else {
    if (braceSlice) candidates.push(braceSlice);
    if (bracketSlice) candidates.push(bracketSlice);
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    const attempts = [candidate, candidate.replace(/,\s*([}\]])/g, '$1')];
    for (const attempt of attempts) {
      try {
        const parsed = JSON.parse(attempt);
        if (Array.isArray(parsed) || (parsed && typeof parsed === 'object')) return parsed;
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

function normalizeRoleItems(list, {existingRoles = [], includeAppearance = false} = {}) {
  const out = [], seenNames = [];
  for (const item of Array.isArray(list) ? list : []) {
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
    const rawLook = includeAppearance ? clip(item.appearance, ROLE_EXTRACT_LIMITS.maxAppearance).replace(/^[,\s]+|[,\s]+$/g, '').replace(/\s*,\s*/g, ', ') : '';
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
      existingId: hit?.id || '',
      existingName: hit?.name || '',
      existingAppearance: hit?.appearance || '',
    });
    if (out.length >= ROLE_EXTRACT_LIMITS.maxRoles) break;
  }
  return out;
}

function normalizeGroupItems(list, {parsedRoles = [], existingRoles = [], existingGroups = [], userName = ''} = {}) {
  const cleanUser = clip(userName, 60);
  const existingRoleNames = new Set((existingRoles || []).map(r => r?.name).filter(Boolean));
  const pool = [
    ...(existingRoles || []).filter(r => r?.name).map(r => ({name: r.name, aliases: Array.isArray(r.aliases) ? r.aliases : []})),
    ...(parsedRoles || []).filter(r => r?.name).map(r => ({name: r.exists && r.existingName ? r.existingName : r.name, aliases: [r.name, ...(r.aliases || [])]})),
  ];
  const resolveMember = raw => {
    const clean = clip(String(raw ?? '').replace(/^@/, ''), 40);
    if (!clean) return {kind: 'skip'};
    if (clean === '我' || clean === '你' || clean === 'user' || clean === 'me' || (cleanUser && sameExact(clean, cleanUser))) {
      return {kind: 'user'};
    }
    for (const person of pool) {
      if (sameExact(person.name, clean) || person.aliases.some(a => sameExact(a, clean))) {
        return {kind: 'member', name: person.name};
      }
    }
    return {kind: 'unknown', name: clean};
  };

  const existingGroupNames = (Array.isArray(existingGroups) ? existingGroups : []).map(g => clip(g, GROUP_SUGGEST_LIMITS.maxName)).filter(Boolean);
  const out = [], seenGroupNames = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const name = clip(item.name || item.title, GROUP_SUGGEST_LIMITS.maxName);
    if (!name || seenGroupNames.some(prev => sameExact(prev, name))) continue;
    const rawMembers = Array.isArray(item.members)
      ? item.members
      : typeof item.members === 'string'
        ? item.members.split(/[,，、;；]/)
        : [];
    let watch = item.watch === true || item.mode === 'watch' || item.type === 'watch';
    let crowd = item.crowd === true || item.ambient === true || item.mode === 'crowd' || item.type === 'crowd';
    const members = [];
    let userMentioned = false;
    for (const raw of rawMembers) {
      const res = resolveMember(raw);
      if (res.kind === 'user') { userMentioned = true; continue; }
      if (res.kind === 'member' && !members.some(m => sameExact(m, res.name))) {
        members.push(res.name);
        if (members.length >= GROUP_SUGGEST_LIMITS.maxMembers) break;
      }
    }
    if (userMentioned && watch) watch = false;
    const scene = clip(item.scene || item.background || item.description, GROUP_SUGGEST_LIMITS.maxScene);
    const reason = clip(item.reason || item.note, GROUP_SUGGEST_LIMITS.maxReason);
    if (!crowd && members.length < 2) {
      if (COLLECTIVE_GROUP_RE.test(`${name} ${scene}`)) crowd = true;
      else continue;
    }
    seenGroupNames.push(name);
    const exists = existingGroupNames.some(g => sameExact(g, name));
    const missingMembers = members.filter(m => !existingRoleNames.has(m));
    out.push({name, watch, crowd, members, missingMembers, scene, reason, exists});
    if (out.length >= GROUP_SUGGEST_LIMITS.maxGroups) break;
  }
  return out;
}

/** Parses model JSON output, cleans fields, deduplicates within the batch, and flags roles/groups already in the current card. */
export function parseRoleExtractReply(reply, {existingRoles = [], existingGroups = [], includeAppearance = false, includeGroups = false, userName = ''} = {}) {
  const payload = tryParseJsonPayload(reply);
  const rawRoles = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.roles)
      ? payload.roles
      : Array.isArray(payload?.characters)
        ? payload.characters
        : null;
  const rawGroups = Array.isArray(payload?.groups)
    ? payload.groups
    : Array.isArray(payload?.chats)
      ? payload.chats
      : [];
  if (!rawRoles && !(includeGroups && rawGroups.length)) {
    throw Error('模型没有返回有效的角色列表 JSON，请再试一次');
  }
  const roles = normalizeRoleItems(rawRoles || [], {existingRoles, includeAppearance});
  const groups = includeGroups
    ? normalizeGroupItems(rawGroups, {parsedRoles: roles, existingRoles, existingGroups, userName})
    : [];
  return {roles, groups, rawCount: (rawRoles || []).length};
}

/** Builds a prompt for 「AI 按想法建群」: turns a free-text wish + existing contacts + persona/lore into ready-to-create groups. */
export function buildGroupIdeaRequest({wish = '', material = '', contacts = [], existingGroups = [], charNames = [], userName = ''} = {}) {
  const userLabel = clip(userName, 60) || '用户';
  const cleanWish = clip(wish, GROUP_SUGGEST_LIMITS.maxWish);
  const contactLines = (Array.isArray(contacts) ? contacts : [])
    .filter(c => c?.name)
    .slice(0, 60)
    .map(c => `- ${clip(c.name, 40)}${c.persona ? `：${clip(c.persona, 120)}` : ''}`);
  const existingGroupList = [...new Set((Array.isArray(existingGroups) ? existingGroups : []).map(n => clip(n, 40)).filter(Boolean))].slice(0, 40);
  const mainChars = [...new Set((Array.isArray(charNames) ? charNames : []).map(n => clip(n, 40)).filter(Boolean))].slice(0, 10);

  const system = [
    '你是手机聊天群组策划助手。请结合用户的想法、当前已有联系人以及提供的人设与世界书资料，匹配并规划最合适的群聊方案。',
    '',
    '只输出一个合法的 JSON 对象（不要输出任何额外说明或前后缀文字），格式为：{"groups": [...], "newRoles": [...]}',
    '',
    '【groups 规则】每项包含：',
    '- name: 群名（简洁自然有生活感，40字内）',
    `- watch: 布尔值。true 表示旁观群（${userLabel}不在群里，例如${mainChars.length ? mainChars.join('、') : '核心角色'}私下的家族群、损友群、工作群）；false 表示${userLabel}自己在群里`,
    `- crowd: 布尔值。true 表示氛围大群（如班级群、公司部门群、学院群、业主群：除了少量具名角色，还允许老师、班长、同学、同事等未建卡路人自然发言，甚至可以明面上只有${userLabel}自己而没有具名成员）；false 表示常规熟人群`,
    `- members: 字符串数组，填群里的具名角色名字。优先严格使用【已有联系人】里的名字；不要把「${userLabel}」自己写进 members，也不要把「辅导员」「同学A」这类泛指路人写进 members。非氛围群至少需要 2 位具名成员；氛围群允许 0 位、1 位或多位具名成员。`,
    '- scene: 群背景与氛围说明（100字内，写清群的氛围、成员关系和常见话题；氛围群请写清常见的背景路人身份）',
    '- reason: 一句话匹配说明（40字内）',
    '',
    '【newRoles 规则】',
    '- 如果用户的想法提到了资料里确实存在的具名人物（如发小、父母、室友），但该人物还不在【已有联系人】中，可以把它列进 newRoles（每项含 name, aliases, gender, relation, persona），并在对应群的 members 里使用同一个 name，方便用户顺带建卡；',
    '- 不要把泛指路人（如老师、班长、同学、同事、路人甲）放进 newRoles，也不要重复放已有联系人。没有需要补建的角色就返回 []。',
    '',
    '其他约束：',
    cleanWish
      ? `- 严格围绕用户的具体想法匹配；如果用户明确只想建 1 个特定群，就只输出 1 个精准群聊（最多不超过 5 个）。`
      : `- 用户未指定具体群，请综合人设与世界书推荐 2–6 个最有代入感的群聊（兼顾${userLabel}在群里的群、旁观群和合适的氛围大群）。`,
    existingGroupList.length ? `- 已有群聊：${existingGroupList.join('、')}，除非用户明确指定，否则不要重复同名群。` : '',
  ].filter(Boolean).join('\n');

  const userParts = [
    cleanWish ? `【用户想建的群】\n${cleanWish}` : '【用户需求】\n请根据现有联系人、人设与世界书，推荐一批最贴合剧情的手机群聊（包含普通群、旁观群和合适的氛围大群）。',
    contactLines.length ? `【已有联系人】\n${contactLines.join('\n')}` : '【已有联系人】\n（暂无联系人，可从资料提取具名角色到 newRoles，或推荐氛围大群）',
    String(material || '').trim() ? `【人设与世界书资料】\n${String(material).trim()}` : '',
  ].filter(Boolean).join('\n\n');

  return [
    {role: 'system', content: system},
    {role: 'user', content: userParts},
  ];
}

/** Parses 「AI 按想法建群」 JSON output into deduplicated groups and optional newRoles to create alongside. */
export function parseGroupIdeaReply(reply, {existingRoles = [], existingContacts = [], existingGroups = [], userName = ''} = {}) {
  const payload = tryParseJsonPayload(reply);
  const rawGroups = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.groups)
      ? payload.groups
      : Array.isArray(payload?.chats)
        ? payload.chats
        : null;
  if (!rawGroups) throw Error('模型没有返回有效的群聊方案 JSON，请再试一次');
  const rawNewRoles = Array.isArray(payload?.newRoles)
    ? payload.newRoles
    : Array.isArray(payload?.roles)
      ? payload.roles
      : [];
  const existingPeople = [
    ...(Array.isArray(existingRoles) ? existingRoles : []),
    ...(Array.isArray(existingContacts) ? existingContacts : []),
  ];
  const newRoles = normalizeRoleItems(rawNewRoles, {existingRoles: existingPeople, includeAppearance: false})
    .filter(r => !r.exists);
  const groups = normalizeGroupItems(rawGroups, {
    parsedRoles: newRoles,
    existingRoles: existingPeople,
    existingGroups,
    userName,
  });
  return {groups, newRoles};
}
