import { createDefaultFacts } from '../facts/model.js';
import { defaultFactsPrompt } from '../facts/prompt.js';
import { createEmptySummaryOverlay } from '../veins/summary-events.js';
import { SMART_ENHANCE_MIGRATION_VERSION } from '../core/config-sync.js';

export function createDefaultConfiguration({
    memoryStrategies,
    workflowModes,
    stageSourceModes,
    extensionPromptRoles,
    defaultGenerationTargets,
    injectionKey,
} = {}) {
    const blockTypes = {
        STORY: 'story',
        STAGE: 'stage',
        EPIC: 'epic',
        // Not a summary: a task kind for 整理事实 (see src/facts).
        FACTS: 'facts',
    };
    
    const memoryRecordStatuses = {
        SOURCE: 'source',
        COVERED: 'covered',
        SAVED: 'saved',
        INJECTED: 'injected',
        ARCHIVED: 'archived',
        STALE: 'stale',
        DRAFT: 'draft',
    };
    
    const areaPresetScopes = {
        SCAN: 'scan',
        AUTOMATION: 'automation',
        API: 'api',
        PROMPTS: 'prompts',
        TURN: 'turnSummary',
        INJECTION: 'injection',
        VECTOR: 'vectorMemory',
    };
    
    const tableSchemaScopes = {
        CHAT: 'chat',
        CHARACTER: 'character',
        GLOBAL: 'global',
    };
    
    
    const turnProcessingModes = {
        SUMMARY: 'summary',
        TABLE: 'table',
        BOTH: 'both',
    };
    
    const inlinePromptKeys = {
        RP_STATE: `${injectionKey}_rp_state`,
        SUMMARY: `${injectionKey}_inline_summary`,
        TABLE: `${injectionKey}_inline_table`,
    };
    
    const defaultInlineSummaryPrompt = `## 古法摘要
紧接正文写一块，再放其他文后栏目。标题按实填，六栏依次换行，无事写“无”，不明写“未知”。仅写文时的副镜可新增场外事实。猜测、建议和未选分支不入档。
在场角色只写本轮实际物理在场的角色，口头提及、远程通讯、回忆或计划到场的人物不写入。涉及时间时写明具体日期或章段，避免模糊的“今天/昨天”。

<bakemono>
<details>
<summary>📋 剧情摘要</summary>
【☆『第x章：章节名』★日期-星期-时间★地点/小地点-☀️天气|在场角色☆】

➤ 🎬 【场记打板】
按时间记谁因何做了什么、结果与进度。转述标来源。

➤ 🎙️ 【高光收音】
> “值得记住的原话” —— [姓名·话语或心声]

➤ 📌 【连戏记录】
会延续的变化，注明归属、期限或进度。履约、改期、取消、恢复也更新。

➤ 🌍 【副镜监视器】
[地点 | 居民] 零至两条。顺着居民的日程写新鲜事或场外进展，没变化写“无”。发生过就算数，谁知道另算。

➤ 🪢 【剧本暗线】
本轮新立、推进、解决的线索与未完事项，能追溯就标起始章。

➤ 💡 【第四面墙】
记录已确立的隐情、谁知情、谁误解。遵守限知范围。
</details>
</bakemono>`;
    
    const defaultInlineTablePrompt = `请在本次回复正文结束后，额外输出表格修改块。正文仍然正常扮演，不要为了填表牺牲正文质量。
    
    硬性规则：
    - 只根据本轮回复中真实发生的内容填写。
    - 只允许修改“可写且允许 AI 修改”的表。
    - 只读表只能作为参考，禁止 insertRow/updateRow/deleteRow。
    - 如果没有表格修改，输出空的 <tableEdit></tableEdit>。
    - 输出必须包含 <tableThink> 和 <tableEdit>。
    
    <当前表格数据>
    {{tableData}}
    </当前表格数据>
    
    <表格规则>
    {{tableGuide}}
    </表格规则>
    
    <tableThink>简要说明为什么要修改这些表。</tableThink>
    <tableEdit>
    insertRow(tableIndex, {"0":"值"})
    updateRow(tableIndex, rowIndex, {"0":"新值"})
    deleteRow(tableIndex, rowIndex)
    </tableEdit>`;
    
    const legacyInjectionTemplate = `【剧情剪辑台：长期剧情记忆】
以下内容是已经压缩整理过的剧情记忆。请把它当作已发生事实与长期线索参考，不要复述给用户，也不要替代当前回合正文。

{{memory}}`;

    const defaultInjectionTemplate = `<剧情记忆>
以下是这个世界已经发生的故事，以及延续至今的事实。

人物拥有各自的经历、认知与记忆。这些过往构成了他们今日的关系、习惯、情感与判断，也可能在往后的生活中继续产生影响。

历史记录保留事件发生时的情境。其中的人物、地点、动作、情绪与临时状态属于相应的历史时刻。已经发生变化的事实，以当前时间线上最新有效的状态为准。

不同人物所知的事情可能并不相同。人物依据自身亲历、获知的信息及合理推断认识这个世界，尚未得知的秘密仍然属于未知。

{{memory}}

这些经历已经存在于人物的生活之中。

熟悉的人可以自然地拥有默契，经历过的事情可以留下习惯、顾虑、期待与改变，曾经说过的话也可能在合适的时候被想起。

记忆无需每次都浮现在意识表面，也无需特意向读者证明人物记得什么。是否想起、谈及、隐瞒、追问或付诸行动，取决于此刻的情境、人物自身以及正在发生的互动。

当人物主动追忆或谈论往事时，可以依据已有经历自然展开，保留具体的细节与当时的情感。

故事仍在继续。请从当前正在发生的情境中自然延续。
</剧情记忆>`;
    
    const defaultTurnSummaryPrompt = `你是剧情剪辑台的正文摘要器。请只基于下面刚刚结束的一轮聊天正文生成可入档的本轮摘要。

要求：
- 不续写剧情，不扮演角色，不添加原文没发生的事。猜测、建议和未选分支不入档。
- 标题按实填，六栏依次换行，无事写“无”，不明写“未知”。
- 角色栏只写本轮实际物理在场的角色，口头提及、远程通讯、回忆或计划到场的人物不写入。
- 涉及时间尽量写明具体日期或章段，避免模糊的“今天/昨天”。
- 输出必须放在 <summaryDraft></summaryDraft> 中。

<summaryDraft>
【☆『{{suggestedTitle}}』★日期-星期-时间（不明写未知）★{{sourceRange}}★地点/小地点-☀️天气|本轮在场角色☆】

➤ 🎬 【场记打板】
按时间记谁因何做了什么、结果与进度。转述标来源。

➤ 🎙️ 【高光收音】
> “值得记住的原话” —— [姓名·话语或心声]

➤ 📌 【连戏记录】
会延续的变化，注明归属、期限或进度。履约、改期、取消、恢复也更新。

➤ 🌍 【副镜监视器】
[地点 | 居民] 仅整理原文已发生的场外进展，没变化写“无”。

➤ 🪢 【剧本暗线】
本轮新立、推进、解决的线索与未完事项，能追溯就标起始章。

➤ 💡 【第四面墙】
记录已确立的隐情、谁知情、谁误解。遵守限知范围。
</summaryDraft>

待摘要正文：
{{blocks}}`;
    
    const defaultMissingSummaryPrompt = `你是剧情剪辑台的缺失摘要补写器。请为每个缺少摘要的助手楼层分别补写一个剧情摘要。

硬性要求：
- 只总结该楼层已发生的正文，不续写、不扮演、不新增事件。猜测、建议和未选分支不入档。
- 每个楼层独立输出，保留原楼层数字分隔符，只输出一个完整的 <bakemono>...</bakemono> 块，不要输出 <summaryDraft>、寒暄、解释或 Markdown 代码围栏。
- 标题使用原楼层号 + 本楼短标题（例如“第123楼：雨夜重逢”），不要猜章节号。六栏依次换行，无事写“无”，不明写“未知”。
- 角色栏只写本楼实际物理在场的角色，口头提及、远程通讯或回忆人物不写入。涉及时间尽量写明具体日期。

每个楼层严格使用以下格式：
===楼层#原楼层数字===
<bakemono>
<details>
<summary>📋 剧情摘要</summary>
【☆『第原楼层数字楼：本楼短标题』★日期-星期-时间（不明写未知）★地点/小地点-☀️天气|本楼在场角色☆】

➤ 🎬 【场记打板】
按时间记谁因何做了什么、结果与进度。转述标来源。

➤ 🎙️ 【高光收音】
> “值得记住的原话” —— [姓名·话语或心声]

➤ 📌 【连戏记录】
会延续的变化，注明归属、期限或进度。履约、改期、取消、恢复也更新。

➤ 🌍 【副镜监视器】
[地点 | 居民] 仅整理本楼已发生的场外进展，没变化写“无”。

➤ 🪢 【剧本暗线】
本楼新立、推进、解决的线索与未完事项，能追溯就标起始章。

➤ 💡 【第四面墙】
记录已确立的隐情、谁知情、谁误解。遵守限知范围。
</details>
</bakemono>
===楼层#原楼层数字结束===

待补写楼层：
{{blocks}}`;
    
    const defaultTableEditPrompt = `你是剧情剪辑台的表格整理助手。请根据刚刚结束的一轮聊天正文和当前表格数据，输出需要执行的表格修改。
    
    硬性规则：
    - 只根据输入正文与当前表格判断，禁止捏造未知信息。
    - 插入新条目用 insertRow(tableIndex, {"0":"值"})。
    - 修改已有条目用 updateRow(tableIndex, rowIndex, {"列号":"新值"})。
    - 删除失效条目用 deleteRow(tableIndex, rowIndex)。
    - insertRow 必须尽量填满该表所有列；未知且不应猜测的列可留空字符串。
    - 字符串内不要出现双引号；逗号尽量用 / 代替。
    - 如果没有表格修改，输出空的 <tableEdit></tableEdit>。
    - 输出必须且只能包含 <tableThink> 和 <tableEdit> 两个标签。
    
    <当前表格>
    {{tableData}}
    </当前表格>
    
    <表格规则>
    {{tableGuide}}
    </表格规则>
    
    <本轮正文>
    {{blocks}}
    </本轮正文>`;
    
    const defaultScanRules = {
        mode: 'tag',
        includeTags: 'bakemono',
        excludeTags: 'thinking, think, reasoning',
        fullTextMinLength: 20,
        includeHidden: true,
    };
    
    const defaultClassificationRules = {
        story: '📋 剧情摘要, 场记打板, 高光收音',
        stage: '剧集终了, 点击回看, 剧情长焦, 角色进化录',
        epic: '多次总结, 长期总览, 时间线总览, 关键锚点',
    };
    
    const defaultPreviewLayouts = {
        story: `场记|场记打板|normal
    收音|高光收音|normal
    连戏|连戏记录|normal
    监视|副镜监视器|normal
    暗线|剧本暗线|tag
    墙外|第四面墙|bubble`,
        stage: `长焦|剧情长焦|normal
    进化|角色进化录|normal
    连戏|连戏记录|normal
    金句|金句名人堂|bubble
    谜题|未解之谜|tag
    墙外|第四面墙·终极笔记|bubble`,
        epic: `时间线|时间线总览|normal
    锚点|关键锚点|tag
    角色|角色状态|normal
    未解|未解事项|tag
    长期笔记|第四面墙·长期笔记|bubble`,
    };
    
    const defaultStageGenerationPrompt = `# 📚 阶段总结 · 只收新增
本轮只总结上次归档后新增的逐楼内容。旧卷供核对，旧事有变化只记变化。排除卷总结和长期总览。
只输出归档。按故事时间合并事件，保留可辨认的细节、关键原话与知情范围。旧状态写进经过，卷末只留仍有效的状态。未结事项和承诺跨卷保留，已完成的注明结果。保留持续有影响的居民。副镜仅整理已经发生的内容。缺资料写未知。
优先按编辑指定范围，核对章号、楼层和时间范围，去掉重复覆盖。不要拿示例、娱乐、场外聊天、未选选项当史实。限知时不披露未公开信息。
若没有可归档的新材料，只写“暂无新增”。否则严格按下列格式，只输出一个总结块。栏目说明换成真实记录，没内容写“无”。
<bakemono>
<details>
<summary>【剧集终了·点击回看】</summary>
【👑『第x卷：卷名』★ 跨度：从x章至y章 ★ 时间跨度：起止 ☆】
➤ 🎞️ 【剧情长焦】
事件名（章段、时间、地点、在场者）｜起因、经过、结果
➤ 🎭 【角色进化录】
人物｜旧状态、转折与现状
➤ 📌 【连戏记录】
卷末仍有效的物品、身体、处境与行程
➤ 🏆 【金句名人堂】
保留重要原话、称呼、暗号及说话人
➤ 🗃️ 【未解之谜】
未结义务、秘密、风险与起始章
➤ 👾 【第四面墙·终极笔记】
隐情和知情范围
</details>
</bakemono>

只输出一个完整的 <bakemono> 块，不要输出正文、解释、寒暄或 Markdown 代码围栏。

以下是需要汇总的新增 <bakemono> 剧情摘要：
{{blocks}}`;
    
    const defaultEpicGenerationPrompt = `# 📚 多次总结 · 长期总览
本轮把多卷或上层总览合成长期总览。先核对时间与覆盖范围，同一事件只算一次，冲突未解就注明。
只输出归档。按故事时间合并事件，保留可辨认的细节、关键原话与知情范围。旧状态写进经过，卷末只留仍有效的状态。未结事项和承诺跨卷保留，已完成的注明结果。保留持续有影响的居民。副镜仅整理已经发生的内容。缺资料写未知。
优先按编辑指定范围，核对章号、楼层和时间范围，去掉重复覆盖。不要拿示例、娱乐、场外聊天、未选选项当史实。限知时不披露未公开信息。
若没有可归档的新材料，只写“暂无新增”。否则严格按下列格式，只输出一个总结块。栏目说明换成真实记录，没内容写“无”。
<bakemono>
<details>
<summary>【多次总结·长期总览】</summary>
【🪐『长期总览：名称』★ 总跨度：覆盖范围 ★ 时间跨度：起止 ☆】
➤ 📜 【时间线总览】
依次记事件、转折和具体细节
➤ 🔗 【关键锚点】
选 1～3 个影响深远的时刻
➤ 🦋 【角色状态】
最新状态及重要物品的去向
➤ 🗃️ 【未解事项】
仍未结清的约定、风险与线索
➤ 👾 【第四面墙·长期笔记】
保留谁知道什么
</details>
</bakemono>

只输出一个完整的 <bakemono> 块，不要输出正文、解释、寒暄或 Markdown 代码围栏。

以下是需要进行“多次总结”的 <bakemono> 内容：
{{blocks}}`;
    
    const defaultStoryGenerationPrompt = `# 📚 旧正文补课 · 剧情摘要
你是剧情剪辑台的归档员，只把下面已经发生过的历史正文压缩成可继续用于阶段总结与长期总览的剧情摘要。
不续写、不扮演、不新增原文没有发生的事。猜测、建议和未选分支不入档。
标题、批次和覆盖楼层必须原样使用插件提供的元数据，不要自行推断章节号。六栏依次换行，无事写“无”，不明写“未知”。
角色栏只写本批实际物理在场的角色，口头提及、远程通讯或回忆人物不写入。涉及时间尽量写明具体日期或时间段。

<bakemono>
<details>
<summary>📋 剧情摘要</summary>
【☆『{{suggestedTitle}}』★日期-星期-时间（不明写未知）★{{sourceRange}}★地点/小地点-☀️天气|在场角色☆】

➤ 🎬 【场记打板】
按时间记谁因何做了什么、结果与进度。转述标来源。

➤ 🎙️ 【高光收音】
> “值得记住的原话” —— [姓名·话语或心声]

➤ 📌 【连戏记录】
会延续的变化，注明归属、期限或进度。履约、改期、取消、恢复也更新。

➤ 🌍 【副镜监视器】
[地点 | 居民] 仅整理本批已发生的场外进展，没变化写“无”。

➤ 🪢 【剧本暗线】
本批新立、推进、解决的线索与未完事项，能追溯就标起始章。

➤ 💡 【第四面墙】
记录已确立的隐情、谁知情、谁误解。遵守限知范围。
</details>
</bakemono>

只输出一个完整的 <bakemono> 块，不要输出正文、解释、寒暄或 Markdown 代码围栏。

## 本批补课元数据
- 批次：{{batchIndex}} / {{batchTotal}}
- 覆盖楼层：{{sourceRange}}
- 推荐标题：{{suggestedTitle}}

以下是需要补课压缩的旧聊天正文：
{{blocks}}`;
    
    const defaultGenericStoryGenerationPrompt = `# 通用旧正文补课摘要
    你是“剧情剪辑台”的归档员。请把下面已经发生过的聊天正文压缩成一份可长期保存、可继续用于后续总结的普通摘要。
    
    严格要求：
    - 只总结已经发生的内容，不续写，不扮演角色，不新增事件。
    - 批次编号、楼层范围、标题必须使用插件给出的元数据，不要自行推断章节号。
    - 用清晰的结构化 Markdown 输出。
    - 如果某项信息无法从原文判断，写“未知”或“无”，不要编造。
    
    建议标题：{{suggestedTitle}}
    批次：{{batchIndex}} / {{batchTotal}}
    覆盖楼层：{{sourceRange}}
    
    请按以下结构输出：
    # {{suggestedTitle}}
    
    ## 范围
    - 批次：{{batchIndex}} / {{batchTotal}}
    - 楼层：{{sourceRange}}
    
    ## 事件经过
    - 按时间顺序整理本批发生的关键事件，保留起因、过程、结果。
    - 不要只写一句总括；重要动作、选择、冲突、转场、后果都要落到具体描述。
    
    ## 角色与关系
    - 记录本批涉及角色的状态、动机、关系变化。
    
    ## 关键话语 / 心理
    - 摘录或概括重要台词、心理活动，不要新增原文没有的内容。
    
    ## 伏笔与未解事项
    - 记录仍未解决的任务、秘密、危险、承诺、线索。
    
    以下是需要补课压缩的旧聊天正文：
    {{blocks}}`;
    
    const defaultGenericStageGenerationPrompt = `# 通用阶段总结
    请把以下摘要片段合并为一份可长期使用的阶段总结。只总结输入内容，不续写，不新增事件，不替角色做新的决定。
    
    要求：
    - 输出清晰的结构化 Markdown。
    - 按原始时间顺序整理，不要因为后文更醒目就打乱前后因果。
    - 细节保留优先级：影响后续剧情的事件 > 角色关系变化 > 任务/承诺/约定 > 伏笔和未解事项 > 代表性台词。
    - 不要过度压缩成抽象主题；需要让未来模型仅凭这份总结就能接上剧情。
    
    # 阶段总结：自定义标题
    
    ## 覆盖范围
    - 说明本阶段大致覆盖哪些批次 / 楼层 / 时间段。
    
    ## 分段剧情脉络
    - 按输入片段顺序分段概括，每段写清楚“发生了什么、为什么发生、造成什么变化”。
    - 如果某个片段信息量很大，可以拆成多个小点，不要为了简短而丢掉关键细节。
    
    ## 角色状态与关系变化
    - 逐个记录核心角色的目标、情绪、立场、身体/能力/身份状态变化。
    - 记录角色之间的信任、误会、亲密、敌意、交易、承诺等变化。
    
    ## 关键场面与话语
    - 挑出最关键的场面、对话或心理活动，说明它为什么会影响后续。
    
    ## 任务、伏笔与未解事项
    - 汇总仍未解决的任务、秘密、风险、承诺、道具、地点线索和关系张力。
    
    ## 后续接续提示
    - 用简短条目写出下一阶段继续创作时最不能忘的事实。
    
    需要合并的摘要片段：
    {{blocks}}`;
    
    const defaultGenericEpicGenerationPrompt = `# 通用全局总结
    请把以下阶段总结或摘要片段整理成一份全局回顾。只总结输入内容，不续写，不新增事件，不替角色做新的决定。
    
    要求：
    - 输出清晰的结构化 Markdown。
    - 先按阶段还原时间线，再提炼转折和长期线索。
    - 不要只写宏观评价；必须保留足够多的事件细节、角色关系细节、未解线索，供后续继续剧情使用。
    - 信息冲突时，以输入中较新的阶段总结为准，并在相关条目里标注“此前/后来”的变化。
    
    # 全局回顾：自定义标题
    
    ## 分阶段时间线
    - 按阶段顺序整理到目前为止发生过的主要事件。
    - 每个阶段都写清关键事件链、直接后果，以及它如何影响下一阶段。
    
    ## 决定性转折
    - 选出真正改变剧情走向、角色关系或世界状态的关键时刻，并说明影响。
    
    ## 核心角色弧光与关系网
    - 对比核心角色最初状态、重要转折点和当前状态。
    - 汇总重要关系的变化：信任、隐瞒、依赖、对立、亏欠、承诺。
    
    ## 长期线索
    - 汇总仍然重要的伏笔、秘密、目标、危险和关系张力。
    
    ## 当前局面
    - 总结当前时间点的地点、阵营/关系状态、正在进行的目标、迫近风险。
    
    ## 后续创作备忘
    - 列出未来回复最应遵守的连续性事实，避免遗忘或前后矛盾。
    
    需要整理的内容：
    {{blocks}}`;
    
    const defaultPromptPreset = {
        id: 'default-bakemono',
        name: '专属手账体（<bakemono> 专用）',
        story: defaultStoryGenerationPrompt,
        missing: defaultMissingSummaryPrompt,
        stage: defaultStageGenerationPrompt,
        epic: defaultEpicGenerationPrompt,
        scanRules: structuredClone(defaultScanRules),
        classificationRules: structuredClone(defaultClassificationRules),
        previewLayouts: structuredClone(defaultPreviewLayouts),
        automation: null,
        outputMode: 'bakemono',
        memoryStrategy: memoryStrategies.BAKEMONO,
        workflowMode: workflowModes.BAKEMONO,
        stageSourceMode: stageSourceModes.SUMMARIES,
        createdAt: 'default',
        updatedAt: 'default',
    };
    
    const defaultGenericPromptPreset = {
        id: 'default-generic',
        name: '通用预设（推荐，适配大部分角色卡）',
        story: defaultGenericStoryGenerationPrompt,
        missing: defaultMissingSummaryPrompt,
        stage: defaultGenericStageGenerationPrompt,
        epic: defaultGenericEpicGenerationPrompt,
        scanRules: {
            mode: 'full',
            includeTags: '',
            excludeTags: 'thinking, think, reasoning',
            fullTextMinLength: 40,
            includeHidden: true,
        },
        classificationRules: {
            story: '通用旧正文补课摘要, 事件经过, 角色与关系, 伏笔与未解事项',
            stage: '通用阶段总结, 阶段总结, 剧情脉络, 角色变化',
            epic: '通用全局总结, 全局回顾, 时间线总览, 决定性转折',
        },
        previewLayouts: {
            story: `事件|事件经过|normal
    角色|角色与关系|normal
    话语|关键话语,心理|bubble
    线索|伏笔与未解事项|tag`,
            stage: `脉络|剧情脉络|normal
    变化|角色变化|normal
    场面|关键场面|bubble
    未解|未解事项|tag`,
            epic: `时间线|时间线总览|normal
    转折|决定性转折|tag
    弧光|核心角色弧光|normal
    线索|长期线索|bubble`,
        },
        automation: {
            enabled: false,
            mode: 'commit',
            triggerType: 'floors',
            floorInterval: 25,
            charInterval: 12000,
            summaryKind: 'stage',
            backfillBatchSize: 50,
            epicEnabled: true,
            epicMode: 'commit',
            epicAfterStages: 4,
            apiProvider: 'tavern',
            customApi: {
                baseUrl: '',
                apiKey: '',
                model: '',
                temperature: 0.7,
                maxTokens: 3000,
                stream: false,
                viaTavern: false,
                disableThinking: true,
                models: [],
            },
            lastSignature: '',
            lastAutoAt: null,
        },
        outputMode: 'plain',
        memoryStrategy: memoryStrategies.GENERIC,
        workflowMode: workflowModes.GENERIC,
        stageSourceMode: stageSourceModes.BACKFILL,
        createdAt: 'default',
        updatedAt: 'default',
    };
    
    const defaultAutomation = {
        enabled: false,
        mode: 'commit',
        triggerType: 'floors',
        floorInterval: 25,
        charInterval: 12000,
        summaryKind: 'stage',
        backfillBatchSize: 10,
        autoHidePreserveRecent: 2,
        // Chapters left out of any 多次总结: at this many the older ones are offered as one (the latest two stay).
        epicEnabled: true,
        epicMode: 'commit',
        epicAfterStages: 4,
        lastEpicSignature: '',
        apiProvider: 'tavern',
        customApi: {
            baseUrl: '',
            apiKey: '',
            model: '',
            temperature: 0.7,
            maxTokens: 3000,
            stream: false,
            viaTavern: false,
            disableThinking: true,
            models: [],
        },
        lastSignature: '',
        lastAutoAt: null,
    };
    
    const defaultVectorQueryRewritePrompt = `你是剧情记忆检索器。请只根据最近剧情，写出需要回忆的旧剧情问题。
    
    输出必须严格为 7 行：
    INTENT: 写清谁在什么情境下要回忆哪件旧事、需要核实什么
    Q1: 用中文写第一条旧记忆检索问题
    Q2: 用中文写第二条旧记忆检索问题
    Q3: 用中文写第三条旧记忆检索问题
    Q4: 用中文写第四条旧记忆检索问题
    Q5: 用中文写第五条旧记忆检索问题
    
    KEYWORDS: 原文出现的关键人名、地点、物品，用顿号分隔

    要求：
    - 只写中文，不写英文。
    - 不解释，不分析，不复述规则，不输出 JSON。
    - Q1-Q5 要寻找旧剧情中已经发生过的事实，例如人物关系、旧承诺、旧冲突、地点组织、物品状态、伏笔秘密、情绪变化。
    - 不要写 Clue、Input、Goal、Task、Role、Current context、Analyze、Determine。`;
    
    const defaultVectorMemory = {
        enabled: false,
        includeHidden: true,
        includeUser: false,
        indexMode: 'message',
        injectMode: 'tiered',
        chunkSize: 900,
        overlap: 120,
        longMessageThreshold: 1800,
        // 0 = every floor: recall exists to bring back early story. Saved settings keep their own value.
        maxIndexedMessages: 0,
        maxStoredTextChars: 1200,
        embeddingDimensions: 128,
        // Custom embeddings keep the model's own size unless capped. Models trained for it (Qwen3-Embedding,
        // text-embedding-3) keep most of their quality when cut to their first N values; others do not.
        embeddingMaxDimensions: 0,
        topK: 8,
        rerankCandidateCount: 20,
        finalRecallCount: 5,
        maxSummaryRecall: null,
        fullRecallCount: null,
        // A floor that matches well brings the chapter it belongs to, up to this many a round.
        eventRecallCount: 2,
        maxRecallMessages: 5,
        maxPerMessage: 1,
        perMessageMaxChars: 1600,
        minScore: 0.22,
        embeddingThreshold: 0.22,
        rerankThreshold: 0.45,
        keywordBoost: 0.18,
        graphRecallEnabled: true,
        graphWeight: 0.24,
        smartEnhanceVersion: SMART_ENHANCE_MIGRATION_VERSION,
        sceneReadbackEnabled: true,
        hierarchyRecallEnabled: true,
        temporalResolutionEnabled: true,
        adaptiveSchedulingEnabled: true,
        // Phase 4 unified enhancement toggle (4B–4F), graduated to default ON with lossless individual-key rollback.
        summaryVeinsEnabled: true,
        // Phase 4E recall granularity preference ('balanced' default | 'summary_first').
        recallStrategy: 'balanced',
        // Phase 5B structured memory expression mode ('structured' default | 'legacy' for A/B comparison & safe rollback).
        memoryExpressionMode: 'structured',
        // Phase 5E lightweight bounded scene continuity & chunked async cold build (dev/test A/B & rollback).
        sceneContinuityEnabled: true,
        chunkedColdBuildEnabled: true,
        maxInjectChars: 26000,
        recallSafetyChars: 26000,
        summaryMaxChars: 520,
        keywordTriggers: '',
        excludeTags: 'thinking, think, reasoning',
        summaryTags: 'bakemono, summaryDraft',
        queryMode: 'off',
        queryRewriteProvider: 'tavern',
        queryRewritePrompt: defaultVectorQueryRewritePrompt,
        queryCustomApi: {
            baseUrl: '',
            apiKey: '',
            model: '',
            models: [],
        },
        startAfterAiMessages: 0,
        skipIfAllInContext: true,
        recallGateEnabled: true,
        contextWindowMessages: 20,
        rerankMode: 'hybrid',
        rerankCustomApi: {
            baseUrl: '',
            apiKey: '',
            model: '',
            models: [],
        },
        embeddingProvider: 'local',
        autoIndex: true,
        dirty: true,
        dirtyReason: '',
        lastIndexedSignature: '',
        trimmedHitCount: 0,
        estimatedChars: 0,
        customApi: {
            baseUrl: '',
            apiKey: '',
            model: 'text-embedding-3-small',
            models: [],
        },
        records: [],
        embeddingCache: {},
        lastHits: [],
        lastQuery: '',
        lastQueries: [],
        lastRewriteIntent: '',
        lastInferredKeywords: [],
        lastFactsKeywords: [],
        lastFactsFloors: [],
        lastEmbeddingCandidates: [],
        lastRerankCandidates: [],
        lastRecallSkippedReason: '',
        lastRecallAt: null,
        lastRecallQuery: '',
        lastDisplayRecall: null,
        lastIndexAt: null,
    };
    
    const defaultState = {
        version: 1,
        persistenceRevision: 0,
        configInitialized: false,
        activeConfigId: '',
        blocks: [],
        storySummaries: [],
        stageSummaries: [],
        epicSummaries: [],
        summaryOverlay: createEmptySummaryOverlay(),
        drafts: [],
        history: [],
        taskQueue: [],
        taskQueuePaused: false,
        autoSummaryTransactions: [],
        memoryRecords: [],
        generatedMemory: '',
        coveredBlockHashes: [],
        coveredStageHashes: [],
        hiddenMessageIds: [],
        customHiddenMessageIds: [],
        autoHideRecent: {
            enabled: false,
            preserveRecent: 5,
            managedMessageIds: [],
            lastRunAt: null,
        },
        // What a request sends of the chat (see features/send-trim.js). Covered floors and blocks are trimmed automatically.
        sendTrim: { skipCovered: true, stripBlocks: true, keepRecent: 4 },
        memoryStrategy: memoryStrategies.BAKEMONO,
        workflowMode: workflowModes.BAKEMONO,
        stageSourceMode: stageSourceModes.SUMMARIES,
        outputMode: 'bakemono',
        injection: {
            enabled: true,
            depth: 999,
            memoryBudgetChars: 0,
            role: extensionPromptRoles.SYSTEM,
            template: defaultInjectionTemplate,
            // Off for a chat from before; a new chat turns it on (see ensureState). Per chat, not part of a configuration.
            stageOnDemand: false,
            recentStages: 3,
            content: '',
        },
        generationPrompts: {
            story: defaultStoryGenerationPrompt,
            missing: defaultMissingSummaryPrompt,
            stage: defaultStageGenerationPrompt,
            epic: defaultEpicGenerationPrompt,
            facts: defaultFactsPrompt,
            summaryLength: 'balanced',
        },
        facts: createDefaultFacts(),
        automation: defaultAutomation,
        generationTargets: defaultGenerationTargets,
        turnSummary: {
            enabled: false,
            auto: false,
            triggerTiming: 'immediate',
            retryCount: 2,
            autoHealGaps: true,
            processingMode: turnProcessingModes.BOTH,
            saveMode: 'draft',
            includeUserMessage: true,
            includeWorldInfo: false,
            includeCharacterContext: true,
            referenceContext: '',
            worldInfoMaxContext: 4096,
            includeTags: '',
            excludeTags: '',
            lastProcessedMessageId: null,
            prompt: defaultTurnSummaryPrompt,
            tablePrompt: defaultTableEditPrompt,
        },
        tableDatabase: {
            enabled: false,
            injectMemory: true,
            autoApply: false,
            schemaScope: tableSchemaScopes.CHAT,
            activeProfileId: '',
            chatProfiles: [],
            profileRows: {},
            tables: [],
            editDrafts: [],
            history: [],
            undoStack: [],
            redoStack: [],
            rollbackHistory: [],
            lastAppliedSourceMessageIds: [],
            lastImportAt: null,
        },
        inlineGeneration: {
            summaryEnabled: false,
            tableEnabled: false,
            hideTableEdit: false,
            hideTableEditMigratedToRegex: false,
            summaryPrompt: defaultInlineSummaryPrompt,
            tablePrompt: defaultInlineTablePrompt,
            depth: 1,
            role: extensionPromptRoles.SYSTEM,
            lastProcessedMessageId: null,
            lastProcessedSignature: '',
        },
        vectorMemory: defaultVectorMemory,
        scanRules: defaultScanRules,
        classificationRules: defaultClassificationRules,
        previewLayouts: defaultPreviewLayouts,
        scanPreview: [],
        lastScanMatchCount: 0,
        lastScanAt: null,
        chatGuard: {
            lastPrunedAt: null,
            lastPrunedCount: 0,
            lastPrunedReason: '',
        },
        archiveView: {
            version: 1,
            bookmarks: {},
            motifOverrides: {},
        },
    };
    
    
    return {
        blockTypes,
        memoryRecordStatuses,
        areaPresetScopes,
        tableSchemaScopes,
        turnProcessingModes,
        inlinePromptKeys,
        defaultInlineSummaryPrompt,
        defaultInlineTablePrompt,
        legacyInjectionTemplate,
        defaultInjectionTemplate,
        defaultTurnSummaryPrompt,
        defaultMissingSummaryPrompt,
        defaultTableEditPrompt,
        defaultScanRules,
        defaultClassificationRules,
        defaultPreviewLayouts,
        defaultStageGenerationPrompt,
        defaultEpicGenerationPrompt,
        defaultStoryGenerationPrompt,
        defaultGenericStoryGenerationPrompt,
        defaultGenericStageGenerationPrompt,
        defaultGenericEpicGenerationPrompt,
        defaultPromptPreset,
        defaultGenericPromptPreset,
        defaultAutomation,
        defaultVectorQueryRewritePrompt,
        defaultVectorMemory,
        defaultState,
    };
}
