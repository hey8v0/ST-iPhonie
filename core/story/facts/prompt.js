/**
 * The 整理事实 request: the stage's material, the cards it names, the user's notes and the current reflection.
 */
import { getHash } from '../shared/text.js';
import { cardInvolvesPerson, cardMentions, cardTextLength, clip, currentStateFields, describeTransition, effectiveFieldConfidence, effectiveFieldSegments, effectiveFieldValue, effectiveReflectionValue, effectiveRelationshipState, effectiveThreadStatus, factFieldHints, factFieldLimits, factFields, factKindLabels, findCard, isFieldEvidenceStale, isOpenThread, isUserPersonaCard, latestFloor, matchConflictEvidence, overlongFields, segmentsMatchFieldText, selectRelevantCards, storyOrder } from './model.js';
import { buildProtocolExample, describeProtocolRules } from './protocol.js';

export const defaultFactsPrompt = `你是剧情剪辑台的事实整理器。请按摘要材料更新相关事实卡片。

规则：
- 只按材料里明确发生的事更新；不续写、不猜测、不编造。
- 只输出有变化或新增的卡，只写变了的字段；没变的勿写勿抄。补一句写 "add":{"备注":"新句"}。
- 卡片只写现状：现状一两句，性格外貌只写稳定特征，备注只留后续有用的，不超字数；事件经过交给剧情摘要。
- 人物区分客观「处境」（位置/伤势/行动）与内心「心境」（情绪走向、动摇、心结与未出口的想法，50 字内）；仅被口头提及、远程通讯、回忆或计划未来到场的人物，严禁将其「处境」改写为当前主角所在地点。
- 物品「持有者」区分所有权与暂借/送修/调查，借出或送修保留原主归属，仅调查用途不得改为持有者。关系卡「当前关系」只写双方现状，单向态度写进「态度」，分手后回忆往事不得改回相恋；「经历」只记重大共同经历与情感拐点，带楼层锚点（如 第12楼并肩突围），至多保留 5 条用分号隔开；日常琐事勿写。
- 不要在卡片里留“昨天、明晚、刚才”等相对时间或当场动作；时间改楼层锚点，处境只写跨场景状态。
- "请精简"的卡压缩所列字段到字数内（留【】标记）。"用户填写"的字段不动，除非明确推翻。
- 目标或心境换了直接写新值，旧值自动记进“经过”，不用自写“曾经”。“经过”等元信息只读勿改回。
- 现状字段只写明确事实；说法猜测进备注标【声称】【猜测】【某某认为】，推翻标【已推翻】，隐情标【只有某某知道】【秘密】。人物（含主角）认知区分已知与未知边界，禁止告知不等于已知，部分告知只记已告知部分（揭开写 null）；偏好写稳定喜好禁忌。
- 关键变更可附简短证据 "evidence":{"字段":"第N楼关键原句/动作(30字内)"}；若尚属人物自述或推测，可标 "confidence":"claim|guess" 或 "fieldConfidence":{"字段":"guess"}（明确实锤可省略）。
- 难辨真假的矛盾不改字段，写进 conflicts。
- 按名对应已有卡，换称呼进 aliases；不常直呼的设定线索物品可加 "triggers":["场景词"]。确认同体的代称马甲写 merge；同名不同类分建卡，存疑写 conflicts（field 填“身份”）。
- 重要跨卡关联（持有、签署、密谋、属于、藏于、约定等）可顺带记 "relations":[{"target":"对方卡名","rel":"关系词"}]（每卡至多 6 条，只写明确事实，取消关联把 rel 写 null）。
- 地点卡（place）支持任意层级嵌套：若地点位于更大地点内，在 fields.所属 写上级地点名或路径（如 "青丘城" 或 "大梁 → 青丘城 → 城西街"），顶级大地点留空。
- 死亡、了结、永久离场进 retired；已结束卡仅明确复活归来重启才进 revived。便签只读。
- 伏笔约定任务记 thread（未了/已了/失效），可记起因与结果楼层，了结改状态勿删。
- reflection 各一两句：mainline 主线，arcs 弧线，tensions 信息差（揭开写 null）；推测标【推测】。
- ${describeProtocolRules({ deep: false })}
- 只输出一个 <factCards> JSON 块，无解释无围栏。

字段说明：
{{fields}}

当前反思：
{{reflection}}

相关卡片（JSON）：
{{cards}}

未了的线索：
{{threads}}

用户便签：
{{notes}}

材料：
{{material}}

输出格式：
（仅示意结构，切勿照抄示例卡名，无变化的键可省略）
<factCards>
${buildProtocolExample({ deep: false })}
</factCards>`;

