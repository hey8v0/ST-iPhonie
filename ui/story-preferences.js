import { embedLimitFields, embedFormatChoices, embedProtocolChoices } from './embed-settings.js';
import { btn, copyText, esc, field, groupTitle, input, select, textArea, toggle } from './common.js';
import { icon } from './icons.js';
import { getSummaryLevel, getSummaryLevelMeta, isActiveSummary } from '../core/story/summary/levels.js';
import { DEFAULT_INJECTION_DEPTH, normalizeInjectionDepth } from '../core/story/shared/injection-template.js';
import { tagRules, tagRuleConflicts } from '../core/story/shared/tag-preview.js';
import { bindTagPreview } from './story-tags.js';
import { getRecentModels, mergeModelCandidates } from '../core/llm-catalog.js';

  function modelComboField(kind, fieldKey, label, value, placeholder = '可直接输入，或点右侧箭头拉取') {
    return field(label, `<div class="combo" data-model-combo="${kind}">
      <input data-field="${esc(fieldKey)}" data-model-input="${kind}" aria-label="${esc(label)}" type="text" value="${esc(value || '')}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false">
      <button type="button" class="combo-open" data-fetch-models="${kind}" aria-expanded="false" aria-label="拉取模型列表">${icon('down')}</button>
    </div>
    <p class="story-combo-hint" data-model-status="${kind}" hidden></p>
    <div class="combo-menu" data-model-menu="${kind}" hidden></div>`);
  }

