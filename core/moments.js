// 朋友圈 (moments) without DOM or network: the moments preset, the prompts for new posts and for reactions, and the
// parser for the model's answer.
//
// The model answers in tagged lines, one item per line:
//   【动态】名字：内容          a new post (only when asking for new posts)
//   【配图】english tags       a picture for the post above (optional)
//   【赞】名字、名字            likes on the post above (or on the post being reacted to)
//   【评论】名字：内容          a comment; 「名字 回复 名字：内容」 answers someone
// The rules come from the chat preset: its rules marked for 朋友圈, plus its story length and posts per refresh.
import {promptText} from './prompt-rules.js';
import {plainStory, inSpace, roleInSpace} from './chat.js';
import {isPlaceholderRole} from './protocol.js';
import {parseTavernDate} from './prompt-time.js';
import {extractStoryTimeFromText} from './story-time-parse.js';

export const MOMENTS_LIMITS = Object.freeze({posts: 300, comments: 60, text: 2000, people: 12, story: 40, perRefresh: 5, visibilityNames: 50});
export const MOMENT_VISIBILITY_MODES = Object.freeze(['all', 'private', 'only', 'except']);

/** Normalizes per-post visibility; returns null for default public ('all') so legacy & public posts stay clean. */
export function normalizeVisibility(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mode = MOMENT_VISIBILITY_MODES.includes(raw.mode) ? raw.mode : 'all';
  if (mode === 'all') return null;
  if (mode === 'private') return {mode: 'private'};
  const names = [...new Set((Array.isArray(raw.names) ? raw.names : []).map(n => String(n ?? '').slice(0, 40).trim()).filter(n => n && n !== 'me'))].slice(0, MOMENTS_LIMITS.visibilityNames);
  if (mode === 'except' && !names.length) return null;
  return {mode, names};
}

/**
 * Whether a 朋友圈 post belongs to the active partition `space` (`null` when 分区 is off).
 * When 分区 is on (`card` / `chat`), respects explicit `post.space` / `post.save`, and also blocks legacy untagged
 * posts whose author is explicitly bound only to other card(s)/save(s) so card A's posts cannot leak into card B.
 */
export function momentInSpace(post, space, settings = null) {
  if (!space) return true;
  if (space.pending) return false;
  if (!inSpace(post, space)) return false;
  if (post?.space || post?.save || !post?.author || post.author === 'me' || !settings) return true;
  if ((space.members || []).includes(post.author)) return true;
  const routes = (settings.routes || []).filter(r => r?.name === post.author);
  const taggedRoutes = routes.filter(r => Array.isArray(r.cards) && r.cards.length > 0);
  if (taggedRoutes.length > 0) return taggedRoutes.some(r => roleInSpace(r, space));
  const manuals = (settings.chat?.contacts || []).filter(c => c?.name === post.author);
  const taggedManuals = manuals.filter(c => c.space || c.save);
  if (taggedManuals.length > 0) return taggedManuals.some(c => inSpace(c, space));
  return true;
}

/** Whether `name` (character name or 'me') is allowed to see `post`. */
export function canSeeMoment(post, name, {blocked = []} = {}) {
  if (!post) return false;
  const whoName = String(name ?? '').trim();
  if (!whoName) return false;
  if (whoName === 'me') return true;
  const blockedSet = blocked instanceof Set ? blocked : new Set(Array.isArray(blocked) ? blocked : []);
  if (blockedSet.has(whoName) || (post.author && post.author !== 'me' && blockedSet.has(post.author))) return false;
  if (post.author === whoName) return true;
  const vis = normalizeVisibility(post.visibility);
  if (!vis || vis.mode === 'all') return true;
  if (vis.mode === 'private') return false;
  if (vis.mode === 'only') return vis.names.includes(whoName);
  if (vis.mode === 'except') return !vis.names.includes(whoName);
  return true;
}

/** Strict audience intersection: for group chats, every member must be allowed to see the post. */
export function canAudienceSeeMoment(post, members = [], {blocked = []} = {}) {
  const list = [...new Set((Array.isArray(members) ? members : []).map(m => String(m ?? '').trim()).filter(Boolean))];
  if (!list.length) return false;
  return list.every(m => canSeeMoment(post, m, {blocked}));
}

/** Concise human badge text for non-public posts ('' for public so cards stay clean). */
export function visibilitySummary(raw) {
  const vis = normalizeVisibility(raw);
  if (!vis || vis.mode === 'all') return '';
  if (vis.mode === 'private') return '仅自己可见';
  const names = vis.names || [];
  if (vis.mode === 'only') {
    if (!names.length) return '仅自己可见';
    return `仅 ${names.slice(0, 2).join('、')}${names.length > 2 ? ` 等 ${names.length} 人` : ''} 可见`;
  }
  return `不给 ${names.slice(0, 2).join('、')}${names.length > 2 ? ` 等 ${names.length} 人` : ''} 看`;
}