const responseRules = '最终只交一个严格 JSON 对象，检查括号配对，不重复示例。无变化写 {"cards":[],"noChange":true}。较新且可靠的字段证据优先，旧材料只补历史。';
const responseRulesWithEnrichment = '先输出一个完整的 <factCards> 严格 JSON 块（检查括号配对，不重复示例，无变化写 {"cards":[],"noChange":true}）；若用户消息末尾附有【可选增量摘要结构增强】或【可选知情变化增强】且输出余量充足，可在 </factCards> 之后追加一个可选的 <summaryEnrichment> JSON 块（若无补充可直接省略，不影响 <factCards>）。较新且可靠的字段证据优先，旧材料只补历史。';
export const factsSystemPrompt = '你是剧情剪辑台的事实整理器。只根据提供的材料更新事实卡片，不续写剧情，不扮演角色，不编造材料里没有的事。每张卡只写变了的字段，不要抄没变的内容。输出一个 <factCards> 块，不要解释或 Markdown 代码围栏。' + responseRules;
export const factsSystemPromptWithEnrichment = '你是剧情剪辑台的事实整理器。只根据提供的材料更新事实卡片，不续写剧情，不扮演角色，不编造材料里没有的事。每张卡只写变了的字段，不要抄没变的内容。不要解释或 Markdown 代码围栏。' + responseRulesWithEnrichment;
export const factsSystemPromptCustomProtocol = '你是剧情剪辑台的事实整理器。只根据提供的材料更新事实卡片，不续写剧情，不扮演角色，不编造材料里没有的事。严格遵守用户消息中指定的输出格式与协议，不要擅自添加未要求的标签、解释或 Markdown 代码围栏。' + responseRules;

// Every default this prompt has had (hash:length of the text), the current one included. A chat or a saved configuration
// keeps the text of its day; that is not a choice anyone made, so it reads as the current default and rule changes
// reach it. A changed default goes on this list; the saved text is not rewritten.
const promptKey = value => { const source = String(value || '').replace(/\r\n/g, '\n').trim(); return `${getHash(source)}:${source.length}`; };
const stockFactsPrompts = new Set(['4f89005e:1189', '02c88bcf:1382', '61dd7e4f:1517', '3a6ad119:1481', '305999cd:1319', '3797ebcb:1255', 'a73972b8:1170', '90fbac11:1066', '413617db:677', '48a8f240:1301', '9d6a1f4a:1392', 'd2e8fb94:1698', 'da011938:1761', 'fa66d36a:2092', '0c223585:2137', promptKey(defaultFactsPrompt)]);
export const isStockFactsPrompt = value => stockFactsPrompts.has(promptKey(value));
export const effectiveFactsPrompt = saved => !String(saved || '').trim() || isStockFactsPrompt(saved) ? defaultFactsPrompt : String(saved);

export function describeFactFields() {
    return Object.entries(factFields).filter(([kind]) => kind !== 'note').map(([kind, fields]) =>
        `- ${kind}（${factKindLabels[kind]}）：${fields.map(key => `${key}（${factFieldLimits[kind][key]} 字内）=${factFieldHints[kind][key]}`).join('；')}`).join('\n');
}

function promptFieldValue(card, key) {
    if (card?.kind === 'thread' && key === '状态') return effectiveThreadStatus(card);
    if (card?.kind === 'relationship' && key === '当前关系' && isFieldEvidenceStale(card, '当前关系')) {
        const rel = effectiveRelationshipState(card);
        if (rel.recovered && rel.value) return rel.value;
        return rel.pendingCheck ? '待核查' : '';
    }
    return effectiveFieldValue(card, key);
}

