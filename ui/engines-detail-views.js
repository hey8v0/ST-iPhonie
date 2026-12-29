// Engine detail page renderers (NovelAI, General Image/GPT, ComfyUI, Embedding, Text LLM, Song)
// extracted from ui/engines.js while preserving R2-2 single-snapshot reads, drafts, and DOM bindings.
import { embedLimitFields, embedFormatChoices, embedProtocolChoices } from './embed-settings.js';
import { LYRIA_MODELS, REPLICATE_MODELS } from '../core/song-engines.js';
import { btn, esc, field, groupTitle, heading, help, input, plate, select, toggle } from './common.js';
import { billingDate } from './fish-account.js';
import { icon } from './icons.js';
import { GEMINI_BASE, GPT_PROTOCOLS, GPT_PROTOCOL_NAMES, GPT_TEMPLATES, gptNeedsKey, resolveGptProtocol } from '../core/image-engines.js';

const TIERS = { 0: '未订阅', 1: 'Tablet', 2: 'Scroll', 3: 'Opus' };

export function createEngineDetailViews({
  api,
  v,
  getEngine,
  getDirty,
  getSubscriptionState,
  relayNoSubscription,
  getTextState,
  getEmbedState,
  getGptState,
  getComfyInfo,
  card,
  moreButton,
  keyStoreBanner,
  keyBox,
  imageConnectionRow,
  nameOf,
  gptModelOptions,
  gptModelButtons,
  embedModelChipsHtml,
  embedModelMoreText,
  activeEmbedPool,
  extraParamsFold,
}) {
  const drawingWith = (id, st = null) => {
    const using = (st || api.getState()).draw.engine === id;
    return `<div class="setting-row"><span>绘图 App 用它来画</span>${using ? plate('正在用') : btn('use-draw-engine', '改用它画', 'chip-button', `data-engine="${id}"`)}</div>`;
  };

  function renderNovelAI() {
    const st = api.getState(), saved = api.keyStatus('nai'), d = st.draw;
    const { subscription, subscriptionError } = getSubscriptionState();
    v.root.dataset.engine = 'nai';
    v.draw(heading('NovelAI', moreButton(), 'Image Card')
      + keyStoreBanner()
      + card('nai', 'div', st)
      + groupTitle('连接', help('自己搭的 NovelAI 中转：路径要和官方一样（出图 /ai/generate-image，查订阅 /user/subscription），插件把请求原样发到「中转地址 + 路径」。留空就直连 NovelAI。\n\n中转不让网页直接访问（没开跨域 CORS）时，酒馆的 config.yaml 里 enableCorsProxy 是 true 的话，会自动经酒馆转发。酒馆用 HTTPS 打开时，中转也要用 HTTPS。连不上时，右上角「⋯」里的测试连接会说是哪里不通。填完点一下别处就保存了。'))
      + `<div class="group pad">${imageConnectionRow('nai')}
          ${keyBox(d.relay.url ? '中转密钥' : 'Persistent API Token', saved && (api.keyHint?.('nai') || '已保存'), d.relay.url ? '填中转要求的密钥' : '在 NovelAI 账户设置里获取，以 pst- 开头', d.relay.url ? '用了中转时，填中转要求的密钥（可能就是 NovelAI 的 pst- 密钥，也可能是中转自己发的）。密钥只保存在当前浏览器和酒馆地址。' : '插件直接连接 NovelAI，不经过酒馆。密钥只保存在当前浏览器和酒馆地址。')}
          ${field('中转地址', input('relay', d.relay.url, 'url', 'autocomplete="off" placeholder="留空直连，例如 https://nai.example.com"'))}
          ${d.relay.url ? toggle('relayOpus', '读不到订阅时按 Opus 算', d.relay.assumeOpus, '中转不转发查订阅的接口时打开：28 步、1024×1024 以内的非 V5 小图当作免费，可以自动出图。V5 的免费额度读不到，仍然会先问。账号不是 Opus 时，这些图会扣 Anlas。') : ''}
        </div>`
      + groupTitle('订阅', btn('refresh-subscription', icon('refresh') + '刷新', 'chip-button', saved ? '' : 'disabled'))
      + `<div class="group">
          <div class="setting-row"><span>档位</span><small>${subscription ? TIERS[subscription.tier] || '未知' : saved ? (relayNoSubscription() ? '中转不提供' : subscriptionError ? '读取失败' : '读取中') : '—'}</small></div>
          <div class="setting-row"><span>订阅到期</span><small>${esc(billingDate(subscription?.expiresAt) || '—')}</small></div>
          <div class="setting-row"><span>Anlas 余额</span><strong>${subscription ? subscription.anlas : '—'}</strong></div>
          <div class="setting-row"><span>免费小图</span><small>${subscription ? (subscription.unlimited ? 'V4.5 及更早：无限（28 步、1024×1024 以内）' : subscription.active ? '仅 Opus 可用：每张图都会扣 Anlas' : '订阅未生效：每张图都会扣 Anlas') : '—'}</small></div>
          ${subscription?.unlimited ? `<div class="setting-row"><span>V5 免费额度</span><small>${subscription.usage ? (subscription.usage.negative || subscription.usage.percent < 2 ? `${subscription.usage.percent}% · 已用完，会扣 Anlas` : `还剩 ${subscription.usage.percent}%，会慢慢恢复`) : '未读到'}</small></div>` : ''}
        </div>${relayNoSubscription() ? `<p class="hint">这个中转不转发查订阅（插件请求的是「中转地址/user/subscription」），出图不受影响。${d.relay.assumeOpus ? '已经按 Opus 算，小图会自动出。' : '想让新回复自动出图，打开上面的「读不到订阅时按 Opus 算」。'}右上角「⋯」里的「测试连接」可以单独检查出图接口。</p>` : subscriptionError ? `<p class="error-copy hint">${esc(subscriptionError)}</p>` : ''}`
      + `<div class="actions">${btn('open-draw', icon('paint') + '打开绘图', 'secondary')}</div>`);
  }

  function renderGpt() {
    const st = api.getState(), saved = api.keyStatus('gpt'), g = st.draw.gpt;
    const { gptList, gptStatus } = getGptState();
    const proto = g.protocol || 'auto', resolved = resolveGptProtocol(g);
    const isGeminiOfficial = resolved === 'gemini' && (!g.url || g.url === GEMINI_BASE);
    const optionalKey = !gptNeedsKey(g);
    const keyLabel = isGeminiOfficial ? 'Gemini API Key' : optionalKey ? '接口密钥（可留空）' : 'OpenAI API Key';
    const keyPlaceholder = isGeminiOfficial ? 'AIza 开头（Google AI Studio 获取）' : optionalKey ? '本地无密钥反代可留空；有密钥再填' : 'sk- 开头';
    v.root.dataset.engine = 'gpt';
    v.draw(heading('通用生图', moreButton(), 'Image Card')
      + keyStoreBanner()
      + card('gpt', 'div', st)
      + groupTitle('连接', help('支持 OpenAI 官方、Gemini 原生，以及各类中转/反代（如 pg 反代的 Nano Banana / gemini-image、OpenRouter、NewAPI）。\n\n· 自动识别：填 Google 官方或 /v1beta 地址走 Gemini 原生；模型名含 nano-banana / gemini-*-image 走对话生图（/chat/completions）；其他走 OpenAI 图像接口（/images/generations）。识别不准时可在下方「接口格式」手动指定。\n· 本地无密钥反代：填完自定义反代地址后，密钥可以留空（尤其在带密码的云酒馆上，不填多余的假密钥可避免与云酒馆登录验证冲突）；浏览器无法直连或无 CORS 时会自动经酒馆 /proxy/ 转发（需开启酒馆 enableCorsProxy: true）。\n· 接口地址：留空直连 OpenAI，中转填到 /v1 为止，Gemini 原生填到 /v1beta 为止。填完点一下别处即自动保存。\n· 画幅、画质和「每张先问」在绘图 App 的「参数」里改；多套中转或账号可在右上角「⋯ → 连接」里分组保存。'))
      + `<div class="group pad">${drawingWith('gpt', st)}${imageConnectionRow('gpt')}
          ${keyBox(keyLabel, saved && (api.keyHint('gpt') || '已保存'), keyPlaceholder, optionalKey ? '你的本地反代如果没有设密钥，直接留空即可（云酒馆带密码时留空可避免授权冲突）。直连不通时会自动经酒馆代理转发。' : '插件从浏览器请求你填写的接口，直连不通时会自动经酒馆代理转发；密钥只保存在当前浏览器和酒馆地址。费用按对应接口方计费。')}
          ${field('接口地址', input('gpt-url', g.url, 'url', 'autocomplete="off" placeholder="留空直连官方，或填中转 /v1 地址"'))}
          ${field('接口格式', select('gpt-protocol', proto, GPT_PROTOCOLS.map(k => [k, GPT_PROTOCOL_NAMES[k]])), '· 自动识别：根据地址和模型名自动匹配，绝大多数中转不用改。\n· OpenAI 图像接口：走 /images/generations（gpt-image、dall-e、flux 等）。\n· OpenAI 对话生图：走 /chat/completions（pg 反代 / OpenRouter / NewAPI 的 Nano Banana、gemini-*-image）。\n· Gemini 原生接口：走 :generateContent（Google AI Studio 官方或 Gemini 原生反代）。')}
          ${field('模型', `<div class="music-selfhost">${input('gpt-model', g.model, 'text', `list="sttts-gpt-models" autocomplete="off" spellcheck="false"`)}${btn('gpt-models', icon('refresh') + '读取', 'secondary small')}</div><datalist id="sttts-gpt-models">${gptModelOptions()}</datalist>`, '「读取」列出当前连接提供的模型（图像模型会排在前面）；没有列出的自定义名称也可以直接手填，以中转或服务方提供的名称为准。')}
          <p class="hint" data-gpt-status aria-live="polite">${esc(gptStatus)}</p>
          <div class="combo-menu model-list" data-gpt-model-list ${gptList.length ? '' : 'hidden'}>${gptModelButtons(g.model)}</div>
          <details class="tool-fold gpt-templates-fold"><summary>${icon('wand')}常见填法（一键套用）</summary><div class="gpt-template-list">${GPT_TEMPLATES.map(t => `<button type="button" class="gpt-tpl-btn" data-action="gpt-template" data-template="${esc(t.id)}"><strong>${esc(t.name)}</strong><small>${esc(t.note)}</small></button>`).join('')}</div></details>
        </div>
        <div class="actions">${btn('open-draw', icon('paint') + '打开绘图', 'secondary')}</div>`);
  }

  function renderComfy() {
    const st = api.getState(), c = st.draw.comfy, info = getComfyInfo();
    v.root.dataset.engine = 'comfy';
    v.draw(heading('ComfyUI', '', 'Image Card') + card('comfy', 'div', st) + `<div class="group">${drawingWith('comfy', st)}</div>`
      + groupTitle('连接', help('出图由酒馆转发给 ComfyUI，地址要填酒馆所在设备能打开的。\n\n· 酒馆和 ComfyUI 在同一台电脑：http://127.0.0.1:8188\n· 酒馆装在手机上，或 ComfyUI 在另一台电脑：http://那台电脑的局域网地址:端口（如 192.168.1.11:8188）。ComfyUI 要加 --listen，防火墙要放行这个端口。'))
      + `<div class="group pad">
        ${field('ComfyUI 地址', `<div class="music-selfhost">${input('comfy-url', c.url, 'url', 'autocomplete="off" placeholder="http://127.0.0.1:8188"')}${btn('comfy-test', icon('refresh') + '测试', 'secondary small')}</div>`, '填完点一下别处就保存了。')}
        ${info ? `<div class="comfy-note${info.error ? ' error-copy' : ''}">${info.error ? `${/^https?:\/\/(127\.|localhost|\[::1\])/i.test(c.url) ? '连接失败：127.0.0.1 是酒馆所在的设备，ComfyUI 在别的电脑上要填它的局域网地址' : '连接失败'} ${help(info.error)}` : `连接正常${info.models?.length ? ` · ${info.models.length} 个模型` : ''}`}</div>` : ''}
        <details class="tool-fold"><summary>${icon('alert')}读不到节点和文件列表？</summary><div>
          ${field('读取方式', select('comfy-transport', c.loraTransport, [['tavern', '经酒馆代理'], ['direct', '浏览器直连']]), '节点选项、LoRA 列表和 ComfyUI 里存的工作流要这样读（出图不用）。一种读不到时会自动试另一种。\n\n· 经酒馆代理：酒馆 config.yaml 里设 enableCorsProxy: true，改完重启酒馆。\n· 浏览器直连：ComfyUI 加 --enable-cors-header，而且这台设备打得开 ComfyUI 的地址。\n\n都不行也能画：用文件导入工作流，文件名手填。')}
        </div></details>
      </div><div class="actions">${btn('open-draw', icon('paint') + '去绘画 · 工作流与 LoRA', 'secondary')}<a class="secondary comfy-open" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">打开 ComfyUI 网页</a></div>`);
  }

  function renderEmbed() {
    const { embedDraft: all, embedPreset, embedModels, embedAllModels, embedShowAll, embedModelQuery, embedModelStatus } = getEmbedState();
    const e = embedPreset(), hint = api.embedKeyHint?.(e.id) || '', saved = !!hint;
    v.root.dataset.engine = 'embed';
    v.draw(heading('向量模型', (saved || all.presets.length > 1) ? moreButton() : '', 'Vector Card')
      + keyStoreBanner()
      + card('embed', 'div')
      + groupTitle('做什么用', help('聊天的「记忆」和剧情 App（选复用小手机向量模型时）会用这里的接口把旧消息编成语义向量。\n不开：在本地按字词找，人名、地名、说过的原话找得准，不花钱。\n开了：按意思找旧剧情（比如“上次吵架”能找到没出现“吵架”两个字的那段），每次多一次很便宜的 Embedding 请求；换模型后旧聊天会重新建索引。'))
      + `<div class="group pad">${toggle('embed-enabled', '记忆用向量模型找旧聊天', all.enabled)}</div>`
      + groupTitle('接口', help('可以存好几套向量接口：名字、地址、密钥、模型与高级兼容性各一份，点一下切换正在用的那套。每套的密钥分开保存；删掉一套（右上角「⋯」），它的密钥也一起删掉。切换、新建、删除和改名都要点下面的「保存」才生效。'))
      + `<div class="group pad">
          <div class="text-presets">${all.presets.map(p => `<button type="button" class="combo-chip" data-action="embed-preset" data-id="${esc(p.id)}" aria-pressed="${p.id === all.active}">${esc(p.name)}</button>`).join('')}${btn('embed-new', icon('add'), 'chip-button', 'aria-label="新建一套向量接口"')}</div>
          ${field('名字', input('embed-name', e.name, 'text', 'maxlength="40" autocomplete="off"'))}
          ${field('接口地址', input('embed-url', e.url, 'url', 'autocomplete="off" placeholder="https://api.siliconflow.cn/v1"'), '填到 /v1 为止，后面的 /embeddings 不用写。OpenAI 格式的 Embedding 接口都可以：OpenAI、硅基流动（有免费的 BAAI/bge-m3）、OpenRouter、各种中转站、本地的 Ollama。接口要允许网页直接访问（CORS）。')}
          ${keyBox('API Key', saved && hint, '这个接口的密钥（本地接口可以不填）', '填完点一下别处就保存了。密钥只保存在当前浏览器和酒馆地址，不会写进设置或备份。', e.id)}
          ${field('模型', input('embed-model', e.model, 'text', 'autocomplete="off" placeholder="例如 text-embedding-3-small、BAAI/bge-m3"'), '要选 Embedding 模型（名字里常有 embed、bge、e5），聊天模型用不了。换模型后旧聊天会重新建索引。')}
          <div class="actions">${btn('embed-models', icon('refresh') + '读取模型列表', 'secondary')}${btn('embed-test', icon('eye') + '测试一下', 'secondary')}</div>
          ${embedAllModels.length ? `<div class="model-picker-tools">
            ${embedModels.length && embedAllModels.length > embedModels.length ? `<div class="model-picker-scope" role="group" aria-label="模型筛选范围">
              <button type="button" class="combo-chip" data-action="embed-model-scope" data-scope="likely" aria-pressed="${!embedShowAll}">推荐 Embedding（${embedModels.length}）</button>
              <button type="button" class="combo-chip" data-action="embed-model-scope" data-scope="all" aria-pressed="${embedShowAll}">全部模型（${embedAllModels.length}）</button>
            </div>` : ''}
            ${activeEmbedPool().length > 8 || embedModelQuery ? `<input type="search" class="model-picker-search" data-embed-model-search value="${esc(embedModelQuery)}" placeholder="搜索模型名…" autocomplete="off" aria-label="搜索向量模型">` : ''}
          </div>` : ''}
          <div class="combo-menu model-list" data-model-list ${embedAllModels.length ? '' : 'hidden'}>${embedModelChipsHtml(e.model)}</div>
          <p class="hint" data-model-more ${embedModelMoreText() ? '' : 'hidden'}>${esc(embedModelMoreText())}</p>
          <p class="hint" data-text-status>${esc(embedModelStatus)}</p>
          ${extraParamsFold('embed', e.extraParams, true)}
        </div>`
      + groupTitle('高级兼容性') + `<div class="group pad">
          ${embedLimitFields.map(([key, label]) => field(label, input('embed-limit-' + key, e.limits?.[key] || '', 'number', 'min="1" placeholder="自动"'))).join('')}
          ${field('输入格式', select('embed-limit-inputFormat', e.limits?.inputFormat || '', embedFormatChoices))}
          ${field('接口协议', select('embed-limit-protocol', e.limits?.protocol || '', embedProtocolChoices))}
          ${btn('embed-test-advanced', '测试批量与长文本', 'secondary')}
        </div>`
      + `<div class="savebar"><span class="save-state" data-save-state>${getDirty() ? '未保存' : '已保存'}</span>${btn('save-embed', '保存', 'primary')}</div>`);
  }

  function renderText() {
    const { textDraft: all, textPreset, textProfilePick, models } = getTextState();
    const t = textPreset(), hint = api.textKeyHint?.(t.id) || '', saved = !!hint, custom = all.source === 'custom';
    const tavernProfiles = api.tavernConnectionProfiles?.() || { available: false, profiles: [] };
    const mode = t.profile || textProfilePick ? 'profile' : t.proxy ? 'proxy' : 'direct';
    const profileOptions = () => {
      const list = tavernProfiles.profiles.map(p => [p.id, p.model ? `${p.name}（${p.model}）` : p.name]);
      if (t.profile && !tavernProfiles.profiles.some(p => p.id === t.profile)) list.unshift([t.profile, '已删除的连接配置（请重选）']);
      if (!t.profile) list.unshift(['', '请选择一个酒馆连接配置']);
      return list;
    };
    const isArk = /volces\.com|volcengine/i.test(t.url || '');
    const isArkCoding = /volces\.com\/api\/coding/i.test(t.url || '');
    const modeHelp = '· 填写接口地址（浏览器直连）：从当前浏览器直接请求你的 OpenAI 兼容接口。\n· 填写接口地址（经酒馆后端转发）：经酒馆原生后端接口转发聊天与读取模型，不走 /proxy/，既能解决跨域（CORS），也不会与云酒馆的 Basic Auth 账号密码登录冲突，也无需手动开启 enableCorsProxy。\n· 使用酒馆连接配置（Connection Profile）：直接选用酒馆「API 连接 → 连接配置」里保存的其他模型，全程走酒馆后端，不影响正文主模型，也不必重复填密钥。\n\n三种方式都会将请求与回复完整记录在小手机「日志」中。';
    v.root.dataset.engine = 'llm';
    v.draw(heading('文字模型', custom && (saved || all.presets.length > 1) ? moreButton() : '', 'Text Card')
      + keyStoreBanner()
      + card('llm', 'div')
      + groupTitle('谁来写手机里的字', help('手机里的字：聊天回复、朋友圈、来电，以及正文配图时挑画面。正文本身始终用酒馆的模型。\n酒馆主模型：和正文一样，用酒馆当前连接的模型，换了酒馆的模型手机也跟着换。\n自定义接口：用你自己的 OpenAI 兼容接口（可选浏览器直连或经酒馆后端转发），或直接选用酒馆里保存的其他「连接配置（Connection Profile）」，正文和手机可以用不同的模型。'))
      + `<div class="group pad"><div class="segmented" style="margin:0">${[['tavern', '酒馆主模型'], ['custom', '自定义接口']].map(([k, l]) => `<button type="button" data-action="text-source" data-source="${k}" aria-pressed="${all.source === k}">${l}</button>`).join('')}</div>
</div>`
      + (custom ? groupTitle('接口', help('可以存好几套自定义接口：连接方式、地址/配置、模型、密钥、温度、长度各一份，点一下切换正在用的那套。每套的密钥分开保存；删掉一套（右上角「⋯」），它的密钥也一起删掉。切换、新建、删除和改名都要点下面的「保存」才生效。'))
        + `<div class="group pad"><div class="text-presets">${all.presets.map(p => `<button type="button" class="combo-chip" data-action="text-preset" data-id="${esc(p.id)}" aria-pressed="${p.id === all.active}">${esc(p.name)}</button>`).join('')}${btn('text-new', icon('add'), 'chip-button', 'aria-label="新建一套接口"')}</div>
          ${field('名字', input('text-name', t.name, 'text', 'maxlength="40" autocomplete="off"'))}
          ${field('连接方式', select('text-mode', mode, [['direct', '填写接口地址（浏览器直连）'], ['proxy', '填写接口地址（经酒馆后端转发）'], ['profile', '使用酒馆连接配置（Connection Profile）']]), modeHelp)}
          ${mode === 'profile'
            ? (tavernProfiles.available && (tavernProfiles.profiles.length || t.profile)
              ? field('酒馆连接配置', select('text-profile', t.profile || '', profileOptions()), '来自酒馆「API 连接 → 连接配置」。小手机会在后台通过所选配置向酒馆后端发请求，不会切走当前写正文的主模型。')
              : `<p class="hint">${tavernProfiles.available ? '酒馆里还没有可用的连接配置：请先到酒馆顶部「API 连接 → 连接配置」新建并保存一套配置，再回到这里选择。' : '当前酒馆未启用「连接配置（Connection Manager）」扩展或版本不支持。可以在酒馆扩展管理里开启，或改用「经酒馆后端转发」。'}</p>`)
            : `${field('接口地址', input('text-url', t.url, 'url', 'autocomplete="off" placeholder="https://api.openai.com/v1"'), '填到 /v1（或火山方舟 /v3）为止，后面的 /chat/completions 不用写。OpenAI 格式的服务都可以：OpenAI、DeepSeek、OpenRouter、硅基流动、火山方舟、各种中转站。如果接口不允许网页直接访问（CORS），或使用火山 Coding Plan（https://ark.cn-beijing.volces.com/api/coding/v3），把「连接方式」改成「经酒馆后端转发」即可。')}
          ${isArkCoding && mode === 'direct' ? '<p class="hint">火山方舟 Coding Plan 建议把上面的「连接方式」切换为「经酒馆后端转发」或「使用酒馆连接配置」，并填写 Coding Plan 专属密钥与套餐支持的模型名（官方对非编程场景可能有风控与限额）。</p>' : ''}
          ${keyBox('API Key', saved && hint, isArkCoding ? 'Coding Plan 专属 API Key' : '这个接口的密钥（本地模型可以不填）', '填完点一下别处就保存了。密钥只保存在当前浏览器和酒馆地址，不会写进设置或备份。', t.id)}
          ${field('模型', `<div class="music-selfhost">${input('text-model', t.model, 'text', `autocomplete="off" placeholder="${isArkCoding ? '例如 ark-code-latest、doubao-seed-2.0-code' : isArk ? '推理接入点 ID（ep- 开头）或模型名' : '例如 gpt-4o-mini、deepseek-chat'}"`)}${btn('text-models', icon('refresh') + (isArk ? '选模型' : '读取'), 'secondary small')}</div>`, isArkCoding ? '点「选模型」可直接点选火山方舟 Coding Plan 常用模型（推荐 ark-code-latest 跟随控制台切换）及最近用过的模型，也可手填任意模型名。请使用 Coding Plan 专属密钥并选「经酒馆后端转发」或「使用酒馆连接配置」。' : isArk ? '点「选模型」可点选常用模型参考与最近用过的模型，也可直接手填推理接入点 ID（ep- 开头）或已开通的模型名；Coding Plan 请填 https://ark.cn-beijing.volces.com/api/coding/v3 与专属密钥。' : '「读取」列出这个接口有哪些模型（含最近用过的模型），点一个就选上。')}
          <div class="combo-menu model-list" data-model-list ${models.length ? '' : 'hidden'}>${models.map(m => `<button type="button" class="combo-chip" data-action="text-pick" data-model="${esc(m)}" aria-pressed="${m === t.model}">${esc(m)}</button>`).join('')}</div>
          <p class="hint" data-text-status></p>`}
          ${field('温度', input('text-temperature', t.temperature, 'number', 'min="0" max="2" step="0.05"'), '越高越随性，越低越稳定。0.7–1 比较常用。')}
          ${field('流式', select('text-stream', t.stream === false ? 'off' : 'on', [['on', '流式（默认）'], ['off', '不用流式']]), '流式：回复一边写一边传回来，模型想得久、写得长也不会等到超时。\n\n不用流式：等整条写完一次给回来。有的模型或中转（比如一些 Gemini 的接口）流式传回来的回复会被截断、只剩一半，改成「不用流式」就好；一次最多等 5 分钟。')}
          ${field('思考', select('text-thinking', t.thinking || 'auto', [['auto', '按模型默认'], ['off', '关掉思考']]), '会先思考的模型（GLM、Qwen3、豆包、DeepSeek 思考版……）写手机里的字时可以关掉思考：快很多，也省钱，长度不会被思考用光。插件会发 enable_thinking: false 和 thinking: disabled，大多数接口认其中一个；接口报错不认识这些参数时改回「按模型默认」。')}
          ${field('最长回复（tokens）', input('text-maxTokens', t.maxTokens, 'number', 'min="64" max="128000" step="1"'), '一次回复最多写多少（最多 128000），所有用到文字模型的地方都至少给这么多。配音、配图规划这些要重写整段正文的，正文很长时会自动给到更多，不会比这里少。会先思考的模型，思考也算在里面。')}
          ${mode !== 'profile' ? extraParamsFold('text', t.extraParams, false) : ''}
        </div>` : '')
      + `<div class="savebar"><span class="save-state" data-save-state>${getDirty() ? '未保存' : '已保存'}</span>${btn('save-text', '保存', 'primary')}</div>`);
  }

  function renderSong() {
    const st = api.getState(), id = getEngine(), hint = api.keyHint(id), saved = !!hint, s = st.music.sing;
    const keep = '填完点一下别处就保存了。密钥只保存在当前浏览器和酒馆地址，不会写进设置或备份。';
    const about = {
      stepfun: '阶跃星辰的 StepAudio 3 Music。在 platform.stepfun.com 注册（要实名），建一个 API Key。限时免费到 2026 年 11 月 8 日（北京时间），之后每小时音频 16 元，一首 3 分钟大约 0.8 元。一首多长由模型决定，通常 1 到 3 分钟。',
      lyria: 'Google 的 Lyria，从 aistudio.google.com 拿密钥，要开了付费的才能用，一首 0.08 美元，没有免费额度。中国大陆和香港不在它的支持地区，在这些地方要填中转地址。',
      replicate: 'Replicate 是一个模型平台，上面有 MiniMax、ACE-Step 这些会唱歌的模型，按次收费，从 replicate.com/account/api-tokens 拿密钥。\n\n它的接口不让网页直接访问，要经过酒馆的转发：在酒馆的 config.yaml 里把 enableCorsProxy 改成 true，重启酒馆。TauriTavern 这类 App 酒馆现在没有转发，用不了。',
    }[id];
    v.root.dataset.engine = id;
    v.draw(heading(nameOf(id), saved ? moreButton() : '', 'Music Card')
      + keyStoreBanner()
      + card(id, 'div', st)
      + groupTitle('连接', help(about))
      + `<div class="group pad">${keyBox('API Key', saved && hint, { stepfun: '阶跃星辰开放平台的 API Key', lyria: 'Google AI Studio 的 API Key', replicate: 'r8_ 开头的 API Token' }[id], keep)}
        ${id === 'lyria' ? field('模型', select('song-lyriaModel', s.lyriaModel, LYRIA_MODELS)) + field('中转地址（可不填）', input('song-lyriaUrl', s.lyriaUrl, 'url', 'autocomplete="off" placeholder="留空直连 Google"'), '填到 /v1beta 前面为止。中转要转发 /v1beta/interactions，还要允许网页直接访问。') : ''}
        ${id === 'replicate' ? field('模型', `${input('song-replicateModel', s.replicateModel, 'text', 'autocomplete="off" spellcheck="false" placeholder="作者/模型名"')}<div class="write-chips" role="group" aria-label="模型">${REPLICATE_MODELS.map(m => `<button type="button" class="combo-chip" data-action="song-pick" data-model="${esc(m.id)}" aria-pressed="${m.id === s.replicateModel}">${esc(m.name)}<small>约 $${m.price}</small></button>`).join('')}</div>`, '点一个就选上。MiniMax Music 1.5 便宜，但歌词最多 600 字。别的模型写成「作者/模型名」：会读它要什么参数，有歌词和风格参数的才能用。') : ''}</div>`
      + `<p class="hint">用它写歌：音乐 App → 写歌。</p>`);
  }

  return {
    renderNovelAI,
    renderGpt,
    renderComfy,
    renderEmbed,
    renderText,
    renderSong,
  };
}
