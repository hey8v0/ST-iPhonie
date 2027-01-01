import {isDoubaoV3} from '../core/doubao.js';
import {SONG_KEYS, SING_NAMES} from '../core/song-engines.js';
import {createView, esc, engines, btn, field, input, select, textArea, toggle, heading, help, groupTitle, plate, menu} from './common.js';

const TIERS = {0: '未订阅', 1: 'Tablet', 2: 'Scroll', 3: 'Opus'};

import {fishAccount, fishAccountFacts} from './fish-account.js';
import {openCustomPresetExportDialog, openCustomPresetImportDialog} from './engines-preset-dialogs.js';
import {fishProbeReportHTML, customBalanceGroupHTML, pricedBalanceGroupHTML, extraParamsFoldHTML} from './engines-list-views.js';
import {createEngineDetailViews} from './engines-detail-views.js';
import {icon, spark} from './icons.js';
import {swipeRow, mountSwipeList} from './swipe-list.js';
import {layerSort} from './layer-sort.js';
import {layerTree, tidyGroups, arrangeRows} from '../core/layers.js';
import {fly, nudge} from './carry.js';
import {lockSliders} from './slider-lock.js';
import {openCustomCatalog, modelPicker} from './custom-catalog.js';
import {openPronunciationSheet} from './pronunciation.js';
import {countActivePronunciation} from '../core/pronunciation.js';
import {voiceModelControl, chooseVoiceModel, readVoiceModelChoices} from './voice-model-picker.js';
import {catalogDefaults, officialSpeechService, CUSTOM_TEMPLATES, CUSTOM_EMOTION_RULE_PRESETS, voicesFromFolder, shortLanguage, customHint, customSlots, allowsAutoModel, diagnoseCustomConfig, voiceFromLink} from '../core/custom-voice.js';
import {applyPresetDefinition, checkCustomKeyAuthorization, parsePresetControls, parseControlValues, coerceControlValue, formatControlValue, parseBalanceCatalog} from '../core/custom-preset.js';
import {proxyUpstream} from '../core/proxy-url.js';
import {cleanAddress, fromCurl} from '../core/custom-detect.js';
import {getArkModelCatalog, getRecentModels, mergeModelCandidates} from '../core/llm-catalog.js';
import {isLikelyEmbeddingModel} from '../core/llm.js';
import {normalizeEmbed} from '../core/embed.js';
import {countExtraParams, normalizeExtraParams, parseExtraParams} from '../core/extra-params.js';
import {GEMINI_BASE, GPT_TEMPLATES, resolveGptProtocol, gptNeedsKey} from '../core/image-engines.js';

const GPT_PROTO_SHORT = {auto: '自动', images: '图像', chat: '对话', gemini: 'Gemini'};