export function showStorySettings({ctx,snap,openSheet,refresh,openArchiveDialog,openVector,openSavePresetDialog,openImportConfigDialog}) {
    const st = snap?.settings || {};
    const auto = st.automation || {};
    const inj = st.injection || {};
    const fs = st.facts || {};
    const vec = st.vector || {};
    const arch = snap?.archive || {};
    const prompts = st.generationPrompts || {};
    const presetsMeta = snap?.presets || { list: [], selectedId: '' };
    const readStylesMeta = () => snap?.styles || {
      list: (presetsMeta.list || []).filter(p => p.builtIn),
      selectedId: (presetsMeta.list || []).find(p => p.id === 'default-generic')?.id || presetsMeta.selectedId || '',
    };
    const initStyles = readStylesMeta();
    const fetchedModels = { llm: [], embedding: [], queryRewrite: [], rerank: [] };

    const presetOptions = (presetsMeta.list || []).filter(p=>!p.builtIn).map(p=>[p.id,p.name]);
    const currentPresetId = presetsMeta.selectedId || presetOptions[0]?.[0] || '';

    const initSource = st.inlineGeneration?.summaryEnabled ? 'inline' : st.turnSummary?.enabled ? 'independent' : 'existing';
    let summarySource = initSource;
    const sources = [
      ['existing','读取自带摘要','读取角色卡或预设里的摘要标签。读取本身不调用模型。'],
      ['independent','小手机后台生成','每轮回复后额外调用一次剧情文字模型。'],
      ['inline','主模型随文生成','在正文提示中要求主模型附上摘要，增加输出字数。'],
    ];
    const modes = [['commit','自动生成并保存'],['draft','生成草稿，等我审核'],['remind','只提醒我']];
    const initMode = !auto.enabled ? 'off' : auto.mode === 'commit_hide' ? 'commit' : (auto.mode || 'commit');
    const freq = !fs.auto ? 'manual' : 'periodic';
    const initFloorInterval = Math.max(2, Math.min(100, Math.round(Number(auto.floorInterval ?? 25)) || 25));
    const initFactsEvery = Math.max(1, Math.min(initFloorInterval - 1, Math.round(Number(fs.everySummaries ?? 6)) || 6));
    let initialHide = arch.autoHideEnabled ? 'always_recent' : auto.hideOnCommit ? 'hide_covered' : 'trim_only';
    let savedPreserveRecent = arch.preserveRecent;
    const policies = [
      ['trim_only', '只省发送上下文（不隐藏酒馆楼层）','总结送入模型后，只在发给 AI 的请求里省去对应旧楼；不改酒馆隐藏状态，不影响其他插件。'],
      ['hide_covered','保存总结后隐藏旧楼','阶段总结自动保存或审核通过时，把已总结旧楼在酒馆里隐藏，减少长聊渲染压力。'],
      ['always_recent','始终只留最近几楼','类似隐藏助手：持续隐藏更早的消息（含未总结原文），最防千楼卡顿。'],
    ];
    let floorPolicy = initialHide;
    const limits = { trim_only: arch.sendTrimKeepRecent ?? 4, hide_covered: auto.autoHidePreserveRecent ?? 2, always_recent: arch.preserveRecent ?? 10 };
    const titles = { source:'摘要来源', tags:'读取与排除标签', tree:'总结与记忆树', original:'旧楼与原文', facts:'剧情事实',
      vector:'向量检索与联想', models:'模型与接口', llm:'文字模型', embedding:'嵌入模型', rewrite:'查询改写', rerank:'记忆重排',
      style:'总结风格与提示词', advanced:'高级设置', config:'配置与预设' };
    const link = (id, label = titles[id]) => `<button type="button" data-story-go="${id}" class="story-pref-link"><span>${esc(label)}</span><small data-pref-value="${id}"></small>${icon('next')}</button>`;
    const group = (...ids) => `<div class="group">${ids.map(id => link(id)).join('')}</div>`;
    const page = (id, html) => `<section class="story-sheet-stack" data-pref-page="${id}" hidden>${html}</section>`;
    const choiceCards = (list, key, active) => `<div class="story-mode-list">${list.map(([id, title, detail]) =>
      `<button type="button" class="story-mode-card" data-${key}="${id}" aria-pressed="${active === id}">
        <span class="story-mode-top"><strong>${esc(title)}</strong><span class="story-pill solid" ${active === id ? '' : 'hidden'}>当前</span></span>
        <small>${esc(detail)}</small></button>`).join('')}</div>`;
    const note = text => `<p class="story-preset-note">${esc(text)}</p>`;
    const tagField = (key,label,hint) => `<div class="group pad">
      ${field(label, textArea(key, st.scanRules?.[key] || '', 'rows="2" spellcheck="false"'), hint)}
      <div class="story-pref-chips" data-tag-chips="${key}"></div></div>`;
    const home = `<section data-pref-page="home" class="story-sheet-stack">
      ${note('保存为全局设置后，所有已启用的聊天共用这些规则。剧情和事实卡仍各自独立。')}
      ${groupTitle('摘要与总结')}${group('source','tags','tree','original')}
      ${groupTitle('记忆与检索')}${group('facts','vector','models')}
      ${groupTitle('个性化')}${group('style','advanced','config')}
      <div class="group">${toggle('autoActivateNewChats','新聊天自动启用剧情', !!snap?.autoActivateNewChats)}</div>
      <button type="button" class="danger" data-cfg="disable">在当前聊天停用剧情</button>
    </section>`;
    const pages = [
      home,
      page('source', `${choiceCards(sources,'summary-source',summarySource)}
        <div class="group pad" data-turn-options>
          ${field('生成时机', select('turnTiming', st.turnSummary?.triggerTiming === 'next_user' ? 'next_user' : 'immediate', [['immediate', '回复后立即'], ['next_user', '发下一条前']]))}
          ${field('每轮摘要生成后', select('turnSave', st.turnSummary?.enabled ? st.turnSummary.saveMode : 'commit', modes.slice(0,2)))}
          ${field('失败自动重试', select('turnRetry', String(st.turnSummary?.retryCount ?? 2), [['0', '关闭'], ['1', '重试 1 次'], ['2', '重试 2 次'], ['3', '重试 3 次']]))}
          ${toggle('turnAutoHeal', '自动补齐少量缺失摘要', st.turnSummary?.autoHealGaps !== false, '自动阶段总结遇到 ≤ 5 楼缺口时先自动补齐再总结；同一楼连续失败 2 次自动停止，防止重复扣费。')}
          ${note('只有保存后的摘要才计入阶段总结。')}
        </div>
        <div class="group" data-source-tags-box>${link('tags')}</div>
        ${note('阶段总结和事实卡各自控制自动整理。只想手动整理时，可在下面暂停。')}
        <button type="button" class="secondary" data-pref-manual>改为手动整理</button>`),
      page('tags', `<div data-include-tags-box>${tagField('includeTags','读取摘要标签','例如 摘要、bakemono。也可填写 details:章节摘要，按标题筛选。')}</div>
        <p class="story-preset-note" data-exclude-only-note hidden>当前由模型生成摘要，这里只需填写要过滤掉的小剧场、状态栏等排除标签。</p>
        ${tagField('excludeTags','排除标签','例如 小剧场、status；前后不同或无 <> 可填 INS_CHAT_START -> INS_CHAT_END、▧VOICE_NOTE: -> ▧VOICE_NOTE▧ 或 ▧标记▧。')}
        ${note('用逗号或换行分隔，可点下方「识别最近 50 楼」自动发现。小手机图音标记会自动处理，已保存摘要不会被改写。')}
        <div class="story-action-bar"><button type="button" class="secondary" data-tag-action="find">识别最近 50 楼</button>
        <button type="button" class="secondary" data-tag-action="test" data-tag-test-btn>测试读取</button></div>
        <div class="story-sheet-stack" data-tag-result aria-live="polite"></div>`),
      page('tree', `<div class="story-subcard">
        <div class="story-subcard-title">阶段总结</div>
        ${field('每几条有效摘要合成一段', input('floorInterval',auto.floorInterval ?? 25,'number','min="2" max="100"'))}
        <small class="story-unit-note" data-floor-approx></small>
        ${field('攒够摘要后', select('autoMode',initMode,[...modes,['off','仅手动整理']]))}
        ${note('最新回复可能重抽，会等下一轮稳定后再计入。')}
      </div>
      <div class="story-subcard" data-merge-card>
        <div class="story-subcard-title">逐层合并总结</div>
        <div class="story-sheet-stack" data-merge-options>
          ${field('每几段同层总结合并一次',input('epicAfterStages',auto.epicAfterStages ?? 4,'number','min="2" max="50"'))}
          ${field('合并方式',select('epicMode',auto.epicMode || 'commit',modes))}
          <p data-epic-calc class="story-preset-note"></p>
        </div>
        <p class="story-preset-note" data-merge-manual-note hidden>阶段总结设为「仅手动整理」时，上层合并也会改为手动触发。</p>
      </div>
      <div class="story-live-preview" data-story-live-preview aria-live="polite"></div>`),
      page('original',`${choiceCards(policies,'floor-policy',floorPolicy)}
        <div class="group pad" data-trim-options>
          ${field('至少保留最近几条原文', input('trimRecent', limits.trim_only, 'number', 'min="2" max="200"'), '你和 AI 各算一条；只省已被当前总结覆盖的旧楼，未总结的原文一楼都不会省。')}
          <details class="story-details"><summary>查看当前发送估算</summary><div class="story-details-body">
            <p data-sent-plan class="story-preset-note"></p>
          </div></details>
        </div>
        <div class="group pad" data-hide-options>
          <div class="field"><span data-keep-floors-label></span>${input('autoHidePreserveRecent',2,'number','min="2" max="200"')}</div>
          <p data-always-recent-warn class="story-inline-warn" hidden></p>
          ${note('酒馆隐藏状态会影响其他插件，随时可在下方工具中一键恢复。')}
        </div>
        <button class="secondary" type="button" data-pref-tool="archive">手动隐藏与恢复</button>`),
      page('facts',`${note('记录人物、关系、地点、物品、伏笔与主线脉络。整理事实不会隐藏楼层。')}
        ${fs.enabled === false ? `<div class="group">${toggle('factsEnabled','恢复以前停用的剧情事实',false)}</div>` : ''}
        <div class="story-subcard">
        ${field('整理频率',select('factFrequency',freq,[['periodic','按摘要条数定期整理'],['manual','仅手动整理']]))}
        <div data-facts-custom>
          ${field('每几条新摘要整理一次',input('factsEvery',initFactsEvery,'number',`min="1" max="${Math.max(1, initFloorInterval - 1)}"`))}
          <small class="story-unit-note" data-facts-every-note></small>
          <p class="story-inline-warn" data-facts-every-warn hidden></p>
        </div>
        ${toggle('factsReview', '更新卡片前先放入草稿审核', !!fs.review)}
        ${snap?.facts?.legacy?.available ? btn('import-legacy-facts', '导入旧版剧情状态/表格为卡片', 'secondary') : ''}
        </div>`),
      page('models',`${groupTitle('剧情整理')}${group('llm')}${groupTitle('记忆检索')}${group('embedding','rewrite','rerank')}
        ${note('使用已保存的配置发送简短测试内容，可能产生费用。不会发送聊天记录。')}
        <button type="button" class="secondary" data-test-models>测试已启用的模型</button>
        <div data-test-results class="story-preset-note" aria-live="polite"></div>`),
      page('llm',`      <div class="story-subcard">
        <div class="story-subcard-title">总结与整理所用模型</div>
        ${field('模型来源', select('apiProvider', auto.apiProvider || 'tavern', [
          ['tavern', '复用小手机「引擎 → 文字模型」'],
          ['custom', '为剧情单独指定 OpenAI 兼容接口（可配独立快模型）'],
        ]))}
        <div class="story-subcard-fold" data-llm-custom-box${auto.apiProvider === 'custom' ? '' : ' hidden'}>
          ${field('独立接口地址', input('customUrl', auto.customApi?.baseUrl || '', 'url', 'placeholder="https://.../v1"'), '遇到跨域（CORS）、云酒馆账号密码登录，或使用火山方舟 Coding Plan（https://ark.cn-beijing.volces.com/api/coding/v3 与专属密钥）时，开启下方「经酒馆后端转发」即可；点模型框右侧箭头可直接点选套餐常用模型或最近用过的模型。')}
          ${field('独立接口密钥（留空不变）', input('customKey', '', 'password', `placeholder="${auto.customApi?.hasKey ? '已保存，留空不变' : '可选'}"`))}
          ${toggle('customViaTavern', '独立接口经酒馆后端转发', !!auto.customApi?.viaTavern)}
          ${modelComboField('llm', 'customModel', '独立模型名', auto.customApi?.model || '')}
        </div>
      </div>`),
      page('embedding',`      <div class="story-subcard">
        <div class="story-subcard-title">相似度检索</div>
        ${field('相似度引擎', select('vecProvider', vec.embeddingProvider || 'local', [
          ['phone', `复用小手机向量模型${snap?.phoneEmbedReady ? '（已就绪）' : '（未配置时自动本地回退）'}`],
          ['local', '本地轻量检索（免配置）'],
          ['custom-openai', '独立自定义嵌入接口'],
        ]))}
        <div class="story-subcard-fold" data-vec-custom-box${vec.embeddingProvider === 'custom-openai' ? '' : ' hidden'}>
          ${field('独立嵌入接口地址', input('vecCustomUrl', vec.customApi?.baseUrl || '', 'url', 'placeholder="https://.../v1"'))}
          ${field('独立嵌入密钥（留空不变）', input('vecCustomKey', '', 'password', `placeholder="${vec.customApi?.hasKey ? '已保存，留空不变' : '可选'}"`))}
          ${modelComboField('embedding', 'vecCustomModel', '独立嵌入模型名', vec.customApi?.model || '')}
          <details class="story-details"><summary>嵌入接口高级兼容性</summary><div class="story-details-body">
            ${embedLimitFields.map(([key, label]) => field(label, input('vecLimit-' + key, vec.customApi?.limits?.[key] || '', 'number', 'min="1" placeholder="自动"'))).join('')}
            ${field('输入格式', select('vecLimit-inputFormat', vec.customApi?.limits?.inputFormat || '', embedFormatChoices))}
            ${field('接口协议', select('vecLimit-protocol', vec.customApi?.limits?.protocol || '', embedProtocolChoices))}
          </div></details>
        </div></div>`),
      page('vector',`<div class="group">
        ${toggle('vecEnabled','自动检索旧剧情',!!vec.enabled,'开启后自动结合事实卡关系联想前情。')}
        </div>
        <p class="story-preset-note" data-vec-off-note>开启后，系统会在发送消息前按语义与事实卡关系找回相关前情。</p>
        <div class="story-sheet-stack" data-vec-enabled-box>
          <div class="story-subcard">          <div class="story-field-grid">
            ${field('最多召回条数 (Top-K)', input('vecTopK', vec.topK ?? 8, 'number', 'min="1" max="20"'))}
            ${field('召回总字数上限（0 不限）', input('vecMaxChars', vec.maxInjectChars ?? 26000, 'number', 'min="0" max="200000"'))}
          </div>
          ${field('自定义触发词（可选）', input('vecKeywords', vec.keywordTriggers || '', 'text', 'placeholder="逗号分隔，命中时强制检索"'))}
          ${field('召回粒度偏好', select('vecRecallStrategy', vec.recallStrategy || 'balanced', [['balanced', '均衡（正文与摘要兼顾）'], ['summary_first', '摘要优先（长剧情优先覆盖更多独立事件）']]))}
          <details class="story-details" data-group="vector-experimental">
            <summary>检索增强模块（实验 · 默认保持关闭）</summary>
            <div class="story-details-body">
              ${toggle('vecSceneReadback', '场景原文回读（实验）', !!vec.sceneReadbackEnabled, '命中旧剧情原文后，仅在本地按需补读同幕紧邻原话（不增加模型请求，默认关闭）。')}
              ${toggle('vecHierarchyRecall', '层级目录联合检索（实验）', !!vec.hierarchyRecallEnabled, '在本地增量构建「长篇→阶段→场景→楼层」目录并与现有召回联合定位（不增加模型请求，默认关闭）。')}
              ${toggle('vecTemporalResolution', '时序状态与冲突消解（实验）', !!vec.temporalResolutionEnabled, '追踪物品归属、人物关系与传闻/实证的时序演进，优先保留有效终态并标注冲突与认知边界（0 模型请求，默认关闭）。')}
              ${toggle('vecAdaptiveScheduling', '情境感知与自适应调度（实验）', !!vec.adaptiveSchedulingEnabled, '按多轮话题与记忆需求动态决定是否翻找旧剧情及预算配额，拦截无依据前提并减少连续重复注入（0 模型请求，默认关闭）。')}
              ${toggle('vecSummaryVeins', '摘要事件与剧情脉络（实验）', !!vec.summaryVeinsEnabled, '原摘要与派生事件、前因后续脉络分开维护，支持一楼多事件隔离、详情折叠查看与按需增量增强（0 额外请求，默认关闭；关闭即无损回退）。')}
            </div>
          </details>
          ${note('嵌入模型、查询改写与记忆重排请在「模型与接口」中设置。')}</div>
        </div>
        <button type="button" class="secondary" data-pref-tool="vector">去「记忆」页查看召回与维护</button>`),
      page('rewrite',`<div class="story-subcard">
        ${note('将当前发言改写成更适合查找前情的检索句。使用模型会增加请求。')}
                  ${field('查询改写方式', select('vecQueryMode', vec.queryMode || 'off', [['off', '直接按最新发言查'], ['local', '本地关键词扩展'], ['llm', '模型改写检索句']]))}
          <div class="story-subcard-fold" data-vec-rewrite-box${vec.queryMode === 'llm' ? '' : ' hidden'}>
            ${field('改写所用模型', select('vecQueryProvider', vec.queryRewriteProvider || 'tavern', [
              ['tavern', '复用小手机「引擎 → 文字模型」'],
              ['story', '沿用剧情文字模型'], ['custom', '单独指定改写小模型（地址留空复用向量接口）'],
            ]))}
            <div class="story-subcard-fold" data-vec-rewrite-custom${vec.queryRewriteProvider === 'custom' ? '' : ' hidden'}>
              ${modelComboField('queryRewrite', 'vecQueryModel', '改写小模型名', vec.queryCustomApi?.model || '')}
              ${field('改写独立接口地址（留空复用向量接口）', input('vecQueryUrl', vec.queryCustomApi?.baseUrl || '', 'url', 'placeholder="留空自动复用向量接口地址"'))}
              ${field('改写独立密钥', input('vecQueryKey', '', 'password', `placeholder="${vec.queryCustomApi?.hasKey ? '已保存，留空不变' : '复用接口时沿用原密钥'}"`))}
            </div>
          </div>
        </div>`),
      page('rerank',`<div class="story-subcard">
        ${toggle('vecRerank','启用记忆重排（Rerank）',!!vec.rerankEnabled)}
        ${note('用重排模型筛选检索结果，可能增加请求。失败时沿用初步排序。')}
        <div data-vec-rerank-box class="story-subcard-fold">
          ${field('接口来源',select('rerankSource',vec.rerankCustomApi?.source || 'embedding',[['embedding','沿用嵌入模型接口'],['custom','使用独立接口']]))}
          <div class="story-subcard-fold" data-rerank-custom>
            ${field('重排接口地址', input('vecRerankUrl',vec.rerankCustomApi?.baseUrl || '','url','placeholder="https://…/v1"'))}
            ${field('独立密钥', input('vecRerankKey','','password',`placeholder="${vec.rerankCustomApi?.hasKey ? '已保存，留空不变' : '可选'}"`))}
          </div>
          ${modelComboField('rerank','vecRerankModel','重排模型名',vec.rerankCustomApi?.model || '')}
          <p class="story-preset-note" data-vec-rerank-note></p>
        </div></div>`),
      page('style',`<div class="story-subcard">
        ${field('总结篇幅',select('summaryLength',prompts.summaryLength || 'balanced',[['concise','精简'],['balanced','标准'],['detailed','详尽']]))}
        ${field('总结风格',select('styleId',initStyles.selectedId,(initStyles.list || []).map(p=>[p.id,p.name])))}
        ${note('只保存或替换提示词和篇幅，保留标签、模型与整理方式。')}
        <div class="story-preset-acts">
          <button class="secondary" type="button" data-preset-act="style">载入所选</button>
          <button class="secondary" type="button" data-style-act="save-new">存为新风格</button>
          <button class="secondary" type="button" data-style-act="update" hidden>覆盖更新</button>
          <button class="secondary" type="button" data-style-act="delete" hidden>删除</button>
        </div>
        ${field('阶段总结提示词', textArea('promptStage', prompts.stage || '', 'rows="4"'))}
        ${field('多次总结提示词', textArea('promptEpic', prompts.epic || '', 'rows="4"'))}
        ${field('剧情事实提示词', textArea('promptFacts', prompts.facts || '', 'rows="4"'))}</div>`),
      page('advanced',`<div class="story-subcard">
        <div class="story-subcard-title">发送与注入</div>
        ${field('记忆总字数预算（0 为不限制）',input('memoryBudgetChars',inj.memoryBudgetChars ?? 0,'number','min="0"'),'填 0 不截断记忆，由逐层合并树自动控长；填正数则在超出时从最旧摘要温和裁剪。')}
        ${field('注入深度（0 为末尾）', input('injDepth', normalizeInjectionDepth(inj.depth, DEFAULT_INJECTION_DEPTH), 'number', 'min="0" max="999"'))}
        ${field('注入角色', select('injRole', inj.role ?? 0, [['0', 'System'], ['1', 'User'], ['2', 'Assistant']]))}
        ${field('注入模板（需保留 {{memory}}）', textArea('injTemplate', inj.template || '', 'rows="4"'))}
      </div>`),
      page('config',`${note('自定义预设包含模型、读取规则和整理方式。总结风格请在「总结风格与提示词」里管理。')}
                <div class="story-preset-box">
          ${presetOptions.length ? field('已保存配置', select('presetSelect',currentPresetId,presetOptions)) : note('还没有自定义预设。')}
          <div class="story-preset-acts">
            <button type="button" class="secondary" data-preset-act="save-new">保存新配置</button>
            ${presetOptions.length ? `<button type="button" class="secondary" data-preset-act="apply">应用所选</button>
            <button type="button" class="secondary" data-preset-act="update">更新所选</button>
            <button type="button" class="secondary" data-preset-act="delete">删除</button>` : ''}
          </div></div>
                <div class="story-action-bar">
          <button type="button" class="secondary" data-cfg="export">导出配置 JSON</button>
          <button type="button" class="secondary" data-cfg="import">导入配置 JSON</button>
        </div>`),
    ];
    const collectSettingsPatch = sheet => {
      const val = k => sheet.body.querySelector(`[data-field="${k}"]`)?.value;
      const chk = k => !!sheet.body.querySelector(`[data-field="${k}"]`)?.checked;
      const customKey = String(val('customKey') || '').trim();
      const vecKey = String(val('vecCustomKey') || '').trim();
      const vecQueryKey = String(val('vecQueryKey') || '').trim();
      const rrKey = String(val('vecRerankKey') || '').trim();
      const uiAutoMode = val('autoMode');
      const hideOnCommit = floorPolicy === 'hide_covered';
      const autoOn = uiAutoMode !== 'off';
      const isCommit = uiAutoMode === 'commit';
      const independent = summarySource === 'independent';
      const factFrequency = val('factFrequency');
      const factsEnabled = fs.enabled !== false || chk('factsEnabled');
      const include = tagRules(val('includeTags')), exclude = tagRules(val('excludeTags'));
      if (summarySource === 'existing' && include.some(rule => exclude.some(tag => tagRuleConflicts(rule, tag)))) {
        throw Error('同一标签不能同时读取和排除，请检查读取与排除标签。');
      }
      const touched = summarySource !== initSource || manual !== (snap?.mode === 'manual');
      const sourceMode = independent ? 'generic' : 'bakemono';
      const keep = clamp(val('autoHidePreserveRecent'),2,200);
      return {
        autoActivateNewChats: chk('autoActivateNewChats'),
        ...(touched || manual ? {
          workflowMode: manual ? 'generic' : sourceMode, memoryStrategy: manual ? 'generic' : sourceMode,
          outputMode: independent || manual ? 'plain' : 'bakemono',
          stageSourceMode: independent ? 'backfill' : 'summaries',
        } : {}),
        scanRules: {
          ...(touched || val('includeTags') !== (st.scanRules?.includeTags || '') ? { mode:'tag' } : {}),
          includeTags: include.join(', '), excludeTags: exclude.join(', '),
        },
        turnSummary: {
          enabled: independent,
          auto: independent,
          saveMode: val('turnSave'),
          triggerTiming: val('turnTiming') === 'next_user' ? 'next_user' : 'immediate',
          retryCount: clamp(val('turnRetry'), 0, 3),
          autoHealGaps: checked('turnAutoHeal'),
        },
        inlineGeneration: { summaryEnabled: summarySource === 'inline' },
        automation: {
          summarySource: manual ? 'manual' : summarySource,
          enabled: autoOn, autoSummary: autoOn,
          mode: isCommit && hideOnCommit ? 'commit_hide' : autoOn ? uiAutoMode : 'draft',
          autoCommit: isCommit, hideOnCommit,
          ...(auto.triggerType === 'chars' && !intervalChanged ? {} : {triggerType: 'floors'}),
          floorInterval: clamp(val('floorInterval'),2,100),
          autoHidePreserveRecent: hideOnCommit ? keep : limits.hide_covered,
          epicEnabled: true, epicMode: val('epicMode'),
          epicAfterStages: clamp(val('epicAfterStages'),2,50),
          apiProvider: val('apiProvider') === 'custom' ? 'custom' : 'tavern',
          customApi: {
            baseUrl: String(val('customUrl') || '').trim(),
            model: String(val('customModel') || '').trim(),
            viaTavern: chk('customViaTavern'),
            ...(customKey ? { apiKey: customKey } : {}),
          },
        },
        sendTrim: {skipCovered: true, stripBlocks: true, keepRecent:clamp(val('trimRecent'),2,200)},
        autoHideRecent: {enabled:floorPolicy === 'always_recent',preserveRecent:floorPolicy === 'always_recent' ? keep : limits.always_recent},
        injection: {
          enabled: inj.enabled !== false,
          memoryBudgetChars: (() => { const raw = Number(val('memoryBudgetChars')); return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0; })(),
          recentStages: inj.recentStages ?? 3,
          depth: normalizeInjectionDepth(val('injDepth'), DEFAULT_INJECTION_DEPTH),
          role: Number(val('injRole') || 0),
          template: val('injTemplate') || inj.template,
        },
        generationPrompts: {
          ...(pendingStyle?.prompts || {}),
          summaryLength: val('summaryLength') || 'balanced',
          stage: val('promptStage') || prompts.stage,
          epic: val('promptEpic') || prompts.epic,
          facts: val('promptFacts') || prompts.facts,
        },
        facts: {
          enabled: factsEnabled, auto: factsEnabled && factFrequency !== 'manual',
          stageOnly: false, deepAuto: true,
          review: chk('factsReview'), everySummaries: clamp(val('factsEvery'),1,99),
          idleMinutes: 0, injectReflection: true,
        },
        vector: {
          enabled: chk('vecEnabled'),
          embeddingProvider: val('vecProvider') || 'local',
          queryMode: val('vecQueryMode') || 'off',
          queryRewriteProvider: val('vecQueryProvider') || 'tavern',
          topK: clamp(val('vecTopK'),1,20),
          maxInjectChars: (() => { const raw = Number(val('vecMaxChars')); return Number.isFinite(raw) && raw === 0 ? 0 : clamp(raw || 26000, 200, 200000); })(),
          keywordTriggers: String(val('vecKeywords') || ''),
          graphRecallEnabled: true,
          sceneReadbackEnabled: chk('vecSceneReadback'),
          hierarchyRecallEnabled: chk('vecHierarchyRecall'),
          temporalResolutionEnabled: chk('vecTemporalResolution'),
          adaptiveSchedulingEnabled: chk('vecAdaptiveScheduling'),
          summaryVeinsEnabled: chk('vecSummaryVeins'),
          recallStrategy: val('vecRecallStrategy') === 'summary_first' ? 'summary_first' : 'balanced',
          rerankEnabled: chk('vecRerank'),
          customApi: {
            baseUrl: String(val('vecCustomUrl') || '').trim(),
            model: String(val('vecCustomModel') || '').trim(),
            limits: Object.fromEntries([...embedLimitFields.map(([key]) => key), 'inputFormat', 'protocol']
              .map(key => [key, val('vecLimit-' + key) || ''])),
            ...(vecKey ? { apiKey: vecKey } : {}),
          },
          queryCustomApi: {
            baseUrl: String(val('vecQueryUrl') || '').trim(),
            model: String(val('vecQueryModel') || '').trim(),
            ...(vecQueryKey ? { apiKey: vecQueryKey } : {}),
          },
          rerankCustomApi: {
            source: val('rerankSource'),
            baseUrl: String(val('vecRerankUrl') || '').trim(),
            ...(rrKey ? {apiKey:rrKey} : {}),
            model: String(val('vecRerankModel') || '').trim(),
          },
        },
      };
    };
    let pendingStyle;
    let manual = snap?.mode === 'manual', intervalChanged = false, dirty = false;
    const clamp = (value,min,max) => Math.max(min,Math.min(max,Math.round(Number(value) || min)));
    const save = async sheet => {
      const patch = collectSettingsPatch(sheet);
      if (patch.facts.auto) {
        const rawFactsEvery = Math.round(Number(val('factsEvery')) || 0);
        const stageInterval = patch.automation.floorInterval;
        if (rawFactsEvery < 1 || rawFactsEvery >= stageInterval) {
          throw Error(`事实整理间隔必须小于阶段总结条数（当前为 ${stageInterval} 条，最多填 ${Math.max(1, stageInterval - 1)} 条）。`);
        }
      }
      if (patch.vector.enabled) {
        if (patch.vector.embeddingProvider === 'custom-openai') {
          if (!patch.vector.customApi.baseUrl) throw Error('请填写独立嵌入接口地址，或切换其他相似度引擎。');
          if (!patch.vector.customApi.model) throw Error('请填写独立嵌入模型名，或切换其他相似度引擎。');
        }
        if (patch.vector.queryMode === 'llm' && patch.vector.queryRewriteProvider === 'custom') {
          if (!patch.vector.queryCustomApi.model) throw Error('请填写查询改写小模型名，或切换其他改写方式。');
          if (!patch.vector.queryCustomApi.baseUrl && patch.vector.embeddingProvider === 'local')
            throw Error('本地检索没有远程接口，请填写改写独立接口地址，或切换其他改写方式。');
        }
        if (patch.vector.rerankEnabled) {
          if (!patch.vector.rerankCustomApi.model) throw Error('请填写记忆重排模型名，或关闭重排。');
          if (patch.vector.rerankCustomApi.source === 'custom' && !patch.vector.rerankCustomApi.baseUrl)
            throw Error('请填写独立重排接口地址。');
          if (patch.vector.rerankCustomApi.source === 'embedding' && patch.vector.embeddingProvider === 'local')
            throw Error('本地检索需要单独配置重排接口。');
        }
      }
      if (patch.autoHideRecent.enabled && (initialHide !== floorPolicy || savedPreserveRecent !== patch.autoHideRecent.preserveRecent)) {
        const yes = await ctx.confirm('启用持续隐藏？',`这些聊天将只保留最近 ${patch.autoHideRecent.preserveRecent} 条消息。未总结的原文也会从酒馆上下文中隐藏，可在楼层管理中恢复。`,{over:true});
        if (!yes || !sheet.live) return false;
      }
      if (floorPolicy === 'hide_covered' && initialHide !== floorPolicy &&
        (!await ctx.confirm('保存总结时隐藏旧楼？','将修改酒馆楼层状态，可能影响其他插件。可以在楼层管理中恢复。',{over:true}) || !sheet.live)) return false;
      if (!sheet.live) return false;
      await ctx.api.storySaveSettings(patch);
      initialHide = floorPolicy;
      if (patch.autoHideRecent.enabled) savedPreserveRecent = patch.autoHideRecent.preserveRecent;
      return true;
    };
    const d = openSheet('剧情设置',`<div class="story-preferences">${pages.join('')}</div>`,[
      { label:'保存全局设置',style:'primary',onClick:async (sheet,button)=>{
        button.disabled = true;
        try {
          if (!await save(sheet)) return;
          ctx.notify('剧情设置已保存');
          sheet.close();
          refresh();
        } finally { button.disabled = false; }
      }},
      {label:'关闭',onClick:sheet=>sheet.close()},
    ]);
    const root = d.body.querySelector('.story-preferences');
    const scroller = d.body.querySelector('[data-sheet-content]');
    const header = d.overlay.querySelector('.sheet-header h2');
    d.overlay.classList.add('story-pref-sheet');
    const backButton = ctx.doc.createElement('button');
    backButton.type = 'button';
    backButton.className = 'story-pref-back';
    backButton.dataset.prefBack = '';
    backButton.innerHTML = icon('back');
    backButton.hidden = true;
    header.before(backButton);
    backButton.addEventListener('click', () => goBack());
    d.onBack = () => { if (!nav.length) return false; goBack(); return true; };
    const q = s => root.querySelector(s);
    const control = k => q(`[data-field="${k}"]`);
    const val = k => control(k).value;
    const checked = k => control(k).checked;
    const label = k => control(k).selectedOptions[0]?.textContent || '';
    const show = (s,yes) => { q(s).hidden = !yes; };
    const nav = [];
    let current = 'home';
    const goto = (id,from,back = false) => {
      if (!back) nav.push({current,from,scroll:scroller.scrollTop});
      current = id;
      for (const panel of root.querySelectorAll('[data-pref-page]')) panel.hidden = panel.dataset.prefPage !== id;
      scroller.scrollTop = 0;
      const prev = nav.at(-1);
      header.textContent = titles[id] || '剧情设置';
      backButton.hidden = id === 'home';
      backButton.setAttribute('aria-label', '返回' + (titles[prev?.current] || '剧情设置'));
      if (!back) backButton.focus({preventScroll:true});
    };
    const goBack = () => {
      const last = nav.pop();
      if (!last) return;
      goto(last.current,null,true);
      scroller.scrollTop = last.scroll;
      last.from?.focus({preventScroll:true});
    };
    const pick = (key,id) => {
      for (const b of root.querySelectorAll(`[data-${key}]`)) {
        const active = b.getAttribute(`data-${key}`) === id;
        b.setAttribute('aria-pressed', String(active));
        b.querySelector('.story-pill').hidden = !active;
      }
    };
    const updateHide = () => {
      const heading = floorPolicy === 'always_recent' ? '始终保留最近几条消息' : '隐藏时保留最近几条消息';
      q('[data-keep-floors-label]').textContent = heading;
      control('autoHidePreserveRecent').setAttribute('aria-label',heading);
      control('autoHidePreserveRecent').value = String(Math.max(2,limits[floorPolicy]));
      show('[data-trim-options]',floorPolicy === 'trim_only');
      show('[data-hide-options]',floorPolicy !== 'trim_only');
      show('[data-always-recent-warn]',floorPolicy === 'always_recent');
      pick('floor-policy',floorPolicy);
    };
    function updateLivePreview() {
      const n = clamp(val('floorInterval'),2,100), m = clamp(val('epicAfterStages'),2,50);
      const chars = auto.triggerType === 'chars' && !intervalChanged;
      const on = val('autoMode') !== 'off';
      const keep = clamp(val('autoHidePreserveRecent'),2,200);
      const freq = val('factFrequency');
      const stage = snap?.overview?.stageAutomation;
      const factsOn = fs.enabled !== false || checked('factsEnabled');
      const vecOn = checked('vecEnabled');
      const readingTags = summarySource === 'existing';
      const reuse = val('rerankSource') === 'embedding';
      const rrOn = checked('vecRerank');
      const off = '已关闭';
      titles.tags = readingTags ? '读取与排除标签' : '排除标签';
      for (const el of root.querySelectorAll('[data-story-go="tags"] span')) el.textContent = titles.tags;
      if (current === 'tags') header.textContent = titles.tags;
      const styleMeta = readStylesMeta();
      const pickedStyle = (styleMeta.list || []).find(item => item.id === val('styleId'));
      const customStyleSelected = Boolean(pickedStyle && !pickedStyle.builtIn);
      const maxFactsEvery = Math.max(1, n - 1);
      const rawFactsEvery = Math.round(Number(val('factsEvery')) || 0);
      const factsTooLarge = freq === 'periodic' && rawFactsEvery >= n;
      control('factsEvery').max = String(maxFactsEvery);
      const status = {
        source: manual ? '手动整理' : sources.find(([id])=>id===summarySource)[1],
        tags: readingTags ? `读 ${tagRules(val('includeTags')).length || 1} · 排 ${tagRules(val('excludeTags')).length}` : `排 ${tagRules(val('excludeTags')).length}`,
        tree:on ? (chars ? `${auto.charInterval} 字` : `${n} 条摘要`) : '手动',
        facts:!factsOn ? '已停用' : freq === 'manual' ? '仅手动' : `每 ${clamp(val('factsEvery'),1,99)} 条摘要`,
        original:floorPolicy === 'trim_only' ? `发前精简 · 留 ${clamp(val('trimRecent'),2,200)} 条` : floorPolicy === 'hide_covered' ? `总结后隐藏 · 留 ${keep} 条` : `只留最近 ${keep} 条`,
        vector:vecOn ? (() => {
          const tags = [];
          if (checked('vecHierarchyRecall')) tags.push('目录检索');
          if (checked('vecSceneReadback')) tags.push('场景回读');
          if (checked('vecTemporalResolution')) tags.push('时序消解');
          return tags.length ? `已开启 · ${tags.join('+')}` : '已开启';
        })() : off, models:'文字与检索',
        llm:val('apiProvider') === 'custom' ? val('customModel') || '待配置' : '沿用小手机',
        embedding:val('vecProvider') === 'local' ? '本地检索' : val('vecProvider') === 'phone' ? '沿用小手机' : val('vecCustomModel') || '待配置',
        rewrite: val('vecQueryMode') === 'off' ? off : val('vecQueryMode') === 'llm' ? '模型改写' : '本地扩展',
        rerank: rrOn ? val('vecRerankModel') || '待配置' : off,
        config: presetOptions.length ? `${presetOptions.length} 套` : '备份与导入',
      };
      for (const node of root.querySelectorAll('[data-pref-value]')) node.textContent = status[node.dataset.prefValue] || '';
      q('[data-pref-manual]').textContent = manual ? '当前仅手动整理' : '改为手动整理';
      q('[data-pref-manual]').disabled = manual;
      show('[data-include-tags-box]',readingTags);
      show('[data-exclude-only-note]',!readingTags);
      q('[data-tag-test-btn]').textContent = readingTags ? '测试读取' : '测试过滤';
      q('[data-facts-every-note]').textContent = `须小于阶段总结条数（当前 ${n} 条，最多填 ${maxFactsEvery}）；每次阶段总结后会自动深度核对。`;
      q('[data-facts-every-warn]').textContent = `当前填写的 ${rawFactsEvery} 条不小于阶段总结条数（${n} 条），保存前请调小到 ${maxFactsEvery} 条以内，或调大阶段总结条数。`;
      show('[data-facts-every-warn]',factsTooLarge);
      show('[data-vec-enabled-box]',vecOn);
      show('[data-vec-off-note]',!vecOn);
      show('[data-turn-options]',summarySource === 'independent');
      show('[data-source-tags-box]',readingTags);
      show('[data-facts-custom]',freq === 'periodic');
      show('[data-merge-options]',on);
      show('[data-merge-manual-note]',!on);
      show('[data-style-act="update"]',customStyleSelected);
      show('[data-style-act="delete"]',customStyleSelected);
      show('[data-vec-rerank-box]',rrOn);
      show('[data-rerank-custom]',!reuse);
      show('[data-vec-rewrite-box]',val('vecQueryMode') === 'llm');
      show('[data-vec-rewrite-custom]',val('vecQueryProvider') === 'custom');
      show('[data-vec-custom-box]',val('vecProvider') === 'custom-openai');
      show('[data-llm-custom-box]',val('apiProvider') === 'custom');
      q('[data-vec-rerank-note]').textContent = reuse && val('vecProvider') === 'local' ? '本地检索没有远程接口，请选择独立重排接口。' : reuse ? '沿用嵌入模型接口的地址和密钥，需要支持 /rerank。' : '请确认独立接口支持 /rerank。';
      q('[data-always-recent-warn]').textContent = `包括你和 AI 在内，只保留最近 ${keep} 条。还没总结的消息也会被隐藏。`;
      q('[data-floor-approx]').textContent = chars ? `沿用旧设置，每 ${auto.charInterval} 字整理。修改条数后改为按摘要计。` : `一问一答、每轮一条摘要时约 ${2*n} 楼`;
      q('[data-epic-calc]').textContent = `每 ${m} 段阶段总结合成一段多次总结，每 ${m} 段多次总结合成一段长期总览，依此类推。合并后仍可展开原记录，发送时优先带上最近两段阶段总结的细节。`;
      const counts = new Map([[1,0],[2,0]]);
      for (const item of [...(snap.summaries?.stage || []),...(snap.summaries?.epic || [])]) {
        if (!isActiveSummary(item)) continue;
        const level = getSummaryLevel(item);
        counts.set(level,(counts.get(level)||0)+1);
      }
      const progress = [...counts].sort(([a],[b])=>a-b).map(([level,count])=>`${getSummaryLevelMeta(level).label} ${count} / ${m}`).join(' · ');
      const detail = !on ? '阶段和更高层总结只在手动操作时生成。' :
        (chars ? `每 ${auto.charInterval} 字` : `每 ${n} 条有效摘要`) + `，${label('autoMode')}。上层合并时${label('epicMode')}。`;
      q('[data-story-live-preview]').innerHTML = `<strong>当前进度</strong><p>${esc(chars ? `${stage?.current || 0} 字` : `有效摘要 ${stage?.triggerType === 'chars' ? '待重算' : stage?.current || 0} / ${n}`)}</p><p>${esc(progress)}</p>${esc(detail)}`;
    }
    if (ctx.api.storySendPlan) q('[data-sent-plan]').textContent = ctx.api.storySendPlan();
    updateHide();
    updateLivePreview();
    const renderModelMenu = (kind, filter = '') => {
      const menuEl = d.body.querySelector(`[data-model-menu="${kind}"]`);
      const inputEl = d.body.querySelector(`[data-model-input="${kind}"]`);
      if (!menuEl || !inputEl) return;
      const current = String(inputEl.value || '').trim();
      const q = String(filter || '').trim().toLowerCase();
      const list = (fetchedModels[kind] || []).filter(id => !q || id.toLowerCase().includes(q));
      if (!list.length) {
        menuEl.innerHTML = `<span class="story-combo-hint">${fetchedModels[kind]?.length ? '没有匹配的模型，可直接手输' : '暂无候选模型'}</span>`;
        return;
      }
      menuEl.innerHTML = list.slice(0, 80).map(id => `<button type="button" class="combo-chip" data-pick-model="${kind}" data-model-id="${esc(id)}" aria-pressed="${current === id}">${esc(id)}</button>`).join('');
    };

    d.body.addEventListener('input', e => {
      const modelInput = e.target.closest('[data-model-input]');
      if (modelInput) {
        const kind = modelInput.dataset.modelInput;
        const menuEl = d.body.querySelector(`[data-model-menu="${kind}"]`);
        if (menuEl && !menuEl.hidden && fetchedModels[kind]?.length) {
          renderModelMenu(kind, modelInput.value);
        }
        return;
      }
    });
    bindTagPreview(root, ctx.api.storyPreviewTags, ctx.notify);
    const onPrefChange = e => {
      const key = e.target.dataset.field;
      if (!key || /^(previewFloor|tagChoice|presetSelect|styleId)/.test(key)) {
        if (key === 'styleId') updateLivePreview();
        return;
      }
      if (key === 'floorInterval') intervalChanged = true;
      if (key === 'autoMode' || key === 'factFrequency' || (key === 'vecEnabled' && checked('vecEnabled'))) manual = false;
      dirty = true;
      updateLivePreview();
    };
    root.addEventListener('change',onPrefChange);
    root.addEventListener('input',onPrefChange);
    d.body.addEventListener('click', async e => {
      const button = e.target.closest('button');
      if (!button) return;
      const data = button.dataset;
      if (data.storyGo) return goto(data.storyGo,button);
      if (data.prefTool) {
        if (dirty && !await ctx.confirm('放弃未保存的设置？','离开设置后会丢弃本次修改。可以取消，先保存设置。',{over:true})) return;
        d.close();
        if (data.prefTool === 'archive') openArchiveDialog();
        else { openVector(); }
        return;
      }
      if (button.hasAttribute('data-test-models')) {
        const liveVec = dirty
          ? { enabled: checked('vecEnabled'), embeddingProvider: val('vecProvider') || 'local', queryMode: val('vecQueryMode') || 'off', rerankEnabled: checked('vecRerank') }
          : (snap?.settings?.vector || vec);
        const kinds = [['llm','文字模型']];
        if (liveVec.enabled && liveVec.embeddingProvider !== 'local') kinds.push(['embedding','嵌入模型']);
        if (liveVec.enabled && liveVec.queryMode === 'llm') kinds.push(['queryRewrite','查询改写']);
        if (liveVec.enabled && liveVec.rerankEnabled) kinds.push(['rerank','记忆重排']);
        const confirmTitle = dirty ? '保存修改并测试模型？' : '测试已保存的模型？';
        const confirmText = `${dirty ? '会先保存当前修改，并' : '将'}发送 ${kinds.length} 次简短测试，服务商可能收费。`;
        if (!await ctx.confirm(confirmTitle, confirmText, {over:true}) || !d.live) return;
        button.disabled = true;
        try {
          if (dirty) {
            if (!await save(d)) return;
            dirty = false;
            snap = ctx.api.storySnapshot?.() || snap;
            refresh();
          }
          const result = q('[data-test-results]');
          result.textContent = '';
          for (const [kind,name] of kinds) {
            if (!d.live) break;
            const row = ctx.doc.createElement('p');
            result.append(row);
            row.textContent = `${name} · 测试中…`;
            try { await ctx.api.storyTestModel(kind); row.textContent = `${name} · 通过`; }
            catch (err) { row.textContent = `${name} · ${err.message}`; }
          }
        } catch (err) {
          ctx.notify(err?.message || String(err), { error: true });
        } finally {
          button.disabled = false;
        }
        return;
      }
      if (data.summarySource || button.hasAttribute('data-pref-manual')) {
        manual = !data.summarySource;
        summarySource = data.summarySource || 'existing';
        if (manual) {
          control('autoMode').value = 'off';
          control('factFrequency').value = 'manual';
          control('vecEnabled').checked = false;
          ctx.notify('已切为读取标签，暂停自动总结、事实整理和检索。保存后生效。');
        }
        pick('summary-source',summarySource);
        dirty = true;
        updateLivePreview();
        return;
      }
      if (data.floorPolicy) {
        limits[floorPolicy] = clamp(val('autoHidePreserveRecent'),2,200);
        floorPolicy = data.floorPolicy;
        dirty = true;
        updateHide();
        updateLivePreview();
        return;
      }

      const fetchBtn = e.target.closest('[data-fetch-models]');
      if (fetchBtn) {
        const kind = fetchBtn.dataset.fetchModels;
        const menuEl = d.body.querySelector(`[data-model-menu="${kind}"]`);
        const statusEl = d.body.querySelector(`[data-model-status="${kind}"]`);
        const isOpen = fetchBtn.getAttribute('aria-expanded') === 'true';
        if (isOpen && fetchedModels[kind]?.length) {
          fetchBtn.setAttribute('aria-expanded', 'false');
          if (menuEl) menuEl.hidden = true;
          return;
        }
        const read = k => String(d.body.querySelector(`[data-field="${k}"]`)?.value || '').trim();
        const reuse = kind === 'rerank' ? read('rerankSource') === 'embedding' : kind === 'queryRewrite' && !read('vecQueryUrl');
        const prefix = kind === 'llm' ? 'custom' : kind === 'embedding' || reuse ? 'vecCustom' : kind === 'rerank' ? 'vecRerank' : 'vecQuery';
        const phone = reuse && read('vecProvider') === 'phone';
        if (reuse && read('vecProvider') === 'local') return ctx.notify('请先配置远程嵌入接口或独立接口');
        const baseUrl = phone ? '' : read(prefix+'Url');
        const apiKey = phone ? '' : read(prefix+'Key');
        const viaTavern = kind === 'llm' && !!d.body.querySelector('[data-field="customViaTavern"]')?.checked;
        fetchBtn.classList.add('story-combo-loading');
        fetchBtn.disabled = true;
        if (statusEl) { statusEl.textContent = '正在拉取模型列表…'; statusEl.hidden = false; }
        try {
          const result = await ctx.api.storyFetchModels({ kind, baseUrl, apiKey, viaTavern, reuse, embeddingProvider: read('vecProvider') });
          const recentKind = kind === 'embedding' ? 'embedding' : kind === 'rerank' ? 'rerank' : 'chat';
          const baseList = result?.recommended?.length ? result.recommended : (result?.models || []);
          fetchedModels[kind] = mergeModelCandidates(baseList, getRecentModels(baseUrl, recentKind));
          fetchBtn.setAttribute('aria-expanded', 'true');
          if (menuEl) {
            renderModelMenu(kind, '');
            menuEl.hidden = false;
          }
          if (statusEl) { statusEl.textContent = result?.notice || `已拉取 ${fetchedModels[kind].length} 个模型，点击选择`; statusEl.hidden = false; }
        } catch (error) {
          if (statusEl) { statusEl.textContent = error?.message || '拉取模型失败'; statusEl.hidden = false; }
          ctx.notify(error?.message || '拉取模型失败', { error: true });
        } finally {
          fetchBtn.classList.remove('story-combo-loading');
          fetchBtn.disabled = false;
        }
        return;
      }

      const pickModelBtn = e.target.closest('[data-pick-model]');
      if (pickModelBtn) {
        const kind = pickModelBtn.dataset.pickModel;
        const modelId = pickModelBtn.dataset.modelId;
        const inputEl = d.body.querySelector(`[data-model-input="${kind}"]`);
        const menuEl = d.body.querySelector(`[data-model-menu="${kind}"]`);
        const openBtn = d.body.querySelector(`[data-fetch-models="${kind}"]`);
        if (inputEl) { inputEl.value = modelId; dirty = true; updateLivePreview(); }
        if (menuEl) menuEl.hidden = true;
        if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
        return;
      }

      const currentStylePrompts = () => ({
        ...(pendingStyle?.prompts || {}),
        summaryLength: val('summaryLength') || 'balanced',
        stage: val('promptStage') || prompts.stage || '',
        epic: val('promptEpic') || prompts.epic || '',
        facts: val('promptFacts') || prompts.facts || '',
      });
      const refreshStyleSelect = selectId => {
        const meta = readStylesMeta();
        const sel = control('styleId');
        if (!sel) return;
        sel.innerHTML = (meta.list || []).map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
        sel.value = selectId && (meta.list || []).some(p => p.id === selectId) ? selectId : (meta.selectedId || meta.list?.[0]?.id || '');
        updateLivePreview();
      };
      const styleAct = e.target.closest('[data-style-act]')?.dataset.styleAct;
      if (styleAct) {
        const picked = (readStylesMeta().list || []).find(item => item.id === val('styleId'));
        try {
          if (styleAct === 'save-new') {
            openSheet('存为新总结风格', `<div class="story-sheet-stack">
              ${field('风格名称', input('newStyleName', '', 'text', 'placeholder="例如：古风手账、悬疑冷调"'))}
              ${note('只保存当前总结篇幅和三组提示词，方便随时切换，不影响模型、标签与频率。')}
            </div>`, [
              { label: '保存风格', style: 'primary', onClick: async sub => {
                const name = String(sub.body.querySelector('[data-field="newStyleName"]')?.value || '').trim();
                if (!name) { ctx.notify('请填写风格名称', { error: true }); return; }
                const res = await ctx.api.storySavePreset({ name, styleOnly: true, prompts: currentStylePrompts() });
                if (res) snap = res;
                refreshStyleSelect(snap?.styles?.selectedId);
                ctx.notify(`已保存风格「${name}」`);
                sub.close();
              } },
              { label: '取消', style: 'secondary', onClick: sub => sub.close() },
            ], { dialogOptions: { over: true } });
          } else if (styleAct === 'update') {
            if (!picked || picked.builtIn) throw Error('内置风格不可覆盖，请点「存为新风格」');
            if (!await ctx.confirm(`覆盖风格「${picked.name}」？`, '将用当前编辑的提示词与篇幅替换这套自定义风格。', { over: true }) || !d.live) return;
            const res = await ctx.api.storySavePreset({ id: picked.id, name: picked.name, styleOnly: true, prompts: currentStylePrompts() });
            if (res) snap = res;
            refreshStyleSelect(picked.id);
            ctx.notify(`已更新风格「${picked.name}」`);
          } else if (styleAct === 'delete') {
            if (!picked || picked.builtIn) throw Error('内置风格不能删除');
            if (!await ctx.confirm(`删除风格「${picked.name}」？`, '只删除这套风格模板，不影响已生成的剧情记忆。', { over: true }) || !d.live) return;
            const res = await ctx.api.storyDeletePreset(picked.id);
            if (res) snap = res;
            refreshStyleSelect(snap?.styles?.selectedId);
            ctx.notify(`已删除风格「${picked.name}」`);
          }
        } catch (error) {
          ctx.notify(error?.message || String(error), { error: true });
        }
        return;
      }

      const presetAct = e.target.closest('[data-preset-act]')?.dataset.presetAct;
      if (presetAct) {
        const selectedId = d.body.querySelector('[data-field="presetSelect"]')?.value || '';
        try {
          if (presetAct === 'style') {
            const style = (readStylesMeta().list || []).find(item=>item.id === val('styleId'));
            if (!style?.prompts) throw Error('风格不可用，请刷新后重试');
            if (style.prompts.summaryLength) control('summaryLength').value = style.prompts.summaryLength;
            for (const key of ['Stage','Epic','Facts']) {
              const value = style.prompts[key.toLowerCase()];
              if (value) control('prompt'+key).value = value;
            }
            pendingStyle = style;
            dirty = true;
            updateLivePreview();
            ctx.notify(`已载入风格「${style.name}」，保存后生效`);
            return;
          }
          if (presetAct === 'apply' && !await ctx.confirm('应用全局配置？','会替换模型、标签、整理规则和未保存的修改。',{over:true})) return;
          if (presetAct === 'apply') {
            if (!selectedId) throw new Error('请先选择一套预设');
            await ctx.api.storyApplyPreset({ id: selectedId, asGlobal: true });
            ctx.notify('已切换配置预设并同步为全聊天通用');
            d.close();
            refresh();
          } else if (presetAct === 'save-new') {
            openSavePresetDialog(() => save(d), () => { d.close(); });
          } else if (presetAct === 'update') {
            if (!selectedId) throw new Error('请先选择要更新的自定义预设');
            if (!await ctx.confirm('覆盖这套剧情预设？', '这套已保存的预设会换成现在的设置，并应用到使用全局配置的聊天。', {over: true}) || !d.live) return;
            if (!await save(d)) return;
            await ctx.api.storySavePreset({ id: selectedId, asGlobal: true });
            ctx.notify('已更新当前预设并同步为全局配置');
            d.close();
            refresh();
          } else if (presetAct === 'delete') {
            if (!selectedId) throw new Error('请先选择要删除的预设');
            if (!await ctx.confirm('删除这套配置预设？', '只删除预设条目，不会影响已生成的剧情记忆。',{over:true})) return;
            await ctx.api.storyDeletePreset(selectedId);
            ctx.notify('预设已删除');
            d.close();
            refresh();
          }
        } catch (error) {
          ctx.notify(error?.message || String(error), { error: true });
        }
        return;
      }
      if (e.target.closest('[data-action="import-legacy-facts"]')) {
        await ctx.api.storyImportLegacyFacts();
        ctx.notify('旧版数据已导入为事实卡片');
        d.close();
        refresh();
        return;
      }
      const cfg = e.target.closest('[data-cfg]')?.dataset.cfg;
      if (cfg === 'export') {
        const json = ctx.api.storyExportConfig();
        if (/"apiKey"\s*:\s*"[^"]/.test(json) && !await ctx.confirm('复制含密钥的配置？','配置中包含独立模型的接口密钥。请仅用于个人备份，不要分享到群聊。',{over:true})) return;
        await copyText(ctx.win, json);
        ctx.notify('配置 JSON 已复制到剪贴板');
      } else if (cfg === 'import') {
        openImportConfigDialog(() => d.close());
      } else if (cfg === 'disable') {
        if (!await ctx.confirm('在当前聊天停用「剧情」？', '停用后不再向本聊天注入提示词或自动总结，已有数据会保留，随时可以重新开启。',{over:true})) return;
        await ctx.api.storyDisable();
        ctx.notify('已在当前聊天停用「剧情」');
        d.close();
        refresh();
      }
    });
  }