/** Compact recent moments block for phone apps (private chat, group chat, call, peek). */
export function formatMomentsForPhone(posts = [], {user = '我', max = 3, blocked = []} = {}) {
  const blockedSet = blocked instanceof Set ? blocked : new Set(Array.isArray(blocked) ? blocked : []);
  const picked = (Array.isArray(posts) ? posts : []).slice(0, Math.max(1, max));
  if (!picked.length) return '';
  const items = picked.map(p => {
    const author = who(p.author, user);
    const body = String(p.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    const picDesc = String(p.imageCaption || p.imageTags || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const pic = picDesc ? `（配图：${picDesc}）` : (p.photoId || p.imageTags ? '（配了图）' : '');
    const visComments = (p.comments || []).filter(c => !blockedSet.has(c.from)).slice(-2);
    const tail = visComments.length
      ? '｜评论：' + visComments.map(c => `${who(c.from, user)}${c.to ? '回复' + who(c.to, user) : ''}「${String(c.text || '').replace(/\s+/g, ' ').trim().slice(0, 50)}」`).join('；')
      : '';
    return `- ${author}发了朋友圈：${body || '（分享了一张图片）'}${pic}${tail}`;
  });
  return `【近期可见的朋友圈动态（可自然提起或回应，勿生硬照搬）】\n${items.join('\n')}`;
}

/** Formats one or more moments for story prompt injection (either single 「带进剧情」 or auto-sync). */
export function formatMomentsForStory(posts = [], {user = '我', single = false} = {}) {
  const picked = (Array.isArray(posts) ? posts : []).filter(Boolean);
  if (!picked.length) return '';
  const body = picked.map(p => {
    const scope = visibilitySummary(p.visibility);
    const scopeNote = scope ? `（可见范围：${scope}，未在可见范围内的角色不知道这条动态）` : '';
    return `${postLines(p, user)}${scopeNote ? '\n  ' + scopeNote : ''}`;
  }).join('\n\n');
  const lead = single
    ? `以下是${user}在手机朋友圈里选中带进剧情的一条动态与互动。接下来的正文可以自然提及、回应或承接，不要原样复述；注意尊重动态的可见范围：`
    : `以下是最近手机朋友圈里的动态与互动（供正文自然知晓与呼应，不要原样复述；注意尊重每条动态的可见范围）：`;
  return `${lead}\n${body}`;
}

/** 朋友圈 options (the rules live in the chat preset, as rules used in 朋友圈). Automatic posts are off by default:
 *  each costs a model call. */
export function defaultMoments() {
  return {auto: false, every: 8, dailyMax: 4, images: true, replyToMe: true, toStory: false};
}
const count = (value, min, max, fallback) => { const n = Math.round(Number(value)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
export function normalizeMoments(value) {
  const base = defaultMoments();
  if (!value || typeof value !== 'object') return base;
  return {auto: value.auto === true, every: count(value.every, 1, 100, base.every), dailyMax: count(value.dailyMax, 1, 30, base.dailyMax), images: value.images !== false, replyToMe: value.replyToMe !== false, toStory: value.toStory === true};
}

const fill = (template, values) => String(template).replace(/\{\{(.+?)\}\}/g, (m, key) => values[key.trim()] ?? m);
const who = (name, user) => name === 'me' ? user : name;

/** A post as the model reads it: author, text, picture description, likes and comments. */
export function postLines(post, user) {
  const picDesc = String(post.imageCaption || post.imageTags || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const picNote = picDesc ? `（配图：${picDesc}）` : (post.photoId || post.imageTags ? '（配了图）' : '');
  const lines = [`${who(post.author, user)}：${post.text}${picNote}`];
  if (post.likes?.length) lines.push(`  赞：${post.likes.map(n => who(n, user)).join('、')}`);
  for (const c of post.comments || []) lines.push(`  ${who(c.from, user)}${c.to ? ' 回复 ' + who(c.to, user) : ''}：${c.text}`);
  return lines.join('\n');
}

/**
 * The request for moments, with the chat preset's rules used in 朋友圈. mode 'posts': new posts from the people; 'react': reactions to one post (the user's new post);
 * 'reply': answers to the user's comment on a post. people: [{name, persona, card}]. recent: latest posts, for variety.
 */
export function buildMomentsRequest({prompts = {}, preset, mode = 'posts', people, story = [], user = '我', userPersona = '', recent = [], post = null, comment = null, images = true, lore = '', memory = '', earlier = '', picture = ''}) {
  const values = {'用户': user};
  const rules = preset.entries.filter(e => e.enabled && e.text.trim() && (e.use || []).includes('moments')).filter(e => images || e.id !== 'm-picture').map(e => fill(e.text, values));
  const now = {'刷新': mode === 'posts', '回应': mode === 'react', '回复': mode === 'reply'};
  const system = promptText(prompts, 'moments', 'system', {...now, '预设规则': rules.join('\n\n'), '用户': user,
    '朋友圈里的人': people.map(p => `- ${p.name}：${(p.persona || p.card || '').trim() || '（没有资料，按剧情里的表现来）'}`).join('\n'),
    '世界书': lore.trim(), '用户设定': userPersona.trim(), '更早的剧情': earlier.trim(), '最近的剧情': story.map(s => `${s.name}：${s.text}`).join('\n'),
    '记忆': memory.trim(), '最近的朋友圈': mode === 'posts' ? recent.map(p => postLines(p, user)).join('\n') : '',
    '出图': images, '名单': people.map(p => p.name).join('、')});
  const ask = promptText(prompts, 'moments', 'ask', {...now, '用户': user, '人数': preset.posts,
    '动态': mode === 'posts' ? '' : postLines(post, user), '评论': mode === 'reply' ? comment.text : '', '回复谁': mode === 'reply' && comment.to ? who(comment.to, user) : ''});
  const userContent = picture
    ? [{type: 'text', text: ask + '\n（该条动态的配图已附在下方，请结合图片中的真实画面细节来点赞和评论，不要凭空编造图中没有的内容。）'}, {type: 'image_url', image_url: {url: picture}}]
    : ask;
  return [{role: 'system', content: system}, {role: 'user', content: userContent}];
}

const LINE = /^\s*(?:[-*•]\s*)?[【\[]\s*(动态|配图|赞|点赞|评论)\s*[】\]]\s*(.*)$/;
const SAID = /^([^:：\n]{1,40}?)\s*(?:回复\s*([^:：\n]{1,40}?))?\s*[:：]\s*(.+)$/;
const clean = s => String(s).replace(/<[^>]+>/g, '').trim().replace(/^[「“"](.*)[」”"]$/s, '$1').trim();

/**
 * The model's answer as {posts: [{author, text, imageTags, likes, comments}], likes, comments}. posts only for mode
 * 'posts'; likes and comments outside a post belong to the post being reacted to. Unknown names are dropped, and
 * nobody speaks for the user.
 */
export function parseMoments(reply, {names, user = '我', mode = 'posts'}) {
  const body = String(reply || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').replace(/```[a-z]*\n?|```/g, '');
  const known = name => names.find(n => n === String(name).trim());
  const target = name => { const n = String(name || '').trim(); return !n ? '' : n === user || n === '我' ? 'me' : known(n) || ''; };
  const out = {posts: [], likes: [], comments: []};
  let post = null;
  const holder = () => post || out;
  for (const raw of body.split(/\r?\n/)) {
    const m = raw.match(LINE);
    if (!m) continue;
    const [, kind, rest] = m;
    if (kind === '动态') {
      if (mode !== 'posts') continue;
      const s = rest.match(SAID), author = s && known(s[1]);
      post = null;
      if (!author || isPlaceholderRole(author)) continue;
      const said = clean(s[3]).slice(0, MOMENTS_LIMITS.text);
      if (!said) continue;
      if (out.posts.length >= MOMENTS_LIMITS.perRefresh) break;
      post = {author, text: said, imageTags: '', likes: [], comments: []};
      out.posts.push(post);
    } else if (kind === '配图') {
      if (post && !post.imageTags) post.imageTags = clean(rest).replace(/[一-鿿]+/g, ' ').split(/[,，]/).map(t => t.replace(/\s+/g, ' ').trim()).filter(Boolean).join(', ').slice(0, 600);
    } else if (kind === '赞' || kind === '点赞') {
      const list = holder().likes;
      for (const name of rest.split(/[、,，\s]+/)) { const n = known(name); if (n && !list.includes(n)) list.push(n); }
    } else {
      const s = rest.match(SAID), from = s && known(s[1]);
      if (!from) continue;
      const said = clean(s[3]).slice(0, 500);
      if (said && holder().comments.length < 20) holder().comments.push({from, to: target(s[2]), text: said});
    }
  }
  // A post's author does not like their own post.
  for (const p of out.posts) p.likes = p.likes.filter(n => n !== p.author);
  return out;
}

/** Recent story messages as plain lines, for the prompt. */
// Recent story for the phone's requests: a reply is kept whole up to `each` characters (it used to be cut at 600, so a
// long reply stopped mid-sentence), and the newest come first until `total` is used up.
export const STORY_LIMITS = Object.freeze({each: 4000, total: 20000});
// limit: how many replies, or a chat preset (its context, storyEach and storyTotal; 0 there is no limit).
export function storyLines(chat, limit, user, {each = STORY_LIMITS.each, total = STORY_LIMITS.total, regex = text => text, scope = {}, meta = false, floorTime = null} = {}) {
  const tags = typeof limit === 'object' ? limit?.cleanTags : [];
  const bounded = limit && typeof limit === 'object' && !['recent', 'off'].includes(limit.storyMode) && (limit.storyMode || Number(limit.context) !== 0);
  if (limit && typeof limit === 'object') { const p = limit; limit = (p.storyMode || (Number(p.context) === 0 ? 'off' : 'tavern')) === 'off' ? 0 : p.storyMode === 'recent' ? p.context : Infinity; each = p.storyEach ?? each; total = p.storyTotal ?? total; }
  each = each || Infinity; total = total || Infinity;
  const out = [];
  const lastStory = !bounded && limit > 0 ? (chat || []).findLastIndex(m => m && !m.is_system && !m.is_user && plainStory(m.mes, tags, scope)) : -1;
  const buildEntry = (m, i, text) => {
    const base = {name: m.name || (m.is_user ? user : '旁白'), text};
    if (!meta) return base;
    const at = parseTavernDate(m.send_date);
    const storyTime = String((typeof floorTime === 'function' ? floorTime(i) : '') || extractStoryTimeFromText(m.mes || '') || '').trim();
    return {...base, floor: i, ...(at ? {at} : {}), ...(storyTime ? {storyTime} : {})};
  };
  let used = 0, depth = 0;
  for (let i = (chat?.length || 0) - 1; i >= 0 && (out.length < limit || i >= lastStory && lastStory >= 0); i--) {
    if (out.length >= limit && i !== lastStory) { if (chat[i] && !chat[i].is_system) depth++; continue; }
    const m = chat[i];
    if (!m || m.is_system) continue;
    let processed = m.mes;
    try { processed = regex(String(m.mes || ''), {user: !!m.is_user, depth}); } catch { /* unavailable host regex: keep the original */ }
    depth++;
    let said = plainStory(processed, tags, scope);
    if (!said) continue;
    if (bounded) {
      const room = total - used;
      if (room <= 0) break;
      said = said.slice(0, Math.min(each, room));
      used += said.length;
      out.unshift(buildEntry(m, i, said));
      continue;
    }
    if (said.length > each) said = said.slice(0, each) + '……';
    if (out.length && used + said.length > total && i !== lastStory) continue;
    used += said.length;
    out.unshift(buildEntry(m, i, said));
  }
  return out;
}

/**
 * Names from the newest activity back, once each: on 朋友圈 who commented, posted and liked; on 论坛 who replied and
 * posted. posts: newest first (a post's comments are newer than the post itself).
 */
export function activityNames(posts) {
  const out = [];
  for (const p of posts || []) {
    const said = [...(p.comments || p.replies || [])].reverse().map(c => c.from);
    // (A 论坛 post's likes are a count, not names.)
    for (const name of [...said, p.author, ...(Array.isArray(p.likes) ? p.likes : [])]) if (name && name !== 'me' && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Who a 朋友圈 or 论坛 request names when there are more people than it takes (each comes with their persona, so the
 * request stays at `limit`). It used to be the first `limit` of the contacts every time, so in a card with 40 people the
 * same dozen did all the posting. Now: the ones it must have (`must`: a post's author, whom a reply answers); those in
 * the story just now (at most half the places); then whoever has been quiet longest (`active`: names from the newest
 * activity back; never seen first), each group in a random order so the places go round. With no more people than
 * places, everyone in their own order, as before. random: for tests.
 */
export function pickCrowd(all, {limit = MOMENTS_LIMITS.people, must = [], story = [], active = [], random = Math.random} = {}) {
  if (all.length <= limit) return all;
  const byName = new Map(all.map(p => [p.name, p])), out = [], taken = new Set();
  const take = p => { if (p && !taken.has(p.name) && out.length < limit) { taken.add(p.name); out.push(p); } };
  const shuffle = list => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  for (const name of must) take(byName.get(name));
  const kept = out.length;
  const text = story.map(s => `${s.name}\n${s.text}`).join('\n');
  for (const p of shuffle(all.filter(p => !taken.has(p.name) && text.includes(p.name))).slice(0, Math.ceil(limit / 2))) take(p);
  const last = new Map();
  active.forEach((name, i) => { if (!last.has(name)) last.set(name, i); });
  const quiet = p => last.has(p.name) ? last.get(p.name) : Infinity;
  for (const p of shuffle(all.filter(p => !taken.has(p.name))).sort((a, b) => quiet(b) - quiet(a))) take(p);
  // The list's order is no ranking: past the ones it must have, mixed, so the first names are not always picked.
  return [...out.slice(0, kept), ...shuffle(out.slice(kept))];
}