export function cardForPrompt(card) {
    const result = { kind: card.kind, name: card.name };
    if (card.aliases.length) result.aliases = card.aliases;
    if (card.triggers?.length) result.triggers = card.triggers;
    if (card.relations?.length) result.relations = card.relations;
    if (card.confidence && card.confidence !== 'fact') result.confidence = card.confidence;
    const validEntries = (factFields[card.kind] || [])
        .map(key => [key, promptFieldValue(card, key)])
        .filter(([, val]) => val);
    const validKeySet = new Set(validEntries.map(([key]) => key));
    const nonFactConf = Object.fromEntries(
        (factFields[card.kind] || [])
            .filter(key => validKeySet.has(key) && !isFieldEvidenceStale(card, key))
            .map(key => [key, effectiveFieldConfidence(card, key)])
            .filter(([, lvl]) => lvl && lvl !== 'fact'),
    );
    if (Object.keys(nonFactConf).length) result.fieldConfidence = nonFactConf;
    result.fields = Object.fromEntries(validEntries);
    if (card.userFields.length) result['用户填写'] = card.userFields;
    if (card.status === 'retired') result['已结束'] = true;
    const past = storyOrder(card.timeline)
        .map(item => ({ item, desc: describeTransition(item, { max: 20, card }) }))
        .filter(({ desc }) => Boolean(desc))
        .slice(-2);
    if (past.length) result['经过'] = past.map(({ item, desc }) => `${item.floor != null ? `第 ${item.floor} 楼 ` : ''}${desc}`);
    const overlong = overlongFields(card);
    if (overlong.length) result['请精简'] = overlong;
    return result;
}

// A named card the request has no more room for: what is the case now, enough to tell what changed.
function briefCard(card) {
    const result = { kind: card.kind, name: card.name };
    if (card.aliases.length) result.aliases = card.aliases;
    const state = (card.kind === 'thread' ? ['内容', '状态'] : currentStateFields[card.kind] || []).filter(key => promptFieldValue(card, key));
    const keys = state.length ? state : factFields[card.kind].filter(key => promptFieldValue(card, key)).slice(0, 1);
    result.fields = Object.fromEntries(keys.map(key => [key, clip(promptFieldValue(card, key), factFieldLimits[card.kind]?.[key] || 60)]));
    if (card.userFields.length) result['用户填写'] = card.userFields;
    if (card.status === 'retired') result['已结束'] = true;
    return result;
}
// A long card the material does not name, along only to be rewritten: the fields past their limit.
const rewriteOnly = card => {
    const keys = overlongFields(card);
    return { kind: card.kind, name: card.name, fields: Object.fromEntries(keys.map(key => [key, promptFieldValue(card, key)])), '请精简': keys };
};

// How much of a request the cards may take. The first card always goes whole.
const cardsBudget = 8000;
const threadRows = 40;
const directoryRows = 40;

// One-line index entry for an active card not sent as JSON (Orient): lets the model recognize aliases/pronouns and avoid duplicate cards.
export function directoryRow(card) {
    const firstKey = (currentStateFields[card.kind] || []).find(key => promptFieldValue(card, key)) || factFields[card.kind].find(key => promptFieldValue(card, key));
    const gist = firstKey ? `：${clip(promptFieldValue(card, firstKey), 28)}` : '';
    const aliases = card.aliases.length ? `（${clip(card.aliases.join('、'), 24)}）` : '';
    return `- [${factKindLabels[card.kind]}] ${card.name}${aliases}${gist}`;
}

