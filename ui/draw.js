import {createView, esc, btn, field, input, select, textArea, toggle, heading, help, groupTitle, avatar, empty, pictureCopies} from './common.js';
import {icon} from './icons.js';
import {saveFile, shareFile, canShareFiles} from '../download.js';
import {openAlbum} from './album-viewer.js';
import {vibePanel} from './vibes.js';
import {comfyPlans} from './comfy-plans.js';
import {comfyLoraPanel} from './comfy-lora-panel.js';
import {comfyNodePanel} from './comfy-nodes.js';
import {styleSheets, watchCovers} from './draw-styles.js';
import {tokenBudget, loadCounter, countPicture, countField, tagCost} from '../core/tokens.js';
import {refPanel} from './draw-refs.js';
import {pictureData, readNovelAI, fitBase, scaledPicture, enhanceSizes, composeFocused, composeGrid, canCopyPicture, copyPicture} from './draw-images.js';
import {DIRECTOR_TOOLS, DIRECTOR_WORDS, EMOTIONS, upscaleBy, UPSCALE_MAX, naiFeatures, referenceTitle, samplersFor, schedulesFor, qualityPresets, ucPresets, finalWords, NAI_SAMPLER_NAMES, maxEnhanceSize, usageImages, usageRefillPerDay} from '../core/novelai.js';
import {LOCKS, unlockedParams, POSITION_GRIDS, pickRandomStyle} from '../core/draw.js';
import {embeddedVibeFile} from '../core/vibes.js';
import {randomPicture} from '../core/nai-random.js';
import {wordHelper, chunkSheet, markedBox} from './draw-words.js';
import {pictureSheet, cleanBrackets} from './draw-import.js';
import {gridPanel} from './draw-grid.js';
import {drawWorkspace} from './draw-workspace.js';
import {pixelSheet} from './draw-pixels.js';
import {lockSliders} from './slider-lock.js';
import {openArtistLab} from './draw-artist-lab.js';
import {resolveGptProtocol} from '../core/image-engines.js';

const SIZES = [['portrait', '竖图', 832, 1216], ['landscape', '横图', 1216, 832], ['square', '方图', 1024, 1024], ['tall', '大竖图', 1024, 1536]];
/** The rest of NovelAI's sizes (small, large, wallpaper). */
const MORE_SIZES = [['wide', '大横图', 1536, 1024], ['large', '大方图', 1472, 1472], ['small', '小竖图', 512, 768], ['small-wide', '小横图', 768, 512], ['small-square', '小方图', 640, 640], ['wall', '竖壁纸', 1088, 1920], ['wall-wide', '横壁纸', 1920, 1088]];
const ALL_SIZES = [...SIZES, ...MORE_SIZES];
/** Enhance's strength and noise for each magnitude, as NovelAI's app has them. */
const MAGNITUDES = [[.2, 0], [.4, 0], [.5, 0], [.6, 0], [.7, .1]];
/** Recent pictures in the workspace, in addition to pictures pinned for comparison. */
const MAX_RESULTS = 30;
const MAX_PINS = 4;
const BLANK_ON_OPEN_KEY = 'st-iphonie-draw-blank-open';
const TIERS = {0: '未订阅', 1: 'Tablet', 2: 'Scroll', 3: 'Opus'};
const POSITION = i => i < 0 ? '自动' : 'ABCDE'[i % 5] + (Math.floor(i / 5) + 1);
/** A character's place as a cell of the 5×5 grid, whichever way it was set. */
const cellOf = c => c.center ? Math.min(4, Math.floor(c.center.y * 5)) * 5 + Math.min(4, Math.floor(c.center.x * 5)) : c.position;
const centerOf = c => c.center || (c.position >= 0 ? {x: .1 + (c.position % 5) * .2, y: .1 + Math.floor(c.position / 5) * .2} : null);
const POSITION_GRID_NAMES = {none: '无', thirds: '三分线', golden: '黄金比', grid: '网格'};
/** The guide lines over the free-position pad, as fractions of its width and height: [across, down]. */
const guideLines = ({type, columns, rows}) => {
  const steps = n => Array.from({length: n - 1}, (_, i) => (i + 1) / n);
  return type === 'thirds' ? [steps(3), steps(3)] : type === 'golden' ? [[.382, .618], [.382, .618]] : type === 'grid' ? [steps(columns), steps(rows)] : [[], []];
};
const guideHTML = g => { const [across, down] = guideLines(g); return across.map(x => `<b class="pos-line v" style="left:${(x * 100).toFixed(2)}%"></b>`).join('') + down.map(y => `<b class="pos-line h" style="top:${(y * 100).toFixed(2)}%"></b>`).join(''); };

