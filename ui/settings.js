import {storyDrawSource} from '../core/draw.js';
import {REFERENCE_ANLAS} from '../core/novelai.js';
import {KEY_ENGINES} from '../core/keys.js';
import {storyLinkSheet as openStoryPhone, storyLinkNote} from './story-phone.js';
import {openCompanionSheet, companionNote} from './companion-settings.js';
import {createView, esc, btn, field, input, select, textArea, toggle, heading, size, languageField, typedLanguages, groupTitle, help, copyText, markActionDone, bindCombos, captureScroll, restoreScroll} from './common.js';
import {buildReport} from '../core/diagnostics.js';
import {saveFile, zipFiles} from '../download.js';
import {browserSpeech, cleanSkip, cleanBody, NARRATION_RATES, NARRATOR} from '../core/narration.js';
import {icon, GLYPH_NAMES} from './icons.js';
import {APPS} from './apps.js';
import {wallpapers, skins, customWallpaper} from './wallpapers.js';
import {glyph} from './icons.js';
import {cleanTheme, deriveTheme, wheelHue, THEME_PRESETS} from '../core/theme-colors.js';
import {themeEditor} from './theme-editor.js';
import {photoCleanup} from './photo-cleanup.js';
import {menu} from './common.js';
import {lockSliders} from './slider-lock.js';
import {openContextXrayDialog} from './context-xray.js';

const MARKS = {ok: '✓', warn: '!', error: '✕', info: '·'};
// the 大游戏 whose saves a backup can hold, by the game's id
const GAME_NAMES = {antarctic: '南极结界'};
const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/avif,image/gif';

