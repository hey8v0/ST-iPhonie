import {storyDrawSource, storyRefCandidates, activeStyle, pickRandomStyle, DRAW_PROMPT_LIMITS} from './core/draw.js';
import {FAVORITES} from './core/albums.js';
import {findChatScroller, preserveChatScroll} from './host-scroll.js';
import {replacePicture,storyPickerContext} from './ui/replace-picture.js';
import {replyBody, replyRevision, hasCompletionTag} from './core/reply-revision.js';
import {storyScope, skippedRanges, mapStory, cleanBody, cleanSkip, NARRATION_BODY, NARRATION_SKIP} from './core/story-scope.js';
// In-chat pictures: fills the placeholders left by <img>…</img> tags, generates them with NovelAI,
// uploads the result to the tavern's image folder and remembers it on the message (message.extra.sttts_pics),
// so every device that opens the chat sees the same picture.
//
// A finished picture shows only the image. One tap folds it to a line of text (and back); a double tap opens the
// viewer, which holds everything else: 收藏, the versions
// (‹ ›), the parameters (参数), redraw (also with the prompt changed first), open in the drawing app, fold and delete.
//
// Each tag keeps every version it was drawn in: {versions: [{url, seed, width, height, …}], index}.
// Redrawing adds a version (the old ones stay for comparison); deleting removes the shown version and its file.
// When the last version is deleted the record becomes {removed: true, versions: []}, so it is not drawn again
// automatically. Older records ({url, seed, …}) read as a single version.
import {storyReply} from './core/outgoing.js';
import {tavernPicture, sizeFor, parsePictures, pictureInputs, paragraphs, planRequest, planLength, tagTextRequest, tagTextAnswer, insertPlanned, withoutPictures, sameExact, suggestRequest, writeRequest, promptLength, readSuggestion, selectionRequest, selectionBlock, budgetNumbers, fillUpRequest, sameName, sentenceCount, PIC_MARK_RE, unmarkPictures} from './core/draw.js';
import {tokenBudget, loadCounter, countField, tagCost, estimateTokens} from './core/tokens.js';
import {editTags} from './host-ask.js';
import {downloadAction} from './download.js';
import {plainStory, activeChatPreset} from './core/chat.js';
import {worldInfoFor, loreOptions} from './host-lore.js';
import {voicePlanBody, emptyVoiceBody, voicePlanRequest, combinedRequest, voicedRows, insertVoiced, audioPlanRequest, withAudio, audioSection, insertAudio, scanVoiceCandidates, analyzeVoiceCoverage, buildRevoiceProjection, resolveRoleLanguage, isStandardChineseLanguage} from './core/voice-plan.js';
import {knownFormats, builtinVoiceFormat, DEFAULT_FORMAT, parseDialogue} from './core/protocol.js';
import {parseBgm} from './core/music.js';
import {parseSounds} from './core/sounds.js';
import {withPhone, phoneSection} from './core/chat.js';
import {TIER_NAMES, NAI_MODEL_NAMES, isV5, takesReference} from './core/novelai.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const versionsOf = record => !record ? [] : Array.isArray(record.versions) ? record.versions : record.url ? [{...record}] : [];

/**
 * voice: 回复后单独配音 ({wanted(), has(text), rules(), format()}): whether it is on, whether a reply already has its
 * lines voiced, the voice preset's prompt for the speakers and its 台词格式. Without it replies are never voiced here.
 */