export function buildFactsPrompt(facts, material, { template = defaultFactsPrompt, maxCards = facts.settings?.maxCards || 40, timeContext = '', directory = false, userName = '', mode = 'smart', allowEnrichmentBlock = false } = {}) {
    const nonNotes = facts.cards.filter(card => card.kind !== 'note');
    const cleanUser = String(userName || '').trim();
    // Only what the material names goes whole, most named first; plus the active user persona card when present, and relationships whose two parties are both in the material.
    const directNamed = selectRelevantCards(nonNotes, material, { max: maxCards, includeNotes: false, namedOnly: true });
    const userCards = !cleanUser || !String(material || '').trim() ? []
        : nonNotes.filter(card => card.status === 'active' && isUserPersonaCard(card, cleanUser) && !directNamed.includes(card));
    const namedPeople = nonNotes.filter(card => card.kind === 'person' && (cardMentions(card, material) > 0 || userCards.includes(card)));
    const coRelationships = namedPeople.length < 2 ? [] : nonNotes.filter(card => card.status === 'active' && card.kind === 'relationship'
        && !directNamed.includes(card) && namedPeople.filter(person => cardInvolvesPerson(person, card)).length >= 2);
    const named = [...directNamed, ...userCards, ...coRelationships].slice(0, Math.max(1, maxCards));
    let used = 0;
    const fits = shown => { const length = JSON.stringify(shown).length; if (used && used + length > cardsBudget) return false; used += length; return true; };
    const relevant = [], shown = [];
    for (const card of named) { const whole = cardForPrompt(card); relevant.push(card); shown.push(fits(whole) ? whole : briefCard(card)); }
    // Up to two long cards the material does not name come along to be rewritten shorter, so cards do not keep
    // growing (a 整理 rewrites and merges; it does not only append). When the request is full they wait.
    const namedIds = new Set(named.map(card => card.id));
    const long = facts.cards.filter(card => card.status === 'active' && card.kind !== 'note' && !namedIds.has(card.id) && overlongFields(card).length)
        .sort((a, b) => cardTextLength(b) - cardTextLength(a)).slice(0, 2);
    for (const card of long) { const fields = rewriteOnly(card); if (fits(fields)) { relevant.push(card); shown.push(fields); } }
    const notes = facts.cards.filter(card => card.status === 'active' && card.kind === 'note' && card.fields.内容);
    const reflection = ['mainline', 'arcs', 'tensions']
        .map(key => [key, effectiveReflectionValue(facts, key)])
        .filter(([, val]) => val)
        .map(([key, val]) => `${{ mainline: '主线', arcs: '弧线', tensions: '信息差' }[key]}：${val}`).join('\n') || '（还没有）';
    const relevantIds = new Set(relevant.map(card => card.id));
    // Other open threads, the most recent first: enough to close one by name.
    const openThreads = facts.cards.filter(card => isOpenThread(card) && !relevantIds.has(card.id))
        .map((card, index) => ({ card, index })).sort((a, b) => latestFloor(b.card) - latestFloor(a.card) || a.index - b.index).map(({ card }) => card);
    const threadIds = new Set(openThreads.map(card => card.id));
    const threadRow = card => {
        const content = effectiveFieldValue(card, '内容');
        const participants = effectiveFieldValue(card, '参与者');
        return `- ${card.name}${content ? `：${clip(content, 40)}` : ''}${participants ? `（${clip(participants, 30)}）` : ''}`;
    };
    const otherActive = !directory ? [] : nonNotes.filter(card => card.status === 'active' && !relevantIds.has(card.id) && !threadIds.has(card.id))
        .sort((a, b) => latestFloor(b) - latestFloor(a));
    const directoryText = otherActive.length
        ? [...otherActive.slice(0, directoryRows).map(directoryRow), ...(otherActive.length > directoryRows ? [`另有 ${otherActive.length - directoryRows} 张`] : [])].join('\n')
        : '';
    const replacements = {
        fields: describeFactFields(),
        reflection,
        cards: shown.length ? `[\n${shown.map(item => JSON.stringify(item)).join(',\n')}\n]` : '（还没有相关卡片，请按材料新建）',
        threads: openThreads.length ? [...openThreads.slice(0, threadRows).map(threadRow), ...(openThreads.length > threadRows ? [`另有 ${openThreads.length - threadRows} 条`] : [])].join('\n') : '（没有别的）',
        notes: notes.length ? notes.map(card => `- ${card.name}：${card.fields.内容}`).join('\n') : '（无）',
        material: String(material || '').trim(),
    };
    let prompt = String(template || defaultFactsPrompt);
    const usingStockTemplate = isStockFactsPrompt(prompt);
    if (mode === 'compat' && usingStockTemplate) {
        prompt = prompt
            .replace(describeProtocolRules({ deep: false }), describeProtocolRules({ deep: false, compat: true }))
            .replace(buildProtocolExample({ deep: false }), buildProtocolExample({ deep: false, compat: true }));
    }
    if (allowEnrichmentBlock && usingStockTemplate) {
        prompt = prompt.replace(
            '- 只输出一个 <factCards> JSON 块，无解释无围栏。',
            '- 必须先输出一个完整 <factCards> JSON 块（无解释无围栏）；若末尾附有可选增强清单且余量充足，可在 </factCards> 后追加一个可选 <summaryEnrichment> JSON 块，否则省略。',
        );
    }
    for (const [key, value] of Object.entries(replacements)) prompt = prompt.replaceAll(`{{${key}}}`, value);
    if (directoryText) {
        const block = `已有其他卡片（只读名录，供核对重名与代称；没变化不要输出）：\n${directoryText}`;
        prompt = prompt.includes('\n材料：') ? prompt.replace('\n材料：', `\n${block}\n\n材料：`) : `${prompt}\n\n${block}`;
    }
    if (!String(template || '').includes('{{material}}')) prompt += `\n\n材料：\n${replacements.material}`;
    const userContext = cleanUser ? `当前主角／玩家角色：${cleanUser}（材料里的“你/我”若指主角，对应其人物卡）` : '';
    const header = [timeContext, userContext].filter(Boolean).join('\n');
    const customForbidsXml = !usingStockTemplate && (
        /(?:严禁|不要|禁止|切勿|勿)[^，,。！？!?\n]{0,12}(?:XML|标签)/i.test(prompt)
        || (/纯\s*JSON/i.test(prompt) && !/<factCards>/i.test(prompt))
    );
    const effectiveAllowEnrichment = Boolean(
        allowEnrichmentBlock
        && !customForbidsXml
        && (usingStockTemplate || /<summaryEnrichment>/i.test(prompt)),
    );
    const resolvedSystemPrompt = customForbidsXml
        ? factsSystemPromptCustomProtocol
        : (effectiveAllowEnrichment ? factsSystemPromptWithEnrichment : factsSystemPrompt);
    return {
        prompt: [header, prompt].filter(Boolean).join('\n\n'),
        systemPrompt: resolvedSystemPrompt,
        cardIds: relevant.map(card => card.id),
    };
}

