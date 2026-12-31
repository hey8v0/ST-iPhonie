import {readStoryLines} from './story-exact.js';
import {filterStoryLinesForAudience} from './core/memory.js';
// 朋友圈, tavern side. Posts, reactions and replies are generated separately from the story with the tavern's connected
// model (generateRaw), like phone chat replies; nothing is written into the story. Pictures go through the drawing
// queue and only when they are free (NovelAI's free tier); others wait for the user to ask.
import {buildMomentsRequest, parseMoments, pickCrowd, activityNames, MOMENTS_LIMITS, canSeeMoment, canAudienceSeeMoment, formatMomentsForStory, normalizeVisibility, momentInSpace} from './core/moments.js';
import {inSpace, activeChatPreset, cleanTagged} from './core/chat.js';
import {activeText} from './core/llm.js';
import {worldInfoFor, loreOptions} from './host-lore.js';
import {pictureInputs, photoPicture} from './core/draw.js';
import {requestAssistantText, hasCompletionService, loadCompletionModule} from './host-assistant.js';
import {pictureUrl} from './host-chat.js';

export function createMomentsHost({context, settings, backend, notice, memory = null, storage = globalThis.localStorage, onStoryChange = null, ask: askVision = requestAssistantText, loadCompletion = loadCompletionModule, picture = pictureUrl}) {
  // 记忆: private 1-on-1 memoryBooks only enter single-person audiences (never mixed into shared multi-person prompts).
  const remembered = async names => {
    const list = Array.isArray(names) ? names.filter(Boolean) : [];
    return [
      (memory && list.length === 1) ? await memory.aboutPeople(list).catch(() => '') : '',
      backend.lifeMemoryContext?.({audience: 'moments', members: list}) || '',
    ].filter(Boolean).join('\n\n');
  };
  let busy = null, since = 0;
  const pending = new Map();
  const blind = new Set();
  const BRING_KEY = 'sttts.momentBring';
  const loadBring = () => { try { const v = JSON.parse(storage?.getItem(BRING_KEY) || 'null'); return v?.postId && v?.text ? v : null; } catch { return null; } };
  let carried = loadBring();
  let cachedAutoPosts = [];
  let cachedAutoSpace = null;
  let cachedAutoSave = null;
  let cachedAutoPartition = null;
  let autoLoadRun = 0;
  let momentsEventVersion = 0;
  let autoLoadedKey = '';
  let autoLoadedVersion = '';
  let carriedVerifiedId = '';
  let carriedVerifiedVersion = '';
  let carriedVerifiedSpace = '';
  const keepBring = () => { try { if (carried) storage?.setItem(BRING_KEY, JSON.stringify(carried)); else storage?.removeItem(BRING_KEY); } catch { /* private mode */ } };

  const seeKey = ctx => {
    const t = activeText(settings().text);
    if (t.source === 'custom') return `custom:${t.id}:${t.profile || t.model}`;
    let model = '';
    try { model = ctx?.getChatCompletionModel?.() || ''; } catch { /* older tavern */ }
    return `tavern:${ctx?.chatCompletionSettings?.chat_completion_source || ''}:${model}`;
  };
  async function sees(ctx = context()) {
    if (blind.has(seeKey(ctx))) return false;
    if (activeText(settings().text).source === 'custom') return true;
    if (!hasCompletionService(ctx)) return false;
    try { return !!(await loadCompletion()).isImageInliningSupported?.(); } catch { return false; }
  }
  function infoCaption(photo) {
    const rows = Array.isArray(photo?.info) ? photo.info : [];
    for (const label of ['说明', '出图块', '提示词']) {
      const hit = rows.find(row => Array.isArray(row) && row[0] === label && String(row[1] || '').trim());
      if (hit) return String(hit[1]).replace(/\s+/g, ' ').trim().slice(0, 240);
    }
    return '';
  }
  async function enrichPost(post) {
    if (!post || post.imageCaption || post.imageTags || !post.photoId || !backend.library?.getPhoto) return post;
    try {
      const row = await backend.library.getPhoto(post.photoId);
      const caption = infoCaption(row);
      return caption ? {...post, imageCaption: caption} : post;
    } catch { return post; }
  }
  async function postPicture(ctx, post) {
    if (!post?.photoId || !backend.library?.getPhoto || !await sees(ctx)) return '';
    try {
      const row = await backend.library.getPhoto(post.photoId);
      if (row?.blob) return await picture(row.blob);
    } catch (error) { backend.reportDiagnostic?.('朋友圈 · 看图', error, 'warn'); }
    return '';
  }

  const userName = () => context()?.name1 || '我';
  const userPersona = () => String(context()?.powerUserSettings?.persona_description || '').slice(0, 1500);
  function card(name) {
    const c = context()?.characters?.find(ch => ch?.name === name);
    if (!c) return '';
    return [c.description, c.personality && '性格：' + c.personality].filter(Boolean).join('\n')
      .replaceAll('{{char}}', name).replaceAll('{{user}}', userName()).slice(0, 1500);
  }
  /** Everyone who can post: story roles first, then manual contacts. A request names at most MOMENTS_LIMITS.people of them
   *  (pick). */
  const people = () => backend.crowd().map(c => ({name: c.name, persona: c.persona, card: c.persona ? '' : card(c.name)}));
  /** The posts here, newest first. */
  const here = async () => (await backend.moments.list()).filter(p => momentInSpace(p, backend.here(), settings()));
  /** Who this request names: everyone when they fit, else a turn of them (core/moments.js pickCrowd). */
  const pick = (everyone, story, posts, must = []) => {
    const crowd = pickCrowd(everyone, {limit: MOMENTS_LIMITS.people, must: must.filter(n => n && n !== 'me'), story, active: activityNames(posts.slice(0, 40))});
    return {crowd, names: crowd.map(p => p.name)};
  };
  const emit = extra => backend.emit('moments', {busy: !!busy, ...extra});
  /** 世界书 for these people: scanned over their names, the recent story and the posts in question. */
  const lore = (preset, crowd, story, texts) => preset.lore === false ? Promise.resolve('') : worldInfoFor(context, {...loreOptions(preset), report: (...args) => backend.reportDiagnostic?.(...args), persona: userPersona(), characters: crowd.map(p => p.persona || p.card).join('\n'),
    texts: [...story.map(r => `${r.name}: ${r.text}`), ...texts], always: [crowd.map(p => p.name).join('、')]});

  /** One model request at a time; the phone shows it as busy. */
  function run(kind, task) {
    if (pending.has(kind)) return pending.get(kind);
    const previous = busy, ctx = context(), valid = backend.spaceGuard?.() || (() => true), label = kind.split(':')[0];
    const result = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() => {
      if (!valid()) throw Error('酒馆聊天已切换，请回原聊天重试');
      return task(ctx);
    });
    const next = result.finally(() => { pending.delete(kind); if (busy === next) busy = null; emit({kind: label}); });
    pending.set(kind, next); busy = next; emit({kind: label});
    return next;
  }
  async function ask(ctx, requestOrBuilder, picUrl = '') {
    const clean = text => cleanTagged(String(text || ''), activeChatPreset(settings().chat).cleanTags);
    const build = typeof requestOrBuilder === 'function' ? requestOrBuilder : () => requestOrBuilder;
    if (!picUrl) {
      const text = await backend.generateText(ctx, {use: 'moments', prompt: build(''), trimNames: false});
      return clean(text);
    }
    try {
      const result = await askVision(ctx, backend, settings(), build(picUrl), {label: '朋友圈 · 看图', use: 'moments'});
      return clean(typeof result === 'object' && result !== null ? result.text : result);
    } catch (error) {
      backend.reportDiagnostic?.('朋友圈 · 看图', error, 'warn');
      const text = await backend.generateText(ctx, {use: 'moments', prompt: build(''), trimNames: false});
      blind.add(seeKey(ctx));
      return clean(text);
    }
  }
  // Who the user blocked (黑名单) neither posts nor comments: they cannot see the user's 朋友圈, nor the user theirs.
  const base = async () => {
    if (backend.here?.()?.pending) throw Error('酒馆聊天标识尚未就绪，请等聊天加载完后再试');
    const s = settings(), preset = activeChatPreset(s.chat), out = new Set(await backend.blockedNames?.().catch(() => []) || []), everyone = people().filter(p => !out.has(p.name));
    if (!everyone.length) throw Error(out.size ? '能发朋友圈的人都在黑名单里' : '还没有能发朋友圈的人：先在角色 App 里添加角色，或在聊天里添加联系人');
    return {s, preset, everyone, user: userName()};
  };

  /** New posts from the characters. auto: made by the story counter, not by the user. */
  function refresh({auto = false} = {}) {
    return run('refresh', async ctx => {
      const space = backend.cardKey(), save = backend.saveKey(), {s, preset, everyone, user} = await base();
      const feed = await here();
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), {crowd, names} = pick(everyone, story, feed);
      const visibleFeed = feed.filter(p => canAudienceSeeMoment(p, names));
      const recent = await Promise.all(visibleFeed.slice(0, 6).map(enrichPost));
      const momentsAudience = names.length === 1
        ? {mode: 'character', character: names[0], characters: names, app: 'moments_author'}
        : {mode: 'group_intersection', characters: names, app: 'moments_feed'};
      await memory?.ensureStoryReady?.();
      const scopedStory = memory?.filterStoryLines ? memory.filterStoryLines(story, momentsAudience) : filterStoryLinesForAudience(story, momentsAudience, {knownPeople: everyone.map(p => p.name)});
      const request = buildMomentsRequest({prompts: settings().promptRules, preset, earlier: memory?.storyMemory(momentsAudience) || '', mode: 'posts', people: crowd, story: scopedStory, user, userPersona: userPersona(), recent, images: s.moments.images, memory: await remembered(crowd.map(p => p.name)), lore: await lore(preset, crowd, scopedStory, recent.map(p => `${p.author}: ${p.text}`))});
      const found = parseMoments(await ask(ctx, request), {names, user, mode: 'posts'});
      if (!found.posts.length) throw Error('这次没有收到新动态，可以再刷新一次');
      const posts = await backend.momentsMutate(() => backend.moments.add(found.posts.map(p => ({...p, space, ...(save ? {save} : {}), source: auto ? 'auto' : 'manual', imageState: p.imageTags && s.moments.images ? 'waiting' : undefined}))));
      drawNew(posts);
      return posts;
    });
  }
  /** The pictures of new posts (from a refresh, or posted while chatting), when 动态配图 is on. */
  function drawNew(posts) {
    if (settings().moments.images) for (const post of posts || []) if (post.imageTags && !post.photoId) drawImage(post.id).catch(() => {});
  }
  /** Friends react to the user's new post (respects per-post visibility; private / empty audience skips LLM). */
  function react(postId) {
    return run(`react:${postId}`, async ctx => {
      const {preset, everyone, user} = await base();
      const rawPost = await backend.moments.get(postId);
      if (!rawPost) throw Error('这条动态已经不在了');
      if (!momentInSpace(rawPost, backend.here?.(), settings())) throw Error('这条动态不在当前手机分区');
      const viewers = everyone.filter(p => canSeeMoment(rawPost, p.name));
      if (!viewers.length) return rawPost;
      const post = await enrichPost(rawPost);
      const picUrl = await postPicture(ctx, post);
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), {crowd, names} = pick(viewers, story, await here());
      const reactAudience = names.length === 1
        ? {mode: 'character', character: names[0], characters: names, app: 'moments_author'}
        : {mode: 'group_intersection', characters: names, app: 'moments_feed'};
      await memory?.ensureStoryReady?.();
      const scopedStory = memory?.filterStoryLines ? memory.filterStoryLines(story, reactAudience) : filterStoryLinesForAudience(story, reactAudience, {knownPeople: viewers.map(p => p.name)});
      const memText = await remembered(crowd.map(p => p.name));
      const loreText = await lore(preset, crowd, scopedStory, [post.text, post.imageCaption || post.imageTags || ''].filter(Boolean));
      const earlierText = memory?.storyMemory(reactAudience) || '';
      const makeRequest = pic => buildMomentsRequest({prompts: settings().promptRules, preset, earlier: earlierText, mode: 'react', people: crowd, story: scopedStory, user, userPersona: userPersona(), post, memory: memText, lore: loreText, picture: pic});
      const found = parseMoments(await ask(ctx, makeRequest, picUrl), {names, user, mode: 'react'});
      return backend.momentsMutate(() => backend.moments.react(postId, found));
    });
  }
  /** Answers to the user's comment (respects per-post visibility; nobody outside audience replies). */
  function reply(postId, commentId) {
    return run(`reply:${postId}:${commentId}`, async ctx => {
      const {preset, everyone, user} = await base();
      const rawPost = await backend.moments.get(postId), comment = rawPost?.comments.find(c => c.id === commentId);
      if (!rawPost || !comment) throw Error('这条评论已经不在了');
      if (!momentInSpace(rawPost, backend.here?.(), settings())) throw Error('这条动态不在当前手机分区');
      const viewers = everyone.filter(p => canSeeMoment(rawPost, p.name));
      if (!viewers.length) return rawPost;
      const post = await enrichPost(rawPost);
      const picUrl = await postPicture(ctx, post);
      // The post's author, whom the comment answers and who already spoke under it are in the answer's list.
      const viewerSet = new Set(viewers.map(p => p.name));
      const must = [post.author, comment.to, ...post.comments.map(c => c.from)].filter(n => viewerSet.has(n));
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), {crowd, names} = pick(viewers, story, await here(), must);
      const replyAudience = names.length === 1
        ? {mode: 'character', character: names[0], characters: names, app: 'moments_author'}
        : {mode: 'group_intersection', characters: names, app: 'moments_feed'};
      await memory?.ensureStoryReady?.();
      const scopedStory = memory?.filterStoryLines ? memory.filterStoryLines(story, replyAudience) : filterStoryLinesForAudience(story, replyAudience, {knownPeople: viewers.map(p => p.name)});
      const memText = await remembered(crowd.map(p => p.name));
      const loreText = await lore(preset, crowd, scopedStory, [post.text, post.imageCaption || post.imageTags || '', comment.text].filter(Boolean));
      const earlierText = memory?.storyMemory(replyAudience) || '';
      const makeRequest = pic => buildMomentsRequest({prompts: settings().promptRules, preset, earlier: earlierText, mode: 'reply', people: crowd, story: scopedStory, user, userPersona: userPersona(), post, comment, memory: memText, lore: loreText, picture: pic});
      const found = parseMoments(await ask(ctx, makeRequest, picUrl), {names, user, mode: 'reply'});
      return backend.momentsMutate(() => backend.moments.react(postId, {comments: found.comments}));
    });
  }

  /**
   * Draws a post's picture. Without allowPaid, only when NovelAI's free tier covers it. tags: changed tags (改提示词再画),
   * kept for the next time. The pictures drawn before stay as its versions.
   */
  async function drawImage(postId, {allowPaid = false, tags = ''} = {}) {
    const set = patch => backend.momentsMutate(() => backend.moments.setImage(postId, patch));
    if (String(tags).trim()) await set({imageTags: String(tags).trim()});
    const post = await backend.moments.get(postId);
    if (!post?.imageTags) throw Error('这条动态没有配图描述');
    if (!backend.drawReady()) { await set({imageState: 'failed', imageNote: backend.drawMissing()}); return null; }
    try {
      // The saved looks of who the picture shows: the people the post names, else the poster (a selfie).
      const names = [...settings().routes.map(r => r.name), userName()];
      const input = pictureInputs(settings(), photoPicture(settings(), {text: post.text, tags: post.imageTags, owner: post.author, names}), '');
      await set({imageState: 'waiting', imageNote: ''});
      const result = await backend.generateImage({...input, allowPaid, name: `朋友圈-${post.author}`, key: `moments:${postId}`, label: `朋友圈 · ${post.author}`});
      const now = await backend.moments.get(postId);
      await set({photoId: result.photoId, imageVersions: [...(now?.imageVersions || []), now?.photoId, result.photoId].filter(Boolean), imageState: 'done', imageNote: ''});
      return result.photoId;
    } catch (error) {
      await set({imageState: 'failed', imageNote: error.code === 'PAID' ? backend.paidPrompt().note : error.message});
      throw error;
    }
  }

  /** Counts finished story replies; every `every` of them the characters may post, up to `dailyMax` a day. */
  async function storyReplied() {
    const m = settings().moments;
    if (!m.auto) { since = 0; return; }
    if (++since < m.every || busy) return;
    since = 0;
    try {
      if (await backend.moments.autoToday() >= m.dailyMax) return;
      const posts = await refresh({auto: true});
      if (posts?.length) notice(`${posts.map(p => p.author).join('、')} 发了朋友圈`);
    } catch { /* A failed automatic post is not worth interrupting the story. */ }
  }

  const carriedInSpace = () => {
    if (!carried) return false;
    const h = backend.here?.();
    if (h?.pending) return false;
    return !h || inSpace(carried, h);
  };

  /** Preloads current-space recent public/scoped posts and validates any pending 「带进剧情」 post before sync inject(). */
  async function storyReady({force = false} = {}) {
    const runId = ++autoLoadRun;
    const h = backend.here?.();
    const spaceKey = h?.key || '';
    const saveKey = h?.save || '';
    const stillHere = () => {
      if (runId !== autoLoadRun) return false;
      const cur = backend.here?.();
      if (cur?.pending) return false;
      return (cur?.key || '') === spaceKey && (cur?.save || '') === saveKey;
    };
    const storeVer = Number.isInteger(backend.moments?.version) ? backend.moments.version : -1;
    const versionSig = `${storeVer}:${momentsEventVersion}`;
    const toStory = settings().moments?.toStory === true;
    const spaceSig = `${spaceKey}|${saveKey}|${settings().chat?.partition || 'none'}|${toStory ? '1' : '0'}`;
    try {
      if (carried && (force || carriedVerifiedId !== carried.postId || carriedVerifiedVersion !== versionSig || carriedVerifiedSpace !== spaceSig)) {
        const startCarriedId = carried.postId;
        const live = await backend.moments.get(startCarriedId);
        if (runId !== autoLoadRun || !carried || carried.postId !== startCarriedId) return;
        if (!live) {
          carried = null;
          carriedVerifiedId = '';
          carriedVerifiedVersion = versionSig;
          carriedVerifiedSpace = spaceSig;
          keepBring();
          emit({bring: false});
        } else {
          // Backfill canonical space/save on legacy persisted carried records without dropping cross-space selections.
          const nextSpace = carried.space || live.space || '';
          const nextSave = carried.save || live.save || '';
          if (nextSpace !== (carried.space || '') || nextSave !== (carried.save || '')) {
            carried = {...carried, ...(nextSpace ? {space: nextSpace} : {}), ...(nextSave ? {save: nextSave} : {})};
            keepBring();
          }
          if (carriedInSpace()) {
            const enriched = await enrichPost(live);
            if (runId !== autoLoadRun || !carried || carried.postId !== startCarriedId) return;
            const refreshed = formatMomentsForStory([enriched], {user: userName(), single: true});
            if (refreshed && refreshed !== carried.text) {
              carried = {...carried, text: refreshed};
              keepBring();
            }
          }
          carriedVerifiedId = carried.postId;
          carriedVerifiedVersion = versionSig;
          carriedVerifiedSpace = spaceSig;
        }
      }
      if (h?.pending) {
        cachedAutoPosts = [];
        cachedAutoSpace = null;
        cachedAutoSave = null;
        cachedAutoPartition = null;
        autoLoadedKey = '';
        autoLoadedVersion = '';
        return;
      }
      if (!force && autoLoadedKey === spaceSig && autoLoadedVersion === versionSig) {
        return;
      }
      const curPartition = settings().chat?.partition || 'none';
      if (toStory) {
        const [allPosts, blocked] = await Promise.all([backend.moments.list(), backend.blockedNames?.().catch(() => []) || []]);
        if (!stillHere()) return;
        const feed = allPosts.filter(p => momentInSpace(p, h, settings()));
        const blockedSet = new Set(blocked || []);
        const eligible = feed.filter(p => {
          if (p.author !== 'me' && blockedSet.has(p.author)) return false;
          const vis = normalizeVisibility(p.visibility);
          return vis?.mode !== 'private' && !(vis?.mode === 'only' && !vis.names?.length);
        }).slice(0, 3);
        const enriched = await Promise.all(eligible.map(enrichPost));
        if (!stillHere()) return;
        cachedAutoPosts = enriched;
        cachedAutoSpace = spaceKey;
        cachedAutoSave = saveKey;
        cachedAutoPartition = curPartition;
      } else {
        if (!stillHere()) return;
        cachedAutoPosts = [];
        cachedAutoSpace = spaceKey;
        cachedAutoSave = saveKey;
        cachedAutoPartition = curPartition;
      }
      autoLoadedKey = spaceSig;
      autoLoadedVersion = versionSig;
    } catch { /* keep last safe state */ }
  }

  /** Selects one moment to be carried once into the next story reply. */
  async function bring(postId) {
    const raw = await backend.moments.get(postId);
    if (!raw) throw Error('这条动态已经不在了');
    const post = await enrichPost(raw);
    const text = formatMomentsForStory([post], {user: userName(), single: true});
    if (!text) throw Error('这条动态没有可带进剧情的内容');
    const space = raw.space || backend.cardKey?.() || '';
    const save = raw.save || backend.saveKey?.() || '';
    carried = {
      postId: post.id,
      ...(space ? {space} : {}),
      ...(save ? {save} : {}),
      text,
    };
    keepBring();
    emit({bring: post.id});
    onStoryChange?.();
    return {...carried};
  }
  function pendingBring() {
    if (!carriedInSpace()) return null;
    return {...carried};
  }
  function cancelBring() {
    if (!carriedInSpace()) return false;
    carried = null;
    keepBring();
    emit({bring: false});
    onStoryChange?.();
    return true;
  }

  /** Sync prompt entries for inject(): single carried moment (consumed once) + optional auto-synced recent moments. */
  function storyPlan(type = '', dryRun = false) {
    const h = backend.here?.();
    if (h?.pending) return [];
    const i = activeChatPreset(settings().chat).injection || {position: 'in_chat', depth: 1, role: 'system'};
    const inChat = i.position === 'in_chat';
    const placement = {position: {in_chat: 1, in_prompt: 0, before_prompt: 2}[i.position] ?? 1, depth: inChat ? i.depth : 0, role: inChat ? ({system: 0, user: 1, assistant: 2}[i.role] ?? 0) : 0};
    const out = [];
    const curSpace = h?.key || '';
    let carriedId = '';
    if (carriedInSpace()) {
      carriedId = carried.postId;
      out.push({key: 'sttts.entry.moment-bring', title: '朋友圈 · 带进剧情', text: carried.text, ...placement});
      if (type && !['quiet', 'impersonate'].includes(type) && !dryRun) {
        carried = null;
        keepBring();
        notice('这条朋友圈已带进这次正文');
        emit({bring: false});
      }
    }
    const curPartition = settings().chat?.partition || 'none';
    if (settings().moments?.toStory === true && cachedAutoPosts.length && cachedAutoSpace === curSpace && cachedAutoSave === (h?.save || '') && cachedAutoPartition === curPartition) {
      const rest = cachedAutoPosts.filter(p => p.id !== carriedId);
      const text = formatMomentsForStory(rest, {user: userName(), single: false});
      if (text) out.push({key: 'sttts.entry.moments-auto', title: '朋友圈 · 最近动态', text, ...placement});
    }
    return out;
  }

  const unsub = backend.subscribe?.(event => {
    if (event?.type === 'moments' && event.bring === undefined && event.busy === undefined) {
      momentsEventVersion++;
      storyReady({force: true}).then(() => onStoryChange?.()).catch(() => {});
    } else if (event?.type === 'partition' || (event?.type === 'chat' && (event.blocked !== undefined || event.friend !== undefined))) {
      momentsEventVersion++;
    }
  });
  function dispose() {
    autoLoadRun++;
    if (typeof unsub === 'function') unsub();
    cachedAutoPosts = [];
    cachedAutoSpace = null;
    cachedAutoSave = null;
    cachedAutoPartition = null;
    autoLoadedKey = '';
    autoLoadedVersion = '';
    carriedVerifiedId = '';
    carriedVerifiedVersion = '';
    carriedVerifiedSpace = '';
  }

  return {refresh, react, reply, drawImage, drawNew, storyReplied, storyReady, bring, pendingBring, cancelBring, storyPlan, dispose, busy: () => !!busy};
}