export function drawApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'draw'), urls = new Map();
  let tab = 'prompt', idea = '', prompt = '', negative = '', characters = [], seed = -1, results = [], current = -1, newest = false, busy = false, submitting = false, subscription = null, epoch = 0, lastCharGroup = 'all';
  const workspace = drawWorkspace(ctx.win, api.getState().scope), pinned = new Set();
  const blankOnOpen = () => { try { return ctx.win.localStorage?.getItem?.(BLANK_ON_OPEN_KEY) === '1'; } catch { return false; } };
  const setBlankOnOpen = on => { try { if (on) ctx.win.localStorage?.setItem?.(BLANK_ON_OPEN_KEY, '1'); else ctx.win.localStorage?.removeItem?.(BLANK_ON_OPEN_KEY); } catch { /* ignore */ } };
  let workspaceReady = false, workspaceTouched = false, workspaceTimer = 0, workspaceDirty = false;
  /** 随机提示词: while it is there it is drawn instead of what is written; what is written stays. */
  let randomText = '', randomChars = null;
  /** How many pictures one 生成 makes (one request each, one after another). */
  let count = 1;
  /** The tools for the shown picture: folded until asked for. */
  let toolsOpen = false;
  // ComfyUI: models, samplers and schedulers read from it (null until 读取 is pressed).
  let comfyInfo = null, comfyRequest = 0, comfyAddress = '', comfyReading = false;
  const plans = comfyPlans(ctx, () => render());
  const vibes = vibePanel({ctx, api, root: () => v.root, rerender: () => render()});
  const loras = comfyLoraPanel({ctx, api, root: () => v.root, rerender: () => render()});
  const nodes = comfyNodePanel({ctx, api, rerender: () => render()});
  const refs = refPanel({ctx, api, rerender: () => render(), shown: () => results[current] || null});
  const words = wordHelper({ctx, api, active: () => eng() === 'nai' && api.drawReady()});
  const grid = gridPanel({ctx, api, run: plan => drawGrid(plan), render: () => render()});
  let queue = api.drawQueue?.() || [], cloudError = api.cloudQueueError?.() || '', cloudNote = null;
  const jobState = j => j.state === 'running' ? '正在画' : j.state === 'busy' ? `账号正忙，稍后重试（第 ${j.attempt} 次）` : j.state === 'spacing' ? '马上开始'
    : j.state === 'remote' ? (j.cloud?.position > 0 ? `云端排队，前面 ${j.cloud.position} 位` : j.cloud?.cooldown > 5000 ? `大家一起等 ${Math.ceil(j.cloud.cooldown / 1000)} 秒` : '云端马上轮到') : `第 ${j.position + 1} 位`;
  const queueCard = () => (queue.length || cloudError) ? `<div class="group pad queue-card"><div class="row-heading"><strong style="flex:1">排队 · ${queue.length} 张</strong>${queue.length ? btn('cancel-all', '全部取消', 'text-button') : ''}</div>${cloudError && state().queue.cloud.enabled ? `<p class="hint error-copy" style="padding:0 0 6px">${esc(cloudError)}，这次按本机排队</p>` : ''}${queue.map(j => `<div class="setting-row"><span>${esc(j.label || '图片')}</span><small>${esc(jobState(j))}</small>${j.state === 'running' ? '' : btn('cancel-job', icon('close'), 'text-button', `data-key="${esc(j.key)}" aria-label="取消这张"`)}</div>`).join('')}</div>` : '';
  const state = () => api.getState().draw;
  const eng = () => state().engine, engineName = (e = eng()) => api.drawCatalog.engineNames?.[e] || 'NovelAI';
  // Cloud queue fields as typed; saved when an input changes or a button uses them.
  const cloudFields = () => {
    const saved = state().queue.cloud, field = key => v.root.querySelector(`[data-cloud=${key}]`)?.value;
    return {enabled: saved.enabled, kind: saved.kind, url: (field('url') ?? saved.url).trim(), room: (field('room') ?? saved.room).trim()};
  };
  // Each engine remembers its own 画风; GPT and ComfyUI use NovelAI's until one is picked for them.
  const styleId = () => { const d = state(); return (d.engine === 'nai' ? '' : d[d.engine]?.style) || d.activeStyle; };
  const style = () => { const d = state(); return d.styles.find(s => s.id === styleId()) || d.styles[0]; };
  // A result as a file: NovelAI_种子.png.
  const resultFile = async result => { const photo = await api.getPhoto(result.photoId); if (!photo) throw Error('这张图已经不在相册里了'); return {source: photo.blob, name: `${(api.drawCatalog.engineNames?.[result.engine] || 'NovelAI').replace(/\s+/g, '')}_${result.seed >= 0 ? result.seed : photo.name}`}; };
  // 收藏: right there on what was just drawn.
  let hearts = new Set();
  function paintHearts() {
    const b = v.root.querySelector('.canvas-heart'), on = hearts.has(results[current]?.photoId);
    if (b) { b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', on ? '取消收藏' : '收藏'); b.querySelector('svg')?.setAttribute('fill', on ? 'currentColor' : 'none'); }
    for (const t of v.root.querySelectorAll('.thumb[data-index]')) t.toggleAttribute('data-fav', hearts.has(results[Number(t.dataset.index)]?.photoId));
  }
  const readHearts = () => api.favoritePhotoIds?.().then(ids => { hearts = new Set(ids); paintHearts(); }).catch(() => {});
  v.onAlbums = readHearts;
  async function heart(id) {
    const on = !hearts.has(id);
    if (on) hearts.add(id); else hearts.delete(id);
    paintHearts();
    try { await api.favoritePhotos([id], on); }
    catch (error) { if (on) hearts.delete(id); else hearts.add(id); paintHearts(); ctx.notify(error.message, {error: true}); }
  }
  const urlFor = async id => {
    if (urls.has(id)) return urls.get(id);
    const photo = await api.getPhoto(id);
    if (!photo || v.disposed) return '';
    if (urls.has(id)) return urls.get(id);
    const url = ctx.win.URL.createObjectURL(photo.blob);
    urls.set(id, url);
    return url;
  };
  function saveWorkspace() {
    ctx.win.clearTimeout(workspaceTimer);
    if (!workspaceReady || !workspaceDirty) return;
    workspaceDirty = false;
    workspace.write({tab, idea, prompt, negative, characters, seed, count, randomText, randomChars,
      results: results.map(({blob, actual, info, ...result}) => result), current: results[current]?.photoId, pinned: [...pinned], refs: refs.snapshot()
    }).catch(() => {});
  }
  function rememberWorkspace() {
    workspaceTouched = true;
    workspaceDirty = true;
    if (!workspaceReady) return;
    ctx.win.clearTimeout(workspaceTimer);
    workspaceTimer = ctx.win.setTimeout(saveWorkspace, 250);
  }
  const workspaceLoaded = workspace.read().then(async saved => {
    if (!saved || workspaceTouched || v.disposed) return;
    const keepPics = !blankOnOpen();
    const found = keepPics ? (await Promise.all(saved.results.map(async r => await api.getPhoto(r.photoId).catch(() => null) ? r : null))).filter(Boolean) : [];
    if (workspaceTouched || v.disposed) return;
    ({tab, idea, prompt, negative, characters, seed, count, randomText, randomChars} = saved);
    results = found;
    current = found.length ? Math.max(0, found.findIndex(r => r.photoId === saved.current)) : -1;
    for (const id of saved.pinned) if (found.some(r => r.photoId === id)) pinned.add(id);
    refs.restore(saved.refs);
  }).catch(() => {}).finally(() => {
    if (v.disposed) return;
    workspaceReady = true;
    render();
  });
  function addResults(...added) {
    const keep = results.filter(r => pinned.has(r.photoId));
    const removed = new Set(added.map(r => r.photoId));
    const next = [...added, ...results.filter(r => !removed.has(r.photoId))].slice(0, MAX_RESULTS);
    const now = new Set(next.map(r => r.photoId));
    results = [...next, ...keep.filter(r => !now.has(r.photoId))];
    current = 0;
    newest = true;
    rememberWorkspace();
    saveWorkspace();
  }
  async function comparePictures() {
    const pictures = await Promise.all([...pinned].map(async id => ({id, src: await urlFor(id), result: results.find(r => r.photoId === id)})));
    const available = pictures.filter(p => p.src && p.result);
    if (available.length < 2) { ctx.notify('至少固定两张还在相册里的图'); return; }
    const d = ctx.dialog('对比固定图片', `<div class="draw-comparison">${available.map(({id, src, result}, i) => `<button type="button" data-compare="${esc(id)}" class="draw-compare-picture"><img src="${esc(src)}" alt=""><b>图 ${i + 1}</b><small>${esc([result.params.model, result.seed >= 0 ? '种子 ' + result.seed : ''].filter(Boolean).join(' · '))}</small></button>`).join('')}</div>`);
    d.body.addEventListener('click', event => {
      const id = event.target.closest('[data-compare]')?.dataset.compare;
      if (!id) return;
      current = results.findIndex(r => r.photoId === id);
      d.close();
      render();
    });
  }

  function openClearCanvasDialog() {
    const keepPinnedCount = pinned.size > 0 && pinned.size < results.length ? pinned.size : 0;
    const d = ctx.dialog('工作台画布', `<div class="draw-clear-sheet">
      ${results.length ? `<div class="draw-clear-actions">
        <button type="button" class="secondary" data-clear-op="all">${icon('trash')}清空工作台预览（共 ${results.length} 张）</button>
        ${results.length > 1 ? `<button type="button" class="secondary" data-clear-op="current">${icon('close')}仅移出当前这张</button>` : ''}
        ${keepPinnedCount ? `<button type="button" class="secondary" data-clear-op="unpinned">${icon('tack')}保留已固定的 ${keepPinnedCount} 张，清空其余</button>` : ''}
      </div>` : ''}
      <div class="group draw-clear-pref"><label class="setting-row"><span>重开绘图时保持空白画布</span><input class="switch" type="checkbox" data-blank-open${blankOnOpen() ? ' checked' : ''}></label></div>
      <p class="hint" style="padding:0">仅清空当前工作台预览，不影响相册原图，也不清空提示词和参数。</p>
    </div>`);
    d.body.addEventListener('change', event => {
      const box = event.target.closest?.('[data-blank-open]');
      if (!box) return;
      setBlankOnOpen(box.checked);
      ctx.notify(box.checked ? '已开启：下次打开绘图将保持空白画布' : '已关闭：下次打开绘图会恢复上次生图');
      render();
    });
    d.body.addEventListener('click', event => {
      const op = event.target.closest?.('[data-clear-op]')?.dataset.clearOp;
      if (!op) return;
      if (op === 'all') {
        results = [];
        current = -1;
        pinned.clear();
        discardPreview();
        rememberWorkspace();
        saveWorkspace();
        d.close();
        render();
        ctx.notify('已清空工作台预览，相册原图不受影响');
      } else if (op === 'current') {
        const gone = results[current]?.photoId;
        if (gone) pinned.delete(gone);
        results.splice(current, 1);
        current = results.length ? Math.min(current, results.length - 1) : -1;
        rememberWorkspace();
        saveWorkspace();
        d.close();
        render();
        ctx.notify('已从工作台移出当前图片');
      } else if (op === 'unpinned') {
        const activeId = results[current]?.photoId;
        results = results.filter(r => pinned.has(r.photoId));
        const nextIdx = results.findIndex(r => r.photoId === activeId);
        current = results.length ? (nextIdx >= 0 ? nextIdx : 0) : -1;
        rememberWorkspace();
        saveWorkspace();
        d.close();
        render();
        ctx.notify(`已保留固定的 ${results.length} 张`);
      }
    });
  }

  function quote() {
    const d = state();
    return api.drawQuote(d.engine === 'nai' ? {...d.params, ...(seed >= 0 ? {seed} : {})} : seed >= 0 ? {seed} : {}, d.engine === 'nai' ? refs.extra() : {});
  }
  function costChip(q) {
    const e = eng();
    // (The banner above already says the key or address is missing: no chip repeating it, 0.9.39.)
    if (!api.drawReady()) return '';
    if (e === 'gpt') return `<span class="chip${q.free === false ? ' warn' : ''}">${icon('alert')}每张都要花钱${q.free === false ? '' : ' · 不先问'}</span>`;
    if (e === 'comfy') return `<span class="chip">ComfyUI</span>`;
    if (q.free === true) return q.v5 ? `<button type="button" class="chip as-button" data-action="usage-info" title="V5 免费额度 ${q.usage.percent}%">${icon(q.guard ? 'lock' : 'unlock')}V5 额度 ${q.usage.percent}%</button>` : `<span class="chip">${icon(q.guard ? 'lock' : 'unlock')}免费档 · 0 Anlas</span>`;
    if (q.free === false) return q.v5 && q.usage && q.params.steps <= 28 && q.params.width * q.params.height <= 1048576 ? `<button type="button" class="chip warn as-button" data-action="usage-info">${icon('alert')}V5 额度用完 · 扣 Anlas</button>` : `<span class="chip warn">${icon('alert')}会扣 Anlas</span>`;
    return `<span class="chip" data-engine="none">${icon(q.guard ? 'lock' : 'unlock')}免费档内 · 订阅未确认</span>`;
  }

  let redrawAfterSlider = false;
  const sliderHeld = () => v.root.querySelector('.has-lock.held');
  function deferDraw() {
    redrawAfterSlider = !!sliderHeld();
    return redrawAfterSlider;
  }
  function sliderEnded() {
    if (redrawAfterSlider && !sliderHeld()) render();
  }
  let dirtyHidden = false;
  const isDrawHidden = () => v.root.hidden || (typeof ctx.visible === 'function' && !ctx.visible('draw'));
  async function render() {
    if (v.disposed || deferDraw()) return;
    if (!busy) cancelPendingPreviews({clearDeferred: true});
    if (isDrawHidden()) { dirtyHidden = true; return; }
    dirtyHidden = false;
    if (workspaceReady) rememberWorkspace();
    const ticket = ++epoch, d = state(), e = d.engine, q = quote(), p = q.params, keyed = api.drawReady();
    // ComfyUI: the scheme in use, which parameters its workflow takes, and its LoRAs.
    let comfy = null;
    if (e === 'comfy') { try { comfy = api.comfyLoraInfo(); } catch (error) { comfy = {nodes: [], sources: [], disabled: [], controls: [], error: error.message, missing: ''}; } }
    if (comfyAddress !== d.comfy.url) { comfyAddress = d.comfy.url; comfyInfo = null; comfyRequest++; }
    if (tab === 'vibe' || tab === 'lora') tab = e === 'nai' ? 'vibe' : e === 'comfy' ? 'lora' : 'prompt';
    if (tab === 'refs' && e === 'comfy') tab = 'prompt';
    const shown = results[current];
    const main = shown ? await urlFor(shown.photoId) : '';
    if (v.disposed || ticket !== epoch) return;
    const thumbs = await Promise.all(results.map(r => urlFor(r.photoId)));
    if (v.disposed || ticket !== epoch) return;
    if (deferDraw()) return;
    const size = ALL_SIZES.find(([, , w, h]) => w === d.params.width && h === d.params.height)?.[0] || 'custom';
    const activeChars = e === 'nai' ? characters.filter(c => c.enabled !== false).length : characters.length;
    const tabs = [['prompt', '提示词'], ['chars', '角色' + (activeChars ? ` · ${activeChars}` : '')], ...(e !== 'comfy' ? [['refs', '参考图' + (refs.badge() ? ` · ${refs.badge()}` : '')]] : []), ['params', '参数'], ...(e === 'nai' ? [['vibe', 'Vibe']] : e === 'comfy' ? [['lora', '工作流']] : [])];
    v.root.dataset.engine = e;
    let body = '';
    /** NovelAI's prompt boxes show what is special in the words. */
    const box = html => e === 'nai' ? markedBox(html) : html;
    if (tab === 'prompt') body = `
      ${randomText && e === 'nai' ? randomCard() : ''}<div class="group pad">${field('这张图的提示词', box(textArea('prompt', prompt, 'rows="4" placeholder="英文 tag，逗号分隔，例如 2girls, rainy day, cafe window, sharing an umbrella"')), e === 'gpt' ? '会和画风的固定正面、每个角色的外貌一起整理成一段英文描述发给 GPT。画师串、权重括号和负面不会发给 GPT。' : e === 'comfy' ? '实际发送：画师串 + 固定正面 + 这里的提示词，后面接上每个角色的外貌；NovelAI 的权重写法会自动换成 ComfyUI 的。' : '实际发送：画师串 + 固定正面 + 这里的提示词。\n\n打字时会联想 tag；打 @ 选片段。\n||红发|蓝发|| 每张随机选一个。\n1.2::tag:: 加重，-1::tag:: 去掉。\n结尾写 Text: 文字，图里就画上这段字（V4 以后）；V5 里引号中的话也会画成字。\n没有用「角色」时，也可以用 | 分开场景和每个人（V4 以后）。')}
        <div class="token-meter" data-token-meter="positive" hidden></div>
        <div class="field idea-field"><span>想画什么${help('用中文说一句就行，比如「下雨天两个人在便利店门口共撑一把伞」，也可以写很多要求（框会跟着变高），点「帮我写」，模型会补成完整的英文提示词填到上面（会换掉上面原来的）。可以直接写人名：作品里的角色模型会写成它认得的 tag；角色 App 里登记了外貌的人，模型只写名字，插件会把他们加进「角色」并带上外貌。用 NovelAI 时会按 token 上限尽量写满。')}</span>${textArea('idea', idea, 'class="idea-box" rows="2" maxlength="1000" placeholder="例如：下雨天两个人共撑一把伞。可以写很多要求：动作、表情、衣服、天气、镜头……"')}<div class="actions" style="margin:6px 0 0">${btn('write-prompt', icon('wand') + '帮我写', 'secondary')}${btn('suggest', icon('book') + '从剧情生成', 'secondary')}${e === 'nai' ? btn('open-chunks', icon('layers') + '片段', 'secondary') + btn('random-prompt', icon('dice') + '随机', 'secondary') : ''}</div></div>
</div>
        ${e === 'gpt' ? '' : `<details data-group="draw-negative" ${negative.trim() ? 'open' : ''}><summary>这张图额外的负面<small class="fold-note">${e === 'nai' && p.model === 'nai-diffusion-5-full' && p.effort === 'medium' ? 'V5 中档不生效' : negative.trim() ? '' : '没有'}</small></summary><div class="fold-body">${box(textArea('negative', negative, 'rows="2" aria-label="这张图额外的负面" placeholder="可以留空，会和固定负面合在一起"'))}<div class="token-meter" data-token-meter="negative" hidden></div></div></details>`}`;
    const charsOn = e === 'nai', support = charsOn ? naiFeatures(d.params.model) : null, free = support?.freePosition;
    if (tab === 'chars') body = (characters.length ? characters.map((c, i) => {
      const cell = cellOf(c), at = centerOf(c);
      const others = characters.map((o, j) => { const dot = centerOf(o); return dot ? `<i class="pos-dot${j === i ? ' on' : ''}" style="left:${(dot.x * 100).toFixed(1)}%;top:${(dot.y * 100).toFixed(1)}%">${j + 1}</i>` : ''; }).join('');
      const placed = free ? (at ? `${Math.round(at.x * 100)}, ${Math.round(at.y * 100)}` : '自动') : POSITION(cell);
      return `<div class="group pad draw-char${c.enabled === false ? ' off' : ''}" data-engine="${ctx.engineOf(c.name)}"><div class="row-heading">${avatar(c.name, ctx.engineOf(c.name), 30)}<strong style="flex:1">${esc(c.name)}</strong>${i ? btn('char-move', icon('up'), 'text-button', `data-index="${i}" data-to="${i - 1}" aria-label="往前"`) : ''}${charsOn ? `<input class="switch" type="checkbox" data-char-on data-index="${i}" aria-label="这张图画 ${esc(c.name)}" ${c.enabled === false ? '' : 'checked'}>` : ''}${btn('remove-char', icon('trash'), 'text-button', `data-index="${i}" aria-label="移除 ${esc(c.name)}"`)}</div>
        <div class="char-body">${box(textArea('char', c.prompt, `data-index="${i}" rows="3" aria-label="${esc(c.name)} 的提示词"`))}</div>
        ${charsOn ? `<details class="tool-fold" data-group="char-neg-${i}"${c.negative?.trim() ? ' open' : ''}><summary>这个人的负面</summary><div>${box(textArea('char-neg', c.negative || '', `data-index="${i}" rows="2" aria-label="${esc(c.name)} 的负面" placeholder="别的角色的特征串到这个人身上时，写在这里"`))}</div></details>` : ''}
        ${e === 'comfy' ? '' : `<details class="tool-fold char-pos" data-group="char-pos-${i}"><summary>位置<span class="chip">${placed}</span></summary><div class="char-pos-body">${free ? `<div class="pos-free" data-pos-pad data-index="${i}" style="aspect-ratio:${p.width}/${p.height}" role="group" aria-label="在画面里点一下放这个人">${guideHTML(d.positionGrid)}${others}</div>` : `<div class="pos-grid" aria-label="画面位置">${Array.from({length: 25}, (_, k) => `<button data-action="position" data-index="${i}" data-position="${k}" aria-pressed="${cell === k}" aria-label="位置 ${POSITION(k)}"></button>`).join('')}</div>`}<div class="pos-tools">${btn('position', '让模型自己决定位置', 'text-button', `data-index="${i}" data-position="-1" aria-pressed="${!at}"`)}${free ? guideControl(d.positionGrid) : ''}</div></div></details>`}</div>`;
    }).join('') : empty('还没有加入角色', e === 'gpt' ? '每个角色的外貌和在画面里的位置，会写进给 GPT 的描述里。' : e === 'comfy' ? 'ComfyUI 没有分角色的提示词：每个人的外貌接在提示词后面，位置不起作用。' : 'V4 / 4.5 可以给每个角色单独写外貌，并指定在画面里的大致位置。', 'person'))
      + `<div class="token-meter" data-token-meter="positive" hidden></div><div class="actions">${btn('add-char', icon('add') + '从角色里添加', 'secondary')}${btn('add-custom', icon('add') + '手动添加', 'secondary')}</div>`;
    if (tab === 'chars' && support?.characters && characters.filter(c => c.enabled !== false && c.prompt.trim()).length > support.characters) {
      body = `<p class="hint ref-note" data-keep-hint>${icon('alert')}当前模型每张最多使用 ${support.characters} 个角色提示，会按列表顺序取用。</p>` + body;
    }
    if (tab === 'params' && e === 'gpt') body = gptParams(d.gpt);
    // The lists are read as soon as the page is looked at; they can be typed in when ComfyUI does not answer.
    if (tab === 'params' && e === 'comfy') { body = comfyParams(d.comfy, comfy); if (!comfyInfo && !comfyReading) { comfyReading = true; readComfy().finally(() => { comfyReading = false; }); } }
    if (tab === 'params' && e === 'nai') body = naiParams(d, size) + grid.html() + locksHTML(d) + `
      <details data-group="draw-queue"><summary>排队<small class="fold-note">间隔 ${d.queue.gap} 秒 · ${d.queue.cloud.enabled ? '云端队列开着' : '本机排队'}</small></summary><div class="fold-body">
      ${groupTitle('排队', help('一个 NovelAI 账号同一时间只能画一张。几个人共用账号时，同时请求会得到 429，太频繁还可能被风控。\n\n插件里所有出图都排成一队，一张画完再发下一张（同一个浏览器里开的几个酒馆页面也会互相等）；两张之间留出间隔；遇到 429 就等一会儿再试，等待时间一次比一次长。'))}
      <div class="group pad">
        <div class="field"><div class="meter-label"><span>两张图之间至少间隔</span><output>${d.queue.gap} 秒</output></div><input class="slider" type="range" data-queue="gap" min="0" max="60" value="${d.queue.gap}" aria-label="两张图之间的间隔秒数"></div>
        <div class="field"><div class="meter-label"><span>账号正忙（429）时重试</span><output>${d.queue.retries} 次</output></div><input class="slider" type="range" data-queue="retries" min="0" max="10" value="${d.queue.retries}" aria-label="429 重试次数"></div>
      </div>
      ${groupTitle('云端队列', help('几个人共用一个 NovelAI 账号时，让所有人排同一条队：前面有人在画就先等着。\n\n两种队列服务：\n· 按密钥排队：已经有的队列服务（比如智绘姬用的那个）。不用房间码，用同一个 NovelAI 密钥的人自动排进同一条队，也能和用智绘姬的朋友一起排。插件只发送密钥的 SHA-256 摘要（算不回密钥）、这台浏览器的随机编号和每张图的随机编号。\n· 房间码：自己在 Cloudflare 免费部署的队列（插件目录 cloud-queue/部署说明.md），大家填同一个地址和房间码；撞上 429 时全房间一起等。只发送房间码和排队号。\n\n两种都看不到密钥、提示词和图片。连不上时照常出图，只是退回本机排队。'))}
      <div class="group pad">
        ${toggle('cloud', '使用云端队列', d.queue.cloud.enabled)}
        <div class="field"><span>队列类型</span><div class="segmented" style="margin:0">${[['keyhash', '按密钥排队'], ['room', '房间码']].map(([k, l]) => `<button data-action="cloud-kind" data-kind="${k}" aria-pressed="${d.queue.cloud.kind === k}">${l}</button>`).join('')}</div></div>
        <div class="field"><span>队列地址</span><input data-cloud="url" type="url" value="${esc(d.queue.cloud.url)}" placeholder="${d.queue.cloud.kind === 'keyhash' ? 'https://……hf.space' : 'https://st-iphonie-queue.你的名字.workers.dev'}" autocomplete="off" aria-label="队列地址"></div>
        ${d.queue.cloud.kind === 'keyhash' ? '<p class="hint" style="padding:0">不用房间码：用同一个 NovelAI 密钥的人会自动排进同一条队。</p>' : `<div class="field"><span>房间码</span><div class="inline-row"><input data-cloud="room" value="${esc(d.queue.cloud.room)}" placeholder="16–64 位字母或数字" autocomplete="off" aria-label="房间码">${btn('new-room', '生成', 'chip-button')}</div></div>`}
        <div class="actions" style="margin-top:0">${btn('test-cloud', icon('refresh') + '测试连接', 'secondary')}</div>
        ${cloudNote ? `<p class="hint${cloudNote.ok ? '' : ' error-copy'}" style="padding:0">${esc(cloudNote.text)}</p>` : ''}
      </div></div></details>`;
    if (tab === 'vibe') body = vibes.html();
    if (tab === 'refs') body = refs.html();
    if (tab === 'lora') { body = plans.summary(comfy) + loras.html(comfy) + nodes.html(); nodes.load(); }
    const sub = e === 'gpt' ? d.gpt.model : e === 'comfy' ? '' : subscription ? `${TIERS[subscription.tier] || '订阅'} · ${subscription.anlas} Anlas` : keyed ? '读取中' : '';
    const previousCanvas = v.root.querySelector('.canvas-zoom');
    targetPicture = main;
    if (!busy) { pendingPreview = null; previewTicket++; }
    // The canvas keeps the shape of the picture being shown (not only once its address is ready), so a run of
    // pictures coming in never changes the height of the preview.
    const {width: canvasWidth, height: canvasHeight} = shown?.params || p;
    const headChips = [keyed && sub ? `<span class="chip">${esc(sub)}</span>` : '', costChip(q)].filter(Boolean).join('');
    // (正文出图, how story replies get pictures, is set in 设置 → 正文 since 0.9.31: this app is its engines, 画风 and drawing.)
    v.draw(heading('绘图', headChips ? `<div class="draw-head-chips">${headChips}</div>` : '', engineName(e))
      + `<div class="segmented draw-engines" role="group" aria-label="用哪个画">${api.drawCatalog.engines.map(k => `<button data-action="draw-engine" data-pick="${k}" aria-pressed="${k === e}">${esc(engineName(k))}</button>`).join('')}</div>`
      + (keyed ? '' : `<div class="banner">${icon('key')}<span>${esc(api.drawMissing())}。</span>${btn('go-key', '去填写', 'chip-button')}</div>`)
      + queueCard()
      + `<div class="draw-meta draw-meta-single">${btn('pick-style', (d.randomStyle && d.styles.length >= 2 ? icon('dice') + '<span class="style-chip-name">随机画风</span>' : (style().cover ? `<img class="chip-cover" src="${esc(style().cover.thumb)}" alt="" draggable="false">` : icon('layers')) + `<span class="style-chip-name">${esc(style().name)}</span>`) + icon('down'), 'chip-button', d.randomStyle && d.styles.length >= 2 ? 'title="每次生图随机换画风（点击管理）"' : '')}${e === 'nai' ? btn('artist-lab', icon('vial') + '炼丹', 'chip-button artist-lab-btn', 'title="画师炼丹"') : ''}${e === 'nai' ? `<label class="chip-button file-button read-png" title="从 NovelAI 画的 PNG 读回提示词、角色和参数">${icon('import')}读图<input type="file" data-read-png accept="image/png,image/jpeg,image/webp" aria-label="从 NovelAI 的图读参数" hidden></label>` : ''}</div>
        <div class="canvas-card"><div class="canvas-main${main ? '' : ' empty'}" style="aspect-ratio:${canvasWidth}/${canvasHeight}">${main ? `<button type="button" class="canvas-zoom" data-action="zoom" aria-label="放大查看"></button><button type="button" class="canvas-clear" data-action="canvas-clear" aria-label="清空画布" title="清空画布">${icon('close')}</button><button type="button" class="canvas-heart" data-action="heart" aria-pressed="${hearts.has(shown?.photoId)}" aria-label="${hearts.has(shown?.photoId) ? '取消收藏' : '收藏'}">${icon('heart', hearts.has(shown?.photoId))}</button>` : `<div class="canvas-empty-copy"><span>${comfy && !(comfy.controls.includes('width') && comfy.controls.includes('height')) ? '尺寸由工作流决定' : `${p.width} × ${p.height}`}<br>还没有图</span>${blankOnOpen() ? `<button type="button" class="canvas-blank-pill" data-action="canvas-clear">重开时保持空白 · 设置</button>` : ''}</div>`}${busy ? `<span class="canvas-busy">${esc(engineName(e))} 正在画……</span>` : ''}</div>
          ${results.length ? `<div class="canvas-side" data-keep-scroll="results">${thumbs.map((url, i) => `<button class="thumb" data-action="thumb" data-index="${i}" aria-pressed="${i === current}" aria-label="第 ${i + 1} 张${pinned.has(results[i].photoId) ? '，已固定' : ''}"${pinned.has(results[i].photoId) ? ' data-pinned' : ''}${hearts.has(results[i].photoId) ? ' data-fav' : ''}>${url ? `<img src="${esc(url)}" alt="">` : ''}</button>`).join('')}</div>` : ''}</div>
        ${shown ? `<div class="draw-result-bar"><p class="hint canvas-meta">${[shown.tool ? (shown.prompt || '') : shown.params.model, shown.styleName || '', `${shown.params.width}×${shown.params.height}`, shown.params.steps ? shown.params.steps + ' 步' : '', shown.seed >= 0 ? '种子 ' + shown.seed : ''].filter(Boolean).map(esc).join(' · ')}</p>${main ? `<div class="draw-result-actions">${btn('pin-result', icon('tack') + (pinned.has(shown.photoId) ? '已固定' : '固定这张'), 'chip-button', `aria-pressed="${pinned.has(shown.photoId)}"`)}${pinned.size >= 2 ? btn('compare-results', icon('layers') + `对比 ${pinned.size} 张`, 'chip-button') : ''}</div>` : ''}</div>` : ''}
        ${shown && e === 'nai' ? toolsHTML(keyed) : ''}
        <div class="segmented draw-tabs">${tabs.map(([k, l]) => `<button data-action="tab" data-tab="${k}" aria-pressed="${k === tab}">${l}</button>`).join('')}</div>
        ${body}
        <div class="savebar"><div class="draw-count" role="group" aria-label="一次画几张">${[1, 2, 3, 4].map(k => `<button type="button" data-action="count" data-count="${k}" aria-pressed="${k === count}" aria-label="一次画 ${k} 张">${k}</button>`).join('')}<small>张</small></div>${btn('generate', busy ? '正在画……' : (q.free === false ? icon('alert') : icon('paint')) + (count > 1 ? `画 ${count} 张` : '生成') + (q.free === false ? (e === 'gpt' ? '（要花钱）' : '（会扣 Anlas）') : ''), 'primary', busy || !keyed || comfy?.missing ? 'disabled' : '')}</div>`, root => {
      const canvas = root.querySelector('.canvas-zoom');
      if (canvas && previousCanvas) canvas.append(...previousCanvas.childNodes);
      const changes = canvas && canvas.querySelector('.canvas-final')?.getAttribute('src') !== main;
      if (previewImage && (busy || changes)) root.querySelector('.canvas-main').append(previewImage);
      else if (!busy) discardPreview();
      if (changes) bringPicture(main);
    });
    // A new picture goes on top of the column: show it.
    if (newest) { newest = false; const side = v.root.querySelector('.canvas-side'); if (side) side.scrollTop = 0; }
    meters();
    lockSliders(v.root, ctx.win, sliderEnded);
    for (const el of v.root.querySelectorAll('[data-field=idea],[data-field=char]')) grow(el);
    words.markAll(v.root);
    if (busy && deferredPreview && !isDrawHidden()) {
      const latest = deferredPreview;
      deferredPreview = null;
      showPreview(latest);
    }
  }
  /** 随机提示词 while it is in use: drawn instead of what is written, until it is put in the box or let go. */
  const randomCard = () => `<div class="group pad random-card"><div class="row-heading"><strong style="flex:1">随机提示词</strong>${btn('random-prompt', icon('dice'), 'round-button', 'aria-label="再随机一个"')}${btn('random-use', '放进提示词', 'chip-button')}${btn('random-clear', icon('close'), 'text-button', 'aria-label="不用了"')}</div>
    <p class="random-words">${esc(randomText)}</p>${randomChars?.length ? `<p class="random-words">${randomChars.map((c, i) => `<b>角色 ${i + 1}</b> ${esc(c.prompt)}`).join('<br>')}</p>` : ''}</div>`;
  /** The guide lines of the free-position pad: the choice, and for 网格 how many columns and rows. */
  const guideControl = g => `<span class="pos-guide"><span class="select"><select data-pos-guide aria-label="辅助线">${POSITION_GRIDS.map(k => `<option value="${k}"${k === g.type ? ' selected' : ''}>${k === 'none' ? '辅助线' : POSITION_GRID_NAMES[k]}</option>`).join('')}</select></span>${g.type === 'grid' ? `<input type="number" data-pos-guide-size="columns" min="2" max="12" value="${g.columns}" aria-label="列数"><span>×</span><input type="number" data-pos-guide-size="rows" min="2" max="12" value="${g.rows}" aria-label="行数">` : ''}</span>`;
  /** 锁定设置: chips, one for each thing a picture's settings would otherwise change. */
  const locksHTML = d => `<details data-group="draw-locks"><summary>锁定设置<small class="fold-note">${d.locks.length ? `锁了 ${d.locks.length} 项` : '没有锁'}</small></summary><div class="fold-body"><p class="hint" data-keep-hint>锁住的，读图和「用它的设置」都不会改。</p><div class="grid-choices">${LOCKS.map(([k, l]) => `<button type="button" data-action="lock" data-key="${k}" aria-pressed="${d.locks.includes(k)}">${l}</button>`).join('')}</div></div></details>`;

  /** A row of choices: action, value in use, [[value, words], …]. */
  const seg = (action, value, list) => `<div class="segmented" style="margin:0">${list.map(([k, l]) => `<button type="button" data-action="${action}" data-value="${k}" aria-pressed="${value === k}">${l}</button>`).join('')}</div>`;
  /** NovelAI's settings, each only for the models that have it. Explanations are behind the little i. */
  function naiParams(d, size) {
    const p = d.params, f = naiFeatures(p.model), medium = p.effort === 'medium', guard = d.guard, schedules = schedulesFor(p.model, p.sampler);
    const sizeChip = ([k, label, w, h]) => `<button data-action="size" data-size="${k}" aria-pressed="${size === k}" ${guard && w * h > 1048576 ? 'disabled' : ''}><i style="width:${w / 100}px;height:${h / 100}px"></i>${label}<small>${w}×${h}</small></button>`;
    return `<div class="group pad">
        ${field('模型', select('model', p.model, api.drawCatalog.models.map(m => [m, api.drawCatalog.modelNames[m] || m])), f.v5 ? 'V5 对 Opus 不是无限的：免费档内的图用一份会慢慢恢复的免费额度，用完后改扣 Anlas。V4.5 及更早的模型仍然无限。' : '')}
        ${f.effort ? `<div class="field"><span>努力程度${help('中：换成 V5 Full 的精简模型，比「高」的 23 步省约 42% 的额度或 Anlas，画质差别不大。\n\n中的时候固定 14 步、Euler Ancestral，负面固定用「重」预设，写的负面不生效，也不能调 Rescale。不想要什么可以在提示词里写 -3::hat::。')}</span>${seg('nai-effort', p.effort, [['high', '高'], ['medium', '中']])}</div>` : ''}
        ${f.mode ? `<div class="field"><span>模式${help('二次元：平常的样子。\n福瑞：提示词前面加 fur dataset，画兽人和兽耳风格。\n风景：提示词前面加 background dataset，画没有人的风景、静物，偏照片质感。')}</span>${seg('nai-mode', p.mode, [['anime', '二次元'], ['furry', '福瑞'], ['background', '风景']])}</div>` : ''}
        <div class="field"><span>尺寸</span><div class="size-chips">${SIZES.map(sizeChip).join('')}</div></div>
        <details class="tool-fold" data-group="draw-sizes"${MORE_SIZES.some(([k]) => k === size) || size === 'custom' ? ' open' : ''}><summary>更多尺寸<small>${p.width}×${p.height}</small></summary><div>
          <div class="size-chips">${MORE_SIZES.map(sizeChip).join('')}</div>
          <div class="field"><span>自定义${help('边长是 64 的倍数，总像素不超过 3145728（约 2048×1536）。超过 1024×1024 就不在 Opus 免费档里。')}</span><div class="inline-row size-custom"><input type="number" data-size-input="width" min="64" step="64" value="${p.width}" aria-label="宽"><span>×</span><input type="number" data-size-input="height" min="64" step="64" value="${p.height}" aria-label="高">${btn('size-swap', '对调', 'chip-button')}</div></div>
        </div></details>
        ${medium ? `<div class="setting-row"><span>步数</span><small>中固定 14 步</small></div>` : `<div class="field"><div class="meter-label"><span>步数${guard ? ' · 免费档最多 28' : ''}</span><output>${p.steps}</output></div><input class="slider" type="range" data-param="steps" min="1" max="${guard ? 28 : 50}" value="${p.steps}" aria-label="步数"></div>`}
        <div class="field"><div class="meter-label"><span>提示词引导 Scale${help('AI 有多听提示词的话（也叫 CFG）。高一些细节和锐度多，太高颜色会发过头；低一些更柔和、更像手绘。V3 及以后官方建议 5 到 6。')}</span><output>${p.scale.toFixed(1)}</output></div><input class="slider" type="range" data-param="scale" min="0" max="10" step="0.1" value="${p.scale}" aria-label="提示词引导 Scale"></div>
        ${medium ? '' : `<div class="field"><div class="meter-label"><span>引导修正 Rescale${help('压住 Scale 太高时过饱和、边缘发焦的颜色。0 是不修正，一般 0 就好；觉得颜色太冲再慢慢往上加。')}</span><output>${p.cfgRescale.toFixed(2)}</output></div><input class="slider" type="range" data-param="cfgRescale" min="0" max="1" step="0.02" value="${p.cfgRescale}" aria-label="引导修正 Rescale"></div>`}
        ${medium ? '' : field('采样器', select('sampler', p.sampler, samplersFor(p.model).map(m => [m, NAI_SAMPLER_NAMES[m] || m])), '官方推荐 Euler Ancestral 和 DPM++ 2M，不清楚就不用换。')}
        ${!medium && schedules.length ? field('噪声调度', select('schedule', p.schedule, schedules.map(m => [m, m]))) : ''}
        ${f.smea ? field('SMEA', select('smea', p.smea, [['auto', '自动（大图才开）'], ['on', 'SMEA'], ['dyn', 'SMEA DYN'], ['off', '关']]), 'V3 画大图时不容易重复人物、崩结构。SMEA 画面偏柔，DYN 更清楚；会多扣一点 Anlas。') : ''}
        <div class="field"><span>种子${help('填 -1 或留空表示每次随机。')}</span><div class="inline-row">${input('seed', seed >= 0 ? seed : '', 'number', 'min="-1" placeholder="随机"')}${btn('dice', icon('dice'), 'round-button', 'aria-label="随机一个种子"')}</div></div>
        ${f.variety ? toggle('variety', 'Variety+', p.variety, '让构图更多变，适合 V4 / 4.5。') : ''}
        ${f.decrisper ? toggle('decrisper', 'Decrisper', p.decrisper, 'Scale 比较高时减轻颜色和画面的瑕疵，低的时候也有效果。') : ''}
        ${f.legacyUc ? toggle('legacyUc', '旧版负面', !!p.legacyUc, 'V4 早期处理负面的方式，官方不推荐。只有想复现当时的图才开。') : ''}
        ${f.transparent ? toggle('transparent', '透明背景', !!p.transparent, 'V5 能直接画带透明通道的图，提示词里会加上 transparent background。') : ''}
      </div>
      <div class="group pad">
        ${field('质量标签', select('quality', p.quality, qualityPresets(p.model).map(q => [q.id, q.name])), '官方的质量词，接在提示词后面：\n\n' + qualityPresets(p.model).filter(q => q.words).map(q => `${q.name}：${q.words}`).join('\n') + '\n\n带 no text，想让图里出现文字时先关掉。画风里已经写了质量词就不用再开。')}
        ${medium ? '' : field('负面预设', select('ucPreset', p.ucPreset, ucPresets(p.model).map(u => [u.id, u.name])), '官方的负面词，放在你写的负面前面。选了预设且模型不是 Curated 时，官方还会加上 nsfw，除非提示词里写了 nsfw。画风里已经写了负面就不用再开。')}
      </div>
      <div class="group">${toggle('guard', '免费档守卫', guard, '开启时限制步数和画幅。V5 额度、参考图和 Vibe 等仍可能产生费用。正文配图的扣点授权在「设置 → 正文 → 正文出图」。')}${toggle('stream', '边画边看', !!d.stream, '在绘图 App 里生成时，一边画一边显示中间的样子和步数。正文里的图不受影响。中转不支持时会自动改回普通方式。')}${toggle('autoDownload', '画好自动下载', !!d.autoDownload, '在绘图 App 里每画好一张就下载一份原图。正文里的图不受影响。手机浏览器不让网页自己下载时，会弹一下「点这里保存」。')}</div>`;
  }

  /**
   * NovelAI's prompt budget (core/tokens.js): the picture as it will be sent — the style's artist and fixed tags, this
   * prompt and every character's — against the model's limit, and the negatives against theirs. Counted again as
   * the user types; the vocabulary loads the first time.
   */
  let meterTicket = 0;
  /** 想画什么 and a person's prompt grow with what is written (browsers without field-sizing), up to about ten lines, then scroll. */
  function grow(el) { if (!el || ctx.win.CSS?.supports?.('field-sizing', 'content')) return; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight + 2, 260) + 'px'; }
  async function meters() {
    const boxes = [...v.root.querySelectorAll('[data-token-meter]')], budget = eng() === 'nai' ? tokenBudget(state().params.model) : null;
    if (!boxes.length) return;
    if (!budget) { for (const b of boxes) b.hidden = true; return; }
    const ticket = ++meterTicket;
    let count;
    try { count = await loadCounter(budget.kind); } catch {
      if (ticket !== meterTicket || v.disposed || isDrawHidden()) return;
      for (const b of boxes) { b.hidden = false; b.textContent = '读不到分词表，暂时数不了 token'; }
      return;
    }
    if (ticket !== meterTicket || v.disposed || isDrawHidden()) return;
    const st = style(), join = list => list.map(x => (x || '').trim()).filter(Boolean).join(', ');
    const sent = finalWords({prompt: join([st.artist, st.positive, randomText || prompt]), negative: join([st.negative, negative]), characters: randomChars || characters, params: state().params, chunks: state().chunks});
    const used = countPicture(count, {prompt: sent.prompt, negative: sent.negative, characters: sent.characters.map(c => ({prompt: c.prompt, negative: c.negative}))}, budget);
    const head = countField(count, join([st.artist, st.positive])), tag = tagCost(count);
    for (const box of boxes) {
      const negativeSide = box.dataset.tokenMeter === 'negative', n = negativeSide ? used.negative : used.used, ratio = n / budget.limit, left = budget.limit - n;
      const level = ratio > 1 ? 'over' : ratio >= .85 ? 'full' : 'room';
      box.hidden = false;
      box.dataset.state = level;
      box.innerHTML = `<div class="token-bar"><i style="width:${Math.min(100, ratio * 100).toFixed(1)}%"></i></div><span><b>${n}</b> / ${budget.limit} token${negativeSide ? '（负面）'
        : ` · 画风占 ${head}`}</span><small>${level === 'over' ? `超出 ${-left}：NovelAI 会把后面的截掉` : negativeSide ? `还能写 ${left}` : `还能写 ${left}，约 ${Math.floor(left / tag)} 个 tag${level === 'full' ? ' · 快满了' : ''}`}</small>`;
    }
  }

  /** Universal cloud image: quality (OpenAI images only), default 画幅 and whether to ask before every paid picture. */
  function gptParams(g) {
    const proto = resolveGptProtocol(g);
    const seg = (action, value, list) => `<div class="segmented" style="margin:0">${list.map(([k, l]) => `<button data-action="${action}" data-value="${k}" aria-pressed="${value === k}">${l}</button>`).join('')}</div>`;
    return `<div class="group pad">
        <div class="setting-row"><span>模型</span><small>${esc(g.model)}</small>${btn('go-key', '在引擎卡包里改', 'text-button')}</div>
        ${proto === 'images' ? `<div class="field"><span>画质${help('low 最便宜最快，high 最贵最细。auto 让模型自己定。dall-e-3 只分普通和高清（high）。')}</span>${seg('gpt-quality', g.quality, [['auto', '自动'], ['low', '低'], ['medium', '中'], ['high', '高']])}</div>` : ''}
        <div class="field"><span>画幅${help('这里单独生图用的画幅；正文出图按每个出图块写的画幅来。OpenAI 图像模型对应 1024×1536 / 1536×1024 / 1024×1024，Gemini 与对话生图对应 3:4 / 4:3 / 1:1。')}</span>${seg('gpt-orientation', g.orientation, [['portrait', '竖图'], ['landscape', '横图'], ['square', '方图']])}</div>
      </div>
      <div class="group">${toggle('gptAsk', '每张先问', g.ask, '通用生图每张都按接口价格计费。打开时，每张图画之前都先问你，新回复也不会自动画（正文里显示“点击生成”）。关掉后不再问，新回复会自动画，费用自己留意。')}</div>`;
  }
  /** ComfyUI: model, size, steps, CFG, sampler, scheduler and seed (the workflow decides what it uses). */
  function comfyParams(c, {controls, modelKind}) {
    const has = key => controls.includes(key), info = comfyInfo;
    // An imported workflow's loader takes one kind of model: only those are offered.
    const models = modelKind ? info?.models?.filter(m => m.loader === modelKind) : info?.models;
    const size = SIZES.find(([, , w, h]) => w === c.width && h === c.height)?.[0] || 'custom';
    const choose = (key, value, list, placeholder) => list?.length
      ? select(key, value, [['', '请选择'], ...(list.some(x => (typeof x === 'string' ? x : x.value) === value) || !value ? [] : [[value, value]]), ...list.map(x => typeof x === 'string' ? [x, x] : [x.value, x.text])])
      : input(key, value, 'text', `autocomplete="off" spellcheck="false" placeholder="${placeholder}"`);
    const slider = (key, label, min, max, step = 1) => has(key) ? `<div class="field"><div class="meter-label"><span>${label}</span><output>${c[key]}</output></div><input class="slider" type="range" data-comfy="${key}" min="${min}" max="${max}" step="${step}" value="${c[key]}" aria-label="${label}"></div>` : '';
    return `<div class="group pad">
      <div class="row-heading"><strong>出图参数 ${help('这里只显示工作流留给插件填写的参数。工作流写死的值由工作流决定，需要在 ComfyUI 修改后重新导入。改动马上保存进正在用的方案。')}</strong>${btn('comfy-read', icon('refresh'), 'round-button', 'aria-label="刷新模型和采样器"')}</div>
      ${info?.error || info?.warning ? `<div class="comfy-note error-copy">${info.error ? '列表读取失败，可手填' : '部分列表读不到，可手填'} ${help(info.error || info.warning)}</div>` : ''}
      ${has('model') ? field('模型', choose('comfy-model', c.model, models, '刷新列表，或填模型文件名')) : `<div class="comfy-note">模型由工作流指定 ${help('当前工作流没有模型占位符，模型选择保留在工作流内。')}</div>`}
      ${has('clip') ? `${info?.clipError ? `<div class="comfy-note error-copy">CLIP 列表读不到，可手填 ${help(info.clipError)}</div>` : ''}${field('CLIP', choose('comfy-clip', c.clip, info?.clips, 'CLIP 文件名，如 qwen_3_06b_base.safetensors'), '这个模型的文本编码器单独放在 ComfyUI 的 text_encoders（或 clip）文件夹里，选它对应的那个。')}`
        + field('CLIP 类型', choose('comfy-clipType', c.clipType, info?.clipTypes, 'stable_diffusion'), '按模型说明选，和 ComfyUI 里「加载 CLIP」节点的类型一样。') : ''}
      ${has('vae') ? field('VAE', choose('comfy-vae', c.vae, info?.vaes, 'VAE 文件名'), '将潜在图像解码成图片的模型，文件要先安装在 ComfyUI。') : ''}
      ${has('width') && has('height') ? `<div class="field"><span>画幅</span><div class="size-chips">${SIZES.map(([k, label, w, h]) => `<button data-action="comfy-size" data-size="${k}" aria-pressed="${size === k}"><i style="width:${w / 100}px;height:${h / 100}px"></i>${label}<small>${w}×${h}</small></button>`).join('')}</div></div>` : ''}
      <div class="comfy-strengths">${has('width') ? field('宽度', input('comfy-width', c.width, 'number', 'min="64" max="4096" step="8"')) : ''}${has('height') ? field('高度', input('comfy-height', c.height, 'number', 'min="64" max="4096" step="8"')) : ''}</div>
      ${slider('steps', '步数', 1, 150)}${slider('scale', '提示词相关性 CFG', 0, 30, .1)}${slider('denoise', '重绘幅度', 0, 1, .01)}
      ${has('sampler') ? field('采样器', choose('comfy-sampler', c.sampler, info?.samplers, 'euler_ancestral')) : ''}
      ${has('scheduler') ? field('噪声调度', choose('comfy-scheduler', c.scheduler, info?.schedulers, 'normal')) : ''}
      ${slider('clipSkip', 'CLIP Skip', 1, 12)}
      ${has('seed') ? `<div class="field"><span>种子${help('填 -1 或留空表示每次随机。种子属于本次出图，不写进方案。')}</span><div class="inline-row">${input('seed', seed >= 0 ? seed : '', 'number', 'min="-1" placeholder="随机"')}${btn('dice', icon('dice'), 'round-button', 'aria-label="随机一个种子"')}</div></div>` : ''}
    </div>`;
  }
  async function readComfy() {
    const token = ++comfyRequest, url = state().comfy.url;
    let info;
    try { info = await api.comfyCatalog(url); }
    catch (error) { info = {error: error.message, models: [], samplers: [], schedulers: []}; }
    // CLIP files and types (for a model loaded on its own): read like the LoRA list; without them they are typed.
    if (!info.error) {
      try { const clip = await api.comfyClips(); info = {...info, clips: clip.clips, clipTypes: clip.types}; }
      catch (error) { info = {...info, clipError: error.message}; }
    }
    if (!v.disposed && token === comfyRequest && url === state().comfy.url) { comfyInfo = info; render(); }
  }

  let subscriptionEpoch=0;
  async function refreshSubscription(force = false) {
    const ticket=++subscriptionEpoch;
    if (eng() !== 'nai' || !api.keyStatus('nai')) { subscription = null; return; }
    const relay=state().relay.url,connection=state().connections.nai.active;
    const current=()=>!v.disposed&&ticket===subscriptionEpoch&&eng()==='nai'&&state().relay.url===relay&&state().connections.nai.active===connection;
    try { const result=await api.naiSubscription(force);if(!current())return;subscription=result; }
    catch (error) { if(!current())return;subscription=null;if(!relay)ctx.notify(error.message); }
    if(current())render();
  }

  // Loads a picture request sent from the chat ("在绘图中打开").
  v.load = async request => {
    if (!request) return;
    await workspaceLoaded;
    if (v.disposed) return;
    prompt = request.tag || request.prompt || '';
    randomText = ''; randomChars = null;
    seed = Number.isInteger(request.seed) ? request.seed : -1;
    const routes = api.getState().routes;
    characters = (request.characters || []).map(c => ({name: routes.find(r => r.appearance?.trim() === c.prompt?.trim())?.name || '角色', prompt: c.prompt, ...(c.negative ? {negative: c.negative} : {}), position: c.position ?? -1}));
    if (eng() === 'gpt' && request.roleRefs?.some(Boolean)) refs.useRoleRefs(request.roleRefs).catch(() => {});
    tab = 'prompt';
    render();
  };
  let leftDraw = false;
  v.refresh = () => {
    if (leftDraw && !busy && blankOnOpen() && results.length) {
      results = [];
      current = -1;
      pinned.clear();
      discardPreview();
      rememberWorkspace();
      saveWorkspace();
    }
    leftDraw = false;
    render();
    refreshSubscription();
  };
  v.onDraw = (event, {visible = true} = {}) => {
    if (event.subscription) subscription = event.subscription;
    if (event.queue) { queue = event.queue; cloudError = event.cloud || ''; }
    if (!visible || isDrawHidden()) {
      if (event.preview && busy) {
        deferredPreview = event.preview;
        dirtyHidden = true;
      }
      if (event.steps !== undefined || event.subscription || event.queue || event.vibes) dirtyHidden = true;
      return;
    }
    // A step of a picture: only its words change, nothing is redrawn under a finger.
    if (event.steps !== undefined || event.preview) {
      const busyLabel = v.root.querySelector('.canvas-busy');
      if (busyLabel && event.steps) busyLabel.textContent = `${engineName()} 正在画 ${event.steps}`;
      if (event.preview) showPreview(event.preview);
      return;
    }
    if (event.subscription || event.queue || event.vibes && tab === 'vibe') render();
  };
  v.resume = () => {
    if (v.disposed || isDrawHidden()) return;
    if (dirtyHidden) { render(); return; }
    const needUrl = pendingPictureUrl || targetPicture;
    if (needUrl) {
      const canvas = v.root.querySelector('.canvas-zoom');
      const shownSrc = canvas?.querySelector('.canvas-final')?.getAttribute('src') || '';
      if (canvas && shownSrc !== needUrl) {
        pendingPictureUrl = '';
        bringPicture(needUrl);
      }
    }
    if (busy && deferredPreview) {
      const latest = deferredPreview;
      deferredPreview = null;
      showPreview(latest);
    }
  };
  // Hold the displayed frame, one decode in flight and at most one newer frame.
  let previewImage = null, pendingPreview = null, deferredPreview = null, decodingPreview = false, previewTicket = 0;
  let targetPicture = '', decodingPicture = null, pendingPictureUrl = '';
  function decodeCanvasImage(image, url) {
    if (typeof image.decode === 'function') {
      image.src = url;
      return image.decode();
    }
    return new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
  }
  function cancelPendingPreviews({clearDeferred = false} = {}) {
    if (!clearDeferred && pendingPreview && busy) {
      deferredPreview = pendingPreview.blob;
      dirtyHidden = true;
    }
    pendingPreview = null;
    previewTicket++;
    if (clearDeferred) deferredPreview = null;
  }
  function cancelPendingPicture() {
    if (decodingPicture) {
      pendingPictureUrl = targetPicture || decodingPicture.url || '';
      decodingPicture = null;
      dirtyHidden = true;
    }
  }
  function discardPreview() {
    cancelPendingPreviews({clearDeferred: true});
    if (previewImage) {
      ctx.win.URL.revokeObjectURL(previewImage.src);
      previewImage.remove();
      previewImage = null;
    }
  }
  function showPreview(blob) {
    if (!busy || v.disposed) return;
    if (isDrawHidden()) {
      deferredPreview = blob;
      dirtyHidden = true;
      return;
    }
    deferredPreview = null;
    pendingPreview = {blob, ticket: ++previewTicket};
    if (!decodingPreview) decodePreview();
  }
  async function decodePreview() {
    if (!pendingPreview || !busy || v.disposed || isDrawHidden()) {
      if (pendingPreview && busy && isDrawHidden()) {
        deferredPreview = pendingPreview.blob;
        dirtyHidden = true;
      }
      pendingPreview = null;
      return;
    }
    const {blob, ticket} = pendingPreview;
    pendingPreview = null;
    decodingPreview = true;
    const url = ctx.win.URL.createObjectURL(blob), image = ctx.doc.createElement('img');
    image.className = 'canvas-preview';
    image.alt = '';
    try {
      await decodeCanvasImage(image, url);
      const canvas = busy && !v.disposed && !isDrawHidden() && ticket === previewTicket && v.root.querySelector('.canvas-main');
      if (canvas) {
        if (previewImage) { ctx.win.URL.revokeObjectURL(previewImage.src); previewImage.remove(); }
        previewImage = image;
        canvas.append(image);
      }
    } catch { /* leave the last visible frame */ }
    finally {
      if (previewImage !== image) ctx.win.URL.revokeObjectURL(url);
      decodingPreview = false;
      if (pendingPreview && busy && !v.disposed && !isDrawHidden()) {
        decodePreview();
      } else if (pendingPreview) {
        if (busy && isDrawHidden()) {
          deferredPreview = pendingPreview.blob;
          dirtyHidden = true;
        }
        pendingPreview = null;
      }
    }
  }
  /** Leave the last frame in place until the new picture can actually be drawn. */
  async function bringPicture(url) {
    if (v.disposed) return;
    if (isDrawHidden()) {
      pendingPictureUrl = url;
      dirtyHidden = true;
      return;
    }
    if (decodingPicture?.url === url) return;
    const task = {url};
    decodingPicture = task;
    pendingPictureUrl = url;
    const image = ctx.doc.createElement('img');
    image.className = 'canvas-final';
    image.alt = '生成的图片';
    try {
      await decodeCanvasImage(image, url);
      if (v.disposed) return;
      if (isDrawHidden()) {
        pendingPictureUrl = targetPicture || url;
        dirtyHidden = true;
        return;
      }
      if (targetPicture !== url) return;
      if (decodingPicture !== task) {
        if (!decodingPicture && targetPicture === url) {
          const curCanvas = v.root.querySelector('.canvas-zoom');
          if (curCanvas && curCanvas.querySelector('.canvas-final')?.getAttribute('src') !== url) bringPicture(url);
        }
        return;
      }
      const canvas = v.root.querySelector('.canvas-zoom');
      if (!canvas) return;
      pendingPictureUrl = '';
      const streamed = !busy && previewImage;
      const previous = streamed || canvas.querySelector('.canvas-final');
      if (streamed) { previewImage = null; discardPreview(); }
      canvas.replaceChildren(image);
      if (!previous || ctx.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches || typeof image.animate !== 'function') {
        if (streamed) { streamed.remove(); ctx.win.URL.revokeObjectURL(streamed.src); }
        return;
      }
      previous.getAnimations?.().forEach(a => a.cancel());
      previous.className = 'canvas-under';
      previous.alt = '';
      canvas.prepend(previous);
      const fade = image.animate([{opacity: 0}, {opacity: 1}], {duration: 220, easing: 'cubic-bezier(.23,1,.32,1)'});
      const finish = () => {
        previous.remove();
        if (streamed) ctx.win.URL.revokeObjectURL(streamed.src);
      };
      fade.finished.then(finish, finish);
    } catch {
      // The photo may be unreadable. The previously displayed frame is still in place.
    } finally {
      if (decodingPicture === task) decodingPicture = null;
    }
  }
  function resultMetaText(shown) {
    if (!shown) return '';
    return [shown.tool ? (shown.prompt || '') : shown.params.model, shown.styleName || '', `${shown.params.width}×${shown.params.height}`, shown.params.steps ? shown.params.steps + ' 步' : '', shown.seed >= 0 ? '种子 ' + shown.seed : ''].filter(Boolean).join(' · ');
  }
  function paintResultPinUI() {
    const shown = results[current];
    for (const t of v.root.querySelectorAll('.canvas-side .thumb[data-index]')) {
      const idx = Number(t.dataset.index), r = results[idx];
      if (!r) continue;
      const isPinned = pinned.has(r.photoId);
      t.toggleAttribute('data-pinned', isPinned);
      t.setAttribute('aria-label', `第 ${idx + 1} 张${isPinned ? '，已固定' : ''}`);
    }
    const actionsEl = v.root.querySelector('.draw-result-actions');
    if (actionsEl && shown) {
      actionsEl.innerHTML = btn('pin-result', icon('tack') + (pinned.has(shown.photoId) ? '已固定' : '固定这张'), 'chip-button', `aria-pressed="${pinned.has(shown.photoId)}"`)
        + (pinned.size >= 2 ? btn('compare-results', icon('layers') + `对比 ${pinned.size} 张`, 'chip-button') : '');
    }
  }
  /** Switches the active result in place without rebuilding the page or re-decoding side thumbnails. */
  async function selectResult(index) {
    if (!Number.isInteger(index) || index < 0 || index >= results.length) return;
    if (index === current) return;
    const prev = current;
    current = index;
    const shown = results[current];
    const canvasMain = v.root.querySelector('.canvas-main');
    const canvasZoom = canvasMain?.querySelector('.canvas-zoom');
    if (!shown || !canvasMain || !canvasZoom || !v.root.querySelector('.canvas-side')) {
      await render();
      return;
    }
    if (workspaceReady) rememberWorkspace();
    const ticket = ++epoch;
    const main = await urlFor(shown.photoId);
    if (v.disposed || ticket !== epoch) return;
    if (!main) { await render(); return; }
    const p = shown.params || quote().params;
    canvasMain.style.aspectRatio = `${p.width}/${p.height}`;
    for (const t of v.root.querySelectorAll('.canvas-side .thumb[data-index]')) {
      const idx = Number(t.dataset.index);
      if (idx === prev || idx === current) t.setAttribute('aria-pressed', String(idx === current));
    }
    paintHearts();
    const metaEl = v.root.querySelector('.canvas-meta');
    if (metaEl) metaEl.textContent = resultMetaText(shown);
    paintResultPinUI();
    targetPicture = main;
    if (canvasZoom.querySelector('.canvas-final')?.getAttribute('src') !== main) bringPicture(main);
  }
  const dispose = v.dispose;
  let viewer = null;
  v.back = () => { if (viewer?.open) { viewer.close(); return true; } return false; };
  v.suspend = () => { cancelPendingPreviews(); cancelPendingPicture(); };
  v.leave = () => { leftDraw = true; cancelPendingPreviews(); cancelPendingPicture(); saveWorkspace(); };
  ctx.win.addEventListener('pagehide', saveWorkspace);
  v.dispose = () => { saveWorkspace(); ctx.win.removeEventListener('pagehide', saveWorkspace); workspace.close(); epoch++; viewer?.close(); comfyRequest++; plans.dispose(); loras.dispose(); nodes.dispose(); words.dispose(); cancelPendingPicture(); pendingPictureUrl = ''; discardPreview(); for (const url of urls.values()) ctx.win.URL.revokeObjectURL(url); urls.clear(); dispose(); };
  for (const type of ['click', 'input', 'change']) v.root.addEventListener(type, rememberWorkspace, true);

  v.on('input', '[data-field]', el => {
    const key = el.dataset.field;
    if (key === 'idea') { idea = el.value; grow(el); }
    else if (key === 'prompt') { prompt = el.value; meters(); words.typed(el); }
    else if (key === 'negative') { negative = el.value; meters(); words.typed(el); }
    else if (key === 'char') { characters[Number(el.dataset.index)].prompt = el.value; grow(el); meters(); words.typed(el); }
    else if (key === 'char-neg') { characters[Number(el.dataset.index)].negative = el.value; words.typed(el); }
    else if (key === 'seed') { const n = Number(el.value); seed = el.value === '' || !Number.isFinite(n) ? -1 : Math.max(-1, Math.floor(n)); }
  });
  v.root.addEventListener('focusout', event => { if (event.target.matches?.('[data-field]')) words.left(); });
  v.on('input', '[data-param]', el => { el.previousElementSibling.querySelector('output').textContent = el.dataset.param === 'scale' ? Number(el.value).toFixed(1) : el.dataset.param === 'cfgRescale' ? Number(el.value).toFixed(2) : el.value; });
  v.on('change', '[data-size-input]', el => { try { api.saveDraw({params: {[el.dataset.sizeInput]: Number(el.value)}}); } catch (error) { ctx.notify(error.message, {error: true}); } render(); });
  v.on('change', '[data-char-on]', el => { characters[Number(el.dataset.index)].enabled = el.checked; render(); });
  v.on('change', '[data-pos-guide]', el => { api.saveDraw({positionGrid: {...state().positionGrid, type: el.value}}); render(); });
  v.on('change', '[data-pos-guide-size]', el => { api.saveDraw({positionGrid: {...state().positionGrid, [el.dataset.posGuideSize]: Number(el.value)}}); render(); });
  v.on('input', '[data-grid-text]', el => grid.typed(el));
  v.on('change', '[data-grid-param]', el => grid.picked(el));
  // 位置 on V5: anywhere in the picture, by tapping or dragging.
  v.root.addEventListener('pointerdown', event => {
    const pad = event.target.closest?.('[data-pos-pad]');
    if (!pad) return;
    const i = Number(pad.dataset.index), place = e => {
      const r = pad.getBoundingClientRect();
      if (!r.width || !r.height || !characters[i]) return;
      const center = {x: +Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)).toFixed(3), y: +Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)).toFixed(3)};
      characters[i].center = center; characters[i].position = -1;
      let dot = pad.querySelector('.pos-dot.on');
      if (!dot) { dot = ctx.doc.createElement('i'); dot.className = 'pos-dot on'; dot.textContent = i + 1; pad.append(dot); }
      dot.style.left = center.x * 100 + '%'; dot.style.top = center.y * 100 + '%';
    };
    pad.setPointerCapture?.(event.pointerId);
    place(event);
    const move = e => { place(e); e.preventDefault(); }, up = () => { pad.removeEventListener('pointermove', move); pad.removeEventListener('pointerup', up); pad.removeEventListener('pointercancel', up); render(); };
    pad.addEventListener('pointermove', move); pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
    event.preventDefault();
  });
  v.on('change', '[data-param]', el => { api.saveDraw({params: {[el.dataset.param]: Number(el.value)}}); render(); });
  v.on('input', '[data-queue]', el => { el.previousElementSibling.querySelector('output').textContent = el.value + (el.dataset.queue === 'gap' ? ' 秒' : ' 次'); });
  v.on('change', '[data-queue]', el => { api.saveDraw({queue: {[el.dataset.queue]: Number(el.value)}}); });
  v.on('change', 'select[data-field]', el => { if (/^comfy-/.test(el.dataset.field)) return; api.saveDraw({params: {[el.dataset.field]: el.value}}); render(); });
  // ComfyUI fields: a select from 读取, or a typed name when nothing was read.
  v.on('change', '[data-field=comfy-preset]', el => plans.choose(el.value));
  // ComfyUI parameters are saved into the scheme in use as soon as they change.
  // A model picked from the list brings its kind: a UNet or GGUF model is loaded with its own CLIP and VAE.
  v.on('change', '[data-field^=comfy-]:not([data-field=comfy-preset])', el => {
    const key = el.dataset.field.slice(6), patch = {[key]: el.value.trim()};
    if (key === 'model') { const m = comfyInfo?.models?.find(x => x.value === el.value); if (m?.loader) patch.loader = m.loader; }
    try { api.saveDraw({comfy: patch}); } catch (error) { ctx.notify(error.message, {error: true}); } render();
  });
  v.on('input', '[data-comfy]', el => { el.previousElementSibling.querySelector('output').textContent = el.dataset.comfy === 'scale' ? Number(el.value).toFixed(1) : el.value; });
  v.on('change', '[data-comfy]', el => { api.saveDraw({comfy: {[el.dataset.comfy]: Number(el.value)}}); render(); });
  v.on('input', '[data-lora-strength]', el => loras.slide(el));
  v.on('change', '[data-lora-toggle], [data-lora-strength]', el => loras.change(el));
  v.on('change', '[data-cloud]', () => { api.saveDraw({queue: {cloud: cloudFields()}}); cloudNote = null; });
  v.on('change', 'input.switch[data-field]', el => {
    const key = el.dataset.field;
    if (key === 'variety' || key === 'decrisper' || key === 'transparent' || key === 'legacyUc') api.saveDraw({params: {[key]: el.checked}});
    else if (key === 'vibeEnabled') api.saveDraw({vibe: {enabled: el.checked}});
    else if (key === 'vibeNormalize') api.saveDraw({vibe: {normalize: el.checked}});
    else if (key === 'cloud') api.saveDraw({queue: {cloud: {...cloudFields(), enabled: el.checked}}});
    else if (key === 'gptAsk') api.saveDraw({gpt: {ask: el.checked}});
    else api.saveDraw({[key]: el.checked});
    render();
  });
  v.on('input', '[data-vibe-search]', el => vibes.search(el.value));
  v.on('input', '[data-node-search]', el => nodes.search(v.root, el.value));
  v.on('change', '[data-node-value]', el => nodes.change(el));
  v.on('change', '[data-node-file]', el => nodes.pick(el));
  v.on('change', '[data-node-switch]', el => nodes.switched(el));
  v.on('change', '[data-node-output]', el => nodes.output(el));
  v.root.addEventListener('toggle', event => { if (event.target.matches?.('[data-node-card]')) nodes.toggled(event.target); }, true);
  v.on('input', '[data-ref-slider]', el => refs.slide(el));
  v.on('input', '[data-ref-label]', el => refs.label(el));
  v.on('change', '[data-ref-overlay]', el => refs.overlay(el));
  v.on('change', '[data-ref-on], [data-ref-same-outfit]', el => refs.switched(el));
  v.on('change', '[data-ref-zip]', async el => { const file = el.files?.[0]; el.value = ''; if (file) await refs.zip(file); });
  v.on('change', '[data-ref-slider]', () => render());
  v.on('change', '[data-read-png]', async el => { const file = el.files?.[0]; el.value = ''; if (file) await readPicture(file); });
  v.on('change', '[data-vibe-file]', async el => { const files = [...el.files]; el.value = ''; await vibes.importFiles(files); });
  v.on('click', '[data-action]', async el => {
    if (eng() === 'comfy' && await plans.click(el)) return;
    if (eng() === 'comfy' && await loras.click(el)) return;
    if (el.dataset.action?.startsWith('node-') && await nodes.click(el)) return;
    if (el.dataset.action?.startsWith('vibe-') && await vibes.click(el)) return;
    if (el.dataset.action?.startsWith('ref-') && await refs.click(el)) return;
    if (el.dataset.action?.startsWith('tool-') && await tools(el)) return;
    if (el.dataset.action?.startsWith('grid-') && await grid.click(el)) return;
    const index = Number(el.dataset.index);
    switch (el.dataset.action) {
      case 'tab': tab = el.dataset.tab; await render(); break;
      case 'draw-engine': api.saveDraw({engine: el.dataset.pick}); render(); refreshSubscription(); break;
      case 'gpt-quality': api.saveDraw({gpt: {quality: el.dataset.value}}); render(); break;
      case 'gpt-orientation': api.saveDraw({gpt: {orientation: el.dataset.value}}); render(); break;
      case 'comfy-size': { const [, , width, height] = SIZES.find(s => s[0] === el.dataset.size); api.saveDraw({comfy: {width, height}}); render(); break; }
      case 'comfy-read': await v.busy(el, readComfy); break;
      case 'size': { const [, , width, height] = ALL_SIZES.find(s => s[0] === el.dataset.size); api.saveDraw({params: {width, height}}); render(); break; }
      case 'size-swap': { const {width, height} = state().params; api.saveDraw({params: {width: height, height: width}}); render(); break; }
      case 'nai-effort': api.saveDraw({params: {effort: el.dataset.value}}); render(); break;
      case 'nai-mode': api.saveDraw({params: {mode: el.dataset.value}}); render(); break;
      case 'open-chunks': chunkSheet({ctx, api, onPick: mark => { if (!words.insert(mark, () => v.root.querySelector('[data-field=prompt]'))) ctx.notify('先点一下要放进去的框'); }}); break;
      case 'char-move': { const to = Number(el.dataset.to), [c] = characters.splice(index, 1); characters.splice(to, 0, c); render(); break; }
      case 'dice': seed = Math.floor(Math.random() * 4294967295); render(); break;
      case 'lock': { const locks = state().locks, key = el.dataset.key; api.saveDraw({locks: locks.includes(key) ? locks.filter(k => k !== key) : [...locks, key]}); render(); break; }
      case 'usage-info': usageSheet(); break;
      case 'random-prompt': {
        const made = randomPicture({characters: naiFeatures(state().params.model).captions});
        randomText = made.prompt; randomChars = made.characters.length ? made.characters.map((c, i) => ({name: `角色 ${i + 1}`, prompt: c, position: -1})) : null;
        render();
        break;
      }
      case 'random-use': prompt = randomText; if (randomChars) characters = randomChars; randomText = ''; randomChars = null; render(); break;
      case 'random-clear': randomText = ''; randomChars = null; render(); break;
      case 'thumb': await selectResult(index); break;
      case 'pin-result': {
        const id = results[current]?.photoId;
        if (!id) break;
        if (pinned.has(id)) pinned.delete(id);
        else if (pinned.size < MAX_PINS) pinned.add(id);
        else { ctx.notify(`最多固定 ${MAX_PINS} 张，先取消固定一张`); break; }
        if (workspaceReady) rememberWorkspace();
        if (v.root.querySelector('.draw-result-actions')) paintResultPinUI();
        else render();
        break;
      }
      case 'compare-results': await comparePictures(); break;
      case 'canvas-clear': openClearCanvasDialog(); break;
      case 'heart': {
        const id = results[current]?.photoId;
        if (!id) break;
        const was = hearts.has(id);
        el.classList.remove('pop');
        if (!was) { void el.offsetWidth; el.classList.add('pop'); }
        await heart(id);
        break;
      }
      case 'cancel-job': api.cancelDraw(el.dataset.key); break;
      case 'cloud-kind': api.saveDraw({queue: {cloud: {...cloudFields(), kind: el.dataset.kind}}}); cloudNote = null; render(); break;
      case 'new-room': { const room = api.newRoomCode(); v.root.querySelector('[data-cloud=room]').value = room; api.saveDraw({queue: {cloud: cloudFields()}}); cloudNote = {ok: true, text: '已生成房间码。把队列地址和房间码发给共用账号的朋友。'}; render(); break; }
      case 'test-cloud': {
        api.saveDraw({queue: {cloud: cloudFields()}});
        cloudNote = {ok: true, text: '正在连接……'}; render();
        const r = await api.testCloudQueue(cloudFields());
        cloudNote = r.ok ? {ok: true, text: `连接正常。队里现在 ${r.length} 张${r.holder ? `，${r.holder} 正在画` : ''}。`} : {ok: false, text: r.message};
        render();
        break;
      }
      case 'cancel-all': if (await ctx.confirm('取消所有排队的图？', '正在画的那一张也会停下。')) api.cancelAllDraws(); break;
      case 'go-key': ctx.open('engines'); ctx.editEngine?.(eng()); break;
      case 'position': characters[index].position = Number(el.dataset.position); delete characters[index].center; render(); break;
      case 'remove-char': characters.splice(index, 1); render(); break;
      case 'add-custom': if (roomForCharacter()) { characters.push({name: '角色', prompt: '', position: -1}); render(); } break;
      case 'add-char': if (roomForCharacter()) pickCharacter(); break;
      // The big picture opens like the album: swipe to the ones drawn before and after (this visit's column), swipe up
      // for the prompt and parameters of each, to compare them.
      case 'zoom': {
        if (!results.length) break;
        const img = el.querySelector('img'), file = id => resultFile(results.find(r => r.photoId === id) || {photoId: id});
        viewer = openAlbum({ctx, host: v.root.closest('.screen') || ctx.doc.body, ids: results.map(r => r.photoId), index: Math.max(0, current), from: img?.getBoundingClientRect() || null,
          load: id => api.getPhoto(id),
          actions: [
            {key: 'fav', icon: 'heart', label: '收藏', labelOn: '已收藏', on: id => hearts.has(id), run: id => heart(id)},
            {key: 'download', icon: 'download', label: '下载', run: async id => { const {source, name} = await file(id); const [copy] = await pictureCopies(ctx, [{blob: source, name}]) || []; if (copy) ctx.notify('已下载 ' + await saveFile(ctx.doc, copy.blob, copy.name)); }},
            ...(canCopyPicture(ctx.win) ? [{key: 'copy', icon: 'copy', label: '复制', run: async id => { try { await copyPicture(ctx.win, file(id).then(f => f.source)); ctx.notify('已复制'); } catch { ctx.notify('这个浏览器不让复制图片', {error: true}); } }}] : []),
            ...(canShareFiles(ctx.win) ? [{key: 'share', icon: 'share', label: '分享', run: async id => { const {source, name} = await file(id); try { await shareFile(ctx.doc, source, name); } catch (error) { ctx.notify(error.message, {error: !/已取消/.test(error.message)}); } }}] : []),
            {key: 'delete', icon: 'trash', label: '删除', danger: true, run: async id => {
              if (!await ctx.confirm('删除这张图？', '相册里的这张也会一起删掉。')) return;
              await api.deletePhoto(id);
              results = results.filter(r => r.photoId !== id);
              ctx.notify('已删除');
              return 'removed';
            }}],
          onClose: () => { const at = results.findIndex(r => r.photoId === viewer?.id); current = at >= 0 ? at : results.length ? Math.min(Math.max(current, 0), results.length - 1) : -1; viewer = null; render(); }});
        break;
      }
      case 'write-prompt':
        if (!idea.trim()) { ctx.notify('先在「想画什么」里说一句'); v.root.querySelector('[data-field=idea]')?.focus(); break; }
        await v.busy(el, async () => {
          el.innerHTML = icon('spin') + '正在写…';
          const r = await api.writePrompt(idea, characters.map(c => c.name).filter(n => n && n !== '角色'));
          prompt = r.prompt;
          const added = addPeople(r.people);
          render();
          ctx.notify('写好了' + (r.budget ? `（约 ${r.tokens} / ${r.budget} token）` : '') + '，可以再改；不满意再点一次' + (added.length ? `。已把${added.join('、')}加进「角色」，外貌会自动带上` : ''));
        });
        break;
      case 'suggest':
        await v.busy(el, async () => {
          el.innerHTML = icon('spin') + '正在读剧情…';
          const r = await api.suggestPrompt();
          prompt = r.prompt;
          const added = addPeople(r.people);
          render();
          ctx.notify('已根据最近的剧情写好提示词' + (r.budget ? `（约 ${r.tokens} / ${r.budget} token）` : '') + '，可以再改' + (added.length ? `。已把${added.join('、')}加进「角色」` : ''));
        });
        break;
      case 'pick-style': pickStyle(); break;
      case 'artist-lab': launchArtistLab(); break;
      case 'count': count = Number(el.dataset.count) || 1; render(); break;
      case 'tools-toggle': toolsOpen = !toolsOpen; render(); break;
      case 'generate': await generate(); break;
    }
  });

  /** The question before pictures that cost: true to go on (paid), false when declined; null when they cost nothing. */
  async function askPaid(q, n = 1) {
    if (q.free !== false) return null;
    if (eng() === 'gpt') { const ask = api.paidPrompt(); return await ctx.confirm(ask.title + (n > 1 ? `（${n} 张）` : ''), ask.text); }
    const notes = (q.vibeAnlas ? `其中 Vibe 约 ${q.vibeAnlas} Anlas（${[q.vibes.encode && `${q.vibes.encode} 个第一次用要编码`, q.vibes.extra && `超过 4 个多了 ${q.vibes.extra} 个`].filter(Boolean).join('，')}）。` : '')
      + (q.referenceAnlas ? `${q.v5 ? '精准参考' : '角色参考'}每张多扣 ${q.referenceAnlas} Anlas。` : '');
    return await ctx.confirm(n > 1 ? `这 ${n} 张图会扣 Anlas` : '这张图会扣 Anlas', `按当前参数和订阅，${n > 1 ? `每张都` : '这次生成'}要消耗 Anlas${subscription ? `（现有 ${subscription.anlas}）` : ''}。${notes}实际扣多少以 NovelAI 结算为准。`);
  }
  /** V5's free allowance: how much is left and how fast it comes back, as NovelAI's own app says it. */
  function usageSheet() {
    const usage = subscription?.usage;
    if (!usage) return;
    const rate = usageRefillPerDay(usage), left = usage.negative ? 0 : usage.percent;
    ctx.dialog('V5 免费额度', `<div class="group pad usage-sheet"><div class="token-bar"><i style="width:${left}%"></i></div>
      <p><b>剩 ${left}%</b>${usage.purchased ? `，另有 +${usage.purchased}% 额外额度` : ''}（约 ${usageImages(left + (usage.purchased || 0))} 张）</p>
      ${usage.over ? '<p class="hint" style="padding:0">超过 100% 时暂停恢复。</p>' : rate ? `<p class="hint" style="padding:0">每天恢复 ${rate}%（约 ${usageImages(rate)} 张）。</p>` : ''}
      <p class="hint" style="padding:0">${left ? '用完后改扣 Anlas。' : '现在画 V5 要扣 Anlas，恢复后又是免费的。'}${help('Opus 订阅在普通尺寸、28 步以内画 V5 时用这份额度，它会自动慢慢恢复。V4.5 及更早的模型不用它。')}</p></div>`);
  }
  /** One picture back from a request: put together with the rest if it was 聚焦重绘, kept with what it was asked with, downloaded if wanted. */
  async function keepPicture(made, {focus, source, request}) {
    // 聚焦重绘: what came back is the enlarged part; it goes back into the whole picture, and that is the one kept.
    let result = made;
    if (focus) {
      // The drawing comes back by its place in the album, not as a picture.
      const part = await api.getPhoto(made.photoId), whole = await composeFocused(ctx.win, focus, part.blob), photo = await api.addPhoto({name: `NovelAI-${made.seed}.png`, blob: whole, info: made.info});
      await api.deletePhoto(made.photoId);
      result = {...made, photoId: photo.id, params: {...made.params, width: focus.width, height: focus.height}};
    }
    result.request = made.actual || {prompt: request.prompt, negative: request.negative, characters: request.characters};
    result.source = source;
    addResults(result);
    if (state().autoDownload) resultFile(result).then(({source: blob, name}) => saveFile(ctx.doc, blob, name)).catch(() => {});
    return result;
  }
  /**
   * n pictures of one request, each its own request waiting in the queue (so each stays in Opus's free tier, unlike
   * NovelAI's own batch). A fixed seed goes seed, seed+1…; each picture joins the column as it is done. The request is
   * kept with the picture, for 变体 and 增强.
   */
  async function drawMany(requestOrList, n = 1, allowPaid = false) {
    busy = true;
    render();
    const list = Array.isArray(requestOrList) ? requestOrList : Array.from({length: n}, () => requestOrList);
    const total = list.length;
    const jobs = list.map((req, i) => {
      const fixed = Number.isInteger(req.params?.seed) && req.params.seed >= 0;
      const {focus, source, comesBack, ...asked} = req;
      return api.generateImage({...asked, preview: true, params: {...req.params, seed: fixed ? (req.params.seed + (Array.isArray(requestOrList) ? 0 : i)) % 4294967295 : -1}, allowPaid,
        label: req.label + (total > 1 ? ` · ${i + 1}/${total}` : '')}).then(async made => {
        await keepPicture(comesBack ? {...made, params: {...made.params, ...comesBack}} : made, {focus, source, request: req});
        if (total > 1 && i < total - 1) render();
      });
    });
    const failed = (await Promise.allSettled(jobs)).find(s => s.status === 'rejected' && !s.reason?.cancelled);
    if (failed) ctx.notify(failed.reason.message);
    if (allowPaid && eng() === 'nai') refreshSubscription(true);
    busy = false;
    render();
  }
  const joinWords = list => list.map(x => (x || '').trim()).filter(Boolean).join(', ');
  let lastRandomStyleId = '';
  function pickStyleForShot(d) {
    if (d.randomStyle === true && (d.styles?.length || 0) >= 2) {
      const avoidId = lastRandomStyleId || style().id || '';
      const picked = pickRandomStyle(d, {avoidId}) || style();
      if (picked?.id) lastRandomStyleId = picked.id;
      return {style: picked, random: true};
    }
    return {style: style(), random: false};
  }
  async function generate() {
    if (busy || submitting) return;
    submitting = true;
    try {
      const d = state(), e = eng(), extra = e !== 'comfy' ? await refs.payload() : {base: null, refs: []};
      // 随机提示词 only exists for NovelAI; it is drawn in place of what is written.
      const words = e === 'nai' && randomText || prompt, people = e === 'nai' && randomChars || characters;
      const fixedSeed = Number.isInteger(seed) && seed >= 0;
      const shots = Array.from({length: count}, (_, i) => {
        const picked = pickStyleForShot(d), s = picked.style;
        const shotSeed = fixedSeed ? (seed + i) % 4294967295 : -1;
        const baseParams = e === 'nai'
          ? (picked.random && s.params ? {...d.params, ...s.params, seed: shotSeed} : {...d.params, seed: shotSeed})
          : {seed: shotSeed};
        return {
          prompt: joinWords([s.artist, s.positive, words]),
          negative: joinWords([s.negative, negative]),
          characters: people.filter(c => c.prompt.trim()).map(({name, ...c}) => ({...c})),
          params: baseParams,
          styleName: s.name,
          name: engineName().replace(/\s+/g, ''),
          label: '绘图 App · ' + (words.trim().slice(0, 24) || s.name),
          source: {prompt: words, negative, characters: structuredClone(people), params: {...baseParams}, styleId: s.id},
          ...(extra.base ? {base: extra.base} : {}), ...(extra.refs.length ? {refs: extra.refs} : {}), ...(extra.focus ? {focus: extra.focus} : {}),
        };
      });
      const quotes = shots.map(req => api.drawQuote(e === 'nai' ? req.params : (req.params.seed >= 0 ? {seed: req.params.seed} : {}), e === 'nai' ? refs.extra() : {}));
      const paidQuote = quotes.find(item => item.free === false) || quotes[0];
      const paid = await askPaid(paidQuote, count);
      if (paid === false) return;
      await drawMany(shots, count, paid === true);
    } finally {
      submitting = false;
    }
  }
  /**
   * 参数网格: every cell one picture in the queue, with the settings of now and the cell's own on top. Without a seed on an
   * axis all share one, so only the parameters differ. The pictures go in the column and the album; at the end they are
   * put together in one sheet with the labels.
   */
  async function drawGrid(plan) {
    if (busy || submitting) return;
    if (plan.error) { ctx.notify(plan.error, {error: true}); return; }
    submitting = true;
    try {
      const s = style(), extra = await refs.payload(), now = state().params, sameSeed = seed >= 0 ? seed : Math.floor(Math.random() * 4294967295);
      const people = randomChars || characters, words = randomText || prompt;
      const asked = plan.cells.map(c => ({...c, params: {...now, seed: sameSeed, ...c.overrides.params}, words: c.overrides.prompt ?? words, unwanted: c.overrides.negative ?? negative}));
      const quotes = asked.map(c => api.drawQuote(c.params, refs.extra())), paid = quotes.filter(q => q.free === false).length;
      if (paid && !await ctx.confirm(`这 ${asked.length} 张里有 ${paid} 张会扣 Anlas`, `按当前参数和订阅算的${subscription ? `（现有 ${subscription.anlas} Anlas）` : ''}，实际扣多少以 NovelAI 结算为准。排队时可以取消还没画的。`)) return;
      if (quotes.some(q => q.clamped)) ctx.notify('免费档守卫开着：超过 28 步或 1024×1024 的格子按守卫的范围画');
      busy = true;
      render();
      const jobs = asked.map((c, i) => {
        const request = {prompt: joinWords([s.artist, s.positive, c.words]), negative: joinWords([s.negative, c.unwanted]), characters: people.filter(x => x.prompt.trim()).map(({name, ...x}) => ({...x}))};
        return api.generateImage({...request, params: c.params, allowPaid: true, name: 'NovelAI', label: `网格 · ${i + 1}/${asked.length}`, ...(extra.base ? {base: extra.base} : {}), ...(extra.refs.length ? {refs: extra.refs} : {})})
          .then(made => { const {seed: cellSeed, uncondScale, ...own} = c.overrides.params; return keepPicture(made, {focus: extra.focus, request, source: {prompt: c.words, negative: c.unwanted, characters: structuredClone(people), params: {...now, ...own}}}); });
      });
      const done = await Promise.allSettled(jobs), failed = done.find(x => x.status === 'rejected' && !x.reason?.cancelled);
      if (failed) ctx.notify(failed.reason.message);
      const drawn = done.filter(x => x.status === 'fulfilled').length;
      if (drawn > 1) {
        try {
          const pictures = await Promise.all(done.map(async x => x.value ? (await api.getPhoto(x.value.photoId))?.blob || null : null));
          const sheet = await composeGrid(ctx.win, {cells: plan.cells.map((c, i) => ({blob: pictures[i], xLabel: c.xLabel, yLabel: c.yLabel})), columns: plan.columns, rows: plan.rows, axisX: plan.axisX, axisY: plan.axisY});
          if (sheet) {
            const info = [['引擎', 'NovelAI'], ['网格', `${plan.columns}×${plan.rows}`], ...(plan.axisX ? [['X 轴', plan.axisX]] : []), ...(plan.axisY ? [['Y 轴', plan.axisY]] : []), ['画于', new Date().toLocaleString('zh-CN', {hour12: false})]];
            const photo = await api.addPhoto({name: `NovelAI-网格-${Date.now()}.jpg`, blob: sheet.blob, info});
            addResults({photoId: photo.id, seed: -1, params: {width: sheet.width, height: sheet.height}, prompt: `参数网格 ${plan.columns}×${plan.rows}`, engine: 'nai', tool: 'grid'});
          }
        } catch (error) { ctx.notify('拼网格图失败：' + error.message, {error: true}); }
      }
      refreshSubscription(true);
    } finally {
      submitting = false;
      if (busy) {
        busy = false;
        render();
      }
    }
  }
  /** What a picture was drawn with, for 变体 and 增强: its own request, else what the app holds now (for a tool's picture). */
  function requestOf(result) {
    if (result?.request) return result.request;
    const s = style();
    return {prompt: [s.artist, s.positive, prompt].map(x => (x || '').trim()).filter(Boolean).join(', '), negative: [s.negative, negative].map(x => (x || '').trim()).filter(Boolean).join(', '),
      characters: characters.filter(c => c.prompt.trim()).map(({name, ...c}) => ({...c}))};
  }
  /** 变体: the shown picture drawn again from itself, as much changed as picked, n times. */
  function variationSheet() {
    const shown = results[current], levels = [['small', '小', .5], ['medium', '中', .7], ['large', '大', .8]];
    let level = 'large', n = Math.max(1, count);
    const d = ctx.dialog('变体', '');
    const draw = () => {
      d.body.innerHTML = `<p class="hint" data-keep-hint>用这张图原来的提示词，以它为底图再画${n > 1 ? ` ${n} 张` : '一张'}：构图和人物大致不变，细节、表情、姿势有变化。</p>
        <div class="field"><span>变化多大</span><div class="segmented" role="group" aria-label="变化多大">${levels.map(([k, l, v]) => `<button type="button" data-level="${k}" aria-pressed="${k === level}">${l}<small>强度 ${v}</small></button>`).join('')}</div></div>
        <div class="field"><span>画几张</span><div class="segmented" role="group" aria-label="画几张">${[1, 2, 3, 4].map(k => `<button type="button" data-n="${k}" aria-pressed="${k === n}">${k} 张</button>`).join('')}</div></div>
        <p class="hint" data-keep-hint>${icon('alert')}Opus 在 1024×1024 和 28 步以内不扣，其余按 NovelAI 结算。</p>
        <div class="actions">${btn('variation-run', icon('layers') + `画 ${n} 张变体`, 'primary')}</div>`;
    };
    draw();
    d.body.addEventListener('click', async e => {
      const pickLevel = e.target.closest('[data-level]')?.dataset.level, pickN = e.target.closest('[data-n]')?.dataset.n;
      if (pickLevel) { level = pickLevel; draw(); return; }
      if (pickN) { n = Number(pickN); draw(); return; }
      if (!e.target.closest('[data-action=variation-run]')) return;
      if (busy || submitting) return;
      submitting = true;
      try {
        const blob = await shownBlob(), strength = levels.find(x => x[0] === level)[2];
        const fitted = await fitBase(ctx.win, blob, (shown?.params?.width || 832) * (shown?.params?.height || 1216));
        d.close();
        await drawMany({...requestOf(shown), params: {...state().params, ...pick(shown?.params), seed: -1}, base: {image: fitted.image, width: fitted.width, height: fitted.height, strength, noise: .1},
          name: 'NovelAI', label: '变体'}, n, true);
      } catch (error) { ctx.notify(error.message, {error: true}); }
      finally { submitting = false; }
    });
  }
  /** 增强: the shown picture made larger, then drawn over lightly with its own prompt (NovelAI's Enhance). */
  async function enhanceSheet() {
    const shown = results[current], blob = await shownBlob(), picture = await pictureData(ctx.win, blob), plain = enhanceSizes(picture.width, picture.height);
    // 最大 (V5): the picture goes as it is, and NovelAI's own model doubles it.
    let most = null;
    if (naiFeatures(shown?.params?.model || state().params.model).maxEnhance) { try { most = maxEnhanceSize(picture.width, picture.height); } catch { /* too long and thin: only the plain sizes */ } }
    const sizes = [...plain, ...(most ? [['max', most.width, most.height]] : [])];
    if (!sizes.length) { ctx.notify('这张图已经超过增强能处理的大小，无法再放大（普通增强最多约 2048×1536）', {error: true}); return; }
    let size = plain[0] || sizes[0], magnitude = 3, strength = MAGNITUDES[2][0], noise = MAGNITUDES[2][1], apart = false;
    const d = ctx.dialog('增强', '');
    const draw = () => {
      d.body.innerHTML = `<p class="hint" data-keep-hint>先放大，再用它原来的提示词轻轻重画一遍，补细节、修糊的地方。原图 ${picture.width}×${picture.height}。</p>
        <div class="field"><span>放大到</span><div class="segmented" role="group" aria-label="放大到">${sizes.map(([k, w, h]) => `<button type="button" data-size="${k}" aria-pressed="${k === size[0]}">${k === 'max' ? '最大' : `×${k}`}<small>${w}×${h}</small></button>`).join('')}</div></div>
        ${apart ? `<div class="field"><div class="meter-label"><span>强度</span><output>${strength.toFixed(2)}</output></div><input class="slider" type="range" data-enhance="strength" min="0.01" max="0.99" step="0.01" value="${strength}" aria-label="强度"></div>
        <div class="field"><div class="meter-label"><span>噪声</span><output>${noise.toFixed(2)}</output></div><input class="slider" type="range" data-enhance="noise" min="0" max="0.99" step="0.01" value="${noise}" aria-label="噪声"></div>`
        : `<div class="field"><div class="meter-label"><span>幅度${help('1 只补一点细节，3 是官网的默认，5 可能连脸都变了。对应官网的强度和噪声；想自己定就点「分开调」。')}</span><output>${magnitude}</output></div><input class="slider" type="range" data-enhance="magnitude" min="1" max="5" step="1" value="${magnitude}" aria-label="幅度"></div>`}
        ${btn('enhance-apart', apart ? '用幅度' : '分开调强度和噪声', 'text-button')}
        <p class="hint" data-keep-hint>${icon('alert')}放大后超过 1024×1024 就不在 Opus 免费档里，实际扣多少以 NovelAI 结算为准。结果另存一张，原图还在。</p>
        <div class="actions">${btn('enhance-run', icon('wand') + '增强', 'primary')}</div>`;
    };
    draw();
    d.body.addEventListener('input', e => {
      const key = e.target.dataset.enhance, value = Number(e.target.value);
      if (!key) return;
      if (key === 'magnitude') { magnitude = value; [strength, noise] = MAGNITUDES[value - 1]; e.target.previousElementSibling.querySelector('output').textContent = value; return; }
      if (key === 'strength') strength = value; else noise = value;
      e.target.previousElementSibling.querySelector('output').textContent = value.toFixed(2);
    });
    d.body.addEventListener('click', async e => {
      const k = e.target.closest('[data-size]')?.dataset.size;
      if (k) { size = sizes.find(s => String(s[0]) === k); draw(); return; }
      if (e.target.closest('[data-action=enhance-apart]')) { apart = !apart; if (!apart) [strength, noise] = MAGNITUDES[magnitude - 1]; draw(); return; }
      if (!e.target.closest('[data-action=enhance-run]')) return;
      if (busy || submitting) return;
      submitting = true;
      try {
        const [k, width, height] = size, base = k === 'max' ? {image: picture.image, width: picture.width, height: picture.height, upscaled: true} : {...await scaledPicture(ctx.win, blob, width, height), width, height};
        d.close();
        await drawMany({...requestOf(shown), params: {...state().params, ...pick(shown?.params), steps: 28, seed: -1}, base: {image: base.image, width: base.width, height: base.height, strength, noise, enhance: true, ...(base.upscaled ? {upscaled: true} : {})},
          name: 'NovelAI', label: k === 'max' ? '增强 · 最大' : `增强 ×${k}`, ...(k === 'max' ? {comesBack: {width, height}} : {})}, 1, true);
      } catch (error) { ctx.notify(error.message, {error: true}); }
      finally { submitting = false; }
    });
  }
  /** The parameters of a picture worth carrying to 变体 / 增强 (its model and how it was sampled; not its size or seed). */
  const pick = (p = {}) => Object.fromEntries(['model', 'steps', 'scale', 'sampler', 'schedule', 'cfgRescale', 'variety', 'effort', 'mode', 'quality', 'ucPreset', 'smea', 'decrisper'].filter(k => p[k] !== undefined).map(k => [k, p[k]]));

  // ---------- NovelAI's tools on the shown picture ----------
  /** [action, icon, name, what it does, costs Anlas] */
  const PICTURE_TOOLS = [['tool-base', 'image', '当底图', '图生图 · 局部重绘', false], ['tool-ref', 'person', '当参考', '', false], ['tool-vibe', 'layers', '当 Vibe', '学它的画风', false], ['tool-variation', 'layers', '变体', '照着再画几张', false],
    ['tool-enhance', 'star', '增强', '放大后补细节', true], ['tool-upscale', 'expand', '放大', '2 倍', true], ['tool-director', 'wand', '导演工具', '去背景 · 线稿 · 像素对齐…', false],
    ['tool-settings', 'edit', '用它的设置', '提示词和参数', false], ['tool-seed', 'dice', '用它的种子', '接着微调', false], ['tool-cover', 'image', '当效果图', '放到它的画风上', false]];
  /** One line under the picture; opened, a grid of what can be done with it. */
  const toolsHTML = keyed => `<div class="pic-tools${toolsOpen ? ' open' : ''}"><button type="button" class="pic-tools-toggle" data-action="tools-toggle" aria-expanded="${toolsOpen}">${icon('wand')}<span><b>用这张图继续</b><small>${toolsOpen ? '收起' : '底图 · 参考 · Vibe · 变体 · 增强 · 放大 · 导演工具 · 设置'}</small></span>${icon('down')}</button>`
    + (toolsOpen ? `<div class="pic-tools-grid" role="group" aria-label="用这张图">${PICTURE_TOOLS.map(([action, glyph, name, what, paid]) => `<button type="button" class="pic-tool" data-action="${action}"${(paid && busy) || (!keyed && (paid || action === 'tool-variation' || action === 'tool-vibe')) ? ' disabled' : ''}><span class="pic-tool-ico">${icon(glyph)}</span><b>${name}</b><small>${what || referenceTitle(state().params.model)}</small>${paid ? '<em>扣 Anlas</em>' : ''}</button>`).join('')}</div>` : '') + '</div>';
  const shownBlob = async () => { const r = results[current]; const photo = r && await api.getPhoto(r.photoId); if (!photo?.blob) throw Error('这张图已经不在相册里了'); return photo.blob; };
  /** A tool's picture joins the column like a drawing. */
  async function runTool(input) {
    busy = true; render();
    try {
      const {more = [], ...result} = await api.naiTool({...input, name: 'NovelAI'});
      // 去背景 answers with several versions: all of them join the column, to pick from.
      addResults(result, ...more);
      refreshSubscription(true);
    } catch (error) { if (!error.cancelled) ctx.notify(error.message, {error: true}); }
    busy = false; render();
  }
  async function tools(el) {
    try {
      switch (el.dataset.action) {
        case 'tool-base': await refs.useAsBase(await shownBlob()); tab = 'refs'; render(); ctx.notify('已放进「参考图」当底图'); return true;
        case 'tool-ref': await refs.useAsRef(await shownBlob()); tab = 'refs'; render(); ctx.notify('已放进「参考图」当' + referenceTitle(state().params.model)); return true;
        case 'tool-vibe': await pictureAsVibe(await shownBlob(), `画的图-${results[current]?.seed >= 0 ? results[current].seed : Date.now()}.png`); return true;
        case 'tool-upscale': {
          const picture = await pictureData(ctx.win, await shownBlob()), k = upscaleBy(picture.width, picture.height);
          if (!k) { ctx.notify(`这张图已经很大了，放大后会超过 ${UPSCALE_MAX} 像素`); return true; }
          if (!await ctx.confirm(`放大到 ${picture.width * k}×${picture.height * k}？`, `用 NovelAI 放大 ${k} 倍（只放大，不改画面），可能扣 Anlas${subscription ? `（现有 ${subscription.anlas}）` : ''}，实际扣多少以 NovelAI 结算为准。放大后的图另存一张，原图还在。`)) return true;
          await runTool({tool: 'upscale', ...picture});
          return true;
        }
        case 'tool-director': directorSheet(); return true;
        case 'tool-cover': {
          // On the 画风 it was drawn with, whichever is in use now.
          const made = results[current]?.source?.styleId, target = state().styles.find(s => s.id === made) || style();
          const blob = await shownBlob();
          if (target.cover && !await ctx.confirm('替换画风效果图？', `这张图会取代「${target.name}」目前的效果图。`)) return true;
          if (v.disposed) return true;
          await api.setStyleCover(target.id, blob); render(); ctx.notify(`已放到「${target.name}」的效果图`);
          return true;
        }
        case 'tool-seed': { const r = results[current]; if (!(r?.seed >= 0)) { ctx.notify('这张图没有种子'); return true; } seed = r.seed; tab = 'params'; render(); ctx.notify(`种子换成 ${r.seed}`); return true; }
        case 'tool-settings': {
          const r = results[current];
          if (!r?.source) { ctx.notify('这张图没有记下设置（工具做出来的图和读入的图没有）'); return true; }
          const locks = state().locks;
          if (!locks.includes('prompt')) prompt = r.source.prompt;
          if (!locks.includes('negative')) negative = r.source.negative;
          if (!locks.includes('characters')) characters = keepPlaces(structuredClone(r.source.characters), locks);
          api.saveDraw({params: unlockedParams(r.source.params, locks)}); tab = 'prompt'; render(); ctx.notify(locks.length ? '换成这张的设置了，锁住的没动，种子也没动' : '提示词和参数都换成这张的了，种子没动');
          return true;
        }
        case 'tool-variation': variationSheet(); return true;
        case 'tool-enhance': await enhanceSheet(); return true;
      }
    } catch (error) { ctx.notify(error.message, {error: true}); return true; }
    return false;
  }
  /** 导演工具: pick a tool (and, for 上色 / 换表情, words, a mood and how much to clean up), then run it on the shown picture. */
  function directorSheet() {
    let tool = api.drawReady() ? 'bg-removal' : 'pixel-snap';
    const d = ctx.dialog('导演工具', '');
    const draw = () => {
      const words = DIRECTOR_WORDS.includes(tool);
      d.body.innerHTML = `<div class="director-tools" role="group" aria-label="选一个工具">${Object.entries({...DIRECTOR_TOOLS, 'pixel-snap': '像素对齐'}).map(([k, l]) => `<button type="button" data-tool="${k}" aria-pressed="${k === tool}"${k !== 'pixel-snap' && !api.drawReady() ? ' disabled' : ''}>${l}</button>`).join('')}</div>
        ${tool === 'pixel-snap' ? `<p class="hint" data-keep-hint>把放大过的像素画还原到像素格，可以先预览。这个工具在本机运行。</p><div class="actions">${btn('director-run', icon('sliders') + '预览像素对齐', 'primary')}</div>` : `
        <p class="hint">${{'bg-removal': '把人物留下，背景变透明。会给好几个版本，都放进右边的小图，挑一张。', lineart: '变成干净的线稿。', sketch: '变成铅笔素描。', colorize: '给线稿或黑白图上色，可以写想要的颜色。', emotion: '换一个表情，其余尽量不动。正脸、平静表情的图效果最好。', declutter: '去掉画面里的文字、水印和杂物。', 'declutter-keep-bubbles': '去掉杂物和文字，留下对话气泡。'}[tool]}</p>
        ${tool === 'emotion' ? `<div class="field"><span>换成</span><div class="emotion-chips">${EMOTIONS.map(([k, l]) => `<button type="button" data-mood="${k}" aria-pressed="${k === (d.mood || 'happy')}">${l}</button>`).join('')}</div></div>` : ''}
        ${words ? `<div class="field"><span>${tool === 'colorize' ? '想要的颜色（可以不写）' : '补充说明（可以不写）'}</span><input data-director="prompt" value="${esc(d.words || '')}" placeholder="${tool === 'colorize' ? '例如：silver hair, blue eyes, red dress' : '例如：blushing, looking away'}"></div>
          <div class="field"><div class="meter-label"><span>${tool === 'emotion' ? '减弱程度' : '去瑕疵'}${help(tool === 'emotion' ? '0 是表情最明显，越大越轻微。' : '越大噪点和过冲的颜色越少，给已经有颜色的图上色时有用。')}</span><output>${d.defry || 0}</output></div><input class="slider" type="range" data-director="defry" min="0" max="5" step="1" value="${d.defry || 0}" aria-label="${tool === 'emotion' ? '减弱程度' : '去瑕疵'}"></div>` : ''}
        <p class="hint" data-keep-hint>${icon('alert')}导演工具会扣 Anlas，实际扣多少以 NovelAI 结算为准。结果另存一张，原图还在。</p>
        <div class="actions">${btn('director-run', icon('wand') + DIRECTOR_TOOLS[tool], 'primary', busy ? 'disabled' : '')}</div>`}`;
    };
    d.mood = 'happy'; d.words = ''; d.defry = 0;
    draw();
    d.body.addEventListener('input', e => { const k = e.target.dataset.director; if (k === 'prompt') d.words = e.target.value; if (k === 'defry') { d.defry = Number(e.target.value); e.target.previousElementSibling.querySelector('output').textContent = e.target.value; } });
    d.body.addEventListener('click', async e => {
      const t = e.target.closest('[data-tool]')?.dataset.tool, mood = e.target.closest('[data-mood]')?.dataset.mood;
      if (t) { tool = t; draw(); return; }
      if (mood) { d.mood = mood; draw(); return; }
      if (!e.target.closest('[data-action=director-run]')) return;
      try {
        const blob = await shownBlob();
        d.close();
        if (tool === 'pixel-snap') {
          await pixelSheet(ctx, blob, async (picture, width, height) => {
            const photo = await api.addPhoto({name: '像素对齐.png', blob: picture, info: [['工具', '像素对齐'], ['尺寸', `${width}×${height}`]]});
            addResults({photoId: photo.id, seed: -1, params: {width, height}, prompt: '像素对齐', engine: 'nai', tool});
            render();
            ctx.notify('已存到相册');
          });
        } else await runTool({tool, ...await pictureData(ctx.win, blob), prompt: d.words, mood: d.mood, defry: d.defry});
      } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }
  /** Characters coming in keep the places of the ones there, when those are locked. */
  function keepPlaces(next, locks = state().locks) {
    if (!locks.includes('positions')) return next;
    return next.map((c, i) => { const old = characters[i]; if (!old) return c; const {center, ...rest} = c; return {...rest, position: old.position, ...(old.center ? {center: old.center} : {})}; });
  }
  /** A picture as a new vibe: what it costs comes at its first use. */
  async function pictureAsVibe(blob, name) {
    const r = await api.importVibes([new ctx.win.File([blob], name, {type: blob.type || 'image/png'})]);
    if (r.errors.length) { ctx.notify(r.errors[0].message, {error: true}); return; }
    tab = 'vibe'; render();
    ctx.notify(r.updated && !r.added ? '这张图已经是 Vibe 了，在下面找它' : '已存成 Vibe，点开它能调强度和提取信息量');
  }
  /** 读图: what a picture holds; the sheet says what to take from it, or what else to do with it. */
  async function readPicture(file) {
    const buffer = await file.arrayBuffer();
    const found = await readNovelAI(buffer), carried = await embeddedVibeFile(buffer).catch(() => null);
    pictureSheet({ctx, file, found, carried: !!carried, locks: state().locks,
      take: choice => takePicture(file, found, choice),
      use: async kind => {
        if (kind === 'base') { await refs.useAsBase(file); tab = 'refs'; render(); ctx.notify('已放进「参考图」当底图'); }
        else if (kind === 'ref') { await refs.useAsRef(file); tab = 'refs'; render(); ctx.notify('已放进「参考图」当' + referenceTitle(state().params.model)); }
        else await pictureAsVibe(file, file.name || 'Vibe.png');
      }});
  }
  /** 读进来: what was chosen from a NovelAI PNG put back into the app. */
  async function takePicture(file, found, choice) {
    const locks = state().locks, words = choice.actual && found.actual ? found.actual : found, tidy = text => choice.clean ? cleanBrackets(text) : text;
    if (choice.prompt && !locks.includes('prompt')) prompt = tidy(words.prompt);
    if (choice.negative && !locks.includes('negative')) negative = tidy(words.negative);
    if (choice.characters && !locks.includes('characters') && words.characters.length) {
      const incoming = words.characters.map((c, i) => ({name: '角色 ' + (i + 1), prompt: tidy(c.prompt), negative: tidy(c.negative), position: found.characters[i]?.position ?? -1, ...(found.characters[i]?.center ? {center: found.characters[i].center} : {})}));
      characters = choice.addCharacters ? [...characters, ...incoming] : keepPlaces(incoming, locks);
    }
    const {seed: read, ...allParams} = found.params, params = choice.settings ? unlockedParams(allParams, locks) : {};
    if (choice.seed && Number.isInteger(read) && !locks.includes('seed')) seed = read;
    if (Object.keys(params).length) { try { api.saveDraw({params}); } catch (error) { ctx.notify(error.message, {error: true}); } }
    if (choice.vibes && !locks.includes('vibes') && found.vibes?.length) await api.importPictureVibes(found.vibes, {model: found.model || state().params.model, name: '读入的 Vibe', append: choice.addVibes});
    randomText = ''; randomChars = null;
    // The picture itself joins the column (and the album) with what it was drawn with: swipe up on it to read it, and
    // its tools (变体, 增强…) draw from its own prompt.
    const chars = found.characters.map(c => ({prompt: c.prompt, position: c.position}));
    const info = [['来源', '读入的 NovelAI 图'], ['模型', allParams.model], ['步数', allParams.steps], ['CFG', allParams.scale], ['采样器', allParams.sampler],
      ['种子', Number.isInteger(read) ? read : ''], ['提示词', found.prompt], ['负面', found.negative], ['角色', chars.map(c => c.prompt).join(' | ')]].filter(([, v]) => v !== undefined && v !== null && String(v).trim());
    try {
      const photo = await api.addPhoto({name: file.name || 'NovelAI.png', blob: file, info});
      addResults({photoId: photo.id, seed: Number.isInteger(read) ? read : -1, params: {...state().params, ...allParams}, prompt: found.prompt, engine: 'nai', request: {prompt: found.prompt, negative: found.negative, characters: chars}});
    } catch (error) { ctx.notify(error.message, {error: true}); }
    tab = 'prompt';
    render();
    ctx.notify('读进来了。画风的画师串和固定串还会接在前面，不想要可以先换个空画风');
  }

  /** As many people as the model can tell apart. */
  function roomForCharacter() {
    const most = eng() === 'nai' ? naiFeatures(state().params.model).characters : 0;
    if (most && characters.length >= most) { ctx.notify(`这个模型一张图最多 ${most} 个角色`); return false; }
    return true;
  }
  /** The registered people a written prompt names, added to 角色 with their looks (once). Returns who was added. */
  function addPeople(names = []) {
    const routes = api.rolesHere?.() || api.getState().routes, added = [];
    for (const name of names) {
      const r = routes.find(x => x.name === name);
      if (!r || characters.some(c => c.name === r.name)) continue;
      characters.push({name: r.name, prompt: r.appearance || '', ...(r.negative ? {negative: r.negative} : {}), position: -1});
      added.push(r.name);
    }
    return added;
  }
  function pickCharacter() {
    // The card in the tavern now first: with dozens of roles from other cards the ones wanted are otherwise far down.
    const st = api.getState();
    const space = api.phoneSpace?.() || {};
    const here = r => !!space.key && ((space.members || []).includes(r.name) || !!r.cards?.includes(space.key));
    const all = st.routes || [];
    const roleGroups = Array.isArray(st.roleGroups) ? st.roleGroups : [];
    const groupById = new Map(roleGroups.map(g => [g.id, g]));
    const routes = [...all.filter(here), ...all.filter(r => !here(r))];
    const routeById = new Map(routes.map(r => [r.id, r]));
    const hereCount = routes.filter(here).length;
    const ungroupedCount = routes.filter(r => !r.group || !groupById.has(r.group)).length;
    const most = eng() === 'nai' ? naiFeatures(state().params.model).characters : 0;
    const remaining = most ? Math.max(0, most - characters.length) : Infinity;
    const onCanvasNames = new Set(characters.map(c => c.name));

    const groupChips = [];
    if (roleGroups.length > 0 || (hereCount > 0 && hereCount < routes.length)) {
      groupChips.push({id: 'all', label: '全部', count: routes.length});
      if (hereCount > 0 && hereCount < routes.length) {
        groupChips.push({id: '__here__', label: '当前卡', count: hereCount});
      }
      const orderedGroups = [...roleGroups].sort((a, b) => Number(!!space.key && b.card === space.key) - Number(!!space.key && a.card === space.key));
      for (const g of orderedGroups) {
        const count = routes.filter(r => r.group === g.id).length;
        if (count > 0) groupChips.push({id: g.id, label: g.name, count});
      }
      if (roleGroups.length > 0 && ungroupedCount > 0) {
        groupChips.push({id: '__none__', label: '未分组', count: ungroupedCount});
      }
    }

    let activeGroup = groupChips.some(c => c.id === lastCharGroup) ? lastCharGroup : 'all';
    let word = '';
    let multi = false;
    const pickedIds = [];
    const pickedSet = new Set();
    const pickedLooks = new Map();
    const PICK_SWIPE = 56;
    const rubber = (over, room = 110) => room * (1 - Math.exp(-over / room));
    const clampNum = (v, a, b) => Math.max(a, Math.min(b, v));
    const reducedMotion = () => !!ctx.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const isMouseDevice = () => !!ctx.win.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
    const buzz = () => { try { ctx.win.navigator?.vibrate?.(8); } catch { /* ignore */ } };
    let swipe = null, suppressRoleId = '', suppressAt = 0;

    const matchGroup = (r, gid) => {
      if (gid === 'all') return true;
      if (gid === '__here__') return here(r);
      if (gid === '__none__') return !r.group || !groupById.has(r.group);
      return r.group === gid;
    };
    const matchWord = (r, q) => {
      if (!q) return true;
      const hay = [r.name, ...(r.aliases || []), r.appearance || '', groupById.get(r.group)?.name || ''].join(' ').toLowerCase();
      return hay.includes(q);
    };
    const currentShown = () => {
      const q = word.trim().toLowerCase();
      return routes.filter(r => matchGroup(r, activeGroup) && matchWord(r, q));
    };
    const chosenLookOf = r => {
      if (pickedLooks.has(r.id)) return pickedLooks.get(r.id);
      if (Array.isArray(r.appearances) && r.appearances.length > 1) {
        return r.appearances.find(p => p.id === r.activeAppearance) || r.appearances[0] || null;
      }
      return null;
    };
    const groupCandidates = shown => shown.filter(r => !onCanvasNames.has(r.name));
    const multiBarHTML = shown => {
      if (!multi) return '';
      const cands = groupCandidates(shown);
      const allSelected = cands.length > 0 && cands.every(r => pickedSet.has(r.id));
      const hintText = Number.isFinite(remaining)
        ? `点击勾选，最多再添 ${remaining} 位`
        : '点击勾选，切分组也会保留已选';
      return `<div class="draw-pick-multi-bar"><span class="draw-pick-multi-hint">${esc(hintText)}</span><div class="draw-pick-multi-acts">${shown.length ? `<button type="button" class="text-button draw-pick-group-all" data-pick-group-all>${allSelected ? '取消本组' : '全选本组'}</button>` : ''}${pickedSet.size ? '<button type="button" class="text-button draw-pick-clear" data-pick-clear>清空</button>' : ''}<button type="button" class="text-button draw-pick-exit" data-pick-exit>退出</button></div></div>`;
    };
    const rowsHTML = () => {
      const q = word.trim().toLowerCase();
      const shown = currentShown();
      if (!shown.length) {
        const otherHits = activeGroup !== 'all' && q ? routes.filter(r => !matchGroup(r, activeGroup) && matchWord(r, q)).length : 0;
        return `${multiBarHTML(shown)}<p class="hint draw-pick-empty">${otherHits ? `当前分组没有匹配角色（其他分组有 ${otherHits} 位）` : '这个分组里还没有匹配的角色'}${otherHits ? ' <button type="button" class="text-button" data-pick-reset-group>看全部分组</button>' : ''}</p>`;
      }
      return `${multiBarHTML(shown)}<div class="group draw-pick-group">${shown.map(r => {
        const gName = activeGroup === 'all' ? (groupById.get(r.group)?.name || '') : '';
        const showGroup = Boolean(gName && gName.trim().toLowerCase() !== String(r.name || '').trim().toLowerCase());
        const hasLooks = Array.isArray(r.appearances) && r.appearances.length > 1;
        const activeLook = multi && hasLooks ? chosenLookOf(r) : null;
        const lookText = (activeLook ? activeLook.appearance : r.appearance)?.trim() || '';
        const onCanvas = onCanvasNames.has(r.name);
        const checked = multi && pickedSet.has(r.id);
        const stateBadge = onCanvas ? '<span class="draw-pick-state">已在画布</span>' : '';
        const headTags = `${showGroup ? `<span class="draw-pick-tag">${esc(gName)}</span>` : ''}${!multi && hasLooks ? `<span class="draw-pick-tag is-look">${r.appearances.length} 套外貌</span>` : ''}${stateBadge}`;
        const bodyHTML = `${avatar(r.name, r.voice ? r.engine : 'none', 36, r.ownKey || r.name)}<span class="draw-pick-body"><span class="draw-pick-head"><strong>${esc(r.name)}</strong>${headTags}</span><span class="draw-pick-look${lookText ? '' : ' is-empty'}">${esc(lookText || '还没有填写外貌 tag')}</span></span>`;
        if (!multi) {
          return `<div class="draw-pick-swipe" data-pick-swipe="${esc(r.id)}"><span class="draw-pick-swipe-check" aria-hidden="true">${icon('check')}</span><button type="button" class="list-row draw-pick-row draw-pick-slide" data-pick="${esc(r.id)}">${bodyHTML}${icon('add')}</button></div>`;
        }
        const checkBox = `<span class="draw-pick-check${checked ? ' is-on' : ''}" aria-hidden="true">${checked ? icon('check') : ''}</span>`;
        if (hasLooks) {
          const lookLabel = activeLook?.name || `${r.appearances.length} 套外貌`;
          return `<div class="draw-pick-swipe${checked ? ' is-picked' : ''}" data-pick-swipe="${esc(r.id)}"><span class="draw-pick-swipe-check" aria-hidden="true">${icon('check')}</span><div class="list-row draw-pick-row draw-pick-slide is-multi has-looks${checked ? ' is-picked' : ''}"><button type="button" class="draw-pick-main" data-pick="${esc(r.id)}" aria-pressed="${checked}">${checkBox}${bodyHTML}</button><button type="button" class="draw-pick-look-btn" data-pick-role-look="${esc(r.id)}" aria-label="切换「${esc(r.name)}」的外貌"><span>${esc(lookLabel)}</span>${icon('down')}</button></div></div>`;
        }
        return `<div class="draw-pick-swipe${checked ? ' is-picked' : ''}" data-pick-swipe="${esc(r.id)}"><span class="draw-pick-swipe-check" aria-hidden="true">${icon('check')}</span><button type="button" class="list-row draw-pick-row draw-pick-slide is-multi${checked ? ' is-picked' : ''}" data-pick="${esc(r.id)}" aria-pressed="${checked}">${checkBox}${bodyHTML}</button></div>`;
      }).join('')}</div>${!multi && routes.length > 1 ? `<p class="hint draw-pick-tip">${isMouseDevice() ? '点一下直接添加，右滑或按住 Ctrl 点击可多选' : '点一下直接添加，右滑可多选'}</p>` : ''}`;
    };

    const groupBarHTML = groupChips.length > 1
      ? `<div class="draw-char-groups" role="tablist" aria-label="按分组筛选角色" data-hscroll>${groupChips.map(c =>
          `<button type="button" class="draw-char-group-chip" role="tab" data-pick-group="${esc(c.id)}" aria-selected="${activeGroup === c.id}" aria-pressed="${activeGroup === c.id}"><span>${esc(c.label)}</span><small>${c.count}</small></button>`).join('')}</div>`
      : '';

    const d = ctx.dialog('从角色里添加', routes.length
      ? `${routes.length > 6 ? '<div class="field draw-pick-search"><input class="search" type="search" data-pick-search placeholder="搜索名字、别名或外貌" aria-label="搜索角色"></div>' : ''}${groupBarHTML}<div data-pick-list>${rowsHTML()}</div>`
      : '<p class="hint">还没有角色。可以先在角色 App 里新增，并填写外貌 tag。</p>');

    const sheetEl = d.overlay.querySelector('.sheet');
    const footerEl = ctx.doc.createElement('div');
    footerEl.className = 'draw-pick-footer';
    footerEl.hidden = true;
    footerEl.innerHTML = `<span class="draw-pick-footer-meta" data-pick-meta></span><button type="button" class="primary draw-pick-confirm" data-pick-confirm disabled>添加已选</button>`;
    if (sheetEl) sheetEl.append(footerEl);

    const swipeAc = new ctx.win.AbortController();
    const {signal: swipeSignal} = swipeAc;
    const settleSwipe = shell => {
      if (!shell) return;
      const slide = shell.querySelector('.draw-pick-slide');
      shell.classList.remove('is-swiping');
      shell.style.setProperty('--sw-r', '0');
      if (slide) {
        slide.style.transition = reducedMotion() ? 'none' : '';
        slide.style.transform = '';
      }
    };
    const clearSwipe = () => {
      if (!swipe) return;
      const s = swipe;
      swipe = null;
      try { if (s.slide?.hasPointerCapture?.(s.pid)) s.slide.releasePointerCapture(s.pid); } catch { /* ignore */ }
      settleSwipe(s.shell);
    };
    d.onClose(() => {
      clearSwipe();
      swipeAc.abort();
      suppressRoleId = '';
      suppressAt = 0;
    });

    const syncChrome = () => {
      footerEl.hidden = !multi;
      if (multi) {
        const meta = footerEl.querySelector('[data-pick-meta]');
        const confirmBtn = footerEl.querySelector('[data-pick-confirm]');
        const n = pickedIds.length;
        if (meta) {
          meta.innerHTML = Number.isFinite(remaining)
            ? `已选 <strong>${n}</strong> / ${remaining} 位`
            : `已选 <strong>${n}</strong> 位`;
        }
        if (confirmBtn) {
          confirmBtn.disabled = !n;
          confirmBtn.textContent = n ? `添加已选 (${n})` : '添加已选';
        }
      }
    };

    const paintList = ({preserveScroll = false} = {}) => {
      const prevTop = preserveScroll ? d.body.scrollTop : 0;
      const box = d.body.querySelector('[data-pick-list]');
      if (box) box.innerHTML = rowsHTML();
      for (const chip of d.body.querySelectorAll('[data-pick-group]')) {
        const on = chip.dataset.pickGroup === activeGroup;
        chip.setAttribute('aria-pressed', String(on));
        chip.setAttribute('aria-selected', String(on));
      }
      syncChrome();
      if (preserveScroll) d.body.scrollTop = prevTop;
    };

    const setPicked = (id, on) => {
      if (on) {
        if (pickedSet.has(id)) return 'already';
        if (pickedIds.length >= remaining) return 'full';
        pickedSet.add(id);
        pickedIds.push(id);
        return 'added';
      }
      if (!pickedSet.has(id)) return 'none';
      pickedSet.delete(id);
      const idx = pickedIds.indexOf(id);
      if (idx >= 0) pickedIds.splice(idx, 1);
      return 'removed';
    };

    const enterMultiWith = id => {
      multi = true;
      if (id) {
        const res = setPicked(id, true);
        if (res === 'full') ctx.notify(`这个模型还能再添加 ${remaining} 个角色`);
      }
      paintList({preserveScroll: true});
    };

    const pushRole = (r, look = null) => {
      const appearance = look ? (look.appearance || '') : (r.appearance || '');
      const neg = look ? (look.negative || '') : (r.negative || '');
      characters.push({name: r.name, prompt: appearance, ...(neg ? {negative: neg} : {}), position: -1});
    };

    const addPicked = (r, look = null) => {
      pushRole(r, look);
      d.close();
      render();
    };

    const openLookSub = (r, onChoose) => {
      const activeId = (pickedLooks.get(r.id)?.id) || r.activeAppearance;
      const sub = ctx.dialog(`选「${r.name}」的外貌`, `<div class="group draw-pick-group">${r.appearances.map(p => {
        const lookText = p.appearance?.trim() || '';
        return `<button type="button" class="list-row draw-pick-row" data-pick-look="${esc(p.id)}"><span class="draw-pick-body"><span class="draw-pick-head"><strong>${esc(p.name)}</strong>${activeId === p.id ? '<span class="draw-pick-tag">当前</span>' : ''}</span><span class="draw-pick-look mono${lookText ? '' : ' is-empty'}">${esc(lookText || '空白外貌')}</span></span>${icon('add')}</button>`;
      }).join('')}</div>`, {over: true});
      sub.body.addEventListener('click', ev => {
        const item = ev.target.closest('[data-pick-look]');
        if (!item) return;
        const look = r.appearances.find(p => p.id === item.dataset.pickLook);
        sub.close();
        onChoose(look);
      });
    };

    const exitMulti = () => {
      multi = false;
      pickedIds.length = 0;
      pickedSet.clear();
      pickedLooks.clear();
      paintList({preserveScroll: true});
    };

    footerEl.addEventListener('click', e => {
      const btnConfirm = e.target.closest('[data-pick-confirm]');
      if (!btnConfirm || btnConfirm.disabled || !pickedIds.length) return;
      let added = 0;
      for (const id of pickedIds) {
        const r = routeById.get(id);
        if (!r) continue;
        pushRole(r, pickedLooks.get(r.id) || null);
        added++;
      }
      d.close();
      render();
      if (added) ctx.notify(`已添加 ${added} 位角色`);
    });

    d.body.addEventListener('pointerdown', e => {
      if (routes.length <= 1 || swipe || (e.button !== undefined && e.button !== 0)) return;
      if (e.target.closest('[data-pick-role-look], input, button[data-pick-group], button[data-pick-group-all], button[data-pick-clear], button[data-pick-exit]')) return;
      const shell = e.target.closest('[data-pick-swipe]');
      const slide = shell?.querySelector('.draw-pick-slide');
      if (!shell || !slide) return;
      const now = e.timeStamp || Date.now();
      swipe = {
        pid: e.pointerId,
        roleId: shell.dataset.pickSwipe,
        shell,
        slide,
        x: e.clientX || 0,
        y: e.clientY || 0,
        mode: '',
        x2: 0,
        vx: 0,
        last: {x: e.clientX || 0, t: now},
        crossed: false,
      };
    }, {signal: swipeSignal});
    d.body.addEventListener('pointermove', e => {
      const s = swipe;
      if (!s || (e.pointerId !== undefined && s.pid !== undefined && e.pointerId !== s.pid)) return;
      const cx = e.clientX || 0, cy = e.clientY || 0;
      const dx = cx - s.x, dy = cy - s.y;
      if (!s.mode) {
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          if (dx <= 0) { swipe = null; return; }
          s.mode = 'swipe';
          s.shell.classList.add('is-swiping');
          s.slide.style.transition = 'none';
          try { s.slide.setPointerCapture?.(s.pid); } catch { /* ignore */ }
        } else if (Math.abs(dy) > 8) {
          swipe = null;
          return;
        } else {
          return;
        }
      }
      const x = dx > 0 ? rubber(dx, 110) : 0;
      s.x2 = x;
      s.slide.style.transform = x ? `translateX(${x}px)` : '';
      s.shell.style.setProperty('--sw-r', String(clampNum(x / PICK_SWIPE, 0, 1)));
      const past = x >= PICK_SWIPE;
      if (past !== s.crossed) { s.crossed = past; if (past) buzz(); }
      const t = e.timeStamp || Date.now();
      if (t > s.last.t) { s.vx = (cx - s.last.x) / (t - s.last.t); s.last = {x: cx, t}; }
    }, {signal: swipeSignal});
    d.body.addEventListener('touchmove', e => {
      if (swipe?.mode === 'swipe' && e.cancelable) e.preventDefault();
    }, {passive: false, signal: swipeSignal});
    const finishSwipe = e => {
      const s = swipe;
      if (!s || (e.pointerId !== undefined && s.pid !== undefined && e.pointerId !== s.pid)) return;
      swipe = null;
      try { if (s.slide?.hasPointerCapture?.(s.pid)) s.slide.releasePointerCapture(s.pid); } catch { /* ignore */ }
      if (s.mode !== 'swipe') return;
      settleSwipe(s.shell);
      suppressRoleId = s.roleId;
      suppressAt = Date.now();
      if (e.type === 'pointercancel') return;
      const dx = (e.clientX || 0) - s.x;
      const x = s.x2 || (dx > 0 ? rubber(dx, 110) : 0);
      const fresh = (e.timeStamp || Date.now()) - s.last.t < 90;
      const v = fresh ? s.vx : 0;
      if (x >= PICK_SWIPE || (v > 0.5 && x > 16)) {
        buzz();
        if (!multi) {
          enterMultiWith(s.roleId);
        } else {
          const nextOn = !pickedSet.has(s.roleId);
          const res = setPicked(s.roleId, nextOn);
          if (res === 'full') ctx.notify(`这个模型还能再添加 ${remaining} 个角色`);
          else paintList({preserveScroll: true});
        }
      }
    };
    ctx.doc.addEventListener('pointerup', finishSwipe, {capture: true, signal: swipeSignal});
    ctx.doc.addEventListener('pointercancel', finishSwipe, {capture: true, signal: swipeSignal});

    d.body.addEventListener('keydown', e => {
      if (e.key === 'Escape' && multi) {
        e.preventDefault();
        e.stopPropagation();
        exitMulti();
        return;
      }
      if (multi || routes.length <= 1 || !e.shiftKey || e.key !== 'Enter') return;
      const b = e.target.closest?.('[data-pick]');
      if (!b) return;
      e.preventDefault();
      enterMultiWith(b.dataset.pick);
    });

    d.body.addEventListener('click', e => {
      if (suppressRoleId && Date.now() - suppressAt < 350) {
        const clickedPick = e.target.closest('[data-pick]');
        const sameRole = clickedPick && !e.target.closest('[data-pick-role-look]') && clickedPick.dataset.pick === suppressRoleId;
        suppressRoleId = '';
        suppressAt = 0;
        if (sameRole) {
          e.preventDefault();
          return;
        }
      }
      suppressRoleId = '';
      suppressAt = 0;
      const exitBtn = e.target.closest('[data-pick-exit]');
      if (exitBtn) {
        exitMulti();
        return;
      }
      const resetBtn = e.target.closest('[data-pick-reset-group]');
      if (resetBtn) {
        activeGroup = 'all';
        lastCharGroup = 'all';
        paintList();
        return;
      }
      const clearBtn = e.target.closest('[data-pick-clear]');
      if (clearBtn) {
        pickedIds.length = 0;
        pickedSet.clear();
        pickedLooks.clear();
        paintList({preserveScroll: true});
        return;
      }
      const groupAllBtn = e.target.closest('[data-pick-group-all]');
      if (groupAllBtn) {
        const shown = currentShown();
        const cands = groupCandidates(shown);
        if (!cands.length) {
          ctx.notify('本组角色都已在画布中，可直接点击单独勾选');
          return;
        }
        const allSelected = cands.every(r => pickedSet.has(r.id));
        if (allSelected) {
          for (const r of cands) setPicked(r.id, false);
        } else {
          let addedNow = 0, capped = false;
          for (const r of cands) {
            if (pickedSet.has(r.id)) continue;
            const res = setPicked(r.id, true);
            if (res === 'added') addedNow++;
            else if (res === 'full') { capped = true; break; }
          }
          if (capped) ctx.notify(addedNow ? `已选中 ${addedNow} 位（当前模型最多再添 ${remaining} 位）` : `这个模型还能再添加 ${remaining} 个角色`);
        }
        paintList({preserveScroll: true});
        return;
      }
      const gBtn = e.target.closest('[data-pick-group]');
      if (gBtn) {
        activeGroup = gBtn.dataset.pickGroup || 'all';
        lastCharGroup = activeGroup;
        paintList();
        return;
      }
      const lookBtn = e.target.closest('[data-pick-role-look]');
      if (lookBtn) {
        const r = routeById.get(lookBtn.dataset.pickRoleLook);
        if (!r || !Array.isArray(r.appearances) || r.appearances.length <= 1) return;
        openLookSub(r, look => {
          pickedLooks.set(r.id, look);
          if (!pickedSet.has(r.id)) {
            const res = setPicked(r.id, true);
            if (res === 'full') ctx.notify(`已记住外貌，但当前模型最多再添 ${remaining} 位角色`);
          }
          paintList({preserveScroll: true});
        });
        return;
      }
      const b = e.target.closest('[data-pick]');
      if (!b) return;
      const r = routeById.get(b.dataset.pick);
      if (!r) return;
      if (!multi && routes.length > 1 && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        enterMultiWith(r.id);
        return;
      }
      if (multi) {
        const nextOn = !pickedSet.has(r.id);
        const res = setPicked(r.id, nextOn);
        if (res === 'full') { ctx.notify(`这个模型还能再添加 ${remaining} 个角色`); return; }
        paintList({preserveScroll: true});
        return;
      }
      if (Array.isArray(r.appearances) && r.appearances.length > 1) {
        openLookSub(r, look => addPicked(r, look));
        return;
      }
      addPicked(r);
    });
    d.body.addEventListener('input', e => {
      if (e.target.dataset?.pickSearch === undefined) return;
      word = e.target.value;
      paintList();
    });
    if (activeGroup !== 'all') {
      d.body.querySelector('[data-pick-group][aria-pressed=true]')?.scrollIntoView?.({block: 'nearest', inline: 'center'});
    }
  }

  const launchArtistLab = () => openArtistLab({
    ctx,
    api,
    state,
    style,
    currentPrompt: () => prompt,
    currentNegative: () => negative,
    askPaid,
    onStyleChanged: () => render(),
    onAfterPaid: () => refreshSubscription(true),
  });
  // 画风: ui/draw-styles.js.
  const {pickStyle} = styleSheets({ctx, state, styleId, style, render, shownPicture: () => results[current] ? shownBlob() : null, afterPaid: () => refreshSubscription(true), openArtistLab: launchArtistLab});
  watchCovers(v.root);

  readHearts();
  render();
  refreshSubscription();
  return v;
}