export const defaultDeepFactsPrompt = `你是剧情剪辑台的全局记忆对账器（深度整理与跨章巩固）。下面是一段阶段总结背景，以及目前记录的全部在场事实卡片。请对整套卡片做一次全局对账、合卡、冲突复核与跨章提纯。

规则：
- 只输出需要合并、裁决、退场、修正或精简的内容；没问题、没变化的卡片和字段一律不要输出。
- 合并重复与马甲（merge）：结合下方「疑似重复／马甲候选」检查全部卡片；早期代称、马甲或重复建卡经剧情确认与另一张同类型卡是同一对象时，写进 "merge":[{"into":"保留卡名","from":"被并入卡名"}]；拿不准是否同一对象时写进 conflicts（field 填“身份”）。
- 冲突自动复核（resolveConflicts）：仅针对下方「待裁决冲突清单」中标明「已附原文证据」的条目，结合「原文证据核查」核实；只有原文片段已明确实锤时才写进 "resolveConflicts":[{"name":"卡名","field":"字段","verdict":"accept|dismiss","value":"裁决后新值(须与原文吻合，可选)","reason":"第N楼原文依据"}]（accept 采用新值并升为实锤，dismiss 保留原记录）；未附原文证据、涉及“身份”或原文仍存疑的冲突切勿写进 resolveConflicts，留给用户裁决。
- 清退龙套与沉睡线索（retired / 线索状态）：早已离场、“最后提及”远早于当前楼层、且不牵涉任何未了线索的路人或一次性道具，写进 retired（数据保留，以后点名仍能找回）；主要角色、重要关系与核心设定不要退场。核查下方「长期沉睡线索提醒」，已在剧情里悄然兑现、了结或失效的把线索状态改为 已了 或 失效。
- 消除时间腐败、跨章提纯与置信度升级（cards）：
  - 清除残留的“昨天、明晚、三天前、正在做某动作”等过期字眼，改为楼层锚点或当下跨场景状态；已揭开的误解或隐情及时更新人物「认知」（彻底解除写 null）；标了"请精简"的字段压缩到字数内（留【】标记）；标了"用户填写"的字段不动。
  - 提纯人物「心境」与关系「经历」：精炼跨章后已过时的情绪；关系「经历」合并琐碎片段，只保留至多 5 条最具决定性的带楼层拐点。
  - 核对标有 confidence/fieldConfidence 为 guess 或 claim 的卡片与字段：若原文核查或阶段进展已实锤，修正内容并将对应置信度升级为 "fact"；若已证伪则改写或清除。
- 原文证据纠错：若下方附有「原文证据核查」，当摘要缩写导致人物认知、心境、物品归属、现状或线索起因／结果与原文出入时，以原文片段为准纠错并可补充简短 "evidence"；若原文自身前后矛盾则写进 conflicts。
- 补充触发词与关键关联（triggers / relations）：名字不常被直呼的设定、线索、物品，可补 2–4 个场景触发词；有明确跨卡归属、签署、密谋或因果关系的卡片，可补 "relations":[{"target":"对方卡名","rel":"关系词"}]；零散子地点应在 fields.所属 中挂到对应上级地点下（支持任意层级路径）。
- 场记反思（reflection）：各一两句，没变省略或留空——mainline 当前主线，arcs 人物弧线变化，tensions 当前关键信息差（谁还被瞒着什么重要事；已揭开写 null）；推测标【推测】。便签（note）只读勿改。
- ${describeProtocolRules({ deep: true })}
- 只输出一个 <factCards> JSON 块，不要解释或代码围栏。

字段说明：
{{fields}}

当前反思：
{{reflection}}

全部在场卡片（JSON）：
{{cards}}

未了的线索：
{{threads}}

用户便签：
{{notes}}

近期阶段背景：
{{material}}

输出格式：
（仅示意结构，切勿照抄示例卡名，无变化的键可省略）
<factCards>
${buildProtocolExample({ deep: true })}
</factCards>`;