// the viewer (image-viewer.js) is loaded the first time a picture is opened, not with the tavern
let viewerLoad = null;
const viewerCode = () => viewerLoad ||= import('./image-viewer.js').catch(error => { viewerLoad = null; throw error; });
export function createPictureHost({context, redrawMessage = (id, message) => context().updateMessageBlock?.(id, message), settings, backend, marker, scheduleRender, openDraw, notice, voice = null, phone = null, audio = null, speakers = () => [], voiced: lined = () => {}, wardrobeTags = () => null, wardrobeReady = () => Promise.resolve(null)}) {
  const storyLooks = new WeakMap(), parsedPics = new WeakMap();
  function messagePics(message) {
    const raw = message?.mes || '';
    if (!/(?:<|&lt;)(?:i-img|img)\b/i.test(raw)) return [];
    const hit = parsedPics.get(message);
    if (hit?.raw === raw) return hit.tags;
    const tags = parsePictures(raw);
    parsedPics.set(message, {raw, tags});
    return tags;
  }
  function appearanceEvents(message, text, skip) {
    if (!text?.includes('外貌变化')) return [];
    const cached = storyLooks.get(message);
    if (cached?.text === text && cached.skip === skip) return cached.events;
    const skipped = skippedRanges(text, skip, []);
    const events = parsePictures(text).filter(tag => tag.spec?.appearanceChanges?.length &&
      !skipped.some(([from, to]) => from < tag.start && tag.start < to));
    storyLooks.set(message, {text, skip, events});
    return events;
  }
  let lastRandomStyleId = '';
  function chooseStyle(curDraw) {
    if (curDraw?.randomStyle === true && (curDraw.styles?.length || 0) >= 2) {
      const avoidId = lastRandomStyleId || activeStyle(curDraw)?.id || '';
      const picked = pickRandomStyle(curDraw, {avoidId});
      if (picked?.id) lastRandomStyleId = picked.id;
      return {style: picked, override: picked};
    }
    return {style: activeStyle(curDraw), override: null};
  }
  function inputsFor(s, tag, text = '', message = null, styleOverride = null) {
    const appearanceChanges = [];
    if (message && s.routes.some(r => r.storyAppearance === true)) {
      const chat = context()?.chat || [], end = chat.indexOf(message), skip = s.narration?.skip;
      for (let i = 0; i < end; i++) {
        const earlier = chat[i];
        if (!earlier || earlier.is_user || earlier.is_system) continue;
        for (const event of appearanceEvents(earlier, earlier.mes, skip)) appearanceChanges.push(...event.spec.appearanceChanges);
      }
      for (const event of appearanceEvents(message, text, skip)) {
        if (event.start >= tag.start) break;
        appearanceChanges.push(...event.spec.appearanceChanges);
      }
    }
    return pictureInputs(s, tag, text, {wardrobeTags: wardrobeTags?.(), appearanceChanges, styleOverride});
  }
  const jobs = new Map(); // queue key -> {state: 'generating'|'error', message}
  const folds = new Map(); // `${id}:${hash}` -> true/false, this session's fold choice per picture
  // The latest single tap on a picture: {key, id, message, tag, was, at, rect, timer, done}. It folds or unfolds the
  // picture after DOUBLE_TAP unless a second tap comes first. A slower second tap lands where the picture was before
  // it changed size, so one inside the old spot within SLOW_TAP still counts: the fold is put back and the viewer opens.
  let first = null;
  const DOUBLE_TAP = 400, SLOW_TAP = 800;

  const stored = (message, hash) => message?.extra?.sttts_pics?.[hash] || null;
  /** The version on screen, with its position: {…version, index, count}; null when there is none. */
  function shown(message, hash) {
    const record = stored(message, hash), list = versionsOf(record);
    if (!list.length) return null;
    const index = Math.min(list.length - 1, Math.max(0, Number.isInteger(record.index) ? record.index : list.length - 1));
    return {...list[index], index, count: list.length};
  }
  function keep(message, hash, list, index) {
    message.extra ??= {};
    message.extra.sttts_pics ??= {};
    message.extra.sttts_pics[hash] = list.length ? {versions: list, index: Math.min(list.length - 1, Math.max(0, index))} : {removed: true, versions: [], at: Date.now()};
  }
  const normPicChatId = value => String(value ?? '').replace(/\.jsonl$/i, '');
  const samePicChatId = (a, b) => normPicChatId(a) === normPicChatId(b);
  const jobKey = (id, tag) => `pic:${normPicChatId(context()?.getCurrentChatId?.() ?? context()?.chatId)}:${id}:${tag.hash}`;
  const saveSoon = () => (context().saveChatDebounced || context().saveChat)?.();

  // The queue changes often (positions, retry countdowns): redraw only messages with active picture jobs.
  let hadActivePicJobs = false;
  backend.subscribe?.(event => {
    if (event.type !== 'draw' || !event.queue) return;
    const ids = [...jobs.keys()].map(k => Number(String(k).split(':').at(-2))).filter(Number.isInteger);
    if (ids.length) { hadActivePicJobs = true; scheduleRender(ids); }
    else if (hadActivePicJobs) { hadActivePicJobs = false; scheduleRender(); }
  });
  // 收藏 in the viewer: which album photos have the heart, read when it opens. A picture of the story has its copy in the
  // album (generate), or gets one when it is first given the heart.
  let hearts = new Set();
  /** The picture's copy in the album: the one it knows; else one of the same seed; else made from the tavern's file. */
  async function albumCopy(message, tag, list, index) {
    const version = list[index];
    if (version.photoId && await backend.library.getPhoto(version.photoId).catch(() => null)) return version.photoId;
    const named = version.seed >= 0 ? (await backend.library.listPhotos()).find(row => String(row.name).startsWith(`chat-${version.seed}.`)) : null;
    let id = named?.id;
    if (!id) {
      const response = await fetch(version.url);
      if (!response.ok) throw Error('读不到这张图的文件（' + response.status + '）');
      const blob = await response.blob();
      id = (await backend.mutateLibrary('photos', 'addPhoto', {name: `chat-${version.seed >= 0 ? version.seed : Date.now()}.${/webp/.test(blob.type) ? 'webp' : /jpe?g/.test(blob.type) ? 'jpg' : 'png'}`, blob, info: pictureInfo(version, tag).filter(row => row[1] !== undefined && row[1] !== null && row[1] !== '')})).id;
    }
    version.photoId = id;
    keep(message, tag.hash, list, shown(message, tag.hash)?.index ?? index);
    saveSoon();
    return id;
  }
  /** The heart of one version, given or taken away. */
  async function toggleHeart(message, tag, list, index) {
    const was = !!list[index]?.photoId && hearts.has(list[index].photoId), id = await albumCopy(message, tag, list, index);
    await backend.favoritePhotos([id], !was);
    if (was) hearts.delete(id); else hearts.add(id);
  }

  async function upload(blob, name, folder = context().name2 || 'ST-iPhonie') {
    const ctx = context();
    const base64 = await backend.base64(blob);
    const response = await fetch('/api/images/upload', {
      method: 'POST', headers: ctx.getRequestHeaders(),
      body: JSON.stringify({image: base64, format: ({'image/jpeg':'jpg','image/webp':'webp'})[blob.type] || 'png', ch_name: folder, filename: String(name).replace(/\./g, '_')})
    });
    if (!response.ok) throw Error('图片已生成，但上传到酒馆失败（' + response.status + '）');
    return tavernPicture((await response.json()).path);
  }
  /** Deletes a picture file from the tavern's image folder. A file that is already gone counts as deleted. */
  async function removeFile(url) {
    if (!url) return;
    const response = await fetch('/api/images/delete', {method: 'POST', headers: context().getRequestHeaders(), body: JSON.stringify({path: url})});
    if (!response.ok && response.status !== 404) throw Error('没能从酒馆删除图片文件（' + response.status + '）');
  }

  /** Asks before spending Anlas (or paying for a GPT picture). Returns 'free', 'paid' or false (declined, or no key). params: the picture's, when they are its own; who: the other plugin asking. */
  async function allowed(interactive, params, who = '', refs = [], batchNote = '') {
    if (!backend.drawReady()) { if (interactive) notice(backend.drawMissing() + '，请在小手机的引擎卡包里填写'); return false; }
    const engine = settings().draw.engine;
    // Through a relay counted as Opus, a subscription it does not pass on is expected, not worth a notice.
    if (engine === 'nai') try { await backend.naiSubscription(); } catch (error) { const relay = settings().draw.relay; if (!relay.url&&interactive)notice(error.message);else backend.reportDiagnostic?.('绘图订阅查询',{message:error.message,drawStillAvailable:true},'warn'); }
    const quote = backend.drawQuote(params, {refs});
    if (quote.free === true) return 'free';
    if (!interactive) return false;
    const why = (who ? `「${who}」想用小手机画一张图。\n` : '') + (engine === 'gpt' ? '通用生图每张都要花钱（按所连接口的价格）。' : quote.free === null ? '暂时读不到 NovelAI 订阅信息，无法确认是否免费。' : '按当前参数和订阅，这张图会扣 Anlas。');
    const note = batchNote || (quote.referenceAnlas ? `参考图额外 +${quote.referenceAnlas} Anlas。` : '');
    return globalThis.confirm([why, note, '确定要生成吗？'].filter(Boolean).join('\n')) ? 'paid' : false;
  }

  /**
   * A picture another plugin asks for (host-public.js), drawn like one in the story: the engine, the 画风, the looks of the people
   * named. One that costs is asked about first; with ask: false it is refused. It goes in the album, and in the tavern's files for
   * its address. signal: an AbortSignal, to take it back.
   */
  async function drawFor({prompt, negative, characters = [], size, seed, ask = true, signal, from}) {
    const words = String(prompt ?? '').trim(), who = String(from ?? '').trim().slice(0, 40);
    if (!words) throw Object.assign(Error('请先写提示词'), {code: 'NO_PROMPT'});
    if (words.length > DRAW_PROMPT_LIMITS.picturePrompt) throw Object.assign(Error(`提示词超出上限（当前 ${words.length} 字符，上限 ${DRAW_PROMPT_LIMITS.picturePrompt} 字符）`), {code: 'PROMPT_TOO_LONG'});
    const unwanted = String(negative ?? '').trim();
    if (unwanted.length > DRAW_PROMPT_LIMITS.picturePrompt) throw Object.assign(Error(`负面提示词超出上限（当前 ${unwanted.length} 字符，上限 ${DRAW_PROMPT_LIMITS.picturePrompt} 字符）`), {code: 'PROMPT_TOO_LONG'});
    if (!backend.drawReady()) throw Object.assign(Error(backend.drawMissing()), {code: 'NOT_READY'});
    const s = settings(), own = {...sizeFor(s.draw.params, size), ...(Number.isInteger(seed) && seed >= 0 ? {seed} : {})};
    await wardrobeReady?.().catch(() => null);
    const chosen = chooseStyle(s.draw);
    const inputs = inputsFor({...s, draw: {...s.draw, params: {...s.draw.params, ...own}}}, {prompt: words, characters: characters.map(String), spec: null}, '', null, chosen.override);
    const permission = await allowed(ask, inputs.params, who || '其他插件');
    if (!permission) throw Object.assign(Error(ask ? '这张图要花钱，没有确认' : '这张图要花钱，需要确认后再画'), {code: 'PAID'});
    if (signal?.aborted) throw Object.assign(Error('已取消'), {cancelled: true});
    const key = 'plugin-' + crypto.randomUUID(), stop = () => backend.drawQueue?.cancel(key);
    signal?.addEventListener('abort', stop, {once: true});
    try {
      const result = await backend.generateImage({...inputs, ...(unwanted ? {negative: [inputs.negative, unwanted].filter(Boolean).join(', ')} : {}), ...(chosen.style?.name ? {styleName: chosen.style.name} : {}), allowPaid: permission === 'paid', name: '插件', key, label: `${who || '其他插件'} · ${words.slice(0, 24)}`});
      // The picture is in the album either way: no address is no reason to lose it.
      const url = await upload(result.blob, 'st-iphonie-' + Date.now(), 'ST-iPhonie').catch(() => '');
      return {url, blob: result.blob, photoId: result.photoId, seed: result.seed, width: result.params.width, height: result.params.height, model: result.params.model, engine: result.engine, prompt: result.prompt};
    } finally { signal?.removeEventListener('abort', stop); }
  }

  const referencePlans = new WeakMap(), preparingImages = new Set();
  const noReferences = {refs: [], name: ''};
  function storyReferences(message, tag, inputs) {
    const model = inputs.params?.model;
    const candidates = takesReference(model) ? storyRefCandidates(settings(), tag, inputs) : [];
    let entries = referencePlans.get(message);
    if (!candidates.length) { entries?.delete(tag.hash); return noReferences; }
    if (!entries) referencePlans.set(message, entries = new Map());
    const key = JSON.stringify([model, candidates]);
    const previous = entries.get(tag.hash);
    if (previous?.key === key && (!previous.retryAt || previous.retryAt > Date.now())) return previous;
    const plan = {key, refs: [], name: '', pending: true};
    entries.set(tag.hash, plan);
    plan.ready = (async () => {
      for (const candidate of candidates) {
        const image = await backend.storyReferenceImage(candidate.path, model);
        if (!image) continue;
        plan.refs = [{image, label: candidate.name, kind: 'character', sameOutfit: false, fidelity: .5, strength: isV5(model) ? 1 : .6}];
        plan.name = candidate.name;
        break;
      }
      plan.pending = false;
      if (!plan.name) plan.retryAt = Date.now() + 60000;
      const idx = context()?.chat?.indexOf?.(message);
      scheduleRender(Number.isInteger(idx) && idx >= 0 ? [idx] : undefined);
    })();
    return plan;
  }

  const sameStoryMsg = (a, b) => !!a && !!b && (a === b || (!!b.send_date && a.send_date === b.send_date && a.name === b.name));

  /** Queues one picture. Redrawing adds a version; the earlier versions stay. */
  async function generate(id, tag, {interactive = false, permission = null, valid = null, prepared = null} = {}) {
    const ctx = context(), message = ctx.chat[id], key = jobKey(id, tag), swipe = message?.swipe_id;
    if (!message || preparingImages.has(key) || jobs.get(key)?.state === 'generating' || selectionJobs.has(message)) return;
    const source = storyDrawSource(settings().draw);
    let inputs, plan, current, pickedStyle = null;
    preparingImages.add(key);
    try {
      if (!prepared) {
        await wardrobeReady?.().catch(() => null);
        const live = context().chat[id];
        if (!sameStoryMsg(live, message) || live.swipe_id !== swipe || storyDrawSource(settings().draw) !== source || (valid && !valid()) || selectionJobs.has(message)) return;
      }
      const curDraw = settings().draw;
      const chosen = prepared ? {style: prepared.style || activeStyle(curDraw), override: prepared.style || null} : chooseStyle(curDraw);
      pickedStyle = chosen.style;
      inputs = prepared?.inputs ?? inputsFor(settings(), tag, message.mes, message, chosen.override);
      plan = prepared?.plan ?? storyReferences(message, tag, inputs);
      current = () => {
        const live = context().chat[id];
        return sameStoryMsg(live, message) && live.swipe_id === swipe && storyDrawSource(settings().draw) === source &&
          (!plan.refs.length || settings().draw.storyNaiRef === true) && (!valid || valid()) &&
          (permission !== 'free' || backend.drawQuote(inputs.params, {refs:plan.refs}).free === true);
      };
      await plan.ready;
      if (!current()) return;
      permission ??= await allowed(interactive, inputs.params, '', plan.refs);
      if (!permission || !current() || selectionJobs.has(message)) return;
    } finally { preparingImages.delete(key); }
    jobs.set(key, {state: 'generating', engine: settings().draw.engine});
    scheduleRender([id]);
    try {
      const result = await backend.generateImage({...inputs, refs: plan.refs, ...(pickedStyle?.name ? {styleName: pickedStyle.name} : {}), allowPaid: permission === 'paid', valid: current, name: 'chat', key, label: '正文图片 · ' + tag.prompt.slice(0, 24)});
      const url = await upload(result.blob, 'st-iphonie-' + Date.now());
      // Only store the picture when the same message is still there with this tag (tolerating setChatMessages object clones).
      const now = context().chat[id];
      if (sameStoryMsg(now, message) && now.swipe_id === swipe && parsePictures(now.mes).some(t => t.hash === tag.hash)) {
        const list = versionsOf(stored(now, tag.hash));
        list.push({url, photoId: result.photoId, seed: result.seed, width: result.params.width, height: result.params.height, model: result.params.model, steps: result.params.steps, prompt: tag.prompt, characters: inputs.names, referenceRole: plan.name, ...(pickedStyle?.name ? {styleName: pickedStyle.name} : {}), at: Date.now()});
        keep(now, tag.hash, list, list.length - 1);
        await context().saveChat();
        if (settings().general.hideStoryWaves) redrawMessage(id, now);
      }
      referencePlans.get(message)?.delete(tag.hash);
      jobs.delete(key);
    } catch (error) {
      if (error.cancelled) jobs.delete(key); else { jobs.set(key, {state: 'error', message: error.message}); if (settings().general.hideStoryWaves) notice(error.message); }
    }
    scheduleRender([id]);
  }

  const planning = new Set(), selectionJobs = new WeakSet();
  /** Who the rules may name: the open card's people and who speaks now (core/draw.js drawCast). */
  const castNow = () => backend.drawCast?.(speakers(), {strict: true}) ?? [];
  /** 世界书 for planning pictures: what the tavern would turn on for this story, through the phone's choice of books. */
  async function storyLore(prior, source) {
    const preset = activeChatPreset(settings().chat);
    if (preset.lore === false) return '';
    return worldInfoFor(context, {...loreOptions(preset), report: (...args) => backend.reportDiagnostic?.(...args), persona: String(context()?.powerUserSettings?.persona_description || '').slice(0, 1500),
      texts: [...prior.map(m => `${m.name}: ${m.text}`), plainStory(withoutPictures(source), [], settings().narration)]});
  }
  /** The picture planner's request for one reply, with the story's 世界书 and the card's 名单. */
  async function pictureRequest(id, source) {
    const prior = before(id);
    return planRequest(settings(), {message: source, before: prior, only: castNow(), lore: await storyLore(prior, source)});
  }
  /** Earlier messages for the planner: names and plain text, oldest first. */
  function before(id, limit = 2) {
    const chat = context().chat, out = [];
    for (let i = id - 1; i >= 0 && out.length < limit; i--) {
      const m = chat[i];
      if (!m || m.is_system) continue;
      const text = plainStory(withoutPictures(m.mes), [], settings().narration);
      if (text) out.unshift({name: m.name || (m.is_user ? '我' : '角色'), text: text.slice(0, 600)});
    }
    return out;
  }
  const PICTURE_REPLY_LOG_LIMIT = 4000;
  const isLengthFinish = reason => /^(?:length|max_tokens|MAX_TOKENS)$/i.test(String(reason || ''));
  function refinePictureDiag(diag, finishReason = null) {
    const base = diag ? {...diag} : {
      rawReplyLength: 0, paragraphCount: 0, matchedTagCount: 0, incompleteTagCount: 0,
      recoveredOpenCount: 0, skippedHtmlImgCount: 0, parsedBlockCount: 0, validBlockCount: 0,
      insertedCount: 0, rejectedBlocks: [], failureCategory: null, failureReason: null, summary: '',
    };
    base.finishReason = finishReason || base.finishReason || null;
    if (!base.insertedCount && isLengthFinish(base.finishReason) && base.incompleteTagCount > 0 && base.matchedTagCount === 0) {
      base.failureCategory = 'model_truncated';
      base.failureReason = 'length_limit';
      base.summary = '模型输出达到长度上限，出图块闭合前被截断';
    }
    return base;
  }
  function pictureFailureMessage(diag, {retried = false} = {}) {
    switch (diag?.failureCategory) {
      case 'position_mapping_failed':
        return diag.failureReason === 'no_story_paragraphs'
          ? '当前楼层在正文范围与排除规则过滤后没有可插图的正文段落，请检查「设置 → 正文 → 正文范围与排除」或该楼层是否全在状态栏/代码块内'
          : '模型返回了有效画面块，但位置字段无法映射到当前楼层正文段落，可以点「给这层楼生图」再试或查看日志';
      case 'model_truncated':
        return '模型回复在出图块闭合前达到长度上限被截断，未能得到完整画面块，可适当调大文字模型「最长回复」或减少单次出图数量后重试';
      case 'format_parse_failed':
        return '模型返回了出图块标签，但内部结构化字段解析失败，可以点「给这层楼生图」再试；逐画面拒绝原因可在小手机的「日志」App 里看';
      case 'field_validation_failed':
        return '模型返回了出图块，但缺少有效的场景、角色或描述字段，可以点「给这层楼生图」再试；逐画面拒绝原因可在小手机的「日志」App 里看';
      case 'no_tags':
        return retried
          ? '模型连续两次未返回任何 <img> 出图块，可以点这层楼右边的小手机工具按钮「给这层楼生图」再试；模型具体回了什么可以在小手机的「日志」App 里看'
          : '模型未返回任何 <img> 出图块，可以用「给这层楼生图」重试；模型具体回了什么可以在小手机的「日志」App 里看';
      default:
        return retried
          ? '这次没有挑出画面（试了两次），可以点这层楼右边的小手机工具按钮「给这层楼生图」再试；模型具体回了什么可以在小手机的「日志」App 里看'
          : '这次没有挑出画面，可以用「给这层楼生图」重试';
    }
  }
  function pictureDiagnosticPayload(message, reply, diag, extra = {}) {
    const raw = String(reply ?? '');
    const preview = raw.slice(0, PICTURE_REPLY_LOG_LIMIT);
    return {
      message,
      failureCategory: diag?.failureCategory ?? null,
      failureReason: diag?.failureReason ?? null,
      paragraphCount: diag?.paragraphCount ?? 0,
      matchedTagCount: diag?.matchedTagCount ?? 0,
      incompleteTagCount: diag?.incompleteTagCount ?? 0,
      recoveredOpenCount: diag?.recoveredOpenCount ?? 0,
      skippedHtmlImgCount: diag?.skippedHtmlImgCount ?? 0,
      parsedBlockCount: diag?.parsedBlockCount ?? 0,
      validBlockCount: diag?.validBlockCount ?? 0,
      insertedCount: diag?.insertedCount ?? 0,
      rejectedBlocks: diag?.rejectedBlocks ?? [],
      rawReplyLength: diag?.rawReplyLength ?? raw.length,
      replyLogLimit: PICTURE_REPLY_LOG_LIMIT,
      replyLogLength: preview.length,
      replyLogTruncated: raw.length > PICTURE_REPLY_LOG_LIMIT,
      finishReason: diag?.finishReason ?? null,
      ...extra,
      reply: preview,
    };
  }
  /** The pictures of a reply asked for on their own: put in, asked once more when none came out. {text, count, diagnostics} */
  async function planOnce(id, source, valid = () => true) {
    const scope = settings().narration;
    const paras = paragraphs(source, scope);
    if (!paras.length) {
      const diagnostics = refinePictureDiag({
        rawReplyLength: 0, paragraphCount: 0, matchedTagCount: 0, incompleteTagCount: 0,
        recoveredOpenCount: 0, skippedHtmlImgCount: 0, parsedBlockCount: 0, validBlockCount: 0,
        insertedCount: 0, rejectedBlocks: [], failureCategory: 'position_mapping_failed',
        failureReason: 'no_story_paragraphs', summary: '当前楼层在正文范围与排除规则过滤后没有可插图的正文段落',
      });
      backend.reportDiagnostic?.('正文出图', pictureDiagnosticPayload('正文范围过滤后没有可插图的正文段落，未请求模型', '', diagnostics, {
        sourceLength: String(source ?? '').length,
        bodyTags: cleanBody(scope?.body ?? NARRATION_BODY),
        skipRules: cleanSkip(scope?.skip ?? NARRATION_SKIP),
      }), 'warn');
      return {text: source, count: 0, reply: '', diagnostics};
    }
    let last = {text: source, count: 0, reply: '', diagnostics: null};
    for (let round = 0; round < 2 && !last.count; round++) {
      const prompt = await pictureRequest(id, source);
      if (!valid()) throw new DOMException('回复已变化，已取消旧的配图任务', 'AbortError');
      let replyMeta = null;
      const reply = await backend.generateText(context(), {use: 'picture', prompt, trimNames: false, responseLength: planLength(settings(), activeDrawPreset().count), onMeta: m => { replyMeta = m; }});
      if (!valid()) throw new DOMException('回复已变化，旧结果未写入', 'AbortError');
      const planned = insertPlanned(source, reply, settings().narration);
      const diagnostics = refinePictureDiag(planned.diagnostics, replyMeta?.finish || null);
      last = {...planned, diagnostics, reply};
      if (!last.count) {
        const prefix = round ? '又试了一次，仍未得到可用画面' : '本次未得到可用画面，再试一次';
        const msg = diagnostics.summary ? `${prefix}：${diagnostics.summary}` : (round ? '又试了一次，还是没有挑出画面' : '没有挑出画面，再试一次');
        backend.reportDiagnostic?.('正文出图', pictureDiagnosticPayload(msg, reply, diagnostics, {round: round + 1}), 'warn');
      } else if (diagnostics.rejectedBlocks.length > 0 || diagnostics.incompleteTagCount > 0) {
        backend.reportDiagnostic?.('正文出图', pictureDiagnosticPayload(`已插入 ${last.count} 个画面，另有 ${diagnostics.rejectedBlocks.length} 个画面块未采用`, reply, diagnostics, {round: round + 1}), 'info');
      }
    }
    return last;
  }
  const activeDrawPreset = () => { const s = settings(); return s.draw.presets.find(p => p.id === s.draw.activePreset) || s.draw.presets[0]; };
  /**
   * 'separate' mode: after a reply is written, ask the model (its own request) for the picture blocks and put them
   * into the reply after the paragraphs it chose. force: plan again, replacing the blocks already there.
   */
  async function planPictures(id, {force = false} = {}) {
    const ctx = context(), message = ctx.chat[id];
    if (!storyReply(message) || planning.has(id)) return false;
    if (!force && parsePictures(message.mes).length) return false;
    planning.add(id);
    notice('正在给这条回复挑画面……');
    try {
      const raw = message.mes, swipe = message.swipe_id, priorSwipe = message.swipes?.[swipe ?? 0];
      const source = force ? withoutPictures(raw) : raw;
      const {text, count, diagnostics} = await planOnce(id, source, () => { const cur = context().chat[id]; return sameStoryMsg(cur, message) && cur.swipe_id === swipe; });
      const liveTarget = context().chat[id];
      if (!sameStoryMsg(liveTarget, message) || liveTarget.swipe_id !== swipe) return false;
      if (!count) throw Error(pictureFailureMessage(diagnostics, {retried: diagnostics?.failureReason !== 'no_story_paragraphs'}));
      liveTarget.mes = text;
      if (Array.isArray(message.swipes)) message.swipes[message.swipe_id ?? 0] = text;
      try { await ctx.saveChat(); }
      catch (error) {
        if (context().chat[id] === message && message.swipe_id === swipe && message.mes === text) message.mes = raw;
        if (message.swipes?.[swipe ?? 0] === text) message.swipes[swipe ?? 0] = priorSwipe;
        throw error;
      }
      redrawMessage(id, message);
      scheduleRender([id]);
      return true;
    } finally { planning.delete(id); }
  }
  /**
   * 回复后单独配音, and with 回复后单独配图 on too, both in one request: voices the lines of a reply (and puts its
   * pictures in). force: do it again, replacing what is there. Returns what was done: {voiced, pictured}.
   */
  const pendingAnswers = new Map();
  const settledVoice = new WeakMap();
  const scopeKey = () => JSON.stringify([voice?.format(), settings().activePreset, settings().narration?.body, settings().narration?.skip]);
  const voiceKnownFormats = s => (typeof voice?.knownFormats === 'function' ? voice.knownFormats() : knownFormats(s));
  const voiceLanguageOf = s => (typeof voice?.languageOf === 'function' ? voice.languageOf : role => resolveRoleLanguage(role, s));
  const voiceSameLangAll = (s, format) => {
    if (builtinVoiceFormat(format, false) !== DEFAULT_FORMAT) return false;
    if (!isStandardChineseLanguage(s?.general?.defaultLanguage)) return false;
    const routes = Array.isArray(s?.routes) ? s.routes : [];
    return routes.every(r => !String(r?.language || '').trim() || isStandardChineseLanguage(r.language));
  };
  const settledSig = (raw, swipe, scope, key = scopeKey()) => `${swipe ?? 0}\u0001${key}\u0001${replyBody(raw, scope)}`;
  const markVoiceSettled = (message, raw, swipe, scope, key = scopeKey()) => {
    if (!message || typeof message !== 'object') return;
    let set = settledVoice.get(message);
    if (!set) settledVoice.set(message, set = new Set());
    set.add(settledSig(raw, swipe, scope, key));
    if (set.size > 8) set.delete(set.values().next().value);
  };
  const isVoiceSettled = (message, raw = message?.mes, swipe = message?.swipe_id, scope = settings().narration, key = scopeKey()) => {
    const set = message && settledVoice.get(message);
    return !!(set && set.has(settledSig(raw, swipe, scope, key)));
  };
  const stage = (id, state, extra = {}, level = 'info') => backend.reportDiagnostic?.('正文配音与配图', {reply: id, state, ...extra}, level);
  function rememberAnswer(id, entry) {
    pendingAnswers.delete(id); pendingAnswers.set(id, entry);
    while (pendingAnswers.size > 8) pendingAnswers.delete(pendingAnswers.keys().next().value);
  }
  function reusable(id, wantVoice, wantPictures, revoice, wantSounds = false, wantBgm = false, fillOnly = false) {
    const e = pendingAnswers.get(id);
    if (!e || (!!e.revoice !== revoice && e.writtenBody === undefined) || (!!e.fillOnly !== !!fillOnly && e.writtenBody === undefined)
      || Date.now() > e.until || e.key !== scopeKey()
      || wantVoice && !e.wantVoice || wantPictures && !e.wantPictures
      || wantSounds && !e.wantSounds || wantBgm && !e.wantBgm) return null;
    const current = e.revision.current();
    return current && (e.revision.target() || e.writtenBody !== undefined && replyBody(current.mes, e.scope) === e.writtenBody) ? e : null;
  }
  async function planReply(id, {voiced: wantVoice = false, pictured: wantPictures = false, sounded: wantSounds = false, bgmed: wantBgm = false, force = false, phoned = false, revoice = false, fillOnly = false, allowEmpty = false}) {
    const ctx = context(), s = settings(), original = ctx.chat[id];
    const wantAudio = !!(wantSounds || wantBgm);
    if (!storyReply(original) || (!wantVoice && !wantPictures && !wantAudio)) return {voiced: 0, kept: 0, unmatched: 0, rejectedNonDialogue: 0, pictured: 0, bgm: 0, sounds: 0, status: 'idle', written: false};
    if (planning.has(id)) throw Error('这条回复正在处理，请稍后再试');
    planning.add(id);
    const taskParts = [wantVoice ? (fillOnly ? '补标配音' : '配音') : '', wantPictures ? '挑画面' : '', wantAudio ? (wantBgm && wantSounds ? '标注配乐与音效' : wantBgm ? '挑背景音乐' : '标注音效') : ''].filter(Boolean);
    notice(`正在给这条回复${taskParts.join('、')}……`);
    let entry = reusable(id, wantVoice, wantPictures, revoice, wantSounds, wantBgm, fillOnly);
    const skip = () => { stage(id, '未写入：正文、聊天或分支已变化', {}, 'warn'); return {voiced: 0, kept: 0, unmatched: 0, rejectedNonDialogue: 0, pictured: 0, bgm: 0, sounds: 0, skipped: true, status: 'skipped', written: false}; };
    const picturesAllowed = () => !phoned || settings().draw.mode !== 'manual';
    try {
      if (!entry) {
        const scope = structuredClone(s.narration), format = voice?.format(), key = scopeKey();
        const kFormats = voiceKnownFormats(s);
        const revision = replyRevision(context, id, scope, () => backend.closed ? null : backend.space);
        const baseRaw = force && wantPictures ? withoutPictures(original.mes) : original.mes;
        let source = baseRaw, candidates = [];
        if (wantVoice) {
          if (revoice) {
            const proj = buildRevoiceProjection(baseRaw, format, scope, {knownFormats: kFormats});
            source = proj.stripped;
          }
          candidates = scanVoiceCandidates(source, format, scope, {knownFormats: kFormats}).candidates;
        }
        const body = (wantVoice || (!wantPictures && wantAudio)) ? voicePlanBody(source, scope) : null;
        if (body) {
          const rawLength = String(original.mes ?? '').length;
          const reason = !rawLength ? '楼层原文为空' : revoice && body.length === 0 && source !== original.mes
            ? '清除旧配音标签后，正文范围内没有可配音的文字' : emptyVoiceBody;
          stage(id, body.length ? '已检查配音正文' : reason, {
            rawLength, filteredLength: body.length, revoice, fillOnly: !!fillOnly, candidateCount: candidates.length,
            bodyTags: cleanBody(scope?.body ?? NARRATION_BODY), skipRules: cleanSkip(scope?.skip ?? NARRATION_SKIP),
          }, body.length ? 'info' : 'warn');
          if (!body.length) {
            if (phoned || !wantVoice || allowEmpty) return {voiced: 0, kept: 0, unmatched: 0, rejectedNonDialogue: 0, pictured: 0, bgm: 0, sounds: 0, skipped: true, status: 'empty_body', reason, written: false};
            throw Error(reason);
          }
        }
        if (wantPictures && !wantVoice && !wantAudio && !paragraphs(source, scope).length) {
          const diagnostics = refinePictureDiag({
            rawReplyLength: 0, paragraphCount: 0, matchedTagCount: 0, incompleteTagCount: 0,
            recoveredOpenCount: 0, skippedHtmlImgCount: 0, parsedBlockCount: 0, validBlockCount: 0,
            insertedCount: 0, rejectedBlocks: [], failureCategory: 'position_mapping_failed',
            failureReason: 'no_story_paragraphs', summary: '当前楼层在正文范围与排除规则过滤后没有可插图的正文段落',
          });
          backend.reportDiagnostic?.('正文出图', pictureDiagnosticPayload('正文范围过滤后没有可插图的正文段落，未请求模型', '', diagnostics, {
            sourceLength: String(source ?? '').length,
            bodyTags: cleanBody(scope?.body ?? NARRATION_BODY),
            skipRules: cleanSkip(scope?.skip ?? NARRATION_SKIP),
          }), 'warn');
          if (phoned || allowEmpty) return {voiced: 0, kept: 0, unmatched: 0, rejectedNonDialogue: 0, pictured: 0, bgm: 0, sounds: 0, skipped: true, status: 'empty_body', reason: diagnostics.summary, written: false};
          throw Error(pictureFailureMessage(diagnostics));
        }
        const preset = s.draw.presets.find(p => p.id === s.draw.activePreset) || s.draw.presets[0];
        const pictures = wantPictures ? await pictureRequest(id, source) : null;
        const phoneRule = phoned && phone?.wanted() ? await phone.rule() : '';
        const audioRule = wantAudio && audio?.rule ? await audio.rule({sounded: wantSounds, bgmed: wantBgm}) : '';
        if (wantPictures && !picturesAllowed()) {
          if (!wantVoice && !audioRule) return skip();
          wantPictures = false;
        }
        if (!wantVoice && !wantPictures && !audioRule) return {voiced: 0, kept: 0, unmatched: 0, rejectedNonDialogue: 0, pictured: 0, bgm: 0, sounds: 0, status: 'idle', written: false};
        const sameLangAll = wantVoice ? voiceSameLangAll(s, format) : false;
        let asked = wantVoice && wantPictures ? combinedRequest({rules: voice.rules(), format, pictures, candidates, fillOnly: !revoice && !!fillOnly, sameLanguageAll: sameLangAll})
          : wantVoice ? voicePlanRequest({rules: voice.rules(), format, body, before: before(id), candidates, fillOnly: !revoice && !!fillOnly, sameLanguageAll: sameLangAll})
          : wantPictures ? pictures
          : audioPlanRequest({rule: audioRule, body, before: before(id)});
        if (audioRule && (wantVoice || wantPictures)) asked = withAudio(asked, audioRule);
        const prompt = withPhone(asked, phoneRule);
        const length = (wantVoice ? Math.min(3000, 400 + source.length * 2) : 0) + (wantPictures ? planLength(s, preset.count) : 0) + (audioRule ? 400 : 0) + (phoneRule ? 500 : 0);
        if (!revision?.target()) return skip();
        let answerMeta = null;
        const answer = await backend.generateText(ctx, {use: 'picture', prompt, trimNames: false, responseLength: Math.min(10000, length), onMeta: m => { answerMeta = m; }});
        if (!revision.target() || key !== scopeKey()) return skip();
        entry = {revision, scope, format, knownFormats: kFormats, candidates, answer, answerFinish: answerMeta?.finish || null, phoneRule, audioRule, key, wantVoice, wantPictures, wantSounds: !!(wantSounds && audioRule), wantBgm: !!(wantBgm && audioRule), force, revoice, fillOnly: !!fillOnly, until: Date.now() + 5 * 60000};
        if (String(answer).length <= 512000) rememberAnswer(id, entry);
        stage(id, '模型已返回，等待匹配与写入');
      } else stage(id, '复用已返回结果，不重复请求模型');
      const valid = () => !!entry.revision.target() && entry.key === scopeKey();
      let current = entry.revision.current();
      const alreadyWritten = current && entry.writtenBody !== undefined && replyBody(current.mes, entry.scope) === entry.writtenBody;
      if (!valid() && !alreadyWritten) return skip();
      const {rest: noPhone, phone: sent} = entry.phoneRule ? phoneSection(entry.answer, s.general?.shortTags) : {rest: entry.answer, phone: ''};
      let reply = noPhone, audioPart = '';
      if (entry.audioRule) {
        const split = audioSection(noPhone);
        if (entry.wantVoice || entry.wantPictures) { reply = split.rest; audioPart = split.audio; }
        else { reply = ''; audioPart = split.audio || noPhone; }
      }
      const assemble = source => {
        let text = force && wantPictures ? withoutPictures(source) : source;
        let voiced = 0, kept = 0, unmatched = 0, rejectedNonDialogue = 0, voiceDiag = null, pictured = 0, picDiag = null, bgm = 0, sounds = 0;
        if (wantPictures && picturesAllowed()) {
          const pRes = insertPlanned(text, reply, entry.scope);
          text = pRes.text; pictured = pRes.count; picDiag = refinePictureDiag(pRes.diagnostics, entry.answerFinish);
        }
        if (audioPart && (entry.wantSounds || entry.wantBgm)) ({text, bgm, sounds} = insertAudio(text, audioPart, entry.scope, {allowBgm: entry.wantBgm, allowSounds: entry.wantSounds}));
        if (wantVoice) {
          const vRes = insertVoiced(text, reply, entry.format, entry.scope, {
            mode: entry.revoice ? 'revoice' : 'fill',
            candidates: !entry.revoice ? entry.candidates : null,
            languageOf: voiceLanguageOf(settings()),
            knownFormats: entry.knownFormats,
          });
          text = vRes.text;
          voiced = vRes.count;
          kept = vRes.kept;
          unmatched = vRes.unmatched;
          rejectedNonDialogue = vRes.rejectedNonDialogue;
          voiceDiag = vRes.diagnostics;
        }
        if (wantPictures && picturesAllowed() && !pictured && entry.extraReply) {
          const pRes = insertPlanned(text, entry.extraReply, entry.scope);
          text = pRes.text; pictured = pRes.count; picDiag = refinePictureDiag(pRes.diagnostics, entry.extraPicDiag?.finishReason || null);
        } else if (wantPictures && picturesAllowed() && !pictured && entry.extraPicDiag) {
          picDiag = entry.extraPicDiag;
        }
        return {text, voiced, kept, unmatched, rejectedNonDialogue, voiceDiag, pictured, picDiag, bgm, sounds};
      };
      let result = alreadyWritten ? {text: current.mes, ...entry.counts} : assemble(current.mes);
      if (!alreadyWritten && wantPictures && picturesAllowed() && !result.pictured && !entry.extraReply) {
        const extra = await planOnce(id, result.text, valid);
        entry.extraReply = extra.reply;
        entry.extraPicDiag = extra.diagnostics || null;
        if (!valid()) return skip();
        current = entry.revision.target(); result = assemble(current.mes);
      }
      const candidates = wantVoice ? voicedRows(reply, entry.format).length : 0;
      const quoted = wantVoice ? (entry.candidates?.length ?? 0) : 0;
      const diag = result.voiceDiag || {};
      const picDiag = result.picDiag || entry.extraPicDiag || null;
      const judgedNonDialogue = Boolean(
        wantVoice &&
        !result.voiced &&
        (diag.explicitWholeFloorEmpty || (diag.allCandidatesResolved && result.rejectedNonDialogue > 0 && !result.unmatched && !diag.invalidRows))
      );
      const audioCount = (result.bgm || 0) + (result.sounds || 0);
      if (!result.voiced && !result.pictured && !audioCount && !sent) {
        pendingAnswers.delete(id);
        if (judgedNonDialogue && current) markVoiceSettled(current, current.mes, current.swipe_id, entry.scope, entry.key);
        if ((!wantVoice || judgedNonDialogue || (phoned && quoted === 0)) && !wantPictures) {
          const status = judgedNonDialogue ? 'non_dialogue' : 'empty';
          stage(id, '本次无需添加对白配音、背景音乐或音效', {quoted, kept: result.kept, rejectedNonDialogue: result.rejectedNonDialogue, bgm: 0, sounds: 0, status});
          if (entry.revoice && result.kept > 0 && !allowEmpty) {
            notice(`模型判定没有可替换的对白，已保留原有 ${result.kept} 句配音`);
          }
          return {voiced: 0, kept: result.kept, unmatched: 0, rejectedNonDialogue: result.rejectedNonDialogue, pictured: 0, bgm: 0, sounds: 0, status, written: false};
        }
        if (wantPictures && !wantVoice && !picturesAllowed()) return {voiced: 0, kept: 0, unmatched: 0, rejectedNonDialogue: 0, pictured: 0, bgm: 0, sounds: 0, skipped: true, status: 'skipped', written: false};
        const reasonMsg = wantVoice
          ? (diag.displayMismatch ? '模型改写了台词原文，已拒绝写入并保留原正文，可用「整楼生成语音」重试'
            : diag.numericMismatch ? '模型改动了同语种台词里的数字或符号，已拒绝写入并保留原正文，可用「整楼生成语音」重试'
            : diag.truncated ? '模型返回的朗读内容不完整（截断），已保留原正文，可用「整楼生成语音」重试'
            : diag.roundtripFailed ? '模型返回的内容无法按当前配音格式回读，已保留原正文，可用「整楼生成语音」重试'
            : diag.ambiguous ? '正文存在多句相同对白且模型未标编号，无法确定对应位置，已保留原正文，可重试'
            : result.kept > 0 ? `模型未返回可用的台词替换，已保留原有 ${result.kept} 句配音，可重试`
            : '模型已返回，但这次没有匹配上正文台词，可用「整楼生成语音」重试；具体原因见日志')
          : pictureFailureMessage(picDiag, {retried: Boolean(entry.extraPicDiag && entry.extraPicDiag.failureReason !== 'no_story_paragraphs')});
        stage(id, wantVoice ? (candidates ? '未匹配到正文台词：配音行有效，但未通过定位或完整性校验' : '模型返回中没有符合当前预设的配音行') : (picDiag?.summary ? `未匹配到正文画面：${picDiag.summary}` : '未匹配到正文画面'), {
          quoted, candidates, voiced: 0, kept: result.kept, unmatched: result.unmatched,
          truncated: diag.truncated || 0, ambiguous: diag.ambiguous || 0, invalidRows: diag.invalidRows || 0, pictured: 0,
          ...(picDiag ? {
            pictureFailureCategory: picDiag.failureCategory,
            pictureFailureReason: picDiag.failureReason,
            pictureParagraphCount: picDiag.paragraphCount,
            pictureMatchedTags: picDiag.matchedTagCount,
            pictureIncompleteTags: picDiag.incompleteTagCount,
            pictureParsedBlocks: picDiag.parsedBlockCount,
            pictureValidBlocks: picDiag.validBlockCount,
            pictureRejectedBlocks: picDiag.rejectedBlocks,
            pictureRawReplyLength: picDiag.rawReplyLength,
            pictureFinishReason: picDiag.finishReason,
          } : {}),
        }, 'warn');
        if (allowEmpty) {
          return {voiced: 0, kept: result.kept, unmatched: result.unmatched || Math.max(1, quoted), rejectedNonDialogue: result.rejectedNonDialogue, pictured: 0, bgm: 0, sounds: 0, status: 'unmatched', written: false, error: reasonMsg};
        }
        throw Error(reasonMsg);
      }
      // Re-read the whole current reply: ignored panels belong to other tools and are never replaced by our snapshot.
      if (!alreadyWritten) {
        current = entry.revision.target(); if (!current || entry.key !== scopeKey()) return skip();
        result = assemble(current.mes);
        if (sent && entry.phoneRule && phone?.wanted()) result.text += '\n' + sent;
      }
      const prior = current.mes, swipe = current.swipe_id, {text, voiced, kept = 0, unmatched = 0, rejectedNonDialogue = 0, pictured, bgm = 0, sounds = 0} = result;
      entry.writtenBody = replyBody(text, entry.scope); entry.counts = {voiced, kept, unmatched, rejectedNonDialogue, voiceDiag: result.voiceDiag, pictured, bgm, sounds};
      current.mes = text;
      if (Array.isArray(current.swipes)) current.swipes[swipe ?? 0] = text;
      try { await ctx.saveChat(); }
      catch (error) {
        // Roll back only the bytes still owned by us. If a panel changed meanwhile, retry can save the already inserted body.
        const now = entry.revision.current();
        if (now?.mes === text) { now.mes = prior; if (Array.isArray(now.swipes) && now.swipes[swipe ?? 0] === text) now.swipes[swipe ?? 0] = prior; }
        stage(id, '台词已匹配但保存失败，已保留本次结果供补写', {message: error.message}, 'warn');
        throw Error('配音结果已保留，但正文没保存成功；用「整楼生成语音」可重试补写：' + error.message);
      }
      pendingAnswers.delete(id);
      const afterDiag = result.voiceDiag || {};
      const parsedAfterActive = wantVoice ? parseDialogue(text, entry.format).length : 0;
      const remainUnvoiced = wantVoice ? analyzeVoiceCoverage(text, entry.format, entry.scope, {knownFormats: entry.knownFormats}).unvoicedCount : 0;
      if (
        wantVoice &&
        !unmatched &&
        !afterDiag.invalidRows &&
        !afterDiag.roundtripFailed &&
        (voiced === 0 || parsedAfterActive >= voiced) &&
        afterDiag.allCandidatesResolved === true &&
        (remainUnvoiced === 0 || rejectedNonDialogue > 0 || afterDiag.explicitWholeFloorEmpty)
      ) {
        markVoiceSettled(current, text, swipe, entry.scope, entry.key);
      }
      const afterPicDiag = result.picDiag || entry.extraPicDiag || null;
      stage(id, '已写入并保存正文', {
        quoted, candidates, voiced, kept, unmatched, rejectedNonDialogue,
        sameLanguageFixed: afterDiag.sameLanguageFixed || 0, pictured, bgm, sounds,
        ...(wantPictures && afterPicDiag && (!pictured || afterPicDiag.rejectedBlocks?.length) ? {
          pictureFailureCategory: afterPicDiag.failureCategory,
          pictureMatchedTags: afterPicDiag.matchedTagCount,
          pictureIncompleteTags: afterPicDiag.incompleteTagCount,
          pictureValidBlocks: afterPicDiag.validBlockCount,
          pictureRejectedBlocks: afterPicDiag.rejectedBlocks,
          pictureFinishReason: afterPicDiag.finishReason,
        } : {}),
      });
      const now = entry.revision.current();
      if (now) {
        redrawMessage(id, now); scheduleRender([id]);
        if (sent && entry.phoneRule && phone?.wanted()) phone.deliver(id).catch(() => {});
        if ((bgm || sounds) && audio?.applied) audio.applied(id, {bgm, sounds});
        if (voiced) lined(id);
      }
      if (wantVoice && !voiced && !judgedNonDialogue && (!phoned || quoted > 0)) {
        notice((pictured ? '画面' : sent ? '手机消息' : '音效/配乐') + '已写入，台词这次没配上，可用「整楼生成语音」重试');
      } else if (wantVoice && voiced > 0 && entry.revoice && kept > 0) {
        notice(`已更新 ${voiced} 句台词，保留 ${kept} 句原有配音${unmatched ? `（另有 ${unmatched} 项未匹配可重试）` : ''}`);
      } else if (wantVoice && voiced > 0 && unmatched > 0) {
        notice(`已配好 ${voiced} 句台词，另有 ${unmatched} 项未匹配，可用「整楼生成语音」重试`);
      }
      if (wantPictures && picturesAllowed() && !pictured) {
        notice(afterPicDiag?.summary ? `台词已写入，但画面未插入（${afterPicDiag.summary}），可用「给这层楼生图」重试` : '台词已写入，画面这次没挑出，可用「给这层楼生图」重试');
      }
      const status = unmatched > 0 || (entry.revoice && kept > 0) ? 'partial' : 'complete';
      return {voiced, kept, unmatched, rejectedNonDialogue, pictured, bgm, sounds, status, written: true};
    } finally { planning.delete(id); }
  }

  /** Saves 新外貌 lines of a reply to the 角色 App: new named characters, or roles that have no appearance yet. */
  function registerAppearances(message) {
    const added = [];
    for (const tag of parsePictures(message?.mes || '')) for (const r of tag.spec?.register || []) {
      const route = settings().routes.find(x => sameExact(x.name, r.name));
      if (route?.appearance?.trim() || added.includes(r.name)) continue;
      try {
        backend.saveRoute(route ? {...route, appearance: r.appearance} : {name: r.name, engine: 'fish', voice: '', model: '', language: '', appearance: r.appearance});
        added.push(r.name);
      } catch { /* an unusable name is skipped */ }
    }
    if (added.length) notice(`已记下新角色的外貌：${added.join('、')}。可以在小手机的角色 App 里修改`);
    return added;
  }

  /**
   * Called after a new reply is rendered. 'separate' mode plans its pictures first; then new characters' looks are
   * saved and, when automatic drawing is on and free, all its pictures are queued.
   */
  const afterReplies = new WeakMap(), replyTasks = new Map();
  function prepareReply(id, {retry = false, canDraw = () => true, respectRequireTag = true} = {}) {
    const ctx = context(), message = ctx.chat[id], s = settings(), chat = ctx.getCurrentChatId?.() ?? ctx.chatId;
    if (!message || message.is_user || message.is_system) return Promise.resolve();
    const sibling = replyTasks.get(id);
    const old = afterReplies.get(message) || (sibling?.revision?.current() === message ? sibling : null);
    if (old?.running) return old.promise;
    const requireTag = respectRequireTag ? String(settings().general?.separateRequireTag || '').trim() : '';
    const taskKey = scopeKey() + '\u0001' + requireTag;
    if (old && !retry && old.raw === message.mes && old.swipe === message.swipe_id && old.key === taskKey) return old.state === 'failed' ? Promise.resolve({failed: true}) : old.promise;
    const task = {raw: message.mes, swipe: message.swipe_id, running: true, state: 'running', key: taskKey, revision: replyRevision(context,id,s.narration,()=>backend.closed?null:backend.space)};
    afterReplies.set(message, task); replyTasks.set(id, task);
    while(replyTasks.size > 16) replyTasks.delete(replyTasks.keys().next().value);
    task.promise = Promise.resolve().then(async () => {
      const live = context().chat[id];
      if (!sameStoryMsg(live, message) || live.swipe_id !== task.swipe || !samePicChatId(context().getCurrentChatId?.() ?? context().chatId, chat)) return;
      const vFormat = voice?.format?.();
      const vKnown = voiceKnownFormats(settings());
      const coverage = voice?.wanted() ? analyzeVoiceCoverage(live.mes, vFormat, s.narration, {knownFormats: vKnown}) : null;
      const settled = coverage ? isVoiceSettled(live, live.mes, live.swipe_id, s.narration) : true;
      const wantVoice = Boolean(voice?.wanted() && !settled && (!coverage.hasAnyVoiced || coverage.hasMissing));
      const voiceFillOnly = Boolean(wantVoice && coverage.hasAnyVoiced && coverage.hasMissing);
      const draw = settings().draw;
      const wantPictures = canDraw() && draw.enabled && draw.mode === 'separate' && !parsePictures(live.mes).length;
      const wantSounds = !!audio?.soundsWanted?.() && !parseSounds(live.mes).length;
      const wantBgm = !!audio?.bgmWanted?.() && !parseBgm(live.mes).length;
      if (requireTag && (wantVoice || wantPictures || wantSounds || wantBgm) && !hasCompletionTag(live.mes, requireTag, context()?.powerUserSettings?.reasoning)) {
        stage(id, '未检测到完成标签，已跳过本次自动单独配音/配图（防流式截断）', {requireTag});
        task.state = 'skipped';
        return {voiced: 0, pictured: 0, bgm: 0, sounds: 0, written: false, skipped: true, reason: 'missing_tag'};
      }
      if (!wantVoice && !storyScope(live.mes, s.narration).masked.replace(/<[^>]+>/g, '').trim()) return;
      const result = wantVoice || wantPictures || wantSounds || wantBgm
        ? await planReply(id, {voiced: wantVoice, pictured: wantPictures, sounded: wantSounds, bgmed: wantBgm, phoned: true, fillOnly: voiceFillOnly})
        : {written: true};
      task.state = result.written ? 'written' : 'skipped';
      if (result.written) { const now = context().chat[id]; task.raw = now?.mes; if(now) afterReplies.set(now,task); }
      return result;
    }).catch(error => { task.state = 'failed'; throw error; }).finally(() => { task.running = false; });
    return task.promise;
  }
  async function autoPictures(id, canDraw = () => true) {
    if (!canDraw()) return;
    const s = settings(), ctx = context(), message = ctx.chat[id], chat = ctx.getCurrentChatId?.() ?? ctx.chatId, swipe = message?.swipe_id;
    if (!message || message.is_user || message.is_system) return;
    const liveMsg = () => {
      const now = context(), cur = now?.chat?.[id];
      return sameStoryMsg(cur, message) && cur.swipe_id === swipe && samePicChatId(now.getCurrentChatId?.() ?? now.chatId, chat) ? cur : null;
    };
    const current = () => !!liveMsg();
    const prep = await prepareReply(id,{canDraw});
    if (prep?.reason === 'missing_tag') return;
    const activeAfterPrepare = liveMsg();
    if (!activeAfterPrepare) return;
    if (!s.draw.enabled) return;
    registerAppearances(activeAfterPrepare);
    if (!settings().draw.auto || settings().draw.mode === 'manual') return;
    const tags = parsePictures(activeAfterPrepare.mes).filter(tag => !stored(activeAfterPrepare, tag.hash));
    if (!tags.length) return;
    const source = storyDrawSource(s.draw);
    const authorized = () => !!source && settings().draw.storyPaidSource === source && storyDrawSource(settings().draw) === source;
    const valid = () => current() && canDraw() && settings().draw.enabled && settings().draw.auto && settings().draw.mode !== 'manual' && storyDrawSource(settings().draw) === source;
    // Subscription lookup can be asynchronous. Recheck the exact branch and connection before queueing.
    if (!backend.drawReady()) return;
    if (!valid()) return;
    await wardrobeReady?.().catch(() => null);
    if (!valid()) return;
    for (const tag of tags) {
      const curMsg = liveMsg();
      if (!valid() || !curMsg) break;
      if (s.draw.engine === 'nai') try { await backend.naiSubscription(); } catch { /* A relay may omit subscription details. */ }
      const latestMsg = liveMsg();
      if (!valid() || !latestMsg || stored(latestMsg,tag.hash) || jobs.has(jobKey(id,tag))) continue;
      const liveSettings = settings(), chosen = chooseStyle(liveSettings.draw);
      const inputs = inputsFor(liveSettings, tag, latestMsg.mes, latestMsg, chosen.override), params = inputs.params;
      const plan = storyReferences(latestMsg, tag, inputs);
      await plan.ready;
      const postRefMsg = liveMsg();
      if (!valid() || !postRefMsg) break;
      if (jobs.has(jobKey(id,tag)) || stored(postRefMsg,tag.hash)) continue;
      const quote = backend.drawQuote(params, {refs:plan.refs});
      const isFree = quote.free === true && !quote.paid;
      if (!isFree && !authorized()) continue;
      const stillWanted = () => {
        const mNow = liveMsg();
        if (!valid() || !mNow || !parsePictures(mNow.mes).some(t => t.hash === tag.hash)) return false;
        if (!isFree) return authorized();
        const currentQuote = backend.drawQuote(params, {refs:plan.refs});
        return currentQuote.free === true && !currentQuote.paid;
      };
      await generate(id, tag, {permission:isFree?'free':'paid', valid:stillWanted, prepared:{inputs, plan, style: chosen.style}});
    }
  }

  /** What the queue says about a job, for the placeholder. */
  function queueText(key) {
    const engine = jobs.get(key)?.engine || settings().draw.engine, name = {nai: 'NovelAI', gpt: '通用生图', comfy: 'ComfyUI'}[engine] || '绘图服务';
    if (engine !== 'nai') return `${name} 正在画……`;
    const job = backend.drawQueue?.get?.(key);
    if (!job) return `${name} 正在画……`;
    if (job.state === 'running') return job.attempt ? `NovelAI 正在画……（第 ${job.attempt + 1} 次尝试）` : 'NovelAI 正在画……';
    if (job.state === 'busy') return `NovelAI 账号正忙，稍后自动重试（第 ${job.attempt} 次）`;
    if (job.state === 'spacing') return '排队中，马上开始';
    if (job.state === 'remote') {
      const c = job.cloud || {};
      if (c.position > 0) return `云端排队中，前面还有 ${c.position} 位${c.holder ? `（${c.holder} 正在画）` : ''}`;
      return c.cooldown > 5000 ? `账号刚才忙，大家一起等 ${Math.ceil(c.cooldown / 1000)} 秒` : '云端排队，马上轮到你';
    }
    return `排队中，前面还有 ${job.position} 张`;
  }

  function frame(inner, pic = null) {
    const w = Number(pic?.width), h = Number(pic?.height);
    const ratio = Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0 ? ` style="aspect-ratio:${Math.round(w)}/${Math.round(h)}"` : '';
    return `<span class="sttts-pic-frame"${ratio}>${inner}</span>`;
  }
  const paidButtons = new WeakMap();
  function fill(el, id, message, tag, {eager = false, pinScroll = false} = {}) {
    const record = stored(message, tag.hash), pic = shown(message, tag.hash), key = jobKey(id, tag), job = jobs.get(key);
    const s = settings(), folded = folds.get(id + ':' + tag.hash) ?? s.draw.fold;
    const state = job?.state || (pic ? 'done' : record?.removed ? 'removed' : 'idle');
    const waiting = state === 'generating' ? queueText(key) : '';
    const inputs = state === 'idle' && s.draw.enabled && backend.drawReady() ? inputsFor(s,tag,message.mes,message) : null;
    const plan = inputs ? storyReferences(message, tag, inputs) : noReferences;
    const quote = inputs && !plan.pending ? backend.drawQuote?.(inputs.params, {refs:plan.refs}) : null;
    const reason = state === 'idle' ? (!s.draw.enabled ? '正文出图没有开启' : !backend.drawReady() ? backend.drawMissing() : s.draw.mode === 'manual' ? '等待手动配图' : !s.draw.auto ? '自动出图已关闭' : s.draw.engine === 'gpt' ? '通用生图每张都要花钱' : quote?.free === false || quote?.paid ? '这张图预计会扣点' : quote?.free === null ? '当前连接无法确认免费额度' : '这张图没有自动生成') : '';
    const paidSource = state === 'idle' && s.draw.enabled && s.draw.mode !== 'manual' && s.draw.auto && backend.drawReady() &&
      (s.draw.engine === 'gpt' || quote?.free === false || quote?.free === null) ? storyDrawSource(s.draw) : '';
    const refNote = plan.pending ? '正在读取角色参考图' : quote?.referenceAnlas ? `${plan.name} · 参考图额外 +${quote.referenceAnlas} Anlas` : '';
    const signature = JSON.stringify([refNote, paidSource, state, pic?.url, pic?.count, pic?.width, pic?.height, folded, waiting, job?.message, reason]);
    if (el.dataset.stttsRendered === signature) return;
    const apply = () => {
      el.querySelector?.(':focus')?.blur?.();
      el.dataset.stttsRendered = signature;
      el.dataset.state = state;
      el.toggleAttribute('data-folded', state === 'done' && folded);
      const w = Number(pic?.width), h = Number(pic?.height);
      const dims = Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0 ? ` width="${Math.round(w)}" height="${Math.round(h)}"` : '';
      const loadAttr = eager ? '' : ' loading="lazy"';
      if (state === 'done' && folded) {
        el.innerHTML = `<button type="button" class="sttts-pic-fold" data-sttts-pic-action="tap" aria-label="展开图片，双击放大查看"><span class="sttts-pic-fold-mark" aria-hidden="true">▸</span>图片已收起${pic.count > 1 ? ` · ${pic.count} 个版本` : ''} · 点一下展开</button>`;
      } else if (state === 'done') {
        el.innerHTML = frame(`<button type="button" class="sttts-pic-zoom" data-sttts-pic-action="tap" aria-label="点一下收起，双击放大查看${pic.count > 1 ? `（${pic.count} 个版本）` : ''}、参数和操作"><img src="${esc(pic.url)}" alt="${esc(tag.prompt)}"${dims}${loadAttr}></button>`, pic);
      } else if (state === 'removed') {
        el.innerHTML = `<span class="sttts-pic-removed">图片已删除<button type="button" data-sttts-pic-action="draw">重新生成</button></span>`;
      } else if (state === 'generating') {
        // Redrawing keeps the current picture on screen with a small note over it.
        el.innerHTML = pic
          ? frame(`<button type="button" class="sttts-pic-zoom" data-sttts-pic-action="tap" aria-label="点一下收起，双击放大查看"><img src="${esc(pic.url)}" alt="${esc(tag.prompt)}"${dims}${loadAttr}></button><span class="sttts-pic-note">${esc(waiting)}<button type="button" data-sttts-pic-action="cancel">取消</button></span>`, pic)
          : frame(`<span class="sttts-pic-wait">${esc(waiting)}<br><button type="button" data-sttts-pic-action="cancel">取消</button></span>`);
      } else if (state === 'error') {
        el.innerHTML = frame(`<span class="sttts-pic-wait">${esc(job.message)}<br><button type="button" data-sttts-pic-action="draw">重试</button></span>`);
      } else {
        el.innerHTML = frame(`<span class="sttts-pic-wait">${esc([reason, refNote].filter(Boolean).join(' · '))}<br><button type="button" data-sttts-pic-action="draw">${paidSource ? '同意可能扣点并生成' : '点击生成'}</button></span>`);
        if (paidSource) paidButtons.set(el.querySelector('button'), {source: paidSource, plan});
      }
    };
    if (!pinScroll) { apply(); return; }
    const scroller = findChatScroller(el.ownerDocument || globalThis.document, el);
    const guard = preserveChatScroll(scroller, apply, {target: el});
    if (state === 'done' && !folded) guard.watchImages(el);
  }

  function makePicSpan(doc, tag) {
    const span = doc.createElement('span');
    span.className = 'sttts-pic';
    span.dataset.stttsPic = String(tag.index);
    span.dataset.stttsHash = tag.hash;
    span.dataset.stttsToken = marker;
    return span;
  }

  /**
   * Non-destructively cleans up raw <i-img> tags, unexpanded PUA marks, or DOMPurify-stripped
   * tagless picture blocks that leaked into .mes_text when a third-party optimizer/beautifier
   * or legacy ST (<1.19) rendered raw text without our formatter hooks.
   * Never touches <iframe> or calls updateMessageBlock.
   */
  function scrubLeakedPictureDom(mesText, tags, {externalOnly = false, passive = false, rawMessage = '', strictMatch = false} = {}) {
    if (!mesText || !tags.length) return false;
    const doc = mesText.ownerDocument || globalThis.document;
    let scrubbed = false;
    const inlineMounted = () => new Set(
      [...mesText.querySelectorAll('[data-sttts-pic]')].filter(n => n.dataset?.stttsToken === marker).map(n => n.dataset.stttsHash)
    );
    const matchTag = (candidateText, used, fallbackIndex) => {
      const parsed = parsePictures(candidateText)[0];
      if (parsed) {
        const exact = tags.find(t => t.hash === parsed.hash && !used.has(t.hash))
          || tags.find(t => t.prompt === parsed.prompt && !used.has(t.hash));
        if (exact) return exact;
      }
      if (strictMatch) return null;
      return tags[fallbackIndex] || tags.find(t => !used.has(t.hash)) || null;
    };

    // Pass A: browser-parsed raw <i-img> elements inside .mes_text.
    const rawEls = [...mesText.querySelectorAll('i-img')].filter(el => !el.closest('pre,code,textarea,.TH-render,[data-sttts-pic]'));
    if (rawEls.length) {
      const used = inlineMounted();
      rawEls.forEach((rawEl, idx) => {
        const tag = matchTag(`<i-img>${rawEl.textContent || ''}</i-img>`, used, idx);
        if (strictMatch && !tag) return;
        if (!externalOnly && !passive && tag && !used.has(tag.hash)) {
          used.add(tag.hash);
          rawEl.replaceWith(makePicSpan(doc, tag));
        } else {
          rawEl.remove();
        }
        scrubbed = true;
      });
    }

    // Pass B: text nodes with stray PUA marks or HTML-escaped <i-img>/<img> blocks.
    const skipTag = el => !el || !!el.closest?.('script,style,pre,code,textarea,.TH-render,[data-sttts-pic]');
    const textNodes = [];
    if (typeof doc.createTreeWalker === 'function') {
      const walker = doc.createTreeWalker(mesText, 4);
      let node;
      while ((node = walker.nextNode())) {
        const val = node.nodeValue || '';
        if (!val) continue;
        if (val.includes('\uE010') || val.includes('\uE011') || /<(?:i-img|img)\b/i.test(val)) {
          if (!skipTag(node.parentElement)) textNodes.push(node);
        }
      }
    }
    if (textNodes.length) {
      const used = inlineMounted();
      const byIndex = new Map(tags.map(t => [t.index, t]));
      for (const tn of textNodes) {
        if (!tn.isConnected) continue;
        const val = tn.nodeValue || '';
        if (val.includes('\uE010') || val.includes('\uE011')) {
          if (externalOnly || passive) {
            const cleaned = unmarkPictures(val);
            if (cleaned !== val) { tn.nodeValue = cleaned; scrubbed = true; }
          } else {
            const frag = doc.createDocumentFragment();
            let at = 0;
            PIC_MARK_RE.lastIndex = 0;
            let m;
            while ((m = PIC_MARK_RE.exec(val))) {
              if (m.index > at) frag.append(doc.createTextNode(unmarkPictures(val.slice(at, m.index))));
              const tag = byIndex.get(m[1].charCodeAt(0) - 0xE900);
              if (tag && !used.has(tag.hash)) {
                used.add(tag.hash);
                frag.append(makePicSpan(doc, tag));
              }
              at = m.index + m[0].length;
            }
            if (at < val.length) frag.append(doc.createTextNode(unmarkPictures(val.slice(at))));
            tn.replaceWith(frag);
            scrubbed = true;
          }
          continue;
        }
        const leaked = parsePictures(val);
        if (!leaked.length) continue;
        if (externalOnly || passive) {
          let next = '', at = 0, changed = false;
          for (const item of leaked) {
            const matched = strictMatch ? matchTag(val.slice(item.start, item.end), used, item.index) : item;
            if (strictMatch && !matched) continue;
            next += val.slice(at, item.start); at = item.end; changed = true;
          }
          if (!changed) continue;
          next += val.slice(at);
          tn.nodeValue = next;
          scrubbed = true;
        } else {
          const frag = doc.createDocumentFragment();
          let at = 0, changed = false;
          for (const item of leaked) {
            const tag = matchTag(val.slice(item.start, item.end), used, item.index);
            if (strictMatch && !tag) continue;
            if (item.start > at) frag.append(doc.createTextNode(val.slice(at, item.start)));
            if (tag && !used.has(tag.hash)) {
              used.add(tag.hash);
              frag.append(makePicSpan(doc, tag));
            }
            at = item.end;
            changed = true;
          }
          if (!changed) continue;
          if (at < val.length) frag.append(doc.createTextNode(val.slice(at)));
          tn.replaceWith(frag);
          scrubbed = true;
        }
      }
    }

    // Pass C: multi-line leaked <i-img>…</i-img> split by <br> inside a leaf <p>/<div>/<span>.
    const leafCandidates = [...mesText.querySelectorAll('p,div,span')].filter(el => {
      if (skipTag(el) || el.querySelector('iframe,pre,code,textarea,button,input,video,audio,canvas,.TH-render,[data-sttts-pic]')) return false;
      const t = el.textContent || '';
      return /<(?:i-img|img)\b/i.test(t) && !/\bsrc\s*=/i.test(t);
    });
    if (leafCandidates.length) {
      const used = inlineMounted();
      for (const el of leafCandidates) {
        if (!el.isConnected) continue;
        // Skip ancestor wrappers if a tighter child block already matched.
        if (leafCandidates.some(other => other !== el && other.isConnected && el.contains(other))) continue;
        const normalized = el.innerHTML.replace(/<br\s*\/?>/gi, '\n');
        const leaked = parsePictures(normalized);
        if (!leaked.length) continue;
        let remainder = '', at = 0, changed = false;
        const matched = [];
        for (const item of leaked) {
          const tag = matchTag(normalized.slice(item.start, item.end), used, item.index);
          if (strictMatch && !tag) continue;
          remainder += normalized.slice(at, item.start);
          if (tag) matched.push(tag);
          at = item.end;
          changed = true;
        }
        if (!changed) continue;
        remainder += normalized.slice(at);
        const plainLeft = remainder.replace(/<[^>]+>/g, '').trim();
        if (!plainLeft) {
          if (!externalOnly && !passive && matched.length) {
            const frag = doc.createDocumentFragment();
            for (const tag of matched) {
              if (!used.has(tag.hash)) { used.add(tag.hash); frag.append(makePicSpan(doc, tag)); }
            }
            if (frag.childNodes.length) el.replaceWith(frag); else el.remove();
          } else {
            el.remove();
          }
        } else {
          el.innerHTML = remainder.replace(/\n/g, '<br>');
          if (!externalOnly && !passive && matched.length) {
            for (const tag of matched) {
              if (!used.has(tag.hash)) { used.add(tag.hash); el.after(makePicSpan(doc, tag)); }
            }
          }
        }
        scrubbed = true;
      }
    }

    // Pass D: DOMPurify-stripped tagless picture blocks (ST strips unknown <i-img> tags while keeping their inner
    // text lines such as "画幅：竖 / 场景：... / 角色：..." inside <p>/<div> or across consecutive sibling <p>s).
    const usedD = inlineMounted();
    const normPicText = s => String(s || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u200B-\u200D\uFEFF\uE000-\uF8FF]/g, '')
      .replace(/[*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const stripHtmlText = html => String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
    const taglessTargets = tags
      .filter(t => externalOnly || passive || !usedD.has(t.hash))
      .map(tag => {
        let body = typeof tag.body === 'string' ? tag.body : '';
        if (!body && rawMessage && Number.isInteger(tag.start) && Number.isInteger(tag.end) && tag.end > tag.start) {
          const seg = String(rawMessage).slice(tag.start, tag.end);
          const inner = seg.replace(/^(?:<|&lt;)(?:i-img|img)\b[^<>]*(?:>|&gt;)/i, '').replace(/(?:<|&lt;)\/(?:i-img|img)\s*(?:>|&gt;)$/i, '').trim();
          if (inner && inner !== seg.trim()) body = inner;
        }
        const norm = normPicText(body);
        const structured = Boolean(tag.spec) || /(?:画幅|尺寸|场景|基础|描述|角色|人物)\s*[:：]/.test(body);
        return norm.length >= (structured ? 10 : 24) ? {tag, norm} : null;
      })
      .filter(Boolean);

    if (taglessTargets.length) {
      const hasForbidden = el => !!el.querySelector?.('iframe,pre,code,textarea,button,input,video,audio,canvas,script,style,.TH-render,[data-sttts-pic]');
      const isSimpleBlock = el => !skipTag(el) && !hasForbidden(el);
      const blockNorm = el => normPicText(stripHtmlText(el.innerHTML));
      const replaceOrDrop = (nodes, tag) => {
        const first = nodes[0];
        if (!externalOnly && !passive && !usedD.has(tag.hash)) {
          usedD.add(tag.hash);
          first.replaceWith(makePicSpan(doc, tag));
        } else {
          first.remove();
        }
        for (let i = 1; i < nodes.length; i++) nodes[i].remove();
      };
      for (const target of taglessTargets) {
        const blocks = [...mesText.querySelectorAll('p,div,span,blockquote')].filter(isSimpleBlock);
        let matched = false;
        // D1: exact leaf block match (innermost matching block first).
        const exactHits = blocks.filter(el => blockNorm(el) === target.norm);
        for (const el of exactHits) {
          if (!el.isConnected) continue;
          if (exactHits.some(other => other !== el && other.isConnected && el.contains(other))) continue;
          replaceOrDrop([el], target.tag);
          scrubbed = true;
          matched = true;
          break;
        }
        if (matched) continue;

        // D2: consecutive sibling blocks (e.g. blank lines inside <i-img> split by Showdown into multiple <p>s).
        for (const el of blocks) {
          if (!el.isConnected) continue;
          const t0 = blockNorm(el);
          if (!t0 || !target.norm.startsWith(t0)) continue;
          const run = [el];
          let joined = t0, cur = el.nextElementSibling, steps = 0;
          while (cur && steps < 12 && joined.length < target.norm.length) {
            steps++;
            if (!isSimpleBlock(cur)) break;
            const part = blockNorm(cur);
            run.push(cur);
            if (part) joined = joined + ' ' + part;
            if (joined === target.norm) {
              replaceOrDrop(run, target.tag);
              scrubbed = true;
              matched = true;
              break;
            }
            if (!target.norm.startsWith(joined)) break;
            cur = cur.nextElementSibling;
          }
          if (matched) break;
        }
        if (matched) continue;

        // D3: prose + leaked tagless lines mixed inside the same <p>/<div> separated by <br>.
        const mixedHits = blocks.filter(el =>
          el.isConnected && !el.querySelector('p,div,blockquote,table,ul,ol') && blockNorm(el).includes(target.norm)
        );
        for (const el of mixedHits) {
          if (!el.isConnected) continue;
          if (mixedHits.some(other => other !== el && other.isConnected && el.contains(other))) continue;
          const lines = el.innerHTML.split(/<br\s*\/?>|\r?\n/i);
          let foundRange = null;
          for (let i = 0; i < lines.length && !foundRange; i++) {
            const firstNorm = normPicText(stripHtmlText(lines[i]));
            if (!firstNorm || !target.norm.startsWith(firstNorm)) continue;
            let acc = firstNorm;
            if (acc === target.norm) { foundRange = [i, i]; break; }
            for (let j = i + 1; j < lines.length; j++) {
              const part = normPicText(stripHtmlText(lines[j]));
              if (part) acc = acc + ' ' + part;
              if (acc === target.norm) { foundRange = [i, j]; break; }
              if (!target.norm.startsWith(acc)) break;
            }
          }
          if (!foundRange) continue;
          const [from, to] = foundRange;
          const kept = [...lines.slice(0, from), ...lines.slice(to + 1)];
          const keptPlain = normPicText(stripHtmlText(kept.join('\n')));
          if (!keptPlain) {
            replaceOrDrop([el], target.tag);
          } else {
            el.innerHTML = kept.join('<br>').replace(/^(?:<br>\s*)+|(?:<br>\s*)+$/gi, '');
            if (!externalOnly && !passive && !usedD.has(target.tag.hash)) {
              usedD.add(target.tag.hash);
              if (from === 0) el.before(makePicSpan(doc, target.tag));
              else el.after(makePicSpan(doc, target.tag));
            }
          }
          scrubbed = true;
          break;
        }
      }
    }
    return scrubbed;
  }

  /** Renders pictures that belong outside .mes_text (compatGallery mode or framed/iframe floors) cleanly below .mes_text. */
  function syncExternalGallery(element, id, message, tags, {passive = false, forceAll = false, allowMissing = false} = {}) {
    const existing = [...element.querySelectorAll('[data-sttts-owned="pic-gallery"]')].find(n => n.closest('.mes[mesid]') === element) || null;
    const mesText = element.querySelector('.mes_text');
    const inlineRoot = mesText || element;
    const inlineHashes = new Set(
      [...inlineRoot.querySelectorAll('[data-sttts-pic]')]
        .filter(n => !n.closest?.('[data-sttts-owned="pic-gallery"]') && n.dataset?.stttsToken === marker)
        .map(n => n.dataset.stttsHash)
    );
    const wanted = !tags.length ? [] : forceAll ? tags : allowMissing ? tags.filter(t => !inlineHashes.has(t.hash)) : [];
    if (!wanted.length) {
      existing?.remove();
      return false;
    }
    const doc = element.ownerDocument || globalThis.document;
    if (passive) {
      const plainUrls = forceAll ? new Set() : new Set(
        [...inlineRoot.querySelectorAll('img[data-sttts-plain]')]
          .filter(n => !n.closest?.('[data-sttts-owned="pic-gallery"]'))
          .map(n => n.getAttribute('src') || '')
      );
      const done = wanted.map(tag => ({tag, pic: shown(message, tag.hash)})).filter(x => x.pic?.url && !plainUrls.has(x.pic.url));
      if (!done.length) { existing?.remove(); return false; }
      const gallery = existing || doc.createElement('div');
      gallery.className = 'sttts-pic-gallery';
      gallery.dataset.stttsOwned = 'pic-gallery';
      gallery.dataset.stttsToken = marker;
      const sig = 'passive|' + done.map(x => `${x.tag.hash}:${x.pic.url}`).join(',');
      if (gallery.dataset.stttsGallery !== sig) {
        gallery.dataset.stttsGallery = sig;
        gallery.innerHTML = done.map(({tag, pic}) => `<img data-sttts-plain src="${esc(pic.url)}" alt="${esc(tag.prompt)}" loading="lazy">`).join('');
      }
      if (!gallery.isConnected) { if (mesText?.parentElement) mesText.after(gallery); else element.append(gallery); }
      return true;
    }
    const gallery = existing || doc.createElement('div');
    gallery.className = 'sttts-pic-gallery';
    gallery.dataset.stttsOwned = 'pic-gallery';
    gallery.dataset.stttsToken = marker;
    const sig = wanted.map(t => t.hash).join(',') + '|' + marker;
    if (gallery.dataset.stttsGallery !== sig) {
      const byHash = new Map([...gallery.querySelectorAll(':scope > [data-sttts-pic]')].filter(n => n.dataset?.stttsToken === marker).map(n => [n.dataset.stttsHash, n]));
      const nextNodes = wanted.map(tag => byHash.get(tag.hash) || makePicSpan(doc, tag));
      gallery.replaceChildren(...nextNodes);
      gallery.dataset.stttsGallery = sig;
    }
    if (!gallery.isConnected) {
      if (mesText?.parentElement) mesText.after(gallery);
      else element.append(gallery);
    }
    for (const el of gallery.querySelectorAll('[data-sttts-pic]')) {
      if (el.dataset.stttsToken !== marker) continue;
      const tag = wanted.find(t => t.hash === el.dataset.stttsHash);
      if (tag) fill(el, id, message, tag, {pinScroll: true});
    }
    return true;
  }

  /** Fills every picture placeholder in the rendered chat (scoped to `only` message IDs when provided).
   *  The tavern's sanitizer renames classes in messages (sttts-pic becomes custom-sttts-pic), so placeholders are found by their data attributes. */
  function decorate(currentMessage, only = null, {allowExternal = null, isEditing = null, isLive = null} = {}) {
    const elements = only
      ? [...only].map(id => document.querySelector(`#chat .mes[mesid="${id}"]`)).filter(Boolean)
      : document.querySelectorAll('#chat .mes[mesid]');
    const compatGallery = settings().draw?.compatGallery === true;
    const passive = settings().general?.hideStoryWaves === true;
    for (const element of elements) {
      const id = Number(element.getAttribute('mesid')), message = context().chat[id];
      const mesText = element.querySelector('.mes_text');
      const hasGallery = !!element.querySelector('[data-sttts-owned="pic-gallery"]');
      if (!message || !currentMessage(id)) {
        if (hasGallery) element.querySelectorAll('[data-sttts-owned="pic-gallery"]').forEach(n => n.remove());
        continue;
      }
      const drawEnabled = settings().draw?.enabled === true;
      const allTags = messagePics(message);
      const inlineRoot = mesText || element;
      const inlinePlaceholders = [...inlineRoot.querySelectorAll('[data-sttts-pic]')].filter(el => !el.closest?.('[data-sttts-owned="pic-gallery"]'));
      const mountedHashes = !drawEnabled && inlinePlaceholders.length
        ? new Set(inlinePlaceholders.filter(el => el.dataset.stttsToken === marker && el.dataset.stttsHash).map(el => el.dataset.stttsHash))
        : null;
      const tags = drawEnabled
        ? allTags
        : allTags.filter(t => (t.tagName === 'i-img' && Boolean(t.spec)) || !!shown(message, t.hash) || mountedHashes?.has(t.hash));
      if (!tags.length) {
        if (hasGallery) element.querySelectorAll('[data-sttts-owned="pic-gallery"]').forEach(n => n.remove());
        continue;
      }
      const allowExt = compatGallery || Boolean(allowExternal?.(id, element));
      const canScrub = !isEditing?.(element) && !isLive?.(id, element);
      const scrubbed = canScrub && mesText ? scrubLeakedPictureDom(mesText, tags, {externalOnly: allowExt, passive, rawMessage: message.mes, strictMatch: !drawEnabled}) : false;
      if (!compatGallery && !passive) {
        for (const el of inlinePlaceholders) {
          if (el.dataset.stttsToken !== marker) continue;
          const tag = tags.find(t => t.hash === el.dataset.stttsHash);
          if (tag) fill(el, id, message, tag, {pinScroll: true});
        }
      }
      // Avoid creating a duplicate external gallery while an inline stale placeholder is awaiting verified adoption,
      // or while the reply is streaming / open in the editor. Otherwise any picture omitted by a third-party
      // preset/script falls back cleanly to the floor's external gallery without touching .mes_text.
      const awaitingAdopt = !compatGallery && inlinePlaceholders.some(el => el.dataset.stttsToken !== marker);
      syncExternalGallery(element, id, message, tags, {
        passive,
        forceAll: compatGallery,
        allowMissing: !awaitingAdopt && canScrub && (allowExt || scrubbed || Boolean(mesText)),
      });
    }
  }

  /** Handles clicks inside picture blocks. Returns true when the click was ours. */
  function click(event) {
    if (lateSecondTap(event)) return true;
    const button = event.target.closest('[data-sttts-pic-action]');
    const box = button?.closest('[data-sttts-pic]');
    if (!box || box.dataset.stttsToken !== marker) return false;
    event.preventDefault();
    const id = Number(box.closest('.mes[mesid]')?.getAttribute('mesid')), message = context().chat[id];
    const tag = message && parsePictures(message.mes).find(t => t.hash === box.dataset.stttsHash);
    if (!tag) return true;
    if (button.dataset.stttsPicAction === 'tap') tap(id, message, tag, button);
    else act(button.dataset.stttsPicAction, id, message, tag, button);
    return true;
  }
  /** One tap folds or unfolds; a second tap within DOUBLE_TAP opens the viewer instead. */
  function tap(id, message, tag, source) {
    const key = id + ':' + tag.hash;
    if (first && !first.done && first.key === key) {
      clearTimeout(first.timer);
      first = null;
      act('zoom', id, message, tag, source.closest('[data-sttts-pic]')?.querySelector('img') ? source : null);
      return;
    }
    if (first && !first.done) { clearTimeout(first.timer); toggle(first); }
    const t = first = {key, id, message, tag, source, was: folds.get(key) ?? settings().draw.fold, at: Date.now(), rect: source.getBoundingClientRect?.(), done: false};
    t.timer = setTimeout(() => toggle(t), DOUBLE_TAP);
  }
  function toggle(t) { t.done = true; act(t.was ? 'unfold' : 'fold', t.id, t.message, t.tag, t.source); }
  function findPicBox(id, hash, source = null) {
    const direct = source?.closest?.('[data-sttts-pic]');
    if (direct && direct.isConnected && direct.dataset.stttsToken === marker && direct.dataset.stttsHash === hash) return direct;
    const mes = document.querySelector?.(`#chat .mes[mesid="${id}"]`);
    if (!mes) return null;
    for (const node of mes.querySelectorAll('[data-sttts-pic]')) {
      if (node.dataset.stttsToken === marker && node.dataset.stttsHash === hash) return node;
    }
    return null;
  }
  function toggleFoldPinned(action, id, message, tag, source = null) {
    const box = findPicBox(id, tag.hash, source);
    const scroller = box?.closest?.('#chat') || document.querySelector?.('#chat');
    const canPin = !!(box && scroller && typeof box.getBoundingClientRect === 'function' && typeof scroller.getBoundingClientRect === 'function');
    const beforeTop = canPin ? box.getBoundingClientRect().top - scroller.getBoundingClientRect().top : null;
    folds.set(id + ':' + tag.hash, action === 'fold');
    if (!box) { scheduleRender([id]); return; }
    fill(box, id, message, tag, {eager: action === 'unfold'});
    if (!canPin) return;
    // Keep the tapped picture anchored in the viewport: on fold from partway down a tall image, pull the collapsed
    // pill cleanly to the top edge instead of letting it fly off-screen while the next floor slams into view.
    const targetTop = action === 'fold' && beforeTop < 0 ? 12 : beforeTop;
    const pin = () => {
      if (!box.isConnected || !scroller.isConnected) return;
      const delta = (box.getBoundingClientRect().top - scroller.getBoundingClientRect().top) - targetTop;
      if (Math.abs(delta) > 1) scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
    };
    pin();
    const pinnedAt = scroller.scrollTop;
    const img = action === 'unfold' ? box.querySelector('img') : null;
    if (img && (!img.complete || !(Number(img.getAttribute('width')) > 0 && Number(img.getAttribute('height')) > 0))) {
      img.addEventListener('load', () => {
        if (Math.abs(scroller.scrollTop - pinnedAt) < 4) pin();
      }, {once: true});
    }
  }
  /** A second tap that came after the picture already folded or unfolded, on the spot where it was tapped first. */
  function lateSecondTap(event) {
    const t = first, r = t?.rect, x = event.clientX, y = event.clientY;
    if (!t?.done || Date.now() - t.at > SLOW_TAP || !r?.width || !(x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return false;
    first = null;
    event.preventDefault();
    folds.set(t.key, t.was);
    scheduleRender([t.id]);
    act('zoom', t.id, t.message, t.tag);
    return true;
  }
  function act(action, id, message, tag, source = null) {
    const pic = shown(message, tag.hash);
    if (action === 'draw' || action === 'redo') {
      const approval = paidButtons.get(source), paidSource = approval?.source;
      if (settings().draw.mode !== 'manual' && paidSource && paidSource === storyDrawSource(settings().draw) &&
          approval.plan === storyReferences(message, tag, inputsFor(settings(), tag, message.mes, message))) {
        const swipe = message.swipe_id;
        const valid = () => {
          const cur = context().chat[id];
          return sameStoryMsg(cur, message) && cur.swipe_id === swipe && backend.drawReady() &&
            settings().draw.mode !== 'manual' && storyDrawSource(settings().draw) === paidSource && parsePictures(cur.mes).some(t => t.hash === tag.hash);
        };
        generate(id, tag, {permission: 'paid', valid});
      } else generate(id, tag, {interactive: true});
    }
    if (action === 'cancel') backend.drawQueue?.cancel?.(jobKey(id, tag));
    if (action === 'open') Promise.resolve(wardrobeReady?.()).catch(() => null).then(() => openDraw({...inputsFor(settings(), tag, message.mes, message), tag: tag.prompt, seed: pic?.seed}));
    if (action === 'fold' || action === 'unfold') { toggleFoldPinned(action, id, message, tag, source); }
    if ((action === 'prev' || action === 'next') && pic) {
      keep(message, tag.hash, versionsOf(stored(message, tag.hash)), pic.index + (action === 'next' ? 1 : -1));
      saveSoon();
      scheduleRender([id]);
    }
    if (action === 'zoom' && pic) {
      let viewer; const swipe=message.swipe_id;
      const list = versionsOf(stored(message, tag.hash));
      let customAlbums = [];
      const reloadAlbums = async () => {
        if (typeof backend.listAlbums !== 'function') { customAlbums = []; return customAlbums; }
        const rows = await backend.listAlbums().catch(() => []);
        customAlbums = (Array.isArray(rows) ? rows : []).filter(a => a && a.id && a.id !== FAVORITES);
        return customAlbums;
      };
      const albumsForVersion = ver => {
        const pid = ver?.photoId;
        if (!pid) return [];
        return customAlbums.filter(a => Array.isArray(a.photos) && a.photos.includes(pid));
      };
      // Paging in the viewer also changes which version the chat shows.
      const pick = i => { if (i !== shown(message, tag.hash)?.index) { keep(message, tag.hash, list, i); saveSoon(); scheduleRender([id]); } };
      const canSwitchStyle = () => (settings()?.draw?.styles?.length || 0) >= 2 && typeof backend.saveDraw === 'function';
      const canPickAlbum = () => typeof backend.listAlbums === 'function' && typeof backend.addToAlbum === 'function' && typeof backend.removeFromAlbum === 'function' && typeof backend.saveAlbum === 'function';
      const openAlbumPanel = async (i, vctx, direct = false) => {
        await reloadAlbums();
        const {buildAlbumPicker} = await import('./host-album-picker.js');
        const picker = buildAlbumPicker({
          doc: document,
          direct,
          backLabel: direct ? '关闭' : '返回',
          getAlbums: () => customAlbums,
          isInAlbum: albumId => {
            const pid = list[i]?.photoId;
            return !!pid && Boolean(customAlbums.find(a => a.id === albumId)?.photos?.includes(pid));
          },
          onToggleAlbum: async (album, put) => {
            const pid = await albumCopy(message, tag, list, i);
            if (put) await backend.addToAlbum(album.id, [pid]);
            else await backend.removeFromAlbum(album.id, [pid]);
            await reloadAlbums();
            vctx.paintActions();
            notice(put ? `已放入相簿「${album.name}」` : `已移出相簿「${album.name}」`);
          },
          onCreateAlbum: async name => {
            const created = await backend.saveAlbum({name});
            try {
              const pid = await albumCopy(message, tag, list, i);
              await backend.addToAlbum(created.id, [pid]);
              notice(`已新建相簿「${created.name}」并放入`);
            } finally {
              await reloadAlbums();
              vctx.paintActions();
            }
          },
          onBack: () => direct ? vctx.closeMenu() : vctx.back(),
          onError: error => notice(error?.message || '操作失败'),
        });
        vctx.showPanel(picker.el, picker.focus);
      };
      const openStylePanel = async vctx => {
        const {buildStylePicker} = await import('./host-style-picker.js');
        const picker = buildStylePicker({
          doc: document,
          theme: 'viewer',
          getDraw: () => settings()?.draw,
          onPick: style => {
            backend.saveDraw({activeStyle: style.id, randomStyle: false});
            vctx.paintActions();
            notice(`已切换画风：${style.name}`);
            return true;
          },
          onRoll: style => {
            backend.saveDraw({activeStyle: style.id, randomStyle: false});
            vctx.paintActions();
            notice(`随机抽到画风：${style.name}`);
            return true;
          },
          onToggleRandom: on => {
            backend.saveDraw({randomStyle: on});
            vctx.paintActions();
            notice(on ? '已开启：每次正文生图随机换画风' : '已关闭每次随机换画风');
            return true;
          },
          onBack: () => vctx.back(),
          onRedraw: () => { vctx.close(); act('redo', id, message, tag); },
        });
        vctx.showPanel(picker.el, picker.focus);
      };
      Promise.all([viewerCode(), Promise.resolve(backend.favoritePhotoIds?.()).catch(() => null), reloadAlbums()]).then(([{openImageViewer}, ids]) => (hearts = new Set(ids || []), viewer=openImageViewer({doc: document, from: source?.querySelector?.('img') || source,
        gallery: {items: list.map(v => ({src: v.url, alt: tag.prompt, info: pictureInfo(v, tag)})), index: pic.index, onIndex: pick},
        actions: [
          {
            label: i => list[i].photoId && hearts.has(list[i].photoId) ? '♥ 已收藏' : '♡ 收藏',
            title: canPickAlbum() ? '点击收藏到 ♥，长按放入指定相簿' : '',
            run: i => toggleHeart(message, tag, list, i).then(() => false, error => { notice(error.message); return false; }),
            ...(canPickAlbum() ? {longPress: (i, vctx) => openAlbumPanel(i, vctx, true).then(() => false, error => { notice(error.message); return false; })} : {}),
          },
          downloadAction(document, i => ({source: list[i].url, name: [(list[i].characters || []).join('、') || context()?.name2 || 'ST-iPhonie', list[i].seed].filter(v => v !== undefined && v !== '').join('_')}), notice),
          {label: '重画', run: () => act('redo', id, message, tag)}
        ],
        moreActions: [
          {group: '画面与画风', items: [
            ...(canSwitchStyle() ? [{label: '切换画风', sub: () => settings()?.draw?.randomStyle ? '每次随机' : (activeStyle(settings().draw)?.name || ''), wide: true, run: (i, vctx) => openStylePanel(vctx).then(() => false, error => { notice(error.message); return false; })}] : []),
            {label: '改提示词再画', run: () => rewrite(id, tag).then(ok => ok ? undefined : false, error => { notice(error.message); return false; })},
            {label: '在绘图中打开', run: () => act('open', id, message, tag)}
          ]},
          {group: '管理', items: [
            ...(canPickAlbum() ? [{label: '放入相簿', sub: i => { const n = albumsForVersion(list[i]).length; return n ? `已在 ${n} 个相簿` : '不进 ♥ 收藏'; }, wide: true, run: (i, vctx) => openAlbumPanel(i, vctx, false).then(() => false, error => { notice(error.message); return false; })}] : []),
            {label: '替换图片', run: () => replacePicture(storyPickerContext(document, notice), backend.api(), () => viewer.close(), async photoId => {
              const photo = await backend.library.getPhoto(photoId);
              if (!photo?.blob) throw Error('图片已不存在');
              const url = await upload(photo.blob, 'st-iphonie-' + Date.now());
              if (context().chat[id] !== message || message.swipe_id !== swipe || !parsePictures(message.mes).some(t => t.hash === tag.hash)) {
                await removeFile(url).catch(() => {});
                throw Error('正文已变化，请重新打开插图');
              }
              const versions = [...versionsOf(stored(message, tag.hash)), {url, photoId, at: Date.now(), prompt: tag.prompt}];
              const previous = stored(message, tag.hash);
              keep(message, tag.hash, versions, versions.length - 1);
              const changed = stored(message, tag.hash);
              try { await context().saveChat(); }
              catch (error) {
                if (stored(message, tag.hash) === changed) message.extra.sttts_pics[tag.hash] = previous;
                throw error;
              }
              scheduleRender([id]);
            }).run()},
            {label: '收起', run: () => act('fold', id, message, tag)},
            {label: '删除这版', wide: true, center: true, danger: true, run: i => { pick(i); return remove(id, tag).then(done => done ? undefined : false, error => { notice(error.message); return false; }); }}
          ]}
        ]}))).catch(error => notice(error.message));
    }
    if (action === 'delete') remove(id, tag).catch(error => notice(error.message));
  }
  /** The 参数 panel of the viewer for one version. */
  function pictureInfo(v, tag) {
    return [
      ['模型', NAI_MODEL_NAMES?.[v.model] || v.model],
      ...(v.styleName ? [['画风', v.styleName]] : []),
      ['尺寸', v.width && v.height ? `${v.width} × ${v.height}` : ''],
      ...(v.referenceRole ? [['参考角色', v.referenceRole]] : []),
      ['步数', v.steps],
      ['种子', v.seed],
      ['角色', v.characters ? (v.characters.length ? v.characters.join('、') : '没有补角色外貌') : ''],
      ['画于', v.at ? new Date(v.at).toLocaleString('zh-CN', {hour12: false}) : ''],
      ['出图块', tag.spec ? tag.body || '' : tag.prompt]
    ];
  }
  /** Deletes the version on screen (file and record). Returns false when the user cancels. */
  /** Reads a picture's English tags in Chinese ('translate'), or changes them the way the user says ('revise'), with the phone's text model. */
  async function tagText(text, mode, wish = '') {
    if (!String(text).trim()) throw Error('框里是空的');
    const answer = tagTextAnswer(await backend.generateText(context(), {use: 'picture', prompt: tagTextRequest(settings(), text, mode, wish), plainText: true, trimNames: false, responseLength: Math.min(6000, 1500 + String(text).length * 3)}));
    if (!answer) throw Error('模型没有回内容，再试一次');
    return answer;
  }
  /**
   * 改提示词再画: the tag's prompt (a whole block, or the tags) is changed in the message itself, so it stays changed,
   * and drawn again. The versions drawn before stay with it, to compare.
   */
  async function rewrite(id, tag) {
    const message = context().chat[id];
    if (!message || !parsePictures(message.mes).some(t => t.hash === tag.hash)) throw Error('这条消息已经变了，找不到这张图');
    const before = tag.spec ? tag.body : tag.prompt;
    const after = await editTags({doc: document, text: before, ask: tagText,
      about: tag.spec ? '整个出图块都能改：场景、角色、站位。改的会写回正文里，以后重画也用它；之前画的几版还在，可以左右滑着比。' : '画这张图用的英文 tag。改的会写回正文里；之前画的几版还在，可以左右滑着比。'});
    const value = after?.trim();
    if (!value) return false;
    const now = context().chat[id];
    if (now !== message || !parsePictures(message.mes).some(t => t.hash === tag.hash)) throw Error('这条消息已经变了，找不到这张图');
    let fresh = tag;
    if (value !== before.trim()) {
      const segment = message.mes.slice(tag.start, tag.end), at = segment.indexOf(before);
      if (!before || at < 0) throw Error('没在正文里找到这张图的提示词');
      // In prompt="…" a double quote would end it; tags never need angle brackets.
      const delimiter = /\bprompt\s*=\s*(["'“])/i.exec(segment.slice(0, at))?.[1];
      const safe = tag.spec ? value.replace(/<\/?(?:i-img|img)(?=[\s/>])/gi, '') : value.replace(/[<>]/g, '').replace(delimiter === "'" ? /'/g : delimiter === '“' ? /”/g : /"/g, delimiter === "'" ? '’' : "'");
      const proposed = message.mes.slice(0, tag.start) + segment.slice(0, at) + safe + segment.slice(at + before.length) + message.mes.slice(tag.end);
      fresh = parsePictures(proposed).find(t => t.index === tag.index);
      if (!fresh) throw Error('改完认不出这张图了，检查一下格式');
      message.mes = proposed;
      if (Array.isArray(message.swipes) && Number.isInteger(message.swipe_id) && message.swipes[message.swipe_id] != null) message.swipes[message.swipe_id] = proposed;
      const record = stored(message, tag.hash);
      if (record && fresh.hash !== tag.hash) { message.extra.sttts_pics[fresh.hash] = record; delete message.extra.sttts_pics[tag.hash]; }
      await context().saveChat();
      redrawMessage(id, message);
      scheduleRender([id]);
    }
    generate(id, fresh, {interactive: true});
    return true;
  }
  async function remove(id, tag) {
    const message = context().chat[id], pic = shown(message, tag.hash);
    const others = pic ? pic.count - 1 : 0;
    if (!pic || !await storyPickerContext(document, notice).confirm('删除这张图？', `图片文件也会从酒馆删除。${others ? `这个标签还有 ${others} 个别的版本。` : '之后可以点“重新生成”再画。'}`)) return false;
    if (context().chat[id] !== message || shown(message, tag.hash)?.url !== pic.url) return false;
    await removeFile(pic.url);
    const list = versionsOf(stored(message, tag.hash)).filter((_, i) => i !== pic.index);
    keep(message, tag.hash, list, pic.index - 1);
    await context().saveChat();
    scheduleRender([id]);
    return true;
  }
  /** Pictures stored in the open chat, counting every version. */
  function pictureStats() {
    let count = 0;
    for (const m of context()?.chat || []) for (const record of Object.values(m?.extra?.sttts_pics || {})) count += versionsOf(record).length;
    return {count};
  }
  /** Deletes every picture (all versions) of the open chat from the tavern; their tags show "点击生成" again. */
  async function clearPictures() {
    const ctx = context();
    const startChat = ctx.getCurrentChatId?.() ?? ctx.chatId;
    const sameChat = () => (context().getCurrentChatId?.() ?? context().chatId) === startChat;
    const targets = [...(ctx.chat || [])];
    let count = 0, failed = 0, changed = false;
    for (const m of targets) {
      if (!sameChat()) break;
      const pics = m?.extra?.sttts_pics;
      if (!pics) continue;
      for (const record of Object.values(pics)) for (const version of versionsOf(record)) {
        try { await removeFile(version.url); count++; } catch { failed++; }
      }
      if (!sameChat()) break;
      delete m.extra.sttts_pics;
      changed = true;
    }
    if (changed && sameChat()) {
      await context().saveChat();
      scheduleRender();
    }
    return {count, failed};
  }

  // ---------- Bridge helpers for the phone ----------
  function recentMessages(limit = 8) {
    const chat = context().chat, rows = [];
    for (let id = chat.length - 1; id >= 0 && rows.length < limit; id--) {
      const m = chat[id];
      if (!m || m.is_system) continue;
      rows.push({id, name: m.name || (m.is_user ? '我' : '角色'), user: !!m.is_user, preview: String(m.mes || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').slice(0, 60)});
    }
    return rows;
  }
  async function insertImage(id, photoId) {
    const ctx = context(), message = ctx.chat[id];
    const startChat = ctx.getCurrentChatId?.() ?? ctx.chatId;
    const stillSame = () => {
      const live = context();
      return (live.getCurrentChatId?.() ?? live.chatId) === startChat && live.chat?.[id] === message;
    };
    if (!message) throw Error('这条消息已经不存在');
    const photo = await backend.library.getPhoto(photoId);
    if (!photo) throw Error('图片已不在相册中');
    if (!stillSame()) throw Error('聊天已切换，已取消插入图片');
    const url = await upload(photo.blob, 'st-iphonie-' + Date.now());
    if (!stillSame()) {
      await removeFile(url).catch(() => {});
      throw Error('聊天已切换，已清理并取消插入图片');
    }
    message.extra ??= {};
    if (!Array.isArray(message.extra.media)) message.extra.media = [];
    message.extra.inline_image = !(message.extra.media.length && !message.extra.inline_image);
    message.extra.media.push({url, type: 'image', title: photo.name, source: 'generated'});
    message.extra.media_index = message.extra.media.length - 1;
    const element = globalThis.$?.(`#chat .mes[mesid="${id}"]`);
    if (element?.length && context().appendMediaToMessage) context().appendMediaToMessage(message, element);
    await context().saveChat();
    return {id, url};
  }
  /** One selected scene, inserted only after its original paragraph and only in its original reply version. */
  async function drawSelection({snap, text, end, context: nearby = ''}) {
    const ctx=context(), message=ctx.chat[snap.id], chat=ctx.getCurrentChatId?.()??ctx.chatId;
    const guard=backend.spaceGuard?.() || (()=>true);
    const valid=()=>guard() && chat===snap.chat && (context().getCurrentChatId?.()??context().chatId)===chat && context().chat[snap.id]===message && message===snap.message && message?.mes===snap.raw && message?.swipe_id===snap.swipe;
    if(!valid() || !text?.trim() || !Number.isInteger(end) || end<0 || end>snap.raw.length)throw Error('正文已经变化，请重新选择文字');
    if(selectionJobs.has(message))throw Error('正在为这条回复的选段生图');
    const old=parsePictures(snap.raw);
    if(afterReplies.get(message)?.running || planning.has(snap.id) || old.some(t=>jobs.get(jobKey(snap.id,t))?.state==='generating'))throw Error('这条回复正在处理，请稍后再试');
    selectionJobs.add(message);
    try {
      const source = storyDrawSource(settings().draw);
      const withStoryRef = settings().draw.engine === 'nai' && settings().draw.storyNaiRef;
      let permission = withStoryRef ? null : await allowed(true);
      if (!withStoryRef && !permission) return;
      if(!valid())throw Error('正文已经变化，请重新选择文字');
      notice('正在为选中文字构思画面……');
      const state=settings(), prompt=selectionRequest(state,{text,nearby,only:castNow()});
      const reply=await backend.generateText(ctx,{use:'picture',prompt,plainText:true,trimNames:false,responseLength:promptLength(state)});
      if(!valid())throw Error('正文已经变化，旧的选段任务已停止');
      const block=selectionBlock(state,reply);
      const addition='\n\n'+block+'\n', raw=snap.raw.slice(0,end)+addition+snap.raw.slice(end), tags=parsePictures(raw), tag=tags.find(t=>t.start===end+2);
      if(!tag)throw Error('这次提示词无法作为正文图片保存');
      const selSettings = settings(), chosen = chooseStyle(selSettings.draw);
      const inputs = inputsFor(selSettings, tag, raw, message, chosen.override);
      const plan = storyReferences(message, tag, inputs);
      await plan.ready;
      const current=()=>valid() && storyDrawSource(settings().draw)===source && (!plan.key || settings().draw.storyNaiRef);
      if (!current()) return;
      permission ??= await allowed(true, inputs.params, '', plan.refs);
      if (!permission || !current()) return;
      const result=await backend.generateImage({...inputs,refs:plan.refs,...(chosen.style?.name ? {styleName: chosen.style.name} : {}),valid:current,allowPaid:permission==='paid',name:'chat',key:'selection:'+snap.id+':'+end,label:'选段生图 · '+text.slice(0,24)});
      if(!valid()){notice('正文已变化，生成的图片已保留在相册，没有插入旧位置');return;}
      const url=await upload(result.blob,'st-iphonie-'+Date.now());
      if(!valid()){notice('正文已变化，生成的图片已保留在相册，没有插入旧位置');return;}
      const previous=structuredClone(message.extra?.sttts_pics||{}),pics={...previous};
      for(const t of old)delete pics[t.hash];
      for(const t of old){const next=tags.find(n=>n.start===t.start+(t.start>=end?addition.length:0));if(next && previous[t.hash])pics[next.hash]=previous[t.hash];}
      pics[tag.hash]={versions:[{url,photoId:result.photoId,seed:result.seed,width:result.params.width,height:result.params.height,model:result.params.model,prompt:tag.prompt,characters:inputs.names,referenceRole:plan.name,...(chosen.style?.name ? {styleName: chosen.style.name} : {}),at:Date.now()}],index:0};
      message.mes=raw;message.extra??={};message.extra.sttts_pics=pics;
      if(Array.isArray(message.swipes))message.swipes[message.swipe_id??0]=raw;
      try{await context().saveChat();}catch(error){
        if(context().chat[snap.id]===message && message.mes===raw){message.mes=snap.raw;message.extra.sttts_pics=previous;if(Array.isArray(message.swipes))message.swipes[snap.swipe??0]=snap.raw;}
        throw Error('图片已保留在相册，但正文保存失败：'+error.message);
      }
      if(context().chat[snap.id]===message)redrawMessage(snap.id,message);
      scheduleRender([snap.id]);
    } finally {selectionJobs.delete(message);}
  }
  async function suggestPrompt() {
    // The same text model as everything else in the phone (引擎 → 文字模型): the tavern's model without its story
    // preset, or the custom API. The tavern's quiet generation would carry the whole story preset, and with it a
    // chain of thought or XML template the model then writes out.
    const ctx = context(), chat = ctx.chat || [];
    const prompt = suggestRequest(settings(), {before: before(chat.length, 6), only: castNow()});
    const reply = await backend.generateText(ctx, {use: 'picture', prompt, plainText: true, trimNames: false, responseLength: promptLength(settings())});
    const result = readSuggestion(settings(), reply);
    if (!result.prompt) throw Error('模型没有写出提示词，再试一次');
    return withCount(result);
  }
  /**
   * A line written up to the NovelAI budget. Models cannot count tokens and often stop at half: the line is counted
   * with NovelAI's own tokenizer and, while it holds less than three quarters of the room, the model is asked (twice at
   * most) to add detail. A longer answer that would go over the limit is not taken. {prompt, people, tokens, budget}.
   */
  /** The line with how many NovelAI tokens it holds, and the room it had ({tokens, budget}; none without NovelAI). */
  async function withCount(result, cast = []) { return fillUp(null, result, cast); }
  async function fillUp(prompt, first, cast = []) {
    const s = settings(), b = s.draw?.engine === 'nai' ? tokenBudget(s.draw.params?.model) : null;
    if (!b) return first;
    let count = estimateTokens;
    try { count = await loadCounter(b.kind); } catch { /* no tokenizer: estimated */ }
    const n = budgetNumbers(s);
    if (!n) return first;
    // The looks of the people already in 角色 come out of the same room.
    const looks = s.routes.filter(r => r.appearance?.trim() && cast.some(c => sameName(c, r.name))).reduce((sum, r) => sum + countField(count, r.appearance), 0);
    const left = Math.max(0, n.left - looks);
    let result = first, used = countField(count, first.prompt), messages = prompt;
    for (let round = 0; prompt && round < 2 && used < left * 0.75; round++) {
      messages = fillUpRequest(messages, {prompts: s.promptRules, line: result.prompt, people: result.people, used, left, tags: Math.floor((left - used) / tagCost(count)), sentences: sentenceCount(s)});
      let more;
      try { more = readSuggestion(s, await backend.generateText(context(), {use: 'picture', prompt: messages, plainText: true, trimNames: false, responseLength: promptLength(s)})); } catch { break; }
      const now = countField(count, more.prompt);
      if (!more.prompt || now <= used || now > left) break;
      result = {prompt: more.prompt, people: [...new Set([...result.people, ...more.people])]};
      used = now;
    }
    return {...result, tokens: used, budget: left};
  }
  /** 帮我写: a prompt line for what the user describes (a few words, Chinese is fine). */
  async function writePrompt(idea, cast = [], {explicitCast = false, describedLook = ''} = {}) {
    if (!String(idea || '').trim()) throw Error('先说说想画什么');
    const names = (Array.isArray(cast) ? cast : []).map(String).slice(0, 8), prompt = writeRequest(settings(), {idea, cast: names, only: explicitCast ? [] : castNow(), explicitCast, describedLook: String(describedLook || '').trim().slice(0, 1500)});
    const reply = await backend.generateText(context(), {use: 'picture', prompt, plainText: true, trimNames: false, responseLength: promptLength(settings())});
    const result = readSuggestion(settings(), reply);
    if (!result.prompt) throw Error('模型没有写出提示词，再试一次');
    // Filled up to the limit only when the idea asks for it; otherwise a precise line of whatever length it takes.
    return /写满|填满|上限|尽量(多|长|详细)|越(多|长)越好|\d{3,4}\s*token/i.test(String(idea)) ? fillUp(prompt, result, names) : withCount(result, names);
  }
  const subscriptionLabel = sub => sub ? `${TIER_NAMES[sub.tier] || '未知档位'} · Anlas ${sub.anlas}` : '';

  /** The newest reply from a character: plan its pictures again ('separate') and queue them. */
  async function planLatest() {
    const chat = context().chat;
    for (let id = chat.length - 1; id >= 0; id--) {
      const m = chat[id];
      if (!storyReply(m)) continue;
      if (settings().draw.mode === 'manual') return drawMessage(id);
      const done = await planPictures(id, {force: true});
      if (done) { registerAppearances(context().chat[id]); if (settings().draw.auto) await autoPictures(id); }
      return done;
    }
    throw Error('聊天里还没有角色的回复');
  }
  /** A reply from a character: mode='fill' fills missing tags only; mode='revoice' (default) replaces matched spans while preserving omitted old tags. */
  async function voiceMessage(id, {mode = 'revoice', detailed = false, allowEmpty = false} = {}) {
    const current = context().chat[id], task = current && afterReplies.get(current);
    if (task?.running) {
      const selected = replyRevision(context, id, settings().narration, () => backend.closed ? null : backend.space);
      const done = await task.promise.catch(() => null);
      const now = selected?.current();
      if (!now || (!selected.target() && !(done?.written && task.revision.current() === now && task.raw === now.mes))) throw Error('楼层内容已变化，请重新选择');
      if (done?.voiced) return detailed ? done : done.voiced;
    }
    const m = context().chat[id];
    if (!storyReply(m)) throw Error('这层楼不是角色的回复');
    if (!voice) throw Error('配音没有开');
    const s = settings();
    const coverage = analyzeVoiceCoverage(m.mes, voice.format(), s.narration, {knownFormats: voiceKnownFormats(s)});
    const isFill = mode === 'fill';
    if (isFill && coverage.hasAnyVoiced && !coverage.hasMissing) {
      const done = {voiced: 0, kept: coverage.voicedCount, unmatched: 0, rejectedNonDialogue: 0, status: 'complete', written: false};
      return detailed ? done : 0;
    }
    const bundle = s.general?.manualVoiceBundleAudio === true;
    const wantSounds = !!audio?.soundsAvailable?.() && (bundle || !!audio?.soundsWanted?.()) && !parseSounds(m.mes).length;
    const wantBgm = !!audio?.bgmAvailable?.() && (bundle || !!audio?.bgmWanted?.()) && !parseBgm(m.mes).length;
    const res = await planReply(id, {
      voiced: true,
      pictured: false,
      sounded: wantSounds,
      bgmed: wantBgm,
      revoice: !isFill && coverage.hasAnyVoiced,
      fillOnly: isFill && coverage.hasAnyVoiced,
      allowEmpty,
    });
    if (res.skipped) throw Error('楼层内容已变化，请重新选择');
    return detailed ? res : res.voiced;
  }
  /** The newest reply from a character: voice its lines again (设置 → 正文 → 正文语音 → 给最新回复配音). */
  async function voiceLatest(opts = {}) {
    const chat = context().chat;
    for (let id = chat.length - 1; id >= 0; id--) {
      const m = chat[id];
      if (!storyReply(m)) continue;
      return voiceMessage(id, opts);
    }
    throw Error('聊天里还没有角色的回复');
  }

  async function drawMessage(id) {
    const message = context().chat[id];
    if (!storyReply(message)) throw Error('找不到这层楼的回复');
    if (!backend.drawReady()) throw Error('请先在小手机的绘图 App 配好绘图接口');
    const swipe = message.swipe_id;
    if (!parsePictures(message.mes).length && !await planPictures(id)) return false;
    if (context().chat[id] !== message || message.swipe_id !== swipe) return false;
    if (settings().draw.mode === 'manual') registerAppearances(message);
    const raw = message.mes, draw = settings().draw, source = storyDrawSource(draw), useRef = !!draw.storyNaiRef;
    const valid = () => context().chat[id] === message && message.swipe_id === swipe && message.mes === raw &&
      storyDrawSource(settings().draw) === source && !!settings().draw.storyNaiRef === useRef;
    const tags = parsePictures(raw).filter(tag => !shown(message, tag.hash));
    if (!tags.length) { notice('这层楼的图片已经生成'); return false; }
    await wardrobeReady?.().catch(() => null);
    if (!valid()) return false;
    const shots = [];
    for (const tag of tags) {
      const liveSettings = settings(), chosen = chooseStyle(liveSettings.draw);
      const inputs = inputsFor(liveSettings, tag, raw, message, chosen.override), plan = storyReferences(message, tag, inputs);
      await plan.ready;
      if (!valid()) return false;
      shots.push({tag, inputs, plan, style: chosen.style});
    }
    if (draw.engine === 'nai') try { await backend.naiSubscription(); } catch { /* unknown cost also needs consent */ }
    if (!valid()) return false;
    const quotes = shots.map(({inputs, plan}) => backend.drawQuote(inputs.params, {refs:plan.refs}));
    const paid = quotes.filter(q => q.free !== true || q.paid).length;
    const refCost = quotes.reduce((total, q) => total + (q.referenceAnlas || 0), 0);
    if (paid && !globalThis.confirm(`共生成 ${shots.length} 张，其中 ${paid} 张可能扣费。${refCost ? '参考图合计额外 +' + refCost + ' Anlas。' : ''}确定生成吗？`)) return false;
    for (const [i, {tag}] of shots.entries()) {
      if (!valid()) break;
      await generate(id, tag, {permission:quotes[i].free === true && !quotes[i].paid ? 'free' : 'paid', valid, prepared:shots[i]});
    }
    return true;
  }
  return {drawFor, tagText, drawSelection, drawMessage, prepareReply, decorate, click, autoPictures, planPictures, planLatest, voiceLatest, voiceMessage, isVoiceSettled, registerAppearances, recentMessages, insertImage, suggestPrompt, writePrompt, subscriptionLabel, pictureStats, clearPictures};
}
