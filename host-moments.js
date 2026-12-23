import {readStoryLines} from './story-exact.js';
import {filterStoryLinesForAudience} from './core/memory.js';
// 朋友圈, tavern side. Posts, reactions and replies are generated separately from the story with the tavern's connected
// model (generateRaw), like phone chat replies; nothing is written into the story. Pictures go through the drawing
// queue and only when they are free (NovelAI's free tier); others wait for the user to ask.
import {buildMomentsRequest, parseMoments, pickCrowd, activityNames, MOMENTS_LIMITS} from './core/moments.js';
import {inSpace, activeChatPreset, cleanTagged} from './core/chat.js';
import {activeText} from './core/llm.js';
import {worldInfoFor, loreOptions} from './host-lore.js';
import {pictureInputs, photoPicture} from './core/draw.js';
import {requestAssistantText, hasCompletionService, loadCompletionModule} from './host-assistant.js';
import {pictureUrl} from './host-chat.js';

export function createMomentsHost({context, settings, backend, notice, memory = null, ask: askVision = requestAssistantText, loadCompletion = loadCompletionModule, picture = pictureUrl}) {
  // 记忆: what each of them talked about with the user in private (written-up layers only) + cross-app shared life memory.
  const remembered = async names => [
    memory ? await memory.aboutPeople(names).catch(() => '') : '',
    backend.lifeMemoryContext?.({audience: 'moments', members: names}) || '',
  ].filter(Boolean).join('\n\n');
  let busy = null, since = 0;
  const pending = new Map();
  const blind = new Set();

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
  const here = async () => (await backend.moments.list()).filter(p => inSpace(p, backend.here()));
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
    const s = settings(), preset = activeChatPreset(s.chat), out = new Set(await backend.blockedNames?.().catch(() => []) || []), everyone = people().filter(p => !out.has(p.name));
    if (!everyone.length) throw Error(out.size ? '能发朋友圈的人都在黑名单里' : '还没有能发朋友圈的人：先在角色 App 里添加角色，或在聊天里添加联系人');
    return {s, preset, everyone, user: userName()};
  };

  /** New posts from the characters. auto: made by the story counter, not by the user. */
  function refresh({auto = false} = {}) {
    return run('refresh', async ctx => {
      const space = backend.cardKey(), save = backend.saveKey(), {s, preset, everyone, user} = await base();
      const feed = await here(), recent = await Promise.all(feed.slice(0, 6).map(enrichPost));
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), {crowd, names} = pick(everyone, story, feed);
      const momentsAudience = names.length === 1
        ? {mode: 'character', character: names[0], characters: names, app: 'moments_author'}
        : {mode: 'group_intersection', characters: names, app: 'moments_feed'};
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
  /** Friends react to the user's new post. */
  function react(postId) {
    return run(`react:${postId}`, async ctx => {
      const {preset, everyone, user} = await base();
      const rawPost = await backend.moments.get(postId);
      if (!rawPost) throw Error('这条动态已经不在了');
      const post = await enrichPost(rawPost);
      const picUrl = await postPicture(ctx, post);
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), {crowd, names} = pick(everyone, story, await here());
      const reactAudience = names.length === 1
        ? {mode: 'character', character: names[0], characters: names, app: 'moments_author'}
        : {mode: 'group_intersection', characters: names, app: 'moments_feed'};
      const scopedStory = memory?.filterStoryLines ? memory.filterStoryLines(story, reactAudience) : filterStoryLinesForAudience(story, reactAudience, {knownPeople: everyone.map(p => p.name)});
      const memText = await remembered(crowd.map(p => p.name));
      const loreText = await lore(preset, crowd, scopedStory, [post.text, post.imageCaption || post.imageTags || ''].filter(Boolean));
      const makeRequest = pic => buildMomentsRequest({prompts: settings().promptRules, preset, earlier: memory?.storyMemory(reactAudience) || '', mode: 'react', people: crowd, story: scopedStory, user, userPersona: userPersona(), post, memory: memText, lore: loreText, picture: pic});
      const found = parseMoments(await ask(ctx, makeRequest, picUrl), {names, user, mode: 'react'});
      return backend.momentsMutate(() => backend.moments.react(postId, found));
    });
  }
  /** Answers to the user's comment. */
  function reply(postId, commentId) {
    return run(`reply:${postId}:${commentId}`, async ctx => {
      const {preset, everyone, user} = await base();
      const rawPost = await backend.moments.get(postId), comment = rawPost?.comments.find(c => c.id === commentId);
      if (!rawPost || !comment) throw Error('这条评论已经不在了');
      const post = await enrichPost(rawPost);
      const picUrl = await postPicture(ctx, post);
      // The post's author, whom the comment answers and who already spoke under it are in the answer's list.
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), {crowd, names} = pick(everyone, story, await here(), [post.author, comment.to, ...post.comments.map(c => c.from)]);
      const replyAudience = names.length === 1
        ? {mode: 'character', character: names[0], characters: names, app: 'moments_author'}
        : {mode: 'group_intersection', characters: names, app: 'moments_feed'};
      const scopedStory = memory?.filterStoryLines ? memory.filterStoryLines(story, replyAudience) : filterStoryLinesForAudience(story, replyAudience, {knownPeople: everyone.map(p => p.name)});
      const memText = await remembered(crowd.map(p => p.name));
      const loreText = await lore(preset, crowd, scopedStory, [post.text, post.imageCaption || post.imageTags || '', comment.text].filter(Boolean));
      const makeRequest = pic => buildMomentsRequest({prompts: settings().promptRules, preset, earlier: memory?.storyMemory(replyAudience) || '', mode: 'reply', people: crowd, story: scopedStory, user, userPersona: userPersona(), post, comment, memory: memText, lore: loreText, picture: pic});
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

  return {refresh, react, reply, drawImage, drawNew, storyReplied, busy: () => !!busy};
}