export function settingsApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'settings');
  let companionHealthSnap = null;
  api.companionHealth?.().then(h => {
    companionHealthSnap = h;
    const el = !v.disposed ? v.root.querySelector('[data-companion-note]') : null;
    if (el) el.textContent = companionNote(api.getState(), h);
  }).catch(() => {});
  const narrationNote = s => !s.narration.enabled ? '关 · 只读台词' : s.narration.voice === 'role' ? '开 · 旁白用「旁白」角色的配音' : '开 · 旁白用系统朗读';
  const voiceNote = s => s.general.voiceEnabled === false ? '关' : s.general.voiceMode === 'manual' ? '开 · 手动给楼层配音' : s.general.voiceMode === 'separate' ? '开 · 回复后单独配音' : '开 · 正文里顺手写';
  const drawNote = s => !s.draw.enabled ? '关' : s.draw.mode === 'manual' ? '开 · 手动给楼层配图' : s.draw.auto ? '开 · 新回复自动画' : '开 · 点了才画';
  /** The page again after a sheet closes. When the phone itself goes, its sheets close before its apps stop: then a
   *  failed read is nobody's business; otherwise it is said. */
  const afterSheet = () => render().catch(error => { if (!v.disposed) ctx.notify(error.message, {error: true}); });
  /** A sheet's language box opens its list like the page's does, until the sheet closes. */
  const sheetCombos = d => { const stop = new ctx.win.AbortController(); bindCombos(d.body, stop.signal); d.onClose(() => stop.abort()); };
  /** A sheet's buttons: what they do, and an error said in a toast. */
  const sheetClicks = (d, run) => d.body.addEventListener('click', async e => {
    const el = e.target.closest('[data-action]');
    if (!el || !d.body.contains(el)) return;
    try { await run(el.dataset.action, el); } catch (error) { ctx.notify(error.message, {error: true}); }
  });
  /**
   * 整篇朗读: 播放全部 reads the story between the lines too, in the 旁白's voice — the system's (free, not kept) or the
   * 旁白 role's in the 角色 App (an engine's: costs its characters, kept). Tags listed are read past, lines in them too.
   */
  /**
   * 正文联动手机: what happens on the phone in the story (messages, photos, money, presents, songs, calls, 朋友圈, group
   * messages) really arrives on the phone. Written by the story model at the end of its reply, or — with 回复后单独配音
   * or 配图 — in that request. Besides, every so many replies someone may text first (a request of its own).
   */
  function storyPhoneSheet() { openStoryPhone(ctx, {onClose: afterSheet}); }
  /**
   * 正文语音: every switch of how the story is voiced, in one sheet (0.9.31: 自动挑音色 came from the 角色 App and
   * 去掉旧配音标签 from 更多). 去掉旧配音标签 stays with the voice off, as old replies still carry their tags.
   */
  const requireTagField = g => field('完成后才触发的标签', input('separateRequireTag', g?.separateRequireTag || '', 'text', 'maxlength="200" placeholder="例如：</content>、</status>"'), '留空不限制。流式输出中途截断时可填回复结尾才会出现的闭合标签或标记（多个用逗号隔开），检测到才自动调用单独配音、配图及随附音效/BGM；若只填 <content> 也会自动检测闭合标签 </content>。正文语音与正文出图共用此项，点楼层手动操作不受限制。');
  function voiceSheet() {
    const d = ctx.dialog('正文语音', '');
    sheetCombos(d);
    const paint = () => {
      if (!d.live) return;
      const saved = captureScroll(d.body);
      const s = api.getState(), g = s.general, on = g.voiceEnabled !== false;
      d.body.innerHTML = `<div class="group pad">${toggle('voiceEnabled', '正文语音', on, '关掉后，聊天请求里不再加入语音规则，模型只写普通对白；正文里已有的语音标签只显示中文译文，不显示声波；手机聊天里的联系人也只发文字。打开后恢复。')}
        ${on ? `${languageField('defaultLanguage', g.defaultLanguage, false, typedLanguages(s))}
          <div class="field"><span>配音方式${help('正文里顺手写：把配音规则加进正文请求，模型写故事时顺手把台词写成配音格式。只要一次请求，但规则较长，有时会影响正文，或者和破限、文风预设打架、漏写格式。\n\n回复后单独配音：正文模型只管写故事，不带任何配音规则；回复写完后，插件用同一个模型再单独请求一次，把正文里的台词配上音（声波稍等一会儿才出来）。格式更稳，不挤占正文，每条回复多一次请求。\n\n正文出图也选了「回复后单独配图」，或音乐/音效选了「随回复后单独请求一起出」的话，都会合并进同一次请求，不会多发。\n\n手动给楼层配音：选好要保留的回复后，在该楼层的小手机工具里点「整楼生成语音」。')}</span><div class="segmented voice-modes">${[['inline', '正文里顺手写'], ['separate', '回复后单独配音'], ['manual', '手动给楼层配音']].map(([k, l]) => `<button type="button" data-action="voice-mode" data-value="${k}" aria-pressed="${(g.voiceMode || 'inline') === k}">${l}</button>`).join('')}</div>${g.voiceMode === 'manual' ? '<small class="hint">选好回复后，点该楼层的小手机工具 → 整楼生成语音。刷回复时不会调用配音。</small>' : ''}${g.voiceMode === 'separate' && api.planLatestVoice ? `<div class="actions" style="margin:6px 0 0">${btn('voice-latest', icon('wave') + '给最新回复配音', 'text-button')}</div>` : ''}</div>
          ${g.voiceMode === 'separate' ? requireTagField(g) : ''}
          ${toggle('manualVoiceBundleAudio', '手动配音时一并标注 BGM 与音效', g.manualVoiceBundleAudio === true, '打开后，点楼层小手机工具里的「给这层楼配音」或「整楼生成语音」（未配音楼层）时，只要背景音乐或正文音效处于开启状态且该楼尚未标过，就会把它们和台词配音合并进同一次请求里一起标出，不多调一次模型。')}
          ${toggle('pregenerate', '提前生成语音', g.pregenerate === true, g.voiceMode === 'manual' ? '手动模式可用楼层工具的「整楼生成语音」生成并缓存本楼语音。' : '打开后，每条新回复写完，插件就在后台按顺序把里面的台词都生成好、存进缓存，不会自己播放；点声波时直接就能听，不用再等。\n\n会多花语音额度：没去听的回复、重 roll 掉的那一版也会生成。要开着「存储空间」里的「保存语音缓存」。\n\n不开也没关系：点「整条播放」时，播这一句的同时就在做下一句，句子之间不用等。')}
          ${toggle('autoVoice', '自动挑音色', g.autoVoice === true, '大世界卡里角色多，可以打开这个：新角色第一次说话时，文字模型按 TA 在正文里的样子（角色卡、说过的话、剧情里的描写）挑一个音色填上，标「自动挑的」，不满意在角色 App 里换或重新挑。\n\n先从角色 App 的「音色收藏夹」里挑（标好男女、年龄的更容易挑中）；收藏夹里没有对得上的，再去引擎的音色库里搜（Fish 用公开音色库，MiniMax 用系统音色，ElevenLabs 用你账号里的音色）。挑一次会调用一两次文字模型。')}` : ''}</div>
        <div class="group pad">${toggle('stripVoice', '发给模型时去掉旧配音标签', g.stripVoice !== false, '不改变酒馆里的正文显示；只是之后每次请求模型时，旧回复里的每句台词只留中文译文，标签和原文不发，省上下文，也不用自己写正则。旧回复全部去掉：留着的那条会被模型当成模板照着学，情绪和句式越写越固定；格式靠每次注入的语音规则就够了。出图块在「正文出图」里另有同样的开关。')}
          ${on && g.voiceMode !== 'manual' && g.stripVoice !== false ? toggle('voiceExample', '保留最近一条做示范', g.voiceExample === true, '最新一条带台词的回复不去掉，原样发给模型当格式示范。模型老是忘了写配音标签时再打开；打开后它容易照着这条学，越写越像。') : ''}</div>`;
      restoreScroll(d.body, saved);
    };
    paint();
    d.onClose(afterSheet);
    d.body.addEventListener('change', e => {
      const el = e.target, key = el.dataset.field;
      if (!['voiceEnabled', 'defaultLanguage', 'separateRequireTag', 'manualVoiceBundleAudio', 'pregenerate', 'autoVoice', 'stripVoice', 'voiceExample'].includes(key)) return;
      try {
        // The text/language inputs keep focus & caret where they are: no repaint.
        if (key === 'defaultLanguage' || key === 'separateRequireTag') { api.updateGeneral({[key]: el.value}); return; }
        api.updateGeneral({[key]: el.checked});
        if (key === 'autoVoice') ctx.notify(el.checked ? '新角色第一次说话时会自动挑音色' : '已关闭自动挑音色');
      } catch (error) { ctx.notify(error.message, {error: true}); }
      paint();
    });
    sheetClicks(d, async (action, el) => {
      if (action === 'voice-mode') { api.updateGeneral({voiceMode: el.dataset.value}); paint(); ctx.notify(el.dataset.value === 'manual' ? '已切换为手动给楼层配音' : el.dataset.value === 'separate' ? '以后回复写完再单独配音' : '以后模型写正文时顺手写配音'); }
      if (action === 'voice-latest') await v.busy(el, async () => { const n = await api.planLatestVoice(); ctx.notify(n ? `配好了 ${n} 句台词` : '这条回复里没有找到台词'); });
    });
  }
  /**
   * 正文出图: every switch of how story replies get pictures, in one sheet (0.9.31: 自动出图, 默认收起 and 去掉旧出图块
   * came from the 绘图 App, which keeps only its engines, 画风 and drawing). 默认收起 and 去掉旧出图块 stay with it off:
   * the pictures already in the chat keep using them.
   */
  function drawSheet() {
    const d = ctx.dialog('正文出图', '');
    const paint = () => {
      if (!d.live) return;
      const saved = captureScroll(d.body);
      const st = api.getState(), w = st.draw, g = st.general, on = !!w.enabled, rules = w.presets.find(p => p.id === w.activePreset) || w.presets[0];
      d.body.innerHTML = `<div class="group pad">${toggle('drawEnabled', '正文出图', on, '开启后，按所选方式给正文配图。手动模式在点楼层工具后使用当前配图预设。用哪个引擎、什么画风在绘图 App 里选；免费档守卫在绘图 App 的「参数」里。')}
        ${on ? `<div class="field"><span>配图方式${help('单独配图：正文模型只管写故事；回复写完后，插件用同一个模型再单独请求一次，读这条回复、挑画面、写出图块，再把图插到对应的段落后面。出图规则不会挤占正文，张数和格式更稳，每条回复多一次请求。正文语音也选了「回复后单独配音」的话，配音和配图合成一次请求。\n\n正文里顺手写：把出图规则加进正文请求，模型写故事时顺手写出图块。只要一次请求，但规则较长，偶尔会影响正文或漏写。\n\n手动给楼层配图：选好要保留的回复后，点楼层的小手机工具 → 给这层楼配图，按当前规则挑画面并生成。')}</span><div class="segmented voice-modes">${[['inline', '正文里顺手写'], ['separate', '回复后单独配图'], ['manual', '手动给楼层配图']].map(([k, l]) => `<button type="button" data-action="draw-mode" data-value="${k}" aria-pressed="${w.mode === k}">${l}</button>`).join('')}</div>${w.mode === 'manual' ? '<small class="hint">选好回复后，点该楼层的小手机工具 → 给这层楼配图。生成或重刷回复时不会自动配图。</small>' : ''}${api.planLatestPictures ? `<div class="actions" style="margin:6px 0 0">${btn('draw-latest', icon('image') + '给最新回复配图', 'text-button')}</div>` : ''}</div>
          ${w.mode === 'separate' ? requireTagField(g) : ''}
          ${w.mode !== 'manual' ? toggle('drawAuto', '新回复自动出图', w.auto, '正文写好后开始生成配图。可能扣点的图片按下方的授权设置处理。') : ''}
          ${w.engine === 'nai' ? toggle('storyNaiRef', '使用 NovelAI 角色参考图', w.storyNaiRef, `从角色 App 取出镜角色的参考图，每张配图最多带一张，额外 ${REFERENCE_ANLAS} Anlas（V3 模型不支持会自动跳过）。自动生成沿用当前连接的扣点授权，手动生成会先提示确认。`) : ''}
          ${w.mode !== 'manual' && w.auto && storyDrawSource(w) ? toggle('storyPaid', '允许自动扣点出图', w.storyPaidSource === storyDrawSource(w), '仅限当前绘图连接的正文配图，包括中转无法确认免费额度的图片。每张图都可能计费。') : ''}
          <button class="list-row" data-action="draw-rules"><span><strong>编辑出图规则</strong><small>每条回复出 ${rules?.count ?? 1} 张图</small></span>${icon('next')}</button>` : ''}</div>
        <div class="group pad">${toggle('selectionDraw', '划选文字生图', w.selectionDraw !== false, '在酒馆正文和书架的文字选择菜单中显示生图入口。')}
          ${toggle('drawCompatGallery', '美化兼容（插图放楼层底部）', !!w.compatGallery, '打开后，小手机不再往正文 HTML 里插入图片占位，而是把插图统一显示在每层楼的正文下方。搭配复杂前端美化预设或鸡尾酒等优化插件出现渲染异常时，打开此项即可兼容。')}
          ${toggle('drawFold', '正文图片默认收起', w.fold, '收起后正文里只留一个小缩略图，点开再看，手机上不占地方。每张图也可以单独收起或展开。')}
          ${toggle('drawStrip', '发给模型时去掉旧出图块', w.strip, '出图块留在聊天记录里（图片靠它显示），但之后每次请求模型时会把它们去掉，省下上下文。正文出图关着时只去掉小手机自己已画过的出图块，不碰其他生图插件的标签。')}</div>`;
      restoreScroll(d.body, saved);
    };
    paint();
    d.onClose(afterSheet);
    const KEYS = {storyNaiRef:'storyNaiRef', selectionDraw:'selectionDraw', drawCompatGallery: 'compatGallery', drawEnabled: 'enabled', drawAuto: 'auto', drawFold: 'fold', drawStrip: 'strip'};
    d.body.addEventListener('change', async e => {
      if (e.target.dataset.field === 'separateRequireTag') {
        try { api.updateGeneral({separateRequireTag: e.target.value}); } catch (error) { ctx.notify(error.message, {error: true}); }
        return;
      }
      if (e.target.dataset.field === 'storyPaid') {
        const source = storyDrawSource(api.getState().draw), box = e.target, enable = box.checked;
        box.disabled = true;
        try {
          if (enable && !await ctx.confirm('允许正文配图自动扣点？','每张正文配图都可能按当前服务的价格扣点。中转无法确认额度时也会生成。',{over:true})) return;
          if (d.live && source === storyDrawSource(api.getState().draw)) api.saveDraw({storyPaidSource:enable ? source : ''});
        } catch (error) { ctx.notify(error.message, {error:true}); }
        finally { paint(); }
        return;
      }
      const key = KEYS[e.target.dataset.field];
      if (!key) return;
      try { api.saveDraw({[key]: e.target.checked}); } catch (error) { ctx.notify(error.message, {error: true}); }
      paint();
    });
    sheetClicks(d, async (action, el) => {
      if (action === 'draw-mode') { api.saveDraw({mode: el.dataset.value}); paint(); ctx.notify(el.dataset.value === 'manual' ? '已切换为手动给楼层配图' : el.dataset.value === 'separate' ? '以后回复写完再单独配图' : '以后模型写正文时顺手写出图块'); }
      if (action === 'draw-latest') await v.busy(el, () => api.planLatestPictures());
      // To the rules in 预设 (opening an app closes the sheet).
      if (action === 'draw-rules') { ctx.open('presets'); ctx.showPresetKind?.('draw'); }
    });
  }
  function narrationSheet() {
    const speech = browserSpeech(ctx.win);
    const d = ctx.dialog('整篇朗读', '');
    const paint = () => {
      if (!d.live) return;
      const saved = captureScroll(d.body);
      const st = api.getState(), n = st.narration, role = st.routes.find(r => r.name === NARRATOR), voices = speech?.voices() || [];
      const chinese = voices.filter(x => /^(zh|cmn)/i.test(x.lang)), others = voices.filter(x => !/^(zh|cmn)/i.test(x.lang));
      d.body.innerHTML = `<div class="group pad">${toggle('nar-enabled', '整篇朗读', n.enabled, '点「整条」或「播放全部」时，台词之间的叙述也读出来：叙述用旁白的声音，台词还是各个角色的声音。单独点一句台词时只读那一句。\n\n叙述就是回复里台词以外的文字，不用再请求模型，不花模型的 token。')}
        <div class="field"><span>旁白的声音${help('系统朗读：用手机或电脑自带的声音，免费，不花配音额度；声音好不好听看设备（Edge、苹果设备上比较自然）。直接读出来，不能缓存，也不能下载。\n\n配音引擎：在角色 App 里给一个叫「旁白」的角色选音色，和别的角色一样用 Fish 等引擎生成，按字数花配音额度（叙述往往比台词长好几倍）；生成过的会缓存，可以下载。')}</span>
          <div class="segmented" style="margin:0">${[['system', '系统朗读'], ['role', '配音引擎']].map(([k, l]) => `<button type="button" data-nar-voice="${k}" aria-pressed="${n.voice === k}">${l}</button>`).join('')}</div></div>
        ${n.voice === 'system' ? (speech ? `${field('声音', select('nar-system', n.systemVoice, [['', '自动（中文的第一个）'], ...chinese.map(x => [x.id, x.name]), ...others.map(x => [x.id, `${x.name}（${x.lang}）`])]))}
          ${field('语速', select('nar-rate', n.rate, NARRATION_RATES.map(r => [r, r === 1 ? '正常' : r + ' 倍'])))}
          <div class="actions">${btn('nar-try', icon('play', true) + '试听', 'secondary')}</div>` : '<p class="hint">这个浏览器不能系统朗读，换成「配音引擎」，或者换个浏览器。</p>')
        : `<p class="hint">${role?.voice ? `用角色 App 里「旁白」的音色。` : '还没有「旁白」这个角色的音色：选好之前，叙述会跳过，只读台词。'}</p><div class="actions">${btn('nar-role', icon('wave') + (role ? '设置旁白的音色' : '新建「旁白」角色'), 'secondary')}</div>`}
        ${field('正文标签', input('nar-body', (n.body || []).join('、'), 'text', 'placeholder="content、正文"'), '回复用这些标签包着正文时（比如预设要求把正文写在 <content>…</content> 里），只读标签里面的，前后的状态栏、摘要、小剧场都不读。写标签名，用顿号或逗号隔开；回复里没有这些标签时照常读整条。清空就总是读整条。和视觉小说、单独配音、单独配图及小手机读取的剧情共用，不受整篇朗读开关影响。')}
        ${field('排除的内容', textArea('nar-skip', n.skip.join('、'), 'rows="3" placeholder="小剧场、状态栏"'), '写标签名，用顿号或逗号隔开：写「小剧场」，就会跳过 <小剧场>…</小剧场> 里的全部内容（里面的台词也不读）。代码块、注释、思考，以及小手机自己的出图、音效、音乐、手机消息标签，总是跳过。')}</div>`;
      restoreScroll(d.body, saved);
    };
    paint();
    // System voices can arrive a moment later.
    const later = () => paint();
    ctx.win.speechSynthesis?.addEventListener?.('voiceschanged', later);
    d.onClose(() => { ctx.win.speechSynthesis?.removeEventListener?.('voiceschanged', later); afterSheet(); });
    const save = patch => { try { api.saveNarration(patch); } catch (error) { ctx.notify(error.message, {error: true}); } paint(); };
    d.body.addEventListener('change', e => {
      const el = e.target;
      if (el.dataset.field === 'nar-enabled') { save({enabled: el.checked}); ctx.notify(el.checked ? '播放全部时会连叙述一起读' : '播放全部时只读台词'); }
      if (el.dataset.field === 'nar-system') save({systemVoice: el.value});
      if (el.dataset.field === 'nar-rate') save({rate: Number(el.value)});
      if (el.dataset.field === 'nar-skip') save({skip: cleanSkip(el.value)});
      if (el.dataset.field === 'nar-body') save({body: cleanBody(el.value)});
    });
    d.body.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.narVoice) save({voice: b.dataset.narVoice});
      if (b.dataset.action === 'nar-try') { const n = api.getState().narration; speech?.speak('夜色渐深，街灯一盏一盏亮了起来。', {voice: n.systemVoice, rate: n.rate}).catch(error => { if (error.name !== 'AbortError') ctx.notify(error.message, {error: true}); }); }
      if (b.dataset.action === 'nar-role') { d.close(); ctx.openPendingRole(NARRATOR); }
    });
  }
  let appearance = null, check = null, backup = null, restore = null, storage = false, epoch = 0, subPage = null;
  v.pagePath = () => {
    if (subPage?.pagePath) return subPage.pagePath();
    const page = subPage || (appearance ? 'appearance' : check ? 'check' : backup ? 'backup' : restore ? 'restore' : storage ? 'storage' : null);
    return page ? [page] : [];
  };
  const themes = themeEditor({ctx, v});
  let looks = null, guide = null;
  const glyphName = key => APPS[key]?.name || GLYPH_NAMES[key] || key;

  function checkActionFor(item) {
    if (!item || item.level === 'ok' || item.level === 'info') return '';
    const text = `${item.label || ''} ${item.detail || ''}`;
    if (/密钥|引擎|连接|接口|中转|ComfyUI|NovelAI|Fish|MiniMax|ElevenLabs|API/i.test(text)) {
      return `<div class="actions" style="margin:6px 0 0;justify-content:flex-start">${btn('check-go', '去引擎检查', 'chip-button set-check-fix', 'data-target="engines"')}</div>`;
    }
    if (/音色|角色/.test(text)) {
      return `<div class="actions" style="margin:6px 0 0;justify-content:flex-start">${btn('check-go', '去角色页', 'chip-button set-check-fix', 'data-target="roles"')}</div>`;
    }
    if (/缓存|存储|空间|配额/.test(text)) {
      return `<div class="actions" style="margin:6px 0 0;justify-content:flex-start">${btn('check-go', '去存储空间', 'chip-button set-check-fix', 'data-target="storage"')}</div>`;
    }
    if (/楼层|新窗口|分支|integrity|剧情记忆/.test(text)) {
      return `<div class="actions" style="margin:6px 0 0;justify-content:flex-start">${btn('check-go', '去剧情检查', 'chip-button set-check-fix', 'data-target="story"')}</div>`;
    }
    return '';
  }

  // The self-check page: what core/diagnostics.js found, grouped, with the plain report to copy, save or send.
  function renderCheck() {
    const intro = '';
    if (check.loading) { v.draw(heading('自检', help('自检会看插件、酒馆、浏览器、密钥、页面流畅度和最近一条回复有没有问题。出问题时可以把报告复制给帮你的人，报告里没有密钥。'), 'Self-check') + '<div class="group pad"><p class="help-copy">正在检查……</p></div>' + intro); return; }
    const {sections, counts, text} = check.report, level = counts.error ? 'error' : counts.warn ? 'warn' : 'ok';
    const pf = check.facts?.perf;
    const perfStrip = pf ? `<section class="set-perf-card" data-grade="${esc(pf.grade || 'smooth')}" aria-label="卡顿体检">
      <div class="set-perf-head"><strong>卡顿体检 · ${esc(pf.gradeLabel || '流畅')}</strong><small>${pf.lazyPending > 0 ? `视口懒加载已暂缓 ${pf.lazyPending} 层` : '主线程实时检测'}</small></div>
      <div class="set-perf-grid">
        <div class="set-perf-cell"><small>渲染楼层</small><b>${pf.renderedFloors}/${pf.totalFloors}</b></div>
        <div class="set-perf-cell"><small>聊天 DOM</small><b>${(pf.domNodes || 0).toLocaleString()}</b></div>
        <div class="set-perf-cell"><small>前端内嵌</small><b>${Math.max(pf.iframes || 0, pf.thRenders || 0)} 处</b></div>
        <div class="set-perf-cell"><small>最长卡顿</small><b>${pf.worstLongTaskMs ? `${pf.worstLongTaskMs} ms` : '无明显阻塞'}</b></div>
      </div>
    </section>` : '';
    const xrayRow = api.inspectContextXray ? `<div class="group"><button type="button" class="list-row" data-action="open-context-xray"><span class="set-ico" aria-hidden="true">${icon('eye')}</span><span><strong>提示词检查器</strong><small>查看上一轮世界书命中、各模块占比与原文</small></span>${icon('next')}</button></div>` : '';
    v.draw(heading('自检', help('自检会看插件、酒馆、浏览器、密钥、页面流畅度和最近一条回复有没有问题。出问题时可以把报告复制给帮你的人，报告里没有密钥。'), 'Self-check')
      + `<div class="check-summary" data-level="${level}"><strong>${counts.error ? `发现 ${counts.error} 个问题` : counts.warn ? `有 ${counts.warn} 条提醒` : '一切正常'}</strong><small>问题 ${counts.error} · 提醒 ${counts.warn} · 正常 ${counts.ok}</small></div>`
      + perfStrip
      + xrayRow
      + sections.map(s => groupTitle(s.title) + `<div class="group pad">${s.items.map(i => `<div class="check-row" data-level="${i.level}"><span class="check-mark" aria-hidden="true">${MARKS[i.level]}</span><div><strong>${esc(i.label)}</strong>${i.detail ? `<small>${esc(i.detail)}</small>` : ''}${checkActionFor(i)}</div></div>`).join('')}</div>`).join('')
      + `<div class="actions">${btn('copy-report', icon('copy') + '复制报告', 'primary')}${btn('save-report', icon('download') + '下载报告', 'secondary')}</div>`
      + `<div class="actions">${btn('run-check', icon('refresh') + '再查一次', 'secondary')}</div>`
      + `<details class="report-text"><summary>报告原文（复制不了时长按这里手动复制）</summary><textarea readonly rows="12" aria-label="报告原文">${esc(text)}</textarea></details>` + intro);
  }
  // Backup: pick the parts, see how much each holds, and save one file.
  async function renderBackup(ticket) {
    const [library, threads, moments, assistant, more] = await Promise.all([api.libraryStats().catch(() => null), api.listThreads().catch(() => null), api.listMoments().catch(() => null), api.assistantThreads().catch(() => null), api.backupCounts().catch(() => null)]);
    if (v.disposed || ticket !== epoch) return;
    const s = api.getState(), n = (value, unit) => value === null || value === undefined ? '读不到' : `${value} ${unit}`;
    const big = bytes => bytes ? ` · 约 ${size(bytes)}` : '';
    const rowCounts = more ? {forum: `${more.forum} 个帖子`, peek: `${more.peek} 部手机`, music: `${more.playlists} 个歌单 · ${more.songs} 首本机的歌${big(more.musicBytes)}`, sounds: `${more.sounds} 个声音${big(more.soundBytes)}`, paint: `${more.works} 幅${big(more.workBytes)}`, ledger: `${more.ledger} 天的用量`, wardrobe: `${more.wardrobe} 件衣服和搭配`, theater: `${more.theater} 段小剧场`, looks: `${more.looks} 个${big(more.lookBytes)}`, games: more.games?.length ? more.games.map(g => `${GAME_NAMES[g.game] || g.game} · 第 ${g.day} 天`).join('、') : '还没有存档'} : {forum: '读不到', peek: '读不到', music: '读不到', sounds: '读不到', paint: '读不到', ledger: '读不到', wardrobe: '读不到', theater: '读不到', looks: '读不到', games: '读不到'};
    const counts = {...rowCounts, settings: `${s.routes.length} 个角色 · ${s.presets.length} 个配音预设`, vnFiles: vnFileCount(s), chats: n(threads?.length, '段'), memories: '各段聊天的摘要、阶段总结和长期总览', assistant: n(assistant?.length, '段会话'), moments: n(moments?.length, '条'), notes: n(library?.notes, '条'), photos: n(library?.photos, '张'), favorites: n(library?.favorites, '段'), vibes: library ? `${library.vibes} 个 · ${s.draw.vibe.groups.length} 组` : '读不到', books: n(library?.books, '本'), keys: savedKeys() ? `这台浏览器里的 ${savedKeys()} 个密钥` : '这台浏览器里还没有密钥'};
    v.draw(heading('备份', help('备份是一个 .json 文件，可以存在电脑、手机或网盘里。相册、本机的歌和画画的作品都在文件里，可能很大：每项下面写了大约多大，不要的可以关掉。\n视觉小说的立绘和模型存在酒馆里，设置只记着它们在哪；勾上「视觉小说的立绘和模型」才会把图片和模型文件一起放进备份，换个酒馆或者后来删了也能恢复。\n聊天记录和聊天记忆可以分别选择；助手会话连同各自的记忆一起保存。助手已发送的图片和文字附件随会话保存，生成的图片需同时勾选「相册」。向量检索缓存不备份，恢复后需要时重建。\n密钥默认不放进去；打开「密钥」后会用你设的密码加密，恢复时输入同一个密码才能取出来，没有密码的人拿到文件也看不到密钥。\n语音缓存不备份，需要时会重新生成。相册、收藏和 Vibe 多的话，文件会比较大。'), 'Backup')
      + `<div class="group">${Object.entries(api.backupParts()).map(([key, label]) => key === 'keys' && !savedKeys() ? `<div class="setting-row"><span class="row-text"><strong>${esc(label)}</strong><small>这台浏览器里还没有密钥</small></span></div>` : partRow(key, label, counts[key], backup.parts.has(key))).join('')}</div>`
      + (backup.parts.has('keys') ? keyPasswordFields() : '')
      + `<div class="actions">${btn('make-backup', icon('download') + '生成备份文件', 'primary', canBackup() ? '' : 'disabled')}</div>`);
  }
  /** How many 立绘 and 模型 files the 视觉小说 uses (they live in the tavern; the backup carries them). */
  const vnFileCount = s => { const files = new Set(), json = JSON.stringify(s.vn?.cast || {}); for (const m of json.matchAll(/"(\/?user\/(?:images|files)\/[^"\\]+)"/g)) files.add(m[1]); const models = [...files].filter(f => /user\/files\//.test(f)).length; return `${files.size - models} 张立绘${models ? ` · ${models} 个模型` : ''}`; };
  const savedKeys = () => KEY_ENGINES.filter(engine => { try { return api.keyStatus(engine); } catch { return false; } }).length;
  const passwordOk = () => !backup.parts.has('keys') || backup.password.length >= 6 && backup.password === backup.again;
  const canBackup = () => backup.parts.size > 0 && passwordOk();
  function keyPasswordFields() {
    return `<div class="group pad">${field('备份密码', input('backup-password', backup.password, 'password', 'autocomplete="new-password" minlength="6"'), '至少 6 位。恢复时要输入这个密码才能取出密钥；密码忘了，密钥就取不出来（备份里的其他内容不受影响）。')}
      ${field('再输一次', input('backup-again', backup.again, 'password', 'autocomplete="new-password"'))}<p class="hint" data-password-note>${esc(passwordNote())}</p></div>`;
  }
  const passwordNote = () => !backup.password ? '' : backup.password.length < 6 ? '密码至少 6 位' : backup.again && backup.again !== backup.password ? '两次输入的不一样' : backup.again ? '可以了' : '';
  // Restore: what the chosen file holds, which parts to take, and whether to merge or replace.
  function renderRestore() {
    const {info, parts, replace} = restore, sum = info.summary, labels = api.backupParts();
    const counts = {forum: sum.forum != null && `${sum.forum} 项`, peek: sum.peek != null && `${sum.peek} 部手机`, music: sum.music != null && `${sum.music} 项`, sounds: sum.sounds != null && `${sum.sounds} 个声音`, paint: sum.paint != null && `${sum.paint} 幅`, ledger: sum.ledger != null && `${sum.ledger} 项`, wardrobe: sum.wardrobe != null && `${sum.wardrobe} 项`, theater: sum.theater != null && `${sum.theater} 段`, looks: sum.looks != null && `${sum.looks} 个主题`, games: sum.games != null && `${sum.games} 个存档`, settings: sum.settings && `${sum.settings.roles} 个角色 · ${sum.settings.presets} 个配音预设`, vnFiles: sum.vnFiles != null && `${sum.vnFiles} 个文件（酒馆里缺的才放回去）`, chats: sum.chats !== null && `${sum.chats} 段`, memories: sum.memories != null && `${sum.memories} 份记忆`, assistant: sum.assistant != null && `${sum.assistant} 段会话`, moments: sum.moments != null && `${sum.moments} 条`, notes: sum.notes !== null && `${sum.notes} 条`, photos: sum.photos !== null && `${sum.photos} 张`, favorites: sum.favorites !== null && `${sum.favorites} 段`, vibes: sum.vibes != null && `${sum.vibes.vibes} 个 · ${sum.vibes.groups} 组`, books: sum.books != null && `${sum.books} 本`, keys: sum.keys != null && `${sum.keys} 个密钥（要输入备份时的密码）`};
    const when = info.createdAt ? new Date(info.createdAt).toLocaleString('zh-CN', {hour12: false}) : '未知';
    v.draw(heading('恢复', '', 'Restore')
      + `<div class="group pad"><p class="help-copy">备份时间：${esc(when)}${info.version ? ` · 插件 ${esc(info.version)}` : ''}</p></div>`
      + groupTitle('要恢复的内容')
      + `<div class="group">${Object.entries(labels).map(([key, label]) => counts[key] ? partRow(key, label, counts[key], parts.has(key)) : `<div class="setting-row"><span class="row-text"><strong>${esc(label)}</strong><small>备份里没有</small></span></div>`).join('')}</div>`
      + (parts.has('keys') ? `<div class="group pad">${field('备份密码', input('restore-password', restore.password || '', 'password', 'autocomplete="current-password"'), '输入备份时设的密码，才能取出里面的密钥。')}</div>` : '')
      + groupTitle('方式')
      + `<div class="segmented"><button data-action="restore-mode" data-value="merge" aria-pressed="${!replace}">合并</button><button data-action="restore-mode" data-value="replace" aria-pressed="${replace}">替换</button></div>`
      + `<p class="hint">${replace ? '替换：选中的内容会先清空，再换成备份里的。' : '合并：现在的内容都保留，备份里同一条（同一张照片、同一段聊天）会覆盖现在的。'}设置和预设总是整体换成备份里的；密钥不受影响。旧备份未包含的记忆部分不会被清空。</p>`
      + `<div class="actions">${btn('do-restore', icon('refresh') + '开始恢复', 'primary', parts.size ? '' : 'disabled')}</div>`);
  }
  const partRow = (key, label, detail, on) => `<div class="setting-row"><span class="row-text"><strong>${esc(label)}</strong><small>${esc(detail)}</small></span><input class="switch" type="checkbox" data-part="${key}" aria-label="${esc(label)}" ${on ? 'checked' : ''}></div>`;
  const restored = done => [done.keys && `${done.keys} 个密钥`, done.settings && '设置和预设', done.vnFiles && `${done.vnFiles} 个立绘和模型文件`, done.forum && `${done.forum} 项论坛内容`, done.peek && `${done.peek} 部查手机`, done.music && `${done.music} 项音乐`, done.sounds && `${done.sounds} 个声音`, done.paint && `${done.paint} 幅画`, done.ledger && '账本', done.wardrobe && `${done.wardrobe} 项衣柜`, done.theater && `${done.theater} 段小剧场`, done.looks && `${done.looks} 个主题`, done.games && `${done.games} 个大游戏存档`, done.chats && `${done.chats} 段聊天`, done.memories && `${done.memories} 份聊天记忆`, done.assistant && `${done.assistant} 段助手会话`, done.moments && `${done.moments} 条朋友圈`, done.notes && `${done.notes} 条备忘录`, done.photos && `${done.photos} 张照片`, done.favorites && `${done.favorites} 段收藏`, done.vibes && `${done.vibes} 个 Vibe`, done.books && `${done.books} 本绘本`].filter(Boolean).join('、');

  /** 保存到酒馆: guidance card, switch, bookshelf file toggle, encrypted key vault, and sync state. */
  function syncBanner() {
    const st = api.syncStatus?.();
    if (!st?.available) return '';
    const vault = st.vault;
    const out = [];
    if (vault?.needsUnlock) {
      const n = vault.remote?.count || 0;
      const from = vault.remote?.deviceName ? `（来自 ${vault.remote.deviceName}）` : '';
      out.push(`<div class="set-sync-card is-vault" data-vault-card>
        <div class="set-sync-head"><span class="set-sync-ico" aria-hidden="true">${icon('lock')}</span><div class="set-sync-copy"><strong>酒馆里有加密保存的 ${n} 个密钥${esc(from)}</strong><small>${vault.passwordChanged ? '另一台设备更改了主密码，重新输入主密码即可恢复并继续同步。' : '清空浏览器缓存或换设备后，输入主密码即可一键恢复全部语音、绘图、文字和向量密钥。'}</small></div></div>
        <div class="set-sync-acts">${btn('vault-unlock', icon('unlock') + '输入主密码恢复', 'primary')}</div>
      </div>`);
    }
    if (!st.enabled && !st.hintDismissed) {
      out.push(`<div class="set-sync-card" data-sync-hint>
        <div class="set-sync-head"><span class="set-sync-ico" aria-hidden="true">${icon('upload')}</span><div class="set-sync-copy"><strong>开启「保存到酒馆」，清缓存不丢资料</strong><small>画风/画师串、预设、工作流与基础设置已默认自动双存到本机与酒馆独立文件；聊天、相册、小剧场等开启后也会同步到酒馆账号文件夹。</small></div></div>
        <div class="set-sync-acts">${btn('sync-quick-enable', icon('check') + '一键开启', 'primary')}${btn('sync-dismiss-hint', '暂不提醒', 'secondary')}</div>
      </div>`);
    }
    return out.join('');
  }
  function syncRows() {
    const st = api.syncStatus?.();
    if (!st) return '';
    const time = at => new Date(at).toLocaleString('zh-CN', {hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'});
    const state = !st.available ? '在酒馆里打开小手机时才能同步'
      : st.busy ? '正在同步……'
      : st.error ? '同步失败：' + st.error
      : st.lastAt ? '上次同步 ' + time(st.lastAt) : st.pending ? '有改动，马上同步' : '还没同步过';
    const remote = st.remote?.savedAt ? `酒馆里的是${st.remote.deviceName ? ' ' + st.remote.deviceName + ' ' : ''}在 ${time(st.remote.savedAt)} 存的` : '';
    const vault = st.vault || {};
    const vaultState = !st.available ? '在酒馆里打开小手机时才能使用'
      : vault.cryptoAvailable === false ? '需要 localhost 或 HTTPS 地址才能加密'
      : vault.busy ? '正在加密同步密钥……'
      : vault.error ? '同步失败：' + vault.error
      : vault.needsUnlock ? `酒馆里有 ${vault.remote?.count || 0} 个加密密钥待恢复`
      : vault.unlocked ? `已加密同步${vault.remote?.count != null ? ` · ${vault.remote.count} 个引擎` : ''}${vault.syncedAt ? ' · ' + time(vault.syncedAt) : ''}`
      : vault.pendingPush ? '有新密钥待同步，点右侧恢复/更新'
      : '开启后用主密码加密同步';
    const vaultActions = [
      vault.needsUnlock || (!vault.unlocked && vault.hasRemote) ? btn('vault-unlock', icon('unlock') + '恢复密钥', 'chip-button') : '',
      !vault.unlocked && !vault.hasRemote && vault.cryptoAvailable !== false ? btn('vault-setup', icon('lock') + '设主密码', 'chip-button', vault.busy ? 'disabled' : '') : '',
      vault.unlocked ? btn('vault-change-password', '改密码', 'chip-button', vault.busy ? 'disabled' : '') : '',
      vault.hasRemote ? btn('vault-clear', icon('trash') + '删云端密钥', 'chip-button', vault.busy ? 'disabled' : '') : '',
    ].filter(Boolean).join('');
    return toggle('syncEnabled', '保存到酒馆', st.enabled, '画风/画师串、预设、工作流、角色路由与基础设置已默认自动双存到本机和酒馆独立文件（st-iphonie-settings.json），不占酒馆 settings.json 体积也不怕被清理工具误清。\n\n开启本开关后，聊天和记忆、助手会话与记忆、朋友圈、论坛、查手机、备忘录、相册与分类、绘本、书架、Vibe、收藏的语音、参考音频、音乐、音效、画画的作品、账本、衣柜、小剧场、我的主题和大游戏存档，也会一并存进酒馆里你账号的文件夹（data/你的用户名/user/files）。换一台设备、换个浏览器打开酒馆，小手机里的东西都还在；清了浏览器数据也不会丢。\n\n有改动几秒后自动保存，打开小手机时自动读取别的设备的新内容。两台设备都改了同一段聊天或同一条朋友圈时，会合并成一份（消息和评论都保留）；只有一边改过就直接用那一边的。\n\n语音缓存和本地向量检索缓存不存（需要时会自动重建）；当前手机外观和 API 密钥可按需开启下方的「同步当前手机外观」与「加密同步密钥」。\n\n想删掉酒馆里存的那份：存储空间 → 酒馆里存的那份。')
      + (st.enabled ? `<div class="setting-row"><span class="row-text"><strong data-sync-state>${esc(state)}</strong>${remote ? `<small>${esc(remote)}</small>` : ''}</span>${btn('sync-now', icon('refresh') + '立即同步', 'chip-button', st.busy || !st.available ? 'disabled' : '')}</div>`
        + toggle('syncPhoneAppearance', '同步当前手机外观', st.phoneAppearance === true, '开启后，当前正在用的壁纸（含日夜壁纸）、自定义配色、应用图标、桌面小组件、锁屏开关与播放音量也会同步到酒馆，清空浏览器缓存后自动恢复。\n\n如果电脑和手机希望各自使用不同的壁纸和音量，可以关闭此项（「我的主题」仍会同步）。')
        + toggle('syncBookshelfFiles', '同步书架原书文件', st.bookshelfFiles !== false, '书架的书目、阅读进度、书签、书摘和页边批注始终会同步。开启此项后，单个 50 MB 以内的原书文件（TXT / EPUB / 漫画）也会一起存进酒馆，清空浏览器缓存或换设备后可直接继续读；如果导入了很多大体积漫画，可以关闭以节省酒馆空间。')
        + toggle('syncKeyVault', '加密同步密钥', st.keyVault === true, '开启后，语音、绘图、文字和向量等 API 密钥会在浏览器本地用你设的主密码加密（PBKDF2-SHA-256 + AES-GCM）再存进酒馆（st-iphonie-keys.json），酒馆和普通备份里都不会保存明文。\n\n清空浏览器缓存或换设备后，输入一次主密码即可一键恢复全部密钥。请牢记主密码，忘记后无法解密。')
        + (st.keyVault ? `<div class="setting-row set-vault-row"><span class="row-text"><strong data-vault-state>${esc(vaultState)}</strong>${vault.remote?.deviceName && vault.remote?.updatedAt ? `<small>上次由 ${esc(vault.remote.deviceName)} 在 ${time(vault.remote.updatedAt)} 更新</small>` : ''}</span>${vaultActions ? `<div class="set-vault-acts">${vaultActions}</div>` : ''}</div>` : '')
      : '');
  }
  function openVaultSetupDialog() {
    const d = ctx.dialog('开启加密同步密钥', `<p class="help-copy" data-keep-hint>全部 API 密钥会在本机用主密码端到端加密（PBKDF2 + AES-GCM）后再存进酒馆，酒馆服务器看不到明文。清浏览器缓存或换设备后，输一次主密码即可一键恢复。</p>
      <div class="group pad">${field('设置主密码', input('vault-pass', '', 'password', 'autocomplete="new-password" minlength="6" placeholder="至少 6 位"'), '请牢记主密码；忘记后无法解密（本机已有密钥不受影响）。')}${field('再输一次', input('vault-again', '', 'password', 'autocomplete="new-password" minlength="6" placeholder="再次输入主密码"'))}</div>
      <div class="actions">${btn('vault-setup-go', icon('lock') + '加密并同步到酒馆', 'primary')}</div>`);
    d.body.addEventListener('click', async e => {
      const go = e.target.closest('[data-action=vault-setup-go]');
      if (!go || go.disabled) return;
      const pass = d.body.querySelector('[data-field=vault-pass]')?.value || '';
      const again = d.body.querySelector('[data-field=vault-again]')?.value || '';
      if (pass.length < 6) { ctx.notify('主密码至少 6 位', {error: true}); return; }
      if (pass !== again) { ctx.notify('两次输入的主密码不一样', {error: true}); return; }
      go.disabled = true;
      try {
        const res = await api.enableKeyVault(pass);
        d.close();
        await render();
        ctx.notify(res.restored ? `已开启加密同步，并从酒馆恢复了 ${res.restored} 个密钥` : `已加密同步 ${res.count} 个引擎密钥到酒馆`);
      } catch (error) { go.disabled = false; ctx.notify(error.message, {error: true}); }
    });
  }
  function openVaultUnlockDialog() {
    const st = api.syncStatus?.(), vault = st?.vault || {};
    const d = ctx.dialog('恢复酒馆加密密钥', `<p class="help-copy" data-keep-hint>酒馆里加密保存着 ${vault.remote?.count || 0} 个引擎的密钥${vault.remote?.deviceName ? `（来自 ${esc(vault.remote.deviceName)}）` : ''}。输入当时设置的主密码即可恢复到当前浏览器。</p>
      <div class="group pad">${field('主密码', input('vault-unlock-pass', '', 'password', 'autocomplete="current-password" placeholder="输入加密密钥主密码"'))}</div>
      <div class="actions">${btn('vault-unlock-go', icon('unlock') + '解锁并恢复', 'primary')}</div>`);
    d.body.addEventListener('click', async e => {
      const go = e.target.closest('[data-action=vault-unlock-go]');
      if (!go || go.disabled) return;
      const pass = d.body.querySelector('[data-field=vault-unlock-pass]')?.value || '';
      if (!pass) { ctx.notify('请先输入主密码', {error: true}); return; }
      go.disabled = true;
      try {
        const res = await api.unlockKeyVault(pass, {mode: 'merge'});
        d.close();
        await render();
        ctx.notify(res.restored ? `已恢复 ${res.restored} 个引擎密钥` : '主密码已解锁，密钥已是最新');
      } catch (error) { go.disabled = false; ctx.notify(error.message, {error: true}); }
    });
  }
  function openVaultChangePasswordDialog() {
    const d = ctx.dialog('更改加密密钥主密码', `<p class="help-copy" data-keep-hint>会用新主密码重新加密当前浏览器里的全部密钥并更新酒馆里的密文。其他设备下次同步时输入新主密码即可继续同步。</p>
      <div class="group pad">${field('新主密码', input('vault-new-pass', '', 'password', 'autocomplete="new-password" minlength="6" placeholder="至少 6 位"'))}${field('再输一次', input('vault-new-again', '', 'password', 'autocomplete="new-password" minlength="6" placeholder="再次输入新主密码"'))}</div>
      <div class="actions">${btn('vault-rekey-go', icon('lock') + '更新主密码', 'primary')}</div>`);
    d.body.addEventListener('click', async e => {
      const go = e.target.closest('[data-action=vault-rekey-go]');
      if (!go || go.disabled) return;
      const pass = d.body.querySelector('[data-field=vault-new-pass]')?.value || '';
      const again = d.body.querySelector('[data-field=vault-new-again]')?.value || '';
      if (pass.length < 6) { ctx.notify('新主密码至少 6 位', {error: true}); return; }
      if (pass !== again) { ctx.notify('两次输入的新主密码不一样', {error: true}); return; }
      go.disabled = true;
      try {
        const res = await api.changeKeyVaultPassword(pass);
        d.close();
        await render();
        ctx.notify(`已用新主密码重新加密 ${res.count} 个引擎密钥`);
      } catch (error) { go.disabled = false; ctx.notify(error.message, {error: true}); }
    });
  }
  async function clearTavernCopy() {
    try { const n = await api.clearSyncFiles(); ctx.notify(n ? '酒馆里的那份已删除' : '酒馆里没有存过'); } catch (error) { ctx.notify(error.message, {error: true}); }
    await render();
  }
  /**
   * 本地资料: one row with what this device holds in all (voice cache included); opened, each kind with its count
   * and size, and the in-text pictures of this chat, which are kept in the tavern.
   */
  function storageFold(cache, library, drawn, chatPictures, budget, kept) {
    const row = (label, note, amount, extra = '') => `<div class="setting-row"><span class="row-text"><strong>${label}</strong>${note ? `<small>${note}</small>` : ''}</span><small class="part-size">${amount}</small>${extra}</div>`;
    const parts = [
      cache.available && cache.count ? row('语音缓存', `${cache.count} 段`, size(cache.bytes)) : '',
      ...(library ? [['photos', '相册', '张'], ['favorites', '语音收藏', '段'], ['references', '参考音频', '段'], ['vibes', 'Vibe 参考图', '张'], ['notes', '备忘录', '条']].filter(([k]) => library[k])
        .map(([k, label, unit]) => row(label, `${library[k]} ${unit}${k === 'photos' && drawn?.count ? `，画出来的 ${drawn.count} 张` : ''}`, size(library.sizes?.[k] || 0),
          k === 'vibes' && (library.sizes?.vibes || 0) > 300 * 1024 * library.vibes ? btn('vibes-compact', '压缩原图', 'chip-button') : '')) : []),
      kept?.length ? row('我的主题', `${kept.length} 个`, size(kept.reduce((n, look) => n + (look.size || 0), 0))) : '',
      chatPictures?.count ? row('当前聊天的正文图片', `${chatPictures.count} 张`, '存在酒馆') : '',
      // How much there is: a share of what this browser gives the site, so a computer keeps more than a phone.
      library ? row('最多能存', `只是上限，不会先占着：手机里实际只用上面这些。相册和收藏这些最多 ${size(library.limit)}，语音缓存最多 ${size(cache.limit || 0)}（满了先清最早的）${budget?.quota ? `；按浏览器给小手机所在网站的 ${size(budget.quota)} 算的` : ''}${budget?.persisted ? '，已设为长期保存' : ''}。`, '') : ''
    ].filter(Boolean);
    const total = library ? `已用 ${size(library.bytes + (cache.available ? cache.bytes : 0))} · 最多 ${size(library.limit + (cache.available ? cache.limit || 0 : 0))}` : '无法读取';
    return `<details class="storage-fold" data-group="storage-parts"><summary><span>本地资料</span><small>${total}</small></summary>${parts.join('') || '<div class="setting-row"><span>什么都没有存</span></div>'}</details>`;
  }
  /**
   * 压缩旧图: the album's drawn PNGs kept as WebP at full size (core/thumbnail.js packPicture). The originals can be
   * downloaded first, in zips of under 150 MB (a phone holds a whole zip in memory while making it). Pressing 压缩 asks
   * once more on the button itself: a confirm would close this sheet.
   */
  async function packOld() {
    let plan = await api.packablePhotos(30), part = 0, sure = false, packing = false;
    if (v.disposed) return;
    const sync = api.syncStatus?.()?.enabled;
    const d = ctx.dialog('压缩相册里的旧图', `<p class="help-copy" data-keep-hint>压缩后原图就没有了，想留原图请先打包下载。</p>
      <p class="help-copy">画出来的图多是 PNG，一张一两 MB，大的更多。压成同样大小的 WebP，看起来基本一样，一般只剩十分之一。图里带的 NovelAI 参数会去掉（点开照片看到的「参数」还在）。设成壁纸、图标、头像和聊天背景的图，还有会动的图，不会压缩。${sync ? '开着「保存到酒馆」，酒馆里那份也会换成压缩后的。' : ''}</p>
      ${field('压缩哪些', select('pack-days', '30', [['30', '30 天前存的'], ['7', '7 天前存的'], ['0', '全部']]))}
      <p class="hint" data-pack-plan aria-live="polite"></p>
      <div class="actions">${btn('pack-download', icon('download') + '先打包下载原图', 'secondary')}${btn('pack-go', '压缩', 'primary')}</div>`);
    const LIMIT = 150 * 1024 * 1024;
    const parts = () => {
      const out = [];
      for (const p of plan.photos) { const last = out.at(-1); if (last && last.bytes + p.size <= LIMIT) { last.list.push(p); last.bytes += p.size; } else out.push({list: [p], bytes: p.size}); }
      return out.map(x => x.list);
    };
    const $ = s => d.body.querySelector(s);
    const show = (note = '') => {
      const n = parts().length;
      $('[data-pack-plan]').textContent = note || (plan.count ? `${plan.count} 张，共 ${size(plan.bytes)}${n > 1 ? `；原图分 ${n} 包下载，每包不到 150 MB` : ''}` : '没有要压缩的图');
      $('[data-action=pack-download]').disabled = $('[data-action=pack-go]').disabled = packing || !plan.count;
      $('[data-action=pack-download]').innerHTML = icon('download') + (n && part >= n ? '原图都下载好了' : n > 1 ? `先打包下载原图（第 ${part + 1}/${n} 包）` : '先打包下载原图');
      $('[data-action=pack-go]').textContent = sure ? '确定压缩？原图会没有' : '压缩';
    };
    show();
    d.body.addEventListener('change', async e => {
      if (!e.target.matches('[data-field=pack-days]')) return;
      plan = await api.packablePhotos(Number(e.target.value)); part = 0; sure = false;
      if (d.live) show();
    });
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('[data-action]');
      if (!b || b.disabled || packing) return;
      if (b.dataset.action === 'pack-download') {
        const all = parts(), list = all[part];
        if (!list) return;
        b.disabled = true;
        try {
          const files = [];
          for (const p of list) { const photo = await api.getPhoto(p.id); if (photo?.blob) files.push({name: photo.name, blob: photo.blob}); }
          const t = new Date(), stamp = `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}`;
          const name = await saveFile(ctx.doc, await zipFiles(files), `ST-iPhonie 原图 ${stamp}${all.length > 1 ? ` 第 ${part + 1} 包` : ''} ${files.length} 张`);
          part++;
          ctx.notify(`已下载 ${files.length} 张原图：${name}`);
        } catch (error) { ctx.notify(error.message, {error: true}); }
        if (d.live) show();
      }
      if (b.dataset.action === 'pack-go') {
        if (!sure) { sure = true; show(); return; }
        packing = true;
        const ids = plan.photos.map(p => p.id), total = {count: 0, skipped: 0, before: 0, after: 0};
        d.body.querySelectorAll('button, select').forEach(x => { x.disabled = true; });
        try {
          for (let i = 0; i < ids.length && d.live; i += 4) {
            show(`正在压缩 ${i + 1}–${Math.min(i + 4, ids.length)} / ${ids.length}……`);
            const r = await api.packPhotos(ids.slice(i, i + 4));
            if (!d.live || v.disposed) return;
            for (const k of Object.keys(total)) total[k] += r[k];
          }
          ctx.notify(total.count ? `压缩了 ${total.count} 张，从 ${size(total.before)} 变成 ${size(total.after)}${total.skipped ? `；${total.skipped} 张压了也省不了多少，保持原样` : ''}` : '这些图压了也省不了多少，都保持原样');
        } catch (error) { if (!d.live || v.disposed) return; ctx.notify(error.message, {error: true}); }
        d.close();
        await afterSheet();
      }
    });
  }
  /** 清除相册里的绘图: pick which of the drawn photos go (all ticked), with how many and how big each is. */
  async function clearDrawn() {
    const drawn = await api.generatedPhotos();
    const rows = Object.entries(drawn.sources).filter(([, x]) => x.count);
    if (!rows.length) { ctx.notify('相册里没有可清除的绘图副本（正在用作头像、壁纸等的图片会自动保留）'); return; }
    const d = ctx.dialog('清除相册里的绘图', `<p class="help-copy">勾上要清的。正在用作头像、壁纸、图标、聊天背景、表情包、衣柜、书摘插图或手账的图片会自动保留；自己导入的照片不会动；正文里的图片存在酒馆，不受影响。清掉的朋友圈配图和查手机照片会变回「没画」，想要可以再画。</p>
      <div class="group">${rows.map(([key, x]) => `<label class="setting-row"><span>${esc(x.label)}<small> · ${x.count} 张 · ${size(x.bytes)}</small></span><input type="checkbox" data-drawn="${key}" checked></label>`).join('')}</div>
      <div class="actions">${btn('drawn-go', icon('trash') + '清除', 'danger')}</div>`);
    d.body.addEventListener('click', async e => {
      const go = e.target.closest('[data-action=drawn-go]');
      if (!go) return;
      const keys = [...d.body.querySelectorAll('[data-drawn]:checked')].map(x => x.dataset.drawn);
      if (!keys.length) { ctx.notify('先勾上要清的'); return; }
      go.disabled = true;
      try { const n = await api.deleteGeneratedPhotos(keys); d.close(); await render(); ctx.notify(`已清除 ${n} 张`); }
      catch (error) { go.disabled = false; ctx.notify(error.message, {error: true}); }
    });
  }
  v.onSync = () => { if (subPage) subPage.synced?.(); else if (!appearance && !check && !backup && !restore) render().catch(() => {}); };

  async function runCheck() {
    check = {loading: true};
    await render();
    try { const facts = await api.diagnose(); if (check) check = {facts, report: buildReport(facts)}; }
    catch (error) { check = null; await render(); throw error; }
    await render();
  }

  function renderAppearance() {
    const d = appearance, isNight = d.wallSide === 'night', cur = isNight ? d.wallpaperNight : d.wallpaper;
    const choices = d.theme ? {custom: customWallpaper(d.theme, isNight), ...wallpapers} : wallpapers;
    const nightStatus = !isNight || !cur ? ''
      : cur.kind === 'photo' ? `<p class="hint">现在夜间用的是自己的照片。</p><div class="actions">${btn('night-wall-off', '与日间共用一张', 'secondary')}${btn('photo-delete', icon('trash') + '删除这张照片', 'danger')}</div>`
      : cur.kind === 'look' ? `<p class="hint">现在夜间用的是「我的主题」里的夜间壁纸。</p><div class="actions">${btn('night-wall-off', '与日间共用一张', 'secondary')}</div>`
      : `<p class="hint">现在夜间单独使用「${esc(choices[cur.key]?.name || cur.key)}」壁纸。</p><div class="actions">${btn('night-wall-off', '与日间共用一张', 'secondary')}</div>`;
    v.draw(heading('壁纸与图标', '', 'Appearance')
      + groupTitle('壁纸')
      + `<div class="group pad"><div class="segmented" role="group" aria-label="设置日间或夜间壁纸" style="margin:0 0 12px"><button type="button" data-action="wall-side" data-value="day" aria-pressed="${!isNight}">日间（默认）</button><button type="button" data-action="wall-side" data-value="night" aria-pressed="${isNight}">${d.wallpaperNight ? '夜间 · 已设' : '夜间（可选）'}</button></div>
        ${isNight && !cur ? '<p class="hint" style="margin-top:0">当前未单独设置，夜间沿用日间壁纸。可从下方选一张夜间专用壁纸，日夜切换或跟随系统时自动更换。</p>' : ''}
        <div class="wallpaper-options">${Object.entries(choices).map(([key, w]) => `<button class="wallpaper-choice" data-action="wallpaper" data-key="${key}" aria-pressed="${cur?.kind === 'builtin' && cur.key === key}"><span style="--p:${w.background};--ps:${w.size || 'auto'};--pp:${w.pos || 'center'}"></span>${w.name}</button>`).join('')}</div>
        <label class="secondary file-button">${icon('image')}${isNight ? '选择本地图片作夜间壁纸' : '选择本地图片作壁纸'}<input type="file" data-personal-file="wallpaper" aria-label="${isNight ? '选择本地夜间壁纸' : '选择本地壁纸'}" accept="${IMAGE_TYPES}"></label>
        ${!isNight && d.wallpaper.kind === 'photo' ? `<p class="hint">现在用的是自己的照片。</p><div class="actions">${btn('photo-off', '换回主题壁纸', 'secondary')}${btn('photo-delete', icon('trash') + '删除这张照片', 'danger')}</div>` : ''}
        ${!isNight && d.wallpaper.kind === 'look' ? `<p class="hint">现在用的是「我的主题」里的壁纸。</p><div class="actions">${btn('photo-off', '换回主题壁纸', 'secondary')}</div>` : ''}
        ${nightStatus}
        ${field('图标外观', select('iconStyle', d.iconStyle, [['color', '彩色'], ['glass', '玻璃'], ['mono', '单色']]))}${d.iconStyle === 'mono' ? monoTools(d) : ''}</div>`
      + groupTitle('应用图标')
      + `<div class="group">${Object.entries(APPS).map(([app, meta]) => `<div class="icon-settings-row"><strong>${meta.name}</strong>${select('glyph', d.icons[app]?.kind === 'glyph' ? d.icons[app].key : 'default', api.phoneCatalog.glyphs.map(key => [key, glyphName(key)]), `data-icon-app="${app}"`).replace('aria-label="glyph"', `aria-label="${meta.name}图标"`)}<label class="chip-button file-button">${d.icons[app]?.kind === 'photo' || d.icons[app]?.kind === 'look' ? '换图' : '用图片'}<input type="file" data-personal-file="icon" data-app="${app}" aria-label="${meta.name}图标图片" accept="${IMAGE_TYPES}"></label></div>`).join('')}</div>`
      + `<div class="savebar">${btn('cancel-appearance', '取消', 'secondary')}${btn('save-appearance', '应用', 'primary')}</div>`);
  }

  /** The colour of 单色 icons: grey, the theme's, or a hue of one's own; a few icons show it (the home screen is not in sight). */
  function monoTools(d) {
    const way = d.monoHue === null || d.monoHue === undefined ? 'grey' : d.monoHue === 'theme' ? 'theme' : 'hue', hue = typeof d.monoHue === 'number' ? d.monoHue : 210;
    const shown = way === 'grey' ? null : way === 'theme' ? null : hue;
    return `<div class="mono-tools"><div class="field" style="margin-bottom:0"><span>单色的颜色</span><div class="segmented">${[['grey', '灰色'], ['theme', '跟主题'], ['hue', '自己选']].map(([key, label]) => `<button data-action="mono-way" data-value="${key}" aria-pressed="${way === key}">${label}</button>`).join('')}</div></div>
      ${way === 'hue' ? `<div class="theme-row"><span>色相</span><input class="theme-range" type="range" min="0" max="360" value="${hue}" data-mono-hue-range aria-label="单色图标的色相" style="--track:linear-gradient(90deg,hsl(0 80% 60%),hsl(60 80% 55%),hsl(120 70% 50%),hsl(180 70% 50%),hsl(240 80% 62%),hsl(300 75% 58%),hsl(360 80% 60%));--thumb:hsl(${hue} 70% 55%)"></div>` : ''}
      <div class="mono-preview"${shown !== null || way === 'theme' ? ' data-mono-hue' : ''} style="--mono-hue:${way === 'theme' ? d.themeHue : hue}">${['chat', 'roles', 'music', 'gallery', 'settings'].map(app => { const [t1, t2, tac] = APPS[app].colors; return `<span class="icon-tile" style="--t1:${t1};--t2:${t2};--tac:${tac}">${glyph(app)}</span>`; }).join('')}</div></div>`;
  }
  /** 存储空间: the voice cache switch, what this device holds, the clearing, and the copy in the tavern. */
  async function renderStorage(ticket) {
    const [cache, library, drawn, budget, pack, kept] = await Promise.all([api.cacheStats(), api.libraryStats().catch(() => null), api.generatedPhotos().catch(() => null), api.storageBudget().catch(() => null), api.packablePhotos?.(0).catch(() => null), api.listLooks?.().catch(() => null)]);
    if (v.disposed || ticket !== epoch) return;
    const chatPictures = api.chatPictureStats?.() || null, st = api.syncStatus?.();
    const s = api.getState();
    v.draw(heading('存储空间', '', 'Storage')
      + `<div class="group">${toggle('cacheEnabled', '保存语音缓存', s.general.cacheEnabled, '已生成的音频用于重播。清缓存不会删除收藏、相册、备忘录或参考音频。')}
          ${st?.available && !st?.enabled ? `<div class="setting-row"><span class="row-text"><strong>防清缓存丢失</strong><small>当前资料仅保存在浏览器中，开启保存到酒馆可自动备份到酒馆目录</small></span>${btn('sync-quick-enable', '开启同步', 'chip-button')}</div>` : ''}
          ${storageFold(cache, library, drawn, chatPictures, budget, kept)}</div>`
      + groupTitle('清理')
      + `<div class="group">
          <div class="setting-row"><span class="row-text"><strong>语音缓存</strong><small>收藏和其他资料会保留</small></span>${btn('clear-cache', icon('trash') + '清理', 'chip-button')}</div>
          <div class="setting-row"><span class="row-text"><strong>相册照片</strong><small>清理未收藏、未归入相簿的散图，或管理绘图副本</small></span>${btn('clear-drawn', icon('trash') + '清理', 'chip-button', library?.photos ? '' : 'disabled')}</div>
          <div class="setting-row"><span class="row-text"><strong>压缩相册里的旧图</strong><small>${pack?.count ? `${pack.count} 张 PNG 可以压；` : ''}画出来的 PNG 压成看起来一样的 WebP，一般省下九成</small></span>${btn('pack-old', '压缩', 'chip-button', pack?.count ? '' : 'disabled')}</div>
          ${chatPictures ? `<div class="setting-row"><span class="row-text"><strong>当前聊天的正文图片</strong><small>存在酒馆里，出图标签还在，可以再画</small></span>${btn('clear-chat-pictures', icon('trash') + '清除', 'chip-button', chatPictures.count ? '' : 'disabled')}</div>` : ''}
          ${st?.available ? `<div class="setting-row"><span class="row-text"><strong>酒馆里存的那份</strong><small>只删酒馆里存的同步文件（含加密密钥），这台设备上的不动</small></span>${btn('sync-clear', icon('trash') + '删除', 'chip-button', st.busy ? 'disabled' : '')}</div>` : ''}
        </div>`);
  }

  async function render() {
    if (v.disposed) return;
    const ticket = ++epoch;
    if (subPage) { subPage.render(); return; }
    if (appearance) { renderAppearance(); return; }
    if (check) { renderCheck(); return; }
    if (backup) { await renderBackup(ticket); return; }
    if (restore) { renderRestore(); return; }
    if (storage) { await renderStorage(ticket); return; }
    const [phone, cache, library, storyThreads] = await Promise.all([api.getPhone(), api.cacheStats(), api.libraryStats().catch(() => null), api.listThreads()]);
    if (v.disposed || ticket !== epoch) return;
    const s = api.getState(), space = api.phoneSpace?.() || {};
    const wallName = (phone.wallpaper.kind === 'builtin' ? (phone.wallpaper.key === 'custom' ? '主题色' : wallpapers[phone.wallpaper.key]?.name) : phone.wallpaper.kind === 'look' ? '主题的壁纸' : '自己的照片') + (phone.wallpaperNight ? ' · 日夜双壁纸' : '');
    const mine = phone.skin === 'custom' ? cleanTheme(phone.customTheme) : null, skinLook = key => key === 'custom' && phone.customTheme ? [phone.customTheme.day['accent-soft'], phone.customTheme.day.card, phone.customTheme.day['accent-btn'], phone.customTheme.pink] : skins[key].preview;
    const used = library ? size(library.bytes + (cache.available ? cache.bytes : 0)) : '';
    const partLabel = space.key
      ? `${space.name || '当前角色卡'}${s.chat.partition === 'card' ? ' · 按角色卡' : s.chat.partition === 'chat' ? ' · 按聊天' : ' · 未分开'}`
      : ({card: '按角色卡分开', chat: '按聊天分开', none: '所有聊天共用'}[s.chat.partition] || '所有聊天共用');
    const syncSt = api.syncStatus?.();
    const heroSub = [partLabel, syncSt?.enabled ? '已开同步' : syncSt?.available ? '仅存浏览器' : '', used ? `已用 ${used}` : ''].filter(Boolean).join(' · ');
    const rowIco = name => `<span class="set-ico" aria-hidden="true">${icon(name)}</span>`;
    const bentoTile = (action, icoName, title, note, on) => `<button type="button" class="set-tile" data-action="${action}" data-on="${!!on}"><span class="set-tile-top"><span class="set-tile-ico" aria-hidden="true">${icon(icoName)}</span><span class="set-tile-dot" aria-hidden="true"></span></span><span class="set-tile-body"><strong>${title}</strong><small>${esc(note)}</small></span></button>`;
    const storyPhoneOn = Boolean(s.chat.proactive?.on || (storyThreads || []).some(t => t.story === true));
    v.draw(heading('设置', '', 'Settings')
      + `<div class="set-hero">
          <div class="set-hero-id"><span class="set-hero-badge" aria-hidden="true">${icon('sliders')}</span><div class="set-hero-text"><strong>ST-iPhonie</strong><small>${esc(heroSub)}</small></div></div>
          <button type="button" class="set-check-pill" data-action="self-check">${icon('check')}<span>自检</span></button>
        </div>`
      + groupTitle('外观')
      + `<div class="group pad">
          <div class="field"><span>主题风格</span><div class="skin-options">${Object.entries(skins).map(([key, s]) => `<button class="skin-choice" data-action="skin" data-value="${key}" aria-pressed="${(phone.skin || 'sky') === key}"><span style="background:${skinLook(key)[0]}"><b style="background:${skinLook(key)[3]}"></b><i style="background:${skinLook(key)[1]}"></i><i style="background:${skinLook(key)[2]}"></i></span>${s.name}</button>`).join('')}</div></div>
          ${mine ? `<button class="list-row theme-edit-row" data-action="edit-theme">${rowIco('paint')}<span><strong>改配色</strong><small>${esc(mine.name || '我的配色')}</small></span><span class="theme-dots" aria-hidden="true">${[mine.day['accent-btn'], mine.pink, mine.day['accent-soft']].map(c => `<i style="background:${c}"></i>`).join('')}</span>${icon('next')}</button>` : ''}
          <div class="field"><span>日夜</span><div class="segmented" style="margin:0">${[['system', '跟随系统'], ['light', '日间'], ['dark', '夜间']].map(([key, label]) => `<button data-action="theme" data-value="${key}" aria-pressed="${phone.theme === key}">${label}</button>`).join('')}</div></div>
          <button class="list-row" data-action="appearance">${rowIco('image')}<span><strong>壁纸与图标</strong><small>${wallName} · ${({color: '彩色', glass: '玻璃', mono: '单色'})[phone.iconStyle]}图标</small></span>${icon('next')}</button>
          <button class="list-row" data-action="looks">${rowIco('wand')}<span><strong>我的主题</strong><small>配色、壁纸和图标存成一套，能发给别人</small></span>${icon('next')}</button>
          <div class="field"><span>动效强度${help('跟随系统：按设备和系统是否开启「减少动态效果」决定。\n完整：保留完整弹性过渡、水波和微光效果。\n轻量：减弱模糊、阴影、粒子和大幅位移，省电更跟手，仍保留按压、开关和完成反馈。')}</span><div class="segmented" style="margin:0">${[['system', '跟随系统'], ['full', '完整'], ['light', '轻量']].map(([key, label]) => `<button type="button" data-action="motion-level" data-value="${key}" aria-pressed="${(s.general.motionLevel || 'system') === key}">${label}</button>`).join('')}</div></div>
          ${toggle('wallpaperMotion', '动态壁纸', s.general.wallpaperMotion !== false, '内置壁纸会慢慢动起来：晴空飘云、夜里星星闪烁和流星、水感晴空的泡泡和夜里的极光、青草信笺的落叶和夜里的萤火虫、樱色的花瓣。用自己的照片当壁纸时不动；系统开启「减少动态效果」时也保持静止。控制中心里也能开关。')}
          ${toggle('lockOnOpen', '打开时显示锁屏', phone.lockOnOpen, '锁屏可随时跳过，是插件内的外观，不是手机安全锁。想看一眼锁屏，点控制中心里的「锁屏」。')}
        </div>`
      + groupTitle('正文')
      // 正文语音 / 正文出图 / 整篇朗读 / 正文和手机: 2×2 Bento status tiles, zero duplicate list rows.
      + `<div class="set-bento">
          ${bentoTile('voice-sheet', 'wave', '正文语音', voiceNote(s), s.general.voiceEnabled !== false)}
          ${bentoTile('draw-sheet', 'image', '正文出图', drawNote(s), !!s.draw.enabled)}
          ${s.general.voiceEnabled !== false ? bentoTile('narration', 'book', '整篇朗读', narrationNote(s), !!s.narration.enabled) : ''}
          ${bentoTile('story-phone', 'chat', '正文和手机', storyLinkNote(s, storyThreads), storyPhoneOn)}
        </div>
        <div class="group">${toggle('voiceIsland', '台词小窗', s.general.voiceIsland === true, '在酒馆页面上浮一个小窗，列出最新一条回复里的台词，点哪句念哪句（再点暂停），「整条」从头念到尾。正文里的声波点不到时（比如手机上在看视觉小说，立绘盖住了正文）、或者想按自己的节奏一句句听时打开。可以拖到不挡视线的地方；✕ 收起到下一条回复。')}</div>
        <details data-group="voice-more"><summary>更多<small class="fold-note">摘要美化、标签、按钮、声波、音量</small></summary><div class="fold-body">
          ${toggle('summaryCard', '正文摘要美化（杂志版）', s.general.summaryCard !== false, '自动把正文里的 <bakemono> 剧情摘要、阶段总结与长期总览渲染成杂志风分栏折叠卡片（新旧 5/6 栏兼容，全局复用一份样式，不污染正文数据）。如果你已在酒馆装了同类正则会自动避让，不冲突；想看原始折叠块可关闭。')}
          ${toggle('shortTags', '使用小手机短标签', s.general.shortTags === true, '新输出使用 i-img、i-tts 和 iphonie。关闭可沿用 img、tts 和 phone。已有楼层始终兼容，自定义格式按预设输出。')}
          ${toggle('hideStoryWaves', '隐藏正文点击按钮', s.general.hideStoryWaves === true, '正文不插入声波、图片操作、音效和音乐按钮，已生成的图片仍显示。楼层工具栏也隐藏。可在小手机的「听取」里播放，在绘图和视觉小说 App 继续操作，适合与美化卡一起使用。')}
          ${toggle('storyTools', '楼层工具按钮', s.general.storyTools !== false, '每层回复右侧的工具按钮，可给这层楼生图、配音或打开视觉小说等。开启「隐藏正文点击按钮」时，楼层工具也会暂时停用。', {disabled: s.general.hideStoryWaves === true})}
          ${toggle('waveformEnabled', '声波动效', s.general.waveformEnabled, '台词旁和手机里的声波随真实音频跳动。系统开启减少动态效果时保持静止。\n\n正文声波的颜色跟随酒馆主题：\n· 虚线小点：这个角色还没配音（斜体色）\n· 淡色：还没生成（正文色）\n· 引号色：已生成，可以播放\n· 引号色加底色：正在播放\n· 下划线色：已经播放过')}
          <div class="field"><div class="meter-label"><span>播放音量</span><output>${Math.round(phone.volume * 100)}%</output></div><input class="slider" type="range" data-field="volume" data-setting-slider="volume" min="0" max="100" value="${Math.round(phone.volume * 100)}" aria-label="播放音量"></div>
        </div></details>`
      + groupTitle('手机')
      + `<div class="group">${toggle('floatingEnabled', '悬浮入口', s.general.floatingEnabled, '在酒馆里显示可以拖动的入口：电脑上是小球，手机上是贴在屏幕边的小方条。点一下展开，再点一次进入手机。')}
          <button class="list-row" data-action="companion">${rowIco('chain')}<span><strong>伴侣后端</strong><small data-companion-note>${esc(companionNote(s, companionHealthSnap))}</small></span>${icon('next')}</button>
          <div class="setting-row"><span class="row-text"><strong>手机分开${help('按角色卡：每张角色卡（群聊是每个群）一部手机：聊天记录、角色记的备忘录、朋友圈、论坛、查手机各管各的，换卡就换手机；联系人只有这张卡的角色、在这张卡剧情里说过话的角色，和在这张卡里手动加的联系人。「我」跟着酒馆给这张卡锁定的人设走。你自己手写的便签、划句收录，以及打开之前就有的聊天和动态没有归属，每张卡都看得到。\n\n按聊天：每个酒馆聊天一部手机。同一张卡开新聊天（重开一个轮回）就是一部新手机：聊天记录、角色记的备忘录、拉黑、朋友圈、论坛、查手机和剧情里出场过的人都从头来，正文也不会再提上一个聊天里的拉黑；回到旧聊天，旧的都还在。你自己手写的便签和划句收录仍跨聊天保留。只标了角色卡的旧内容，仍留在这张卡的第一个手机分区。想查看没有归属的旧记录，可切到「不分开」。\n\n改回不分开，所有东西又会一起显示。')}</strong><small>${space.key ? '现在是' + esc(space.name || '这张角色卡') + (s.chat.partition === 'card' ? ' 的手机' : s.chat.partition === 'chat' ? ' 这个聊天的手机' : '') : '没有打开角色卡'}</small></span><span class="select partition-select">${`<select data-field="partition" aria-label="手机分开">${[['none', '不分开'], ['card', '按角色卡'], ['chat', '按聊天']].map(([k, l]) => `<option value="${k}"${s.chat.partition === k ? ' selected' : ''}>${l}</option>`).join('')}</select>`}</span></div></div>`
      + groupTitle('资料')
      + syncBanner()
      + `<div class="group">${syncRows()}
          <button class="list-row" data-action="backup">${rowIco('download')}<span><strong>备份到文件</strong><small>换设备或误删时能找回</small></span>${icon('next')}</button>
          <button type="button" class="list-row" data-action="restore-sheet">${rowIco('upload')}<span><strong>从文件恢复</strong><small>选一个 ST-iPhonie 备份文件</small></span>${icon('next')}</button>
          <button class="list-row" data-action="storage">${rowIco('layers')}<span><strong>存储空间</strong><small>${used ? '用了 ' + used + ' · ' : ''}语音缓存、清理</small></span>${icon('next')}</button></div>`
      + groupTitle('关于')
      + `<div class="group">
          <button class="list-row" data-action="guide">${rowIco('book')}<span><strong>使用指南与教程</strong><small>5 条起步路线 · 28 个 App 详细板块 · 排障</small></span>${icon('next')}</button>
          <button class="list-row" data-action="about">${rowIco('file')}<span><strong>关于 ST-iPhonie</strong><small>版本与项目说明</small></span>${icon('next')}</button>
        </div>`);
    lockSliders(v.root, ctx.win);
  }

  v.back = () => { if (subPage?.back?.()) return true; if (!appearance && !check && !backup && !restore && !storage && !subPage) return false; subPage?.leave(); subPage = null; appearance = check = backup = restore = null; storage = false; render().catch(e => ctx.notify(e.message)); return true; };
  v.refresh = () => { if (!appearance && !subPage) return render(); };
  v.on('input', '[data-field=volume]', el => { el.previousElementSibling.querySelector('output').textContent = el.value + '%'; });
  /** What the 壁纸与图标 page changes, and what it only shows: the 主题色 wallpaper, the theme's hue. */
  function appearanceOf(p) {
    const theme = cleanTheme(p.customTheme);
    return {wallpaper: p.wallpaper, wallpaperNight: p.wallpaperNight || null, wallSide: 'day', icons: p.icons, iconStyle: p.iconStyle, monoHue: p.monoHue ?? null, theme: p.skin === 'custom' ? theme : null, themeHue: wheelHue(p.skin === 'custom' && theme ? theme.day['accent-btn'] : (skins[p.skin] || skins.sky).preview[2])};
  }
  v.on('input', '[data-mono-hue-range]', el => {
    appearance.monoHue = Number(el.value);
    el.style.setProperty('--thumb', `hsl(${el.value} 70% 55%)`);
    v.root.querySelector('.mono-preview')?.style.setProperty('--mono-hue', el.value);
  });
  v.on('change', '[data-field]', async el => {
    const key = el.dataset.field;
    if (appearance) {
      if (key === 'iconStyle') { appearance.iconStyle = el.value; renderAppearance(); }
      if (key === 'glyph') appearance.icons[el.dataset.iconApp] = el.value === 'default' ? null : {kind: 'glyph', key: el.value};
      return;
    }
    if (key === 'syncEnabled') {
      api.saveSync({enabled: el.checked});
      await render();
      // Off: the copy in the tavern stays unless it is deleted too.
      if (!el.checked && api.syncStatus?.()?.available && await ctx.confirm('也删掉酒馆里的那份吗？', '关掉后小手机不再往酒馆存。酒馆里已经存的聊天记录与记忆、助手会话与记忆、朋友圈、备忘录、书架、外观和相册还在，别的设备打开同步还能读到。点确定会把它们从酒馆删掉；这台设备上的内容不受影响。')) await clearTavernCopy();
      return;
    }
    if (key === 'syncPhoneAppearance') {
      api.saveSync({phoneAppearance: el.checked});
      await render();
      ctx.notify(el.checked ? '已开启：壁纸、配色、图标与小组件将随酒馆同步' : '已关闭外观同步，各设备保留自己的壁纸和音量');
      return;
    }
    if (key === 'syncBookshelfFiles') {
      api.saveSync({bookshelfFiles: el.checked});
      await render();
      ctx.notify(el.checked ? '已开启：50 MB 以内的原书将自动存到酒馆' : '已关闭原书文件同步，仍会同步书架进度与批注');
      return;
    }
    if (key === 'syncKeyVault') {
      if (el.checked) {
        el.checked = false;
        const st = api.syncStatus?.();
        if (!st?.available) { ctx.notify('在酒馆里打开小手机时才能加密同步密钥', {error: true}); return; }
        if (st.vault?.cryptoAvailable === false) { ctx.notify('加密同步密钥需要 localhost 或 HTTPS 地址打开酒馆', {error: true}); return; }
        if (st.vault?.needsUnlock) openVaultUnlockDialog();
        else openVaultSetupDialog();
      } else {
        const hasRemote = !!api.syncStatus?.()?.vault?.hasRemote;
        const removeRemote = hasRemote && await ctx.confirm('也删除酒馆里的加密密钥吗？', '关闭后不再同步密钥。选「确定」会同时删除酒馆里的 st-iphonie-keys.json；选「取消」则只关闭同步、保留酒馆里的加密备份。这台浏览器里的密钥不会被删除。');
        await api.disableKeyVault({removeRemote});
        await render();
        ctx.notify(removeRemote ? '已关闭加密同步，并删除酒馆里的加密密钥' : '已关闭加密同步密钥');
      }
      return;
    }
    // (正文语音's and 正文出图's switches are in their sheets.)
    if (['summaryCard', 'shortTags', 'hideStoryWaves', 'storyTools', 'voiceIsland', 'floatingEnabled', 'waveformEnabled', 'cacheEnabled', 'wallpaperMotion'].includes(key)) api.updateGeneral({[key]: el.checked});
    else if (key === 'volume') await api.setVolume(Number(el.value) / 100);
    else if (key === 'lockOnOpen') await api.savePhone({lockOnOpen: el.checked});
    else if (key === 'partition') { api.saveChatOptions({partition: el.value}); ctx.notify({card: '已按角色卡分开', chat: '已按聊天分开：开新聊天就是一部新手机'}[el.value] || '已关闭分区，所有内容一起显示'); }
    if (key === 'hideStoryWaves') v.root.querySelector('[data-field="storyTools"]').disabled = el.checked;
  });
  v.on('input', '[data-field=backup-password],[data-field=backup-again],[data-field=restore-password]', el => {
    if (el.dataset.field === 'restore-password') { if (restore) restore.password = el.value; return; }
    if (!backup) return;
    backup[el.dataset.field === 'backup-password' ? 'password' : 'again'] = el.value;
    const note = v.root.querySelector('[data-password-note]');
    if (note) note.textContent = passwordNote();
    const go = v.root.querySelector('[data-action=make-backup]');
    if (go) go.disabled = !canBackup();
  });
  v.on('change', '[data-part]', async el => {
    const parts = backup?.parts || restore?.parts;
    if (!parts) return;
    if (el.checked) parts.add(el.dataset.part); else parts.delete(el.dataset.part);
    // The key part brings its password fields in or out.
    if (el.dataset.part === 'keys') { await render(); return; }
    const go = v.root.querySelector('[data-action=make-backup],[data-action=do-restore]');
    if (go) go.disabled = backup ? !canBackup() : !parts.size;
  });
  async function loadBackupFile(file) {
    const info = await api.inspectBackup(file), sum = info.summary;
    const parts = new Set(Object.keys(api.backupParts()).filter(key => key === 'settings' ? sum.settings : sum[key] != null));
    restore = {file, info, parts, replace: false};
    await render();
  }
  function openRestoreSheet() {
    const d = ctx.dialog('从文件恢复', `<div class="group">
        <label class="list-row file-button">${icon('upload')}<span><strong>选择备份文件</strong><small>从设备选一个 .json 备份文件</small></span>${icon('next')}<input type="file" data-backup-file aria-label="选择备份文件"></label>
      </div>
      <details class="tool-fold" data-group="restore-alt"><summary>其他恢复方式<small class="fold-note">点不开选文件时用</small></summary><div class="fold-body">
        <div class="setting-row"><span class="row-text"><strong>为什么点不开选文件？${help('Fully Kiosk 等全屏/内置浏览器默认拦截网页调起系统文件选择器。\n\n· Fully Kiosk：在设置 → Web Content Settings 开启 Enable File Upload（PLUS 功能）并允许存储权限。\n· 免费版也可先在 Chrome / Edge 打开同一酒馆恢复，再开启「保存到酒馆」，回到本浏览器自动同步。\n· 或直接用下方「从酒馆目录读取」/「粘贴备份内容」恢复。')}</strong><small>Fully Kiosk 等浏览器说明</small></span></div>
        ${field('从酒馆目录读取', input('alt-file', '', 'text', 'data-alt-file placeholder="例如 ST-iPhonie-备份.json"'), '支持大备份。把备份文件放进酒馆的 data/你的用户名/user/files/（单用户为 data/default-user/user/files/），填入文件名直接读取。')}
        <div class="actions">${btn('alt-tavern', icon('download') + '读取酒馆目录备份', 'primary', 'data-alt-load="tavern"')}</div>
        ${field('粘贴备份内容', textArea('alt-json', '', 'rows="4" data-alt-json placeholder="在此粘贴备份 JSON 内容…"'), '适合中小备份。用文件管理器或记事本打开 .json 文件，全选复制后贴在下面。')}
        <div class="actions">${btn('alt-paste', icon('file') + '解析粘贴的内容', 'secondary', 'data-alt-load="paste"')}</div>
      </div></details>`);
    d.body.addEventListener('change', async e => {
      const el = e.target.closest?.('[data-backup-file]');
      const file = el?.files?.[0];
      if (!file) return;
      el.disabled = true;
      try {
        await loadBackupFile(file);
        d.close();
      } catch (error) { ctx.notify(error.message, {error: true}); }
      finally { if (el.isConnected) { el.value = ''; el.disabled = false; } }
    });
    d.body.addEventListener('click', async e => {
      const b = e.target.closest('button[data-alt-load]');
      if (!b || b.disabled) return;
      const mode = b.dataset.altLoad;
      try {
        await v.busy(b, async () => {
          if (mode === 'tavern') {
            const rawName = String(d.body.querySelector('[data-alt-file]')?.value || '').trim();
            if (!rawName) throw Error('先填写放在酒馆 files 目录里的备份文件名');
            if (/[\\/]|\.\./.test(rawName)) throw Error('只填文件名即可，不要带路径斜杠');
            const fetcher = ctx.win?.fetch?.bind(ctx.win) || globalThis.fetch;
            if (typeof fetcher !== 'function') throw Error('当前环境不支持读取酒馆文件');
            const candidates = /\.json$/i.test(rawName) ? [rawName] : [rawName, rawName + '.json'];
            let res = null;
            for (const name of candidates) {
              const r = await fetcher('/user/files/' + encodeURIComponent(name), {cache: 'no-store'});
              if (r.ok) { res = r; break; }
              if (r.status !== 404) throw Error(`读取酒馆里的 ${name} 失败（${r.status}）`);
            }
            if (!res) throw Error(`在酒馆 user/files 里没找到「${rawName}」，请确认文件已放进去且名字完全一致`);
            const blob = await res.blob();
            await loadBackupFile(blob);
            d.close();
            return;
          }
          if (mode === 'paste') {
            const text = String(d.body.querySelector('[data-alt-json]')?.value || '').trim();
            if (!text) throw Error('先粘贴备份文件里的 JSON 内容');
            const BlobCtor = globalThis.Blob || ctx.win?.Blob;
            await loadBackupFile(new BlobCtor([text], {type: 'application/json'}));
            d.close();
          }
        });
      } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }
  v.on('change', '[data-personal-file]', async el => {
    const file = el.files?.[0], target = appearance;
    if (!file || !target) return;
    el.disabled = true;
    try {
      const photo = await api.addPhoto({name: file.name, blob: file});
      if (appearance !== target) return;
      if (el.dataset.personalFile === 'wallpaper') {
        if (target.wallSide === 'night') target.wallpaperNight = {kind: 'photo', photoId: photo.id};
        else target.wallpaper = {kind: 'photo', photoId: photo.id};
      } else target.icons[el.dataset.app] = {kind: 'photo', photoId: photo.id};
      await render();
    } finally { if (el.isConnected) { el.disabled = false; el.value = ''; } }
  });
  v.on('click', '[data-action]', async el => {
    switch (el.dataset.action) {
      case 'theme': await api.savePhone({theme: el.dataset.value}); await render(); break;
      case 'motion-level': api.updateGeneral({motionLevel: el.dataset.value}); await render(); break;
      case 'voice-sheet': voiceSheet(); break;
      case 'draw-sheet': drawSheet(); break;
      case 'narration': narrationSheet(); break;
      case 'story-phone': storyPhoneSheet(); break;
      case 'companion': openCompanionSheet(ctx, {onChanged: h => { companionHealthSnap = h; render(); }}); break;
      // A skin brings its own wallpaper, unless a personal photo is the wallpaper.
      case 'skin': {
        const p = await api.getPhone(), key = el.dataset.value, first = key === 'custom' && !p.customTheme, again = key === 'custom' && p.skin === 'custom';
        if (!again) await api.savePhone({skin: key, ...(first ? {customTheme: deriveTheme({name: '我的配色', ...THEME_PRESETS[0]})} : {}), ...(p.wallpaper.kind === 'builtin' ? {wallpaper: {kind: 'builtin', key}} : {})});
        // The first time there is nothing of one's own yet, and tapped again it can only mean this: to the colours.
        if (first || again) { subPage = themes; await themes.start(); } else await render();
        break;
      }
      case 'edit-theme': subPage = themes; await themes.start(); break;
      case 'looks': {
        if (!looks) { const {looksPage} = await import('./looks.js'); looks = looksPage({ctx, v}); }
        subPage = looks;
        await looks.start();
        break;
      }
      case 'appearance': { const p = await api.getPhone(); appearance = appearanceOf(p); await render(); break; }
      case 'mono-way': {
        const way = el.dataset.value;
        appearance.monoHue = way === 'grey' ? null : way === 'theme' ? 'theme' : typeof appearance.monoHue === 'number' ? appearance.monoHue : 210;
        renderAppearance();
        break;
      }
      case 'wall-side': appearance.wallSide = el.dataset.value === 'night' ? 'night' : 'day'; renderAppearance(); break;
      case 'wallpaper':
        if (appearance.wallSide === 'night') appearance.wallpaperNight = {kind: 'builtin', key: el.dataset.key};
        else appearance.wallpaper = {kind: 'builtin', key: el.dataset.key};
        renderAppearance();
        break;
      case 'night-wall-off': appearance.wallpaperNight = null; renderAppearance(); break;
      // Stop using a photo: back to the skin's own wallpaper, which follows day and night.
      case 'builtin-wallpaper': { const p = await api.getPhone(); await api.savePhone({wallpaper: {kind: 'builtin', key: p.skin || 'sky'}}); await render(); ctx.notify('已换回主题壁纸'); break; }
      case 'photo-off': { const p = await api.getPhone(); appearance.wallpaper = {kind: 'builtin', key: p.skin || 'sky'}; await api.savePhone({wallpaper: appearance.wallpaper}); await render(); ctx.notify('已换回主题壁纸'); break; }
      case 'photo-delete': {
        const isNight = appearance.wallSide === 'night';
        if (!await ctx.confirm('删除这张照片？', isNight ? '照片会从相册删除，夜间将改为沿用日间壁纸。' : '照片会从相册删除，壁纸换回主题壁纸。')) break;
        const target = appearance, removedPhoto = isNight ? target.wallpaperNight?.photoId : target.wallpaper.photoId;
        if (!removedPhoto) break;
        await api.deletePhoto(removedPhoto);
        if (appearance !== target) break;
        const p = await api.getPhone();
        if (!isNight && (p.wallpaper.kind !== 'builtin' || p.wallpaper.key !== (p.skin || 'sky'))) await api.savePhone({wallpaper: {kind: 'builtin', key: p.skin || 'sky'}});
        const now = await api.getPhone();
        if (appearance) {
          appearance.wallpaper = appearanceOf(now).wallpaper;
          appearance.wallpaperNight = appearanceOf(now).wallpaperNight;
          for (const [app, icon] of Object.entries(appearance.icons)) if (icon?.kind === 'photo' && icon.photoId === removedPhoto) delete appearance.icons[app];
        }
        await render();
        ctx.notify('照片已删除');
        break;
      }
      case 'cancel-appearance': appearance = null; await render(); break;
      case 'save-appearance': await v.busy(el, async () => { const {theme, themeHue, wallSide, ...look} = appearance; await api.savePhone(look); appearance = null; await render(); ctx.notify('外观已应用'); }); break;
      case 'storage': storage = true; await render(); break;
      case 'self-check': case 'run-check': await runCheck(); break;
      case 'open-context-xray': openContextXrayDialog(ctx); break;
      case 'check-go': {
        const target = el.dataset.target;
        if (target === 'storage') { check = null; storage = true; await render(); }
        else if (target) ctx.open(target, undefined, null, {returnTo: {app: 'settings', label: '自检'}});
        break;
      }
      case 'backup': backup = {parts: new Set(Object.keys(api.backupParts()).filter(part => part !== 'keys')), password: '', again: ''}; await render(); break;
      case 'restore-sheet': openRestoreSheet(); break;
      case 'sync-quick-enable':
        api.saveSync({enabled: true, phoneAppearance: true, hintDismissed: true});
        await render();
        ctx.notify('已开启「保存到酒馆」与外观同步，正在自动保存资料');
        break;
      case 'sync-dismiss-hint':
        api.saveSync({hintDismissed: true});
        await render();
        break;
      case 'vault-setup': openVaultSetupDialog(); break;
      case 'vault-unlock': openVaultUnlockDialog(); break;
      case 'vault-change-password': openVaultChangePasswordDialog(); break;
      case 'vault-clear':
        if (await ctx.confirm('删除酒馆里的加密密钥？', '只会删除酒馆目录中的 st-iphonie-keys.json，当前浏览器里的密钥不受影响。')) {
          await api.clearKeyVault();
          await render();
          ctx.notify('已删除酒馆里的加密密钥');
        }
        break;
      case 'sync-clear': if (await ctx.confirm('删除酒馆里的那份？', '酒馆里存的聊天、相册、书架、外观、音乐、画画的作品和加密密钥都会删掉，别的设备再同步时就读不到了。这台设备上的内容不受影响；同步开着的话，之后会重新存一份。')) await clearTavernCopy(); break;
      case 'sync-now': {
        const st = await api.syncNow();
        const r = st.lastResult || {};
        const baseMsg = r.pulled?.length || r.merged?.length
          ? '已读取别的设备的新内容' + (r.pushed?.length ? '，也保存了这里的改动' : '')
          : r.pushed?.length ? '已保存到酒馆' : '已经是最新的了';
        const vault = st.vault || api.syncStatus?.()?.vault || {};
        const vaultHint = !st.keyVault && !vault.hasRemote ? '（API 密钥需开启下方「加密同步密钥」才会随酒馆同步）' : '';
        ctx.notify(baseMsg + vaultHint);
        await render();
        break;
      }
      case 'make-backup':
        await v.busy(el, async () => {
          if (!passwordOk()) throw Error(backup.password.length < 6 ? '密码至少 6 位' : '两次输入的密码不一样');
          const parts = [...backup.parts], password = backup.parts.has('keys') ? backup.password : '';
          let out;
          try {
            out = await api.exportBackup(parts, {password});
          } catch (error) {
            if (error?.code !== 'MISSING_VN_FILES' || !error.missingFiles?.length) throw error;
            const lines = error.missingFiles.slice(0, 6).map(item => `· ${item.owner}（${item.path}）`);
            if (error.missingFiles.length > 6) lines.push(`· 等共 ${error.missingFiles.length} 个文件`);
            const go = await ctx.confirm(
              '部分立绘或模型已不在酒馆里',
              `以下引用对应的文件已丢失：\n${lines.join('\n')}\n\n是否跳过这些缺失文件，把其余完好的立绘、模型和全部勾选数据打包进备份？`,
            );
            if (!go) return;
            out = await api.exportBackup(parts, {password, skipMissing: true});
          }
          const skipNote = out.skipped?.length ? `，已跳过 ${out.skipped.length} 个缺失文件` : '';
          ctx.notify(`已下载 ${await saveFile(ctx.doc, out.blob, out.name)}（${size(out.blob.size)}${skipNote}）`);
        });
        break;
      case 'restore-mode': restore.replace = el.dataset.value === 'replace'; await render(); break;
      case 'do-restore': {
        const {replace, parts, file} = restore;
        if (parts.has('keys') && !restore.password) { ctx.notify('要取出密钥，先输入备份时设的密码（不需要密钥的话，把「密钥」关掉）'); break; }
        const sure = await ctx.confirm(replace ? '替换成备份里的内容？' : '恢复备份？', replace ? '选中的内容会先被清空，再换成备份里的。这一步不能撤销，想留着现在的内容可以先备份一次。' : '现在的内容会保留，备份里同一条会覆盖现在的；设置和预设会整体换成备份里的。');
        if (!sure) break;
        const done = await v.busy(el, () => api.importBackup(file, {parts: [...parts], replace, password: restore.password || ''}));
        restore = null;
        await render();
        ctx.notify('已恢复：' + (restored(done) || '没有内容'));
        break;
      }
      case 'copy-report': {
        const text = check?.report?.text || '';
        try {
          if (!await copyText(ctx.win, text)) throw Error('copy');
          markActionDone(el, {win: ctx.win});
          ctx.notify('已复制报告');
        }
        catch { const box = v.root.querySelector('.report-text'); if (box) { box.open = true; box.querySelector('textarea')?.select(); } ctx.notify('没能自动复制，请在下面的报告原文里手动复制'); }
        break;
      }
      case 'save-report': {
        const text = check?.report?.text || '', stamp = new Date().toLocaleString('zh-CN', {hour12: false}).replace(/[/:]/g, '-');
        await v.busy(el, async () => ctx.notify('已下载 ' + await saveFile(ctx.doc, new Blob([text], {type: 'text/plain;charset=utf-8'}), `ST-iPhonie 自检 ${stamp}`)));
        break;
      }
      case 'vibes-compact':
        if (await ctx.confirm('压缩 Vibe 原图？', 'Vibe 里存的原图会缩到长边 1024、存成 JPEG，一张从一两 MB 变成一两百 KB。已经编码过的模型照常用、不花 Anlas；以后换模型或换提取信息量重新编码时用的是缩小后的图，效果基本一样。导出的 .naiv4vibe 也是缩小后的图。')) {
          const r = await v.busy(el, () => api.compactVibes());
          await render();
          ctx.notify(r.count ? `压缩了 ${r.count} 张，从 ${size(r.before)} 变成 ${size(r.after)}` : '都已经是小图了');
        }
        break;
      case 'clear-drawn': {
        const key=await menu(ctx,'清理相册照片',[{key:'unkept',icon:'trash',label:'清理未收藏的散图',note:'保留收藏、自建相簿及头像、壁纸、表情包等使用中的图片'},{key:'drawn',icon:'image',label:'按来源清除绘图副本',note:'包含收藏或相簿内的绘图；头像、壁纸、表情包等使用中的图片会自动保留',danger:true}]);
        if(key==='unkept')await photoCleanup(ctx,render);
        else if(key==='drawn')await clearDrawn();
        break;
      }
      case 'pack-old':
        await packOld();
        break;
      case 'clear-chat-pictures':
        if (await ctx.confirm('清除当前聊天的正文图片？', '图片文件会从酒馆删除，出图标签还在，之后可以点“点击生成”重新画。相册里的副本不受影响。')) { const r = await v.busy(el, () => api.clearChatPictures()); await render(); ctx.notify(`已清除 ${r.count} 张` + (r.failed ? `，${r.failed} 张没删掉` : '')); }
        break;
      case 'clear-cache':
        if (await ctx.confirm('清理语音缓存？', '正在播放的音频会停止，收藏和其他资料会保留。')) { await v.busy(el, () => api.clearCache()); await render(); ctx.notify('语音缓存已清理'); }
        break;
      case 'guide': {
        if (!guide) {
          const {guidePage} = await import('./guide.js');
          guide = guidePage({ctx, v, onSelfCheck: () => { subPage?.leave(); subPage = null; runCheck(); }, onExitSettings: () => { subPage?.leave(); subPage = null; render().catch(e => ctx.notify(e.message)); }});
        }
        subPage = guide;
        await guide.start();
        break;
      }
      case 'about': ctx.help('ST-iPhonie\n酒馆里的小手机：聊天与朋友圈、角色配音与听取、正文出图（NovelAI、通用生图、ComfyUI）、视觉小说、书架文字剧场、剧情摘要树与手账、音效混音台、绘本、音乐、衣柜与离线大小游戏。\n\n密钥和本地资料保存在当前浏览器与酒馆地址。状态栏的信号和电量是装饰。语音只在你点击播放或试听后生成。'); break;
    }
  });
  render().catch(e => ctx.notify(e.message));
  return v;
}