export const deepFactsSystemPrompt = '你是剧情剪辑台的全局记忆对账器。请核对全部在场事实卡片，合并确认同体的重复/马甲卡，结合原文证据自动复核可实锤的冲突，清退早已离场且无伏笔的龙套与过期线索，提纯人物心境、关系经历与置信度，清理残留的相对时间和超长字段，更新信息差与主线反思。只输出有变化的部分，输出一个 <factCards> JSON 块，不要解释或代码围栏。' + responseRules + '长期未提及不能证明线索已了结，相似不能证明同一身份。';

const deepCardsBudget = 12000;

function cardForDeepPrompt(card) {
    const base = cardForPrompt(card);
    const last = latestFloor(card);
    if (last >= 0) base['最后提及'] = `第 ${last} 楼`;
    const evEntries = [];
    for (const [k, item] of Object.entries(card.fieldEvidence || {})) {
        if (evEntries.length >= 3) break;
        if (!item || isFieldEvidenceStale(card, k) || !(k in (base.fields || {}))) continue;
        if (Array.isArray(card.userFields) && card.userFields.includes(k)) continue;
        if (Array.isArray(item.segments) && item.segments.length) {
            if (!segmentsMatchFieldText(card.fields?.[k], item.segments)) continue;
            const validSegs = effectiveFieldSegments(card, k).filter(seg => seg.quote || seg.floor != null);
            if (!validSegs.length) continue;
            const latestSeg = validSegs.at(-1);
            const label = `${latestSeg.floor != null ? `第${latestSeg.floor}楼:` : ''}${clip(latestSeg.quote || latestSeg.text || '', 24)}`;
            if (label) evEntries.push([k, label]);
            continue;
        }
        if (item.stale === true) continue;
        const label = `${item.floor != null ? `第${item.floor}楼:` : ''}${clip(item.quote || '', 24)}`;
        if (label) evEntries.push([k, label]);
    }
    if (evEntries.length) base.evidence = Object.fromEntries(evEntries);
    return base;
}