export function enginesApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'engines'), drafts = new Map();
  let engine = null, dirty = false, subscription = null, subscriptionError = '', subscriptionStatus = 0, textDraft = null, textProfilePick = false, models = [], subscriptionLoad = 0;
  const voiceDirectories=new Map();
  // ComfyUI: what the last connection check found ({models, samplers, schedulers} or {error}), and the tavern's workflows.
  let comfyInfo = null, comfyRequest = 0;
  let gptList = [], gptStatus = '', gptRequest = 0;
  let customVoiceQuery = '', customVoiceSwipe = null;
  // The wallet is a stack: the last card is the one in front. A tap on another card draws it to the front; a tap on
  // the front card opens it.
  // The cards come in three pockets: 图像 (the drawing engines), 语音 (the voice engines), 文字 (text and vector models).
  // order: the cards from back to front (the last of each pocket is in front); the engine in use starts in front.
  const GROUPS = [
    {id: 'image', title: '图像', en: 'IMAGE', glyph: 'image', ids: ['nai', 'gpt', 'comfy']},
    {id: 'voice', title: '语音', en: 'VOICE', glyph: 'wave', ids: Object.keys(engines)},
    {id: 'text', title: '文字', en: 'TEXT · VECTOR', glyph: 'chat', ids: ['embed', 'llm']},
    {id: 'music', title: '音乐', en: 'MUSIC', glyph: 'music', ids: [...SONG_KEYS].reverse()}];
  const groupOf = id => GROUPS.find(g => g.ids.includes(id));
  let order = (() => {
    const s = api.getState(), voices = Object.keys(engines).sort((a, b) => s.routes.filter(r => r.engine === a).length - s.routes.filter(r => r.engine === b).length);
    const drawing = ['nai', 'gpt', 'comfy'].filter(x => x !== s.draw.engine);
    return [...drawing, s.draw.engine, ...voices, 'embed', 'llm', ...[...SONG_KEYS].reverse()];
  })();
  /** The card in front of its pocket. */
  const frontOf = id => groupOf(id).ids.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b)).at(-1);
  // 向量模型 being edited (not saved yet).
  let embedDraft = null, embedModels = [], embedAllModels = [], embedShowAll = false, embedModelQuery = '', embedModelStatus = '';
  const resetEmbedModels = () => { embedModels = []; embedAllModels = []; embedShowAll = false; embedModelQuery = ''; embedModelStatus = ''; };
  const activeEmbedPool = () => (embedShowAll || !embedModels.length) ? embedAllModels : embedModels;
  const filteredEmbedModels = () => {
    const pool = activeEmbedPool();
    const q = embedModelQuery.trim().toLowerCase();
    return q ? pool.filter(m => m.toLowerCase().includes(q)) : pool;
  };
  const EMBED_CHIP_LIMIT = 120;
  function embedModelChipsHtml(selectedModel) {
    const list = filteredEmbedModels();
    if (!list.length) return embedModelQuery.trim() ? '<span class="model-picker-empty">没有匹配的模型，换个关键词或直接手填</span>' : '';
    return list.slice(0, EMBED_CHIP_LIMIT).map(m => `<button type="button" class="combo-chip" data-action="embed-pick" data-model="${esc(m)}" aria-pressed="${m === selectedModel}" title="${esc(m)}">${esc(m)}</button>`).join('');
  }
  function embedModelMoreText() {
    const list = filteredEmbedModels();
    const extra = list.length - EMBED_CHIP_LIMIT;
    return extra > 0 ? `仅显示前 ${EMBED_CHIP_LIMIT} 个（还有 ${extra} 个），输入关键词可快速筛选` : '';
  }
  function paintEmbedModelList() {
    if (v.disposed || engine !== 'embed') return;
    const list = v.root.querySelector('[data-model-list]');
    const more = v.root.querySelector('[data-model-more]');
    const current = embedPreset()?.model || '';
    if (list) {
      list.innerHTML = embedModelChipsHtml(current);
      list.hidden = !embedAllModels.length;
    }
    if (more) {
      const note = embedModelMoreText();
      more.textContent = note;
      more.hidden = !note;
    }
  }
  const IMAGE = ['nai', 'gpt', 'comfy'];
  // Voice balances shown on the ElevenLabs, Fish, and balance-capable Custom cards: key -> {value, error, loading}.
  const balances = new Map(), PRICED = ['eleven', 'fish'];
  const number = n => Number(n).toLocaleString('zh-CN');
  const customSetId = () => api.customSetList?.().find(p => p.current)?.id || 'default';
  const balanceKey = id => id === 'custom' ? `custom:${customSetId()}` : id;
  const customHasBalance = (params = null) => {
    const p = params || (engine === 'custom' ? draft()?.params : api.getState().connections.custom?.params);
    return !!(String(p?.balanceUrl || '').trim() && parseBalanceCatalog(p?.balanceCatalog));
  };
  const customBalanceNeedsKey = params => /\{\{\s*(?:key|api_key)\s*\}\}/i.test([params?.headers, params?.balanceUrl].join('\n'));
  let fishCredits = {}, fishCreditLoad = 0, fishCreditRefreshQueued = false;
  const fishCreditText = () => fishCredits.loading ? '读取中…' : fishCredits.error ? '读取失败' : fishCredits.value?.remaining != null ? number(fishCredits.value.remaining) : fishCredits.value ? '未返回数值' : '—';
  const fishCreditNote = () => fishCredits.error || (fishCredits.value?.remaining === null ? '服务返回了积分明细，但没有可识别的剩余数值，可尝试刷新积分。' : '这里是 Fish 网页订阅积分，不是 API 美元余额；配音后自动更新。');
  function paintFishCredits() {
    if (v.disposed || !api.fishSubscriptionStatus?.().connected) return;
    for (const node of v.root.querySelectorAll('[data-fish-credit-balance]')) node.textContent = fishCreditText();
    for (const node of v.root.querySelectorAll('[data-fish-credit-note]')) { node.textContent = fishCreditNote(); node.classList.toggle('error-copy', !!fishCredits.error); }
    for (const node of v.root.querySelectorAll('[data-fish-account-facts]')) node.innerHTML = fishAccountFacts(fishCredits.value);
    for (const node of v.root.querySelectorAll('[data-action=fish-refresh]')) node.disabled = !!fishCredits.loading;
  }
  function clearFishCredits() { fishCreditLoad++; fishCredits = {}; fishCreditRefreshQueued = false; }
  async function loadFishCredits(refresh = false) {
    if (v.disposed || !api.fishSubscriptionStatus?.().connected) return;
    if (fishCredits.loading) { if (refresh) fishCreditRefreshQueued = true; return; }
    if (!refresh && fishCredits.loaded && Date.now() - fishCredits.loaded < 60000) return;
    const ticket = ++fishCreditLoad;
    fishCredits = {...fishCredits, loading: true}; paintFishCredits();
    try {
      if (!api.fishSubscriptionCredits) throw Error('积分读取功能未加载，请更新完整插件并刷新酒馆页面');
      const value = await api.fishSubscriptionCredits(refresh);
      if (ticket !== fishCreditLoad || v.disposed || !api.fishSubscriptionStatus?.().connected) return;
      fishCredits = {value, loading: false, error: '', loaded: Date.now()};
    } catch (error) {
      if (ticket !== fishCreditLoad || v.disposed || !api.fishSubscriptionStatus?.().connected) return;
      fishCredits = {loading: false, error: error.message, loaded: Date.now()};
    }
    // Update only the balance nodes: a slow response must not erase a key or parameter being typed.
    paintFishCredits();
    if (fishCreditRefreshQueued) { fishCreditRefreshQueued = false; return loadFishCredits(true); }
  }
  const balanceText = id => {
    const b = balances.get(id)?.value;
    if (!b) return '—';
    return b.kind === 'characters' ? number(b.left) : '$' + b.credit.toFixed(2);
  };
  async function loadBalance(id, refresh = false, st = null) {
    if (id === 'fish' && fishChannelNow(st) === 'subscription') {
      await loadFishCredits(refresh);
      return !fishCredits.error;
    }
    if (id === 'custom') {
      const c = engine === 'custom' ? draft() : (st || api.getState()).connections.custom;
      if (!customHasBalance(c?.params)) return false;
      const saved = api.keyStatus('custom');
      if (customBalanceNeedsKey(c.params) && !saved) return false;
      if (saved && !checkCustomKeyAuthorization(c.params, c.params.balanceUrl, true).ok) return false;
      const key = balanceKey('custom'), entry = balances.get(key) || {};
      balances.set(key, {...entry, loading: true});
      let ok = false;
      try { balances.set(key, {value: await api.voiceBalance('custom', refresh), error: '', loading: false}); ok = true; }
      catch (error) { balances.set(key, {value: entry.value || null, error: error.message, loading: false}); }
      if (!v.disposed && engine === 'custom' && balanceKey('custom') === key) {
        const group = v.root.querySelector('[data-voice-balance-group]');
        if (group) group.outerHTML = balanceGroup();
      }
      return ok;
    }
    if (!PRICED.includes(id) || !api.keyStatus(id)) return false;
    const entry = balances.get(id) || {};
    balances.set(id, {...entry, loading: true});
    let ok = false;
    try { balances.set(id, {value: await api.voiceBalance(id, refresh), error: '', loading: false}); ok = true; }
    catch (error) { balances.set(id, {value: entry.value || null, error: error.message, loading: false}); }
    if (!v.disposed && engine === null) {
      // Patch the matching wallet card balance in place instead of rebuilding all 14 cards.
      const nodes = v.root.querySelectorAll(`.bank-card[data-engine="${id}"] [data-voice-balance]`);
      if (nodes.length) {
        const text = balanceText(id);
        for (const node of nodes) if (node.textContent !== text) node.textContent = text;
      } else {
        render();
      }
    } else if (!v.disposed && engine === id) {
      const group = v.root.querySelector('[data-voice-balance-group]');
      if (group) group.outerHTML = balanceGroup();
      for (const node of v.root.querySelectorAll('[data-voice-balance]')) node.textContent = balanceText(id);
    }
    return ok;
  }
  const draft = () => drafts.get(engine);
  function clearSaveMark() {
    const mark = v.root.querySelector('[data-action=save-connection] .save-mark.saved');
    if (!mark) return;
    mark.classList.remove('saved');
    for (const animation of mark.getAnimations?.() || []) animation.cancel();
  }
  const changed = () => {
    dirty = true;
    clearSaveMark();
    const state = v.root.querySelector('[data-save-state]');
    if (state) state.textContent = '未保存';
  };

  /** The saved keys of a voice engine, one compact row each: optional note, last characters, active state and 「⋯」 menu. */
  const keyRows = id => {
    const list = api.keyList?.(id) || [];
    if (!list.length) return '';
    const counts = new Map();
    for (const {tail} of list) counts.set(tail, (counts.get(tail) || 0) + 1);
    return `<div class="key-list">${list.map((k, i) => {
      // A masked suffix is only usable as a motion key when it identifies exactly one row.
      const flip = counts.get(k.tail) === 1 ? ` data-flip="key:${esc(id)}:${esc(k.tail)}"` : '';
      const sub = `<span class="key-sub"><span class="mono">•••• ${esc(k.tail)}</span>${k.refused ? '<small class="error-copy">这次被拒</small>' : ''}</span>`;
      const ident = k.note
        ? `<span class="key-ident has-note"><strong class="key-note">${esc(k.note)}</strong>${sub}</span>`
        : `<span class="key-ident">${sub}</span>`;
      const primary = k.current
        ? plate('正在用')
        : (list.length > 1 ? `<button type="button" class="text-button key-use-btn" data-action="use-key" data-index="${i}" aria-label="改用第 ${i + 1} 个密钥">用这个</button>` : '');
      return `<div class="key-row${k.current ? ' current' : ''}"${flip}><span class="key-no" aria-label="第 ${i + 1} 个">${i + 1}</span>${ident}<span class="key-acts">${primary}<button type="button" class="key-more-btn" data-action="key-more" data-index="${i}" aria-label="第 ${i + 1} 个密钥操作">${icon('more')}</button></span></div>`;
    }).join('')}</div>`;
  };
  /** The text model preset being edited (the draft's active one). */
  const textPreset = () => textDraft.presets.find(p => p.id === textDraft.active) || textDraft.presets[0];
  /** The embedding model preset being edited (the draft's active one). */
  const embedPreset = () => embedDraft.presets.find(p => p.id === embedDraft.active) || embedDraft.presets[0];
  const song = id => SONG_KEYS.includes(id);
  const nameOf = id => song(id) ? SING_NAMES[id] : id === 'nai' ? 'NovelAI' : id === 'gpt' ? '通用生图' : id === 'comfy' ? 'ComfyUI' : id === 'llm' ? '文字模型' : id === 'embed' ? '向量模型' : engines[id];
  function card(id, tag = 'button', stSnapshot = null) {
    // Share the synchronous render's read-only snapshot when provided; fall back to a fresh read otherwise.
    const st = stSnapshot || api.getState();
    const comfy = id === 'comfy', saved = comfy ? !!st.draw.comfy.url : api.keyStatus(id), nai = id === 'nai', llm = id === 'llm', vector = id === 'embed', d = st.draw, fishSubscribed = id === 'fish' && fishChannelNow(st) === 'subscription';
    const em = vector ? (engine === 'embed' && embedDraft ? embedDraft : st.embed) : null;
    const activeEmbedPreset = vector ? (em?.presets?.find(p => p.id === em.active) || em?.presets?.[0] || em) : null;
    const embedSaved = vector ? !!(activeEmbedPreset?.id ? api.embedKeyHint?.(activeEmbedPreset.id) : api.keyStatus('embed')) : saved;
    const name = nameOf(id), t = llm ? (engine === 'llm' && textDraft ? textDraft : st.text) : null, custom = t?.source === 'custom';
    const activeTextPreset = llm && custom ? (t.presets.find(p => p.id === t.active) || t.presets[0]) : null;
    const activeProfileInfo = activeTextPreset?.profile ? (api.tavernConnectionProfiles?.()?.profiles || []).find(p => p.id === activeTextPreset.profile) : null;
    const fields = song(id) ? [['MODEL', id === 'lyria' ? st.music.sing.lyriaModel : id === 'replicate' ? st.music.sing.replicateModel : 'StepAudio 3'], ['USE', '写歌']]
      : vector ? [['MODEL', activeEmbedPreset?.model || '未填写'], ['MEMORY', em.enabled ? '语义检索' : '本地检索']]
      : id === 'gpt' ? [['MODEL', d.gpt.model], ['API', (d.gpt.protocol || 'auto') === 'auto' ? `自动 · ${GPT_PROTO_SHORT[resolveGptProtocol(d.gpt)]}` : (GPT_PROTO_SHORT[d.gpt.protocol] || '图像')]]
      // A workflow that names its own model has nothing left to choose.
      : comfy ? [['MODEL', d.comfy.workflow && !d.comfy.workflow.includes('"%model%"') ? '工作流决定' : d.comfy.model ? d.comfy.model.replace(/\.[^.]*$/, '').slice(0, 18) : '未选'], ['WORKFLOW', d.comfy.workflows.find(p => p.id === d.comfy.activeWorkflow)?.name || '默认工作流']]
      : llm
      ? [['SOURCE', !custom ? 'TAVERN' : activeTextPreset?.profile ? 'TAVERN PROFILE' : activeTextPreset?.proxy ? 'CUSTOM · PROXY' : 'CUSTOM API'], ['MODEL', !custom ? '跟随酒馆' : activeTextPreset?.profile ? (activeProfileInfo?.model || activeProfileInfo?.name || '酒馆连接配置') : activeTextPreset?.model || '未填写']]
      : nai
      ? [['TIER', subscription ? TIERS[subscription.tier] || '未知' : '—'], ['ANLAS', subscription ? String(subscription.anlas) : '—']]
      : id === 'custom'
        ? [['API', (st.connections.custom.params.url || '').replace(/^https?:\/\//, '').split('/')[0] || '未填写'], ['VOICES', (st.connections.custom.params.voices || []).length + ' 个']]
      : fishSubscribed
        ? [['MODEL', st.connections.fish.model], ['BALANCE', fishCreditText()]]
      : PRICED.includes(id) && saved
        ? [['MODEL', st.connections[id].model], [id === 'eleven' ? 'CREDITS' : 'BALANCE', balanceText(id)]]
        : [['MODEL', st.connections[id].model], ['ROLES', st.routes.filter(r => r.engine === id && r.voice).length + ' 个角色']];
    const front = frontOf(id) === id;
    const attrs = tag === 'button' ? `data-action="engine" data-engine="${id}" aria-label="${name}，${front ? '点一下打开' : '点一下抽到最前面'}"` : `data-engine="${id}"`;
    const activeKeyNote = !comfy && (vector ? embedSaved : saved) ? (llm && activeTextPreset ? api.keyNote?.('llm', activeTextPreset.id) : vector && activeEmbedPreset ? api.keyNote?.('embed', activeEmbedPreset.id) : api.keyNote?.(id)) || '' : '';
    const activeHint = comfy ? '' : vector && activeEmbedPreset ? api.embedKeyHint?.(activeEmbedPreset.id) : llm && activeTextPreset ? api.textKeyHint?.(activeTextPreset.id) : api.keyHint?.(id);
    const dots = comfy ? '' : (activeKeyNote ? `${esc(activeKeyNote)} · •••• ${activeHint || '••••'}` : `•••• •••• •••• ${activeHint || '••••'}`);
    const ownApi = id === 'custom' ? (st.connections.custom.params.url || '').replace(/^https?:\/\//, '') : (id === 'gpt' && !saved && !gptNeedsKey(d.gpt) ? d.gpt.url.replace(/^\/proxy\//, '').replace(/^https?:\/\//, '') : '');
    const number = fishSubscribed ? '已连接 Fish 账户 · 订阅积分' : id === 'custom' ? (ownApi || '还没填接口地址 · 点卡片去填写') : id === 'gpt' && ownApi ? `${ownApi} · 无密钥反代` : vector ? (em.enabled ? (embedSaved ? dots : '未绑定密钥 · 本地接口可以不填') : '没开 · 记忆用本地检索') : comfy ? d.comfy.url.replace(/^https?:\/\//, '') : llm ? (custom ? (activeTextPreset?.profile ? (activeProfileInfo ? `酒馆连接：${activeProfileInfo.name}` : '酒馆连接配置') : saved ? dots : '未绑定密钥 · 点卡片去填写') : '用酒馆当前连接的模型') : saved ? dots : '未绑定密钥 · 点卡片去填写';
    return `<${tag} class="bank-card${tag === 'div' ? ' detail-card' : ''}" ${attrs}>${spark()}
      <span class="card-top"><span class="card-name">${name}</span><span class="card-kind">${IMAGE.includes(id) ? 'IMAGE' : song(id) ? 'MUSIC' : llm ? 'TEXT' : vector ? 'VECTOR' : 'VOICE'}${icon('nfc')}</span></span>
      <span class="card-chip"></span>
      <span class="card-number${number.startsWith('•') || activeKeyNote || comfy || ownApi ? '' : ' none'}${comfy || ownApi || activeKeyNote ? ' address' : ''}">${number}</span>
      <span class="card-bottom">${fields.map(([k, value]) => `<span><span class="k">${k}</span><span class="v"${fishSubscribed && k === 'BALANCE' ? ' data-fish-credit-balance' : PRICED.includes(id) && ['CREDITS', 'BALANCE'].includes(k) ? ' data-voice-balance' : nai && k === 'TIER' ? ' data-nai-tier' : nai && k === 'ANLAS' ? ' data-nai-anlas' : ''}>${esc(value)}</span></span>`).join('')}<span class="card-brand">ST-iPhonie</span></span></${tag}>`;
  }

  const relayNoSubscription = () => !subscription && subscriptionStatus === 404 && !!api.getState().draw.relay.url;
  /** What the relay check found, one line each for drawing and the subscription. */
  function probeReport(r) {
    const d = r.draw, s = r.subscription, where = r.relay ? '中转' : 'NovelAI';
    const draw = d.ok ? `✓ 出图接口通了${d.status === 429 ? '，不过账号现在正忙（429）' : ''}（只发了一个空请求试探，没有出图，不扣 Anlas）${d.via === 'proxy' ? '。中转不让网页直接访问，是经酒馆转发连上的，出图也会自动走酒馆' : ''}`
      : d.status === 0 ? `✗ ${esc(d.reason || `连不上${where}：${r.relay ? '地址不对，或者中转没有允许跨域（CORS）' : '网络不通'}`)}`
      : [401, 403].includes(d.status) ? `✗ ${where}拒绝了密钥（${d.status}）：请填写${r.relay ? '中转要求的' : '正确的'}密钥`
      : d.status === 404 ? `✗ 出图接口 404：插件请求的是「${esc(api.getState().draw.relay.url || 'https://image.novelai.net')}/ai/generate-image」，${where}不认这个路径。中转地址只填到这个路径前面为止。`
      : `? 出图接口返回 ${d.status}，说不准能不能出图，可以直接试着画一张`;
    const sub = s.ok ? `✓ 读到订阅：${TIERS[s.tier] || '未知档位'}`
      : r.relay && s.status === 404 ? `— 这个中转不转发查订阅，不影响出图。${api.getState().draw.relay.assumeOpus ? '已经按 Opus 算。' : '想自动出图，打开「读不到订阅时按 Opus 算」。'}`
      : `✗ 查订阅失败：${esc(s.message)}`;
    return `<div class="group pad"><p class="probe-line">${draw}</p><p class="probe-line">${sub}</p></div>`;
  }
  async function loadSubscription(refresh) {
    const load = ++subscriptionLoad;
    subscriptionError = ''; subscriptionStatus = 0;
    try { const result = await api.naiSubscription(refresh); if (load !== subscriptionLoad) return; subscription = result; }
    catch (error) { if (load !== subscriptionLoad) return; subscription = null; subscriptionError = error.message; subscriptionStatus = error.status || 0; }
    if (!v.disposed && engine === null) {
      const tierEl = v.root.querySelector('.bank-card[data-engine="nai"] [data-nai-tier]');
      const anlasEl = v.root.querySelector('.bank-card[data-engine="nai"] [data-nai-anlas]');
      if (tierEl || anlasEl) {
        if (tierEl) tierEl.textContent = subscription ? TIERS[subscription.tier] || '未知' : '—';
        if (anlasEl) anlasEl.textContent = subscription ? String(subscription.anlas) : '—';
        return;
      }
    }
    if (!v.disposed && (engine === null || engine === 'nai')) {
      // A balance response may arrive while the user is typing the new connection.
      const fields = [...v.root.querySelectorAll('[data-field]')].filter(el => el.type !== 'checkbox').map(el => [el.dataset.field, el.value, el.classList.contains('secret-visible')]);
      render();
      for (const [name, value, visible] of fields) { const el = v.root.querySelector(`[data-field="${name}"]`); if (el) { el.value = value; if (name === 'key') el.classList.toggle('secret-visible', visible); } }
    }
  }

  // A key box: what is saved shows as a hint inside it (never the key), the eye shows what is typed, and the key is saved
  // once the box is left; clearing it is in the page's 「⋯」.
  const keyBox = (label, saved, placeholder, info, selector = '') => {
    const note = saved ? (api.keyNote?.(engine, selector || -1) || '') : '';
    return field(label, `<div class="key-box">${textArea('key', '', `rows="1" class="api-secret" autocomplete="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore placeholder="${esc(saved ? '已保存 •••• ' + saved + ' · 填新的会替换' : placeholder)}"`)}${btn('reveal-key', icon('eye'), 'key-eye', 'aria-label="显示密钥"')}</div>`
      + (saved ? `<div class="key-note-line${note ? '' : ' is-empty'}">${note ? `<span class="key-note-val">备注：<b>${esc(note)}</b></span>` : ''}<button type="button" class="key-note-link" data-action="note-key" data-index="-1"${selector ? ` data-selector="${esc(selector)}"` : ''}>${icon('edit')}<span>${note ? '改备注' : '添加备注'}</span></button></div>` : ''), info);
  };
  /** The 「⋯」 on an engine page. */
  const moreButton = () => btn('engine-more', icon('more'), 'round-button', 'aria-label="更多"');
  /** Which saved connection (name, address, key) the image engine uses: a row, when there is more than one. */
  function imageConnectionRow(id) {
    const list = api.imageConnectionList(id), current = list.find(p => p.current);
    return list.length > 1 ? `<div class="setting-row"><span>在用的连接${help('每组连接分别保存名称、地址和密钥，出图用选中的这一组。新建、切换、改名、删除在右上角「⋯」里。')}</span>${btn('image-connections', esc(current.name) + icon('next'), 'chip-button')}</div>` : '';
  }
  function imageSaved() {
    subscriptionLoad++; subscription = null; subscriptionError = ''; subscriptionStatus = 0;
    resetGptModels();
    render(); if (engine === 'nai' && api.keyStatus('nai')) loadSubscription(true);
  }
  /**
   * Saves one thing typed on an image engine page (key or address) into the connection in use. The page is drawn again
   * a moment later: the box was left for another one, which has the cursor by then and keeps it.
   */
  function saveImageField(patch, note) {
    const targetEngine = engine, id = api.getState().draw.connections[targetEngine].active;
    api.saveImageConnection(targetEngine, {id, ...patch});
    later(imageSaved);
    if ('key' in patch) return confirmKeySaved(targetEngine, note);
    ctx.notify(note);
  }
  async function confirmKeySaved(targetEngine, okMessage) {
    if (typeof api.flushKeys === 'function') {
      try { await api.flushKeys([targetEngine]); }
      catch (error) {
        if (!v.disposed) { render(); ctx.notify(error.message, {error: true}); }
        return false;
      }
    }
    if (!v.disposed) {
      const ks = api.keyStoreStatus?.();
      ctx.notify(ks?.fallback ? `${okMessage}（已暂存到备用存储）` : okMessage);
    }
    return true;
  }
  function keyStoreBanner() {
    const ks = api.keyStoreStatus?.();
    if (!ks) return '';
    if (ks.fallback) {
      const detail = ks.canRetry
        ? '原有密钥未被清空（清后台或重启后偶发占用）。先别重复覆盖，点「重新读取」即可恢复。'
        : '当前浏览器无法打开密钥数据库，密钥暂存在备用存储中。';
      return `<div class="vault-banner is-warn" role="status" data-engines-keystore="fallback"><span class="vault-banner-ico" aria-hidden="true">${icon('alert')}</span><div class="vault-banner-copy"><strong>密钥库暂时读不到</strong><small>${detail}</small></div>${ks.canRetry ? btn('keystore-recover', icon('refresh') + '重新读取', 'chip-button') : ''}</div>`;
    }
    if (ks.failedEngines?.length) {
      return `<div class="vault-banner is-warn" role="status" data-engines-keystore="failed"><span class="vault-banner-ico" aria-hidden="true">${icon('alert')}</span><div class="vault-banner-copy"><strong>有 ${ks.failedEngines.length} 个引擎密钥尚未写入数据库</strong><small>本次打开可用，但强杀后台或刷新后可能丢失。建议点「重试写入」。</small></div>${btn('keystore-recover', icon('refresh') + '重试写入', 'chip-button')}</div>`;
    }
    return '';
  }
  const later = fn => ctx.win.setTimeout(() => { if (!v.disposed) fn(); }, 0);
  /** 自己的接口: which of its saved sets is in use, a row once there is more than one. */
  function customSetRow() {
    const list = api.customSetList?.() || [], current = list.find(p => p.current);
    return list.length > 1 ? `<div class="setting-row"><span>在用的接口${help('存了好几套接口时，每套分别有地址、格式、音色和密钥。没单独选的角色用正在用的这一套；角色 App 里也可以给一个角色固定用哪一套。新建、切换、改名、删除在右上角「⋯ → 几套接口」里。')}</span>${btn('custom-sets', esc(current.name) + icon('next'), 'chip-button')}</div>` : '';
  }
  /** 自己的接口: one key a set, the new one in place of the old. */
  function customKeyField(saved) {
    return field(saved ? '换一个密钥' : '密钥（不用密钥的接口可以不填）', textArea('key', '', `rows="1" class="code key-paste" autocomplete="off" spellcheck="false" placeholder="${saved ? '粘贴新的密钥，换掉上面那个' : '粘贴密钥'}"`),
      '粘贴完点一下别处就保存了。存了好几套接口时，每套有自己的密钥。\n\n密钥只保存在当前浏览器和酒馆地址，按账户分别保存。');
  }
  /** 自己的接口's saved sets: a tap uses one; swiped left 改名 / 删除; 「＋」 makes a new one. The page as it is is kept first. */
  function customSetMenu() {
    const list = api.customSetList();
    const host = url => url.replace(/^https?:\/\//, '').split('/')[0];
    const d = ctx.dialog('几套接口', `<div class="pick-list" data-set-list>${list.map(p => swipeRow(p.id, `<div class="list-row">${icon(p.current ? 'check' : 'next')}<span><strong>${esc(p.name)}</strong><small>${esc([p.url ? host(p.url) : '还没填地址', p.voices ? p.voices + ' 个音色' : '', p.configured ? (p.tail === '••••' ? '有密钥' : '•••• ' + p.tail) : '没填密钥'].filter(Boolean).join(' · '))}</small></span></div>`,
      [{key: 'rename', label: '改名', icon: 'edit'}, ...(list.length > 1 ? [{key: 'delete', label: '删除', icon: 'trash', danger: true}] : [])], {label: p.name})).join('')}</div>`, {add: '新建一套接口'});
    const keep = () => { try { if (dirty) api.saveConnection('custom', draft()); return true; } catch (error) { ctx.notify(error.message, {error: true}); return false; } };
    const fresh = (note, loadBal = false) => { drafts.delete('custom'); customAddress = null; customFound = null; customNote = ''; dirty = false; render(); ctx.notify(note); if (loadBal && customHasBalance(draft()?.params)) loadBalance('custom', false); };
    const swipe = mountSwipeList(d.body.querySelector('[data-set-list]'), {ctx,
      onTap: id => {
        d.close();
        if (id === list.find(p => p.current)?.id) return;
        if (!keep()) return;
        try { api.selectCustomSet(id); fresh(`改用「${list.find(p => p.id === id)?.name}」`, true); } catch (error) { ctx.notify(error.message, {error: true}); }
      },
      onAction: async (key, id) => {
        const p = list.find(x => x.id === id);
        if (!p) return;
        if (key === 'rename') {
          d.close();
          const r = ctx.dialog('改名', `${field('名字', input('set-name', p.name, 'text', 'maxlength="40"'))}<div class="actions">${btn('set-rename', '保存', 'primary')}</div>`);
          r.body.addEventListener('click', e => { if (!e.target.closest('[data-action=set-rename]')) return; try { api.saveCustomSet({id: p.id, name: r.body.querySelector('[data-field=set-name]').value}); r.close(); render(); } catch (error) { ctx.notify(error.message, {error: true}); } });
          return;
        }
        if (key === 'delete') {
          d.close();
          const pinned = api.getState().routes.filter(r => r.engine === 'custom' && r.model === p.id).length;
          if (!await ctx.confirm('删除这套接口？', `「${p.name}」的地址、音色和密钥会一起删掉，其他几套保留。${pinned ? `固定用它的 ${pinned} 个角色改用正在用的那套。` : ''}`)) return;
          if (!keep()) return;
          try { api.deleteCustomSet(p.id); fresh('已删除这套接口'); } catch (error) { ctx.notify(error.message, {error: true}); }
        }
      }});
    d.onClose(() => swipe.dispose());
    d.overlay.addEventListener('click', e => {
      if (!e.target.closest('[data-sheet-add]')) return;
      if (!keep()) return; d.close();
      try { api.saveCustomSet({}); fresh('新建了一套：填服务地址，或者在「常见的服务」里选'); } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }

  /** The image engine's saved connections: a tap uses one; swiped left 改名 / 删除; 「＋」 makes a new one. */
  function imageConnectionMenu() {
    const list = api.imageConnectionList(engine);
    const d = ctx.dialog('连接', `<div class="pick-list" data-conn-list>${list.map(p => swipeRow(p.id, `<div class="list-row">${icon(p.current ? 'check' : 'next')}<span><strong>${esc(p.name)}</strong><small>${esc((p.url || (engine === 'nai' ? '直连 NovelAI' : p.protocol === 'gemini' ? '直连 Gemini' : '直连 OpenAI')) + ' · ' + (p.configured ? '•••• ' + (p.tail || '已存') : '未填密钥'))}</small></span></div>`,
      [{key: 'rename', label: '改名', icon: 'edit'}, ...(list.length > 1 ? [{key: 'delete', label: '删除', icon: 'trash', danger: true}] : [])], {label: p.name})).join('')}</div>`, {add: '新建一组连接'});
    const swipe = mountSwipeList(d.body.querySelector('[data-conn-list]'), {ctx,
      onTap: id => { d.close(); if (id !== list.find(p => p.current)?.id) { api.selectImageConnection(engine, id); imageSaved(); ctx.notify('已切换生图连接'); } },
      onAction: async (key, id) => {
        const p = list.find(x => x.id === id);
        if (!p) return;
        if (key === 'rename') {
          d.close();
          const r = ctx.dialog('改名', `${field('连接名称', input('image-name', p.name, 'text', 'maxlength="60"'))}<div class="actions">${btn('image-rename', '保存', 'primary')}</div>`);
          r.body.addEventListener('click', e => { if (!e.target.closest('[data-action=image-rename]')) return; const name = r.body.querySelector('[data-field=image-name]').value; try { api.saveImageConnection(engine, {id: p.id, name}); r.close(); imageSaved(); } catch (error) { ctx.notify(error.message, {error: true}); } });
          return;
        }
        if (key === 'delete') { d.close(); if (await ctx.confirm('删除这组连接？', `「${p.name}」的地址和密钥会一起删掉，其他组保留。`)) { api.deleteImageConnection(engine, p.id); imageSaved(); ctx.notify('已删除这组连接'); } }
      }});
    d.onClose(() => swipe.dispose());
    d.overlay.addEventListener('click', e => { if (!e.target.closest('[data-sheet-add]')) return; d.close(); api.saveImageConnection(engine); imageSaved(); ctx.notify('已新建连接，请填写地址和密钥'); });
  }

  let _detailViews = null;
  const detailViews = () => (_detailViews ||= createEngineDetailViews({
    api, v, getEngine: () => engine, getDirty: () => dirty,
    getSubscriptionState: () => ({subscription, subscriptionError}), relayNoSubscription,
    getTextState: () => ({textDraft, textPreset, textProfilePick, models}),
    getEmbedState: () => ({embedDraft, embedPreset, embedModels, embedAllModels, embedShowAll, embedModelQuery, embedModelStatus}),
    getGptState: () => ({gptList, gptStatus}), getComfyInfo: () => comfyInfo,
    card, moreButton, keyStoreBanner, keyBox, imageConnectionRow, nameOf,
    gptModelOptions, gptModelButtons, embedModelChipsHtml, embedModelMoreText, activeEmbedPool, extraParamsFold,
  }));
  const renderNovelAI = () => detailViews().renderNovelAI();
  const renderGpt = () => detailViews().renderGpt();
  const renderComfy = () => detailViews().renderComfy();
  const renderEmbed = () => detailViews().renderEmbed();
  const renderText = () => detailViews().renderText();
  const renderSong = () => detailViews().renderSong();
  const gptModelButtons = model => gptList.map(m => `<button type="button" class="combo-chip" data-action="gpt-pick" data-model="${esc(m)}" aria-pressed="${m === model}">${esc(m)}</button>`).join('');
  const gptModelOptions = () => [...new Set([...gptList, ...api.drawCatalog.gptModels])].map(m => `<option value="${esc(m)}">`).join('');
  function resetGptModels() { gptRequest++; gptList = []; gptStatus = ''; }
  // Only replace the result area: a delayed response must not erase the connection form being edited.
  function updateGptModels() {
    if (v.disposed || engine !== 'gpt') return;
    const status = v.root.querySelector('[data-gpt-status]'), list = v.root.querySelector('[data-gpt-model-list]'), options = v.root.querySelector('#sttts-gpt-models');
    if (status) status.textContent = gptStatus;
    if (list) { list.hidden = !gptList.length; list.innerHTML = gptModelButtons(v.root.querySelector('[data-field=gpt-model]')?.value); }
    if (options) options.innerHTML = gptModelOptions();
  }
  async function loadComfy() {
    const token = ++comfyRequest, url = v.root.querySelector('[data-field=comfy-url]')?.value;
    // Keep typed address intact while the connection check is running.
    let info;
    try { info = await api.comfyCatalog(url); }
    catch (error) { info = {error: error.message}; }
    // A first connection needs no further step: the first checkpoint it has is used until another is picked.
    const now = api.getState().draw.comfy, first = info.models?.find(m => m.loader === 'checkpoint');
    if (!v.disposed && first && !now.model && !now.workflow) { api.saveDraw({comfy: {model: first.value, loader: 'checkpoint'}}); ctx.notify(`模型先用 ${first.text}，可以在绘图的「参数」里换`); }
    if (!v.disposed && token === comfyRequest && engine === 'comfy' && v.root.querySelector('[data-field=comfy-url]')?.value === url) {
      comfyInfo = info; render(); v.root.querySelector('[data-field=comfy-url]').value = url;
    }
  }

  const CUSTOM_VOICE_GROUP_ACTIONS = [{key: 'rename', label: '改名', icon: 'edit'}, {key: 'ungroup', label: '解散', icon: 'layers'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}];
  const ensureCustomVoiceIds = c => {
    const rows = c.params.voices || (c.params.voices = []);
    for (const row of rows) if (!row.id) row.id = crypto.randomUUID();
    return rows;
  };
  const customVoiceTree = (c = draft()) => {
    const rows = ensureCustomVoiceIds(c);
    return layerTree(rows, c.params.voiceGroups).map(e => e.style ? {style: e.style.id} : {group: {...e.group}, styles: e.styles.map(r => r.id)});
  };
  const customVoiceGroupName = (c = draft()) => {
    const taken = new Set((c.params.voiceGroups || []).map(g => g.name));
    for (let n = 1; ; n++) { const name = n === 1 ? '新建组' : `新建组 ${n}`; if (!taken.has(name)) return name; }
  };
  const customVoiceIdsOf = (ids, c = draft()) => [...new Set(ids.flatMap(id => id.startsWith('g:') ? customVoiceTree(c).find(e => e.group?.id === id.slice(2))?.styles || [] : [id]))];
  const saveCustomVoicesNow = (c, customSet = api.customSetList().find(p => p.current)?.id || '') => {
    [c.params.voices, c.params.voiceGroups] = tidyGroups(ensureCustomVoiceIds(c), c.params.voiceGroups);
    let saved = false;
    try {
      if (api.customSetList().find(p => p.current)?.id === customSet) {
        api.saveConnection('custom', {params: {voices: structuredClone(c.params.voices), voiceGroups: structuredClone(c.params.voiceGroups)}});
        saved = true;
      }
    } catch {}
    dirty = JSON.stringify(c) !== JSON.stringify(api.getState().connections.custom);
    return saved;
  };
  const customVoiceSummary = row => [row.voice, row.ref_file ? '已传参考音频' : '', row.ref_text].filter(Boolean).join(' · ');
  const customVoiceRowHtml = row => {
    const sub = customVoiceSummary(row);
    return swipeRow(row.id,
      `<div class="list-row"><span class="disc">${icon('wave')}</span><span style="flex:1;min-width:0"><strong>${esc(row.name || '未命名音色')}</strong>${sub ? `<small class="mono">${esc(sub)}</small>` : ''}</span></div>`,
      [{key: 'audition', label: '试听', icon: 'play'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}],
      {label: row.name || '未命名音色'});
  };
  const customVoiceRowsHtml = c => {
    const rows = ensureCustomVoiceIds(c);
    if (!rows.length) return '<p class="hint">还没有音色，点右上角「增加」添加。</p>';
    const q = customVoiceQuery.trim().toLowerCase();
    if (q) {
      const matched = rows.filter(row => [row.name, row.voice, row.ref_text, row.ref_lang, row.model1, row.model2].filter(Boolean).join(' ').toLowerCase().includes(q));
      if (!matched.length) return '<p class="hint">没有匹配的音色。</p>';
      return `<div class="group style-list" data-custom-voice-list>${matched.map(customVoiceRowHtml).join('')}</div>`;
    }
    const items = layerTree(rows, c.params.voiceGroups).map(e => e.style
      ? customVoiceRowHtml(e.style)
      : swipeRow('g:' + e.group.id, `<div class="list-row style-group-row" aria-expanded="${e.group.open}"><span class="style-group-chevron">${icon('chevron')}</span><span class="style-group-art">${icon('layers')}</span><span><strong data-group-name>${esc(e.group.name)}</strong><small>${e.styles.length} 个音色</small></span></div>`, CUSTOM_VOICE_GROUP_ACTIONS, {className: 'style-group', label: e.group.name})
        + `<div class="style-group-body" data-group-body="${esc(e.group.id)}"${e.group.open ? '' : ' data-closed'}><div class="style-group-inner">${e.styles.map(customVoiceRowHtml).join('')}</div></div>`).join('');
    return `<div class="group style-list" data-custom-voice-list>${items}</div>`;
  };
  function paintCustomVoiceRows() {
    const box = v.root.querySelector('[data-custom-voice-box]');
    if (!box || engine !== 'custom') return;
    box.innerHTML = customVoiceRowsHtml(draft());
    mountCustomVoiceSwipe();
  }
  function mountCustomVoiceSwipe() {
    customVoiceSwipe?.dispose();
    customVoiceSwipe = null;
    if (engine !== 'custom') return;
    const list = v.root.querySelector('[data-custom-voice-list]');
    if (!list) return;
    const commitOrder = next => {
      const c = draft();
      [c.params.voices, c.params.voiceGroups] = arrangeRows(ensureCustomVoiceIds(c), next);
      saveCustomVoicesNow(c);
    };
    const sort = layerSort({ctx, list, tree: () => customVoiceTree(), commit: commitOrder, paint: paintCustomVoiceRows, groupName: () => customVoiceGroupName(), scroller: () => v.root});
    const dropCustomVoices = async ids => {
      if (!await ctx.confirm(ids.length > 1 ? `删除这 ${ids.length} 个音色？` : '删除这个音色？', '删除后会立即生效。')) return;
      const gone = new Set(ids), c = draft();
      c.params.voices = ensureCustomVoiceIds(c).filter(row => !gone.has(row.id));
      saveCustomVoicesNow(c);
      render();
    };
    const auditionCustomVoice = async row => {
      const voice = String(row?.name || row?.voice || '').trim();
      if (!voice) { ctx.notify('先填音色名字或 ID 再试听', {error: true}); return; }
      const setId = api.customSetList().find(p => p.current)?.id || '';
      await api.audition({name: row.name || '试听', engine: 'custom', voice, model: setId});
    };
    customVoiceSwipe = mountSwipeList(list, {ctx,
      hint: '点一下编辑，按住可以拖动排序；左滑：试听、删除；右滑：多选、建组；点组：展开或收起',
      mouseHint: '点一下编辑，按住可以拖动排序；⋯ 或右键：试听、删除；Ctrl / ⌘ 点：多选、建组；点组：展开或收起',
      sort: {start: (row, point, picked) => customVoiceQuery.trim() ? null : sort.lift(row, point, picked)},
      onTap: id => { if (id.startsWith('g:')) sort.toggle(id.slice(2)); else openCustomVoiceEditor(id); },
      onAction: async (key, id) => {
        try {
          if (id.startsWith('g:')) {
            const gid = id.slice(2), entry = customVoiceTree().find(e => e.group?.id === gid);
            if (!entry) return;
            if (key === 'rename') sort.rename(gid);
            else if (key === 'ungroup') sort.arrange(customVoiceTree().flatMap(e => e.group?.id === gid ? e.styles.map(style => ({style})) : [e]));
            else if (key === 'delete' && await ctx.confirm(`删除组「${entry.group.name}」？`, `里面的 ${entry.styles.length} 个音色会一起删掉。只想拆开组，用「解散」。`)) {
              const gone = new Set(entry.styles), c = draft();
              c.params.voices = ensureCustomVoiceIds(c).filter(row => !gone.has(row.id));
              saveCustomVoicesNow(c);
              render();
            }
            return;
          }
          const row = ensureCustomVoiceIds(draft()).find(r => r.id === id);
          if (!row) return;
          if (key === 'audition') await auditionCustomVoice(row);
          else if (key === 'delete') await dropCustomVoices([id]);
        } catch (error) { ctx.notify(error.message, {error: true}); }
      },
      bulk: [{key: 'group', label: '建组', icon: 'layers'}, {key: 'delete', label: '删除', icon: 'trash', danger: true}],
      onBulk: async (key, ids) => {
        if (key === 'group') return sort.makeGroup(ids);
        if (key === 'delete') return dropCustomVoices(customVoiceIdsOf(ids));
      }});
  }
  function openCustomVoiceEditor(voiceId = '') {
    const c = draft(), schema = api.engineSchema('custom', c);
    const f = customGroups(schema, c)[0].fields[0];
    const rows = ensureCustomVoiceIds(c);
    const index = voiceId ? rows.findIndex(r => r.id === voiceId) : -1;
    const fresh = index < 0;
    if (fresh && rows.length >= f.max) { ctx.notify(`最多保存 ${f.max} 个音色`, {error: true}); return; }
    const row = fresh
      ? {id: crypto.randomUUID(), ...Object.fromEntries(f.columns.map(col => [col.key, col.value ?? (col.type === 'boolean' ? false : col.type === 'number' ? col.min ?? 0 : '')]))}
      : structuredClone(rows[index]);
    if (!row) return;
    const tempConn = {...c, params: {...c.params, voices: [row]}};
    const d = ctx.dialog(fresh ? '添加音色' : '编辑音色', `<div class="group pad">${f.columns.map(col => control(col, tempConn, 0, f)).join('')}</div>
      <div class="actions">${btn('custom-voice-save', fresh ? '添加' : '保存', 'primary')}</div>`);
    const customSet = api.customSetList().find(p => p.current)?.id || '';
    const applyField = async el => {
      const col = f.columns.find(x => x.key === el.dataset.column);
      if (!col) return;
      if (col.type === 'file') {
        const file = el.files?.[0];
        if (!file) return;
        el.disabled = true;
        const label = el.nextElementSibling;
        if (label) label.textContent = '正在存……';
        try {
          const id = await api.reference(file, {wav: true});
          if (!d.live || drafts.get('custom') !== c) { ctx.notify('参考音频已存好；设置已变化，请重新选择'); return; }
          row[col.key] = id;
          if (f.columns.some(x => x.key === 'name') && !String(row.name || '').trim()) {
            row.name = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 40) || '样本';
            const nameBox = d.body.querySelector('[data-column=name]');
            if (nameBox) nameBox.value = row.name;
          }
          const wrap = el.closest('.file-pick');
          if (wrap) wrap.classList.add('done');
          if (label) label.textContent = '✓ 已存好 · 点这里换一个';
          ctx.notify('音频已存好，点底部按钮保存这条音色');
        } finally { if (el.isConnected) el.disabled = false; }
        return;
      }
      row[col.key] = readValue(el, col);
      if (col.key === 'voice') {
        const id = voiceFromLink(row.voice);
        if (id !== row.voice) { row.voice = id; el.value = id; ctx.notify('取了音色页网址的最后一段：' + id); }
      }
    };
    d.body.addEventListener('input', e => {
      const el = e.target.closest('[data-param=voices]');
      if (el && !['checkbox', 'file'].includes(el.type) && el.tagName !== 'SELECT') applyField(el);
    });
    d.body.addEventListener('change', e => {
      const el = e.target.closest('[data-param=voices]');
      if (el) applyField(el).catch(error => ctx.notify(error.message, {error: true}));
    });
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action=custom-voice-save]')) return;
      if (drafts.get('custom') !== c) { d.close(); return; }
      if (!f.columns.some(col => String(row[col.key] ?? '').trim())) { ctx.notify('请先填写音色信息', {error: true}); return; }
      const list = ensureCustomVoiceIds(c);
      if (fresh) list.unshift(row); else list[index] = row;
      const saved = saveCustomVoicesNow(c, customSet);
      render();
      d.close();
      ctx.notify(saved ? (fresh ? `已添加音色「${row.name || row.voice || '新音色'}」` : '已保存音色') : '已记下，请补全连接设置后点「保存配置」');
    });
  }

  const pronSummaryText = () => {
    const c = countActivePronunciation(api.getState().pronunciation);
    return c.total ? `已启用 ${c.active}/${c.total} 条` : '全引擎共用';
  };
  const pronunciationCard = () => {
    const c = countActivePronunciation(api.getState().pronunciation);
    const meta = c.total ? `已启用 ${c.active}/${c.total} 条 · ${c.groups} 个分组 · 全引擎共用` : '分组开关、角色/语言限定、导入导出；全引擎共用';
    return `<div class="dict-entry-card"><span><strong>统一发音词典</strong><small data-pron-meta>${esc(meta)}</small></span>${btn('open-pronunciation', '管理', 'chip-button small')}</div>`;
  };
  function control(f, c, rowIndex = null, parent = null) {
    const orig = (() => {
      const value = rowIndex === null ? c.params[f.key] : c.params[parent.key][rowIndex][f.key];
      const reason = parent?.unavailable || f.unavailable || '';
      const attrs = `data-param="${esc(parent?.key || f.key)}" ${rowIndex !== null ? `data-row="${rowIndex}" data-column="${esc(f.key)}"` : ''} aria-label="${esc(f.label)}" ${reason ? 'disabled' : ''}`;
      const note = [f.help, reason, '官方字段：' + (parent ? parent.key + '.' : '') + f.key].filter(Boolean).join('\n');
      if (f.type === 'rows') {
        if (engine === 'custom' && f.key === 'voices') {
          return `<div class="parameter-field" aria-disabled="${!!reason}"><div class="row-heading"><span>${esc(f.label)}${value.length ? `（${value.length}）` : ''}${help(note)}</span>${btn('add-row', icon('add') + '增加', 'chip-button', `data-param-key="${esc(f.key)}" ${reason || value.length >= f.max ? 'disabled' : ''}`)}</div><div class="field" data-custom-voice-search-wrap ${value.length ? '' : 'hidden'}><input class="search" type="search" data-custom-voice-search value="${esc(customVoiceQuery)}" placeholder="搜索音色名字、ID 或参考文本" aria-label="搜索音色"></div><div data-custom-voice-box>${customVoiceRowsHtml(c)}</div></div>`;
        }
        return `<div class="parameter-field" aria-disabled="${!!reason}"><div class="row-heading"><span>${esc(f.label)}${help(note)}</span>${btn('add-row', icon('add') + '增加', 'chip-button', `data-param-key="${esc(f.key)}" ${reason || value.length >= f.max ? 'disabled' : ''}`)}</div>${value.map((row, i) => `<div class="parameter-row">${f.columns.map(col => control(col, c, i, f)).join('')}${btn('remove-row', '删除这一条', 'text-button', `data-param-key="${esc(f.key)}" data-index="${i}" ${reason ? 'disabled' : ''}`)}</div>`).join('')}</div>`;
      }
      if (f.type === 'boolean') return `<div class="setting-row"><span>${esc(f.label)}${help(note)}</span><input type="checkbox" class="switch" ${attrs} ${value ? 'checked' : ''}></div>`;
      let html;
      if (f.type === 'select') html = `<span class="select"><select ${attrs}>${f.options.map(([option, label]) => `<option value="${esc(option)}" ${value === option ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></span>`;
      // The browser's own file box says 「未选择任何文件」 again once the page redraws, although the audio is kept: a button
      // that says what is there instead.
      else if (f.type === 'file') html = `<label class="file-pick${value ? ' done' : ''}"><input type="file" accept="audio/*,.wav,.mp3,.flac,.m4a,.ogg,.opus" ${attrs}><span>${value ? '✓ 已存好 · 点这里换一个' : '选择音频文件'}</span></label>`;
      else if (['textarea', 'lines'].includes(f.type)) html = `<textarea rows="4" ${attrs}>${esc(value)}</textarea>`;
      else html = `<input type="${f.type === 'number' ? 'number' : 'text'}" ${attrs} value="${esc(value)}" ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''} ${f.step !== undefined ? `step="${f.step}"` : ''}>`;
      return field(f.label, html, note);
    })();
    if (rowIndex === null && !parent && ((engine === 'fish' && f.key === 'dictionary_mode') || (engine === 'eleven' && f.key === 'pronunciation_dictionary_locators') || (engine === 'mini' && f.key === 'pronunciation_dict.tone'))) {
      return pronunciationCard() + orig;
    }
    return orig;
  }

  /** Draws a card to the front of the stack: the cards move from where they were to where they end up (FLIP). */
  function bringFront(id) {
    const wallet = v.root.querySelector(`.wallet[data-group="${groupOf(id).id}"]`);
    order = [...order.filter(x => x !== id), id];
    if (!wallet) return render();
    const before = new Map([...wallet.children].map(el => [el.dataset.engine, el.getBoundingClientRect().top]));
    for (const key of order) { const el = wallet.querySelector(`[data-engine="${key}"]`); if (el) wallet.append(el); }
    const reduce = ctx.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    for (const el of wallet.children) {
      const key = el.dataset.engine, dy = (before.get(key) ?? 0) - el.getBoundingClientRect().top;
      el.setAttribute('aria-label', `${nameOf(key)}，${key === id ? '点一下打开' : '点一下抽到最前面'}`);
      if (!dy || reduce) continue;
      el.style.transition = 'none';
      el.style.transform = `translateY(${dy}px)`;
    }
    void wallet.offsetHeight;
    for (const el of wallet.children) { el.style.transition = ''; el.style.transform = ''; }
    wallet.querySelector(`[data-engine="${id}"]`)?.focus({preventScroll: true});
    const pocket = wallet.closest('.card-pocket');
    if (pocket) pocket.dataset.engine = id;
  }

  /** One line on what a pocket holds, for its header. */
  function pocketNote(g, stSnapshot = null) {
    const s = stSnapshot || api.getState();
    if (g.id === 'image') {
      const names = {nai: 'NovelAI', gpt: '通用生图', comfy: 'ComfyUI'};
      const ready = g.ids.filter(id => id === 'comfy' ? !!s.draw.comfy.url : api.keyStatus(id)).length;
      return [`正在用 ${names[s.draw.engine] || 'NovelAI'}`, `${ready}/${g.ids.length}`];
    }
    if (g.id === 'voice') {
      // 自己的接口 is ready once it has an address (a key is optional there).
      const ready = g.ids.filter(id => id === 'custom' ? !!s.connections.custom?.params?.url : api.keyStatus(id)).length, voiced = s.routes.filter(r => r.voice).length;
      return [ready ? `${ready} 家能用 · ${voiced} 个角色有音色` : '还没有绑定密钥', `${ready}/${g.ids.length}`];
    }
    if (g.id === 'music') {
      const ready = g.ids.filter(id => api.keyStatus(id)).length;
      return [ready ? `${ready} 家能唱 · 音乐 App 里用` : '在音乐 App 的「写歌」里用', `${ready}/${g.ids.length}`];
    }
    const custom = s.text.source === 'custom', vector = s.embed?.enabled;
    return [`${custom ? '自定义接口' : '酒馆主模型'}写字 · 记忆${vector ? '按意思找（向量）' : '本地检索'}`, `${(custom ? 1 : 0) + (vector ? 1 : 0)}/2`];
  }
  function renderList() {
    delete v.root.dataset.engine;
    // One read-only snapshot shared across all 4 pockets and 14 cards in this synchronous render.
    const st = api.getState();
    const vault = api.syncStatus?.()?.vault;
    const vaultCard = vault?.needsUnlock
      ? `<div class="vault-banner" data-engines-vault><span class="vault-banner-ico" aria-hidden="true">${icon('lock')}</span><div class="vault-banner-copy"><strong>酒馆里有加密保存的 ${vault.remote?.count || 0} 个密钥</strong><small>${vault.passwordChanged ? '另一台设备已更换主密码，重新输入主密码即可恢复。' : '不用一个个重填，输入主密码一键恢复全部引擎密钥。'}</small></div>${btn('vault-unlock', icon('unlock') + '恢复密钥', 'chip-button')}</div>`
      : '';
    v.draw(heading('引擎', help('卡片分四个卡包：音乐（写歌时唱歌的服务，在音乐 App 的「写歌」里用；ElevenLabs 和 MiniMax 也能唱，用语音卡的密钥）、图像（绘图用的 NovelAI、通用生图、ComfyUI，绘图 App 里选用哪个画）、语音（Fish Audio、MiniMax、ElevenLabs、小米 MiMo）、文字（写手机里的字的文字模型，和给聊天记忆找旧聊天的向量模型）。点一张卡片把它抽到这个卡包的最前面，再点一下打开，查看连接和全部参数。ElevenLabs 和 Fish 的卡片上显示剩余额度。\n卡片只显示密钥是否保存，不显示内容；“已保存”不代表鉴权成功。'), `Wallet · ${String(GROUPS.reduce((n, g) => n + g.ids.length, 0)).padStart(2, '0')}`)
      + keyStoreBanner()
      + vaultCard
      + GROUPS.map(g => {
        const [note, count] = pocketNote(g, st), stack = g.ids.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b));
        return `<section class="card-pocket" data-pocket="${g.id}" data-engine="${stack.at(-1)}" aria-label="${g.title}卡包">
          <header class="pocket-head"><span class="pocket-icon">${icon(g.glyph)}</span><span class="pocket-title"><b>${g.title}<i>${g.en}</i></b><small>${esc(note)}</small></span><span class="pocket-count" title="已经能用的">${count}</span></header>
          <div class="wallet" data-group="${g.id}">${stack.map(id => card(id, 'button', st)).join('')}</div>
          <div class="pocket-lip" aria-hidden="true"></div></section>`;
      }).join(''));
    for (const id of PRICED) if (!balances.has(id)) loadBalance(id, false, st);
  }
  /** The 额度 group of the ElevenLabs and Fish cards. */
  /** Fish relay (中转): an address in front of Fish Audio, saved on its own, and a check of what it forwards. */
  function fishRelay(st = null) {
    const fish = (st || api.getState()).connections.fish, relay = fish.relay || '';
    return `${field('中转地址', input('relay', relay, 'url', 'autocomplete="off" placeholder="留空直连 Fish Audio，例如 https://fish.example.com"'), '用中转（公益站、自己搭的反代）时填这里，留空就直连 Fish Audio；填完点一下别处就保存了，右上角「⋯」里可以测试连接。\n\n插件会把请求发到「中转地址」加上 Fish 官方的路径：合成 /compat/v1/audio/speech，音色列表 /model，余额 /wallet/self/api-credit。所以只填到这些路径前面为止；把完整地址粘进来也行，会自动去掉。\n\n中转要允许网页直接访问（CORS）；酒馆用 HTTPS 打开时，中转也要是 HTTPS。密钥填中转要求的那个（可能是 Fish 的，也可能是站长发的），一样可以存好几个。')}
      ${relay ? field('中转接口格式', select('relayApi', fish.relayApi || 'fish', [['fish', 'Fish 官方路径（/compat/v1/audio/speech）'], ['openai', 'OpenAI 格式（/v1/audio/speech）']]), '保存中转或者测试连接时会自动认出来，一般不用自己选。\n\nOpenAI 格式的中转只收文字、音色 ID、模型和语速：情绪标签写在文字里，照样有效；没有音色列表（音色 ID 手动填）、不能带参考音频、看不到余额，温度等其他参数由中转决定。') : ''}
`;
  }
  const fishProbeReport = (r, switched = '') => fishProbeReportHTML(r, switched);
  /** Checks the relay and, when it speaks the other form, switches to it. Returns the form it switched to ('' if none). */
  async function detectFish() {
    const c = drafts.get('fish'), relay = api.getState().connections.fish.relay;
    const r = await api.fishProbe();
    let switched = '';
    if (v.disposed || api.getState().connections.fish.relay !== relay) return {r, switched};
    if (r.relay && r.detected && r.detected !== r.api) { api.saveConnection('fish', {relayApi: r.detected}); if (c && drafts.get('fish') === c) c.relayApi = r.detected; switched = r.detected; balances.delete('fish'); }
    return {r, switched};
  }
  function balanceGroup(st = null) {
    if (engine === 'fish' && fishChannelNow(st) === 'subscription') return '';
    if (engine === 'custom') {
      const c = draft();
      if (!customHasBalance(c?.params)) return '';
      const key = balanceKey('custom'), saved = api.keyStatus('custom'), needsKey = customBalanceNeedsKey(c.params);
      const auth = checkCustomKeyAuthorization(c.params, c.params.balanceUrl, saved);
      return customBalanceGroupHTML({ saved, needsKey, authOk: auth.ok, entry: balances.get(key) || {} });
    }
    if (!PRICED.includes(engine)) return '';
    return pricedBalanceGroupHTML({ engine, saved: api.keyStatus(engine), entry: balances.get(engine) || {} });
  }

  /** Fish: which way lines are paid for, as the page sees it. A connection saved before the choice existed has none,
   *  and keeps what it always did: the subscription while it is connected, the API otherwise. */
  function fishChannelNow(st = null) {
    const saved = (st || api.getState()).connections.fish?.channel, connected = !!api.fishSubscriptionStatus?.().connected;
    return saved === 'api' || saved === 'subscription' ? saved : connected ? 'subscription' : 'api';
  }
  /** Fish: which way lines are paid for. Both may be set up at once; this says which one is used. */
  function fishChannelRow(st = null) {
    const connected = !!api.fishSubscriptionStatus?.().connected, hasKey = !!api.keyStatus('fish');
    const chosen = ['api', 'subscription'].includes((st || api.getState()).connections.fish?.channel);
    const channel = fishChannelNow(st);
    const note = !chosen
      ? `还没有选过通道，按原来的方式：订阅账户连着就用订阅积分，没连就用 API。现在${connected ? '已连接订阅账户，用的是订阅积分' : hasKey ? '没有连接订阅账户，用的是 API' : '还没有可用的通道：连接订阅账户，或填写 API Key'}。`
      : channel === 'subscription'
        ? (connected ? '配音、试听都用 Fish 订阅账户的积分。' : '选的是订阅积分，但订阅账户还没有连接：请先连接，或改成 API。不会自动改用 API 扣费。')
        : (hasKey ? '配音、试听都走 API 密钥（或中转），按 API 余额计费；订阅账户保持连接，不用解绑。' : '选的是 API，但还没有填写 API Key：请先填写，或改成订阅积分。');
    return field('计费通道', select('fish-channel', channel, [['subscription', '网页订阅积分'], ['api', 'API（含中转）']]), note);
  }
  function renderDetail() {
    const st = api.getState();
    const schema = api.engineSchema(engine, draft());
    drafts.set(engine, schema.connection);
    const c = draft(), saved = api.keyStatus(engine), fish = engine === 'fish' ? st.connections.fish : null;
    const fishSubscription = !!fish && fishChannelNow(st) === 'subscription';
    v.root.dataset.engine = engine;
    const tags = (engine === 'doubao' && !isDoubaoV3(c.model)) || engine === 'custom' || engine === 'eleven' && !/^eleven_v[34]/.test(c.model) ? [] : engine === 'fish' && !['s1', 'drama-3'].includes(c.model) ? ['happy', 'whispers sweetly', 'slightly sad'] : schema.tags;
    const unsupported = schema.models.filter(m => !m.supported).map(m => m.id + '：' + m.reason).join('\n');
    v.draw(heading(engines[engine], moreButton(), 'Engine Card')
      + keyStoreBanner()
      + card(engine, 'div', st)
      + groupTitle(fish ? '配音设置' : '连接')
      + `<div class="group pad">
          ${fish ? fishChannelRow(st) : ''}
          ${fishSubscription ? fishAccount(api.fishSubscriptionStatus?.(), fishCredits) : ''}
          ${engine === 'custom' ? customSetRow() + customAddressRow() : ''}
          ${fishSubscription ? '' : keyRows(engine)}
          ${fishSubscription ? '' : engine === 'custom' ? customKeyField(saved) + customKeyAuthBanner(c, saved) : field(saved ? '再加一个密钥' : 'API Key', textArea('key', '', `rows="1" class="code key-paste" autocomplete="off" spellcheck="false" placeholder="${saved ? '粘贴新的密钥' : '粘贴密钥，多个就每行一个'}"`), '粘贴完点一下别处就保存了。可以保存多个账号的密钥，新加的排在后面，不用的可以单独删掉。先用排在前面的；某个密钥被拒（401、403）、额度用完（402）或请求太频繁（429）时，自动换下一个重试，这次打开页面里不再用它。想手动换，点那个密钥的「用这个」：马上改用它，并把它排到第一个，以后打开也先用它。\n\n密钥只保存在当前浏览器和酒馆地址，按账户分别保存。')}
          ${engine==='custom' && c.params.url ? (customSlots(c.params).has('model') ? modelPicker('custom-models','默认模型',c.params.cloudModel || (allowsAutoModel(c.params) ? '自动选择（按语言）' : '选择模型')) : '') + btn('custom-voices','浏览音色','secondary small') : ''}
          ${(fish || schema.models.length > 1) ? field('默认模型', voiceModelControl(c.model), [unsupported ? '这个通道不能保证用这些模型：\n' + unsupported : '', schema.modelNote, fishSubscription ? '' : voiceDirectories.get(engine)?.note, '手动填写模型 ID，或点箭头读取当前通道的模型。新模型若需要不同的 API 协议，还须更新插件适配。角色没有单独指定模型时使用这里的模型。'].filter(Boolean).join('\n\n')) : ''}
          ${engine === 'mini' ? field('服务区域', select('region', c.region, [['cn', '国内'], ['global', '国际'], ['uw', '国际 · 低延迟入口']])) : ''}
        </div>`
      + (fish && !fishSubscription ? `<details data-group="fish-relay"><summary>中转<small class="fold-note">${fish.relay ? esc(fish.relay.replace(/^https?:\/\//, '')) : '直连 Fish Audio'}</small></summary><div class="fold-body">${fishRelay(st)}</div></details>` : '')
      + (engine === 'eleven' ? `<details data-group="eleven-relay"><summary>接口地址<small class="fold-note">${c.relay ? esc(c.relay.replace(/^https?:\/\//, '')) : '直连 ElevenLabs'}</small></summary><div class="fold-body">${field('兼容接口地址', input('eleven-relay', c.relay || '', 'url', 'placeholder="留空使用官方接口" autocomplete="off" spellcheck="false"'), '填写 ElevenLabs 官方格式兼容接口的根地址，密钥填该接口要求的密钥。配音、音色、余额和音效共用这个地址；不支持列表或余额时仍可手填音色 ID。')}</div></details>` : '')
      + (engine === 'custom' ? customServices() + (!c.params.url || /GPT-SoVITS/i.test(c.params.service || '') ? customImport() : '') : '')
      + balanceGroup(st)
      + (engine === 'custom' ? customControlsFold(c) : groupTitle('参数'))
      + (engine === 'custom' ? customGroups(schema, c) : schema.groups).map((g, i) => `<details data-group="${engine}:${g.id}" ${i === 0 ? 'open' : ''}><summary>${esc(g.title)}</summary><div>${g.fields.map(f => control(f, c)).join('')}</div></details>`).join('')
      + (engine === 'custom' ? customEmotionFold(c) : '')
      + (['mimo', 'doubao', 'custom'].includes(engine) ? `<details data-group="voice-dict"><summary>发音词典<small class="fold-note" data-pron-count>${pronSummaryText()}</small></summary><div class="fold-body">${pronunciationCard()}</div></details>` : '')
      + (tags.length || schema.sounds?.length ? `<details data-group="tags"><summary>情绪与语气标签</summary><div><div class="tags">${tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>${engine === 'mini' && c.model.startsWith('speech-2.8') ? '<div class="tags">' + ['laughs', 'chuckle', 'coughs', 'clear-throat', 'groans', 'breath', 'pant', 'inhale', 'exhale', 'gasps', 'sniffs', 'sighs', 'snorts', 'burps', 'lip-smacking', 'humming', 'hissing', 'emm', 'sneezes'].map(x => `<span class="tag">(${x})</span>`).join('') + '</div>' : ''}${schema.sounds?.length ? '<div class="tags">' + schema.sounds.map(x => `<span class="tag">(${esc(x)})</span>`).join('') + '</div>' : ''}<p class="hint">AI 写台词时会自动按这里的规则生成情绪与标签；想自定义 AI 的情绪写法，可在「预设 → 系统提示词 → 朗读规则」调整。</p><a href="${esc(schema.source)}" target="_blank" rel="noopener noreferrer">查看官方文档</a></div></details>` : '')
      + (engine === 'custom' ? `<div class="actions">${btn('custom-test', icon('play', true) + '试一试', 'secondary')}</div><p class="hint" data-custom-test style="white-space:pre-line"></p>` : '')
      + `<div class="savebar"><span class="save-state" data-save-state>${dirty ? '未保存' : '已保存'}</span>${btn('save-connection', '<span class="save-mark" aria-hidden="true">' + icon('check') + '</span><span>保存配置</span>', 'primary')}</div>`);
    paintFishCredits();
    mountCustomVoiceSwipe();
    lockSliders(v.root, ctx.win);
  }

  const FOLDER_KEY = 'sttts.voiceFolder';
  const lastFolder = () => { try { return ctx.win.localStorage.getItem(FOLDER_KEY) || ''; } catch { return ''; } };
  /** 自己的接口: a folder of GPT-SoVITS characters (one folder each: .ckpt, .pth, reference audios) in one go. */
  function customImport() {
    return `<details data-group="custom-import"><summary>从文件夹导入 ${help('GPT-SoVITS 的角色文件夹（每个角色一个文件夹，里面有 .ckpt、.pth 模型和参考音频）可以一次导入：填这个文件夹在电脑上的位置，再点「选择文件夹」选同一个文件夹。\n\n只读文件名，不会上传任何文件。每个角色变成一个音色：模型路径、参考音频、参考文本（从文件名里读）、参考语言都会填好；同名的音色换成新的。还没填接口的话，会按 GPT-SoVITS 的默认地址填好。导入后，名字和角色一样的角色可以一起换成「自己的接口」。\n\n要在电脑上导入：手机上选不了电脑里的文件夹。导入一次以后手机上也能用。')}<small class="fold-note">GPT-SoVITS 角色文件夹</small></summary><div class="fold-body">${field('文件夹在电脑上的位置', input('voice-folder', lastFolder(), 'text', 'placeholder="比如 E:\\GPT-SoVITS\\MyCharacters" autocomplete="off" spellcheck="false"'))}
        <div class="actions">${btn('voice-folder-pick', icon('import') + '选择文件夹', 'secondary')}</div><input type="file" data-voice-folder webkitdirectory directory multiple hidden></div></details>`;
  }
  /** After an import: roles named like a voice may switch to 自己的接口 with it. */
  async function matchRoles(voices) {
    const loose = s => String(s).toLowerCase().replace(/\s+/g, '');
    const pairs = api.getState().routes.map(r => [r, voices.find(v => loose(v.name) === loose(r.name)) || voices.find(v => loose(r.name).length >= 2 && loose(v.name).startsWith(loose(r.name)))]).filter(([r, v]) => v && !(r.engine === 'custom' && r.voice === v.name));
    if (!pairs.length) return 0;
    if (!await ctx.confirm('给角色配上这些音色？', pairs.map(([r, v]) => `${r.name} → ${v.name}`).join('\n') + '\n\n这些角色会换成「自己的接口」，原来的引擎和音色还记着，换回去就恢复。')) return 0;
    for (const [r, v] of pairs) api.saveRoute({...r, engine: 'custom', voice: v.name});
    return pairs.length;
  }
  // ---------- 自己的接口: where the service is, and what it is ----------
  let customAddress = null, customFound = null, customNote = '', detectionEpoch=0;
  const customBaseOf = p => { const raw = proxyUpstream(p.url) || String(p.url || '').replace(/^\/proxy\//, ''); const m = raw.match(/^https?:\/\/[^/?#]+/i); return m ? m[0] : ''; };
  function customRepairReport(params) {
    const diag = diagnoseCustomConfig(params);
    if (!diag) return '';
    if (diag.kind === 'official-repair') {
      return `<div class="custom-report" data-custom-repair><p>检测到「${esc(diag.service.name)}」当前配置有误：${esc(diag.reason)}。</p><p class="hint">可一键恢复官方预设，已保存的密钥和角色绑定不会丢失。</p><div class="actions">${btn('custom-restore-preset', `恢复 ${esc(diag.service.short)} 官方预设`, 'secondary small', `data-template="${esc(diag.service.id)}"`)}${btn('custom-detect', '重新识别', 'text-button small')}</div></div>`;
    }
    return `<div class="custom-report" data-custom-repair><p>${esc(diag.reason)}，发请求前无法自动替换。</p><div class="actions">${btn('custom-detect', '重新识别', 'secondary small')}</div></div>`;
  }
  function customAddressRow() {
    const c = draft(), address = customAddress ?? customBaseOf(c.params);
    return field('服务地址', `<div class="music-selfhost">${textArea('custom-base', address, 'rows="1" class="custom-box" autocomplete="off" spellcheck="false" placeholder="http://127.0.0.1:9880，或者整条 curl 命令"')}${btn('custom-detect', '自动识别', 'secondary small')}</div>`, '粘贴服务的地址（自己电脑上的服务，或者公益站的网址），或者它的接口说明里整条 curl 命令。粘贴完插件马上开始认，把下面都填好；它要密钥、哪里找音色，认完会告诉你。空着点「自动识别」，会在这台电脑和酒馆那台电脑上找常见的端口。\n\n手机上用的话，地址不能写 127.0.0.1（那是手机自己），要写电脑的局域网 IP。')
      + (customFound ? customReport(customFound) : customRepairReport(c.params) + (c.params.service ? `<p class="hint custom-now">现在用的：${esc(c.params.service)}</p>` : ''));
  }
  function customReport(r) {
    const notes = (r.notes || []).map(n => `<p class="hint">${esc(n)}</p>`).join('');
    if (r.scan) return notes + `<div class="custom-report"><p>${r.scan.length ? '这些地址上有服务，点一个：' : '常见的端口上都没找到服务：先把服务开起来，再点一次。不在这台电脑上的话，直接填它的地址。'}</p>${r.scan.length ? `<div class="grid-choices">${r.scan.map(a => `<button type="button" data-action="custom-try" data-address="${esc(a)}">${esc(a.replace(/^https?:\/\//, ''))}</button>`).join('')}</div>` : ''}</div>`;
    if (!r.ok) return notes + `<div class="custom-report bad"><p>✗ ${esc(r.message)}</p>${r.hint ? `<p class="hint">${esc(r.hint)}</p>` : ''}${r.address ? `<div class="actions">${btn('custom-try', '试试 ' + esc(r.address.replace(/^https?:\/\//, '')), 'secondary small', `data-address="${esc(r.address)}"`)}</div>` : ''}</div>`;
    if (!r.found?.params) return notes + `<div class="custom-report"><p>服务连上了，${esc(r.found?.note || '但认不出是什么')}。在下面「常见的服务」里选一个，或者把它接口说明里的 curl 命令粘贴到上面这一栏。</p></div>`;
    // What is left to do, in order.
    const slots = customSlots(r.found.params), steps = [];
    if (r.found.needsKey && !api.keyStatus('custom')) steps.push('它要密钥：粘贴到上面的「密钥」里');
    steps.push(r.found.voices ? `服务列出了 ${r.found.voices} 个音色，角色 App 里能直接选` : r.found.params.listUrl ? '点「浏览音色」查看可用音色，也可以在角色里选' : slots.has('ref_audio') || slots.has('ref_audio_base64') ? '在下面的「音色」里上传参考音频' : slots.has('ref_text') ? '在下面的「音色」里填参考音频' : '它没有列出音色：在下面的「音色」里添加，音色 ID 填服务里的（粘贴音色页的网址也行）');
    steps.push('点「试一试」，再到角色 App 把角色的引擎换成「自己的接口」');
    return notes + `<div class="custom-report good"><p>✓ 认出来了：${esc(r.found.name.replace(/（\/[^）]*）$/, ''))}${r.via === 'proxy' ? '（走酒馆转发）' : ''}</p><ol class="custom-steps">${steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>${r.found.unknown?.length ? `<p class="hint">这几项没认出来，到高级设置里核对或补充：${esc(r.found.unknown.join('、'))}</p>` : ''}</div>`;
  }
  /** Common services, for when one cannot be read. */
  function customServices() {
    const c = draft(), lost = customFound?.ok && !customFound.found?.params;
    return `<details data-group="custom-services"${lost ? ' open' : ''}><summary>常见的服务<small class="fold-note">${c.params.service ? esc(c.params.service) : '认不出来时手动选'}</small></summary><div class="fold-body"><div class="grid-choices custom-services">${CUSTOM_TEMPLATES.map(t => `<button type="button" data-action="custom-service" data-template="${esc(t.id)}" aria-pressed="${c.params.service === (t.fill?.('').service ?? t.name)}">${esc(t.short)}</button>`).join('')}</div>${customNote ? `<p class="hint" style="white-space:pre-line">${esc(customNote)}</p>` : ''}</div></details>`;
  }
  /** Voices first; of their columns only what these settings use; the raw settings out of the way. */
  function customGroups(schema, c) {
    const used = customSlots(c.params), upload = used.has('ref_audio') || used.has('ref_audio_base64'), by = id => schema.groups.find(g => g.id === id);
    const shown = col => col.key === 'name' || (col.key === 'voice' ? used.has('voice') || !upload : col.key === 'ref_file' ? upload : used.has(col.key));
    const voices = by('voices'), rows = voices.fields[0];
    const columns = rows.columns.filter(shown).map(col => col.key === 'voice' ? {...col, label: used.has('ref_text') ? '参考音频路径（在跑服务的电脑上）' : '音色 ID（空着就用名字）'} : col);
    return [{...voices, fields: [{...rows, columns}]}, {...by('api'), title: '高级设置', fields:[...by('api').fields,...by('catalog').fields.filter(f=>f.key!=='cloudModel')]}];
  }
  /** Domain-bound key safety banner: warns and blocks credential sending whenever upstream host changes. */
  function customKeyAuthBanner(c, saved) {
    if (!saved) return '';
    const auth = checkCustomKeyAuthorization(c.params, c.params.url, true);
    if (auth.ok) return '';
    if (auth.code === 'KEY_ORIGIN_INVALID' || !auth.current) {
      return `<div class="custom-report bad" data-custom-key-auth role="alert"><p><strong>已拦截密钥发送：接口地址格式不安全</strong></p><p class="hint">${esc(auth.message || '请填写完整的 http:// 或 https:// 地址，不能包含 user@host 或协议相对地址。')}</p><div class="actions">${btn('clear-key', icon('trash') + '清除旧密钥', 'text-button small')}</div></div>`;
    }
    return `<div class="custom-report bad" data-custom-key-auth role="alert"><p><strong>已拦截密钥发送：接口域名已变化</strong></p><p class="hint">当前密钥授权给 <code>${esc(auth.bound)}</code>，新地址指向 <code>${esc(auth.current)}</code>。确认前不会向新域名发送已保存密钥，也不会绕过代理检查。</p><div class="actions">${btn('custom-authorize-origin', icon('unlock') + '确认授权新域名', 'secondary small')}${btn('clear-key', icon('trash') + '清除旧密钥', 'text-button small')}</div></div>`;
  }
  /** Collapsible AI emotion prompt rule for 自己的接口: overrides {{朗读规则}} for roles using this custom set. */
  function customEmotionFold(c) {
    const val = String(c.params?.emotionRule || '');
    const hasCustom = !!val.trim();
    const usesSlot = customSlots(c.params).has('emotion');
    const slotHint = usesSlot
      ? '当前请求体已接入 {{emotion}}，AI 写的情绪会随请求发送。'
      : '提示：当前请求体未包含 {{emotion}}。若接口通过参数接收情绪，请在「高级设置 → 请求体」加上 {{emotion?}}；若接口直接读正文里的内联声音标签（如 [laugh]），直接在这里写明规则即可。';
    return `<details data-group="custom-emotion"><summary>AI 情绪提示词<small class="fold-note" data-custom-emotion-summary>${hasCustom ? '已自定义' : '跟随默认'}</small></summary><div class="fold-body">
      <div class="field"><span>写给 AI 的情绪与标签规则${help('正文或手机生成台词时，使用这套自定义接口的角色会自动把这段规则注入到语音预设的 {{朗读规则}} 里，告诉 AI 怎么填情绪栏、能不能在台词中加语气/声音标签。\n\n留空时使用「预设 → 系统提示词 → 朗读规则 → 自己的接口」里的默认规则。')}</span>
        <textarea data-param="emotionRule" rows="4" maxlength="1500" placeholder="留空则跟随默认规则（情绪写一个词，原文不加括号标签）。可以直接点下方模板一键填入再微调。">${esc(val)}</textarea>
      </div>
      <div class="grid-choices">
        <button type="button" data-action="custom-emotion-fill" data-mode="instruction">自然语言指令</button>
        <button type="button" data-action="custom-emotion-fill" data-mode="tags">方括号英文标签</button>
        <button type="button" data-action="custom-emotion-fill" data-mode="clear">恢复默认规则</button>
      </div>
      <p class="hint">${esc(slotHint)}</p>
    </div></details>`;
  }
  /** Declarative collapsible advanced controls: rendered ONLY when the preset declares controls; sliders carry 滑动锁. */
  function customControlsFold(c) {
    const controls = parsePresetControls(c.params?.presetControls);
    if (!controls.length) return '';
    const overrides = parseControlValues(c.params?.controlValues);
    const setId = customSetId();
    let modified = 0;
    const rows = controls.map(ctl => {
      const hasOverride = Object.prototype.hasOwnProperty.call(overrides, ctl.id);
      const val = hasOverride ? coerceControlValue(ctl, overrides[ctl.id]).value : ctl.default;
      const isDef = ctl.type === 'number' ? Math.abs(Number(val) - Number(ctl.default)) < 1e-9 : val === ctl.default;
      if (!isDef) modified++;
      if (ctl.type === 'number') {
        return `<div class="field"><div class="meter-label"><span>${esc(ctl.label)}${ctl.help ? ' ' + help(ctl.help) : ''}</span><output data-custom-ctl-out="${esc(ctl.id)}">${esc(formatControlValue(ctl, val))}</output></div><input class="slider" type="range" min="${ctl.min}" max="${ctl.max}" step="${ctl.step}" value="${val}" data-custom-control="${esc(ctl.id)}" data-id="${esc(setId)}" aria-label="${esc(ctl.label)}"></div>`;
      }
      if (ctl.type === 'select') {
        return field(ctl.label, `<span class="select"><select data-custom-control="${esc(ctl.id)}" aria-label="${esc(ctl.label)}">${ctl.options.map(([opt, label]) => `<option value="${esc(opt)}"${String(val) === opt ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></span>`, ctl.help);
      }
      if (ctl.type === 'boolean') {
        return `<div class="setting-row"><span>${esc(ctl.label)}${ctl.help ? ' ' + help(ctl.help) : ''}</span><input type="checkbox" class="switch" data-custom-control="${esc(ctl.id)}" aria-label="${esc(ctl.label)}"${val ? ' checked' : ''}></div>`;
      }
      return field(ctl.label, `<input type="text" data-custom-control="${esc(ctl.id)}" value="${esc(val)}" placeholder="${esc(ctl.placeholder || '')}" autocomplete="off" aria-label="${esc(ctl.label)}">`, ctl.help);
    });
    return `<details data-group="custom:controls"><summary>高级参数<small class="fold-note" data-custom-ctl-summary>${modified ? `已调 ${modified} 项` : '默认'}</small></summary><div class="fold-body">${rows.join('')}<div class="actions">${btn('custom-controls-reset', icon('refresh') + '恢复预设默认值', 'secondary small', modified ? '' : 'disabled')}</div></div></details>`;
  }
  function updateCustomControl(el) {
    if (engine !== 'custom') return;
    const c = draft(), controls = parsePresetControls(c.params?.presetControls);
    const ctl = controls.find(x => x.id === el.dataset.customControl);
    if (!ctl) return;
    const raw = ctl.type === 'boolean' ? el.checked : ctl.type === 'number' ? Number(el.value) : el.value;
    const {valid, value} = coerceControlValue(ctl, raw);
    if (!valid) return;
    const overrides = parseControlValues(c.params?.controlValues);
    const isDef = ctl.type === 'number' ? Math.abs(Number(value) - Number(ctl.default)) < 1e-9 : value === ctl.default;
    if (isDef) delete overrides[ctl.id];
    else overrides[ctl.id] = value;
    c.params.controlValues = Object.keys(overrides).length ? JSON.stringify(overrides) : '';
    const out = v.root.querySelector(`[data-custom-ctl-out="${ctx.win.CSS?.escape ? ctx.win.CSS.escape(ctl.id) : ctl.id}"]`);
    if (out) out.textContent = formatControlValue(ctl, value);
    let modified = 0;
    for (const item of controls) {
      if (!Object.prototype.hasOwnProperty.call(overrides, item.id)) continue;
      const cur = coerceControlValue(item, overrides[item.id]).value;
      const def = item.type === 'number' ? Math.abs(Number(cur) - Number(item.default)) < 1e-9 : cur === item.default;
      if (!def) modified++;
    }
    const badge = v.root.querySelector('[data-custom-ctl-summary]');
    if (badge) badge.textContent = modified ? `已调 ${modified} 项` : '默认';
    const resetBtn = v.root.querySelector('[data-action=custom-controls-reset]');
    if (resetBtn) resetBtn.disabled = modified === 0;
    changed();
  }
  function openCustomPresetExport() {
    openCustomPresetExportDialog({
      ctx,
      api,
      flushDraft: () => { if (dirty) { api.saveConnection('custom', draft()); dirty = false; } },
    });
  }
  function openCustomPresetImport() {
    openCustomPresetImportDialog({
      ctx,
      api,
      onImported: res => {
        drafts.delete('custom');
        customAddress = null; customFound = null; customNote = ''; dirty = false;
        balances.delete(balanceKey('custom'));
        render();
        ctx.notify(res.originChanged
          ? `已更新预设定义；因域名变化，发送旧密钥前需确认授权`
          : res.mode === 'updated' ? '已更新预设定义，你的音色与已调参数均已保留' : `已导入新接口「${res.set?.name || '新预设'}」（未发起任何网络请求）`);
      },
    });
  }
  /** Settings found or picked: replaces Preset Definition while preserving User Overrides & keyOrigin guard. */
  function keepCustom(params, voices = []) {
    const c = draft();
    const nextPreset = params.url ? {...catalogDefaults, ...params} : params;
    const applied = applyPresetDefinition(c.params, nextPreset, {
      hasSavedKey: api.keyStatus('custom'),
      preserveUserOverrides: true,
      fallbackVoices: voices
    });
    c.params = applied.params;
    balances.delete(balanceKey('custom'));
    try {
      const saved = api.saveConnection('custom', c);
      c.params = structuredClone(saved.params);
      dirty = false;
    } catch (error) { changed(); dirty = true; ctx.notify(error.message, {error: true}); }
    return applied;
  }
  async function customDetect(address) {
    const ticket=++detectionEpoch;
    const target = draft(), set = api.customSetList().find(p => p.current)?.id;
    const current = () => ticket===detectionEpoch && !v.disposed && engine === 'custom' && draft() === target && api.customSetList().find(p => p.current)?.id === set;
    const typed = String(address ?? '').trim();
    if (/^curl(\.exe)?\s/i.test(typed)) return customFromCurl(typed);
    if (!typed) {
      const scan = await api.customScan();
      if (!current()) return;
      if (scan.length === 1) return customDetect(scan[0]);
      customFound = {scan}; render();
      return;
    }
    const r = await api.customDetect(typed);
    if (!current()) return;
    customFound = r;
    if (r.base) customAddress = r.base;
    if (r.ok && r.found?.params) { keepCustom(r.found.params); customNote = ''; }
    render();
  }
  /** A curl command from a service's docs, pasted where the address goes: read, kept, and its voice list looked for. */
  async function customFromCurl(text) {
    const read = fromCurl(text);
    if (read.error) { ctx.notify(read.error, {error: true}); return; }
    customFound = null; customAddress = null; customNote = '';
    keepCustom(read.params);
    if (read.key) {
      try {
        api.addKeys('custom', read.key);
        draft().params.keyOrigin = api.getState().connections.custom.params.keyOrigin;
      } catch { /* it can be typed below */ }
    }
    render();
    ctx.notify(['接口填好了', ...read.notes].join('，'));
    await findVoices();
  }
  /** Settings picked by hand or read from a command: the voices the service lists, when it lists some. */
  async function findVoices() {
    const params = draft()?.params, set=api.customSetList().find(p=>p.current)?.id;
    if (!params || params.listUrl) return;
    const list = await api.customFindVoices?.(params).catch(() => null);
    if (!list || v.disposed || engine !== 'custom' || draft()?.params !== params || api.customSetList().find(p=>p.current)?.id!==set) return;
    keepCustom({listUrl: list.listUrl, listPath: ''});
    render();
    ctx.notify(`服务列出了 ${list.count} 个音色，角色 App 里能直接选`);
  }

  const extraParamsFold = (prefix, extraParams, isEmbed) => extraParamsFoldHTML(prefix, extraParams, isEmbed);
  function updateExtraParamField(prefix, fieldKey, rawValue, preset) {
    const next = {...(preset.extraParams || {}), [fieldKey]: rawValue};
    const cleaned = normalizeExtraParams(next);
    if (Object.keys(cleaned).length) preset.extraParams = cleaned;
    else delete preset.extraParams;
    const badge = v.root.querySelector(`[data-extra-badge="${prefix}"]`);
    if (badge) {
      const filled = countExtraParams(preset.extraParams);
      badge.textContent = filled ? `已填 ${filled} 项` : '点击展开';
    }
    changed();
  }

  const render = () => song(engine) ? renderSong() : engine === 'nai' ? renderNovelAI() : engine === 'gpt' ? renderGpt() : engine === 'comfy' ? renderComfy() : engine === 'llm' ? renderText() : engine === 'embed' ? renderEmbed() : engine ? renderDetail() : renderList();
  function edit(id) {
    resetGptModels();
    engine = id;
    if (!order.length || order.at(-1) !== id) order = [...order.filter(x => x !== id), id];
    if (id === 'llm') { textDraft = structuredClone(api.getState().text); textProfilePick = false; dirty = false; render(); v.root.scrollTop = 0; return; }
    if (id === 'embed') { embedDraft = normalizeEmbed(api.getState().embed); resetEmbedModels(); dirty = false; render(); v.root.scrollTop = 0; return; }
    if (song(id)) { render(); v.root.scrollTop = 0; return; }
    if (id === 'nai') { render(); v.root.scrollTop = 0; loadSubscription(false); return; }
    if (id === 'gpt' || id === 'comfy') { render(); v.root.scrollTop = 0; return; }
    if (id === 'custom') { customAddress = null; customFound = null; customNote = ''; customVoiceQuery = ''; }
    if (!drafts.has(id)) drafts.set(id, structuredClone(api.getState().connections[id]));
    dirty = JSON.stringify(draft()) !== JSON.stringify(api.getState().connections[id]);
    render();
    v.root.scrollTop = 0;
    // Fish: which models web pages may call now (drama-3 moves there once Fish adds it); drawn again when that changed.
    if (id === 'fish' && fishChannelNow() === 'api') api.fishCatalog?.().then(changed => { if (changed && engine === 'fish') render(); }).catch(() => {});
    if (['eleven','mini','mimo','doubao'].includes(id) || id === 'fish' && fishChannelNow() === 'api') refreshVoiceModels(id, false);
    if (id === 'fish') { fishConnected = !!api.fishSubscriptionStatus?.().connected; if (fishConnected || fishChannelNow() === 'api') loadBalance('fish'); }
    if (id === 'custom' && customHasBalance(draft()?.params)) loadBalance('custom', false);
    if (id === 'fish' && api.getState().connections.fish.channel !== 'api' && !api.fishSubscriptionStatus?.().connected) api.fishSubscriptionResume?.().then(status => {
      if (status?.connected && !v.disposed && engine === 'fish') fishLinked('Fish 订阅账户已连接（补上了刚才那次登录）');
    }).catch(() => {});
  }
  async function refreshVoiceModels(id,refresh){
    try {
      const value=await api.voiceModels(id,api.getState().connections[id],refresh);
      voiceDirectories.set(id,value);
      if(v.disposed||engine!==id)return;
      // Keep the current draft and typed model untouched. The picker reads
      // the full directory whenever it is opened; no native datalist filtering.
    }catch(error){if(refresh)ctx.notify('读取模型失败：'+error.message,{error:true});}
  }
  v.edit = edit;
  // A returned callback or a resumed tab may supply credentials. Balance reads never count as a successful login.
  let fishConnected = null, fishWaking = false;
  function fishLinked(note = 'Fish 订阅账户已连接') {
    if (v.disposed) return;
    fishConnected = true;
    // The model is left as the user has it: which models subscription credits cover is Fish's own list, and quietly
    // swapping it would hide that the choice was made for them. An incompatible model is said so when it is used.
    drafts.delete('fish'); clearFishCredits();
    if (engine === 'fish' || engine === null) render();
    loadFishCredits(true); ctx.notify(note);
  }
  const fishWake = async () => {
    if (v.disposed || engine !== 'fish' || fishWaking || api.getState().connections.fish.channel === 'api') return;
    const connected = !!api.fishSubscriptionStatus?.().connected;
    if (connected) {
      if (fishConnected === false) fishLinked();
      else { fishConnected = true; loadFishCredits(); }
      return;
    }
    if (fishConnected) { fishConnected = false; clearFishCredits(); render(); }
    fishWaking = true;
    try { const status = await api.fishSubscriptionResume?.(); if (status?.connected && !v.disposed && engine === 'fish') fishLinked(); }
    catch { /* a refused exchange is recorded by the backend */ }
    finally { fishWaking = false; }
  };
  const fishVisible = () => { if (!ctx.doc.hidden) fishWake(); };
  ctx.doc.addEventListener('visibilitychange', fishVisible);
  ctx.win.addEventListener('focus', fishWake);
  const enginesDispose = v.dispose;
  v.dispose = (...args) => { clearFishCredits(); ctx.doc.removeEventListener('visibilitychange', fishVisible); ctx.win.removeEventListener('focus', fishWake); enginesDispose?.(...args); };
  // The card in front of its pocket lifts out and becomes the card on top of its page, and goes back in (ui/carry.js).
  function lift(from) {
    const to = v.root.querySelector('.detail-card');
    if (!fly(ctx.win, to, from, {duration: 380, easing: 'soft'})) return;
    v.root.dataset.carried = '';
    ctx.win.setTimeout(() => delete v.root.dataset.carried, 700);
  }
  // Back on the wallet where it was left, so the card flies back into its own pocket.
  let listScroll = 0;
  v.back = () => {
    if (!engine) return false;
    const id = engine, from = v.root.querySelector('.detail-card')?.getBoundingClientRect();
    if (!dirty) drafts.delete(id);
    resetGptModels();
    engine = null; render(); v.root.scrollTop = listScroll;
    fly(ctx.win, v.root.querySelector(`.wallet [data-engine="${id}"]`), from, {duration: 340, easing: 'bounce'});
    return true;
  };
  v.refresh = () => { if (!engine) render(); };
  v.onSync = () => { if (!engine) render(); };
  if (api.keyStatus('nai')) loadSubscription(false);

  v.on('input', '[data-field]', el => {
    const f = el.dataset.field || '';
    if (engine === 'embed' && f.startsWith('embed-extra-')) {
      updateExtraParamField('embed', f.slice(12), el.value, embedPreset());
      return;
    }
    if (engine === 'llm' && f.startsWith('text-extra-')) {
      updateExtraParamField('text', f.slice(11), el.value, textPreset());
      return;
    }
    if (el.matches('input[data-field=model]') && v.root.querySelector('[data-action=save-connection]')) {
      const current = draft();
      if (current && current.model !== el.value) { current.model = el.value; changed(); }
    }
    if (engine !== 'gpt' || !['key', 'gpt-url'].includes(el.dataset.field)) return;
    resetGptModels(); updateGptModels();
  });
  v.on('input', '[data-field=custom-base]', el => { customAddress = el.value; });
  // Pasted, an address or a command is read at once: no button to find.
  v.on('paste', '[data-field=custom-base]', el => ctx.win.setTimeout(() => {
    const text = el.value.trim();
    if (el.isConnected && (/^curl(\.exe)?\s/i.test(text) || /^(https?:\/\/)?[\w.-]+(:\d+)?(\/\S*)?$/i.test(text) && /[.:]/.test(text))) v.root.querySelector('[data-action=custom-detect]')?.click();
  }, 0));
  v.on('pointerdown', '[data-action=reveal-key]', (el, event) => event.preventDefault());
  v.on('change', '[data-field]', el => {
    if (el.dataset.field === 'key') { saveTypedKey(el); return; }
    if (song(engine)) {
      const key = el.dataset.field.replace(/^song-/, '');
      if (!['lyriaModel', 'lyriaUrl', 'replicateModel'].includes(key)) return;
      api.saveMusic({sing: {[key]: el.value.trim()}}); later(render); ctx.notify('保存好了');
      return;
    }
    if (['image-name', 'voice-folder'].includes(el.dataset.field) || /^custom-/.test(el.dataset.field)) return;
    if (engine === 'embed') {
      const key = el.dataset.field.replace(/^embed-/, ''), preset = embedPreset();
      if (key === 'enabled') {
        embedDraft.enabled = el.checked;
        changed();
        return;
      }
      if (key.startsWith('limit-')) {
        (preset.limits ??= {})[key.slice(6)] = el.value.trim();
        changed();
        return;
      }
      if (key.startsWith('extra-')) {
        updateExtraParamField('embed', key.slice(6), el.value, preset);
        return;
      }
      if (!['name', 'url', 'model'].includes(key)) return;
      preset[key] = el.value.trim();
      changed();
      return;
    }
    if (engine === 'llm') {
      const key = el.dataset.field.replace(/^text-/, ''), preset = textPreset();
      if (key === 'mode') {
        if (el.value === 'direct') { textProfilePick = false; delete preset.proxy; delete preset.profile; }
        else if (el.value === 'proxy') { textProfilePick = false; preset.proxy = true; delete preset.profile; }
        else if (el.value === 'profile') {
          delete preset.proxy;
          const list = api.tavernConnectionProfiles?.()?.profiles || [];
          if (!preset.profile && list.length) preset.profile = list[0].id;
          textProfilePick = !preset.profile;
        }
        models = []; changed(); render();
        return;
      }
      if (key === 'profile') {
        const val = el.value.trim();
        if (val) { preset.profile = val; delete preset.proxy; textProfilePick = false; }
        else { delete preset.profile; textProfilePick = true; }
        changed(); render();
        return;
      }
      if (key.startsWith('extra-')) {
        updateExtraParamField('text', key.slice(6), el.value, preset);
        return;
      }
      if (!['name', 'url', 'model', 'temperature', 'maxTokens', 'thinking', 'stream'].includes(key)) return;
      const prevUrl = preset.url || '';
      preset[key] = key === 'stream' ? el.value !== 'off' : ['temperature', 'maxTokens'].includes(key) ? Number(el.value) : el.value.trim();
      changed();
      if (key === 'url' && (/volces\.com|volcengine/i.test(prevUrl) !== /volces\.com|volcengine/i.test(preset.url || '')
        || /volces\.com\/api\/coding/i.test(prevUrl) !== /volces\.com\/api\/coding/i.test(preset.url || ''))) {
        render();
      }
      return;
    }
    if (el.dataset.field === 'gpt-model') { api.saveDraw({gpt: {model: el.value.trim()}}); updateGptModels(); return; }
    if (el.dataset.field === 'gpt-protocol') { saveImageField({protocol: el.value}, '接口格式已保存'); return; }
    if (el.dataset.field === 'comfy-transport') { api.saveDraw({comfy: {loraTransport: el.value}}); return; }
    if (el.dataset.field === 'gpt-url') { saveImageField({url: el.value}, el.value.trim() ? '接口地址已保存' : '已改回默认官方地址'); return; }
    if (el.dataset.field === 'comfy-url') { api.saveDraw({comfy: {url: el.value}}); later(render); ctx.notify('ComfyUI 地址已保存'); return; }
    if (el.dataset.field === 'guard') { api.saveDraw({guard: el.checked}); return; }
    if (el.dataset.field === 'relayOpus') { api.saveDraw({relay: {assumeOpus: el.checked}}); return; }
    if (el.dataset.field === 'relay') { if (engine === 'nai') saveImageField({url: el.value}, el.value.trim() ? '中转地址已保存' : '已改回直连 NovelAI'); else return saveFishRelay(el.value); return; }
    if (el.dataset.field === 'eleven-relay') { api.saveConnection('eleven', {relay: el.value}); draft().relay = api.getState().connections.eleven.relay; balances.delete('eleven'); render(); ctx.notify(draft().relay ? 'ElevenLabs 接口地址已保存' : '已改回 ElevenLabs 官方接口'); return; }
    if (el.dataset.field === 'relayApi') { api.saveConnection('fish', {relayApi: el.value}); draft().relayApi = el.value; balances.delete('fish'); render(); return; }
    if (el.dataset.field === 'fish-channel') {
      // Saved at once, like the relay: which balance pays for the next line is not something to leave half-applied.
      api.saveConnection('fish', {channel: el.value}); draft().channel = el.value; balances.delete('fish'); clearFishCredits();
      render();
      loadBalance('fish', true);
      ctx.notify(el.value === 'subscription' ? '已改用网页订阅积分' : '已改用 API（含中转）');
      return;
    }
    draft()[el.dataset.field] = el.value; changed(); if(el.dataset.field==='model' && v.root.querySelector('[data-field=model]')?.tagName==='INPUT')return; render();
  });
  let lastAutoSavedKey = {engine: '', at: 0};
  const isDuplicateKeyError = error => /^这个密钥已经保存过了$|^这些密钥都已经保存过了$/.test(String(error?.message || '').trim());
  /** A key is saved when its box is left (several, one per line, on a voice engine). */
  async function saveTypedKey(el) {
    const typed = el.value.trim();
    if (!typed) return;
    const targetEngine = engine;
    let note = '密钥已保存';
    try {
      if (targetEngine === 'nai' || targetEngine === 'gpt') { el.value = ''; await saveImageField({key: typed}, '密钥已保存'); return; }
      if (song(targetEngine)) { api.setKey(targetEngine, typed); el.value = ''; }
      else if (targetEngine === 'embed') { api.setEmbedKey(embedDraft.active, typed); el.value = ''; }
      else if (targetEngine === 'llm') { api.setTextKey(textDraft.active, typed); el.value = ''; }
      else {
        const added = api.addKeys(targetEngine, typed);
        el.value = '';
        lastAutoSavedKey = {engine: targetEngine, at: Date.now()};
        balances.delete(balanceKey(targetEngine));
        if (targetEngine === 'custom' && drafts.has('custom')) {
          drafts.get('custom').params.keyOrigin = api.getState().connections.custom.params.keyOrigin;
        }
        note = added > 1 ? `已添加 ${added} 个密钥` : '密钥已保存';
        later(render);
        const ok = await confirmKeySaved(targetEngine, note);
        if (ok && !v.disposed && engine === targetEngine) {
          loadBalance(targetEngine, true);
          if (targetEngine === 'custom') later(findVoices);
        }
        return;
      }
    } catch (error) { ctx.notify(error.message, {error: true}); return; }
    later(render);
    await confirmKeySaved(targetEngine, note);
  }
  async function saveFishRelay(value) {
    api.saveConnection('fish', {relay: value});
    draft().relay = api.getState().connections.fish.relay;
    balances.delete('fish'); later(render);
    ctx.notify(draft().relay ? 'Fish 中转地址已保存' : '已改回直连 Fish Audio');
    // Which form the relay speaks: checked right away when there is a key to check with.
    if (draft().relay && api.keyStatus('fish')) { try { const {switched} = await detectFish(); if (switched) { render(); ctx.notify(switched === 'openai' ? '这个中转是 OpenAI 格式（/v1/audio/speech），已经自动切换' : '这个中转用 Fish 官方路径，已经自动切换'); } } catch { /* checked again from 「⋯」 */ } }
    if (api.keyStatus('fish')) loadBalance('fish', true);
  }
  /** The 「⋯」 of an engine page: what is not needed every time. */
  async function engineMore(el) {
    const saved = engine === 'llm' ? !!api.textKeyHint?.(textDraft.active) : engine === 'embed' ? !!api.embedKeyHint?.(embedDraft.active) : api.keyStatus(engine), image = engine === 'nai' || engine === 'gpt';
    const voice = !image && !['comfy', 'embed', 'llm'].includes(engine) && !song(engine);
    const picked = await menu(ctx, nameOf(engine), [
      image && {key: 'image-connections', icon: 'swap', label: '连接', note: '新建、切换、改名、删除保存的几组连接'},
      engine === 'custom' && {key: 'custom-sets', icon: 'swap', label: '几套接口', note: '新建、切换、改名、删除存着的几套接口'},
      engine === 'custom' && {key: 'custom-import-preset', icon: 'import', label: '导入语音预设', note: '导入静态 JSON 预设；不自动联网，保留你的音色与参数'},
      engine === 'custom' && draft()?.params?.url && {key: 'custom-export-preset', icon: 'share', label: '导出语音预设', note: '仅导出接口定义，自动剔除密钥、音色与个人参数'},
      engine === 'nai' && saved && {key: 'test-relay', icon: 'refresh', label: '测试连接', note: '发一个空请求试探出图接口，不出图、不扣 Anlas'},
      voice && !['custom','doubao'].includes(engine) && !(engine === 'fish' && fishChannelNow() === 'subscription') && {key: 'read-voices', icon: 'refresh', label: '测试连接', note: '读一次音色列表，看密钥能不能用'},
      engine === 'fish' && fishChannelNow() === 'api' && api.getState().connections.fish.relay && saved && {key: 'test-fish-relay', icon: 'refresh', label: '测试中转', note: '看中转转发了哪些接口，格式不对会自动切换'},
      engine === 'fish' && {key: 'references', icon: 'wave', label: '管理参考音频'},
      voice && {key: 'request-preview', icon: 'eye', label: '请求预览', note: '看看发给服务的请求长什么样'},
      engine === 'llm' && textDraft.presets.length > 1 && {key: 'text-delete', icon: 'trash', label: `删除「${textPreset().name}」这套接口`, danger: true},
      engine === 'embed' && embedDraft.presets.length > 1 && {key: 'embed-delete', icon: 'trash', label: `删除「${embedPreset().name}」这套接口`, danger: true},
      saved && !(engine === 'fish' && fishChannelNow() === 'subscription') && {key: 'clear-key', icon: 'trash', label: ['custom', 'llm', 'embed'].includes(engine) ? '清除这套接口的密钥' : voice ? '清除全部密钥' : '清除密钥', danger: true}]);
    if (picked) await act(picked, el);
  }
  const readValue = (el, f) => f.type === 'boolean' ? el.checked : f.type === 'number' ? (el.value === '' ? '' : Number(el.value)) : f.type === 'select' ? f.options.find(([key]) => String(key) === el.value)?.[0] : el.value;
  async function updateParam(el, redraw) {
    const origin = engine, customSet = origin === 'custom' ? api.customSetList().find(p => p.current)?.id : '';
    const c = draft(), schema = api.engineSchema(engine, c), f = schema.groups.flatMap(g => g.fields).find(x => x.key === el.dataset.param);
    if (!f) return;
    if (el.dataset.row !== undefined) {
      const row = c.params[f.key][Number(el.dataset.row)], col = f.columns.find(x => x.key === el.dataset.column);
      if (!row) return;
      if (col.type === 'file') {
        const file = el.files?.[0];
        if (!file) return;
        el.disabled = true;
        const label = el.nextElementSibling;
        if (label) label.textContent = '正在存……';
        try {
          const id = await api.reference(file, {wav: origin === 'mimo' || origin === 'custom'});
          if (drafts.get(origin) !== c || !c.params[f.key].includes(row)) { ctx.notify('参考音频已存好；设置已变化，请在参考音频中重新选择'); return; }
          row[col.key] = id;
          // A clone sample is named after its file when it has no name yet; the list is saved right away when every
          // row is complete, so the audio is not lost if 保存配置 is forgotten.
          const named = f.columns.some(x => x.key === 'name');
          if (named && !String(row.name || '').trim()) row.name = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 40) || '样本';
          let saved = false;
          try { if (origin === 'custom' && api.customSetList().find(p => p.current)?.id !== customSet) throw Error('接口已切换'); api.saveConnection(origin, {params: {[f.key]: structuredClone(c.params[f.key])}}); saved = true; } catch {}
          if (engine === origin && draft() === c) { dirty = JSON.stringify(c) !== JSON.stringify(api.getState().connections[origin]); render(); }
          ctx.notify(!saved ? '音频已存进浏览器，把这一行填完整后点「保存配置」' : named ? `样本「${row.name}」已保存，角色的音色填「${row.name}」` : '参考音频已保存');
        } finally { if (el.isConnected) el.disabled = false; }
        return;
      }
      row[col.key] = readValue(el, col);
      if (engine === 'custom' && col.key === 'voice') { const id = voiceFromLink(row.voice); if (id !== row.voice) { row.voice = id; el.value = id; ctx.notify('取了音色页网址的最后一段：' + id); } }
    } else c.params[f.key] = readValue(el, f);
    if (origin === 'custom' && f.key === 'emotionRule') {
      const badge = v.root.querySelector('[data-custom-emotion-summary]');
      if (badge) badge.textContent = String(c.params.emotionRule || '').trim() ? '已自定义' : '跟随默认';
    }
    changed();
    if (redraw && ['select', 'boolean'].includes(f.type)) render();
  }
  v.on('input', '[data-custom-voice-search]', el => {
    customVoiceQuery = el.value;
    paintCustomVoiceRows();
  });
  v.on('input', '[data-embed-model-search]', el => {
    embedModelQuery = el.value;
    paintEmbedModelList();
  });
  v.on('input', '[data-param]', el => { if (!['checkbox', 'file'].includes(el.type) && el.tagName !== 'SELECT') return updateParam(el, false); });
  v.on('change', '[data-param]', el => updateParam(el, true));
  v.on('input', '[data-custom-control]', el => { if (el.type !== 'checkbox' && el.tagName !== 'SELECT') updateCustomControl(el); });
  v.on('change', '[data-custom-control]', el => updateCustomControl(el));
  // 从文件夹导入: the picked folder's file names → voices; saved at once, then roles named alike may take them.
  v.on('change', '[data-voice-folder]', async el => {
    const files = [...(el.files || [])], root = v.root.querySelector('[data-field="voice-folder"]')?.value.trim() || lastFolder();
    el.value = '';
    if (!files.length) return;
    const lang = shortLanguage(api.getState().general.defaultLanguage) || 'zh';
    const {voices, skipped} = voicesFromFolder(files.map(f => f.webkitRelativePath || f.name), root, {prefer: lang});
    if (!voices.length) { ctx.notify('这个文件夹里没找到角色：要选放着一个个角色文件夹的那一层', {error: true}); return; }
    const c = draft(), kept = (c.params.voices || []).filter(x => !voices.some(n => n.name === String(x.name).trim()));
    c.params = {...c.params, voices: [...kept, ...voices].slice(0, 200)};
    if (!String(c.params.url || '').trim()) c.params = {...c.params, ...CUSTOM_TEMPLATES[0].fill(cleanAddress(customAddress).base || 'http://127.0.0.1:9880')};
    api.saveConnection('custom', c); dirty = false; render();
    ctx.notify(`导入了 ${voices.length} 个角色${skipped.length ? `（${skipped.join('、')} 没找到参考音频）` : ''}，已保存`);
    const n = await matchRoles(voices);
    if (n) { render(); ctx.notify(`${n} 个角色换成了自己的接口`); }
  });
  v.on('click', '[data-action]', (el, event) => act(el.dataset.action, el, event));
  async function act(action, el, event) {
    switch (action) {
      case 'keystore-recover': {
        await v.busy(el, async () => {
          const res = await api.recoverKeyStore?.();
          if (v.disposed) return;
          for (const id of PRICED) balances.delete(id);
          if (api.keyStatus('nai')) loadSubscription(true);
          render();
          if (res?.recovered) {
            if (res.failedEngines?.length) ctx.notify('密钥库已重连，但仍有未写入的密钥，请检查存储空间', {error: true});
            else ctx.notify(res.count ? `已重新读取密钥库（共 ${res.count} 个引擎）` : '密钥库已恢复连接');
          } else {
            ctx.notify(res?.reason ? `仍无法读取密钥库：${res.reason}` : '仍无法读取密钥库，请完全关闭后重新打开酒馆', {error: true});
          }
        });
        break;
      }
      case 'vault-unlock': {
        const vault = api.syncStatus?.()?.vault || {};
        const d = ctx.dialog('恢复酒馆加密密钥', `<p class="help-copy" data-keep-hint>酒馆里加密保存着 ${vault.remote?.count || 0} 个引擎的密钥${vault.remote?.deviceName ? `（来自 ${esc(vault.remote.deviceName)}）` : ''}。输入主密码即可恢复到当前浏览器。</p>
          <div class="group pad">${field('主密码', input('engines-vault-pass', '', 'password', 'autocomplete="current-password" placeholder="输入加密密钥主密码"'))}</div>
          <div class="actions">${btn('engines-vault-go', icon('unlock') + '解锁并恢复', 'primary')}</div>`);
        d.body.addEventListener('click', async e => {
          const go = e.target.closest('[data-action=engines-vault-go]');
          if (!go || go.disabled) return;
          const pass = d.body.querySelector('[data-field=engines-vault-pass]')?.value || '';
          if (!pass) { ctx.notify('请先输入主密码', {error: true}); return; }
          go.disabled = true;
          try {
            const res = await api.unlockKeyVault(pass, {mode: 'merge'});
            d.close();
            if (api.keyStatus('nai')) loadSubscription(true);
            for (const id of PRICED) balances.delete(id);
            render();
            ctx.notify(res.restored ? `已恢复 ${res.restored} 个引擎密钥` : '主密码已解锁，密钥已是最新');
          } catch (error) { go.disabled = false; ctx.notify(error.message, {error: true}); }
        });
        break;
      }
      case 'choose-voice-model': {
        const id = engine, connection = draft();
        if (!id || !connection) break;
        const channel = id === 'fish' ? fishChannelNow() : '';
        const valid = () => !v.disposed && engine === id && draft() === connection && (id !== 'fish' || channel === fishChannelNow());
        const rows = await v.busy(el, () => readVoiceModelChoices(api, id, connection));
        if (!rows || !valid()) break;
        if (channel !== 'subscription') voiceDirectories.set(id, rows);
        if (rows.note) ctx.notify(rows.note);
        const picked = await chooseVoiceModel(ctx, rows.models, connection.model);
        if (picked === null || !valid()) break;
        connection.model = picked;
        changed();
        render();
        break;
      }
      case 'fish-refresh': await loadFishCredits(true); break;
      case 'fish-account-menu': {
        const key = await menu(ctx, '订阅连接', [{key:'fish-subscription',icon:'swap',label:'重新授权 / 切换团队'}, {key:'fish-diagnose',icon:'info',label:'连接诊断'}, {key:'fish-disconnect',icon:'close',label:'断开订阅账户',danger:true}]);
        if (key) await act(key, el);
        break;
      }
      case 'fish-subscription': await api.fishSubscriptionConnect(); fishLinked(); break;
      case 'fish-diagnose': {
        const steps = api.fishSubscriptionTrace?.() || [], pad = n => String(n).padStart(2, '0');
        const labels = {'connect-start': '开始连接', 'pending-written': '已保存登录待办', 'callback-ok': '回调收到授权', 'callback-weak': '回调未找到完整待办', 'callback-error': '回调失败', 'callback-denied': '未获授权', 'callback-token-ok': '回调已存登录凭据', 'callback-token-fail': '回调交换失败', 'tavern-read': '酒馆读到授权', 'token-ok': '已存登录凭据', 'token-fail': '授权流程失败', resume: '继续之前的登录', 'resume-waiting': '仍在等待授权结果', 'manual-paste': '收到手动授权码', 'mcp-error': '订阅接口失败'};
        const d = ctx.dialog('Fish 连接诊断', `<p class="help-copy">连接模块 0.9.70 · ${steps.length ? '最近的步骤（新的在下面）' : '还没有记录：先点一次「连接订阅账户」再回来'}</p>`
          + `<p class="hint">已保存登录凭据不代表订阅接口已通过验证；接口失败时下面会写明步骤和服务说明。授权码只贴回自己的酒馆，不要发送给别人。</p>`
          + `
          <div class="group pad"><pre class="mono" style="white-space:pre-wrap;font-size:11.5px;line-height:1.65;margin:0">${steps.map(s => { const t = new Date(s.at); return `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}  ${esc(labels[s.ev] || '连接步骤')}${s.msg ? '  ' + esc(s.msg) : ''}`; }).join('\n') || '—'}</pre></div>
          <div class="group pad">${field('手动粘贴授权码或回调网址', input('fish-manual-code', '', 'text', 'autocomplete="off" spellcheck="false" placeholder="粘贴 fish1.... 授权码或完整回调网址"'), 'TT：在浏览器的授权返回页点「复制本次授权码」，粘贴到这里完成连接。旧版本的完整回调网址（包括 code 和 state）也能粘贴，已有登录无需重新授权。')}</div>
          <div class="actions">${btn('fish-manual-go', '用授权码完成连接', 'primary')}</div>
          <p class="hint">只有登录待办、没有回调记录时，可能是页面缓存或两个浏览器的存储不互通。可在十五分钟内用同一次授权码手动完成；过期、授权被拒或接口权限问题仍需按具体原因处理。</p>`);
        d.body.addEventListener('click', async e => {
          const b = e.target.closest('[data-action=fish-manual-go]');
          if (!b || b.disabled) return;
          const box = d.body.querySelector('[data-field=fish-manual-code]'), val = box?.value || '';
          b.disabled = true;
          try {
            await api.fishSubscriptionCompleteManual(val);
            if (box) box.value = '';
            d.close(); fishLinked();
          } catch (error) { ctx.notify(error.message, {error: true}); }
          finally { if (b.isConnected) b.disabled = false; }
        });
        break;
      }
      case 'fish-credits': {
        await loadFishCredits(true);
        if (!v.disposed && api.fishSubscriptionStatus?.().connected) ctx.dialog('Fish 订阅积分', `<p class="help-copy" data-keep-hint>${esc(fishCredits.error || (fishCredits.value?.remaining != null ? `剩余 ${number(fishCredits.value.remaining)} 积分` : '服务未返回可识别的剩余数值'))}</p>${fishAccountFacts(fishCredits.value)}<details><summary>原始返回</summary><p class="help-copy" style="white-space:pre-wrap">${esc(fishCredits.value?.detail || '')}</p></details>`);
        break;
      }
      case 'fish-disconnect': {
        try { await api.fishSubscriptionDisconnect(); }
        finally { fishConnected = false; clearFishCredits(); render(); loadBalance('fish', true); }
        break;
      }
      case 'engine-more': await engineMore(el); break;
      case 'image-connections': await imageConnectionMenu(); break;
      case 'custom-sets': await customSetMenu(); break;
      case 'engine': if (frontOf(el.dataset.engine) === el.dataset.engine) { const from = el.getBoundingClientRect(); listScroll = v.root.scrollTop; edit(el.dataset.engine); lift(from); } else bringFront(el.dataset.engine); break;
      case 'text-source': textDraft.source = el.dataset.source; textProfilePick = false; changed(); dirty = true; render(); break;
      case 'text-preset': if (textDraft.active !== el.dataset.id) { textDraft.active = el.dataset.id; textProfilePick = false; models = []; changed(); dirty = true; render(); } break;
      case 'text-new': {
        const id = crypto.randomUUID(), now = textPreset();
        textDraft.presets.push({id, name: '接口 ' + (textDraft.presets.length + 1), url: '', model: '', temperature: now.temperature, maxTokens: now.maxTokens, thinking: now.thinking || 'auto'});
        textDraft.active = id; textProfilePick = false; models = []; changed(); dirty = true; render();
        v.root.querySelector('[data-field=text-name]')?.focus();
        break;
      }
      case 'text-delete': {
        const gone = textPreset();
        if (textDraft.presets.length < 2 || !await ctx.confirm('删除这套接口？', `「${gone.name}」和它的密钥会被删掉（点「保存」后生效），其他的保留。`)) break;
        textDraft.presets = textDraft.presets.filter(p => p.id !== gone.id); textDraft.active = textDraft.presets[0].id; textProfilePick = false; models = []; changed(); dirty = true; render();
        break;
      }
      case 'save-text': {
        if (textDraft.source === 'custom' && textProfilePick && !textPreset().profile) { ctx.notify('请先选择一个酒馆连接配置，或改用其他连接方式', {error: true}); break; }
        try { for (const p of textDraft.presets || []) parseExtraParams(p.extraParams); } catch (error) { ctx.notify(error.message, {error: true}); break; }
        const typed = v.root.querySelector('[data-field=key]')?.value.trim(); if (typed) api.setTextKey(textDraft.active, typed);
        api.saveText(textDraft); textDraft = structuredClone(api.getState().text); textProfilePick = false; dirty = false; render(); ctx.notify('文字模型已保存'); break;
      }
      case 'embed-preset': if (embedDraft.active !== el.dataset.id) { embedDraft.active = el.dataset.id; resetEmbedModels(); changed(); dirty = true; render(); } break;
      case 'embed-new': {
        const id = crypto.randomUUID();
        embedDraft.presets.push({id, name: '向量接口 ' + (embedDraft.presets.length + 1), url: '', model: ''});
        embedDraft.active = id; resetEmbedModels(); changed(); dirty = true; render();
        v.root.querySelector('[data-field=embed-name]')?.focus();
        break;
      }
      case 'embed-delete': {
        const gone = embedPreset();
        if (embedDraft.presets.length < 2 || !await ctx.confirm('删除这套向量接口？', `「${gone.name}」和它的密钥会被删掉（点「保存」后生效），其他的保留。`)) break;
        embedDraft.presets = embedDraft.presets.filter(p => p.id !== gone.id); embedDraft.active = embedDraft.presets[0].id; resetEmbedModels(); changed(); dirty = true; render();
        break;
      }
      case 'save-embed': {
        try { for (const p of embedDraft.presets || []) parseExtraParams(p.extraParams); } catch (error) { ctx.notify(error.message, {error: true}); break; }
        const typed = v.root.querySelector('[data-field=key]')?.value || '';
        if (typed.trim()) api.setEmbedKey(embedDraft.active, typed);
        api.saveEmbed({ enabled: embedDraft.enabled, active: embedDraft.active, presets: embedDraft.presets });
        embedDraft = normalizeEmbed(api.getState().embed); dirty = false; render(); ctx.notify('向量模型已保存');
        break;
      }
      case 'embed-model-scope': {
        embedShowAll = el.dataset.scope === 'all';
        embedModelQuery = '';
        render();
        break;
      }
      case 'embed-pick': {
        embedPreset().model = el.dataset.model;
        const box = v.root.querySelector('[data-field=embed-model]');
        if (box) box.value = embedPreset().model;
        for (const chip of v.root.querySelectorAll('[data-action=embed-pick]')) chip.setAttribute('aria-pressed', String(chip === el));
        changed();
        break;
      }
      case 'embed-models': case 'embed-test': case 'embed-test-advanced': {
        const status = () => v.root.querySelector('[data-text-status]'), typed = v.root.querySelector('[data-field=key]')?.value || '';
        if (typed.trim()) { api.setEmbedKey(embedDraft.active, typed); }
        const payload = { enabled: embedDraft.enabled, active: embedDraft.active, presets: embedDraft.presets };
        await v.busy(el, async () => {
          try {
            if (el.dataset.action === 'embed-models') {
              const all = await api.embedModels(payload);
              const recent = getRecentModels(embedPreset().url, 'embedding');
              const likely = all.filter(isLikelyEmbeddingModel);
              embedAllModels = mergeModelCandidates(all, recent);
              embedModels = likely.length ? mergeModelCandidates(likely, recent.filter(isLikelyEmbeddingModel)) : [];
              embedShowAll = !embedModels.length;
              embedModelQuery = '';
              embedModelStatus = !embedAllModels.length
                ? '连接成功，但这个接口没有列出模型，直接填写模型名就好'
                : likely.length
                  ? `读到 ${all.length} 个模型，其中 ${likely.length} 个像 Embedding 模型，点一个就能选上`
                  : `读到 ${all.length} 个模型，未认出常见 Embedding 模型名；可在下方搜索全部模型或直接手填`;
              render();
            } else {
              const advanced = el.dataset.action === 'embed-test-advanced';
              const size = await api.embedTest({ ...payload, advanced });
              embedModelStatus = advanced ? `样例均已处理，返回 ${size} 维向量。遇到接口限制时可能已分批或切分。` : `连接成功，返回 ${size} 维向量。记得保存。`;
              if (status()) status().textContent = embedModelStatus;
            }
          } catch (error) {
            embedModelStatus = error.message;
            if (status()) status().textContent = embedModelStatus;
          }
        });
        break;
      }
      case 'text-pick': {
        textPreset().model = el.dataset.model;
        const box = v.root.querySelector('[data-field=text-model]');
        if (box) box.value = textPreset().model;
        for (const chip of v.root.querySelectorAll('[data-action=text-pick]')) chip.setAttribute('aria-pressed', String(chip === el));
        changed();
        break;
      }
      case 'gpt-models': {
        const saved = api.getState().draw, id = saved.connections.gpt.active, url = saved.gpt.url, proto = saved.gpt.protocol || 'auto';
        if (v.root.querySelector('[data-field=gpt-url]')?.value.trim() !== url || v.root.querySelector('[data-field=key]')?.value.trim()) {
          resetGptModels(); gptStatus = '地址或密钥还没保存：填完点一下别处就会保存，再点「读取」'; updateGptModels(); break;
        }
        const token = ++gptRequest;
        const current = () => !v.disposed && engine === 'gpt' && token === gptRequest && api.getState().draw.connections.gpt.active === id && api.getState().draw.gpt.url === url && (api.getState().draw.gpt.protocol || 'auto') === proto;
        gptList = []; gptStatus = '正在读取模型列表…'; updateGptModels();
        await v.busy(el, async () => {
          try {
            const result = await api.gptModels();
            if (!current()) return;
            gptList = result;
            gptStatus = gptList.length ? `读到 ${gptList.length} 个模型，点一个就能选上` : '连接成功，但没有列出模型，直接在「模型」里填就好';
            updateGptModels();
          } catch (error) { if (current()) { gptStatus = error.message; updateGptModels(); } }
        });
        break;
      }
      case 'gpt-pick': {
        api.saveDraw({gpt: {model: el.dataset.model}});
        render();
        ctx.notify('已选 ' + el.dataset.model);
        break;
      }
      case 'gpt-template': {
        const tpl = GPT_TEMPLATES.find(t => t.id === el.dataset.template);
        if (!tpl) break;
        const st = api.getState().draw, id = st.connections.gpt.active, curUrl = st.gpt.url || '';
        const nextUrl = tpl.id === 'relay-chat' ? (curUrl === GEMINI_BASE ? '' : curUrl) : tpl.url;
        api.saveImageConnection('gpt', {id, url: nextUrl, protocol: tpl.protocol});
        api.saveDraw({gpt: {model: tpl.model}});
        resetGptModels();
        render();
        if (tpl.id === 'relay-chat' && !nextUrl) v.root.querySelector('[data-field=gpt-url]')?.focus();
        ctx.notify(`已套用「${tpl.name}」`);
        break;
      }
      case 'text-models': {
        const status = () => v.root.querySelector('[data-text-status]');
        const typed = v.root.querySelector('[data-field=key]')?.value.trim();
        if (typed) api.setTextKey(textDraft.active, typed);
        await v.busy(el, async () => {
          try {
            const preset = textPreset();
            const fetched = await api.textModels(textDraft);
            const recent = getRecentModels(preset.url, 'chat');
            models = mergeModelCandidates(fetched, recent);
            const arkCat = getArkModelCatalog(preset.url, 'chat');
            const isCatalogFallback = Boolean(arkCat && fetched.length === mergeModelCandidates(arkCat.models, recent).length && arkCat.models.every(id => fetched.includes(id)));
            render();
            if (status()) status().textContent = isCatalogFallback
              ? arkCat.notice
              : models.length ? `连接成功，读到 ${models.length} 个模型，点一个就能选上` : '连接成功，但这个接口没有列出模型，直接填写模型名就好';
          } catch (error) { if (status()) status().textContent = error.message; }
        });
        break;
      }
      case 'save-connection': {
        // A key typed in the box is kept too: people expect the big button to save everything on the page.
        clearSaveMark();
        const keyInput = v.root.querySelector('[data-field=key]');
        const typed = keyInput?.value || '';
        const targetEngine = engine;
        let addedKey = false, duplicateKey = false;
        const addTypedKey = () => {
          if (!typed.trim()) return;
          try {
            api.addKeys(targetEngine, typed);
            addedKey = true;
            if (keyInput) keyInput.value = '';
          } catch (error) {
            if (isDuplicateKeyError(error)) {
              duplicateKey = true;
              if (keyInput) keyInput.value = '';
            } else {
              throw error;
            }
          }
        };
        if (targetEngine === 'custom') {
          api.saveConnection('custom', draft());
          addTypedKey();
          balances.delete(balanceKey('custom'));
          drafts.set('custom', structuredClone(api.getState().connections.custom));
        } else {
          addTypedKey();
          if (addedKey) balances.delete(targetEngine);
          api.saveConnection(targetEngine, draft());
        }
        const justAutoSaved = !addedKey && !duplicateKey && lastAutoSavedKey.engine === targetEngine && Date.now() - lastAutoSavedKey.at < 2000;
        if (justAutoSaved) lastAutoSavedKey = {engine: '', at: 0};
        dirty = false; render();
        // Saved: the tick in the button is drawn in, in the place the icon already held, so the words do not move.
        // A failure is left to the usual error note (act()'s catch), which is why nothing is marked before this line.
        const mark = v.root.querySelector('[data-action=save-connection] .save-mark');
        if (mark) { mark.classList.add('saved'); nudge(ctx.win, mark, [{transform: 'scale(.4)', opacity: 0}, {transform: 'scale(1.18)', opacity: 1, offset: .6}, {transform: 'none', opacity: 1}], {duration: 420, easing: 'bounce'}); }
        if (addedKey || justAutoSaved) {
          const ok = await confirmKeySaved(targetEngine, '密钥和引擎配置都已保存');
          if (ok && !v.disposed && engine === targetEngine) loadBalance(targetEngine, true);
        } else if (duplicateKey) {
          ctx.notify('引擎配置已保存（该密钥之前已保存）');
        } else {
          ctx.notify('引擎配置已保存');
        }
        break;
      }
      case 'refresh-subscription': await v.busy(el, () => loadSubscription(true)); break;
      case 'test-fish-relay': await v.busy(el, async () => { const {r, switched} = await detectFish(); if (switched) render(); ctx.dialog('测试连接', fishProbeReport(r, switched)); }); break;
      case 'test-relay': await v.busy(el, async () => {
        const result = await api.naiProbe();
        await loadSubscription(false);
        ctx.dialog('测试连接', probeReport(result));
      }); break;
      case 'refresh-balance': await v.busy(el, () => loadBalance(engine, true), {done: true}); break;
      case 'open-pronunciation': openPronunciationSheet(ctx, { onSaved: () => {
        const c = countActivePronunciation(api.getState().pronunciation);
        const note = v.root.querySelector('[data-pron-count]');
        if (note) note.textContent = c.total ? `已启用 ${c.active}/${c.total} 条` : '全引擎共用';
        const meta = v.root.querySelector('[data-pron-meta]');
        if (meta) meta.textContent = c.total ? `已启用 ${c.active}/${c.total} 条 · ${c.groups} 个分组 · 全引擎共用` : '分组开关、角色/语言限定、导入导出；全引擎共用';
      } }); break;
      case 'open-draw': ctx.open('draw'); break;
      case 'use-draw-engine': api.saveDraw({engine: el.dataset.engine}); render(); ctx.notify(`绘图改用 ${nameOf(el.dataset.engine)} 画`); break;
      case 'comfy-test': await v.busy(el, loadComfy); break;
      case 'use-key': {
        const index = Number(el.dataset.index), k = api.keyList(engine)[index];
        if (!k) break;
        const moved = el.closest('.key-row')?.dataset.flip, byKeyboard = !event?.detail;
        api.useKey(engine, index); balances.delete(engine); render(); loadBalance(engine, true);
        ctx.notify(`已改用${k.note ? `「${k.note}」（末尾 ${k.tail}）` : `末尾 ${k.tail} 的密钥`}${index > 0 ? '，它排到了第一个，以后打开也先用它' : ''}`);
        // The row that was tapped glides to the top (createView's FLIP moves it there, 「正在用」 and all), so with
        // several keys the eye can stay on the one that was just picked instead of losing it in the redraw. The lift
        // is a shadow layer of its own: the shadow never changes shape, only its opacity comes and goes.
        const current = v.root.querySelector('.key-row.current');
        const picked = moved && current?.dataset.flip === moved ? current : null;
        if (picked) {
          const veil = ctx.doc.createElement('i');
          veil.className = 'key-lift';
          veil.setAttribute('aria-hidden', 'true');
          picked.append(veil);
          picked.classList.add('lifting');
          const settle = () => { picked.classList.remove('lifting'); veil.remove(); };
          const lift = nudge(ctx.win, veil, [{opacity: 0}, {opacity: 1, offset: .22}, {opacity: 1, offset: .6}, {opacity: 0}], {duration: 520, easing: 'soft'});
          if (lift) lift.finished.then(settle, settle); else settle();
        }
        if (byKeyboard && current) { current.tabIndex = -1; current.focus(); }
        break;
      }
      case 'key-more': {
        const index = Number(el.dataset.index), k = api.keyList?.(engine)?.[index];
        if (!k) break;
        const picked = await menu(ctx, k.note ? `${k.note}（•••• ${k.tail}）` : `第 ${index + 1} 个密钥（•••• ${k.tail}）`, [
          {key: 'note', icon: 'edit', label: k.note ? '修改备注' : '添加备注', note: k.note ? `当前备注：${k.note}` : '记一下账号或中转来源'},
          {key: 'remove', icon: 'trash', label: '删除密钥', note: '从这个引擎里移除，其他密钥保留', danger: true},
        ]);
        if (picked === 'note') await act('note-key', el);
        if (picked === 'remove') await act('remove-key', el);
        break;
      }
      case 'note-key': {
        const rawIdx = Number(el.dataset.index);
        const selector = el.dataset.selector || (Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : -1);
        const row = typeof selector === 'number' && selector >= 0 ? api.keyList?.(engine)?.[selector] : null;
        const currentNote = row ? (row.note || '') : (api.keyNote?.(engine, selector) || '');
        const tail = row?.tail || (engine === 'llm' && typeof selector === 'string' ? api.textKeyHint?.(selector) : engine === 'embed' && typeof selector === 'string' ? api.embedKeyHint?.(selector) : api.keyHint?.(engine)) || '••••';
        const d = ctx.dialog('密钥备注', `${field(`末尾 •••• ${tail} 的备注`, input('key-note', currentNote, 'text', 'maxlength="40" autocomplete="off" placeholder="例如：主号、小号、某中转站（留空清除）"'))}
          <div class="actions">${btn('save-key-note', '保存备注', 'primary')}</div>`);
        const save = () => {
          const val = d.body.querySelector('[data-field="key-note"]')?.value || '';
          try {
            const savedNote = api.setKeyNote(engine, val, selector);
            d.close();
            render();
            ctx.notify(savedNote ? `已备注为「${savedNote}」` : '已清除密钥备注');
          } catch (error) { ctx.notify(error.message, {error: true}); }
        };
        d.body.addEventListener('click', ev => { if (ev.target.closest('[data-action="save-key-note"]')) { ev.preventDefault(); save(); } });
        d.body.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.matches('[data-field="key-note"]')) { ev.preventDefault(); save(); } });
        d.body.querySelector('[data-field="key-note"]')?.focus();
        break;
      }
      case 'remove-key': {
        const index = Number(el.dataset.index), k = api.keyList(engine)[index];
        if (!k || !await ctx.confirm('删除这个密钥？', `第 ${index + 1} 个${k.note ? `「${k.note}」` : ''}（末尾 ${k.tail}）会被删掉，其他的保留。`)) break;
        api.removeKey(engine, index); balances.delete(engine); render(); ctx.notify('已删除'); loadBalance(engine, true);
        break;
      }
      case 'clear-key': if (engine === 'embed') { if (await ctx.confirm('清除这套向量接口的密钥？', '其他向量接口的密钥不受影响。')) { api.clearEmbedKey(embedDraft.active); render(); } break; }
        if (engine === 'llm') { if (await ctx.confirm('清除这套接口的密钥？', '其他接口预设的密钥不受影响。')) { api.clearTextKey(textDraft.active); render(); } break; }
        if (engine === 'custom') { if (await ctx.confirm('清除这套接口的密钥？', '其他几套的密钥保留。')) { api.clearKey('custom'); balances.delete(balanceKey('custom')); if (drafts.has('custom')) drafts.get('custom').params.keyOrigin = ''; render(); } break; }
        if (engine === 'nai' || engine === 'gpt') { if (await ctx.confirm('清除这组连接的密钥？', '其他连接的密钥保留，这组之后需要重新填写。')) { api.clearKey(engine); imageSaved(); } break; }
        if (await ctx.confirm(['nai', 'gpt'].includes(engine) ? '清除密钥？' : '清除全部密钥？', '之后使用这个引擎需要重新填写。')) { api.clearKey(engine); if (engine === 'nai') subscription = null; balances.delete(engine); render(); } break;
      case 'song-pick': api.saveMusic({sing: {replicateModel: el.dataset.model}}); render(); break;
      case 'reveal-key': {
        const field = v.root.querySelector('[data-field=key]');
        const visible = field.classList.toggle('secret-visible');
        el.setAttribute('aria-label', visible ? '隐藏密钥' : '显示密钥');
        el.setAttribute('aria-pressed', String(visible));
        break;
      }
      case 'voice-folder-pick': {
        const root = v.root.querySelector('[data-field="voice-folder"]')?.value.trim() || '';
        if (!/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(root)) { ctx.notify('先填这个文件夹在电脑上的位置，比如 E:\\GPT-SoVITS\\MyCharacters', {error: true}); break; }
        try { ctx.win.localStorage.setItem(FOLDER_KEY, root); } catch { /* typed again next time */ }
        v.root.querySelector('[data-voice-folder]')?.click();
        break;
      }
      case 'custom-models':
      case 'custom-voices': {
        const c=draft(), set=api.customSetList().find(p=>p.current)?.id;
        const current=()=>!v.disposed && engine==='custom' && draft()===c && api.customSetList().find(p=>p.current)?.id===set;
        const models=el.dataset.action==='custom-models';
        openCustomCatalog(ctx,c,models?'model':'voice',current,models?id=>{c.params.cloudModel=id;changed();render();}:null,c.params.cloudModel,false,{allowAuto:models&&allowsAutoModel(c.params),autoValue:''});
        break;
      }
      case 'custom-export-preset': openCustomPresetExport(); break;
      case 'custom-import-preset': openCustomPresetImport(); break;
      case 'custom-authorize-origin': {
        const c = draft(), auth = checkCustomKeyAuthorization(c.params, c.params.url, api.keyStatus('custom'));
        if (auth.ok) break;
        if (!await ctx.confirm('确认授权新域名使用当前密钥？', `原授权域名：${auth.bound}\n新接口域名：${auth.current}\n\n仅在确认新地址是你信任的服务或自建中转时再继续；否则请点「取消」并清除旧密钥。`)) break;
        if (dirty) { api.saveConnection('custom', c); dirty = false; }
        const res = api.authorizeCustomKeyOrigin();
        draft().params.keyOrigin = res.keyOrigin;
        balances.delete(balanceKey('custom'));
        render();
        ctx.notify(`已授权 ${res.keyOrigin} 使用当前密钥`);
        if (customHasBalance(draft()?.params)) loadBalance('custom', true);
        break;
      }
      case 'custom-emotion-fill': {
        const mode = el.dataset.mode || '';
        if (!Object.prototype.hasOwnProperty.call(CUSTOM_EMOTION_RULE_PRESETS, mode)) break;
        const nextText = CUSTOM_EMOTION_RULE_PRESETS[mode];
        draft().params.emotionRule = nextText;
        const area = v.root.querySelector('textarea[data-param="emotionRule"]');
        if (area) area.value = nextText;
        const badge = v.root.querySelector('[data-custom-emotion-summary]');
        if (badge) badge.textContent = nextText.trim() ? '已自定义' : '跟随默认';
        changed();
        ctx.notify(mode === 'clear' ? '已恢复默认规则（记得点下方保存配置）' : '已填入情绪提示词模板（可自由修改，记得点下方保存配置）');
        break;
      }
      case 'custom-controls-reset': {
        draft().params.controlValues = '';
        changed();
        render();
        ctx.notify('已恢复预设默认值（记得点下方保存配置）');
        break;
      }
      case 'custom-restore-preset': {
        ++detectionEpoch;
        const t = CUSTOM_TEMPLATES.find(x => x.id === el.dataset.template);
        if (!t || !t.fill) break;
        const base = t.fixed || t.origin || '';
        if (!base) break;
        customNote = t.note; customFound = null; customAddress = base;
        const applied = keepCustom(t.fill(base), t.voices || []);
        render();
        ctx.notify(applied?.originChanged ? `已恢复「${t.name}」官方预设；因域名变化，发送旧密钥前需确认授权` : `已恢复「${t.name}」官方预设，密钥和角色绑定已保留`);
        break;
      }
      case 'custom-detect': await v.busy(el, async () => { el.textContent = '正在看…'; try { await customDetect(v.root.querySelector('[data-field=custom-base]')?.value); } finally { el.textContent = '自动识别'; } }); break;
      case 'custom-try': customAddress = el.dataset.address; await v.busy(el, () => customDetect(el.dataset.address)); break;
      case 'custom-service': {
        ++detectionEpoch;
        const t = CUSTOM_TEMPLATES.find(x => x.id === el.dataset.template);
        if (!t) break;
        const typed = cleanAddress(v.root.querySelector('[data-field=custom-base]')?.value);
        // An address of its own stays, a default fills in; one that has a fixed address does not care.
        const known=typed.base && officialSpeechService(typed.base);
        const base = t.fixed || (known && t.origin ? t.origin : typed.base) || t.origin || (t.port ? `http://127.0.0.1:${t.port}` : '');
        customNote = t.note; customFound = null; customAddress = base || null;
        if (t.detect) { await v.busy(el, () => customDetect(base)); if (customFound) { customNote = t.note; render(); } break; }
        if (!base) { render(); ctx.notify('先填服务的地址，比如 ' + t.example, {error: true}); break; }
        const applied = keepCustom(t.fill(base), t.voices || []);
        render();
        ctx.notify(applied?.originChanged ? '接口已更新；因域名变化，发送旧密钥前需确认授权' : '接口填好了');
        if (!applied?.originChanged) {
          await findVoices();
          if (customHasBalance(draft()?.params)) loadBalance('custom', false);
        }
        break;
      }
      case 'custom-test': {
        const out = () => v.root.querySelector('[data-custom-test]');
        await v.busy(el, async () => {
          if (out()) out().textContent = '正在请求……';
          try {
            const r = await api.customTest(draft());
            if (out()) out().textContent = `✓ 接口通了，${r.voice ? `用音色「${r.voice}」` : ''}念了一句（${Math.round(r.bytes / 1024)} KB）。记得保存配置。`;
          } catch (error) {
            // Could not be asked: why, from the service itself.
            const lost = /连不上|无法连接/.test(error.message) && draft().params.url ? await api.customReach(draft().params.url, draft().params.headers).catch(() => null) : null;
            if (lost && !lost.ok && lost.base) { customFound = lost; render(); if (out()) out().textContent = ''; return; }
            const hint = customHint(error.message);
            if (out()) out().textContent = '✗ ' + error.message + (hint ? '\n' + hint : '');
          }
        });
        break;
      }
      case 'read-voices': {
        const current = engine;
        await v.busy(el, async () => {
          try { const r = await api.voices(current, draft()); if (current === engine) ctx.notify(`✓ 连上了：${r.note} · ${r.voices.length} 个`); }
          catch (error) { if (current === engine) ctx.notify('✗ ' + error.message, {error: true}); }
        });
        break;
      }
      case 'add-row': {
        if (engine === 'custom' && el.dataset.paramKey === 'voices') { openCustomVoiceEditor(''); break; }
        const f = api.engineSchema(engine, draft()).groups.flatMap(g => g.fields).find(x => x.key === el.dataset.paramKey);
        if (draft().params[f.key].length < f.max) draft().params[f.key].push(Object.fromEntries(f.columns.map(c => [c.key, c.value ?? (c.type === 'boolean' ? false : c.type === 'number' ? c.min ?? 0 : '')])));
        changed();
        render();
        break;
      }
      case 'remove-row': draft().params[el.dataset.paramKey].splice(Number(el.dataset.index), 1); changed(); render(); break;
      case 'request-preview': {
        const state = api.getState(), r = state.routes.find(r => r.engine === engine) || {name: '预览角色', voice: 'voice-id', engine, language: state.general.defaultLanguage};
        const request = api.previewRequest(engine, draft(), {...r, model: ''}, {role: r.name, emotion: 'calm', text: '雨还没停，再坐一会儿吧。', translation: '雨还没停，再坐一会儿吧。'});
        ctx.dialog('请求预览', `<pre class="code-preview">${esc(JSON.stringify(request, null, 2))}</pre>`);
        break;
      }
      case 'references': await manageReferences(); break;
    }
  }

  async function manageReferences() {
    const d = ctx.dialog('参考音频', '<p class="hint">正在读取…</p>');
    const refresh = async () => {
      const rows = await api.listReferences();
      if (!d.live) return;
      d.body.innerHTML = rows.length
        ? '<div class="group">' + rows.map(r => `<div class="list-row"><span><strong>${esc(r.name)}</strong><small>${Math.round(r.size / 1024)} KB</small></span><button class="text-button" data-delete-reference="${esc(r.id)}">删除</button></div>`).join('') + '</div>'
        : '<p class="hint">还没有保存参考音频。</p>';
    };
    d.body.addEventListener('click', async e => {
      const el = e.target.closest('[data-delete-reference]');
      if (!el || el.disabled) return;
      el.disabled = true;
      try {
        if (!await ctx.confirm('删除这段参考音频？', '录音会从这台设备删除，使用它的引擎设置也会移除这段引用。', {over: true}) || !d.live) return;
        await api.deleteReference(el.dataset.deleteReference);
        for (const c of drafts.values()) if (c.params.references) c.params.references = c.params.references.filter(r => r.audio !== el.dataset.deleteReference);
        await refresh();
      } catch (error) { ctx.notify(error.message); }
      finally { if (el.isConnected) el.disabled = false; }
    });
    await refresh();
  }

  const baseDispose = v.dispose;
  v.dispose = () => { customVoiceSwipe?.dispose(); customVoiceSwipe = null; baseDispose(); };
  render();
  // If cold launch hit a transient WebView IndexedDB lock (e.g. TauriTavern right after force-kill), try recovering once when Engines opens.
  if (api.keyStoreStatus?.().fallback && api.keyStoreStatus?.().canRetry && typeof api.recoverKeyStore === 'function') {
    api.recoverKeyStore().then(res => {
      if (v.disposed || !res?.recovered) return;
      for (const id of PRICED) balances.delete(id);
      if (api.keyStatus('nai')) loadSubscription(true);
      render();
      if (res.count) ctx.notify(`已从密钥库重新读取 ${res.count} 个引擎密钥`);
    }).catch(() => {});
  }
  v.onBalance = event => {
    if (!event?.stale) return;
    if (!event.engine) {
      for (const id of PRICED) balances.delete(id);
      for (const k of [...balances.keys()]) if (k.startsWith('custom:')) balances.delete(k);
      clearFishCredits();
      if (engine === 'custom') loadBalance('custom', true);
      else if (engine && PRICED.includes(engine)) loadBalance(engine, true);
      else if (engine === null) {
        for (const id of PRICED) if (api.keyStatus(id) || (id === 'fish' && api.fishSubscriptionStatus?.().connected)) loadBalance(id, true);
      }
      return;
    }
    if (event.engine === 'custom') {
      const key = `custom:${event.setId || customSetId()}`;
      if (engine === 'custom' && (!event.setId || event.setId === customSetId())) loadBalance('custom', true);
      else balances.delete(key);
      return;
    }
    if (!PRICED.includes(event.engine)) return;
    if (engine === event.engine || (engine === null && (balances.has(event.engine) || event.engine === 'fish' && api.fishSubscriptionStatus?.().connected))) loadBalance(event.engine, true);
    else { balances.delete(event.engine); if (event.engine === 'fish') clearFishCredits(); }
  };
  return v;
}