export function buildDeepFactsPrompt(facts, material, { stableFloor = null, stageRange = null, currentFloor = facts.lastIntegratedFloor, timeContext = '', evidence = [], duplicateHints = [], openConflicts = null, dormantFloorGap = 25, userName = '', mode = 'smart' } = {}) {
    const active = facts.cards.filter(card => card.status === 'active' && card.kind !== 'note')
        .sort((a, b) => overlongFields(b).length - overlongFields(a).length || latestFloor(b) - latestFloor(a));
    let used = 0, briefCount = 0;
    const fits = item => { const length = JSON.stringify(item).length; if (used && used + length > deepCardsBudget) return false; used += length; return true; };
    const shown = active.map(card => {
        const whole = cardForDeepPrompt(card);
        if (fits(whole)) return whole;
        briefCount++;
        const brief = briefCard(card);
        const last = latestFloor(card);
        if (last >= 0) brief['最后提及'] = `第 ${last} 楼`;
        return brief;
    });
    const openThreads = facts.cards.filter(isOpenThread)
        .sort((a, b) => latestFloor(b) - latestFloor(a));
    const threadRow = card => {
        const content = effectiveFieldValue(card, '内容');
        const participants = effectiveFieldValue(card, '参与者');
        return `- ${card.name}${content ? `：${clip(content, 40)}` : ''}${participants ? `（${clip(participants, 30)}）` : ''}`;
    };
    const notes = facts.cards.filter(card => card.status === 'active' && card.kind === 'note' && card.fields.内容);
    const reflection = ['mainline', 'arcs', 'tensions']
        .map(key => [key, effectiveReflectionValue(facts, key)])
        .filter(([, val]) => val)
        .map(([key, val]) => `${{ mainline: '主线', arcs: '弧线', tensions: '信息差' }[key]}：${val}`).join('\n') || '（还没有）';
    const replacements = {
        fields: describeFactFields(),
        reflection,
        cards: shown.length ? `[\n${shown.map(item => JSON.stringify(item)).join(',\n')}\n]` : '（暂无在场卡片）',
        threads: openThreads.length ? openThreads.slice(0, threadRows).map(threadRow).join('\n') : '（没有未了线索）',
        notes: notes.length ? notes.map(card => `- ${card.name}：${card.fields.内容}`).join('\n') : '（无）',
        material: String(material || '').trim() || '（暂无阶段总结，请仅对现有卡片做去重、精简、冲突复核与过期清理）',
    };
    let prompt = defaultDeepFactsPrompt;
    if (mode === 'compat') {
        prompt = prompt
            .replace(describeProtocolRules({ deep: true }), describeProtocolRules({ deep: true, compat: true }))
            .replace(buildProtocolExample({ deep: true }), buildProtocolExample({ deep: true, compat: true }));
    }
    for (const [key, value] of Object.entries(replacements)) prompt = prompt.replaceAll(`{{${key}}}`, value);

    const auxBlocks = [];
    const validDuplicates = (Array.isArray(duplicateHints) ? duplicateHints : [])
        .map(item => ({ cardA: item?.cardA || item?.a, cardB: item?.cardB || item?.b, similarity: item?.similarity, method: item?.method }))
        .filter(item => item.cardA?.name && item.cardB?.name)
        .slice(0, 6);
    if (validDuplicates.length) {
        auxBlocks.push(`疑似重复／马甲候选（仅作合并线索，请结合剧情核实；确为同体写进 merge，拿不准留待人工）：\n${validDuplicates.map(item => `- [${factKindLabels[item.cardA.kind] || item.cardA.kind}] 「${item.cardA.name}」 ↔ 「${item.cardB.name}」（相似度 ${Number(item.similarity || 0).toFixed(2)}，${item.method === 'embedding' ? '语义相近' : '名称/描述高度重合'}）`).join('\n')}`);
    }

    const validEvidence = (Array.isArray(evidence) ? evidence : []).filter(item => item && Number.isInteger(item.floor) && item.text);
    const activeConflicts = (Array.isArray(openConflicts) ? openConflicts : (facts.conflicts || []).filter(item => item?.status === 'open'))
        .filter(item => item && item.name && item.says)
        .slice(0, 8);
    const verifiableConflicts = [];
    const deferredConflicts = [];
    for (const item of activeConflicts) {
        const card = facts.cards?.find(c => c.id === item.cardId) || findCard(facts.cards || [], item.name);
        const matched = matchConflictEvidence(item, card, validEvidence);
        if (matched.length && item.field !== '身份' && item.field !== '恢复' && item.field !== '结束') {
            verifiableConflicts.push({ item, floors: matched.map(m => m.floor) });
        } else {
            deferredConflicts.push(item);
        }
    }
    if (activeConflicts.length) {
        const formatConflictRow = (item, tag = '') => `- 「${item.name}」· ${item.field || '备注'}${item.floorTo != null ? `（第 ${item.floorTo} 楼附近）` : ''}${tag}：原记录="${clip(item.current || '（空）', 48)}" vs 新说法="${clip(item.says, 64)}"`;
        const lines = [];
        if (verifiableConflicts.length) {
            lines.push('【已附原文证据·可实锤结案】');
            for (const { item, floors } of verifiableConflicts) {
                lines.push(formatConflictRow(item, ` [可查原文：第 ${floors.join('、')} 楼]`));
            }
        }
        if (deferredConflicts.length) {
            lines.push('【暂缺原文证据或需人工裁决·请勿写进 resolveConflicts】');
            for (const item of deferredConflicts) {
                lines.push(formatConflictRow(item));
            }
        }
        auxBlocks.push(`待裁决冲突清单（仅对已附原文证据的条目结合下方原文片段核实；若可实锤写进 resolveConflicts 并写明依据楼层，无原文实锤或涉及“身份”则不动）：\n${lines.join('\n')}`);
    }

    const dormantThreads = Number.isInteger(currentFloor) && currentFloor >= dormantFloorGap
        ? openThreads.filter(card => {
            const last = latestFloor(card);
            return last >= 0 && (currentFloor - last) >= dormantFloorGap;
        }).slice(0, 8)
        : [];
    if (dormantThreads.length) {
        auxBlocks.push(`长期沉睡线索提醒（距当前已超 ${dormantFloorGap} 楼未推进，请核查是否已在剧情中悄然了结或失效）：\n${dormantThreads.map(card => {
            const content = effectiveFieldValue(card, '内容');
            return `- ${card.name}（最后提及第 ${latestFloor(card)} 楼${content ? `：${clip(content, 36)}` : ''}）`;
        }).join('\n')}`);
    }

    if (validEvidence.length) {
        auxBlocks.push(`原文证据核查（摘要若有缩写歧义或失真，以以下原文片段为准纠错与裁决冲突）：\n${validEvidence.map(item => `- 第 ${item.floor} 楼${item.role || '正文'}${item.reason ? `（${item.reason}）` : ''}：${item.text}`).join('\n')}`);
    }

    if (auxBlocks.length) {
        const joinedAux = auxBlocks.join('\n\n');
        prompt = prompt.includes('\n近期阶段背景：')
            ? prompt.replace('\n近期阶段背景：', `\n${joinedAux}\n\n近期阶段背景：`)
            : `${prompt}\n\n${joinedAux}`;
    }

    const cleanUser = String(userName || '').trim();
    const header = [
        timeContext,
        cleanUser ? `当前主角／玩家角色：${cleanUser}` : '',
        Number.isInteger(currentFloor) && currentFloor >= 0 ? '批量摘要已消费至第 ' + currentFloor + ' 楼（仅为整理进度）' : '',
        Number.isInteger(stableFloor) && stableFloor >= 0 ? '聊天最新稳定楼层 ' + stableFloor : '',
        stageRange ? '本批阶段背景 ' + stageRange : '',
        validEvidence.length ? '本批原文楼层 ' + validEvidence.map(e => e.floor).join('、') : '',
        '事实字段最晚记录楼层 ' + active.reduce((max, card) => Math.max(max, ...Object.values(card.asOf || {}).filter(Number.isInteger)), -1).toString().replace(/^-1$/, '未知'),
        '反思来源楼层 ' + (Object.entries(facts.reflection?.asOf || {}).map(([k,v]) => k + '=' + v).join('、') || '未知'),
    ].filter(Boolean).join('\n');
    return {
        prompt: [header, prompt].filter(Boolean).join('\n\n'),
        systemPrompt: deepFactsSystemPrompt,
        cardIds: active.map(card => card.id),
        briefCount,
        evidenceFloors: validEvidence.map(item => item.floor),
        duplicateHintCount: validDuplicates.length,
        openConflictCount: activeConflicts.length,
        verifiableConflictCount: verifiableConflicts.length,
        dormantThreadCount: dormantThreads.length,
    };
}
