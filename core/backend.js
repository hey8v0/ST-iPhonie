import {mergeVoiceModels, voiceModelId} from './model-catalog.js';
import {TextTasks} from './text-tasks.js';
import {withProxyHeaders, noTavernProxy, proxyUpstream} from './proxy-url.js';
import { ownBlob } from './compat.js';
import { normalizeNarration, NARRATOR } from './narration.js';
import {RequestLog} from './request-log.js';
import {PROMPT_BLOCKS, normalizePromptRules} from './prompt-rules.js';
import { actorActions, normalizeVn, assertVnPrompts, spriteRequest, castFiles, moveCastFiles } from './vn.js';
import { createLifeMemoryStore, formatLifeMemoryForPrompt } from './life-memory.js';
import { BOARDS, BOARD_TYPES } from './board.js';
import { buildJournalDrawRequest } from './journal/draw-bridge.js';
import { currentModel } from './model-files.js';
import { MomentStore } from './moments-store.js';
import { isGoMusic, GO_MUSIC, goUrl, goData, goErrorDetail, goItem, goSearchList, goSongs, goGroups, goCategories, goQrSession, goQrState, goLogins, goSongParams, readGoId, GO_PLATFORMS, GO_LOGINS, GO_LIMITS } from './go-music.js';
import { normalizeCompanion, companionBase, companionEndpoint, companionMusicBase, isSameOriginCompanion, COMPANION_MUSIC_SOURCE_ID, COMPANION_MUSIC_PLATFORMS } from './companion.js';
import { MUSIC_LIMITS, normalizeMusic, normalizeSource, validateSource, readSearch, readGroups, paged, PAGE_WAYS, withPages, songKey, readLink, missingLink, trialOnly, asChina, playable, onTavern, isAudio, fill as fillSource, songRow, sameFile, lyricOwner, bestMatch, matchScore, pick as pickPath, GROUP_KINDS } from './music.js';
import { AppStore } from './app-store.js';
import { ASSISTANT_LIMITS, ASSISTANT_IMAGE_SLOT, normalizeAssistant, validateAssistantPatch, assistantId, assistantMessage, assistantMeta, assistantThoughts, assistantClip, assistantFirstTitle, assertAssistantThread, assistantSummary } from './assistant.js';
import { FORUM_LIMITS, normalizeForum, buildForumRequest, cleanPost as cleanForumPost, cleanReply as cleanForumReply, startingHeat } from './forum.js';
import { buildPeekRequest, cleanPeek, peekId } from './peek.js';
import { languageCode } from './languages.js';
import { normalizeMoments, buildMomentsRequest, canAudienceSeeMoment, formatMomentsForPhone } from './moments.js';
import { normalizeCalls, buildCallRequest } from './call.js';
import { normalizeText, activeText, customRequest, tavernProfileRequest, listModels, streamText, asMessages, tavernTextRequest, answerRoom, TEXT_PRESET_ID } from './llm.js';
import { normalizeEmbed, activeEmbed, embedReady, embedTexts, rememberEmbeddingModels, EMBED_PRESET_ID } from './embed.js';
import { rememberRecentModel } from './llm-catalog.js';
import { bookId, emptyBook, cleanBook, removeNode, pruneBook } from './memory.js';
import { normalizeMemoryBooks, normalizeAssistantThreads } from './data-transfer.js';
import { normalizeSync, runSync, removeSync, joinGone, SYNC_PARTS, photoFile, partFile } from './sync.js';
import { KEY_VAULT_FILE, deriveVaultMaterial, sealKeyVault, parseKeyVault, openKeyVault, inspectKeyVaultDoc, materialMatchesDoc, cleanVaultKeys, vaultCryptoAvailable } from './key-vault.js';
import { normalizePool } from './auto-voice.js';
import { normalizePronunciation, arrangePronunciation as reorderPronunciation } from './pronunciation.js';
import { normalizeSounds, soundRow, readPack, missingKey, soundName, packRows, PACK_FORMAT, SOUND_LIMITS, SOUND_KINDS, normalizeSfx, SFX_MODELS, SFX_FORMATS, SFX_LIMITS } from './sounds.js';
import { BACKUP_PARTS, PART_STORES, ROW_PARTS, fieldsOf, writeBackup, readBackup, rowJSON, withBlobs, sealKeys, openKeys, backupPhotoRows } from './backup.js';
import { DRAWN_SOURCES, FAVORITES, ALBUM_LIMITS, albumName, albumsInOrder } from './albums.js';
import { paintStore } from './paint-store.js';
import { Ledger } from './ledger.js';
import { WARDROBE_KINDS, wardrobePhotos } from './wardrobe.js';
import { FishMcp } from './fish-mcp.js';
import {fishTavernProxy} from './fish-transport.js';
import {fishAudioProxy} from './fish-audio.js';
import { cleanTheater, GENERATOR_LIMITS } from './generator.js';
import { WALLET_LIMITS, PREMIUM, DECOR_KINDS, LEDGER_KINDS, premiumOf, decorKey, cents, yuan, shopGifts, normalizeGift, validateGift } from './wallet.js';
import { gptModels, gptNeedsKey, DRAW_ENGINES, DRAW_ENGINE_NAMES, GPT_IMAGE_MODELS, GPT_PROTOCOLS, GPT_PROTOCOL_NAMES, GPT_TEMPLATES, GPT_QUALITIES, GPT_MAX_REFS, resolveGptProtocol, gptBase, gptSize, gptPrompt, gptGenerate, comfyUrl, comfySize, comfyPrompt, comfyValues, fillWorkflow, comfyGenerate, comfyCatalog, comfyLoras, comfyClips, comfyProgress, defaultWorkflow, tavernWorkflows, tavernWorkflow, orientationOf, DEFAULT_COMFY_WORKFLOW, COMFY_PARAM_KEYS } from './image-engines.js';
import {activeLoraWorkflow} from './comfy-loras.js';
import {keepOneOutput, switchNodesOff} from './comfy-graph.js';
import { normalizeSettings, validateSettings, modelRules, freshState } from './state.js';
import { normalizeRoute, assertRoutePrompts, switchRouteEngine, removeRoute, withRoles, findRoute, cleanAliases, rolesSeen, ownKeyFor, roleStore, isNonStoryRole } from './routes.js';
import { CUSTOM_DEFAULT, CUSTOM_SETS_MAX, officialSpeechService, customSlots } from './custom-voice.js';
import { applyPresetDefinition, checkCustomKeyAuthorization, customUpstreamOrigin, exportCustomPreset, parseCustomPresetImport } from './custom-preset.js';
import { arrangeRows, tidyGroups } from './layers.js';
import { DEFAULT_PROMPT, DEFAULT_FORMAT, builtinVoiceFormat, promptPlan, validatePreset, parseDialogue, isPlaceholderRole, knownFormats } from './protocol.js';
import { normalizeMarks, withMarks } from './voice-fx.js';
import { TTSParameters, FISH_API, tauriTavern } from './parameters.js';
import { KeyStore, KEY_ENGINES, keyTail, keyFingerprint, validateKey, parseTextKeys, joinTextKeys } from './keys.js';
const hintTail = key => key ? keyTail(key) || '••••' : '';
import { Providers, buildRequest } from './providers.js';
import { AudioCache } from './cache.js';
import { installDrawSettings, sweepRoleRefs } from './backend-draw.js';
import { installSongs, songFacade } from './backend-song.js';
import { installWardrobe } from './backend-wardrobe.js';
import {BookshelfStore} from './bookshelf.js';
import { SONG_KEYS } from './song-engines.js';
import { createStorageBudget } from './storage-budget.js';
import { DialoguePlayer } from './player.js';
import { LocalLibrary, PHONE_APPS, PHONE_WALLPAPERS, PHONE_GLYPHS, PHONE_SKINS } from './library.js';
import { makeThumb, makePreview, packPicture } from './thumbnail.js';
import { NovelAIClient, relayUrl, FISH_PATHS, NAI_MODELS, NAI_MODEL_NAMES, NAI_SAMPLERS, NAI_SCHEDULES, buildImageRequest, naiFeatures, ucPresets, qualityPresets, upscaleBody, isV5, referenceTitle, activeReferences, augmentBody, upscaleBy, UPSCALE_MAX, DIRECTOR_TOOLS } from './novelai.js';
import { PIC_TAG_FORMAT, DEFAULT_DRAW_RULE, DRAW_COUNT_MAX, drawCast, defaultDraw, normalizeVibeSettings, applyImageConnection, tavernPicture } from './draw.js';
import { normalizeBubbleSet, normalizeBubbleSets, normalizeBubbleOf, BUBBLE_LIMITS } from './bubble-css.js';
import { normalizeStickers, defaultChat, normalizeChatPreset, normalizeContact, validateChatPreset, validateContact, chatContacts, inSpace, activeSpace, validChatSave, roleInSpace, buildChatRequest, activeChatPreset, normalizeVoiceText, normalizeProfile , normalizeAvatars, normalizeNames, normalizePatOf, normalizeProactive, normalizeRoleStickers, normalizeBgOf, normalizeStatusOf, normalizePeeked, normalizeQuickReactions, scopedContactKey } from './chat.js';
import { normalizeWebSearch, publicWebUrl } from './web-share.js';
import { normalizePets } from './pets.js';
import { ChatStore, money, currentDm, searchThreads } from './chats.js';
import { DrawQueue } from './draw-queue.js';
import { CloudQueue, KeyHashQueue, newRoomCode, validRoom, sha256Hex } from './cloud-queue.js';
import { vibeKey, vibeMode, vibeReady, readVibeFile, imageVibe, encodingVibe, mergeVibe, encodingFor, withEncoding, vibeSummary, vibeParameters, rawVibeParameters, encodingsOnly, embedVibeFile, embeddedVibeFile, singleFile, bundleFile, chatu8File, extracted as vibeExtracted, strength as vibeStrength, MAX_FREE_VIBES } from './vibes.js';
/** musicFetch's answer when a 取歌地址 gave the song itself. */
const AUDIO = Symbol('audio');
// Low-frequency async helpers loaded on first use to shrink initial startup module graph.
let _webClient = null, _looksMod = null, _audioJoin = null, _customDetect = null;
const loadWebClient = () => (_webClient ||= import('./web-client.js'));
const loadLooks = () => (_looksMod ||= import('./looks.js'));
const loadAudioJoin = () => (_audioJoin ||= import('./audio-join.js'));
const loadCustomDetect = () => (_customDetect ||= import('./custom-detect.js'));

export const BACKEND_API_VERSION = '1.0.0';
const ENGINES = ['fish', 'mini', 'eleven', 'mimo', 'doubao', 'custom'];
/** A small JPEG data URI of a base64 picture, for the vibe list; '' where pictures cannot be drawn (no canvas). */
async function vibeThumbnail(base64) {
    try {
        if (typeof createImageBitmap !== 'function' || !globalThis.document?.createElement) return '';
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
        const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close?.();
        return canvas.toDataURL('image/jpeg', 0.82);
    } catch { return ''; }
}
/**
 * A vibe's picture kept small: the long side at most 1024px, as JPEG. The picture is only sent again to encode it for
 * another model or 提取信息量 (encodings already made are kept as they are), and a full-size PNG kept as base64 took
 * 1–2 MB a vibe. Returns the base64 unchanged when it is small already, when this one is not smaller, or without a canvas.
 */
async function smallVibeImage(base64) {
    try {
        if (!base64 || base64.length < 300 * 1024 || typeof createImageBitmap !== 'function' || !globalThis.document?.createElement) return base64;
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
        const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height)), canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const g = canvas.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
        g.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close?.();
        const small = canvas.toDataURL('image/jpeg', 0.92).replace(/^data:[^,]*,/, '');
        return small && small.length < base64.length * 0.8 ? small : base64;
    } catch { return base64; }
}
/** A vibe's picture as V3 takes it: fitted whole into 448×448 on black, as a PNG. Unchanged where there is no canvas. */
async function rawVibeImage(base64) {
    try {
        if (typeof createImageBitmap !== 'function' || !globalThis.document?.createElement) return base64;
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
        const canvas = document.createElement('canvas'), g = canvas.getContext('2d'), scale = Math.min(448 / bitmap.width, 448 / bitmap.height), w = bitmap.width * scale, h = bitmap.height * scale;
        canvas.width = canvas.height = 448;
        g.fillStyle = '#000'; g.fillRect(0, 0, 448, 448);
        g.drawImage(bitmap, (448 - w) / 2, (448 - h) / 2, w, h); bitmap.close?.();
        return canvas.toDataURL('image/png').replace(/^data:[^,]*,/, '');
    } catch { return base64; }
}
/** The card a role was first met in (a 按聊天 mark, card#save, is not a card). */
const firstCard = route => (Array.isArray(route.cards) ? route.cards.find(k => !k.includes('#')) : '') || '';
const clone = value => structuredClone(value);
// a 歌单 the user made was deleted meanwhile (in another tab, say)
// Which documents of the apps' stores make up a part of a backup and of 保存到酒馆 (画画的作品 has a store of its own).
const PART_KINDS = Object.freeze({ forum: ['forum', 'forum-hot'], peek: ['peek'], ledger: ['ledger'], wardrobe: WARDROBE_KINDS, theater: ['theater'], looks: ['look'], albums: ['album'], music: ['song', 'playlist', 'heard', 'draft'], sounds: ['sound'], games: ['gamesave'] });
// the 大游戏 whose saves the phone keeps (方块世界's worlds are too big to carry; they stay in the browser)
const GAME_SAVES = Object.freeze(['antarctic']);
// The tavern takes 500 MB a request, and a file goes as base64.
const tooBigToSync = work => (work?.bytes || 0) > 300 * 1024 * 1024;
const BOOKSHELF_SYNC_FILE_MAX = 50 * 1024 * 1024;
const listGone = error => { throw error?.code === 'MISSING' ? Error('这个歌单已经删掉了') : error; };
const assistantTransferRows = docs => normalizeAssistantThreads(docs.filter(row => row.kind === 'assistant').map(thread => ({...thread,
    memory: docs.find(row => row.id === bookId(thread.id) && row.memoryRevision === (thread.memoryRevision || 0)) || null,
})));
const engineCheck = engine => { if (!ENGINES.includes(engine)) throw Error('引擎无效'); };
// Keys cover the voice engines, NovelAI for drawing, and llm (the phone's own text model).
const keyCheck = engine => { if (engine !== 'nai' && engine !== 'llm' && engine !== 'gpt' && engine !== 'embed' && engine !== 'brave' && !SONG_KEYS.includes(engine)) engineCheck(engine); };
// 自己的接口: a role's model names one of its sets; one that is gone (deleted on another device) is not refused,
// its lines go to the set in use.
const modelCheck = (engine, model) => { engineCheck(engine); if (engine === 'custom' ? model && !/^[\w-]{1,64}$/.test(model) : model && !voiceModelId(engine, model)) throw Error('请选择列表中的模型'); };
const message = error => error instanceof TypeError ? '设置格式无效，请检查字段和条目' : error.message;

/** Framework-independent operations. Host callbacks own SillyTavern persistence and rendering. */
// Audio files are named after who said what: 诺亚 - 午安，格林小姐.
const audioName = (role, said) => [String(role || '').trim(), String(said || '').replace(/\s+/g, ' ').trim().slice(0, 30)].filter(Boolean).join(' - ') || 'ST-iPhonie 语音';

// Where the phone drew an album photo, by the name it gave it: the drawing app (named after the engine), in-text
// pictures, 查手机 and 朋友圈. Each name ends in the seed (or the time) and the file type.
export class TTSBackend {
    // photoThumb jobs, one at a time: a grid asks for many at once and each decodes a whole photo.
    #thumbs = Promise.resolve();
    // the middle-sized pictures being made (photoPreview), one at a time in a line of their own, so they never hold up a grid
    #previews = Promise.resolve();
    #previewing = new Set();
    constructor({ settings, persist = () => {}, notify = () => {}, change = () => {}, unknown = () => {},
        providers = new Providers(), cache, library, keyStore, sink, novelai, chats, indexedDB = globalThis.indexedDB, syncStorage = () => globalThis.localStorage,
        imageFetch = (...args) => globalThis.fetch(...args), songFetch = (...args) => globalThis.fetch(...args), webFetch = (...args) => globalThis.fetch(...args), soundPack = '', speech = null, comfyPictures = () => ({}), tavernHeaders = () => globalThis.SillyTavern?.getContext?.()?.getRequestHeaders?.() || {} } = {}) {
        this.settings = normalizeSettings(settings);
        validateSettings(this.settings);
        this.persist = persist;
        this.notify = notify;
        this.providers = providers;
        this.providers.elevenConnection = () => this.settings.connections.eleven;
        // 自己的接口 that does not let web pages ask it: asked through the tavern's own proxy, with the tavern's login.
        if (!this.providers.proxy) this.providers.proxy = (url, init, signal) => this.proxyFetch('/proxy/' + encodeURIComponent(url), { ...init, credentials: 'same-origin', redirect: 'error', signal });
        // Voice balances (ElevenLabs, Fish) read for the engine cards; a new audio marks them out of date.
        this.balances = new Map();
        // Several Fish keys: when one gives way to the next, the balance shown belongs to the old key.
        providers.onKeySwitch = engine => { this.balances.delete(engine); this.emit('balance', { engine, stale: true, switched: true }); };
        providers.onSpend = (engine, setId = '') => {
            const key = engine === 'custom' ? `custom:${setId || this.customActive()}` : engine;
            const b = this.balances.get(key);
            if (b) b.checkedAt = 0;
            this.emit('balance', { engine, ...(engine === 'custom' ? { setId: setId || this.customActive() } : {}), stale: true });
        };
        this.#syncCustomKeyOrigins();
        // How much this browser lets the phone keep (a share of what it gives the site, core/storage-budget.js).
        this.budget = createStorageBudget();
        const voiceMirror = {
            get: async key => {
                if (!this.companionState?.connected || !this.companionState.capabilities?.includes('storage.voice')) return null;
                const safe = String(key || '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
                if (safe.length < 4) return null;
                const cfg = this.settings.companion;
                const res = await this.webFetch(companionEndpoint(cfg, `/storage/voice/${encodeURIComponent(safe)}`), {
                    credentials: isSameOriginCompanion(cfg) ? 'same-origin' : 'omit',
                }).catch(() => null);
                if (!res || !res.ok) return null;
                const blob = await res.blob().catch(() => null);
                return blob && blob.size ? blob : null;
            },
            put: async (key, blob) => {
                if (!this.companionState?.connected || !this.companionState.capabilities?.includes('storage.voice')) return;
                const safe = String(key || '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
                if (safe.length < 4 || !blob?.size) return;
                const cfg = this.settings.companion;
                const same = isSameOriginCompanion(cfg);
                await this.webFetch(companionEndpoint(cfg, `/storage/voice/${encodeURIComponent(safe)}`), {
                    method: 'PUT',
                    credentials: same ? 'same-origin' : 'omit',
                    headers: { ...(same ? this.tavernHeaders() : {}), 'Content-Type': blob.type || 'audio/mpeg' },
                    body: blob,
                }).catch(() => {});
            },
        };
        this.cache = cache || new AudioCache(this.settings.scope, notify, indexedDB, { limit: this.budget.voice, keep: this.budget.keep, mirror: voiceMirror });
        this.library = library || new LocalLibrary(this.settings.scope, { indexedDB, limit: this.budget.library, keep: this.budget.keep });
        this.keyStore = keyStore || new KeyStore(this.settings.scope, { indexedDB, onError: message => this.notify(message) });
        this.novelai = novelai || new NovelAIClient();
        this.lifeMemory = createLifeMemoryStore({ storage: (() => { try { return typeof syncStorage === 'function' ? syncStorage() : null; } catch { return null; } })() });
        this.requestLog = new RequestLog({change: () => this.emit('logs', {}), secrets: () => [
            ...this.keyStore.load().values(), ...(this.textKeys?.values() || []), ...(this.embedKeys?.values() || []), this.gptKey, this.braveKey, this.novelai.key,
            ...(this.imageKeys?.nai?.values() || []), ...(this.imageKeys?.gpt?.values() || []),
            ...(this.providers.keys?.values() || []), ...(this.providers.customKeys?.values() || []),
            this.providers.fishMcp?.credentials()?.access_token, this.providers.fishMcp?.credentials()?.refresh_token].flatMap(x => typeof x === 'string' ? x.split('\n').filter(Boolean) : [])});
        if (typeof this.providers.fetcher === 'function') this.providers.fetcher = this.requestLog.fetch(withProxyHeaders(this.providers.fetcher.bind(this.providers), tavernHeaders), '语音模型');
        if (typeof this.novelai.fetch === 'function') this.novelai.fetch = this.requestLog.fetch(withProxyHeaders(this.novelai.fetch.bind(this.novelai), tavernHeaders), 'NovelAI');
        this.textKeys = new Map();
        this.imageKeys = {nai: new Map(), gpt: new Map()};
        this.imageConnectionRevision = 0;
        // Saved vibes by id: their summaries (core/vibes.js vibeSummary); the files themselves stay in the library.
        this.vibes = new Map();
        this.chats = chats || new ChatStore(this.settings.scope, { indexedDB });
        this.moments = new MomentStore(this.settings.scope, { indexedDB });
        // 论坛 and 查手机 (core/forum.js, core/peek.js).
        this.apps = new AppStore(this.settings.scope, { indexedDB });
        // 记忆 (core/memory.js): one book per chat, and the vectors of its older messages. A database of its own: big.
        this.memoryStore = new AppStore(this.settings.scope, { indexedDB, database: 'st-iphonie-memory-v1' });
        // 音效 (core/sounds.js): the sound library and the names the story asked for that it has none of. Its own database: big.
        this.sounds = new AppStore(this.settings.scope, { indexedDB, database: 'st-iphonie-sounds-v1' });
        this.music = new AppStore(this.settings.scope, { indexedDB, database: 'st-iphonie-music-v1' });
        this.bookshelf = new BookshelfStore(this.settings.scope, {indexedDB});
        // 画画的作品: the phone draws in them; here they are only read and put back (backups, 保存到酒馆).
        this.paintWorks = paintStore({ indexedDB });
        this.ledger = new Ledger({ store: this.apps, device: () => this.#device() });
        // 自带音效包: the folder of the plugin's sounds (sounds/pack.json lists them); '' when there is none (tests).
        this.soundPack = soundPack;
        this.packLoad = null;
        // 向量模型's keys (one per preset, core/embed.js), and optional Brave Search key (core/web-client.js).
        this.embedKeys = new Map();
        this.braveKey = '';
        // 分区: the tavern's open character card (or group), told by the tavern page (index.js).
        this.space = { key: '', name: '', members: [] };
        this.subscription = null;
        // GPT 生图 and ComfyUI: the key of the GPT image engine; requests go out with these (tests pass their own).
        this.gptKey = '';
        this.assetFetch = imageFetch;
        // Where the tavern keeps the avatars of the chat in use, for workflows that draw from them.
        this.comfyPictures = comfyPictures;
        this.musicTransport = this.requestLog.fetch((...args) => this.assetFetch(...args), '音乐音源');
        this.imageFetch = this.requestLog.fetch(withProxyHeaders(imageFetch, tavernHeaders), '绘图接口');
        this.proxyFetch = this.requestLog.fetch(withProxyHeaders(imageFetch, tavernHeaders), '酒馆转发');
        this.rawTextFetch = withProxyHeaders((...args) => globalThis.fetch(...args), tavernHeaders);
    this.textFetch = this.requestLog.fetch(this.rawTextFetch, '文字模型接口');
        this.embedFetch = withProxyHeaders((...args) => globalThis.fetch(...args), tavernHeaders);
        this.songFetch = this.requestLog.fetch(withProxyHeaders(songFetch, tavernHeaders), '写歌接口');
        this.webFetch = this.requestLog.fetch(webFetch, '网页与搜索');
        this.songKeys = {};
        this.tavernHeaders = tavernHeaders;
        // 保存到酒馆: the tavern's file access (set by the tavern side), what this device last saw there, and the state shown in the phone.
        this.syncFiles = null;
        this.syncStorage = syncStorage;
        this.syncState = { busy: false, error: '', lastAt: 0, remote: null, pending: false };
        this.syncTimer = 0;
        this.syncApplying = false;
        this.vaultState = { busy: false, unlocked: false, hasRemote: false, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: 0, remote: null };
        this.vaultTimer = 0;
        this.vaultApplying = false;
        this.vaultDirtyEngines = new Set();
        this.vaultRunning = null;
        this.drawQueue = new DrawQueue({ gap: () => this.settings.draw.queue.gap * 1000, retries: () => this.settings.draw.queue.retries,
            remote: () => this.settings.draw.engine === 'nai' ? this.cloudQueue() : null, onChange: (queue, { remoteError }) => this.emit('draw', { queue, cloud: remoteError }) });
        this.listeners = new Set();
        this.revision = 0;
        this.closed = false;
        this.prepared = null;
        this.player = new DialoguePlayer({
            settings: () => this.seen, providers, cache: this.cache, ...(sink ? { sink } : {}), unknown, speech,
            change: state => { if (state.phase === 'error') this.reportDiagnostic('语音播放', {message: state.message}); change(state); this.emit('playback', state); },
            prepared: audio => { this.prepared = audio; this.emit('audio-ready', this.audioInfo(audio)); },
            voiced: (engine, text) => this.ledger.voice(engine, text),
        });
        this.providers.fishMcp = new FishMcp({scope: this.settings.scope, fetcher: this.providers.fetcher, notice: this.notify, proxy: fishTavernProxy({fetcher: imageFetch, headers: tavernHeaders}), audioProxy: fishAudioProxy({fetcher: this.requestLog.fetch(imageFetch, 'Fish 音频取回'), headers: tavernHeaders})});
        this.#syncCustomKeyOrigins();
    }
    #hydrateKeysFromStore() {
        const loaded = this.keyStore.load();
        for (const [engine, key] of loaded) {
            if (engine === 'nai' || engine === 'gpt') this.imageKeys[engine] = parseTextKeys(key);
            else if (engine === 'llm') this.textKeys = parseTextKeys(key);
            else if (engine === 'embed') this.embedKeys = parseTextKeys(key);
            else if (engine === 'brave') this.braveKey = String(key).trim();
            else if (SONG_KEYS.includes(engine)) this.songKeys[engine] = key;
            else if (engine === 'custom') this.providers.customKeys = parseTextKeys(key);
            else this.providers.setKey(engine, key);
        }
        this.activateImageKeys();
        this.#syncCustomKeyOrigins();
        return loaded.size;
    }
    keyStoreStatus() {
        if (typeof this.keyStore.status === 'function') return clone(this.keyStore.status());
        const fallback = this.keyStore.fallback === true;
        return { mode: fallback ? 'fallback' : 'indexedDB', fallback, canRetry: false, reason: '', failedEngines: [], count: this.keyStore.load().size };
    }
    async flushKeys(engines = null) {
        this.assertOpen();
        const wanted = Array.isArray(engines) && engines.length ? engines.map(String) : undefined;
        await this.keyStore.flush?.({ strict: true, ...(wanted ? { engines: wanted } : {}) });
        return this.keyStoreStatus();
    }
    async recoverKeyStore() {
        this.assertOpen();
        if (typeof this.keyStore.recover !== 'function') return { recovered: false, ...this.keyStoreStatus() };
        const result = await this.keyStore.recover();
        if (result.recovered) {
            this.#hydrateKeysFromStore();
            const vaultMaterial = await this.keyStore.loadVaultMaterial?.().catch(() => null);
            if (vaultMaterial && !this.closed) this.vaultState.unlocked = true;
            this.emit('keys', { recovered: true });
        }
        return { ...clone(result), ...this.keyStoreStatus() };
    }
    async initialize() {
        this.assertOpen();
        try { await this.keyStore.open?.(); this.#hydrateKeysFromStore(); }
        catch (error) { this.notify(error.message); }
        try {
            const phone = await this.library.getPhone();
            if (!this.closed) this.player.setVolume(phone.volume);
            await this.loadReferences();
            await this.loadVibes();
            const vaultMaterial = await this.keyStore.loadVaultMaterial?.().catch(() => null);
            if (vaultMaterial && !this.closed) this.vaultState.unlocked = true;
        } catch (error) { this.notify(error.message); }
        this.resumeSongs().catch(() => {});
        return this;
    }
    /** Reads the Fish reference audio and the MiMo clone samples the settings use into memory, for requests. */
    async loadReferences() {
        for (const reference of [...this.settings.connections.fish.params.references, ...(this.settings.connections.mimo?.params.samples || []), ...[...new Set([this.settings.connections.custom?.params, ...(this.settings.connections.custom?.configs?.presets || []).map(p => p.params)].flatMap(p => p?.voices || []).map(v => v.ref_file).filter(Boolean))].map(audio => ({ audio }))]) {
            const record = await this.library.getReference(reference.audio);
            if (record && !this.closed) { const audio = await this.base64(record.blob); if (!this.closed) this.providers.references.set(record.id, audio); }
        }
    }
    // ---------- The apps' own rows in a backup and in 保存到酒馆 ----------
    partStore(part) { return part === 'music' ? this.music : part === 'sounds' ? this.sounds : this.apps; }
    async partRows(part) {
        if (part === 'bookshelf') {
            const out = [];
            for (const row of await this.bookshelf.list()) { const file = await this.bookshelf.files.get(row.id); if (file?.blob) out.push({...row, blob: file.blob, cover: file.cover}); }
            return out;
        }
        if (part === 'paint') return this.paintWorks.all();
        if (part === 'ledger') await this.ledger.flush();
        if (part === 'ledger' || part === 'peek' || part === 'looks' || part === 'albums' || part === 'wardrobe' || part === 'theater') return this.apps.listFrom(part + ':');
        const kinds = PART_KINDS[part];
        return (await this.partStore(part).list()).filter(row => kinds.includes(row.kind));
    }
    /**
     * Puts a part's rows back, those of other kinds staying as they are. Another's rows are of no use here: checked for
     * what the app needs to show them. replace: this part's rows now are only these; merge: makes the list when it is written.
     */
    async putPartRows(part, rows, { replace = false, merge } = {}) {
        if (part === 'bookshelf') {
            const clean = rows.filter(r => r?.kind === 'reading' && typeof r.id === 'string' && r.id.startsWith('reading:') && Array.isArray(r.chapters) && typeof r.blob?.arrayBuffer === 'function');
            for (const row of clean) {
                const {blob, cover, ...meta} = row;
                await this.bookshelf.files.put([{id: row.id, kind: 'reading-file', at: row.at, blob, cover}]);
                await this.bookshelf.meta.put([meta]);
            }
            if (replace) for (const row of await this.bookshelf.list()) if (!clean.some(r => r.id === row.id)) await this.bookshelf.remove(row.id);
            return clean.length;
        }
        if (part === 'paint') return this.paintWorks.importWorks(rows.filter(row => row && typeof row.id === 'string' && Array.isArray(row.layers)), { replace });
        const kinds = PART_KINDS[part], fileBacked = row => row.kind === 'sound' || row.kind === 'look' || (row.kind === 'song' && row.origin !== 'source');
        const clean = rows.filter(row => row && typeof row.id === 'string' && kinds.includes(row.kind) && (merge || !fileBacked(row) || typeof row.blob?.arrayBuffer === 'function')), ids = new Set(clean.map(row => row.id));
        const done = await this.partStore(part).transformKinds(kinds, old => merge ? merge(old) : replace ? clean : [...old.filter(row => !ids.has(row.id)), ...clean]);
        return done.length;
    }
    /** Something that costs Anlas has gone through: the balance is read again in a moment, and what went goes in the 账本. */
    spentAnlas() {
        this.anlasDue = true;
        clearTimeout(this.anlasTimer);
        this.anlasTimer = setTimeout(() => { if (!this.closed) this.naiSubscription(true).catch(() => {}); }, 2500);
        this.anlasTimer.unref?.();
    }
    /** Tells the app a part's rows changed under it. */
    partsChanged(part) {
        if (part === 'music') this.emit('music', { library: true, heard: true });
        else if (part === 'forum' || part === 'peek' || part === 'sounds' || part === 'ledger' || part === 'paint' || part === 'looks' || part === 'albums' || part === 'wardrobe' || part === 'theater' || part === 'bookshelf') this.emit(part, {});
    }
    /** Reads bookshelf rows for sync: always includes metadata/progress/notes; attaches binary book file when enabled & within cap. */
    async syncBookshelfRows() {
        const allowFiles = this.settings.sync.bookshelfFiles !== false;
        const out = [];
        for (const row of await this.bookshelf.list()) {
            const file = await this.bookshelf.files.get(row.id).catch(() => null);
            const hasFile = Boolean(file?.blob && file.blob.size > 0);
            const syncFile = Boolean(allowFiles && hasFile && file.blob.size <= BOOKSHELF_SYNC_FILE_MAX);
            out.push({
                ...row,
                fileSynced: syncFile,
                ...(syncFile ? { fileMime: row.fileMime || file.blob.type || '', blob: file.blob, ...(file.cover ? { cover: file.cover } : {}) } : {}),
            });
        }
        return out;
    }
    /** Writes synced bookshelf rows atomically: downloaded book files land first so immediate re-reads match hashes. */
    async putBookshelfSyncRows(rows, { replace = false, merge } = {}) {
        const allowFiles = this.settings.sync.bookshelfFiles !== false;
        const validRow = r => r?.kind === 'reading' && typeof r.id === 'string' && r.id.startsWith('reading:') && Array.isArray(r.chapters);
        const incoming = (rows || []).filter(validRow);
        const existingFiles = new Map();
        for (const row of await this.bookshelf.list()) {
            const f = await this.bookshelf.files.get(row.id).catch(() => null);
            if (f) existingFiles.set(row.id, f);
        }
        for (const row of incoming) {
            if (typeof row.blob?.arrayBuffer !== 'function') continue;
            const prev = existingFiles.get(row.id);
            const entry = { id: row.id, kind: 'reading-file', at: row.at || Date.now(), blob: row.blob, ...(row.cover ? { cover: row.cover } : prev?.cover ? { cover: prev.cover } : {}) };
            await this.bookshelf.files.put([entry]);
            existingFiles.set(row.id, entry);
        }
        const strip = row => {
            const { blob, cover, fileSynced, ...meta } = row;
            return meta;
        };
        const withSyncFlag = row => {
            const f = existingFiles.get(row.id);
            const syncFile = Boolean(allowFiles && f?.blob && f.blob.size > 0 && f.blob.size <= BOOKSHELF_SYNC_FILE_MAX);
            return { ...row, fileSynced: syncFile, ...(syncFile ? { fileMime: row.fileMime || f.blob.type || '', blob: f.blob } : {}) };
        };
        const ids = new Set(incoming.map(r => r.id));
        const written = await this.bookshelf.meta.transformKinds(['reading'], old => {
            const next = merge ? merge(old.map(withSyncFlag)) : replace ? incoming : [...old.filter(r => !ids.has(r.id)), ...incoming];
            return next.filter(validRow).map(strip);
        });
        if (replace) {
            const kept = new Set(written.map(r => r.id));
            for (const id of existingFiles.keys()) if (!kept.has(id)) await this.bookshelf.files.remove(id).catch(() => {});
        }
        return written.length;
    }
    async addReadingBook(data, blob, cover) {
        const row = await this.bookshelf.add(clone(data), blob, cover);
        this.emit('bookshelf', {});
        return row;
    }
    async updateReadingBook(id, patch) {
        const row = await this.bookshelf.update(String(id), clone(patch));
        this.emit('bookshelf', {});
        return row;
    }
    async deleteReadingBook(id) {
        const key = String(id);
        this.noteGone('bookshelf', [key]);
        await this.bookshelf.remove(key);
        this.emit('bookshelf', {});
    }
    async updateReadingBooks(ids, patch) {
        const rows = await this.bookshelf.updateMany(Array.isArray(ids) ? ids.map(String) : [], clone(patch || {}));
        if (rows.length) this.emit('bookshelf', {});
        return rows;
    }
    async deleteReadingBooks(ids) {
        const list = Array.isArray(ids) ? ids.map(String).filter(Boolean) : [];
        if (list.length) this.noteGone('bookshelf', list);
        const gone = await this.bookshelf.removeMany(list);
        if (gone) this.emit('bookshelf', {});
        return gone;
    }
    /** What the backup page shows of the parts that are not simply counted. */
    async backupCounts() {
        this.assertOpen();
        const bytes = rows => rows.reduce((n, row) => n + (row.blob?.size || row.size || row.bytes || 0), 0);
        const [docs, music, sounds, works] = await Promise.all([this.apps.list(), this.music.list(), this.sounds.list('sound'), this.paintRows().catch(() => [])]);
        const songs = music.filter(row => row.kind === 'song' && row.origin !== 'source'), looks = docs.filter(row => row.kind === 'look');
        return { wardrobe: docs.filter(row => row.kind === 'wardrobe-item' || row.kind === 'wardrobe-set').length, theater: docs.filter(row => row.kind === 'theater').length, games: docs.filter(row => row.kind === 'gamesave').map(row => ({ game: row.game, day: Number(row.data?.day) || 0 })), looks: looks.length, lookBytes: bytes(looks), forum: docs.filter(row => row.kind === 'forum').length, peek: docs.filter(row => row.kind === 'peek').length, ledger: new Set(docs.filter(row => row.kind === 'ledger').map(row => row.day)).size, playlists: music.filter(row => row.kind === 'playlist').length, songs: songs.length, musicBytes: bytes(songs), sounds: sounds.length, soundBytes: bytes(sounds), works: works.length, workBytes: bytes(works) };
    }
    /** The works' list; one saved before it kept its size has its layers read for that. */
    async paintRows() {
        const works = await this.paintWorks.list();
        for (const work of works) if (work.bytes === undefined) work.bytes = ((await this.paintWorks.get(work.id))?.layers || []).reduce((n, layer) => n + (layer.blob?.size || 0), 0);
        return works;
    }
    /** A work of 画画 was saved or deleted in the phone. */
    paintChanged(gone = []) { this.noteGone('paint', gone); this.scheduleSync(); }
    /** 大游戏's save as the phone keeps it ({data, savedAt}, or null): the game keeps its own in the browser too, and
     *  goes on with the later of the two (index.js hands them over). */
    async gameSave(game) {
        this.assertOpen();
        const row = await this.apps.get('gamesave:' + String(game)).catch(() => null);
        return row?.data && typeof row.data === 'object' ? { data: row.data, savedAt: Number(row.updatedAt) || 0 } : null;
    }
    /** Keeps a game's save (one a game; 保存到酒馆 and backups take it along). An older one than kept is left (a copy
     *  arriving late, or from a device behind): false. */
    async putGameSave(game, data, savedAt) {
        this.assertOpen();
        if (!GAME_SAVES.includes(game)) throw Error('没有这个游戏');
        if (!data || typeof data !== 'object' || !Number.isFinite(data.day)) throw Error('存档格式不对');
        if (JSON.stringify(data).length > 4 * 1024 * 1024) throw Error('存档太大了');
        const at = Number(savedAt) || Date.now(), id = 'gamesave:' + game, old = await this.apps.get(id).catch(() => null);
        if (old && (Number(old.updatedAt) || 0) > at) return false;
        await this.apps.put([{ id, kind: 'gamesave', game, at, updatedAt: at, data }]);
        this.emit('games', { game });
        return true;
    }
    /** Human-readable owner label for each tavern file referenced by vn.cast, vn.moves, draw.styles and routes. */
    vnFileOwner(path) {
        const owners = [];
        const has = value => value && castFiles(value).includes(path);
        for (const [name, entry] of Object.entries(this.settings.vn?.cast || {})) {
            if (!has(entry)) continue;
            const model = (entry?.models || []).find(m => has(m));
            if (model) { const tag = model.title || model.file || ''; owners.push(`角色「${name}」的模型${tag ? `「${tag}」` : ''}`); continue; }
            const outfit = (entry?.outfits || []).find(o => has(o));
            if (outfit) { owners.push(`角色「${name}」形象「${outfit.label || '未命名'}」的立绘`); continue; }
            owners.push(`角色「${name}」的${/user\/files\//.test(path) ? '模型' : '立绘'}`);
        }
        for (const move of Array.isArray(this.settings.vn?.moves) ? this.settings.vn.moves : Object.values(this.settings.vn?.moves || {})) {
            if (has(move)) owners.push(`视觉小说动作「${move?.name || move?.label || '自定义动作'}」`);
        }
        for (const style of this.settings.draw?.styles || []) {
            if (style?.cover && has(style.cover)) owners.push(`画风「${style.name || '未命名'}」的效果图`);
        }
        for (const route of this.settings.routes || []) {
            if (route?.ref && has(route.ref)) owners.push(`角色「${route.name || '未命名'}」的参考图`);
        }
        return owners.length ? [...new Set(owners)].join('、') : `文件 ${path}`;
    }
    /** A backup file of the chosen parts (core/backup.js BACKUP_PARTS). Keys and the account scope are never written. */
    async exportBackup(parts = Object.keys(BACKUP_PARTS), version = '', { password = '', skipMissing = false } = {}) {
        this.assertOpen();
        const want = [...new Set(parts)].filter(part => BACKUP_PARTS[part]);
        if (!want.length) throw Error('请至少选一项要备份的内容');
        const stores = want.flatMap(part => PART_STORES[part]).filter(store => store !== 'photos');
        const library = stores.length ? await this.library.exportRows(stores) : {};
        if (want.includes('photos')) {
            const files = this.settings.sync.enabled && this.syncFiles;
            let manifest;
            const recover = async row => {
                if (!files?.read) return null;
                try {
                    manifest ??= Promise.resolve(files.read(partFile('photos'))).then(text => JSON.parse(text));
                    const entries = await manifest;
                    // Imported IDs can collide after filename sanitization. Accept only a unique, matching revision.
                    const name = photoFile(row);
                    const matches = entries.filter(entry => photoFile(entry) === name);
                    const other = matches[0];
                    if (matches.length !== 1 || !['id','type','size','createdAt','updatedAt'].every(key => row[key] === other[key])) return null;
                    const file = await files.read(name, {blob: true});
                    if (!file || !row.size || file.size !== row.size) return null;
                    const bytes = new Uint8Array(await file.arrayBuffer());
                    return bytes.length === row.size ? bytes : null;
                } catch { return null; }
            };
            library.photos = backupPhotoRows(this.library, recover);
        }
        let settings = null;
        if (want.includes('settings')) { settings = this.getState(); delete settings.scope; delete settings.floating; }
        const chats = want.includes('chats') ? await this.chats.exportThreads() : null, moments = want.includes('moments') ? await this.moments.exportPosts() : null;
        // Keys only with a password: sealed here, never written as they are.
        let keys = null;
        if (want.includes('keys')) { const all = Object.fromEntries(this.keyStore.load()); if (!Object.keys(all).length) throw Error('这台浏览器里还没有保存密钥，备份里不用带'); keys = await sealKeys(all, password); }
        // Vibe groups live in the settings; they travel with the vibes too, so a backup of only the vibes keeps them.
        const vibeGroups = want.includes('vibes') ? clone(this.settings.draw.vibe.groups) : null;
        const memories = want.includes('memories') ? await this.exportChatMemories() : null;
        const assistant = want.includes('assistant') ? await this.exportAssistantThreads() : null;
        // The 视觉小说's 立绘 and 模型 are files in the tavern; the settings only name them. A backup carries the files.
        let vnFiles = null;
        const skipped = [];
        if (want.includes('vnFiles')) {
            const paths = castFiles([this.settings.vn.cast, this.settings.vn.moves, this.settings.draw.styles.map(s => s.cover || null), this.settings.routes.map(r => r.ref || null)]);
            if (paths.length && !this.syncFiles?.readPath) throw Error('要在酒馆里打开小手机，才能把视觉小说的立绘和模型放进备份（不要的话把这一项关掉）');
            vnFiles = [];
            const missing = [];
            for (const path of paths) {
                let blob;
                try { blob = await this.syncFiles.readPath(path); } catch (error) { throw Error(`备份没有完成：读不到${this.vnFileOwner(path)}（${path}，${message(error)}）`); }
                if (!blob) { missing.push({ path, owner: this.vnFileOwner(path) }); continue; }
                vnFiles.push({ path, blob });
            }
            if (missing.length && !skipMissing) {
                const detail = missing.length === 1
                    ? `${missing[0].owner}（${missing[0].path}）已不在酒馆里，请补回或清理该条目，或跳过缺失文件继续备份`
                    : `有 ${missing.length} 个立绘或模型文件已不在酒馆里（${missing.slice(0, 3).map(m => m.owner).join('、')}${missing.length > 3 ? ' 等' : ''}），请补回或跳过缺失文件继续备份`;
                throw Object.assign(Error(`备份没有完成：${detail}`), { code: 'MISSING_VN_FILES', missingFiles: missing });
            }
            skipped.push(...missing);
        }
        const rows = {};
        for (const part of want) if (ROW_PARTS.includes(part)) rows[part] = await this.partRows(part);
        if (want.includes('photos')) rows.albums = await this.partRows('albums').catch(error => {
            throw Error('备份没有完成：无法读取相簿和收藏清单（' + (error.name || '读取异常') + '）');
        });
        const blob = await writeBackup({ version, settings, library, chats, moments, keys, vibeGroups, memories, assistant, vnFiles, rows });
        const day = new Date(), pad = n => String(n).padStart(2, '0');
        return { blob, name: `ST-iPhonie 备份 ${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`, ...(skipped.length ? { skipped } : {}) };
    }
    /** What a backup file holds, to show before restoring. */
    async inspectBackup(file) {
        this.assertOpen();
        // Only what it holds: the pictures and songs are not read for this.
        const backup = await readBackup(file, { wanted: new Set() });
        return { version: backup.version, createdAt: backup.createdAt, summary: backup.summary };
    }
    /**
     * Restores the chosen parts of a backup. replace: those kinds of data are emptied first; otherwise rows with the
     * same id are overwritten and the rest kept. Settings are taken whole from the backup; keys, the account scope and
     * the floating ball's place stay. Everything is checked before anything is written.
     */
    async importBackup(file, options = {}) {
        this.assertOpen();
        if (this.backupRestoring) throw Error('备份还在恢复，请稍等');
        let finish;
        const running = this.syncState.running;
        this.backupRestoring = new Promise(resolve => { finish = resolve; });
        clearTimeout(this.syncTimer);
        try { if (running) await running.catch(() => {}); return await this.restoreBackup(file, options); }
        finally { this.backupRestoring = null; finish(); this.scheduleSync(); }
    }
    async restoreBackup(file, { parts = [], replace = false, password = '' } = {}) {
        this.assertOpen();
        const want = new Set(parts.filter(part => BACKUP_PARTS[part])), done = {};
        if (!want.size) throw Error('请至少选一项要恢复的内容');
        const backup = await readBackup(file, { wanted: fieldsOf([...want]) });
        if (want.has('moments') && backup.moments) this.moments.checkImport(backup.moments);
        // Keys first: a wrong password stops the restore before anything else changes.
        let keys = null;
        if (want.has('keys') && backup.keys) keys = await openKeys(backup.keys, password);
        let settings = null;
        if (want.has('settings') && backup.settings) {
            settings = normalizeSettings({ ...backup.settings, scope: this.settings.scope, floating: this.settings.floating });
            settings = this.prepareSettings(settings);
        }
        // Validate selected payloads before writing files or replacing library rows.
        if (want.has('chats') && backup.chats) this.chats.checkImport(backup.chats);
        const libraryRows = {};
        for (const part of want) for (const store of PART_STORES[part]) if (backup.library[store]) libraryRows[store] = backup.library[store];
        this.library.checkImport(libraryRows);
        if (want.has('memories') && backup.memories) normalizeMemoryBooks(backup.memories);
        if (want.has('assistant') && backup.assistant) normalizeAssistantThreads(backup.assistant);
        if (keys) for (const [engine, key] of Object.entries(keys)) {
            keyCheck(engine); if (!String(key).trim()) throw Error('备份里有空密钥：' + engine); validateKey(engine, key);
            if (engine === 'nai' || engine === 'gpt') this.assertImageIdle();
        }
        // The 视觉小说's files the tavern lacks (another tavern, or deleted since the backup) go back in first; where
        // one lands elsewhere, the settings are pointed there.
        let moved = null;
        if (want.has('vnFiles') && backup.vnFiles?.length) {
            if (!this.syncFiles?.writePath) throw Error('要在酒馆里打开小手机，才能恢复视觉小说的立绘和模型');
            moved = {}; done.vnFiles = 0;
            for (const f of backup.vnFiles) {
                if (await this.syncFiles.hasPath(f.path).catch(() => false)) continue;
                moved[tavernPicture(f.path)] = await this.syncFiles.writePath(f.path, f.blob);
                done.vnFiles++;
            }
            if (settings) { settings.vn.cast = moveCastFiles(settings.vn.cast, moved); settings.vn.moves = moveCastFiles(settings.vn.moves, moved); if (settings.draw?.styles) settings.draw.styles = moveCastFiles(settings.draw.styles, moved); if (Array.isArray(settings.routes)) settings.routes = moveCastFiles(settings.routes, moved); }
        }
        const rows = {};
        for (const part of want) for (const store of PART_STORES[part]) if (backup.library[store]) rows[store] = backup.library[store];
        // One transaction for the library: photos land before the phone's look that uses them, references before the
        // settings that point at them.
        if (Object.keys(rows).length) {
            Object.assign(done, await this.library.importRows(rows, { replace }));
            for (const [part, values] of Object.entries(rows)) if (Object.hasOwn(SYNC_PARTS, part)) this.reviveSync(part, values.map(row => String(row.id)));
        }
        if (settings) { this.save(settings); done.settings = true; await this.loadReferences(); }
        else if (moved && Object.entries(moved).some(([a, b]) => a !== b)) { this.saveVn({ cast: moveCastFiles(this.settings.vn.cast, moved), moves: moveCastFiles(this.settings.vn.moves, moved) }); const next = this.getState(); next.draw.styles = moveCastFiles(next.draw.styles, moved); next.routes = moveCastFiles(next.routes, moved); this.save(next); }
        if (want.has('vibes') && backup.library.vibes) {
            // The groups: replace takes the backup's; merge keeps the current ones and adds or overwrites by id.
            const now = this.settings.draw.vibe, incoming = backup.vibeGroups || [];
            const groups = replace ? incoming : [...now.groups.filter(g => !incoming.some(x => x?.id === g.id)), ...incoming];
            this.saveDraw({ vibe: { groups } });
            await this.loadVibes();
            const use = this.settings.draw.vibe.use;
            if (use.kind === 'vibe' && !this.vibes.has(use.id)) this.saveDraw({ vibe: { use: { kind: '', id: '' } } });
            this.emit('draw', { vibes: true });
            done.vibeGroups = this.settings.draw.vibe.groups.length;
        }
        if (want.has('chats') && backup.chats) { done.chats = await this.chats.importThreads(backup.chats, { replace }); this.reviveSync('chats', backup.chats.map(row => String(row.id))); this.emit('chat', { threadId: '' }); }
        if (want.has('moments') && backup.moments) { done.moments = await this.moments.importPosts(backup.moments, { replace }); this.reviveSync('moments', backup.moments.map(row => String(row.id))); this.emit('moments', {}); }
        if (want.has('memories') && backup.memories) done.memories = await this.importChatMemories(backup.memories, {replace, restoring: true});
        if (want.has('assistant') && backup.assistant) done.assistant = await this.importAssistantThreads(backup.assistant, {replace, restoring: true});
        for (const part of ROW_PARTS) {
            if (!want.has(part === 'albums' ? 'photos' : part) || !backup.rows[part]) continue;
            done[part] = await this.putPartRows(part, backup.rows[part], { replace });
            this.reviveSync(part, backup.rows[part].map(row => String(row?.id)));
            this.partsChanged(part);
        }
        if (keys) { let count = 0; for (const [engine, key] of Object.entries(keys)) { this.setKey(engine, key); count++; } await this.keyStore.flush?.({strict: true, engines: Object.keys(keys)}); done.keys = count; }
        for (const collection of ['favorites', 'photos', 'notes', 'books']) if (collection in done) this.emit('library', { collection });
        if ('phone' in done || 'photos' in done) this.emit('phone', { preferences: await this.getPhone() });
        return done;
    }
    assertOpen() { if (this.closed) throw Error('插件已关闭，请重新打开设置'); }
    emit(type, data = {}) {
        if (this.closed) return;
        const event = { type, revision: this.revision, ...clone(data) };
        if (!this.syncApplying && ((type === 'draw' && data.vibes) || type === 'references' || type === 'chat' || type === 'moments' || ((type === 'forum' || type === 'peek') && !('busy' in data)) || (type === 'sounds' && !data.missing) || (type === 'music' && !data.settings) || type === 'looks' || type === 'albums' || type === 'games' || type === 'wardrobe' || type === 'theater' || type === 'bookshelf' || (['memory', 'assistant'].includes(type) && data.persisted) || (type === 'library' && SYNC_PARTS[data.collection]))) this.scheduleSync();
        for (const listener of this.listeners) { try { listener(clone(event)); } catch { /* One view cannot stop the other subscribers. */ } }
    }
    subscribe(listener) {
        this.assertOpen();
        if (typeof listener !== 'function') throw Error('状态订阅需要回调函数');
        this.listeners.add(listener);
        try { listener({ type: 'playback', revision: this.revision, ...this.player.snapshot() }); } catch { this.listeners.delete(listener); throw Error('界面无法接收播放状态'); }
        return () => this.listeners.delete(listener);
    }
    // A copy for every caller (it may be changed), made from a string kept for the moment's work: the phone asks for the
    // settings dozens of times a render (an 引擎 card up to seven times), and parsing that string is two to four times
    // quicker than copying the settings each time. The string goes when this piece of work is done (a microtask), so the
    // next read sees anything changed since, as before. The settings are kept as JSON in the tavern anyway.
    getState() {
        this.assertOpen();
        if (this.stateOf !== this.settings) {
            this.stateJson = JSON.stringify(this.settings);
            this.stateOf = this.settings;
            queueMicrotask(() => { this.stateOf = null; });
        }
        return JSON.parse(this.stateJson);
    }
    getSnapshot() { return { state: this.getState(), revision: this.revision }; }
    prepareSettings(next) {
        this.assertOpen();
        let copy;
        try {
            if (!next || typeof next !== 'object' || !Array.isArray(next.routes) || !Array.isArray(next.presets)) throw Error('设置缺少角色或预设列表');
            copy = normalizeSettings(next);
            copy.scope = this.settings.scope;
            copy.routes = copy.routes.map(route => ({ ...route, id: route.id || crypto.randomUUID(), name: String(route.name || '').trim() }));
            if (new Set(copy.routes.map(route => route.id)).size !== copy.routes.length) throw Error('角色 ID 不可重复');
            if (new Set(copy.presets.map(preset => preset.id)).size !== copy.presets.length) throw Error('预设 ID 不可重复');
            for (const route of copy.routes) {
                modelCheck(route.engine, route.model);
                for (const [engine, binding] of Object.entries(route.bindings || {})) modelCheck(engine, binding.model);
            }
            for (const [engine, connection] of Object.entries(copy.connections)) modelCheck(engine, connection.model);
            validateSettings(copy);
        } catch (error) { throw Error(message(error)); }
        const imageChanged = JSON.stringify([copy.draw.connections, copy.draw.engine]) !== JSON.stringify([this.settings.draw.connections, this.settings.draw.engine]);
        if (imageChanged) this.assertImageIdle();
        return copy;
    }
    save(next, expectedRevision) {
        this.assertOpen();
        if (expectedRevision !== undefined && expectedRevision !== this.revision) throw Error('配置已在别处修改，请重新读取后保存');
        const copy = this.prepareSettings(next);
        const imageChanged = JSON.stringify([copy.draw.connections, copy.draw.engine]) !== JSON.stringify([this.settings.draw.connections, this.settings.draw.engine]);
        // The host callback completes before the service acknowledges a new settings revision.
        this.persist(clone(copy));
        this.settings = copy;
        this.#syncCustomKeyOrigins();
        if (imageChanged) this.activateImageKeys();
        this.revision++;
        this.emit('settings', { state: this.getState() });
        return this.getState();
    }
    /** 整篇朗读: on or off, the 旁白's voice (系统朗读 or the 旁白 role), the system voice and speed, the tags not read. */
    saveNarration(patch) {
        if (!patch || typeof patch !== 'object') throw Error('设置格式无效');
        const next = this.getState();
        next.narration = normalizeNarration({ ...next.narration, ...clone(patch) });
        return clone(this.save(next).narration);
    }
    /** 视觉小说: its settings (the 立绘 of each character are in cast). */
    saveVn(patch) {
        if (!patch || typeof patch !== 'object') throw Error('设置格式无效');
        assertVnPrompts(patch);
        const next = this.getState();
        next.vn = normalizeVn({ ...next.vn, ...clone(patch) });
        return clone(this.save(next).vn);
    }
    /** 视觉小说: the people of the open card (everyone when no card is open), with their looks and 立绘. */
    vnCast() {
        const s = this.seen, names = drawCast(s, this.space, []) || s.routes.map(r => r.name);
        return [...new Set(names)].filter(n => n && !isPlaceholderRole(n) && n !== NARRATOR).map(name => {
            const route = s.routes.find(r => r.name === name), key = route ? roleStore(route) : name;
            const entry = s.vn.cast[key];
            return { name, key, appearance: route?.appearance || '', sprite: entry?.sprite || '', seed: entry?.seed ?? -1, alts: clone(entry?.alts || []), mix: !!entry?.mix, looks: clone(entry?.looks || {}), actions: clone(actorActions(s.vn,entry)), outfits: clone(entry?.outfits || []), models: clone(entry?.models || []), useModel: entry?.useModel || '', model: clone(currentModel(entry)) };
        });
    }
    updateGeneral(patch) {
        if (!patch || typeof patch !== 'object') throw Error('设置格式无效');
        const next = this.getState();
        for (const key of ['voiceEnabled', 'hideStoryWaves', 'storyTools', 'selectionCollect', 'cacheEnabled', 'floatingEnabled', 'waveformEnabled', 'wallpaperMotion', 'stripVoice', 'voiceExample', 'autoVoice', 'voiceIsland', 'pregenerate', 'manualVoiceBundleAudio']) if (key in patch) {
            if (typeof patch[key] !== 'boolean') throw Error('开关设置无效'); next.general[key] = patch[key];
        }
        // 配音方式: the story model writes the voice tags itself ('inline'), or they are added after the reply ('separate').
        if ('shortTags' in patch) {
            if (typeof patch.shortTags !== 'boolean') throw Error('标签格式无效');
            next.general.shortTags = patch.shortTags;
            for (const preset of next.presets) preset.format = builtinVoiceFormat(preset.format, patch.shortTags);
        }
        if ('voiceMode' in patch) {
            if (!['inline', 'separate', 'manual'].includes(patch.voiceMode)) throw Error('配音方式无效');
            next.general.voiceMode = patch.voiceMode;
        }
        if ('defaultLanguage' in patch) {
            if (typeof patch.defaultLanguage !== 'string' || !patch.defaultLanguage.trim() || patch.defaultLanguage.length > 40) throw Error('默认语言无效');
            next.general.defaultLanguage = patch.defaultLanguage.trim();
        }
        if ('separateRequireTag' in patch) {
            if (typeof patch.separateRequireTag !== 'string' || patch.separateRequireTag.length > 200) throw Error('检测标签设置无效');
            next.general.separateRequireTag = patch.separateRequireTag.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '').trim().slice(0, 200);
        }
        return this.save(next);
    }
    saveRoute(value, {mergeIds = []} = {}) {
        let next = this.getState();
        if (!value || typeof value.name !== 'string' || !value.name.trim() || isPlaceholderRole(value.name)) throw Error('请填写实际角色名');
        assertRoutePrompts(value);
        const id = value.id || crypto.randomUUID(), index = next.routes.findIndex(route => route.id === id);
        const route = normalizeRoute({ ...(index >= 0 ? next.routes[index] : { engine: 'fish', voice: '', model: '', language: '' }), ...clone(value), id, name: value.name.trim() });
        // 参考图 changes only by setRoleRef / clearRoleRef: a page saving a role it read earlier keeps the one there is now.
        if (index >= 0 && next.routes[index].ref) route.ref = clone(next.routes[index].ref); else delete route.ref;
        // 角色资料: who they are, for the phone's apps when the tavern has no card for them.
        if (typeof route.persona === 'string') { route.persona = route.persona.slice(0, 4000); if (!route.persona.trim()) delete route.persona; } else delete route.persona;
        // 固定负面: the tags kept away from this person in every picture.
        if (typeof route.negative === 'string') { if (!route.negative.trim()) delete route.negative; } else delete route.negative;
        // 不分组, picked: it stays out of the group of its card too.
        if (route.group) delete route.loose; else { delete route.group; if (value.group === '') route.loose = true; }
        // A new role belongs to the card it was made in (分区), and goes in that card's group unless it was given one
        // (no group at all, when that was picked); one made with no card open is everyone's.
        if (index < 0 && this.cardKey() && !route.cards?.length) {
            route.cards = [this.cardKey(), ...(this.saveKey() ? [this.saveKey()] : [])];
            if (value.group === undefined) this.#joinCard(next, route, this.cardKey(), this.space.name);
        }
        const named = index < 0 || next.routes[index].name !== route.name;
        if (!Array.isArray(mergeIds)) throw Error('合并的角色无效');
        const merging = [...new Set(mergeIds.map(String))].map(key => next.routes.find(r => r.id === key));
        if (merging.some(r => !r || r.id === id || !(route.aliases || []).includes(r.name))) throw Error('角色资料已变化，请重新确认合并');
        for (const r of merging) next = removeRoute(next, r.id);
        this.#shareName(next, route, named);
        const keptIndex = next.routes.findIndex(r => r.id === id);
        if (keptIndex >= 0) next.routes[keptIndex] = route; else next.routes.push(route);
        next.selected = id;
        this.save(next);
        if (merging.some(r => this.player.pending === r.name || this.player.queue.some(line => line.role === r.name))) this.player.stop('角色配音已合并');
        if (merging.length) sweepRoleRefs(this, merging.map(r => r.ref));
        return clone(this.settings.routes.find(row => row.id === id));
    }
    /**
     * Two cards can each have a role of one name. One of that name already in the same place stops this one, unless it is only passing
     * through (it is in other cards too, having met this card's story): it leaves this card to the new one and stays theirs.
     * named: the role got this name just now, so what it keeps by name (立绘, avatar, 备注) has to be its own.
     */
    #shareName(next, route, named) {
        const same = next.routes.filter(r => r.id !== route.id && r.name === route.name);
        if (!same.length) return;
        const mine = route.cards || [], cardOf = key => key.split('#')[0];
        for (const other of same) {
            const theirs = other.cards || [];
            if (!mine.length && !theirs.length) throw Error(`已经有「${route.name}」了，不能重复。同名的角色要在不同的角色卡里建`);
            const here = new Set(theirs.filter(k => mine.includes(k)).map(cardOf));
            if (!here.size) continue;
            const left = theirs.filter(k => !here.has(cardOf(k)));
            if (!left.length) throw Error(`这张卡里已经有「${route.name}」了`);
            other.cards = left;
            if (here.has(next.roleGroups?.find(g => g.id === other.group)?.card)) { delete other.group; this.#joinCard(next, other, firstCard(other)); }
        }
        if (named && !route.ownKey) route.ownKey = ownKeyFor(route.name, route.id);
    }
    /**
     * A role first met in a card goes in that card's group. There is none until the card has two roles: one person in a
     * group of their own would only make the list longer. A role taken out of a group by hand (loose) stays out.
     * name: the card's name, else one is made from its key.
     */
    #joinCard(next, route, key, name = '') {
        if (route.loose) return;
        next.roleGroups ??= [];
        let group = next.roleGroups.find(g => g.card === key);
        if (group) { route.group = group.id; return; }
        const mates = next.routes.filter(r => r !== route && !r.group && !r.loose && firstCard(r) === key);
        if (!mates.length) return;
        group = { id: crypto.randomUUID(), name: String(name || key.replace(/^[a-z]+:/, '').replace(/\.[^.]+$/, '') || '角色').slice(0, 40), open: true, card: key };
        next.roleGroups.push(group);
        for (const r of [...mates, route]) r.group = group.id;
    }
    /** The role list in a new order with its groups, in the shape of arrangeStyles (a role's id under `style`). */
    arrangeRoles(tree) {
        if (!Array.isArray(tree)) throw Error('角色顺序无效');
        const next = this.getState(), had = new Set(next.routes.filter(r => r.group).map(r => r.id));
        [next.routes, next.roleGroups] = arrangeRows(next.routes, tree);
        for (const r of next.routes) { if (r.group) delete r.loose; else if (had.has(r.id)) r.loose = true; }
        return clone(this.save(next).routes);
    }
    /** Saves the unified cross-engine pronunciation dictionary. */
    savePronunciation(value) {
        const next = this.getState();
        next.pronunciation = normalizePronunciation(value);
        return clone(this.save(next).pronunciation);
    }
    /** Reorders/groups the unified pronunciation dictionary while preserving group master switches and scopes. */
    arrangePronunciation(tree) {
        const next = this.getState();
        next.pronunciation = reorderPronunciation(next.pronunciation, tree);
        return clone(this.save(next).pronunciation);
    }
    /**
     * Once: the roles met before there were groups go in a group of the card they were first met in, the groups first,
     * then the others. cards: [{key, name}], the tavern's, for the groups' names. Whether anything was done.
     */
    sortRolesByCard(cards = []) {
        if (this.settings.roleGroupsSorted) return false;
        const next = this.getState(), names = new Map(cards.map(c => [c.key, c.name]));
        next.roleGroupsSorted = true;
        for (const route of next.routes) { const key = firstCard(route); if (key && !route.group) this.#joinCard(next, route, key, names.get(key)); }
        // Shut, so the list fits on a screen or two; the card being played opens by itself.
        for (const group of next.roleGroups || []) group.open = false;
        next.routes = [...next.routes.filter(r => r.group), ...next.routes.filter(r => !r.group)];
        this.save(next);
        return true;
    }
    /** Several roles at once (a group's, the ones picked): one save. */
    deleteRoutes(ids) {
        let next = this.getState();
        const gone = new Set([...(ids || [])].map(String)), refs = next.routes.filter(r => gone.has(r.id)).map(r => r.ref);
        for (const id of gone) next = removeRoute(next, id);
        const names = new Set(this.settings.routes.filter(r => gone.has(r.id)).map(r => r.name));
        const saved = this.save(next);
        if (names.has(this.player.pending) || this.player.queue.some(line => names.has(line.role))) this.player.stop('角色配音已删除');
        sweepRoleRefs(this, refs);
        return saved;
    }
    /**
     * Several roles that are one person: the first with a voice stays (else the first), the others' names become its 别名,
     * and it takes what it lacks from them. Returns the role kept.
     */
    mergeRoutes(ids) {
        const next = this.getState(), list = (ids || []).map(id => next.routes.find(r => r.id === String(id))).filter(Boolean);
        if (list.length < 2) throw Error('至少选两个角色才能合并');
        const keep = list.find(r => r.voice) || list[0], others = list.filter(r => r !== keep);
        keep.aliases = cleanAliases([...(keep.aliases || []), ...others.flatMap(r => [r.name, ...(r.aliases || [])])], keep.name);
        for (const key of ['appearance', 'negative', 'persona']) if (!keep[key]?.trim()) { const from = others.find(r => r[key]?.trim()); if (from) keep[key] = from[key]; }
        const extraLooks = others.flatMap(r => Array.isArray(r.appearances) ? r.appearances : []);
        if (extraLooks.length) {
            const existing = Array.isArray(keep.appearances) ? keep.appearances : [];
            const seen = new Set(existing.map(p => p.id));
            keep.appearances = [...existing, ...extraLooks.filter(p => p?.id && !seen.has(p.id))].slice(0, 20);
        }
        if (!keep.ref) { const from = others.find(r => r.ref); if (from) keep.ref = from.ref; }
        const refs = others.map(r => r.ref);
        keep.bindings = Object.assign({}, ...others.map(r => r.bindings), keep.bindings);
        // Its cards too; a role that is everyone's stays so.
        if (keep.cards?.length) { if (others.some(r => !r.cards?.length)) delete keep.cards; else keep.cards = [...new Set([keep.cards, ...others.map(r => r.cards)].flat())]; }
        const gone = new Set(others.map(r => r.id));
        next.routes = next.routes.filter(r => !gone.has(r.id));
        if (gone.has(next.selected)) next.selected = keep.id;
        this.save(next);
        sweepRoleRefs(this, refs);
        return clone(this.settings.routes.find(r => r.id === keep.id));
    }
    /** 候选音色池: the voices 自动挑音色 picks from first. */
    saveVoicePool(list, groups = null) {
        const next = this.getState();
        [next.voicePool, next.voicePoolGroups] = tidyGroups(normalizePool(list), groups === null ? next.voicePoolGroups : groups);
        return clone(this.save(next).voicePool);
    }
    deleteRoute(id) {
        const route = this.settings.routes.find(row => row.id === id);
        if (route && (this.player.pending === route.name || this.player.queue.some(line => line.role === route.name))) this.player.stop('角色配音已删除');
        const saved = this.save(removeRoute(this.settings, id));
        sweepRoleRefs(this, [route?.ref]);
        return saved;
    }
    saveConnection(engine, patch) {
        engineCheck(engine);
        if (!patch || typeof patch !== 'object' || Array.isArray(patch) || ('params' in patch && (!patch.params || typeof patch.params !== 'object' || Array.isArray(patch.params)))) throw Error('引擎设置格式无效');
        patch = clone(patch);
        // Fish relay: an address checked like the NovelAI one ('' = straight to Fish). A new address: the balance is read again.
        if (['fish','eleven'].includes(engine) && 'relay' in patch) { patch.relay = relayUrl(patch.relay, undefined, engine === 'fish' ? FISH_PATHS : /\/(?:v[12]\/(?:text-to-speech(?:\/[^/]+)?|voices(?:\/[^/]+)?|user\/subscription|sound-generation)|v[12])$/i); if (patch.relay !== this.settings.connections[engine].relay) this.balances.delete(engine); }
        else delete patch.relay;
        if (engine === 'fish' && 'relayApi' in patch) { if (!['fish', 'openai'].includes(patch.relayApi)) throw Error('中转接口格式无效'); this.balances.delete('fish'); }
        else if (engine !== 'fish') delete patch.relayApi;
        // The billing channel: only the two there are. Leaving it out keeps whatever was saved (none = the old
        // behaviour), so an old configuration is not changed by an upgrade.
        if (engine === 'fish' && 'channel' in patch) { if (!['api', 'subscription'].includes(patch.channel)) throw Error('计费通道无效'); }
        else if (engine !== 'fish') delete patch.channel;
        delete patch.configs;
        const next = this.getState();
        if (engine === 'custom') {
            const prevParams = next.connections.custom.params || {};
            const active = next.connections.custom.configs?.active || CUSTOM_DEFAULT;
            const hasKey = this.providers.customKeys.has(active);
            const merged = { ...prevParams, ...clone(patch.params || {}) };
            const prevOrigin = String(prevParams.keyOrigin || '').trim().toLowerCase() || customUpstreamOrigin(prevParams.url);
            const nextOrigin = customUpstreamOrigin(merged.url);
            const explicitOrigin = String(patch.params?.keyOrigin || '').trim().toLowerCase();
            if (hasKey) {
                if (!prevOrigin && nextOrigin) merged.keyOrigin = nextOrigin;
                else if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin && explicitOrigin !== nextOrigin) merged.keyOrigin = prevOrigin;
            } else {
                merged.keyOrigin = '';
            }
            if (prevParams.url !== merged.url || prevParams.balanceUrl !== merged.balanceUrl || prevParams.balanceCatalog !== merged.balanceCatalog || prevParams.headers !== merged.headers) {
                this.balances.delete(`custom:${active}`);
            }
            next.connections.custom = { ...next.connections.custom, ...patch, params: merged };
        } else {
            next.connections[engine] = { ...next.connections[engine], ...patch, params: { ...next.connections[engine].params, ...clone(patch.params || {}) } };
        }
        this.save(next);
        return clone(this.settings.connections[engine]);
    }
    savePreset(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('预设格式无效');
        const next = this.getState(), preset = clone(value);
        preset.id ||= crypto.randomUUID();
        preset.marks = normalizeMarks(preset.marks);
        validatePreset(preset);
        const index = next.presets.findIndex(item => item.id === preset.id);
        if (index < 0) next.presets.push(preset); else next.presets[index] = preset;
        this.save(next);
        return clone(preset);
    }
    deletePreset(id) {
        const next = this.getState();
        if (!next.presets.some(preset => preset.id === id)) return next;
        if (next.presets.length === 1) throw Error('请至少保留一个提示词预设');
        next.presets = next.presets.filter(preset => preset.id !== id);
        return this.save(next);
    }
    selectPreset(id) {
        const next = this.getState();
        if (!next.presets.some(preset => preset.id === id)) throw Error('预设不存在');
        next.activePreset = id;
        return this.save(next);
    }
    previewPrompt(preset) {
        const state = preset ? { ...this.seen, activePreset: preset.id, presets: [clone(preset)] } : this.seen;
        return promptPlan(state, modelRules(state)).map(entry => entry.text).join('\n\n');
    }
    parse(text) {
        // 心声 and 电话 written the story's own way (*…* and the like, as the 配音预设 says) play as such.
        const formats = knownFormats(this.settings), marks = this.settings.presets.find(p => p.id === this.settings.activePreset)?.marks;
        for (const format of formats) { const lines = parseDialogue(text, format); if (lines.length) return { format, lines: withRoles(this.seen.routes, withMarks(text, lines, marks)) }; }
        return { format: formats[0], lines: [] };
    }
    #syncCustomKeyOrigins() {
        if (!this.providers?.customKeyOrigins) return;
        this.providers.customKeyOrigins.clear();
        const sets = this.settings?.connections?.custom?.configs?.presets || [];
        for (const p of sets) {
            const origin = String(p?.params?.keyOrigin || '').trim().toLowerCase();
            if (origin) this.providers.customKeyOrigins.set(p.id, origin);
        }
    }
    /** Binds the active custom set's keyOrigin to its current upstream origin (e.g. after saving a key or confirming domain change). */
    authorizeCustomKeyOrigin(setId = '') {
        this.assertOpen();
        const next = this.getState(), c = next.connections.custom, sets = c.configs;
        const id = setId || sets.active || CUSTOM_DEFAULT;
        const target = sets.presets.find(p => p.id === id);
        if (!target) throw Error('这套接口已经不在了');
        const origin = customUpstreamOrigin(target.params?.url);
        if (!origin) throw Error('请先填写有效的接口地址，再授权密钥域名');
        target.params.keyOrigin = origin;
        if (sets.active === id) c.params.keyOrigin = origin;
        this.save(next);
        this.balances.delete(`custom:${id}`);
        this.#syncCustomKeyOrigins();
        return { id, keyOrigin: origin };
    }
    /** Whitelist-rebuilt, credential-scrubbed export of a custom TTS preset definition. */
    exportCustomPreset(setId = '') {
        this.assertOpen();
        const c = this.settings.connections.custom, sets = c.configs;
        const id = setId || sets.active || CUSTOM_DEFAULT;
        const target = sets.presets.find(p => p.id === id);
        if (!target) throw Error('这套接口已经不在了');
        const knownSecrets = [...(this.providers.customKeys?.values() || []), ...(this.providers.keys?.values() || [])].flatMap(x => String(x || '').split('\n').filter(Boolean));
        return exportCustomPreset(target.params, { name: target.name, knownSecrets });
    }
    /** Pure validation preview of a community custom preset JSON (zero writes, zero network requests). */
    inspectCustomPresetImport(source) {
        this.assertOpen();
        const parsed = parseCustomPresetImport(source);
        const sets = this.settings.connections.custom.configs.presets;
        const matched = parsed.templateId ? sets.find(p => p.params?.templateId && p.params.templateId === parsed.templateId) : null;
        const activeSet = sets.find(p => p.id === this.customActive()) || sets[0];
        const previewSet = matched || activeSet;
        const hasKey = !!(previewSet && this.providers.customKeys.has(previewSet.id));
        const prevOrigin = previewSet ? (String(previewSet.params?.keyOrigin || '').trim().toLowerCase() || customUpstreamOrigin(previewSet.params?.url)) : '';
        const originChanged = !!(hasKey && prevOrigin && parsed.origin && prevOrigin !== parsed.origin);
        return {
            ...parsed,
            matchingSet: matched ? { id: matched.id, name: matched.name, version: String(matched.params?.templateVersion || '') } : null,
            activeSet: activeSet ? { id: activeSet.id, name: activeSet.name, hasKey, origin: prevOrigin } : null,
            originChanged,
            prevOrigin
        };
    }
    /**
     * Imports a declarative community preset JSON without issuing any network requests.
     * - mode 'update': replaces ONLY Preset Definition on targetSetId (or matching templateId), preserving User Override Layer & keyOrigin guard.
     * - mode 'new': creates a new isolated custom set.
     */
    importCustomPreset(source, { mode = 'auto', targetSetId = '' } = {}) {
        this.assertOpen();
        const parsed = parseCustomPresetImport(source);
        const next = this.getState(), c = next.connections.custom, sets = c.configs;
        let target = targetSetId ? sets.presets.find(p => p.id === targetSetId) : null;
        if (!target && mode !== 'new' && parsed.templateId) {
            target = sets.presets.find(p => p.params?.templateId && p.params.templateId === parsed.templateId) || null;
        }
        if (target && mode !== 'new') {
            const hasSavedKey = this.providers.customKeys.has(target.id);
            const applied = applyPresetDefinition(target.params, parsed.params, { hasSavedKey, preserveUserOverrides: true });
            target.params = { ...TTSParameters.defaults('custom'), ...applied.params };
            sets.active = target.id;
            c.params = clone(target.params);
            this.save(next);
            this.balances.delete(`custom:${target.id}`);
            this.#syncCustomKeyOrigins();
            return {
                mode: 'updated',
                set: this.customSetList().find(p => p.id === target.id),
                originChanged: applied.originChanged,
                prevOrigin: applied.prevOrigin,
                nextOrigin: applied.nextOrigin,
                warnings: parsed.warnings
            };
        }
        if (sets.presets.length >= CUSTOM_SETS_MAX) throw Error(`最多存 ${CUSTOM_SETS_MAX} 套接口`);
        const fresh = {
            id: crypto.randomUUID(),
            name: parsed.name || `接口 ${sets.presets.length + 1}`,
            params: { ...TTSParameters.defaults('custom'), ...parsed.params, voices: [], controlValues: '', keyOrigin: '' }
        };
        sets.presets.push(fresh);
        sets.active = fresh.id;
        c.params = clone(fresh.params);
        this.save(next);
        this.#syncCustomKeyOrigins();
        this.emit('keys', { engine: 'custom', configured: false });
        return {
            mode: 'created',
            set: this.customSetList().find(p => p.id === fresh.id),
            originChanged: false,
            prevOrigin: '',
            nextOrigin: parsed.origin,
            warnings: parsed.warnings
        };
    }
    /** Custom set balance/quota/usage query (cached 60s; never interferes with synthesis). */
    async customBalance(refresh = false, setId = '') {
        this.assertOpen();
        const id = setId || this.customActive();
        const c = this.settings.connections.custom;
        const params = c.configs.presets.find(p => p.id === id)?.params || c.params;
        if (!String(params?.balanceUrl || '').trim()) return { engine: 'custom', setId: id, kind: 'unsupported', note: '当前接口不支持余额查询' };
        if (!this.providers.customKeys.has(id) && /\{\{\s*(?:key|api_key)\s*\}\}/i.test([params.headers, params.balanceUrl].join('\n'))) return null;
        const cacheKey = `custom:${id}`;
        const cached = this.balances.get(cacheKey);
        if (!refresh && cached && Date.now() - cached.checkedAt < 60 * 1000) return clone(cached.value);
        const value = await this.providers.customBalance({ ...c, model: id });
        this.balances.set(cacheKey, { value, checkedAt: Date.now() });
        this.emit('balance', { engine: 'custom', setId: id, balance: clone(value) });
        return clone(value);
    }
    setKey(engine, key) {
        keyCheck(engine); if (!String(key).trim()) throw Error('请填写密钥，或使用清除密钥');
        // The text model: a stored list (from a backup) replaces every preset's key; a plain key is the active preset's.
        // 自己的接口: a stored list (from a backup) replaces every set's key; a plain key is the key of the set in use.
        if (engine === 'custom') {
            const bulk = String(key).includes('\t');
            const active = this.customActive();
            this.storeCustomKeys(bulk ? parseTextKeys(key) : new Map(this.providers.customKeys).set(active, validateKey('custom', key)));
            this.balances.delete(`custom:${active}`);
            if (!bulk) {
                const origin = customUpstreamOrigin(this.settings.connections.custom?.params?.url);
                if (origin && this.settings.connections.custom?.params?.keyOrigin !== origin) {
                    const next = this.getState(), c = next.connections.custom;
                    c.params.keyOrigin = origin;
                    const set = c.configs.presets.find(p => p.id === active);
                    if (set) set.params.keyOrigin = origin;
                    this.save(next);
                }
            }
            this.#syncCustomKeyOrigins();
            return;
        }
        if (engine === 'llm') { if (String(key).includes('\t')) this.storeTextKeys(parseTextKeys(key)); else this.setTextKey(this.settings.text.active, key); return; }
        if (engine === 'embed') { if (String(key).includes('\t')) this.storeEmbedKeys(parseTextKeys(key)); else this.setEmbedKey(this.settings.embed.active, key); return; }
        if (engine === 'brave') { this.braveKey = this.keyStore.save('brave', key); this.noteKeyChanged('brave'); this.emit('keys', { engine, configured: true }); return; }
        if (engine === 'nai' || engine === 'gpt') {
            this.assertImageIdle();
            const map = String(key).includes('\t') ? parseTextKeys(key) : new Map(this.imageKeys[engine]).set(this.settings.draw.connections[engine].active, validateKey(engine, key));
            this.storeImageKeys(engine, map); return;
        }
        const saved = this.keyStore.save(engine, key);
        if (SONG_KEYS.includes(engine)) { this.songKeys[engine] = saved; this.noteKeyChanged(engine); this.emit('keys', { engine, configured: true }); return; }
        this.providers.setKey(engine, saved); this.balances.delete(engine);
        this.noteKeyChanged(engine);
        this.emit('keys', { engine, configured: true });
    }
    /** Voice engines keep several keys: new ones are added after those saved (repeats once). Returns how many were new. */
    addKeys(engine, value) {
        engineCheck(engine);
        // 自己的接口: one key a set; a new one takes the place of the one saved.
        if (engine === 'custom') {
            const key = validateKey('custom', String(value ?? '').split(/\r?\n/).map(line => line.trim()).find(Boolean) || '');
            if (!key) throw Error('请填写密钥');
            if (this.providers.customKeys.get(this.customActive()) === key) throw Error('这个密钥已经保存过了');
            this.setKey('custom', key);
            return 1;
        }
        const fresh = validateKey(engine, value).split('\n').filter(Boolean);
        if (!fresh.length) throw Error('请填写密钥');
        const saved = this.savedKeys(engine), added = fresh.filter(key => !saved.includes(key));
        if (!added.length) throw Error(fresh.length > 1 ? '这些密钥都已经保存过了' : '这个密钥已经保存过了');
        this.setKey(engine, [...saved, ...added].join('\n'));
        return added.length;
    }
    /** Deletes one saved key by its place in the list (0-based); the last one deleted clears the engine's key. */
    removeKey(engine, index) {
        engineCheck(engine);
        if (engine === 'custom') { this.clearKey('custom'); return; }
        const saved = this.savedKeys(engine);
        if (!Number.isInteger(index) || !saved[index]) throw Error('这个密钥已经不在了');
        const [removed] = saved.splice(index, 1);
        this.dropKeyNote(engine, removed);
        if (saved.length) this.setKey(engine, saved.join('\n')); else this.clearKey(engine);
    }
    /**
     * The user picks the key to use: it is used at once and moved to the front of the list, so it is still the one used
     * after the page is opened again. The others keep their order and still take over when it is refused.
     */
    useKey(engine, index) {
        engineCheck(engine);
        if (engine === 'custom') return;
        const saved = this.savedKeys(engine), key = saved[index];
        if (!Number.isInteger(index) || !key) throw Error('这个密钥已经不在了');
        if (index > 0) this.setKey(engine, [key, ...saved.filter((_, i) => i !== index)].join('\n'));
        this.providers.useKey(engine, key); this.balances.delete(engine);
        this.emit('keys', { engine, configured: true });
    }
    savedKeys(engine) { return (this.providers.keys.get(engine) || '').split('\n').filter(Boolean); }
    /** Resolves one saved key (never exposed to UI) for note lookup / update. */
    #keyForNote(engine, selector = -1) {
        if (engine === 'llm') {
            const presetId = typeof selector === 'string' && selector ? selector : this.settings.text.active;
            return this.textKeys.get(presetId) || '';
        }
        if (engine === 'custom') return this.providers.customKeys.get(this.customActive()) || '';
        if (engine === 'embed') {
            const presetId = typeof selector === 'string' && selector ? selector : this.settings.embed.active;
            return this.embedKeys.get(presetId) || '';
        }
        if (engine === 'brave') return this.braveKey || '';
        if (engine === 'nai' || engine === 'gpt') return this.imageKeys[engine]?.get(this.settings.draw.connections[engine].active) || '';
        if (SONG_KEYS.includes(engine)) return this.songKeys[engine] || '';
        const saved = this.savedKeys(engine);
        if (Number.isInteger(selector) && selector >= 0) return saved[selector] || '';
        return this.providers.currentKey?.(engine) || saved[0] || '';
    }
    keyNoteFor(engine, key) {
        const fp = keyFingerprint(key);
        return fp ? String(this.settings.keyNotes?.[engine]?.[fp] || '') : '';
    }
    keyNote(engine, selector = -1) {
        keyCheck(engine);
        return this.keyNoteFor(engine, this.#keyForNote(engine, selector));
    }
    setKeyNote(engine, note = '', selector = -1) {
        keyCheck(engine);
        const key = this.#keyForNote(engine, selector);
        if (!key) throw Error('这个密钥还没保存或已经删掉了');
        const fp = keyFingerprint(key);
        const clean = String(note ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40);
        const next = this.getState();
        next.keyNotes ||= {};
        const bucket = { ...(next.keyNotes[engine] || {}) };
        if (clean) bucket[fp] = clean; else delete bucket[fp];
        if (Object.keys(bucket).length) next.keyNotes[engine] = bucket; else delete next.keyNotes[engine];
        this.save(next);
        this.emit('keys', { engine, configured: this.keyStatus(engine) });
        return clean;
    }
    dropKeyNote(engine, key) {
        const fp = keyFingerprint(key);
        if (!fp || !this.settings.keyNotes?.[engine]?.[fp]) return;
        const next = this.getState();
        if (next.keyNotes?.[engine]) {
            delete next.keyNotes[engine][fp];
            if (!Object.keys(next.keyNotes[engine]).length) delete next.keyNotes[engine];
            this.save(next);
        }
    }
    /** The saved keys of a voice engine as the phone shows them: last characters, optional note, in use, refused this time. Never the keys. */
    keyList(engine) {
        engineCheck(engine);
        if (engine === 'custom') {
            const key = this.providers.customKeys.get(this.customActive());
            const note = this.keyNoteFor('custom', key);
            return key ? [{ tail: hintTail(key), current: true, refused: false, ...(note ? { note } : {}) }] : [];
        }
        const saved = this.savedKeys(engine);
        return this.providers.keyList(engine).map((row, i) => {
            const note = this.keyNoteFor(engine, saved[i]);
            return note ? { ...row, note } : row;
        });
    }
    /** 自己的接口: the set in use. */
    customActive() { return this.settings.connections.custom?.configs?.active || CUSTOM_DEFAULT; }
    storeCustomKeys(map) { this.keyStore.save('custom', joinTextKeys(map)); this.providers.customKeys = map; this.noteKeyChanged('custom'); this.emit('keys', { engine: 'custom', configured: map.has(this.customActive()) }); }
    /** 自己的接口's sets as the card lists them: name, address, voices, key (its last characters), the one in use. */
    customSetList() {
        const sets = this.settings.connections.custom.configs;
        return sets.presets.map(p => { const key = this.providers.customKeys.get(p.id); return { id: p.id, name: p.name, current: p.id === sets.active, url: String(p.params.url || ''), service: String(p.params.service || ''), voices: (p.params.voices || []).length, configured: !!key, tail: hintTail(key) }; });
    }
    /** A set renamed ({id, name}), or with no id a new one, empty and in use from now on. */
    saveCustomSet({ id, name } = {}) {
        const next = this.getState(), c = next.connections.custom, sets = c.configs;
        if (id) {
            const set = sets.presets.find(p => p.id === id);
            if (!set) throw Error('这套接口已经不在了');
            const named = String(name ?? '').trim();
            if (!named || named.length > 40) throw Error('请填写名字（最多 40 字）');
            set.name = named;
            this.save(next);
            return this.customSetList().find(p => p.id === id);
        }
        if (sets.presets.length >= CUSTOM_SETS_MAX) throw Error(`最多存 ${CUSTOM_SETS_MAX} 套接口`);
        const fresh = { id: crypto.randomUUID(), name: String(name ?? '').trim().slice(0, 40) || `接口 ${sets.presets.length + 1}`, params: TTSParameters.defaults('custom') };
        sets.presets.push(fresh);
        sets.active = fresh.id;
        c.params = clone(fresh.params);
        this.save(next);
        this.emit('keys', { engine: 'custom', configured: false });
        return this.customSetList().find(p => p.id === fresh.id);
    }
    /** Another set in use from now on; the roles that follow the engine go with it. */
    selectCustomSet(id) {
        const next = this.getState(), c = next.connections.custom, set = c.configs.presets.find(p => p.id === id);
        if (!set) throw Error('这套接口已经不在了');
        if (c.configs.active === id) return;
        c.configs.active = id;
        c.params = clone(set.params);
        this.save(next);
        this.emit('keys', { engine: 'custom', configured: this.providers.customKeys.has(id) });
    }
    /** Deletes a set with its key; the roles that used it follow the one in use. */
    deleteCustomSet(id) {
        const next = this.getState(), c = next.connections.custom, sets = c.configs;
        if (!sets.presets.some(p => p.id === id)) throw Error('这套接口已经不在了');
        if (sets.presets.length < 2) throw Error('请至少保留一套接口');
        sets.presets = sets.presets.filter(p => p.id !== id);
        if (sets.active === id) { sets.active = sets.presets[0].id; c.params = clone(sets.presets[0].params); }
        for (const r of next.routes) { if (r.engine === 'custom' && r.model === id) r.model = ''; if (r.bindings?.custom?.model === id) r.bindings.custom.model = ''; }
        this.save(next);
        this.balances.delete(`custom:${id}`);
        if (this.providers.customKeys.has(id)) { const map = new Map(this.providers.customKeys); map.delete(id); this.storeCustomKeys(map); }
        else this.emit('keys', { engine: 'custom', configured: this.providers.customKeys.has(this.customActive()) });
    }
    /** The text model's keys, one per connection preset. */
    setTextKey(id, key) {
        if (!TEXT_PRESET_ID.test(String(id))) throw Error('文字模型预设无效');
        const value = [...parseTextKeys(String(key ?? '').replace(/\t/g, ' ')).values()][0];
        if (!value) throw Error('请填写密钥，或使用清除密钥');
        this.storeTextKeys(new Map(this.textKeys).set(id, value));
    }
    clearTextKey(id) { const map = new Map(this.textKeys); map.delete(id); this.storeTextKeys(map); }
    /** The last characters of a preset's key ('••••' for a key too short to show any), '' without one. */
    textKeyHint(id) { const key = this.textKeys.get(id); return hintTail(key); }
    storeTextKeys(map) { this.keyStore.save('llm', joinTextKeys(map)); this.textKeys = map; this.noteKeyChanged('llm'); this.emit('keys', { engine: 'llm', configured: map.has(this.settings.text.active) }); }
    /** Backward-compatible active embed preset key accessor. */
    get embedKey() { return this.embedKeys.get(this.settings?.embed?.active || 'default') || ''; }
    set embedKey(value) {
        const active = this.settings?.embed?.active || 'default';
        const clean = String(value ?? '').trim();
        if (clean) this.embedKeys.set(active, clean);
        else this.embedKeys.delete(active);
    }
    /** The embedding model's keys, one per connection preset. */
    setEmbedKey(id, key) {
        if (!EMBED_PRESET_ID.test(String(id))) throw Error('向量模型预设无效');
        const value = [...parseTextKeys(String(key ?? '').replace(/\t/g, ' ')).values()][0];
        if (!value) throw Error('请填写密钥，或使用清除密钥');
        this.storeEmbedKeys(new Map(this.embedKeys).set(id, value));
    }
    clearEmbedKey(id) { const map = new Map(this.embedKeys); map.delete(id); this.storeEmbedKeys(map); }
    embedKeyHint(id) { const key = this.embedKeys.get(id); return hintTail(key); }
    storeEmbedKeys(map) {
        const serialized = map.size === 1 && map.has('default') ? map.get('default') : joinTextKeys(map);
        this.keyStore.save('embed', serialized);
        this.embedKeys = map;
        this.noteKeyChanged('embed');
        this.emit('keys', { engine: 'embed', configured: map.has(this.settings.embed.active) });
    }
    clearKey(engine) {
        keyCheck(engine);
        if (engine === 'llm') { this.dropKeyNote('llm', this.textKeys.get(this.settings.text.active)); this.clearTextKey(this.settings.text.active); return; }
        if (engine === 'custom') {
            const active = this.customActive();
            this.dropKeyNote('custom', this.providers.customKeys.get(active));
            const map = new Map(this.providers.customKeys); map.delete(active);
            this.balances.delete(`custom:${active}`);
            if (this.settings.connections.custom?.params?.keyOrigin) {
                const next = this.getState(), c = next.connections.custom;
                c.params.keyOrigin = '';
                const set = c.configs.presets.find(p => p.id === active);
                if (set) set.params.keyOrigin = '';
                this.save(next);
            }
            this.storeCustomKeys(map);
            this.#syncCustomKeyOrigins();
            return;
        }
        if (engine === 'embed') { const active = this.settings.embed.active; this.dropKeyNote('embed', this.embedKeys.get(active)); this.clearEmbedKey(active); return; }
        if (engine === 'brave') { this.dropKeyNote('brave', this.braveKey); this.keyStore.save('brave', ''); this.braveKey = ''; this.noteKeyChanged('brave'); this.emit('keys', { engine, configured: false }); return; }
        if (engine === 'nai' || engine === 'gpt') { this.assertImageIdle(); const active = this.settings.draw.connections[engine].active; this.dropKeyNote(engine, this.imageKeys[engine]?.get(active)); const map = new Map(this.imageKeys[engine]); map.delete(active); this.storeImageKeys(engine, map); return; }
        if (SONG_KEYS.includes(engine)) { this.dropKeyNote(engine, this.songKeys[engine]); this.keyStore.save(engine, ''); delete this.songKeys[engine]; this.noteKeyChanged(engine); this.emit('keys', { engine, configured: false }); return; }
        for (const k of this.savedKeys(engine)) this.dropKeyNote(engine, k);
        this.keyStore.save(engine, '');
        this.providers.setKey(engine, ''); this.balances.delete(engine);
        this.noteKeyChanged(engine);
        this.emit('keys', { engine, configured: false });
    }
    /** What is left on a voice account (ElevenLabs credits, Fish API balance, or custom declarative balance); null without a key. Cached for a minute. */
    async voiceBalance(engine, refresh = false) {
        keyCheck(engine);
        if (engine === 'custom') return this.customBalance(refresh);
        if (!['eleven', 'fish'].includes(engine)) throw Error('这家引擎没有提供余额查询');
        if (!this.keyStatus(engine)) return null;
        const cached = this.balances.get(engine);
        if (!refresh && cached && Date.now() - cached.checkedAt < 60 * 1000) return clone(cached.value);
        const value = await this.providers.balance(engine, this.settings.connections[engine]);
        this.balances.set(engine, { value, checkedAt: Date.now() });
        this.emit('balance', { engine, balance: clone(value) });
        return clone(value);
    }
    /** The last 4 characters of the saved key ('' without one), so the user can tell which key is in use. */
    keyHint(engine) { keyCheck(engine); if (engine === 'custom') { const key = this.providers.customKeys.get(this.customActive()); return hintTail(key); } if (SONG_KEYS.includes(engine)) return hintTail(this.songKeys[engine]); if (engine === 'nai' || engine === 'gpt') return hintTail(this.imageKeys[engine].get(this.settings.draw.connections[engine].active)); if (engine === 'llm') return this.textKeyHint(this.settings.text.active); if (engine === 'embed') return this.embedKeyHint(this.settings.embed.active); if (engine === 'brave') return hintTail(this.braveKey); return hintTail(this.providers.currentKey(engine)); }
    /** For a voice engine with keys: how many, which one is in use (1-based) and how many were refused while this page is open. */
    keyPool(engine) { engineCheck(engine); return this.providers.keyPool(engine); }
    keyStatus(engine) { keyCheck(engine); return SONG_KEYS.includes(engine) ? !!this.songKeys[engine] : engine === 'nai' ? this.novelai.configured : engine === 'gpt' ? !!this.gptKey : engine === 'llm' ? this.textKeys.has(this.settings.text.active) : engine === 'embed' ? this.embedKeys.has(this.settings.embed.active) : engine === 'brave' ? !!this.braveKey : engine === 'custom' ? this.providers.customKeys.has(this.customActive()) : this.providers.keys.has(engine); }

    // ---------- 钱包 and 商城 ----------
    wallet() { return clone(this.settings.chat.wallet); }
    /** Money in (+) or out (-) of the wallet, with a line in its 明细. Out with too little left: code 'BROKE'. */
    walletMove(amount, { kind = 'topup', note = '', who = '' } = {}) {
        const value = cents(amount);
        if (!Number.isFinite(value) || value === 0) throw Error('金额无效');
        const next = this.getState(), w = next.chat.wallet;
        if (value < 0 && w.balance + value < -0.001) throw Object.assign(Error(`零钱不够了：还剩 ¥${yuan(w.balance)}，要 ¥${yuan(-value)}`), { code: 'BROKE' });
        w.balance = cents(w.balance + value);
        w.ledger.unshift({ id: crypto.randomUUID(), at: Date.now(), amount: value, kind: String(kind).slice(0, 20), note: String(note).slice(0, 60), who: String(who).slice(0, 40) });
        w.ledger.length = Math.min(w.ledger.length, WALLET_LIMITS.ledger);
        this.save(next);
        this.emit('wallet', { balance: this.settings.chat.wallet.balance });
        return this.wallet();
    }
    /** Buys a decoration once; it can then be put on in 个性装扮. */
    buyDecoration(kind, key) {
        const item = premiumOf(kind, key);
        if (!item) throw Error('商城里没有这件装扮');
        if (this.settings.chat.wallet.owned.includes(decorKey(kind, key))) return this.wallet();
        this.walletMove(-item[1], { kind: 'shop', note: DECOR_KINDS[kind] + ' · ' + item[0] });
        const next = this.getState();
        next.chat.wallet.owned.push(decorKey(kind, key));
        this.save(next);
        this.emit('wallet', {});
        return this.wallet();
    }
    /** A gift of the user's own in the shop (new, or changed by id). */
    saveGift(value) {
        const next = this.getState(), list = next.chat.wallet.gifts, gift = validateGift(normalizeGift(clone(value || {})));
        if (list.some(g => g.name === gift.name && g.id !== gift.id)) throw Error('已经有叫「' + gift.name + '」的礼物了');
        const index = list.findIndex(g => g.id === gift.id);
        if (index < 0) { if (list.length >= WALLET_LIMITS.gifts) throw Error('自定义礼物最多 ' + WALLET_LIMITS.gifts + ' 件'); list.push(gift); } else list[index] = gift;
        this.save(next);
        this.emit('wallet', {});
        return clone(gift);
    }
    deleteGift(id) {
        const next = this.getState();
        next.chat.wallet.gifts = next.chat.wallet.gifts.filter(g => g.id !== id);
        this.save(next);
        this.emit('wallet', {});
        return this.wallet();
    }
    /** The user sends a red packet, a transfer or a gift: paid from the wallet first, given back if it cannot be sent. */
    async sendPaid(threadId, message) {
        const thread = await this.chats.get(threadId);
        if (!thread) throw Error('这段聊天已不存在');
        let item = clone(message || {}), cost = 0, note = '';
        if (item.kind === 'gift') {
            const gift = shopGifts(this.settings.chat.wallet).find(g => g.id === item.giftId);
            if (!gift) throw Error('商城里没有这件礼物了');
            if (thread.type !== 'dm') throw Error('礼物只能在私聊里送');
            item = { from: 'me', kind: 'gift', gift: { name: gift.name, emoji: gift.emoji, price: gift.price }, text: String(item.text || '').slice(0, 60), state: 'sent' };
            cost = gift.price; note = gift.name;
        } else if (item.kind === 'redpacket' || item.kind === 'transfer') {
            const amount = money(item.amount);
            if (!amount) throw Error('金额无效');
            item = { from: 'me', kind: item.kind, amount, text: String(item.text || '').slice(0, 40), state: 'sent' };
            cost = Number(amount); note = item.text;
        } else throw Error('这条消息不用付钱');
        const kind = item.kind, who = thread.name;
        if (cost > 0) this.walletMove(-cost, { kind, note, who });
        try { return await this.chatMutate(threadId, () => this.chats.append(threadId, [item], { read: true })); }
        catch (error) { if (cost > 0) this.walletMove(cost, { kind: 'refund', note: (note || LEDGER_KINDS[kind]) + '（没发出去）', who }); throw error; }
    }
    /**
     * The user takes or turns down what a contact sent: a red packet (opened), a transfer (accepted or returned), a
     * gift (accepted or returned). Money taken goes into the wallet, a gift into 收到的礼物; a notice is left in the chat.
     */
    async takeSent(threadId, messageId, accept = true) {
        const thread = await this.chats.get(threadId), m = thread?.messages.find(x => x.id === messageId);
        if (!m || m.from === 'me' || !['redpacket', 'transfer', 'gift'].includes(m.kind)) throw Error('这条消息已不存在');
        if (m.state !== 'sent') return thread;
        const state = m.kind === 'redpacket' ? 'opened' : accept ? 'accepted' : 'returned';
        if (m.kind === 'redpacket' && !accept) throw Error('红包不能退还');
        await this.chatMutate(threadId, () => this.chats.updateMessage(threadId, messageId, { state, openedBy: 'me' }));
        if (accept && m.kind !== 'gift') this.walletMove(Number(m.amount), { kind: m.kind, note: m.text, who: m.from });
        if (accept && m.kind === 'gift') {
            const next = this.getState(), list = next.chat.wallet.received;
            list.unshift({ id: crypto.randomUUID(), at: Date.now(), from: m.from, name: m.gift.name, emoji: m.gift.emoji, note: m.text || '' });
            list.length = Math.min(list.length, WALLET_LIMITS.received);
            this.save(next);
            this.emit('wallet', {});
        }
        const text = { opened: '领取了{对方}的红包', accepted: m.kind === 'gift' ? '收下了{对方}的礼物' : '收下了{对方}的转账', returned: m.kind === 'gift' ? '退还了{对方}的礼物' : '退还了{对方}的转账' }[state];
        return this.chatMutate(threadId, () => this.chats.append(threadId, [{ from: 'me', kind: 'notice', target: m.from, text }], { read: true }));
    }

    // ---------- 保存到酒馆 ----------
    /** The tavern's user files: {read(name, {blob}), write(name, data), remove(name)}. Without it, syncing is off. */
    setSyncFiles(files) { this.syncFiles = files; }
    #syncMemory(value) {
        const key = 'st-iphonie-sync:' + this.settings.scope;
        if (value !== undefined) this.syncMemoryLocal = {key, value: clone(value), dirty: true};
        if (value === undefined && this.syncMemoryLocal?.key === key && this.syncMemoryLocal.dirty) return clone(this.syncMemoryLocal.value);
        try {
            const storage = this.syncStorage();
            if (value === undefined) { const read = JSON.parse(storage?.getItem(key) || 'null') || {}; this.syncMemoryLocal = {key, value: read, dirty: false}; return read; }
            if (storage) { storage.setItem(key, JSON.stringify(value)); this.syncMemoryLocal.dirty = false; }
        } catch { /* private window: this device starts from the tavern's copy again next time */ }
        return this.syncMemoryLocal?.key === key ? clone(this.syncMemoryLocal.value) : {};
    }
    #device() {
        try {
            const storage = this.syncStorage();
            let id = storage?.getItem('st-iphonie-device');
            if (!id) { id = crypto.randomUUID(); storage?.setItem('st-iphonie-device', id); }
            return id;
        } catch { return 'unknown'; }
    }
    /** Remembers deleted items (keys as in joinGone) so a sync does not bring them back from another device's copy. */
    noteGone(part, keys, after = 0) {
        const list = [...new Set((keys || []).map(String).filter(Boolean))];
        if (!list.length) return;
        const memory = this.#syncMemory(), parent = key => key.split('/')[0];
        const now = Math.max(Date.now(), after + 1, ...list.map(key => Math.max(memory.revived?.[part]?.[parent(key)] || 0, memory.observedRevived?.[part]?.[parent(key)] || 0, memory.restores?.[part]?.[parent(key)] || 0) + 1));
        const restores = clone(memory.restores || {});
        for (const key of list) if (restores[part]) delete restores[part][key];
        this.#syncMemory({ ...memory, restores, gone: joinGone([memory.gone, { [part]: Object.fromEntries(list.map(key => [key, now])) }], now) });
    }
    reviveSync(part, ids) {
        const memory = this.#syncMemory(), restores = clone(memory.restores || {});
        for (const id of new Set(ids.map(String))) {
            const times = Object.entries(memory.gone?.[part] || {}).filter(([key]) => key === id || key.startsWith(id + '/')).map(([, at]) => at + 1);
            (restores[part] ||= {})[id] = Math.max(Date.now(), (memory.revived?.[part]?.[id] || 0) + 1, (restores[part]?.[id] || 0) + 1, ...times);
        }
        this.#syncMemory({...memory, restores});
    }
    /** Runs a deletion of a part's items and remembers which went. */
    async dropping(part, list, task) {
        const before = new Set((await list()).map(x => String(x.id))), result = await task();
        for (const x of await list()) before.delete(String(x.id));
        this.noteGone(part, [...before]);
        return result;
    }
    syncStatus() {
        const { running, ...state } = this.syncState;
        const mem = this.#syncMemory();
        return clone({
            enabled: this.settings.sync.enabled,
            bookshelfFiles: this.settings.sync.bookshelfFiles !== false,
            phoneAppearance: this.settings.sync.phoneAppearance === true,
            keyVault: this.settings.sync.keyVault === true,
            hintDismissed: this.settings.sync.hintDismissed === true,
            available: !!this.syncFiles,
            parts: SYNC_PARTS,
            ...state,
            memoryAt: mem.savedAt || 0,
            vault: { ...this.vaultState, cryptoAvailable: vaultCryptoAvailable() },
        });
    }
    saveSync(patch) {
        const prev = this.settings.sync;
        const next = this.getState();
        next.sync = normalizeSync({ ...next.sync, ...(patch || {}) });
        const saved = this.save(next).sync;
        if (saved.enabled && (!prev.enabled || prev.bookshelfFiles !== saved.bookshelfFiles || prev.phoneAppearance !== saved.phoneAppearance)) this.scheduleSync(200);
        this.emit('sync', this.syncStatus());
        return saved;
    }
    /** Marks an engine key as changed locally so encrypted key vault syncs it when enabled. */
    noteKeyChanged(engine) {
        if (this.vaultApplying || this.closed) return;
        if (engine) this.vaultDirtyEngines.add(String(engine));
        if (!this.settings.sync.enabled || !this.settings.sync.keyVault || !this.syncFiles) return;
        this.vaultState.pendingPush = true;
        clearTimeout(this.vaultTimer);
        this.vaultTimer = setTimeout(() => { this.syncKeyVaultNow().catch(() => {}); }, 1500);
        this.vaultTimer.unref?.();
        this.emit('sync', this.syncStatus());
    }
    #clearEngineKeys(engine) {
        if (engine === 'llm') { this.storeTextKeys(new Map()); return; }
        if (engine === 'custom') { this.storeCustomKeys(new Map()); return; }
        if (engine === 'nai' || engine === 'gpt') { this.storeImageKeys(engine, new Map()); return; }
        this.clearKey(engine);
    }
    async #applyVaultKeys(keys, { replace = false } = {}) {
        const clean = cleanVaultKeys(keys);
        const applied = [];
        this.vaultApplying = true;
        try {
            if (replace) {
                for (const engine of KEY_ENGINES) {
                    if (!Object.hasOwn(clean, engine) && this.keyStore.load().has(engine)) this.#clearEngineKeys(engine);
                }
            }
            for (const [engine, value] of Object.entries(clean)) {
                this.setKey(engine, value);
                applied.push(engine);
            }
            await this.keyStore.flush?.({ strict: true, engines: applied });
        } finally {
            this.vaultApplying = false;
        }
        return applied;
    }
    async #readRemoteKeyVault() {
        if (!this.syncFiles) return null;
        const raw = await this.syncFiles.read(KEY_VAULT_FILE);
        if (raw === null || raw === undefined || !String(raw).trim()) return null;
        return parseKeyVault(raw);
    }
    /** Inspects whether an encrypted key vault exists in the tavern without modifying local keys. */
    async inspectKeyVault() {
        this.assertOpen();
        if (!this.syncFiles) return this.syncStatus().vault;
        try {
            const doc = await this.#readRemoteKeyVault();
            const material = await this.keyStore.loadVaultMaterial?.().catch(() => null);
            if (!doc) {
                this.vaultState = { ...this.vaultState, hasRemote: false, needsUnlock: false, passwordChanged: false, remote: null, error: '', unlocked: Boolean(material) };
            } else {
                const meta = inspectKeyVaultDoc(doc);
                const matches = materialMatchesDoc(material, doc);
                this.vaultState = {
                    ...this.vaultState,
                    hasRemote: true,
                    remote: meta,
                    unlocked: matches,
                    passwordChanged: Boolean(material && !matches),
                    needsUnlock: !matches && meta.count > 0,
                    error: '',
                };
            }
        } catch (error) {
            this.vaultState = { ...this.vaultState, error: error?.message || '无法读取酒馆加密密钥' };
        }
        this.emit('sync', this.syncStatus());
        return this.syncStatus().vault;
    }
    /** Turns on encrypted key vault sync with a master password. Never overwrites a remote vault encrypted with a different password. */
    async enableKeyVault(password) {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能加密同步密钥');
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.vaultTimer);
        const remote = await this.#readRemoteKeyVault();
        const localKeys = cleanVaultKeys(this.keyStore.load());
        let material, mergedKeys = localKeys, restored = 0;
        if (remote) {
            let opened;
            try { opened = await openKeyVault(remote, password); }
            catch (error) {
                if (error?.code === 'WRONG_PASSWORD') throw Error('酒馆里已存在用其他主密码加密的密钥。请先输入原主密码解锁，或先删除酒馆里的旧加密密钥后再重新设置。');
                throw error;
            }
            material = opened.material;
            mergedKeys = { ...opened.keys, ...localKeys };
            const missingLocally = Object.fromEntries(Object.entries(opened.keys).filter(([engine]) => !Object.hasOwn(localKeys, engine)));
            if (Object.keys(missingLocally).length) restored = (await this.#applyVaultKeys(missingLocally, { replace: false })).length;
        } else {
            material = await deriveVaultMaterial(password);
        }
        await this.keyStore.saveVaultMaterial?.(material);
        const doc = await sealKeyVault(mergedKeys, material, { device: this.#device(), deviceName: this.syncDeviceName || '' });
        await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
        const mem = this.#syncMemory();
        this.#syncMemory({ ...mem, vaultAt: doc.updatedAt });
        this.vaultDirtyEngines.clear();
        const meta = inspectKeyVaultDoc(parseKeyVault(doc));
        this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: doc.updatedAt, remote: meta };
        const next = this.getState();
        next.sync = normalizeSync({ ...next.sync, enabled: true, keyVault: true });
        this.save(next);
        this.emit('sync', this.syncStatus());
        return { count: Object.keys(mergedKeys).length, restored, status: this.syncStatus() };
    }
    /** Unlocks the encrypted key vault from the tavern with the master password and restores keys into this browser. */
    async unlockKeyVault(password, { mode = 'merge' } = {}) {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能恢复加密密钥');
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.vaultTimer);
        const remote = await this.#readRemoteKeyVault();
        if (!remote) throw Error('酒馆里还没有加密保存的密钥');
        const { keys, material } = await openKeyVault(remote, password);
        const replace = mode === 'replace';
        const localBefore = cleanVaultKeys(this.keyStore.load());
        const applied = await this.#applyVaultKeys(keys, { replace });
        await this.keyStore.saveVaultMaterial?.(material);
        let syncedAt = remote.updatedAt;
        let finalMeta = inspectKeyVaultDoc(remote);
        // If merge kept extra local keys that weren't in remote, push the merged vault back once.
        const extraLocal = !replace && Object.keys(localBefore).some(engine => !Object.hasOwn(keys, engine));
        if (extraLocal) {
            const merged = cleanVaultKeys(this.keyStore.load());
            const doc = await sealKeyVault(merged, material, { device: this.#device(), deviceName: this.syncDeviceName || '' });
            await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
            syncedAt = doc.updatedAt;
            finalMeta = inspectKeyVaultDoc(parseKeyVault(doc));
        }
        const mem = this.#syncMemory();
        this.#syncMemory({ ...mem, vaultAt: syncedAt });
        this.vaultDirtyEngines.clear();
        this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt, remote: finalMeta };
        if (!this.settings.sync.keyVault) {
            const next = this.getState();
            next.sync = normalizeSync({ ...next.sync, keyVault: true });
            this.save(next);
        }
        this.emit('sync', this.syncStatus());
        return { restored: applied.length, engines: applied, status: this.syncStatus() };
    }
    /** Re-encrypts all local keys under a new master password with a fresh salt and uploads to the tavern. */
    async changeKeyVaultPassword(newPassword) {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能更改加密密钥主密码');
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        const remote = await this.#readRemoteKeyVault();
        const existingMaterial = await this.keyStore.loadVaultMaterial?.().catch(() => null);
        if (remote && !materialMatchesDoc(existingMaterial, remote) && remote.engines.length > 0) {
            throw Error('请先输入当前主密码恢复酒馆里的密钥，再更改主密码（或先删除酒馆里的旧加密密钥）');
        }
        clearTimeout(this.vaultTimer);
        const material = await deriveVaultMaterial(newPassword);
        const localKeys = cleanVaultKeys(this.keyStore.load());
        const doc = await sealKeyVault(localKeys, material, { device: this.#device(), deviceName: this.syncDeviceName || '' });
        await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
        await this.keyStore.saveVaultMaterial?.(material);
        const mem = this.#syncMemory();
        this.#syncMemory({ ...mem, vaultAt: doc.updatedAt });
        this.vaultDirtyEngines.clear();
        this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: doc.updatedAt, remote: inspectKeyVaultDoc(parseKeyVault(doc)) };
        this.emit('sync', this.syncStatus());
        return { count: Object.keys(localKeys).length, status: this.syncStatus() };
    }
    /** Turns off encrypted key vault sync (and optionally removes st-iphonie-keys.json from the tavern). Local keys stay untouched. */
    async disableKeyVault({ removeRemote = false } = {}) {
        this.assertOpen();
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.vaultTimer);
        await this.keyStore.clearVaultMaterial?.();
        if (removeRemote && this.syncFiles) await this.syncFiles.remove(KEY_VAULT_FILE).catch(() => {});
        this.vaultDirtyEngines.clear();
        const next = this.getState();
        next.sync = normalizeSync({ ...next.sync, keyVault: false });
        this.save(next);
        this.vaultState = { ...this.vaultState, busy: false, unlocked: false, pendingPush: false, passwordChanged: false, error: '', ...(removeRemote ? { hasRemote: false, needsUnlock: false, remote: null, syncedAt: 0 } : {}) };
        this.emit('sync', this.syncStatus());
        return this.syncStatus();
    }
    /** Removes only st-iphonie-keys.json from the tavern; local keys stay untouched. */
    async clearKeyVault() {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能删除酒馆里的加密密钥');
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.vaultTimer);
        await this.syncFiles.remove(KEY_VAULT_FILE);
        await this.keyStore.clearVaultMaterial?.();
        this.vaultDirtyEngines.clear();
        const mem = this.#syncMemory();
        delete mem.vaultAt;
        this.#syncMemory(mem);
        this.vaultState = { busy: false, unlocked: false, hasRemote: false, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: 0, remote: null };
        this.emit('sync', this.syncStatus());
        return this.syncStatus();
    }
    /** Background/manual sync of st-iphonie-keys.json. Never blocks or breaks normal data sync. */
    async syncKeyVaultNow({ pullOnly = false } = {}) {
        if (this.closed || !this.syncFiles) return this.syncStatus().vault;
        if (this.vaultRunning) return this.vaultRunning;
        clearTimeout(this.vaultTimer);
        this.vaultRunning = (async () => {
            this.vaultState = { ...this.vaultState, busy: true, error: '' };
            try {
                const remote = await this.#readRemoteKeyVault();
                const material = await this.keyStore.loadVaultMaterial?.().catch(() => null);
                const enabled = this.settings.sync.enabled && this.settings.sync.keyVault;
                const mem = this.#syncMemory();
                const lastVaultAt = Number(mem.vaultAt) || 0;
                if (!remote) {
                    if (enabled && material && !pullOnly) {
                        const localKeys = cleanVaultKeys(this.keyStore.load());
                        const doc = await sealKeyVault(localKeys, material, { device: this.#device(), deviceName: this.syncDeviceName || '' });
                        await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
                        this.#syncMemory({ ...this.#syncMemory(), vaultAt: doc.updatedAt });
                        this.vaultDirtyEngines.clear();
                        this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: doc.updatedAt, remote: inspectKeyVaultDoc(parseKeyVault(doc)) };
                    } else {
                        this.vaultState = { ...this.vaultState, busy: false, hasRemote: false, needsUnlock: false, passwordChanged: false, remote: null, unlocked: Boolean(material) };
                    }
                    return this.syncStatus().vault;
                }
                const meta = inspectKeyVaultDoc(remote);
                const matches = materialMatchesDoc(material, remote);
                if (!matches) {
                    this.vaultState = {
                        ...this.vaultState,
                        busy: false,
                        unlocked: false,
                        hasRemote: true,
                        remote: meta,
                        passwordChanged: Boolean(material),
                        needsUnlock: meta.count > 0,
                        error: '',
                    };
                    return this.syncStatus().vault;
                }
                // Matching cached non-extractable CryptoKey: decrypt & sync bidirectionally.
                const { keys: remoteKeys } = await openKeyVault(remote, material);
                const localKeys = cleanVaultKeys(this.keyStore.load());
                const remoteNewer = remote.updatedAt > lastVaultAt;
                const localDirty = this.vaultDirtyEngines.size > 0 || this.vaultState.pendingPush;
                if (remoteNewer && !localDirty) {
                    const same = JSON.stringify(Object.entries(localKeys).sort()) === JSON.stringify(Object.entries(remoteKeys).sort());
                    if (!same) await this.#applyVaultKeys(remoteKeys, { replace: lastVaultAt > 0 });
                    this.#syncMemory({ ...this.#syncMemory(), vaultAt: remote.updatedAt });
                    this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: remote.updatedAt, remote: meta };
                } else if (enabled && !pullOnly && (localDirty || (remoteNewer && localDirty))) {
                    let target = localKeys;
                    if (remoteNewer) {
                        target = { ...remoteKeys };
                        for (const engine of this.vaultDirtyEngines) {
                            if (Object.hasOwn(localKeys, engine)) target[engine] = localKeys[engine];
                            else delete target[engine];
                        }
                        await this.#applyVaultKeys(target, { replace: true });
                    }
                    const doc = await sealKeyVault(target, material, { device: this.#device(), deviceName: this.syncDeviceName || '' });
                    await this.syncFiles.write(KEY_VAULT_FILE, JSON.stringify(doc));
                    this.#syncMemory({ ...this.#syncMemory(), vaultAt: doc.updatedAt });
                    this.vaultDirtyEngines.clear();
                    this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: false, error: '', syncedAt: doc.updatedAt, remote: inspectKeyVaultDoc(parseKeyVault(doc)) };
                } else {
                    this.vaultState = { busy: false, unlocked: true, hasRemote: true, needsUnlock: false, passwordChanged: false, pendingPush: localDirty, error: '', syncedAt: Math.max(lastVaultAt, remote.updatedAt), remote: meta };
                }
                return this.syncStatus().vault;
            } catch (error) {
                this.vaultState = { ...this.vaultState, busy: false, error: error?.message || '加密密钥同步失败' };
                return this.syncStatus().vault;
            } finally {
                this.vaultRunning = null;
                if (!this.closed) this.emit('sync', this.syncStatus());
            }
        })();
        return this.vaultRunning;
    }
    /** Syncs soon (changes come in bursts: a chat reply is several writes). */
    scheduleSync(delay = 4000) {
        if (this.backupRestoring) return;
        if (!this.settings.sync.enabled || !this.syncFiles || this.closed) return;
        clearTimeout(this.syncTimer);
        this.syncState.pending = true;
        if (this.syncState.busy) return;
        this.syncTimer = setTimeout(() => { this.syncNow().catch(() => {}); }, delay);
    }
    /** Deletes the phone's copy in the tavern (this device keeps everything); the next sync starts from scratch. */
    async clearSyncFiles() {
        this.assertOpen();
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能删除酒馆里的那份');
        if (this.syncState.running) await this.syncState.running.catch(() => {});
        if (this.vaultRunning) await this.vaultRunning.catch(() => {});
        clearTimeout(this.syncTimer);
        clearTimeout(this.vaultTimer);
        const removed = await removeSync(this.syncFiles);
        this.#syncMemory({});
        this.syncState = { ...this.syncState, pending: false, error: '', lastAt: 0, remote: null, lastResult: null };
        this.vaultState = { ...this.vaultState, busy: false, hasRemote: false, needsUnlock: false, passwordChanged: false, pendingPush: false, remote: null, syncedAt: 0, error: '' };
        this.emit('sync', this.syncStatus());
        return removed;
    }
    /** One sync with the tavern: takes what changed there, writes what changed here. */
    async syncNow({ deviceName = '' } = {}) {
        this.assertOpen();
        if (this.backupRestoring) { await this.backupRestoring; return this.syncNow({deviceName}); }
        if (!this.syncFiles) throw Error('在酒馆里打开小手机时才能保存到酒馆');
        if (this.syncState.busy) return this.syncState.running;
        clearTimeout(this.syncTimer);
        const stores = {
            read: async part => part === 'bookshelf' ? this.syncBookshelfRows() : part === 'paint' ? (await this.paintRows()).filter(work => !tooBigToSync(work)) : PART_KINDS[part] ? this.partRows(part) : part === 'chats' ? this.chats.exportThreads() : part === 'moments' ? this.moments.exportPosts() : part === 'memories' ? this.exportChatMemories() : part === 'assistant' ? this.exportAssistantThreads() : (await this.library.exportRows([part]))[part],
            write: async (part, items, options) => {
                if (part === 'chats') await this.chats.importThreads(items, options);
                else if (part === 'moments') await this.moments.importPosts(items, options);
                else if (part === 'memories') await this.importChatMemories(items, {...options, notifySync: false});
                else if (part === 'assistant') await this.importAssistantThreads(items, {...options, notifySync: false});
                else if (part === 'bookshelf') await this.putBookshelfSyncRows(items, options);
                else if (part === 'paint') {
                    // What came from the tavern is a file of layers: opened before the store's transaction starts.
                    const opened = await Promise.all(items.map(async row => row.blob ? { ...row, ...withBlobs(JSON.parse(await row.blob.text())), blob: undefined } : row));
                    await this.paintWorks.importWorks(opened, { ...options, skip: tooBigToSync });
                }
                else if (PART_KINDS[part]) await this.putPartRows(part, items, options);
                else await this.library.importRows({ [part]: items }, options);
            },
            fileBlob: async (part, row) => {
                if (part === 'bookshelf') return row.blob || (await this.bookshelf.files.get(row.id))?.blob || null;
                if (part !== 'paint') return row.blob;
                const work = await this.paintWorks.get(row.id);
                return new Blob([await rowJSON({ thumb: work?.thumb ?? row.thumb, layers: work?.layers || [] })], { type: 'application/json' });
            },
        };
        this.syncState = { ...this.syncState, busy: true, pending: false, error: '' };
        this.emit('sync', this.syncStatus());
        this.syncState.running = (async () => {
            try {
                const syncParts = this.settings.sync.phoneAppearance ? [...Object.keys(SYNC_PARTS), 'phone'] : Object.keys(SYNC_PARTS);
                const result = await runSync({ stores, files: this.syncFiles, memory: this.#syncMemory(), readGone: () => this.#syncMemory().gone, readRestores: () => this.#syncMemory().restores,
                    onRevived: (revived, gone, observedRevived) => { const current = this.#syncMemory(); this.#syncMemory({...current, revived: joinGone([current.revived, revived]), gone: joinGone([current.gone, gone]), observedRevived}); },
                    onPartApplied: (part, versions) => { const current = this.#syncMemory(); this.#syncMemory({...current, revived: joinGone([current.revived, {[part]: versions}])}); },
                    device: this.#device(), deviceName: deviceName || this.syncDeviceName || '', parts: syncParts });
                // Deletions made while it ran are kept too.
                const prevMem = this.#syncMemory();
                this.#syncMemory({ ...result.memory, ...(prevMem.vaultAt ? { vaultAt: prevMem.vaultAt } : {}), gone: joinGone([result.memory.gone, prevMem.gone]), revived: joinGone([result.memory.revived, prevMem.revived]) });
                const preferences = [...result.pulled, ...result.merged].some(p => p === 'photos' || p === 'phone') ? await this.getPhone() : null;
                this.syncState = { ...this.syncState, error: '', lastAt: Date.now(), remote: result.remote, lastResult: { pulled: result.pulled, pushed: result.pushed, merged: result.merged } };
                // Only these refresh notifications came from syncing. User writes during network waits stay dirty.
                for (const part of [...result.pulled, ...result.merged]) {
                    if (part === 'vibes') await this.loadVibes();
                    if (part === 'references') await this.loadReferences();
                    this.syncApplying = true;
                    try {
                        if (part === 'chats') this.emit('chat', { threadId: '' });
                        else if (part === 'moments') this.emit('moments', {});
                        else if (part === 'memories') this.emit('memory', {threadId: '', reset: true});
                        else if (part === 'assistant') this.emit('assistant', {threadId: '', restored: true});
                        else if (part === 'vibes') this.emit('draw', { vibes: true });
                        else if (part === 'references' || part === 'phone') {}
                        else if (PART_KINDS[part] || part === 'paint' || part === 'bookshelf') this.partsChanged(part);
                        else this.emit('library', { collection: part });
                    } finally { this.syncApplying = false; }
                }
                if (preferences) {
                    this.player.setVolume(preferences.volume);
                    this.syncApplying = true;
                    try { this.emit('phone', { preferences }); } finally { this.syncApplying = false; }
                }
                // Check / sync encrypted key vault safely without failing data sync.
                await this.syncKeyVaultNow({ pullOnly: !this.settings.sync.keyVault }).catch(() => {});
                return clone(result);
            } catch (error) {
                this.syncState = { ...this.syncState, busy: false, error: error.message || '同步失败' };
                throw error;
            } finally {
                this.syncApplying = false;
                this.syncState.busy = false;
                delete this.syncState.running;
                if (this.syncState.pending) this.scheduleSync(200);
                this.emit('sync', this.syncStatus());
            }
        })();
        return this.syncState.running;
    }

    // ---------- 文字模型 ----------
    /** Text model options: {source:'tavern'|'custom', url, model, temperature, maxTokens}. */
    /** The text settings with a change applied: presets, active and source as given; url, model, temperature, maxTokens and name edit the preset in use. */
    textWith(patch) {
        const p = patch && typeof patch === 'object' ? patch : {};
        const text = normalizeText({ ...this.settings.text, ...Object.fromEntries(['source', 'active', 'presets'].filter(key => key in p).map(key => [key, clone(p[key])])) });
        const active = text.presets.find(x => x.id === text.active);
        for (const key of ['name', 'url', 'model', 'temperature', 'maxTokens', 'thinking', 'stream', 'proxy', 'profile']) if (key in p) active[key] = p[key];
        return normalizeText(text);
    }
    saveText(patch) {
        const next = this.getState();
        next.text = this.textWith(patch);
        // A deleted preset takes its key with it.
        const ids = new Set(next.text.presets.map(x => x.id)), kept = new Map([...this.textKeys].filter(([id]) => ids.has(id)));
        const saved = this.save(next).text;
        if (kept.size !== this.textKeys.size) this.storeTextKeys(kept);
        const active = activeText(saved);
        if (active.source === 'custom' && active.url && active.model) rememberRecentModel(active.url, active.model, 'chat');
        return saved;
    }
    /**
     * Writes phone text (chat, 朋友圈, calls, picture plans) with the chosen model. context: the tavern context, used
     * when the source is the tavern's model. request: {prompt, responseLength?, ...} as for generateRaw.
     */
    /** signal: the request is let go (停止回复). Kept out of the request log, which keeps copies of the request. */
    async generateText(context, { use = 'other', signal, storyTrace, textPresetId = '', ...request }) {
        const active = activeText(this.settings.text);
        const overridePreset = textPresetId
          ? (this.settings.text?.presets || []).find(p => p && p.id === textPresetId)
          : null;
        const current = overridePreset ? { source: 'custom', ...overridePreset } : active;
    let result;
    if (storyTrace) {
      const route = current.source !== 'custom' ? '酒馆主模型' : current.profile ? '连接配置' : current.proxy ? '酒馆转发' : '小手机直连';
      const log = this.requestLog, trace = storyTrace;
      const start = params => {
        if (trace.id) trace.onRetry?.();
        if (trace.id) log.annotate(trace.id, {generation:'没有返回正文，切换请求方式'}, true);
        trace.id = log.add('剧情 · ' + (trace.label || trace.kind), {taskId:trace.taskId, route, model:current.model, attempt:(trace.attempt = (trace.attempt || 0) + 1), ...params});
      };
      if (current.source !== 'custom') start(request);
      try {
        result = await this.generateTextRaw(context, request, signal, true, {trace, start, route}, current);
        const meta = result?.meta;
        trace.model = meta?.reportedModel || trace.model || current.model;
        trace.finish = meta?.finish || trace.finish;
        trace.tokens = meta?.tokens || trace.tokens;
        if (['length','max_tokens','MAX_TOKENS'].includes(trace.finish)) throw Object.assign(Error('模型输出达到上限，未写入。'), {code:'output_limit'});
        log.annotate(trace.id, {answer:result?.text ?? result, finish_reason:trace.finish ?? null, usage:trace.tokens ?? null});
      } catch (error) {
        log.annotate(trace.id, {error:error.message}, true);
        throw error;
      }
    } else result = await this.requestLog.run('文字模型', {source: current.source, model: current.model, ...(current.proxy ? {proxy: true} : {}), ...(current.profile ? {profile: current.profile} : {}), ...(overridePreset ? {preset: overridePreset.name} : {}), ...request}, () => this.generateTextRaw(context, {...request, background: ['moments','forum'].includes(use)}, signal, use === 'chat', undefined, current));
        const answer = typeof result === 'object' && result !== null ? String(result.text || '').trimEnd() + (/^(length|max_tokens|MAX_TOKENS)$/.test(result.meta?.finish || '') ? '（回复达到长度上限，末句可能未写完）' : '') : result;
        this.ledger.text(use, request.prompt, answer);
        return answer;
    }
    async generateTextRaw(context, request, signal, details = false, story, textOverride = null) {
        const text = textOverride || activeText(this.settings.text);
        if (text.source === 'custom') {
            if (text.profile) return tavernProfileRequest({ context, text, prompt: request.prompt, responseLength: request.responseLength, signal, details, onRequest:story?.start });
            return customRequest({ text, key: this.textKeys.get(text.id) || '', prompt: request.prompt, responseLength: request.responseLength, fetch: story ? this.requestLog.fetch(this.rawTextFetch, "剧情 · " + (story.trace.label || story.trace.kind), {trace:story.trace, context:{route:story.route}}) : this.textFetch, signal, details });
        }
        if (!context?.generateRaw) throw Error('当前酒馆版本不支持后台生成');
        const valid = this.spaceGuard(), visit = this.space;
        return (this.textTasks ||= new TextTasks()).run(() => this.generateTavernText(context, request, story, signal), {signal, background: request.background === true, valid: () => !this.closed && this.space === visit && valid()});
    }
    async waitForTavernIdle(context, { signal, maxWaitMs = 90000, pollMs = 250 } = {}) {
        const busy = () => Boolean(context && (
            context.is_send_press === true
            || context.is_generating === true
            || context.isGenerating === true
            || (context.streamingProcessor && !context.streamingProcessor.isFinished)
        ));
        if (!busy()) return;
        const abortError = () => Object.assign(Error('已停止'), { name: 'AbortError' });
        if (signal?.aborted) throw abortError();
        const deadline = Date.now() + Math.max(1000, Number(maxWaitMs) || 90000);
        const source = context?.eventSource;
        const endEvents = [context?.eventTypes?.GENERATION_ENDED, context?.eventTypes?.GENERATION_STOPPED].filter(Boolean);
        await new Promise((resolve, reject) => {
            let timer = null;
            let done = false;
            const cleanup = () => {
                if (timer) { clearTimeout(timer); timer = null; }
                signal?.removeEventListener?.('abort', onAbort);
                if (source?.removeListener) for (const ev of endEvents) source.removeListener(ev, onEvent);
            };
            const finish = (err = null) => {
                if (done) return;
                done = true;
                cleanup();
                if (err) reject(err);
                else resolve();
            };
            const onAbort = () => finish(abortError());
            const check = () => {
                if (done) return;
                if (signal?.aborted || this.closed) { finish(abortError()); return; }
                if (!busy() || Date.now() >= deadline) { finish(); return; }
                timer = setTimeout(check, pollMs);
            };
            const onEvent = () => {
                if (!done && !busy()) finish();
            };
            signal?.addEventListener?.('abort', onAbort, { once: true });
            if (source?.on) for (const ev of endEvents) source.on(ev, onEvent);
            timer = setTimeout(check, pollMs);
        });
    }
    async generateTavernText(context, request, story, signal) {
        // The chat-completion request the tavern builds is kept, so an empty answer can be asked again as a stream:
        // "假流式" channels only answer streamed requests, and the tavern's background generation never streams.
        // A length the task asks for replaces the tavern's own for that request: the tavern's, when longer, is kept.
        const {background, waitForIdle, allowDuringGeneration, ...localRequest} = request;
        request = localRequest;
        if (waitForIdle === true && !allowDuringGeneration) {
            await this.waitForTavernIdle(context, { signal });
        }
        const own = context?.mainApi === 'openai' ? context.chatCompletionSettings?.openai_max_tokens : 0;
        const outgoing=tavernTextRequest(request.responseLength ? {...request, responseLength: answerRoom(request.responseLength, own)} : request);
        const source = context.eventSource, event = context.eventTypes?.CHAT_COMPLETION_SETTINGS_READY, last = JSON.stringify(asMessages(outgoing.prompt).at(-1)?.content ?? '');
        let payload = null;
        const keep = data => { if (!payload && data?.type === 'quiet' && JSON.stringify(data.messages?.at?.(-1)?.content ?? '') === last) { payload = clone(data); if (story) { story.trace.model = data.model; this.requestLog.annotate(story.trace.id, {outgoing:data}); return; } const id = this.requestLog.add('酒馆最终请求', data); this.requestLog.finish(id, {state: '已交给酒馆发送'}); } };
        if (source?.on && event) source.on(event, keep);
        let empty = false;
        this.ownTavernRawCount = (this.ownTavernRawCount || 0) + 1;
        try {
            const text = await context.generateRaw(outgoing);
            if (String(text ?? '').trim() || !payload) return text;
            empty = true;
        } catch (error) {
            if (!payload || !/no message generated|empty/i.test(String(error?.message || ''))) throw error;
            empty = true;
        } finally {
            this.ownTavernRawCount = Math.max(0, (this.ownTavernRawCount || 1) - 1);
            source?.removeListener?.(event, keep);
        }
    if (empty && story) {
      this.requestLog.annotate(story.trace.id, {generation:'空回复'}, true);
      story.trace.retry = '普通请求为空，改用流式';
      return this.streamTavern(context, payload, this.requestLog.fetch(this.rawTextFetch, '剧情 · ' + (story.trace.label || story.trace.kind), {trace:story.trace}));
    }
        if (empty) { const id = this.requestLog.add('文字模型重试', {reason: '普通请求为空，改用流式'}, 'warn'); this.requestLog.finish(id, {retry: true}); return this.streamTavern(context, payload); }
    }
    /** Sends the tavern's chat-completion request again with streaming on, and reads the whole answer. */
    async streamTavern(context, payload, send = this.textFetch) {
        if (typeof context.getRequestHeaders !== 'function') throw Error('模型没有返回内容');
        let response;
        try { response = await send('/api/backends/chat-completions/generate', { method: 'POST', headers: context.getRequestHeaders(), cache: 'no-cache', body: JSON.stringify({ ...payload, stream: true }) }); }
        catch { throw Error('模型没有返回内容，改用流式请求也没连上'); }
        if (!response.ok) throw Error(`模型没有返回内容，改用流式请求也失败了（HTTP ${response.status}）`);
        const text = await streamText(response);
        if (!text.trim()) throw Error('模型没有返回内容（普通请求和流式请求都试过了）');
        return text;
    }
    // ---------- 向量模型 and 记忆 ----------
    embedWith(patch) {
        const p = patch && typeof patch === 'object' ? patch : {};
        const { url: _u, model: _m, limits: _l, extraParams: _ep, ...baseEmbed } = this.settings.embed || {};
        const embed = normalizeEmbed({
            ...baseEmbed,
            ...Object.fromEntries(['enabled', 'active', 'presets'].filter(key => key in p).map(key => [key, clone(p[key])])),
        });
        if (!('presets' in p)) {
            const active = embed.presets.find(x => x.id === embed.active);
            for (const key of ['name', 'url', 'model', 'limits', 'extraParams']) if (key in p) active[key] = clone(p[key]);
        }
        return normalizeEmbed(embed);
    }
    saveEmbed(patch) {
        const next = this.getState();
        next.embed = this.embedWith(patch);
        const ids = new Set(next.embed.presets.map(x => x.id)), kept = new Map([...this.embedKeys].filter(([id]) => ids.has(id)));
        const saved = this.save(next).embed;
        if (kept.size !== this.embedKeys.size) this.storeEmbedKeys(kept);
        if (saved.url && saved.model) rememberRecentModel(saved.url, saved.model, 'embedding');
        return saved;
    }
    embedReady() { return embedReady(this.settings.embed); }
    /** Read a public page with the connected companion, falling back to the built-in reader. */
    async visitWeb(url, options = {}) {
        this.assertOpen();
        const target = publicWebUrl(url, { publicOnly: true });
        if (!target) throw Error('只能读取公开的 HTTP / HTTPS 网页地址');
        const { signal, timeoutMs } = options;
        let doc;
        if (this.companionState?.connected && this.companionState.capabilities?.includes('proxy.fetch')) {
            try {
                const res = await this.companionRequest('/proxy/fetch', {
                    method: 'POST', body: { url: target.href }, timeoutMs: timeoutMs || 14000, signal,
                });
                const finalUrl = publicWebUrl(res?.finalUrl || target.href, { publicOnly: true });
                if (finalUrl && res?.ok !== false && res?.text?.trim()) {
                    const { parseWebDocument } = await loadWebClient();
                    doc = parseWebDocument(res.text, finalUrl.href);
                }
            } catch (err) {
                if (signal?.aborted) throw err;
            }
        }
        if (signal?.aborted) throw Error('已取消加载');
        if (!doc) {
            const { fetchWebHtml, parseWebDocument } = await loadWebClient();
            const html = await fetchWebHtml(target.href, { fetch: this.webFetch, tavernHeaders: this.tavernHeaders, signal, timeoutMs });
            doc = parseWebDocument(html, target.href);
        }
        if (options?.withTranscript && doc.media?.kind === 'youtube') {
            const { fetchVideoTranscript } = await loadWebClient();
            doc.captions = await fetchVideoTranscript(doc.media.videoId, { fetch: this.webFetch, tavernHeaders: this.tavernHeaders, signal: options?.signal });
        }
        return doc;
    }
    async searchWeb(query, options = {}) {
        this.assertOpen();
        const pref = this.settings.chat?.webSearch?.provider || 'auto';
        const provider = options?.provider || pref;
        if (provider === 'auto' && this.companionState?.connected && this.companionState.capabilities?.includes('proxy.search')) {
            try {
                const res = await this.companionRequest('/proxy/search', { params: { q: query }, timeoutMs: options?.timeoutMs || 12000 });
                if (Array.isArray(res?.results) && res.results.length) {
                    return { query: String(res.query || query), source: String(res.source || '伴侣搜索'), results: res.results };
                }
            } catch { /* fallback to built-in search */ }
        }
        const { searchWeb } = await loadWebClient();
        return searchWeb(query, { fetch: this.webFetch, tavernHeaders: this.tavernHeaders, provider, braveKey: this.braveKey, signal: options?.signal, timeoutMs: options?.timeoutMs });
    }
    async webAsset(url, options = {}) {
        this.assertOpen();
        const { fetchWebAsset } = await loadWebClient();
        const blob = await fetchWebAsset(url, { fetch: this.webFetch, tavernHeaders: this.tavernHeaders, signal: options?.signal });
        if (blob) return blob;
        if (this.companionState?.connected && this.companionState.capabilities?.includes('proxy.image')) {
            try {
                const target = companionEndpoint(this.settings.companion, '/proxy/image', { url });
                const res = await this.webFetch(target, {
                    credentials: isSameOriginCompanion(this.settings.companion) ? 'same-origin' : 'omit',
                    signal: options?.signal,
                });
                if (res.ok) {
                    const type = (res.headers?.get?.('content-type') || '').toLowerCase();
                    if (type.startsWith('image/')) return await res.blob();
                }
            } catch { /* fallback exhausted */ }
        }
        return null;
    }
    saveCompanion(patch) {
        this.assertOpen();
        const prevUrl = this.settings.companion?.url || '';
        const next = this.getState();
        next.companion = normalizeCompanion({ ...next.companion, ...(patch && typeof patch === 'object' ? patch : {}) });
        if (next.companion.url !== prevUrl) this.companionState = null;
        this.save(next);
        this.emit('companion', { settings: true });
        return clone(next.companion);
    }
    async companionHealth({ force = false, timeoutMs = 4500 } = {}) {
        this.assertOpen();
        if (!force && this.companionState && Date.now() - this.companionState.checkedAt < 15000) {
            return clone(this.companionState);
        }
        const cfg = this.settings.companion;
        const base = companionBase(cfg);
        const same = isSameOriginCompanion(cfg);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(Error('连接伴侣后端超时')), timeoutMs);
        try {
            const res = await this.webFetch(companionEndpoint(cfg, '/health'), {
                credentials: same ? 'same-origin' : 'omit',
                headers: same ? this.tavernHeaders() : {},
                signal: controller.signal,
            });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { /* HTML 404 or non-JSON */ }
            if (res.ok && json?.ok && json.id === 'st-iphonie-companion') {
                this.companionState = {
                    connected: true,
                    base,
                    checkedAt: Date.now(),
                    version: String(json.version || '1.0.0'),
                    protocolVersion: Number(json.protocolVersion || 1),
                    node: String(json.node || ''),
                    capabilities: Array.isArray(json.capabilities) ? json.capabilities : [],
                    modules: Array.isArray(json.modules) ? json.modules : [],
                    update: json.update || null,
                    error: '',
                };
            } else {
                this.companionState = {
                    connected: false,
                    base,
                    checkedAt: Date.now(),
                    version: '',
                    protocolVersion: 0,
                    node: '',
                    capabilities: [],
                    modules: [],
                    update: null,
                    error: res.status === 404
                        ? '未检测到伴侣后端（请确认已放入 plugins/st-iphonie-companion 并开启 enableServerPlugins: true 后重启酒馆）'
                        : `伴侣后端响应异常（HTTP ${res.status}）`,
                };
            }
        } catch (err) {
            this.companionState = {
                connected: false,
                base,
                checkedAt: Date.now(),
                version: '',
                protocolVersion: 0,
                node: '',
                capabilities: [],
                modules: [],
                update: null,
                error: err?.message || '无法连接伴侣后端',
            };
        } finally {
            clearTimeout(timer);
        }
        this.emit('companion', { health: true });
        return clone(this.companionState);
    }
    async companionRequest(routePath, { method = 'GET', params = null, body = undefined, timeoutMs = 18000, responseType = 'json', signal } = {}) {
        this.assertOpen();
        const cfg = this.settings.companion;
        const same = isSameOriginCompanion(cfg);
        const url = companionEndpoint(cfg, routePath, params);
        const headers = { ...(same ? this.tavernHeaders() : {}) };
        const init = {
            method: String(method || 'GET').toUpperCase(),
            credentials: same ? 'same-origin' : 'omit',
            headers,
        };
        if (body !== undefined && init.method !== 'GET' && init.method !== 'HEAD') {
            headers['Content-Type'] = 'application/json';
            init.body = typeof body === 'string' ? body : JSON.stringify(body);
        }
        const controller = new AbortController();
        const cancel = () => controller.abort(Error('已取消加载'));
        if (signal?.aborted) throw Error('已取消加载');
        signal?.addEventListener?.('abort', cancel, { once: true });
        const timer = setTimeout(() => controller.abort(Error('请求伴侣后端超时')), timeoutMs);
        init.signal = controller.signal;
        try {
            const res = await this.webFetch(url, init);
            if (!res.ok) {
                const raw = await res.text().catch(() => '');
                let json = null;
                try { json = JSON.parse(raw); } catch { /* non-json */ }
                const fallback404 = this.companionState?.connected
                    ? `当前伴侣后端（v${this.companionState.version || '旧版'}）暂不支持该接口，请到「设置 → 伴侣后端」一键更新，若刚更新过请重启一次酒馆`
                    : '伴侣后端未安装或版本过旧，请先安装/更新伴侣后端';
                throw Error(json?.error || json?.msg || (res.status === 404 ? fallback404 : `伴侣后端错误（HTTP ${res.status}）`));
            }
            if (responseType === 'blob') return await res.blob();
            const raw = await res.text();
            let json = null;
            try { json = JSON.parse(raw); } catch { /* non-json */ }
            if (!json) throw Error('伴侣后端返回了非 JSON 响应');
            return json;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener?.('abort', cancel);
        }
    }
    async companionUpdate({ action = 'update', prefer = 'auto' } = {}) {
        this.assertOpen();
        const res = action === 'reload'
            ? await this.companionRequest('/system/reload', { method: 'POST', timeoutMs: 15000 })
            : await this.companionRequest('/system/update', { method: 'POST', body: { prefer }, timeoutMs: 40000 });
        await this.companionHealth({ force: true });
        return res;
    }
    companionEnableMusic(enable = true) {
        this.assertOpen();
        const base = companionMusicBase(this.settings.companion);
        const sources = clone(this.settings.music.sources || []);
        const idx = sources.findIndex(s => s.id === COMPANION_MUSIC_SOURCE_ID);
        if (!enable) {
            if (idx >= 0) sources[idx].enabled = false;
            return this.saveMusic({ sources });
        }
        const entry = {
            id: COMPANION_MUSIC_SOURCE_ID,
            name: '伴侣多平台音源',
            kind: GO_MUSIC,
            enabled: true,
            base,
            platforms: [...COMPANION_MUSIC_PLATFORMS],
        };
        if (idx >= 0) sources[idx] = { ...sources[idx], ...entry };
        else sources.unshift(entry);
        return this.saveMusic({ sources });
    }
    async embed(texts, draft = null, options = {}) {
        const cfg = activeEmbed(draft ? this.embedWith({ ...draft, enabled: true }) : this.settings.embed);
        const key = this.embedKeys.get(cfg.id) || '';
        return embedTexts({ embed: cfg, key, texts, fetch: this.embedFetch, ...options,
            onDispatch: batch => {
                if (!draft) this.ledger.embed(batch);
                options.onDispatch?.();
            },
            onDiagnostic: options.story ? undefined : details => this.logEmbeddingFailure(details) });
    }
    logEmbeddingFailure(details) {
        const id = this.requestLog.add('向量模型', details, 'error');
        this.requestLog.finish(id, { status: details.status, elapsedMs: details.elapsedMs }, true);
    }
    async embedModels(draft) {
        const cfg = activeEmbed(draft ? this.embedWith(draft) : this.settings.embed);
        const url = cfg.url;
        const key = this.embedKeys.get(cfg.id) || '';
        try { return await listModels({ text: { url, ...(cfg.extraParams ? { extraParams: cfg.extraParams } : {}) }, key, purpose: 'embedding', onModels: models => rememberEmbeddingModels(url, models) }); } catch (error) { throw Error(error.message.replace(/^文字模型/, '向量模型')); }
    }
    /** A chat's memory book (an empty one when nothing is written yet). */
    async exportChatMemories() { return normalizeMemoryBooks(await this.memoryStore.list('memory')); }
    async exportAssistantThreads() { return assistantTransferRows(await this.apps.list()); }
    async importChatMemories(rows, {replace = false, merge, restoring = false, notifySync = true} = {}) {
        const incoming = normalizeMemoryBooks(rows), changed = new Set();
        await this.memoryStore.transformKinds(['memory', 'vectors'], docs => {
            const current = normalizeMemoryBooks(docs.filter(row => row.kind === 'memory'));
            const selected = normalizeMemoryBooks(merge ? merge(current) : incoming);
            const next = new Map((replace ? [] : current).map(row => [row.id, row]));
            for (const row of selected) {
                const old = current.find(item => item.id === row.id);
                next.set(row.id, restoring ? {...row, at: Math.max(Date.now(), (old?.at || 0) + 1)} : row);
            }
            // A replaced/forgotten book stays as an empty record so old devices cannot revive its summaries.
            if (replace && restoring) for (const old of current) if (!next.has(old.id)) next.set(old.id, {...emptyBook(old.threadId, old.name), at: Math.max(Date.now(), old.at + 1)});
            for (const old of current) if (JSON.stringify(old) !== JSON.stringify(next.get(old.id))) changed.add(old.threadId);
            for (const row of next.values()) if (!current.some(old => old.id === row.id)) changed.add(row.threadId);
            return [...next.values(), ...docs.filter(row => row.kind === 'vectors' && !changed.has(row.threadId))];
        });
        if (restoring) this.reviveSync('memories', incoming.map(row => row.id));
        for (const threadId of changed) this.emit('memory', {threadId, reset: true, persisted: notifySync});
        return incoming.length;
    }
    async importAssistantThreads(rows, {replace = false, merge, restoring = false, notifySync = true} = {}) {
        const incoming = normalizeAssistantThreads(rows), changed = new Set(), removed = new Set();
        const restoringIds = new Set(restoring ? incoming.map(row => row.id) : []);
        const gone = this.#syncMemory().gone?.assistant || {};
        let removedAfter = 0;
        await this.apps.transformKinds(['assistant', 'memory', 'vectors'], docs => {
            const current = assistantTransferRows(docs), byId = new Map(docs.map(row => [row.id, row]));
            const selected = normalizeAssistantThreads(merge ? merge(current) : incoming);
            const next = new Map((replace ? [] : current).map(row => [row.id, row]));
            for (const row of selected) next.set(row.id, row);
            const result = docs.filter(row => row.kind !== 'assistant' && !String(row.threadId || '').startsWith('assistant:'));
            for (const row of current) if (!next.has(row.id)) { changed.add(row.id); removed.add(row.id); removedAfter = Math.max(removedAfter, row.restoredAt || 0, row.updatedAt || 0); }
            for (const row of next.values()) {
                const old = byId.get(row.id), exported = current.find(item => item.id === row.id);
                if (!restoringIds.has(row.id) && JSON.stringify(row) === JSON.stringify(exported)) {
                    result.push(old, ...[bookId(row.id), 'vec:' + row.id].map(id => byId.get(id)).filter(Boolean));
                    continue;
                }
                changed.add(row.id);
                const {memory, ...thread} = row;
                thread.revision = Math.max(Date.now(), (old?.revision || 0) + 1);
                thread.memoryRevision = Math.max(Date.now(), (old?.memoryRevision || 0) + 1);
                if (restoringIds.has(row.id)) thread.at = thread.updatedAt = thread.restoredAt = Math.max(Date.now() + 1, (old?.updatedAt || 0) + 1, (gone[row.id] || 0) + 1, (row.restoredAt || 0) + 1);
                result.push(thread);
                if (memory) result.push({...memory, memoryRevision: thread.memoryRevision});
            }
            return result;
        });
        if (restoring) { this.noteGone('assistant', [...removed], removedAfter); this.reviveSync('assistant', incoming.map(row => row.id)); }
        for (const threadId of changed) this.emit('assistant', {threadId, restored: true, memoryReset: true, deleted: removed.has(threadId), persisted: notifySync});
        return incoming.length;
    }
    async memoryBook(threadId) { return (await this.memoryStore.get(bookId(threadId))) || {...emptyBook(threadId), at: 0}; }
    /** Changes a chat's book in one transaction: change(book) returns the new book. Made first when missing. */
    async memoryChange(threadId, change, name = '', expectedBook) {
        this.assertOpen();
        const id = bookId(threadId);
        let saved;
        await this.memoryStore.transformKinds(['memory'], docs => {
            const current = docs.find(row => row.id === id) || {...emptyBook(threadId), at: 0};
            if (expectedBook && JSON.stringify(cleanBook(current, current.at)) !== JSON.stringify(cleanBook(expectedBook, expectedBook.at))) throw Error('聊天记忆已变化，这次整理没有写入');
            if (!current.name) current.name = name;
            saved = cleanBook({...change(clone(current)), threadId}, Math.max(Date.now(), current.at + 1));
            return [...docs.filter(row => row.id !== id), saved];
        });
        this.emit('memory', { threadId, persisted: true });
        return saved;
    }
    /**
     * Deleted messages leave the chat's memory too: with nothing said left in the chat, the memory goes as when the chat
     * is deleted; otherwise the summaries that held them are written again (core/memory.js pruneBook). Before this, a
     * chat emptied message by message kept its summaries, and with 一直带着 on the story still knew it all.
     */
    async memoryAfterDelete(threadId, before, after) {
        const kept = new Set((after?.messages || []).map(m => m.id)), gone = (before?.messages || []).filter(m => !kept.has(m.id) && m.kind !== 'system');
        if (!gone.length) return;
        if (!(after?.messages || []).some(m => m.kind !== 'system')) return this.memoryForget(threadId);
        const book = await this.memoryBook(threadId), next = pruneBook(book, gone.map(m => m.at), after.messages);
        if (next !== book) await this.memoryChange(threadId, () => next);
    }
    memoryVectors(threadId) { return this.memoryStore.get('vec:' + threadId); }
    memorySaveVectors(threadId, doc) { return this.memoryStore.put([{ ...doc, id: 'vec:' + threadId, kind: 'vectors', threadId, at: Date.now() }]); }
    async memoryForget(threadId) {
        await this.memoryStore.transformKinds(['memory', 'vectors'], docs => {
            const old = docs.find(row => row.id === bookId(threadId));
            return [...docs.filter(row => row.id !== bookId(threadId) && row.id !== 'vec:' + threadId), {...emptyBook(threadId), at: Math.max(Date.now(), (old?.at || 0) + 1)}];
        });
        this.emit('memory', { threadId, reset: true, persisted: true });
    }
    /** Model ids of the custom API (also a free connection check). `draft`: options not saved yet. */
    textModels(draft) { const text = activeText(this.textWith(draft)); return listModels({ text, key: this.textKeys.get(text.id) || '', fetch: this.textFetch }); }

    // ---------- Drawing ----------
    assertImageIdle(action = '换生图引擎或账号连接') { this.assertOpen(); if (this.drawQueue.pending) throw Error(`还有图片正在生成或排队，请等完成或取消队列后再${action}`); }
    activateImageKeys() {
        this.novelai.setKey(this.imageKeys.nai.get(this.settings.draw.connections.nai.active) || '');
        this.novelai.relay = this.settings.draw.relay.url;
        this.gptKey = this.imageKeys.gpt.get(this.settings.draw.connections.gpt.active) || '';
        this.subscription = null;
        this.imageConnectionRevision++;
    }
    storeImageKeys(engine, map) {
        this.keyStore.save(engine, joinTextKeys(map));
        this.imageKeys[engine] = map;
        this.activateImageKeys();
        this.noteKeyChanged(engine);
        this.emit('keys', {engine, configured: this.keyStatus(engine)});
    }
    commitImageConnection(next, engine, map) {
        // Validate before either store is touched. A synchronous key-storage failure must not leave a new
        // address paired with the previous secret; a host persistence failure restores the previous keys.
        validateSettings(normalizeSettings(next));
        const before = this.imageKeys[engine];
        this.keyStore.save(engine, joinTextKeys(map));
        this.imageKeys[engine] = map;
        try { this.save(next); }
        catch (error) { this.imageKeys[engine] = before; this.keyStore.save(engine, joinTextKeys(before)); throw error; }
        this.activateImageKeys();
        this.noteKeyChanged(engine);
        this.emit('keys', {engine, configured: this.keyStatus(engine)});
    }
    imageConnectionList(engine) {
        if (!['nai', 'gpt'].includes(engine)) throw Error('生图引擎无效');
        const group = this.settings.draw.connections[engine];
        return group.presets.map(p => ({...clone(p), current: p.id === group.active, configured: this.imageKeys[engine].has(p.id), tail: hintTail(this.imageKeys[engine].get(p.id))}));
    }
    /** Missing id creates and selects an empty connection; a blank key keeps its saved key. */
    saveImageConnection(engine, patch = {}) {
        this.imageConnectionList(engine); this.assertImageIdle();
        const next = this.getState(), group = next.draw.connections[engine];
        const id = patch.id || crypto.randomUUID(), old = group.presets.find(p => p.id === id);
        if (patch.id && !old) throw Error('这组生图连接已经不在了');
        const name = String(patch.name ?? old?.name ?? `连接 ${group.presets.length + 1}`).trim();
        if (!name || name.length > 60) throw Error('请填写连接名称（最多 60 字）');
        const url = (engine === 'nai' ? relayUrl : gptBase)(patch.url ?? old?.url ?? '');
        const item = {id, name, url};
        if (engine === 'nai') item.assumeOpus = patch.assumeOpus ?? old?.assumeOpus ?? false;
        else {
            item.model = String(patch.model ?? old?.model ?? 'gpt-image-1').trim();
            if (!/^[\w.:/-]{1,80}$/.test(item.model)) throw Error('模型名称无效');
            const proto = String(patch.protocol ?? old?.protocol ?? 'auto');
            item.protocol = GPT_PROTOCOLS.includes(proto) ? proto : 'auto';
        }
        const typed = String(patch.key ?? '').trim();
        // The public editing API accepts one key, never the internal backup representation.
        if (typed.includes('\t') || typed.includes('\n')) throw Error('每组连接请填写一个密钥');
        const key = typed ? validateKey(engine, typed) : '';
        if (old) group.presets[group.presets.indexOf(old)] = item; else group.presets.push(item);
        group.active = id; applyImageConnection(next.draw, engine);
        const map = new Map(this.imageKeys[engine]);
        if (key) map.set(id, key);
        this.commitImageConnection(next, engine, map);
        return this.imageConnectionList(engine).find(p => p.id === id);
    }
    selectImageConnection(engine, id) {
        if (!this.imageConnectionList(engine).some(p => p.id === id)) throw Error('这组生图连接已经不在了');
        const next = this.getState(); next.draw.connections[engine].active = id;
        applyImageConnection(next.draw, engine); this.save(next);
    }
    deleteImageConnection(engine, id) {
        const list = this.imageConnectionList(engine);
        if (!list.some(p => p.id === id)) throw Error('这组生图连接已经不在了');
        if (list.length < 2) throw Error('请至少保留一组生图连接');
        this.assertImageIdle();
        const next = this.getState(), group = next.draw.connections[engine];
        group.presets = group.presets.filter(p => p.id !== id);
        if (group.active === id) group.active = group.presets[0].id;
        applyImageConnection(next.draw, engine);
        const map = new Map(this.imageKeys[engine]); map.delete(id); this.commitImageConnection(next, engine, map);
    }
    // ComfyUI, 绘图 settings, 画风, 绘图预设, the prompt preview and the NovelAI subscription: core/backend-draw.js.
    // ---------- Vibes ----------
    async loadVibes() { const rows = await this.library.listVibes(); this.vibes = new Map(rows.map(row => [row.id, { ...row.meta, id: row.id, name: row.name }])); }
    listVibes() { return [...this.vibes.values()].map(clone); }
    async vibeDoc(id) {
        const row = await this.library.getVibe(id);
        if (!row) throw Error('这个 Vibe 已经不在了');
        try { return JSON.parse(await row.blob.text()); } catch { throw Error('这个 Vibe 的数据坏了，请删掉重新导入'); }
    }
    async changeVibe(id, change, {allowNew = false} = {}) {
        this.vibeChanges ||= new Map();
        const prior = this.vibeChanges.get(id) || Promise.resolve();
        const task = prior.catch(() => {}).then(async () => this.storeVibe(await change(allowNew && !this.vibes.has(id) ? null : await this.vibeDoc(id))));
        this.vibeChanges.set(id, task);
        try { return await task; } finally { if (this.vibeChanges.get(id) === task) this.vibeChanges.delete(id); }
    }
    /** Import and editing share one queue per Vibe, including its first creation. */
    async mergeImportedVibe(doc) {
        let added = false;
        await this.changeVibe(doc.id, latest => {
            added = !latest;
            return latest ? mergeVibe(latest, doc) : doc;
        }, {allowNew: true});
        return added;
    }
    /** Swappable in tests (no canvas there). */
    shrinkVibeImage(base64) { return smallVibeImage(base64); }
    async storeVibe(doc) {
        if (!doc.thumbnail && doc.image) { const thumb = await vibeThumbnail(doc.image); if (thumb) doc = { ...doc, thumbnail: thumb }; }
        // The picture is kept small; the vibe keeps its id (taken from the picture it was made from), so groups and
        // a later import of the same picture still find it.
        if (doc.image) { const small = await this.shrinkVibeImage(doc.image); if (small !== doc.image) doc = { ...doc, image: small }; }
        const summary = vibeSummary(doc);
        await this.library.saveVibe({ id: doc.id, name: doc.name, meta: summary, blob: new Blob([JSON.stringify(doc)], { type: 'application/json' }) });
        this.vibes.set(doc.id, summary);
        this.emit('draw', { vibes: true });
        return summary;
    }
    /**
     * Imports vibe files (.naiv4vibe, .naiv4vibebundle, 智绘姬 exports, which 全部导出 writes too) and pictures. A vibe
     * already saved gains what it lacked (encodings, image); groups in the files become groups here.
     * {added, updated, groups, errors: [{name, message}]}.
     */
    async importVibes(files) {
        this.assertOpen();
        const result = { added: 0, updated: 0, groups: 0, errors: [] }, groups = [];
        for (const file of [...(files || [])]) {
            const name = String(file?.name || 'vibe');
            try {
                // By how the name ends: x.naiv4vibebundle.png is a picture with a vibe in it.
                const picture = !/\.naiv4vibe(bundle)?$/i.test(name) && (/^image\//.test(file.type || '') || /\.(png|jpe?g|webp|avif|gif)$/i.test(name));
                const carried = picture ? await embeddedVibeFile(await file.arrayBuffer()).catch(() => null) : null;
                const found = picture && !carried ? { vibes: [await imageVibe(name, await this.base64(file), '', this.settings.draw.params.model)], groups: [] } : await readVibeFile(name, carried || await file.text());
                for (const doc of found.vibes) {
                    if (await this.mergeImportedVibe(doc)) result.added++; else result.updated++;
                }
                groups.push(...found.groups);
            } catch (error) { result.errors.push({ name, message: error.message }); }
        }
        if (groups.length) {
            const next = this.getState(), taken = new Set(next.draw.vibe.groups.map(g => g.name));
            for (const group of groups) {
                const same = next.draw.vibe.groups.some(g => g.name === group.name && JSON.stringify(g.items.map(i => [i.vibe, i.strength])) === JSON.stringify(group.items.map(i => [i.id, i.strength])));
                if (same) continue;
                // A group of that name left empty (its vibes were deleted, to import them again): fill it rather than make a copy.
                const empty = next.draw.vibe.groups.find(g => g.name === group.name && !g.items.length);
                if (empty) { empty.items = group.items.map(i => ({ vibe: i.id, strength: i.strength })); result.groups++; continue; }
                let name = group.name, n = 1;
                while (taken.has(name)) name = `${group.name} (${++n})`;
                taken.add(name);
                next.draw.vibe.groups.push({ id: crypto.randomUUID(), name, items: group.items.map(i => ({ vibe: i.id, strength: i.strength })) });
                result.groups++;
            }
            next.draw.vibe = normalizeVibeSettings(next.draw.vibe);
            this.save(next);
        }
        this.emit('draw', { vibes: true });
        return result;
    }
    /** Makes the pictures of the vibes saved before small (see smallVibeImage): {count, before, after} in bytes. */
    async compactVibes() {
        this.assertOpen();
        const rows = await this.library.listVibes();
        let count = 0;
        for (const row of rows) {
            const doc = await this.vibeDoc(row.id);
            if (!doc.image) continue;
            const small = await this.shrinkVibeImage(doc.image);
            if (small === doc.image) continue;
            await this.changeVibe(row.id, latest => ({...latest, image: latest.image === doc.image ? small : latest.image}));
            count++;
        }
        const total = list => list.reduce((n, row) => n + (row.size || 0), 0);
        this.emit('draw', { vibes: true });
        return { count, before: total(rows), after: total(await this.library.listVibes()) };
    }
    /** A picture (PNG, as a Blob) with the vibes of exportVibes' target inside, where NovelAI's app reads them: {name, blob}. */
    async embedVibes(target, picture, name = '') {
        const file = await this.exportVibes(target), text = await file.blob.text();
        const stem = String(name || '').replace(/\.[^.]+$/, '') || file.name.replace(/\.[^.]+$/, '');
        return { name: `${stem}.${target.group ? 'naiv4vibebundle' : 'naiv4vibe'}.png`, blob: new Blob([embedVibeFile(await picture.arrayBuffer(), text)], { type: 'image/png' }) };
    }
    /** Vibes read from a picture's parameters (they are encodings there): kept, and used as a group, or added to the group in use. */
    async importPictureVibes(list, { model, name = '读入的 Vibe', append = false } = {}) {
        this.assertOpen();
        const items = [];
        if (!vibeKey(model)) model = 'nai-diffusion-4-5-full';
        for (const [i, v] of (list || []).entries()) {
            const doc = await encodingVibe(`${name} ${i + 1}`, v.encoding, model, v.ie, v.strength);
            await this.mergeImportedVibe(doc);
            items.push({ vibe: doc.id, strength: vibeStrength(v.strength) });
        }
        if (!items.length) return null;
        const next = this.getState(), v = next.draw.vibe, using = append && v.use.kind === 'group' ? v.groups.find(g => g.id === v.use.id) : null;
        if (using) { for (const item of items) if (!using.items.some(x => x.vibe === item.vibe)) using.items.push(item); }
        else {
            const taken = new Set(v.groups.map(g => g.name));
            let groupName = name, n = 1;
            while (taken.has(groupName)) groupName = `${name} (${++n})`;
            const id = crypto.randomUUID();
            v.groups.push({ id, name: groupName, items });
            v.use = { kind: 'group', id };
        }
        v.enabled = true;
        next.draw.vibe = normalizeVibeSettings(v);
        this.save(next);
        this.emit('draw', { vibes: true });
        return items.length;
    }
    /** Renames a vibe, sets its own strength (used when it is used alone, and as the default when added to a group) or its 提取信息量. */
    async updateVibe(id, patch = {}) {
        const summary = await this.changeVibe(id, async doc => {
            if ('name' in patch) { const name = String(patch.name || '').trim().slice(0, 80); if (!name) throw Error('请填写 Vibe 名字'); doc.name = name; }
            if ('strength' in patch) doc.importInfo.strength = vibeStrength(patch.strength, doc.importInfo.strength);
            if ('ie' in patch && vibeExtracted(patch.ie) !== doc.importInfo.information_extracted) {
                // Without its picture a vibe has only the encodings it came with.
                if (!doc.image) throw Error('这个 Vibe 没有原图，不能改提取信息量');
                doc.importInfo.information_extracted = vibeExtracted(patch.ie); doc.importInfo.picked = true;
            }
            return doc;
        });
        this.emit('draw', { vibes: true });
        return clone(summary);
    }
    /** Deletes a vibe, and takes it out of every group (and out of use). */
    async deleteVibe(id) { await this.deleteVibes([id]); }
    /** Deletes several vibes at once (one save, one redraw). Returns how many were deleted. */
    async deleteVibes(ids) {
        this.assertOpen();
        const gone = new Set([...(ids || [])].map(String).filter(id => this.vibes.has(id)));
        if (gone.size) this.assertImageIdle('删除 Vibe');
        for (const id of gone) { await this.library.deleteVibe(id); this.vibes.delete(id); }
        this.noteGone('vibes', [...gone]);
        const next = this.getState(), v = next.draw.vibe;
        for (const group of v.groups) group.items = group.items.filter(item => !gone.has(item.vibe));
        if (v.use.kind === 'vibe' && gone.has(v.use.id)) v.use = { kind: '', id: '' };
        this.save(next);
        this.emit('draw', { vibes: true });
        return gone.size;
    }
    /**
     * A file to save: {vibe: id} → .naiv4vibe; {group: id} → .naiv4vibebundle; {all: true} → everything, in the 智绘姬 form.
     * encodings: without the pictures, only what the model in use needs (it cannot be encoded again for anything else).
     */
    async exportVibes(target = {}) {
        const safe = name => String(name).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'vibe';
        const asked = async doc => {
            if (!target.encodings) return doc;
            const only = await encodingsOnly(doc, this.settings.draw.params.model);
            if (!only) throw Error(`「${doc.name}」还没有当前模型和提取信息量的编码：先用它画一张，或者换成有编码的模型`);
            return only;
        };
        if (target.vibe) { const doc = await asked(await this.vibeDoc(target.vibe)); // Not marked as JSON: saving would add .json after .naiv4vibe.
            return { name: safe(doc.name) + '.naiv4vibe', blob: new Blob([singleFile(doc)], { type: 'application/octet-stream' }) }; }
        if (target.group) {
            const group = this.settings.draw.vibe.groups.find(g => g.id === target.group);
            if (!group) throw Error('这个 Vibe 组已经不在了');
            const entries = [];
            for (const item of group.items) if (this.vibes.has(item.vibe)) entries.push({ doc: await asked(await this.vibeDoc(item.vibe)), strength: item.strength });
            if (!entries.length) throw Error('这个组里没有 Vibe');
            return { name: safe(group.name) + '.naiv4vibebundle', blob: new Blob([bundleFile(entries)], { type: 'application/octet-stream' }) };
        }
        const docs = new Map();
        for (const id of this.vibes.keys()) docs.set(id, await this.vibeDoc(id));
        if (!docs.size) throw Error('还没有 Vibe');
        const groups = this.settings.draw.vibe.groups.map(g => ({ name: g.name, items: g.items.map(i => ({ id: i.vibe, strength: i.strength })) }));
        return { name: `vibes-${new Date().toISOString().slice(0, 10)}.json`, blob: new Blob([chatu8File(groups, docs)], { type: 'application/json' }) };
    }
    /**
     * The vibes a picture with this model would use (see VibePlan in ui/backend-client.d.ts). The free-tier guard keeps
     * the first four; a vibe without an encoding for the model is encoded first (2 Anlas), or left out without a picture.
     * V3 takes the pictures themselves: nothing is encoded, and a vibe without its picture is left out. One switched off
     * in its group is not used.
     */
    vibePlan(model) {
        const v = this.settings.draw.vibe, mode = vibeMode(model), empty = { on: false, model: !!mode, used: [], skipped: [], over: 0, encode: 0, extra: 0 };
        if (!v.enabled || !v.use.kind) return empty;
        const items = v.use.kind === 'group' ? (v.groups.find(g => g.id === v.use.id)?.items || []).filter(i => i.enabled !== false).map(i => ({ id: i.vibe, strength: i.strength }))
            : [{ id: v.use.id, strength: this.vibes.get(v.use.id)?.strength ?? 0.6 }];
        const key = vibeKey(model), used = [], skipped = [];
        for (const item of items) {
            const s = this.vibes.get(item.id);
            if (!s) { skipped.push({ name: '已删除的 Vibe', why: 'missing' }); continue; }
            if (!mode) { skipped.push({ name: s.name, why: 'model' }); continue; }
            if (mode === 'raw') { if (s.image) used.push({ id: item.id, name: s.name, strength: item.strength, encode: false }); else skipped.push({ name: s.name, why: 'no-encoding' }); continue; }
            const encoded = vibeReady(s, key);
            if (!encoded && !s.image) { skipped.push({ name: s.name, why: 'no-encoding' }); continue; }
            used.push({ id: item.id, name: s.name, strength: item.strength, encode: !encoded });
        }
        if (used.length > 16) used.length = 16;
        const over = this.settings.draw.guard ? Math.max(0, used.length - MAX_FREE_VIBES) : 0;
        if (over) used.length = MAX_FREE_VIBES;
        return { on: true, model: !!mode, used, skipped, over, encode: used.filter(u => u.encode).length, extra: Math.max(0, used.length - MAX_FREE_VIBES) };
    }
    /** What a picture sends for its vibes: the encodings (encoded first where missing), or on V3 the pictures themselves. */
    async vibeFields(used, model, signal) {
        const normalize = this.settings.draw.vibe.normalize !== false;
        if (vibeMode(model) === 'raw') {
            const list = [];
            for (const u of used) { const doc = await this.vibeDoc(u.id); list.push({ image: await rawVibeImage(doc.image), ie: doc.importInfo.information_extracted, strength: u.strength }); }
            return rawVibeParameters(list, normalize);
        }
        return vibeParameters(await this.vibeEncodings(used, model, signal), normalize);
    }
    /** The encodings to send, encoding (and keeping) those missing for the model first. */
    async vibeEncodings(used, model, signal) {
        const key = vibeKey(model), list = [];
        for (const u of used) {
            let doc = await this.vibeDoc(u.id), encoding = encodingFor(doc, key);
            if (!encoding) {
                this.novelai.relay = this.settings.draw.relay.url;
                encoding = await this.novelai.encodeVibe(doc.image, model, doc.importInfo.information_extracted, signal);
                this.spentAnlas();
                const ie = doc.importInfo.information_extracted;
                await this.changeVibe(u.id, latest => withEncoding(latest, key, ie, encoding));
                if (this.subscription) this.subscription.checkedAt = 0;
                this.emit('draw', { vibes: true });
            }
            list.push({ encoding, strength: u.strength });
        }
        return list;
    }
    /** GPT and ComfyUI: GPT costs money on every picture (asked first unless 每张先问 is off); ComfyUI is the user's own. */
    engineQuote(engine, params) {
        const draw = this.settings.draw, orientation = orientationOf(Number(params?.width), Number(params?.height));
        const none = { on: false, model: false, used: [], skipped: [], over: 0, encode: 0, extra: 0 };
        if (engine === 'gpt') {
            const size = gptSize(draw.gpt.model, orientation || draw.gpt.orientation), [width, height] = size.split('x').map(Number);
            return { engine, params: { model: draw.gpt.model, width, height, seed: -1 }, clamped: false, free: draw.gpt.ask ? false : true, paid: true, guard: false, v5: false, usage: null, vibes: none, vibeAnlas: 0 };
        }
        const c = draw.comfy, size = comfySize(c, orientation || orientationOf(c.width, c.height));
        return { engine, params: { model: c.model, ...size, steps: c.steps, scale: c.scale, sampler: c.sampler, seed: Number.isInteger(params?.seed) && params.seed >= 0 ? params.seed : -1 }, clamped: false, free: true, guard: false, v5: false, usage: null, vibes: none, vibeAnlas: 0 };
    }
    /** Whether pictures can be drawn with the engine in use; drawMissing() says what is missing. */
    drawReady() { const engine = this.settings.draw.engine; return engine === 'nai' ? this.novelai.configured : engine === 'gpt' ? (!!this.gptKey || !gptNeedsKey(this.settings.draw.gpt)) : !!this.settings.draw.comfy.url; }
    /** What to ask before a picture that costs money, for the engine in use: {title, text, note}. */
    paidPrompt() { return this.settings.draw.engine === 'gpt' ? { title: '通用生图要花钱', text: '每张图都按所连接口（OpenAI / Gemini / 中转）的价格收费，确认后再画。', note: '通用生图要花钱，点一下确认后再画' } : { title: '这张图会扣 Anlas', text: '超出了 NovelAI 的免费档，确认后再画。', note: '这张图会扣 Anlas，点一下确认后再画' }; }
    drawMissing() { const engine = this.settings.draw.engine; return this.drawReady() ? '' : engine === 'gpt' ? '还没有填写通用生图的密钥' : engine === 'comfy' ? '还没有填写 ComfyUI 地址' : '还没有填写 NovelAI 密钥'; }
    /** The GPT drawing models the saved relay (or OpenAI) offers. */
    async gptModels() { this.assertOpen(); return gptModels({ fetch: this.imageFetch, settings: this.settings.draw.gpt, key: this.gptKey }); }
    /** ComfyUI: connection check and what it offers (models, samplers, schedulers). url: an address not saved yet. */
    async comfyCatalog(url) {
        this.assertOpen();
        const c = this.settings.draw.comfy;
        return comfyCatalog({ fetch: this.imageFetch, headers: this.tavernHeaders(), url: comfyUrl(url ?? c.url), transport: c.loraTransport });
    }
    async comfyClips({transport, signal} = {}) { this.assertOpen(); const c = this.settings.draw.comfy; return comfyClips({fetch: this.imageFetch, url: c.url, transport: transport ?? c.loraTransport, signal}); }
    async comfyLoras({transport, signal} = {}) { this.assertOpen(); const c = this.settings.draw.comfy; return comfyLoras({fetch: this.imageFetch, url: c.url, transport: transport ?? c.loraTransport, signal}); }
    async comfyWorkflows() { this.assertOpen(); return tavernWorkflows({ fetch: this.imageFetch, headers: this.tavernHeaders() }); }
    async comfyWorkflow(name) { this.assertOpen(); return tavernWorkflow({ fetch: this.imageFetch, headers: this.tavernHeaders(), name: String(name || '') }); }
    /** Draws with GPT or ComfyUI. Inputs are the NovelAI-shaped picture (scene prompt, one caption per person). */
    async drawWithEngine(engine, { prompt, negative, characters, quote, signal, comfy, refs = [], roles = false }) {
        const draw = this.settings.draw, p = quote.params;
        if (engine === 'gpt') {
            const paint = async list => {
                const text = gptPrompt({ prompt, characters: list.length ? characters : characters.map(({ image, ...c }) => c), refs: list });
                return { text, blob: await gptGenerate({ fetch: this.imageFetch, settings: draw.gpt, key: this.gptKey, prompt: text, size: `${p.width}x${p.height}`, refs: list, signal }) };
            };
            let made, sent = refs.filter(r => r?.image).slice(0, GPT_MAX_REFS);
            try { made = await paint(sent); }
            catch (error) {
                // A relay without /images/edits: the 角色参考图 are left out (of this picture, and of the next ones while the
                // page is open), not the picture. That answer drew nothing, so nothing is paid twice.
                const missing = [404, 405, 501].includes(error?.status) || error?.status === 400 && /not (supported|implemented)|unsupported|invalid url|no route|不支持/i.test(error.message);
                if (!roles || !sent.length || !missing) throw error;
                const proto = resolveGptProtocol(draw.gpt);
                (this.gptNoEdits ??= new Set()).add((draw.gpt.url || '') + '|' + draw.gpt.model + '|' + proto);
                sent = [];
                made = await paint(sent);
            }
            return { blob: made.blob, seed: -1, params: { model: draw.gpt.model, width: p.width, height: p.height }, prompt: made.text, refs: sent.length, ...(roles ? { faces: sent.map(r => r.label).filter(Boolean), dropped: !sent.length } : {}) };
        }
        const c = comfy || draw.comfy, seed = p.seed >= 0 ? p.seed : Math.floor(Math.random() * 4294967295);
        const text = comfyPrompt({ prompt, negative, characters, chunks: draw.chunks || [], random: Math.random });
        const graph = keepOneOutput(switchNodesOff(activeLoraWorkflow(c.workflow || defaultWorkflow(c), c.disabledLoras), c.disabledNodes || []), c.output || '');
        const workflow = fillWorkflow(graph, { ...comfyValues(c, { prompt: text.prompt, negative: text.negative, width: p.width, height: p.height, seed }), ...await this.comfyTavernValues(graph) });
        const stopSteps = comfyProgress({ url: c.url, onStep: (value, max) => this.emit('draw', { steps: `${value}/${max} 步` }) });
        let blob;
        try { blob = await comfyGenerate({ fetch: this.imageFetch, headers: this.tavernHeaders(), url: c.url, workflow, signal }); }
        catch (error) { throw error.refused ? await this.comfyRefusal(error, workflow, c) : error; }
        finally { stopSteps(); }
        return { blob, seed, params: { model: c.model || '工作流', width: p.width, height: p.height, steps: c.steps, scale: c.scale, sampler: c.sampler }, prompt: text.prompt, actual: { negative: text.negative, characters: text.characters } };
    }
    /** How a picture was drawn, as the viewer's 参数 rows (kept with the album photo). */
    pictureInfo(engine, { params = {}, seed, prompt }, { negative = '', characters = [], styleName = '' } = {}) {
        return [
            ['引擎', DRAW_ENGINE_NAMES[engine] || engine], ['模型', NAI_MODEL_NAMES[params.model] || params.model],
            ...(styleName ? [['画风', styleName]] : []),
            ['尺寸', params.width && params.height ? `${params.width} × ${params.height}` : ''], ['步数', params.steps], ['CFG', params.scale], ['Rescale', params.cfgRescale || ''], ['采样器', params.sampler],
            ...(params.effort === 'medium' ? [['努力程度', '中']] : []), ...(params.quality && params.quality !== 'none' ? [['质量标签', qualityPresets(params.model).find(q => q.id === params.quality)?.name]] : []), ...(params.ucPreset && params.ucPreset !== 'none' ? [['负面预设', ucPresets(params.model).find(u => u.id === params.ucPreset)?.name]] : []),
            ['种子', seed >= 0 ? seed : ''], ['画于', new Date().toLocaleString('zh-CN', { hour12: false })],
            ['提示词', prompt], ['负面', negative], ['角色', (characters || []).map(c => c?.prompt).filter(Boolean).join(' | ')]
        ].filter(([, v]) => v !== undefined && v !== null && String(v).trim());
    }
    /** Tags that begin with a word, as NovelAI's own prompt box suggests them; it answers for the model and mode in use. */
    async naiSuggestTags(word, { signal } = {}) {
        this.assertOpen();
        if (!this.novelai.configured) return [];
        this.novelai.relay = this.settings.draw.relay.url;
        const p = this.settings.draw.params;
        return this.novelai.suggestTags({ model: p.model, prompt: word, mode: p.mode, signal });
    }
    /** Generates one image. Unless temporary, it is kept in the album. Requests wait in the drawing queue.
     *  key identifies the job in the queue (the same key joins the job already waiting); label is shown in the line. */
    generateImage({ prompt, negative = '', characters = [], params, allowPaid = false, name = '', key, label = '', valid = null, base = null, refs = [], roleRefs = [], preview = false, temporary = false, styleName = '' } = {}, preparePhoto) {
        this.assertOpen();
        if (!String(prompt || '').trim()) return Promise.reject(Error('请先写提示词'));
        const engine = this.settings.draw.engine;
        if (!this.drawReady()) return Promise.reject(Error(this.drawMissing()));
        // 底图 (图生图 / 局部重绘) and 角色参考 are NovelAI's: the drawing app sends them only when NovelAI draws.
        const extra = engine === 'nai' ? { base: !!base?.image, mask: !!(base?.image && base?.mask), refs, ...(base?.image ? { size: { width: base.width, height: base.height } } : {}) } : {};
        // GPT's 参考图 (up to 16, known by their order): the pictures and what the user wrote each one is.
        const gptRefs = engine === 'gpt' ? (refs || []).filter(r => typeof r?.image === 'string' && r.image).slice(0, GPT_MAX_REFS).map(r => ({ image: r.image, type: /^image\/(png|jpeg|webp)$/.test(r.type) ? r.type : 'image/png', label: String(r.label || '').slice(0, 80) })) : [];
        const quote = this.drawQuote(params, extra);
        if (engine !== 'nai') {
            if (quote.free === false && !allowPaid) return Promise.reject(Object.assign(Error('通用生图每张都要花钱，需要确认后再生成'), { code: 'PAID' }));
            // A queued ComfyUI picture keeps the scheme it was asked with, whatever is changed while it waits.
            const c = this.settings.draw.comfy;
            const comfy = engine === 'comfy' ? clone(Object.fromEntries(['url', 'workflow', 'disabledLoras', 'disabledNodes', 'output', ...COMFY_PARAM_KEYS].map(k => [k, c[k]]))) : undefined;
            // 角色参考图 (pictureInputs: the people in it who have one) go to GPT when nothing was given by hand.
            const picture = {prompt, negative, characters: clone(characters), quote, comfy, refs: gptRefs, roleRefs: engine === 'gpt' && !gptRefs.length && Array.isArray(roleRefs) ? clone(roleRefs) : []};
            const job = this.drawQueue.add({ key, label: label || String(prompt).slice(0, 40), task: async signal => {
                this.assertOpen();
                if (valid && !valid()) throw Object.assign(Error('正文配图已取消'), {cancelled:true});
                this.emit('draw', { phase: 'generating' });
                const own = picture.roleRefs.length ? await this.roleReferences(picture.roleRefs, picture.characters) : null;
                if (valid && !valid()) throw Object.assign(Error('正文配图已取消'), {cancelled:true});
                const made = await this.drawWithEngine(engine, { ...picture, ...(own ? { refs: own.refs, characters: own.characters, roles: true } : {}), signal });
                this.assertOpen();
                if (preparePhoto) made.blob = await preparePhoto(made.blob);
                this.assertOpen();
                const ext = made.blob.type === 'image/jpeg' ? 'jpg' : made.blob.type === 'image/webp' ? 'webp' : 'png';
                const info = this.pictureInfo(engine, made, { ...(made.actual || picture), styleName });
                if (made.dropped) info.push(['参考图', '没带：中转不支持改图接口（/images/edits）']);
                else if (made.refs) info.push(['参考图', made.faces?.length ? made.faces.join('、') : `${made.refs} 张`]);
                const photo = temporary ? null : await this.library.addPhoto({ name: (name || DRAW_ENGINE_NAMES[engine]) + '-' + (made.seed >= 0 ? made.seed : Date.now()) + '.' + ext, blob: made.blob, info });
                this.ledger.image(engine);
                if (photo) {
                    this.#thumbSoon(photo.id);
                    this.emit('library', { collection: 'photos' });
                }
                this.emit('draw', { phase: 'done' });
                return { photoId: photo?.id || '', seed: made.seed, params: made.params, prompt: made.prompt, engine, blob: made.blob, info, ...(styleName ? { styleName } : {}) };
            } });
            job.catch(error => { this.emit('draw', { phase: error.cancelled ? 'cancelled' : 'error', message: error.message }); });
            return job;
        }
        if (quote.free === false && !allowPaid) return Promise.reject(Object.assign(Error('这张图会扣 Anlas，需要确认后再生成'), { code: 'PAID' }));
        let request;
        try { request = buildImageRequest({ prompt, negative, characters, params: quote.params, base: extra.base ? clone(base) : null, refs: extra.refs ? clone(refs) : [], chunks: this.settings.draw.chunks || [] }); }
        catch (error) { return Promise.reject(error); }
        // 边画边看: the drawing app asks for it, when it is switched on and supported by the model; V3 / Furry V3 reject the stream endpoint.
        const stream = preview && this.settings.draw.stream && naiFeatures(request.params.model).stream;
        const job = this.drawQueue.add({ key, label: label || String(prompt).slice(0, 40), task: async signal => {
            this.assertOpen();
            if (valid && !valid()) throw Object.assign(Error('正文配图已取消'), {cancelled:true});
            this.emit('draw', { phase: 'generating' });
            // References and 局部重绘 go without vibes, as in NovelAI's own app.
            if (quote.vibes.used.length && !request.refs && request.body.action !== 'infill') Object.assign(request.body.parameters, await this.vibeFields(quote.vibes.used, request.params.model, signal));
            this.novelai.relay = this.settings.draw.relay.url;
            const send = () => {
                if (valid && !valid()) throw Object.assign(Error('正文配图已取消'), {cancelled:true});
                return stream ? this.novelai.generateStream(request.body, signal, frame => this.emit('draw', { steps: frame.steps > 1 ? `${Math.min(frame.step + 1, frame.steps)}/${frame.steps} 步` : '', preview: frame.image })) : this.novelai.generate(request.body, signal);
            };
            let blob;
            try { blob = await send(); }
            catch (error) {
                // 透明背景's flags are not in NovelAI's public documents: refused, the picture is asked for once more without them.
                const p = request.body.parameters;
                if (!p.straight_alpha || !(valid ? [400, 422] : [400, 422, 500]).includes(error?.status)) throw error;
                delete p.straight_alpha; delete p.tag_hint_transparent_background;
                blob = await send();
            }
            this.assertOpen();
            if (preparePhoto) blob = await preparePhoto(blob);
            this.assertOpen();
            const info = this.pictureInfo('nai', { params: request.params, seed: request.seed, prompt: request.body.input }, { ...request.actual, styleName });
            if (request.body.action !== 'generate') info.push(['方式', request.body.action === 'infill' ? `局部重绘 · 强度 ${request.body.parameters.strength}` : `图生图 · 强度 ${request.body.parameters.strength} · 噪声 ${request.body.parameters.noise}`]);
            if (request.refs) info.push([referenceTitle(request.params.model), activeReferences(request.params, refs, extra.mask).map(r => r.label).filter(Boolean).join('、') || `${request.refs} 张`]);
            const photo = temporary ? null : await this.library.addPhoto({ name: (name || 'NovelAI') + '-' + request.seed + (blob.type === 'image/webp' ? '.webp' : blob.type === 'image/jpeg' ? '.jpg' : '.png'), blob, info });
            this.ledger.image('nai');
            if (quote.free === false) this.spentAnlas();
            if (photo) {
                this.#thumbSoon(photo.id);
                this.emit('library', { collection: 'photos' });
            }
            this.emit('draw', { phase: 'done' });
            // Paid images change the Anlas balance and V5 images use up the allowance: read the subscription again next time.
            if (this.subscription && (quote.free === false || isV5(request.params.model))) this.subscription.checkedAt = 0;
            return { photoId: photo?.id || '', seed: request.seed, params: request.params, prompt: request.body.input, actual: request.actual, engine: 'nai', blob, info, ...(styleName ? { styleName } : {}) };
        } });
        job.catch(error => { this.emit('draw', { phase: error.cancelled ? 'cancelled' : 'error', message: error.message }); });
        return job;
    }
    /**
     * NovelAI's tools on a picture (base64 PNG of width×height): 导演工具 (tool: a DIRECTOR_TOOLS key, with prompt, mood,
     * defry for 上色 / 换表情) or tool 'upscale' (放大 by upscaleBy). Waits in the NovelAI queue like a drawing; the result
     * goes into the album, and what 去背景 gives besides (it answers with several versions) as `more`. They cost Anlas,
     * so the drawing app asks first.
     */
    naiTool({ tool, image, width, height, prompt = '', mood = 'neutral', defry = 0, name = 'NovelAI' } = {}) {
        this.assertOpen();
        if (!this.novelai.configured) return Promise.reject(Error('还没有填写 NovelAI 密钥'));
        if (!image || !(width > 0) || !(height > 0)) return Promise.reject(Error('没有图片'));
        const scale = tool === 'upscale' ? upscaleBy(width, height) : 0;
        if (tool === 'upscale' && !scale) return Promise.reject(Error(`这张图已经很大了，放大后会超过 ${UPSCALE_MAX} 像素`));
        const body = tool === 'upscale' ? upscaleBody(image) : augmentBody({ tool, image, width, height, prompt, mood, defry });
        const label = tool === 'upscale' ? `放大 ×${scale}` : DIRECTOR_TOOLS[tool];
        const job = this.drawQueue.add({ key: `nai-tool:${tool}:${Date.now()}`, label: '绘图 App · ' + label, task: async signal => {
            this.assertOpen();
            this.emit('draw', { phase: 'generating' });
            this.novelai.relay = this.settings.draw.relay.url;
            const blobs = tool === 'upscale' ? [await this.novelai.upscale(body, signal)] : await this.novelai.augment(body, signal);
            this.assertOpen();
            const info = [['引擎', 'NovelAI'], ['工具', label], ['原图', `${width} × ${height}`], ...(body.prompt ? [['说明', body.prompt.replace(';;', ' · ')]] : []), ['画于', new Date().toLocaleString('zh-CN', { hour12: false })]];
            const results = [];
            for (const [i, blob] of blobs.entries()) {
                const named = blobs.length > 1 ? `${label} ${i + 1}` : label;
                const photo = await this.library.addPhoto({ name: `${name}-${named}-${Date.now()}.png`, blob, info: blobs.length > 1 ? info.map(([k, v]) => k === '工具' ? [k, named] : [k, v]) : info });
                this.#thumbSoon(photo.id);
                results.push({ photoId: photo.id, seed: -1, params: { width: width * (scale || 1), height: height * (scale || 1) }, prompt: named, engine: 'nai', tool });
            }
            this.emit('library', { collection: 'photos' });
            this.emit('draw', { phase: 'done' });
            this.ledger.image('nai', blobs.length);
            this.spentAnlas();
            if (this.subscription) this.subscription.checkedAt = 0;
            return { ...results[0], more: results.slice(1) };
        } });
        job.catch(error => { this.emit('draw', { phase: error.cancelled ? 'cancelled' : 'error', message: error.message }); });
        return job;
    }
    // ---------- Chat ----------
    // Voice messages and calls on the phone are read by the plugin and shown as bubbles, never as text: they keep the built-in
    // format, whatever the 配音预设 asks of the story (a format made for a beautified card has no place in a chat bubble).
    voiceFormat() { return builtinVoiceFormat(DEFAULT_FORMAT,this.settings.general.shortTags); }
    saveChatPreset(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('聊天预设格式无效');
        const next = this.getState(), preset = validateChatPreset(normalizeChatPreset({ ...clone(value), id: value.id || crypto.randomUUID() }));
        const index = next.chat.presets.findIndex(p => p.id === preset.id);
        if (index < 0) next.chat.presets.push(preset); else next.chat.presets[index] = preset;
        this.save(next);
        return clone(preset);
    }
    deleteChatPreset(id) {
        const next = this.getState();
        if (next.chat.presets.length === 1) throw Error('请至少保留一个聊天预设');
        next.chat.presets = next.chat.presets.filter(p => p.id !== id);
        return this.save(next).chat;
    }
    selectChatPreset(id) {
        const next = this.getState();
        if (!next.chat.presets.some(p => p.id === id)) throw Error('聊天预设不存在');
        next.chat.activePreset = id;
        return this.save(next).chat;
    }
    saveContact(value) {
        // With 分区 on a card has its own people: a name taken in another card is free here.
        const next = this.getState(), here = this.here(), nearby = here ? next.routes.filter(r => !r.cards?.length || roleInSpace(r, here) || (here.members || []).includes(r.name)) : next.routes;
        const contact = validateContact(normalizeContact(clone(value || {})), nearby);
        if (next.chat.contacts.some(c => c.name === contact.name && c.id !== contact.id && inSpace(c, here))) throw Error('已经有同名的联系人');
        const index = next.chat.contacts.findIndex(c => c.id === contact.id);
        if (index < 0 && this.cardKey()) Object.assign(contact, this.spaceTag());
        if (index >= 0 && next.chat.contacts[index].space) contact.space = next.chat.contacts[index].space;
        if (index < 0) next.chat.contacts.push(contact); else next.chat.contacts[index] = contact;
        this.save(next);
        return clone(contact);
    }
    /** Phone chat options: {voiceText: {mode, auto}, profile: {name, status, statusText, signature, bubble, frame, background, backgroundPhoto}, starred: [name]}. */
    saveChatOptions(patch) {
        const next = this.getState();
        if (patch?.voiceText) next.chat.voiceText = normalizeVoiceText({ ...next.chat.voiceText, ...patch.voiceText });
        if (patch?.profile) {
            // A look from the shop goes on only once it is bought.
            for (const kind of ['bubble', 'frame', 'background']) if (patch.profile[kind] && premiumOf(kind, patch.profile[kind]) && !next.chat.wallet.owned.includes(decorKey(kind, patch.profile[kind]))) throw Error('这件装扮还没买：先在商城里买下');
            next.chat.profile = normalizeProfile({ ...next.chat.profile, ...patch.profile });
        }
        if (Array.isArray(patch?.starred)) next.chat.starred = patch.starred;
        if (patch?.pace !== undefined) next.chat.pace = patch.pace !== false;
        if (patch?.defaultAvatars !== undefined) next.chat.defaultAvatars = patch.defaultAvatars !== false;
        if (patch?.timeSync !== undefined) {
            if (!['off', 'story', 'real'].includes(patch.timeSync)) throw Error('时间同步方式无效');
            next.chat.timeSync = patch.timeSync;
        }
        if (patch?.syncFriends !== undefined) next.chat.syncFriends = patch.syncFriends !== false;
        // 0.9.47: 常用回应, and how 网名 look on 论坛 (a picture of one's own goes in avatars as 'net:' + 网名).
        if (Array.isArray(patch?.quickReactions)) next.chat.quickReactions = normalizeQuickReactions(patch.quickReactions);
        if (patch?.netFace !== undefined) { if (!['initial', 'own', 'role'].includes(patch.netFace)) throw Error('网名头像的样子无效'); next.chat.netFace = patch.netFace; }
        // 主动发消息: {on, every, dailyMax}.
        if (patch?.proactive && typeof patch.proactive === 'object') next.chat.proactive = normalizeProactive({ ...next.chat.proactive, ...patch.proactive });
        if (Array.isArray(patch?.stickers)) next.chat.stickers = normalizeStickers(patch.stickers);
        if (patch?.partition !== undefined) { if (!['none', 'card', 'chat'].includes(patch.partition)) throw Error('分区方式无效'); next.chat.partition = patch.partition; queueMicrotask(() => this.emit('partition', {})); }
        // remarks (备注) and netNames (网名): {name: other name | '' | null}; empty takes it away.
        for (const key of ['remarks', 'netNames']) if (patch?.[key] && typeof patch[key] === 'object') {
            const merged = { ...next.chat[key] };
            for (const [name, other] of Object.entries(patch[key])) { if (other) merged[name] = other; else delete merged[name]; }
            next.chat[key] = normalizeNames(merged, key === 'remarks' ? 20 : 30);
        }
        // bubbleOf: {person: set id | null} — whose 自定义气泡 is whose (null: as the user's).
        if (patch?.bubbleOf && typeof patch.bubbleOf === 'object') {
            const merged = { ...next.chat.bubbleOf };
            for (const [who, id] of Object.entries(patch.bubbleOf)) { if (id && next.chat.bubbleSets.some(s => s.id === id)) merged[who] = id; else delete merged[who]; }
            next.chat.bubbleOf = normalizeBubbleOf(merged);
        }
        // bgOf: {person's own key: background | 'photo:<id>' | null} — 每个人的聊天背景 (a shop one only once bought).
        if (patch?.bgOf && typeof patch.bgOf === 'object') {
            const merged = { ...next.chat.bgOf };
            for (const [who, bg] of Object.entries(patch.bgOf)) {
                if (!bg) { delete merged[who]; continue; }
                if (premiumOf('background', bg) && !next.chat.wallet.owned.includes(decorKey('background', bg))) throw Error('这件装扮还没买：先在商城里买下');
                merged[who] = bg;
            }
            next.chat.bgOf = normalizeBgOf(merged);
        }
        // roleStickers: {role's own key: [{name, photoId}] | null} — 角色专属表情包.
        if (patch?.roleStickers && typeof patch.roleStickers === 'object') {
            const merged = { ...next.chat.roleStickers };
            for (const [who, list] of Object.entries(patch.roleStickers)) { if (Array.isArray(list) && list.length) merged[who] = list; else delete merged[who]; }
            next.chat.roleStickers = normalizeRoleStickers(merged);
        }
        // statusOf (0.9.35, 状态和签名): {person's own key: {status, text} | {signature} | null} — what they set (with when),
        // merged into what they had; null takes it all away.
        if (patch?.statusOf && typeof patch.statusOf === 'object') {
            const merged = { ...next.chat.statusOf }, now = Date.now();
            for (const [who, s] of Object.entries(patch.statusOf)) {
                if (!s) { delete merged[who]; continue; }
                const had = merged[who] || {};
                merged[who] = { ...had, ...('status' in s ? { status: s.status, text: s.text || '', at: now } : {}), ...('signature' in s ? { signature: s.signature, signAt: now } : {}) };
            }
            next.chat.statusOf = normalizeStatusOf(merged);
        }
        // 0.9.36: autoReply (自动回复); patOf — 拍一拍后缀 {person's own key: words | '' | null}; pets — the whole of them.
        if (patch?.autoReply !== undefined) next.chat.autoReply = patch.autoReply === true;
        if (patch?.withCoReading !== undefined) next.chat.withCoReading = patch.withCoReading === true;
        if (patch?.withLifeMemory !== undefined) next.chat.withLifeMemory = patch.withLifeMemory !== false;
        if (patch?.webSearch !== undefined) next.chat.webSearch = normalizeWebSearch(typeof patch.webSearch === 'boolean' ? patch.webSearch : { ...normalizeWebSearch(next.chat.webSearch), ...patch.webSearch });
        if (patch?.patOf && typeof patch.patOf === 'object') {
            const merged = { ...next.chat.patOf };
            for (const [who, words] of Object.entries(patch.patOf)) { if (words) merged[who] = words; else delete merged[who]; }
            next.chat.patOf = normalizePatOf(merged);
        }
        if (patch?.pets && typeof patch.pets === 'object') next.chat.pets = normalizePets(patch.pets);
        // peeked (0.9.35, 查手机 × 聊天): {person's own key: {at, what} | null}.
        if (patch?.peeked && typeof patch.peeked === 'object') {
            const merged = { ...next.chat.peeked };
            for (const [who, v] of Object.entries(patch.peeked)) { if (v) merged[who] = v; else delete merged[who]; }
            next.chat.peeked = normalizePeeked(merged);
        }
        // avatars: {name: choice | null}; null goes back to the tavern's avatar (or the first letter).
        if (patch?.avatars && typeof patch.avatars === 'object') { const merged = { ...next.chat.avatars }; for (const [name, a] of Object.entries(patch.avatars)) { if (a) merged[name] = a; else delete merged[name]; } next.chat.avatars = normalizeAvatars(merged); }
        return this.save(next).chat;
    }
    /** 自定义气泡: a set new or changed (by its id); answers it as kept. */
    saveBubbleSet(set) {
        if (!set || typeof set !== 'object') throw Error('气泡格式无效');
        const next = this.getState(), list = next.chat.bubbleSets, at = list.findIndex(s => s.id === set.id);
        if (at < 0 && list.length >= BUBBLE_LIMITS.sets) throw Error(`最多存 ${BUBBLE_LIMITS.sets} 套气泡`);
        const kept = normalizeBubbleSet({ ...(at >= 0 ? list[at] : {}), ...set, ...(at >= 0 ? {} : { id: set.id }) });
        next.chat.bubbleSets = normalizeBubbleSets(at >= 0 ? list.map((s, i) => i === at ? kept : s) : [...list, kept]);
        if (next.chat.bubbleSets.length !== list.length + (at < 0 ? 1 : 0)) throw Error('气泡太多太长了：删掉几套再存');
        if (!next.chat.bubbleSets.some(s => s.id === kept.id)) throw Error('气泡太多太长了：删掉几套再存');
        return clone(this.save(next).chat.bubbleSets.find(s => s.id === kept.id));
    }
    /** A set taken away: whoever wore it goes back to the default (the user) or to the user's (a person). */
    deleteBubbleSet(id) {
        const next = this.getState();
        next.chat.bubbleSets = next.chat.bubbleSets.filter(s => s.id !== id);
        next.chat.bubbleOf = Object.fromEntries(Object.entries(next.chat.bubbleOf).filter(([, v]) => v !== id));
        if (next.chat.profile.bubble === 'custom:' + id) next.chat.profile = normalizeProfile({ ...next.chat.profile, bubble: 'default' });
        return this.save(next).chat;
    }
    deleteContact(id) {
        const next = this.getState(), gone = next.chat.contacts.find(c => c.id === id);
        next.chat.contacts = next.chat.contacts.filter(c => c.id !== id);
        // Its avatar goes with it, unless a role of the same name still uses it.
        if (gone && !next.routes.some(r => r.name === gone.name) && !next.chat.contacts.some(c => c.name === gone.name) && next.chat.avatars?.[gone.name]) { const avatars = { ...next.chat.avatars }; delete avatars[gone.name]; next.chat.avatars = avatars; }
        return this.save(next).chat;
    }
    /** A role from the 角色 App joins this card's contacts (the card's story has not met them yet). */
    addRoleContact(name) {
        const route = findRoute(this.seen.routes, name);
        if (!route) throw Error('角色 App 里没有这个角色');
        if (this.spaceKey()) this.tagRoles([name], this.spaceKey());
        return clone(this.contacts());
    }
    previewChatPrompt(preset) {
        const p = validateChatPreset(normalizeChatPreset(clone(preset || activeChatPreset(this.settings.chat))));
        const contact = chatContacts(this.seen)[0] || { name: '联系人', persona: '', voice: false };
        const thread = { type: 'dm', name: contact.name, members: [contact.name], messages: [{ from: 'me', kind: 'text', text: '（这里是手机里的聊天记录）' }] };
        const member = { ...contact, card: contact.persona ? '' : '（酒馆角色卡里的设定）' }, story = [{ name: '（最近的剧情）', text: '……' }], text = request => request.map(m => `【${m.role}】\n${m.content}`).join('\n\n');
        const other = { name: '另一位联系人', persona: '', card: '（酒馆角色卡里的设定）', voice: false };
        const group = { type: 'group', name: '群聊', members: [contact.name, other.name], messages: thread.messages };
        const lore = p.lore !== false ? '（这里是触发的世界书条目：常驻的，以及名字、最近的正文和聊天里命中关键词的）' : '';
        return ['━━ 私聊 ━━', text(buildChatRequest({prompts: this.settings.promptRules,  preset: p, thread, members: [member], story, user: '{{user}}', voiceFormat: this.voiceFormat(), lore })),
            '━━ 群聊 ━━', text(buildChatRequest({prompts: this.settings.promptRules,  preset: p, thread: group, members: [member, other], story, user: '{{user}}', voiceFormat: this.voiceFormat(), lore })),
            '━━ 朋友圈（刷新时） ━━', text(buildMomentsRequest({prompts: this.settings.promptRules,  preset: p, people: [member, other], story, user: '{{user}}', images: this.settings.moments.images, lore })),
            '━━ 电话（接通后第一句） ━━', text(buildCallRequest({prompts: this.settings.promptRules,  preset: p, mode: 'incoming', contact: { ...member, voice: true }, history: thread.messages, story, user: '{{user}}', voiceFormat: this.voiceFormat(), voiceRules: '（这里是这个角色的语音引擎朗读规则）', lore })),
            '━━ 论坛（刷新时） ━━', text(buildForumRequest({prompts: this.settings.promptRules,  preset: p, people: [member, other], story, user: '{{user}}', lore })),
            '━━ 查手机 ━━', text(buildPeekRequest({prompts: this.settings.promptRules,  preset: p, person: member, story, user: '{{user}}', history: thread.messages, lore }))].join('\n\n');
    }
    /** 来电 options: {auto, every, dailyMax, ring}. */
    saveCalls(patch) {
        const next = this.getState(), allowed = ['auto', 'every', 'dailyMax', 'ring', 'effect'];
        next.calls = normalizeCalls({ ...next.calls, ...Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key))) });
        return this.save(next).calls;
    }
    // ---------- 音效 ----------
    /** {enabled, ambienceVolume, sfxVolume, vary, tapOnly, generate, versions}. */
    // ---------- 音乐 ----------
    /** Music options: {bgm, rule, volume, duck, share, sources}. Sources are checked before they are kept. */
    saveMusic(patch) {
        const next = this.getState(), allowed = ['bgm', 'bgmTagMode', 'rule', 'volume', 'duck', 'share', 'sources', 'mode', 'taste', 'writing', 'sing'];
        const merged = { ...next.music, ...Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key))) };
        if (patch?.sing) merged.sing = { ...next.music.sing, ...patch.sing };
        if (Array.isArray(patch?.sources)) { if (patch.sources.length > MUSIC_LIMITS.sources) throw Error(`最多 ${MUSIC_LIMITS.sources} 个音源`); merged.sources = patch.sources.map((s, i) => validateSource(normalizeSource(s, i))); }
        next.music = normalizeMusic(merged);
        const saved = this.save(next).music;
        this.emit('music', { settings: true });
        return saved;
    }
    /** A web address read from the page, else (it does not allow pages to read it) through the tavern's own proxy. */
    async musicFetch(url, as = 'json') {
        const failure = async (response, raw) => {
            let detail = '';
            if (as === 'go-json') {
                try { detail = goErrorDetail(JSON.parse(raw ?? await response.text())); } catch { /* may be an HTML error page */ }
            }
            return Object.assign(Error([`HTTP ${response.status}`, detail].filter(Boolean).join(' · ')), { status: response.status });
        };
        const read = async response => {
            if (!response.ok) throw await failure(response);
            // Asked for a link and given the song itself: no need to download it here.
            if (as === 'link' && isAudio(response.headers?.get?.('content-type'))) { response.body?.cancel?.().catch?.(() => {}); return AUDIO; }
            const raw = await response.text();
            if (as === 'text') return raw;
            if (as === 'link' && /^https?:\/\/\S+$/i.test(raw.trim())) return raw.trim();
            try { return JSON.parse(raw); } catch { throw Error('音源返回的不是有效 JSON 或歌曲链接，请检查音源地址'); }
        };
        // A server plugin on the tavern itself: with the tavern's login and checks; there is no proxy to try then.
        if (onTavern(url)) {
            let response;
            try { response = await this.musicTransport(url, { credentials: 'same-origin', headers: this.tavernHeaders() }); } catch { throw Error('连不上酒馆里的这个地址'); }
            if (response.status === 404) throw Error('酒馆里没有这个地址：服务端插件装好了吗？（config.yaml 里 enableServerPlugins 要是 true，装完要完全重启酒馆）');
            return read(response).catch(error => { throw Error(`酒馆里的音源回答 ${error.message}`); });
        }
        let direct;
        try { direct = await this.musicTransport(url, { credentials: 'omit' }); }
        catch {
            const proxied = await this.musicTransport('/proxy/' + encodeURIComponent(url), { credentials: 'same-origin' }).catch(() => null);
            if (!proxied) throw Error('连不上这个音源：网址不对，或者它不让网页直接读取，酒馆代理也连不上');
            if (noTavernProxy(await proxied.clone().text().catch(() => ''))) throw Error('连不上这个音源：它不让网页直接读取，这个酒馆没有转发功能（TauriTavern 这类 App 酒馆现在没有）');
            if (!proxied.ok) {
                const said = await proxied.text().catch(() => '');
                if (/CORS proxy is disabled/i.test(said)) throw Error('这个音源不让网页直接读取：可以在酒馆的 config.yaml 里把 enableCorsProxy 改成 true 再重启酒馆');
                if (as === 'go-json') throw await failure(proxied, said);
                throw Error(`音源回答 HTTP ${proxied.status}`);
            }
            return read(proxied);
        }
        return read(direct);
    }
    musicSource(id) {
        // A draft can be tried without changing saved sources or notifying other views.
        if (id && typeof id === 'object') return validateSource(normalizeSource(clone(id)));
        const s = this.settings.music.sources.find(x => x.id === id);
        if (!s) throw Error('这个音源已经不在了');
        return clone(s);
    }
    /**
     * Searches the enabled sources (or one) for songs ({songs: [{source, sourceName, id, title, artist}]}) or, with
     * kind 'album' / 'artist', albums or artists ({groups: [{source, sourceName, kind, id, name, artist, count}]}) — on
     * the sources that say how. page 0, 1, …: more is true when a source gave a full page. seen: 'source|id' of what
     * was found already. An address with no {{offset}} / {{page}} in it may still give pages: after its first page the
     * usual ways of asking for one are tried in turn (as groupSongs does), and the first that gives results not had yet
     * is kept for that source and that kind of search; none does: the source is named in unpaged.
     */
    async searchMusic(query, sourceId = '', { kind = 'song', page = 0, seen } = {}) {
        this.assertOpen();
        const words = String(query || '').trim().slice(0, 100);
        if (!words) throw Error(kind === 'album' ? '写一下专辑名' : kind === 'artist' ? '写一下歌手名' : '写一下想听的歌');
        const all = sourceId && typeof sourceId === 'object' ? [this.musicSource(sourceId)] : clone(this.settings.music.sources.filter(s => sourceId ? s.id === sourceId : s.enabled));
        if (!all.length) throw Error('还没有能用的音源：先在「音乐 → 设置 → 音源」里添加一个');
        const key = GROUP_KINDS[kind] ? kind + 'Search' : 'search', sources = all.filter(s => isGoMusic(s) ? kind !== 'artist' && !!s.base : s[key]);
        if (!sources.length) throw Error(`音源都不能搜${GROUP_KINDS[kind]}：在音源设置的「搜专辑、歌手和歌单」里填地址（自己搭的网易云后端会自动填好）`);
        const songs = [], groups = [], errors = [], unpaged = [], at = { query: words, offset: page * 30, page: page + 1, limit: 30 };
        const had = new Set((Array.isArray(seen) ? seen : []).map(String));
        let more = false;
        await Promise.all(sources.map(async s => {
            try {
                // Go Music: one answer from all its platforms, taken in turns so the first ones are not all from one.
                if (isGoMusic(s)) {
                    if (page > 0) return;
                    const data = goData(await this.musicFetch(goUrl(s.base, 'music/search', { q: words, type: kind, sources: s.platforms }), 'go-json'));
                    if (key === 'search') {
                        const byPlatform = new Map();
                        for (const song of goSongs(s, goSearchList(data, 'songs'))) byPlatform.set(song.platform, [...(byPlatform.get(song.platform) || []), song]);
                        const lanes = [...byPlatform.values()];
                        for (let i = 0; lanes.some(l => l.length > i) && songs.length < 150; i++) for (const lane of lanes) if (lane[i]) songs.push(lane[i]);
                    }
                    else groups.push(...goGroups(s, goSearchList(data, kind === 'album' ? 'albums' : 'playlists'), kind));
                    return;
                }
                const read = json => (key === 'search' ? readSearch(s, json) : readGroups(s, json, kind)).map(x => ({ ...x, sourceName: s.name }));
                let found = null;
                if (paged(s[key]) || page === 0) found = read(await this.musicFetch(fillSource(s[key], at)));
                else {
                    const wayKey = s.id + '|' + key + '|' + s[key], known = (this.pageWays ||= new Map()).get(wayKey);
                    for (const way of known ? [known] : PAGE_WAYS) {
                        const got = await this.musicFetch(fillSource(withPages(s[key], way), at)).then(read).catch(() => null);
                        const fresh = (got || []).filter(x => !had.has(x.source + '|' + x.id));
                        if (fresh.length) { this.pageWays.set(wayKey, way); found = fresh; break; }
                    }
                    if (!found && !known) unpaged.push(s.name);
                    found ||= [];
                }
                (key === 'search' ? songs : groups).push(...found);
                if (found.length >= 20) more = true;
            }
            catch (error) { errors.push({ source: s.name, message: error.message }); }
        }));
        return key === 'search' ? { songs, errors, more, unpaged } : { groups, errors, more, unpaged };
    }
    /**
     * The songs of an album, an artist or a playlist a search found: {songs, more} — page 0, 1, … of `limit` songs (at
     * most MUSIC_LIMITS.bulk, for sources whose address says how many); offset: where the page starts, when the pages
     * before were of another size; seen: the ids had already (for an address that does not say how its pages go).
     *
     * An address with no {{offset}} / {{page}} in it may still give pages: after its first page the usual ways of
     * asking for one are tried in turn, and the first that gives songs not had yet is kept for that source while the
     * tavern page is open (for that address: an address changed is tried again). None does: {songs: [], more: false,
     * unpaged: true} — the first page is all there is.
     */
    async groupSongs(sourceId, kind, id, page = 0, { limit = 50, offset, seen } = {}) {
        this.assertOpen();
        const s = this.musicSource(sourceId);
        if (isGoMusic(s)) {
            const g = readGoId(id);
            if (!g || !['album', 'playlist'].includes(kind)) throw Error(`这个音源不能取${GROUP_KINDS[kind] || '专辑'}里的歌`);
            if (page > 0) return { songs: [], more: false };
            const data = goData(await this.musicFetch(goUrl(s.base, kind === 'album' ? 'album/detail' : 'playlist/detail', { source: g.platform, id: g.id }), 'go-json'));
            return { songs: goSongs(s, (Array.isArray(data) ? data : []).map(x => ({ ...x, source: x?.source || g.platform })), GO_LIMITS.songs), more: false };
        }
        const template = GROUP_KINDS[kind] ? s[kind + 'Songs'] : '';
        if (!template) throw Error(`这个音源不能取${GROUP_KINDS[kind] || '专辑'}里的歌`);
        const size = Math.max(1, Math.min(MUSIC_LIMITS.bulk, Math.floor(limit) || 50));
        const get = async address => readSearch(s, await this.musicFetch(fillSource(address, { id, offset: offset ?? page * size, page: page + 1, limit: size })), s[kind + 'SongsPath'], size).map(x => ({ ...x, sourceName: s.name }));
        if (paged(template) || page === 0) {
            const songs = await get(template);
            return { songs, more: songs.length >= Math.min(20, size) };
        }
        const had = new Set((Array.isArray(seen) ? seen : []).map(String)), key = sourceId + '|' + kind + '|' + template, known = (this.pageWays ||= new Map()).get(key);
        for (const way of known ? [known] : PAGE_WAYS) {
            const songs = await get(withPages(template, way)).catch(() => null), fresh = (songs || []).filter(x => !had.has(String(x.id)));
            if (fresh.length) { this.pageWays.set(key, way); return { songs: fresh, more: songs.length >= Math.min(20, size) }; }
        }
        return { songs: [], more: false, unpaged: !known };
    }
    /** 正文点的歌: the songs the story picked, newest first, each once (the oldest go past MUSIC_LIMITS.heard). */
    async listHeard() { this.assertOpen(); return this.music.list('heard'); }
    /** Keeps a song the story picked (again: it moves to the top; once found on a source, where it was found). */
    async heard(song) {
        this.assertOpen();
        const title = String(song?.title || '').trim().slice(0, 200);
        if (!title) return null;
        // (later than the last one even within the same millisecond, so the newest is always on top)
        this.heardAt = Math.max(Date.now(), (this.heardAt || 0) + 1);
        const row = { id: 'heard:' + songKey(song), kind: 'heard', at: this.heardAt, title, artist: String(song.artist || '').trim().slice(0, 200) };
        const old = await this.music.get(row.id).catch(() => null);
        if (song.source && song.songId) Object.assign(row, { source: String(song.source).slice(0, 60), songId: String(song.songId).slice(0, 2000) });
        else if (old?.source && old.songId) Object.assign(row, { source: old.source, songId: old.songId });
        // its lyrics, once they were fetched (keepLyric), stay with it
        const lyric = song.lyric || old?.lyric;
        if (lyric) row.lyric = String(lyric).slice(0, 60000);
        await this.music.put([row], { keep: MUSIC_LIMITS.heard });
        this.emit('music', { heard: true });
        return row;
    }
    /** Lyrics fetched while a song played, kept with it: in 正文点的歌, and in the 歌单 where it is there without any. The
     *  next time it plays they show at once, even when its source cannot be reached. song: the track ({rowId or id,
     *  title, artist}); true when kept anywhere. */
    async keepLyric(song, text) {
        this.assertOpen();
        const lyric = String(text || '').slice(0, 60000);
        if (!lyric.trim() || !song?.title) return false;
        const ids = [...new Set([song.rowId, song.id, 'heard:' + songKey(song)].filter(id => typeof id === 'string' && /^(?:heard|song):/.test(id)))];
        let kept = false;
        for (const id of ids) {
            const row = await this.music.get(id).catch(() => null);
            if (!row || row.lyric || !['heard', 'song'].includes(row.kind)) continue;
            await this.music.change(id, r => { if (!r.lyric) r.lyric = lyric; }).catch(() => null);
            kept = true;
        }
        return kept;
    }
    async forgetHeard(ids) { for (const id of ids) await this.music.remove(id); this.noteGone('music', ids); this.emit('music', { heard: true }); return true; }
    async clearHeard() { await this.dropping('music', () => this.partRows('music'), () => this.music.clear('heard')); this.emit('music', { heard: true }); return true; }
    /** A playable link for a song of a source. */
    async musicLink(sourceId, songId, hint = {}) {
        this.assertOpen();
        const s = this.musicSource(sourceId);
        if (isGoMusic(s)) return this.goMusicLink(s, songId, hint);
        const address = fillSource(s.url, { id: songId, title: hint.title, artist: hint.artist });
        // The address itself is the song: played as it is (the tavern's own address stays as it is, the page's origin).
        const own = () => onTavern(address) ? address : playable(address, globalThis.location?.protocol);
        if (s.direct) return own();
        let answer = await this.musicFetch(address, 'link');
        if (answer === AUDIO) return own();
        let link = readLink(s, answer);
        // No link from a NeteaseCloudMusicApi-style backend: asked once more as a Chinese IP (core/music.js asChina).
        const again = !link && asChina(address);
        if (again) { const second = await this.musicFetch(again, 'link').catch(() => null); if (second === AUDIO) return playable(again, globalThis.location?.protocol); if (second) { const found = readLink(s, second); if (found) { link = found; answer = second; } } }
        if (!link) throw Error(`「${s.name}」没有给出播放链接：${missingLink(s, answer)}`);
        const out = playable(link, globalThis.location?.protocol);
        // Only the 30-second preview: kept, so the player can say why the song stops (core/music.js trialOnly).
        if (trialOnly(answer)) { this.trialLinks ??= new Set(); this.trialLinks.add(out); if (this.trialLinks.size > 50) this.trialLinks.delete(this.trialLinks.values().next().value); }
        return out;
    }
    /** What to say when a link from musicLink plays (a Go Music song found on another platform), or ''. */
    musicNote(link) { return this.musicNotes?.get(link) || ''; }
    /** Whether a link from musicLink is only a 30-second preview (a 会员 song, the source not logged in). */
    musicTrial(link) { return !!this.trialLinks?.has(link); }
    async musicLyric(sourceId, songId, hint = {}) {
        const s = this.musicSource(sourceId);
        if (isGoMusic(s)) {
            const song = readGoId(songId);
            if (!song) return '';
            try { const data = goData(await this.musicFetch(goUrl(s.base, 'music/lyric', { id: song.id, source: song.platform }))); return typeof data?.lyric === 'string' ? data.lyric.slice(0, 60000) : ''; } catch { return ''; }
        }
        if (!s.lyric) return '';
        try { const value = pickPath(await this.musicFetch(fillSource(s.lyric, { id: songId, title: hint.title, artist: hint.artist })), s.lyricPath); return typeof value === 'string' ? value.slice(0, 60000) : ''; } catch { return ''; }
    }
    // ---------- Go Music (core/go-music.js) ----------
    /** A Go Music source: saved (by id) or a draft being set up. */
    goSource(id) {
        const s = this.musicSource(id);
        if (!isGoMusic(s)) throw Error('这不是 Go Music 音源');
        return s;
    }
    /**
     * Requests that send or answer with Cookies (the logins, 扫码): straight to the backend, else through the tavern's
     * own proxy, and never into the request log — the backend names Cookies by platform, so the log would not hide them.
     */
    async goPrivate(url, init = {}) {
        let response = null;
        if (onTavern(url)) {
            try { response = await this.assetFetch(url, { ...init, credentials: 'same-origin', headers: { ...this.tavernHeaders(), ...init.headers } }); }
            catch { response = null; }
            if (!response) throw Error('连不上酒馆伴侣音乐接口：请确认服务端伴侣插件已启动');
        } else {
            try { response = await this.assetFetch(url, { ...init, credentials: 'omit' }); }
            catch { response = await this.assetFetch('/proxy/' + encodeURIComponent(url), { ...init, credentials: 'same-origin', headers: {...this.tavernHeaders(), ...init.headers} }).catch(() => null); }
            if (!response) throw Error('连不上 Go Music：地址不对，或者后端没有开着');
        }
        let json = null;
        try { json = await response.json(); } catch { /* not JSON */ }
        if (!response.ok) throw Error(`音源后端回答：${String(json?.msg || json?.error || 'HTTP ' + response.status).slice(0, 200)}`);
        return json;
    }
    /** Which platforms the backend holds a login for: {qq: true, …} (the Cookies stay with the backend). */
    async goMusicQrSources(sourceId) {
        this.assertOpen();
        const data = goData(await this.goPrivate(goUrl(this.goSource(sourceId).base, 'system/qr_login/sources')));
        if (!Array.isArray(data)) throw Error('音源没有返回扫码方式');
        return data.map(row => typeof row === 'string' ? row : row?.source).filter(key => typeof key === 'string');
    }
    async goMusicLogins(sourceId) {
        this.assertOpen();
        return goLogins(await this.goPrivate(goUrl(this.goSource(sourceId).base, 'system/cookies')));
    }
    /** A Cookie the user pasted, sent on to the backend (empty: logged out there); the phone keeps nothing of it. */
    async goMusicSetCookie(sourceId, platform, cookie) {
        this.assertOpen();
        const s = this.goSource(sourceId);
        if (!GO_LOGINS.some(l => l.id === platform)) throw Error('这个平台不能登录');
        const value = String(cookie ?? '').replace(/^\s*cookie\s*:\s*/i, '').trim().slice(0, 20000);
        await this.goPrivate(goUrl(s.base, 'system/cookies'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [platform]: value }) });
        this.emit('music', { logins: true });
        return this.goMusicLogins(sourceId);
    }
    /** 扫码登录 started: {key, url (to draw), image (the platform's own picture, when it gives one), expiresAt}. */
    async goMusicQr(sourceId, way) {
        this.assertOpen();
        const s = this.goSource(sourceId);
        const supported = way === 'soda' ? (await this.goMusicQrSources(sourceId).catch(() => [])).includes(way) : GO_LOGINS.some(l => l.qr.includes(way));
        if (!supported) throw Error('这个平台不能扫码登录');
        return goQrSession(goData(await this.goPrivate(goUrl(s.base, `system/qr_login/${way}`), { method: 'POST' })));
    }
    /** Where a 扫码登录 is ({status, message}); on success the backend has kept the login itself. */
    async goMusicQrCheck(sourceId, way, key) {
        this.assertOpen();
        const s = this.goSource(sourceId), state = goQrState(goData(await this.goPrivate(goUrl(s.base, `system/qr_login/${way}`, { key }))));
        if (state.status === 'success') this.emit('music', { logins: true });
        return state;
    }
    /** The logged-in account's own playlists on a platform (我喜欢, made, kept), as groups to open or take in. */
    async goMusicAccountLists(sourceId, platform) {
        this.assertOpen();
        const s = this.goSource(sourceId);
        let json;
        try { json = await this.musicFetch(goUrl(s.base, 'playlist/user', { source: platform, page: 1, limit: 100 })); }
        catch (error) { if (/\b401\b/.test(error.message)) throw Error(`${GO_PLATFORMS[platform] || platform}还没登录：先登录再来读`); throw error; }
        return goGroups(s, goData(json)?.playlists, 'playlist');
    }
    /** 发现: the backend's 推荐歌单 (what 'recommend'), its 歌单分类 ('categories') or a category's playlists ('category'). */
    async goMusicDiscover(sourceId, { what = 'recommend', platform = '', category = '', page = 1 } = {}) {
        this.assertOpen();
        const s = this.goSource(sourceId);
        if (what === 'categories') return goCategories(goData(await this.musicFetch(goUrl(s.base, 'playlist/categories', { sources: s.platforms }))));
        if (what === 'category') return goGroups(s, goData(await this.musicFetch(goUrl(s.base, 'playlist/category', { source: platform, category_id: category, page: Math.max(1, Math.floor(page) || 1), limit: 30 })))?.playlists, 'playlist');
        const recommended = goData(await this.musicFetch(goUrl(s.base, 'playlist/recommend', { sources: s.platforms })));
        return goGroups(s, Array.isArray(recommended) ? recommended : recommended?.playlists, 'playlist');
    }
    /**
     * Resolve the original link before playing through /stream, which handles the platform's referer.
     * If the original lookup fails, /switch looks for the same song.
     */
    async goMusicLink(s, songId, hint = {}) {
        const song = readGoId(songId), here = globalThis.location?.protocol;
        if (!song) throw Error('这首歌的信息不全：重新搜一次再放');
        const params = goSongParams(song, hint), platform = GO_PLATFORMS[song.platform] || song.platform;
        let reason = '没有返回播放链接';
        try {
            const data = goData(await this.musicFetch(goUrl(s.base, 'music/url', params), 'go-json'));
            if (typeof data?.url === 'string' && /^https?:\/\/\S+$/i.test(data.url.trim())) {
                return playable(goUrl(s.base, 'music/stream', params), here);
            }
        } catch (error) { reason = error.message; }
        let fallback = '别的平台也没找到能播放的版本';
        if (String(params.name).trim()) {
            try {
                const other = goData(await this.musicFetch(goUrl(s.base, 'music/switch', { name: params.name, artist: params.artist, source: song.platform, duration: params.duration }), 'go-json'));
                if (goItem(other)) {
                    const match = goSongParams({ ...other, platform: other.source }, { title: other.name || params.name, artist: other.artist || params.artist });
                    const out = playable(goUrl(s.base, 'music/stream', match), here);
                    (this.musicNotes ??= new Map()).set(out, `「${params.name}」在${platform}放不了，换成了${GO_PLATFORMS[other.source] || other.source}的`);
                    if (this.musicNotes.size > 50) this.musicNotes.delete(this.musicNotes.keys().next().value);
                    return out;
                }
            } catch (error) {
                if (error.status !== 404 || !/no (?:playable )?match$/i.test(error.message)) fallback = `换源失败（${error.message}）`;
            }
        } else {
            fallback = '缺少歌名，无法换源';
        }
        throw Error(`Go Music 未能获取${platform}的播放链接（${reason}）。${fallback}`);
    }
    /** The 歌单 (全部): songs without their files. */
    async listSongs() { this.assertOpen(); return (await this.music.list('song')).map(({ blob, ...row }) => row); }
    async songBlob(id) { const row = await this.music.get(id); return row?.blob || null; }
    /** Adds files ({title, artist, blob}) or source songs ({title, artist, source, songId}) to the 歌单. */
    async addSongs(list) { return (await this.storeSongs(list)).added; }
    /** Adds songs to the 歌单 and puts them into one the user made: {added: the songs new to the 歌单, kept: how many
     *  went into that one (those in it already stay where they are)}. */
    async addSongsTo(playlistId, list) {
        const { added, ids } = await this.storeSongs(list);
        const { kept } = await this.addToPlaylist(playlistId, ids);
        return { added, kept };
    }
    /**
     * Songs from files picked many at a time ({title, artist, lyric?, blob, file}): a file that cannot be kept is skipped
     * and said why, one the 歌单 has already (the same file, core/music.js sameFile) is not kept twice — it only gets the
     * lyrics that came with it. at: the time of the first; each after it a millisecond older, so what was picked stays in
     * its order with the newest on top. {added, ids (each song's own, new or the one here already), same: the names
     * here already, skipped: [{name, why}], lyrics: how many of those here already got lyrics}.
     */
    async addSongFiles(list, { at = Date.now() } = {}) { return this.storeSongs(list, { picked: true, at }); }
    /** .lrc files picked without their songs ([{file, lyric}]): each given to the 本机的歌 of the same name (core/music.js
     *  lyricOwner). {given: how many songs got lyrics, missed: the files no song is for}. */
    async addLyrics(list) {
        this.assertOpen();
        const songs = (await this.listSongs()).filter(s => s.origin === 'file'), missed = [];
        let given = 0;
        for (const { file, lyric } of list) {
            const song = lyric && lyricOwner(String(file), songs);
            if (!song) { missed.push(String(file)); continue; }
            await this.music.change(song.id, row => { row.lyric = String(lyric).slice(0, 60000); row.updatedAt = Date.now(); });
            given++;
        }
        if (given) this.emit('music', { library: true });
        return { given, missed };
    }
    /** Keeps songs in the 歌单: {added: the new ones, ids: each song's own (new, or the one the 歌单 had already)}.
     *  picked: files picked many at a time (addSongFiles): one that cannot be kept is skipped, not the end of it all. */
    async storeSongs(list, { picked = false, at = 0 } = {}) {
        this.assertOpen();
        const now = Date.now(), have = await this.listSongs(), ids = [], same = [], skipped = [], lyrics = [];
        // a source's songs already here (or earlier in this list), by where they are; the files, when picked
        const known = new Map(have.filter(h => h.origin === 'source').map(h => [h.source + '\n' + h.songId, h]));
        const files = picked ? have.filter(h => h.origin === 'file') : [];
        const rows = list.map((value, i) => {
            const name = String(value?.file || value?.title || '').slice(0, 200);
            let row;
            const bad = why => { if (!picked) throw Error(`「${row.title}」${why}`); skipped.push({ name, why }); return null; };
            try { row = songRow({ ...value, origin: value.blob ? 'file' : 'source' }, at ? at - i : now + i); }
            catch (error) { if (!picked) throw error; skipped.push({ name, why: error.message }); return null; }
            if (row.origin === 'source') {
                const k = row.source + '\n' + row.songId, dup = known.get(k);
                ids.push((dup || row).id);
                if (dup) return null;
                known.set(k, row);
                return row;
            }
            let blob;
            try { blob = ownBlob(value.blob); } catch { return bad('不是能用的音频文件'); }
            if (!blob.size) return bad('是空文件');
            if (blob.size > MUSIC_LIMITS.file) return bad(`太大了（一首最多 ${MUSIC_LIMITS.file / 1024 / 1024} MB）`);
            const type = String(blob.type || '').toLowerCase();
            if (type && !type.startsWith('audio/') && !['application/octet-stream', 'video/mp4', 'video/webm', 'video/ogg'].includes(type)) return bad('不是音频文件');
            const file = picked && value.file ? { file: String(value.file).slice(0, 200) } : {};
            if (picked) {
                const dup = files.find(h => sameFile({ ...row, ...file, size: blob.size }, h));
                if (dup) { ids.push(dup.id); same.push(name); if (row.lyric && row.lyric !== dup.lyric) lyrics.push([dup.id, row.lyric]); return null; }
                files.push({ ...row, ...file, size: blob.size });
            }
            ids.push(row.id);
            return { ...row, ...file, blob, size: blob.size, mime: type };
        }).filter(Boolean);
        if (have.length + rows.length > MUSIC_LIMITS.songs) throw Error(`歌单最多 ${MUSIC_LIMITS.songs} 首`);
        if (rows.length) await this.music.put(rows);
        for (const [id, lyric] of lyrics) await this.music.change(id, row => { row.lyric = lyric; row.updatedAt = Date.now(); }).catch(() => null);
        if (rows.length || lyrics.length || !picked) this.emit('music', { library: true });
        return { added: rows.map(({ blob, ...row }) => row), ids, same, skipped, lyrics: lyrics.length };
    }
    /** The 歌单 the user made: [{id, name, at, songs: [song ids, the newest on top]}], in the order they were made. */
    async listPlaylists() { this.assertOpen(); return (await this.music.list('playlist')).sort((a, b) => a.at - b.at); }
    /** Makes a 歌单 ({name}) or renames one ({id, name}). */
    async savePlaylist({ id = '', name = '' } = {}) {
        this.assertOpen();
        const title = String(name || '').trim().slice(0, 40), all = await this.listPlaylists();
        if (!title) throw Error('给歌单起个名字');
        if (all.some(p => p.name === title && p.id !== id)) throw Error(`已经有叫「${title}」的歌单了`);
        let row;
        if (id) row = await this.music.change(id, p => { p.name = title; p.updatedAt = Date.now(); }).catch(listGone);
        else {
            if (all.length >= MUSIC_LIMITS.lists) throw Error(`最多建 ${MUSIC_LIMITS.lists} 个歌单`);
            // (Later than the last one, also within the same millisecond: the 歌单 stay in the order they were made.)
            [row] = await this.music.put([{ id: 'playlist:' + globalThis.crypto.randomUUID().slice(0, 8), kind: 'playlist', at: Math.max(Date.now(), (all.at(-1)?.at || 0) + 1), name: title, songs: [] }]);
        }
        this.emit('music', { library: true });
        return row;
    }
    /** Deletes a 歌单 the user made: its songs stay in 全部, or (withSongs) go too — but for those in another 歌单. */
    async deletePlaylist(id, { withSongs = false } = {}) {
        this.assertOpen();
        if (withSongs) {
            const lists = await this.listPlaylists(), elsewhere = new Set(lists.filter(p => p.id !== id).flatMap(p => p.songs));
            const gone = (lists.find(p => p.id === id)?.songs || []).filter(s => !elsewhere.has(s));
            if (gone.length) await this.music.removeMany(gone);
            this.noteGone('music', gone);
        }
        await this.music.remove(id);
        this.noteGone('music', [id]);
        this.emit('music', { library: true });
        return true;
    }
    /** Puts songs of the 歌单 into one the user made, on top: {playlist, kept: how many were not in it yet}. */
    async addToPlaylist(id, songIds) {
        this.assertOpen();
        const known = new Set((await this.listSongs()).map(s => s.id)), want = [...new Set(songIds.map(String))].filter(s => known.has(s));
        let kept = 0;
        const playlist = await this.music.change(id, p => {
            const inside = new Set(p.songs), fresh = want.filter(s => !inside.has(s));
            if (p.songs.length + fresh.length > MUSIC_LIMITS.songs) throw Error(`一个歌单最多 ${MUSIC_LIMITS.songs} 首`);
            kept = fresh.length;
            p.songs = [...fresh, ...p.songs];
            p.updatedAt = Date.now();
        }).catch(listGone);
        this.emit('music', { library: true });
        return { playlist, kept };
    }
    /** Takes songs out of a 歌单 the user made (they stay in 全部). */
    async removeFromPlaylist(id, songIds) {
        this.assertOpen();
        const gone = new Set(songIds.map(String));
        const playlist = await this.music.change(id, p => { p.songs = p.songs.filter(s => !gone.has(s)); p.updatedAt = Date.now(); }).catch(listGone);
        this.emit('music', { library: true });
        return playlist;
    }
    async updateSong(id, patch = {}) {
        const saved = await this.music.change(id, row => {
            if ('title' in patch) { const t = String(patch.title || '').trim().slice(0, 200); if (!t) throw Error('歌名不能空着'); row.title = t; }
            if ('artist' in patch) row.artist = String(patch.artist || '').trim().slice(0, 200);
            if ('lyric' in patch) { if (patch.lyric) row.lyric = String(patch.lyric).slice(0, 60000); else delete row.lyric; }
            row.updatedAt = Date.now();
        });
        this.emit('music', { library: true });
        const { blob, ...row } = saved; return row;
    }
    /** Deletes songs from the 歌单 (and so from every 歌单 the user made). */
    async deleteSongs(ids) {
        const gone = new Set(ids.map(String));
        await this.music.removeMany([...gone]);
        this.noteGone('music', [...gone]);
        const lists = (await this.music.list('playlist')).filter(p => p.songs.some(s => gone.has(s)));
        if (lists.length) await this.music.put(lists.map(p => ({ ...p, songs: p.songs.filter(s => !gone.has(s)), updatedAt: Date.now() })));
        this.emit('music', { library: true });
        return true;
    }
    /** A song asked for by name (<bgm>, a shared song): the 歌单 first, then the first fitting search result. */
    async findSong(want) {
        // The 歌单 only when the title is the same (晴天 is not 晴天（Live）); a search may be looser.
        const mine = bestMatch((await this.listSongs()).filter(s => matchScore(s, want) >= 2), want);
        if (mine) return mine;
        if (!this.settings.music.sources.some(s => s.enabled)) return null;
        const { songs } = await this.searchMusic([want.title, want.artist].filter(Boolean).join(' ')).catch(() => ({ songs: [] }));
        // Nothing by that name: the search's first song stands in, marked so the player shows what really plays.
        const match = bestMatch(songs, want), found = match || songs[0];
        return found ? { origin: 'source', source: found.source, songId: found.id, title: found.title, artist: found.artist, ...(match ? {} : { standIn: true }) } : null;
    }
    saveSounds(patch) {
        const next = this.getState(), allowed = ['enabled', 'tagMode', 'ambienceVolume', 'sfxVolume', 'vary', 'tapOnly', 'generate', 'versions', 'pack', 'packHidden', 'groups', 'groupOf', 'order', 'make'];
        next.sounds = normalizeSounds({ ...next.sounds, ...Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key))) });
        return this.save(next).sounds;
    }
    /** The shipped pack, read once (none when the plugin has no sounds folder or it cannot be read). */
    packAll() {
        if (!this.soundPack) return Promise.resolve([]);
        this.packLoad ||= this.assetFetch(new URL('pack.json', this.soundPack).href).then(r => r.ok ? r.json() : null).then(pack => packRows(pack, this.soundPack)).catch(() => { this.packLoad = null; return []; });
        return this.packLoad;
    }
    /** The shipped sounds in use: none while the pack is off, and not the ones taken out. */
    async packSounds() {
        const s = this.settings.sounds;
        if (s.pack === false) return [];
        const hidden = new Set(s.packHidden || []);
        return (await this.packAll()).filter(r => !hidden.has(r.id));
    }
    /** The sound library without the audio: the user's own and ElevenLabs-made ones newest first, then the shipped pack. */
    async listSounds() { return [...(await this.sounds.list('sound')).map(({ blob, kind, ...row }) => row), ...(await this.packSounds()).map(({ url, ...row }) => row)]; }
    async soundBlob(id) {
        if (String(id).startsWith('pack:')) {
            const row = (await this.packAll()).find(r => r.id === id);
            if (!row) return null;
            const r = await this.assetFetch(row.url);
            if (!r.ok) throw Error('读不到自带的声音（' + r.status + '）');
            return r.blob();
        }
        const row = await this.sounds.get(id); return row?.kind === 'sound' ? row.blob : null;
    }
    /** How many of the shipped sounds there are, and how many were taken out. */
    async packInfo() { const all = await this.packAll(); return { names: new Set(all.map(r => r.type + '|' + r.name)).size, count: all.length, hidden: (this.settings.sounds.packHidden || []).length }; }
    /** Adds sounds: each {name, type, layer, strength, source, describe, seconds, blob}. The names they answer are no longer missing. */
    async addSounds(list) {
        this.assertOpen();
        const at = Date.now(), rows = (Array.isArray(list) ? list : [list]).map((value, i) => {
            const row = soundRow(value);
            if (!row.name) throw Error('给声音起个名字');
            // Files selected in the phone iframe belong to another window: core/compat.js ownBlob.
            let blob;
            try { blob = ownBlob(value?.blob); }
            catch { throw Error(`「${row.name}」不是能用的音频文件`); }
            if (!blob.size) throw Error(`「${row.name}」不是能用的音频文件`);
            if (blob.size > SOUND_LIMITS.file) throw Error(`「${row.name}」太大了（单个声音最多 ${SOUND_LIMITS.file / 1024 / 1024} MB）`);
            const type = String(blob.type || '').toLowerCase();
            if (type && !type.startsWith('audio/') && !['application/octet-stream', 'video/webm', 'video/ogg'].includes(type)) throw Error(`「${row.name}」不是音频文件`);
            return { ...row, id: crypto.randomUUID(), kind: 'sound', at: at + i, mime: type.startsWith('audio/') ? type : 'audio/mpeg', size: blob.size, blob };
        });
        if (!rows.length) return [];
        await this.sounds.put(rows);
        for (const key of new Set(rows.map(r => missingKey(r.type, r.name)))) await this.sounds.remove(key);
        this.emit('sounds', {});
        return rows.map(({ blob, kind, ...row }) => row);
    }
    /** Renames or re-sorts a sound: name, type, layer, strength, describe. */
    async updateSound(id, patch = {}) {
        const allowed = ['name', 'type', 'layer', 'strength', 'describe'];
        if (String(id).startsWith('pack:')) throw Error('自带的声音不能改：可以删掉它，再自己传一个');
        const row = await this.sounds.change(id, doc => {
            if (doc.kind !== 'sound') throw Error('这个声音已经不在了');
            const next = soundRow({ ...doc, ...Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key))) });
            if (!next.name) throw Error('给声音起个名字');
            Object.assign(doc, next);
        });
        await this.sounds.remove(missingKey(row.type, row.name));
        this.emit('sounds', {});
        const { blob, kind, ...rest } = row;
        return rest;
    }
    async deleteSounds(ids) {
        const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean))];
        // A shipped sound is only taken out of use (it can come back); the others are deleted.
        const pack = list.filter(id => id.startsWith('pack:'));
        if (pack.length) this.saveSounds({ packHidden: [...(this.settings.sounds.packHidden || []), ...pack] });
        for (const id of list) if (!id.startsWith('pack:')) await this.sounds.remove(id);
        this.noteGone('sounds', list.filter(id => !id.startsWith('pack:')));
        if (list.length) this.emit('sounds', {});
        return list.length;
    }
    /** 缺的声音: {type, name, describe, count, at}, the most recent first. */
    async soundMissing() { return (await this.sounds.list('missing')).map(({ kind, id, ...row }) => row); }
    async noteMissing({ type, name, describe = '' } = {}) {
        name = soundName(name);
        if (!name || !SOUND_KINDS.includes(type)) return;
        const id = missingKey(type, name), old = await this.sounds.get(id);
        await this.sounds.put([{ id, kind: 'missing', type, name, describe: String(describe || old?.describe || '').slice(0, 200), count: (old?.count || 0) + 1, at: Date.now() }], { keep: 60 });
        this.emit('sounds', { missing: true });
    }
    async dismissMissing(type, name) { await this.sounds.remove(missingKey(type, name)); this.emit('sounds', { missing: true }); }
    /** Has ElevenLabs make a sound from an English description and keeps it (an ambience loops: about 22 seconds). */
    async generateSound({ name, type = 'sfx', describe = '' } = {}, signal) {
        this.assertOpen();
        if (!this.providers.currentKey('eleven')) throw Error('要先在引擎 App 里填 ElevenLabs 的密钥，才能生成音效');
        const text = String(describe || '').trim();
        if (!/[a-z]/i.test(text)) throw Error('写一句英文描述（比如 heavy wooden door knock），ElevenLabs 才知道做什么声音');
        const ambience = type === 'ambience', o = normalizeSfx(this.settings.sounds.make);
        // (A loop is never WAV: an ambience made this way is MP3 at the quality chosen, or plain MP3.)
        const format = ambience && SFX_FORMATS[o.format].noLoop ? SFX_FORMATS.mp3.id : SFX_FORMATS[o.format].id;
        const blob = await this.providers.soundEffect({ text, loop: ambience, seconds: ambience ? 22 : 0, model: SFX_MODELS[o.model], influence: o.influence, format }, signal);
        this.ledger.sfx();
        const [row] = await this.addSounds([{ name, type, layer: 'bed', source: 'eleven', describe: text, blob }]);
        return row;
    }
    /**
     * 「ElevenLabs 做一个声音」 (0.9.37): one take with the page's options, not kept until the user keeps it.
     * text: the English prompt (the page has the text model write it when 改写 is on). Answers {blob, cost, text}.
     */
    async makeSoundTake({ text = '', model, loop, seconds, influence, format } = {}, signal) {
        this.assertOpen();
        if (!this.providers.currentKey('eleven')) throw Error('要先在引擎 App 里填 ElevenLabs 的密钥，才能生成音效');
        const prompt = String(text || '').trim().slice(0, SFX_LIMITS.text);
        if (!/[a-z]/i.test(prompt)) throw Error('要一句英文描述：写英文，或者打开「改写」让小手机的文字模型翻成英文');
        const o = normalizeSfx({ model, loop, seconds, influence, format });
        const take = await this.providers.soundEffectTake({ text: prompt, model: SFX_MODELS[o.model], loop: o.loop, seconds: o.seconds, influence: o.influence, format: SFX_FORMATS[o.format].id }, signal);
        this.ledger.sfx();
        return { blob: take.blob, cost: take.cost, text: prompt };
    }
    /** A take the user keeps: into the library as an ElevenLabs sound, under its name and kind. */
    async keepSoundTake({ name, type = 'sfx', layer = 'bed', describe = '', blob } = {}) {
        if (!(blob instanceof Blob) && typeof blob?.arrayBuffer !== 'function') throw Error('这个版本已经不在了');
        const [row] = await this.addSounds([{ name, type, layer: type === 'ambience' && layer === 'dot' ? 'dot' : 'bed', source: 'eleven', describe: String(describe || '').slice(0, SFX_LIMITS.text), blob }]);
        return row;
    }
    /** 导出音效包: the chosen sounds (all when none are named) in one file to share. */
    async exportSounds(ids = null, name = '') {
        const wanted = Array.isArray(ids) && ids.length ? new Set(ids) : null;
        // Only the user's own and ElevenLabs-made sounds: everyone has the shipped pack.
        const rows = (await this.sounds.list('sound')).filter(r => !wanted || wanted.has(r.id)).reverse();
        if (!rows.length) throw Error('还没有声音可以导出');
        const sounds = [];
        for (const r of rows) sounds.push({ ...soundRow(r), mime: r.mime, data: await this.base64(r.blob) });
        return new Blob([JSON.stringify({ format: PACK_FORMAT, version: 1, name: String(name || '').slice(0, 60), at: Date.now(), sounds })], { type: 'application/json' });
    }
    /** 导入音效包: adds the pack's sounds (one already here, same name, kind and size, is skipped). source: who made them (自带 for the shipped pack). */
    async importSounds(file, { source = '' } = {}) {
        const pack = readPack(typeof file === 'string' ? file : await file.text());
        const have = new Set((await this.sounds.list('sound')).map(r => [r.type, r.name, r.layer, r.size].join('|')));
        const add = [];
        for (const s of pack.sounds) {
            let bytes;
            try { bytes = Uint8Array.from(atob(s.data), c => c.charCodeAt(0)); } catch { continue; }
            const key = [s.type, s.name, s.layer, bytes.length].join('|');
            if (have.has(key)) continue;
            have.add(key);
            add.push({ ...s, ...(source ? { source } : {}), blob: new Blob([bytes], { type: s.mime }) });
        }
        await this.addSounds(add);
        return { added: add.length, skipped: pack.sounds.length - add.length, name: pack.name };
    }
    // ---------- 助手 ----------
    /** Assistant settings never contain chat history or the tavern's assembled request context. */
    saveAssistant(patch) {
        validateAssistantPatch(patch);
        const next = this.getState();
        const proposed = { ...next.assistant, ...clone(patch) };
        if (proposed.activePreset !== 'companion' && !proposed.presets.some(p => p.id === proposed.activePreset)) throw Error('请选择存在的助手预设');
        next.assistant = normalizeAssistant(proposed);
        const result = this.save(next).assistant;
        this.emit('assistant', { settings: true });
        return result;
    }
    /** Assistant conversations belong to this account, independently of the open story/card. With a query: only those
     *  whose title or words have it (any case); one found in the words has match, the words around the first place. */
    async assistantThreads(query = '') {
        this.assertOpen();
        const rows = await this.apps.list('assistant'), wanted = typeof query === 'string' ? query.trim().toLowerCase() : '';
        if (!wanted) return rows.map(assistantSummary);
        const found = [];
        for (const thread of rows) {
            if (String(thread.title || '').toLowerCase().includes(wanted)) { found.push(assistantSummary(thread)); continue; }
            for (const m of thread.messages || []) {
                const words = (m.role === 'assistant' ? assistantThoughts(m.text, m.meta?.reasoningFormat).text : String(m.text || '')).replaceAll(ASSISTANT_IMAGE_SLOT, ' ');
                const at = words.toLowerCase().indexOf(wanted);
                if (at < 0) continue;
                const from = Math.max(0, at - 16);
                found.push({...assistantSummary(thread), match: (from ? '…' : '') + words.slice(from, at + wanted.length + 40).replace(/\s+/g, ' ').trim()});
                break;
            }
        }
        return found;
    }
    async assistantThread(id) {
        this.assertOpen();
        const thread = await this.apps.get(assistantId(id));
        return thread?.kind === 'assistant' ? assertAssistantThread(thread) : null;
    }
    // Assistant books share the conversation's database so edits and summary commits can
    // check the same revision in one transaction. Chat books keep their existing database.
    async assistantMemoryData(id, vector = false) {
        this.assertOpen(); assistantId(id);
        const key = vector ? 'vec:' + id : bookId(id), rows = await this.apps.getMany([id, key]);
        const thread = rows.get(id), doc = rows.get(key);
        if (thread?.kind !== 'assistant' || !doc || doc.memoryRevision !== (thread.memoryRevision || 0)) return vector ? null : emptyBook(id);
        return doc;
    }
    assistantMemoryBook(id) { return this.assistantMemoryData(id); }
    assistantMemoryVectors(id) { return this.assistantMemoryData(id, true); }
    async assistantMemoryChange(id, change, name = '', expectedRevision, expectedMemoryRevision) {
        this.assertOpen(); assistantId(id);
        const key = bookId(id);
        const saved = await this.apps.changeRelated(id, [key], (thread, docs) => {
            assertAssistantThread(thread);
            if ((expectedRevision !== undefined && (thread.revision || 0) !== expectedRevision) || (expectedMemoryRevision !== undefined && (thread.memoryRevision || 0) !== expectedMemoryRevision)) throw Error('助手会话或记忆已变化，这次整理没有写入');
            const old = docs.get(key), current = old?.memoryRevision === (thread.memoryRevision || 0) ? old : emptyBook(id, name);
            const next = {...cleanBook(change(clone(current))), memoryRevision: thread.memoryRevision || 0};
            next.threadId = id; next.id = key;
            thread.at = thread.updatedAt = Math.max(Date.now(), (thread.updatedAt || 0) + 1);
            docs.set(key, next); return next;
        });
        this.emit('memory', {threadId: id, persisted: true});
        return saved;
    }
    async assistantMemorySaveVectors(id, doc, expectedRevision, expectedMemoryRevision) {
        this.assertOpen(); assistantId(id);
        const key = 'vec:' + id;
        return this.apps.changeRelated(id, [key], (thread, docs) => {
            assertAssistantThread(thread);
            if ((expectedRevision !== undefined && (thread.revision || 0) !== expectedRevision) || (expectedMemoryRevision !== undefined && (thread.memoryRevision || 0) !== expectedMemoryRevision)) throw Error('助手会话或记忆已变化，检索缓存没有写入');
            const next = {...clone(doc), id: key, kind: 'vectors', threadId: id, at: Date.now(), memoryRevision: thread.memoryRevision || 0};
            docs.set(key, next); return next;
        });
    }
    async assistantMemoryRevise(id, change = null) {
        this.assertOpen(); assistantId(id);
        const key = bookId(id), vector = 'vec:' + id;
        const saved = await this.apps.changeRelated(id, [key, vector], (thread, docs) => {
            assertAssistantThread(thread);
            const old = docs.get(key), current = old?.memoryRevision === (thread.memoryRevision || 0) ? old : emptyBook(id, thread.title);
            const next = change ? cleanBook(change(clone(current))) : null;
            thread.memoryRevision = (thread.memoryRevision || 0) + 1;
            thread.at = thread.updatedAt = Math.max(Date.now(), (thread.updatedAt || 0) + 1);
            if (next) { next.threadId = id; next.id = key; next.memoryRevision = thread.memoryRevision; }
            docs.set(key, next); docs.set(vector, null);
            return next || emptyBook(id, thread.title);
        });
        this.emit('memory', {threadId: id, reset: true, persisted: true}); return saved;
    }
    assistantMemoryForget(id) { return this.assistantMemoryRevise(id).then(() => {}); }
    async newAssistantThread() {
        this.assertOpen();
        const now = Date.now(), thread = { id: 'assistant:' + crypto.randomUUID(), kind: 'assistant', title: '新对话', createdAt: now, updatedAt: now, at: now, messages: [] };
        const [saved] = await this.apps.put([thread]);
        this.emit('assistant', { threadId: saved.id, persisted: true });
        return saved;
    }
    async appendAssistantMessage(id, value, expectedLastId, expectedRevision) {
        this.assertOpen();
        if (expectedLastId != null && (typeof expectedLastId !== 'string' || !expectedLastId.trim() || expectedLastId.length > 200)) throw Error('助手消息定位无效');
        const message = assistantMessage(value);
        const saved = await this.apps.change(assistantId(id), thread => {
            assertAssistantThread(thread);
            if (expectedRevision !== undefined && (thread.revision || 0) !== expectedRevision) throw Error('助手会话已变化，这次回复没有写入');
            // Check and append share the same IndexedDB readwrite transaction, including across tabs.
            if (expectedLastId != null && thread.messages.at(-1)?.id !== expectedLastId) throw Error('助手会话已变化，这次回复没有写入');
            if (thread.messages.length >= ASSISTANT_LIMITS.messages) throw Error('这条助手会话已达到 500 条消息，请新建对话后继续');
            const now = Math.max(Date.now(), Number(thread.updatedAt || thread.at) + 1);
            message.at = now;
            if (message.role === 'user' && !thread.titleEdited && !thread.messages.some(item => item.role === 'user')) thread.title = assistantFirstTitle(message);
            thread.messages.push(message);
            thread.revision = (thread.revision || 0) + 1;
            thread.at = thread.updatedAt = now;
        });
        this.emit('assistant', { threadId: saved.id, persisted: true });
        return saved;
    }
    async mutateAssistantThread(id, mutate, {history = true, changedMessage = ''} = {}) {
        this.assertOpen();
        const saved = await this.apps.changeRelated(assistantId(id), [bookId(id), 'vec:' + id], (thread, docs) => {
            assertAssistantThread(thread);
            const before = history ? clone(thread.messages) : [];
            mutate(thread);
            if (history) {
                thread.revision = (thread.revision || 0) + 1;
                const old = docs.get(bookId(id)), revision = thread.memoryRevision || 0;
                const time = m => m.variants?.[0]?.at ?? m.at;
                const changed = before.filter(m => { const now = thread.messages.find(n => n.id === m.id); return !now || JSON.stringify([m.role, m.text, m.attachments]) !== JSON.stringify([now.role, now.text, now.attachments]); }).map(time);
                thread.memoryRevision = revision + 1;
                const left = thread.messages.map(m => ({id: m.id, at: time(m), from: m.role === 'user' ? 'me' : '助手', kind: 'text', text: m.text || '【附件】'}));
                const onlyLast = changedMessage && before.at(-1)?.id === changedMessage;
                docs.set(bookId(id), onlyLast && old?.memoryRevision === revision ? {...pruneBook(old, changed, left), memoryRevision: thread.memoryRevision} : null);
                docs.set('vec:' + id, null);
            }
            thread.at = thread.updatedAt = Math.max(Date.now(), Number(thread.updatedAt || thread.at) + 1);
            return thread;
        });
        this.emit('assistant', { threadId: saved.id, persisted: true, ...(history ? {memoryReset: true} : {}) }); return saved;
    }
    async renameAssistantThread(id, title) {
        if (typeof title !== 'string' || !title.trim() || title.trim().length > ASSISTANT_LIMITS.title) throw Error('会话名字请填写 1–80 个字符');
        return this.mutateAssistantThread(id, thread => { thread.title = title.trim(); thread.titleEdited = true; }, {history: false});
    }
    /** A message's words changed. A reply's thinking is kept apart (in meta.reasoning) and expectedText is its words as
     *  shown; a reply with a picture keeps its words. */
    async editAssistantMessage(id, messageId, text, expectedText) {
        const maxLen = Math.max(ASSISTANT_LIMITS.reply, ASSISTANT_LIMITS.text);
        if (typeof text !== 'string' || text.length > maxLen) throw Error(`消息格式无效或超过 ${maxLen} 字符`);
        return this.mutateAssistantThread(id, thread => {
            const message = thread.messages.find(m => m.id === messageId);
            if (!message) throw Error('这条消息已经不在了');
            if (message.role === 'user') {
                if (text.length > ASSISTANT_LIMITS.text) throw Error(`消息格式无效或超过 ${ASSISTANT_LIMITS.text} 字符`);
                if (expectedText !== undefined && message.text !== expectedText) throw Error('这条消息已经被修改，请重新打开编辑');
                if (!text.trim() && !message.attachments?.length) throw Error('消息不能为空');
                message.text = text.trim(); message.editedAt = Date.now();
                return;
            }
            if (message.meta?.image) throw Error('带图片的回复不能编辑');
            const parts = assistantThoughts(message.text, message.meta?.reasoningFormat);
            if (expectedText !== undefined && parts.text.trim() !== expectedText.trim()) throw Error('这条回复已经变了，请重新打开编辑');
            if (!text.trim()) throw Error('回复不能为空');
            const reasoning = [message.meta?.reasoning?.trim(), parts.reasoning.trim()].filter(Boolean).filter((value, i, all) => all.indexOf(value) === i).join('\n\n');
            const meta = assistantMeta({...message.meta, reasoning});
            message.text = text.trim(); message.meta = meta; message.editedAt = Date.now();
            const shown = message.selected || 0;
            if (Array.isArray(message.variants) && message.variants[shown]) message.variants[shown] = {...message.variants[shown], text: message.text, meta};
        });
    }
    /** 从这里新开: a new conversation with this one's messages up to that one (words, files and pictures as they are). */
    async forkAssistantThread(id, messageId) {
        const source = await this.assistantThread(id);
        if (!source) throw Error('这条助手会话已经不在了');
        const index = source.messages.findIndex(m => m.id === messageId);
        if (index < 0) throw Error('这条消息已经不在了');
        const now = Date.now(), title = assistantClip(source.title || '新对话', ASSISTANT_LIMITS.title - 4) + '（分叉）';
        const thread = { id: 'assistant:' + crypto.randomUUID(), kind: 'assistant', title, titleEdited: true, createdAt: now, updatedAt: now, at: now, messages: clone(source.messages.slice(0, index + 1)) };
        const [saved] = await this.apps.put([thread]);
        this.emit('assistant', { threadId: saved.id, persisted: true });
        return saved;
    }
    /** 接着写: the last reply's words and details, now that more was written after it. */
    async continueAssistantMessage(id, messageId, value, expectedRevision) {
        const result = assistantMessage({ ...value, role: 'assistant' });
        return this.mutateAssistantThread(id, thread => {
            if (expectedRevision !== undefined && (thread.revision || 0) !== expectedRevision) throw Error('助手会话已变化，这次回复没有写入');
            const message = thread.messages.at(-1);
            if (message?.id !== messageId || message.role !== 'assistant') throw Error('这条回复已经不是最后一条了');
            message.text = result.text;
            if (result.meta) message.meta = result.meta; else delete message.meta;
            const shown = message.selected || 0;
            if (Array.isArray(message.variants) && message.variants[shown]) message.variants[shown] = { text: result.text, at: message.at, ...(result.meta ? { meta: result.meta } : {}) };
        }, {changedMessage: messageId});
    }
    /** A title the model wrote: put on only while the conversation still has the one it started with (not renamed). */
    async autoTitleAssistantThread(id, title, expectedTitle) {
        const next = assistantClip(String(title || '').replace(/\s+/g, ' ').trim(), ASSISTANT_LIMITS.title);
        if (!next) return null;
        const thread = await this.assistantThread(id);
        if (!thread || thread.titleEdited || thread.title !== expectedTitle || thread.title === next) return thread;
        return this.mutateAssistantThread(id, row => { if (!row.titleEdited && row.title === expectedTitle) row.title = next; }, { history: false });
    }
    async deleteAssistantMessage(id, messageId) {
        return this.mutateAssistantThread(id, thread => {
            const index = thread.messages.findIndex(m => m.id === messageId);
            if (index < 0) throw Error('这条消息已经不在了');
            thread.messages.splice(index, 1);
        });
    }
    async selectAssistantVariant(id, messageId, selected) {
        return this.mutateAssistantThread(id, thread => {
            const message = thread.messages.find(m => m.id === messageId), variants = message?.variants;
            if (message?.role !== 'assistant' || !Array.isArray(variants) || !Number.isInteger(selected) || !variants[selected]) throw Error('这个回复版本已经不在了');
            message.selected = selected;
            message.text = variants[selected].text; message.meta = variants[selected].meta; message.at = variants[selected].at;
        }, {changedMessage: messageId});
    }
    async addAssistantVariant(id, messageId, value, expectedRevision) {
        const result = assistantMessage({...value, role: 'assistant'});
        return this.mutateAssistantThread(id, thread => {
            if ((thread.revision || 0) !== expectedRevision) throw Error('助手会话已变化，这次回复没有写入');
            const message = thread.messages.find(m => m.id === messageId);
            if (message?.role !== 'assistant') throw Error('这条回复已经不在了');
            const variants = message.variants || [{text: message.text, at: message.at, ...(message.meta ? {meta: message.meta} : {})}];
            if (variants.length >= ASSISTANT_LIMITS.variants) throw Error('这条消息已有 20 个回复版本');
            variants.push({text: result.text, at: result.at, meta: result.meta});
            message.variants = variants; message.selected = variants.length - 1;
            message.text = result.text; message.meta = result.meta; message.at = result.at;
        }, {changedMessage: messageId});
    }
    async clearAssistantThread(id) {
        return this.mutateAssistantThread(id, thread => {
            thread.messages = [];
            thread.titleEdited = false;
            thread.title = '新对话';
        });
    }
    async deleteAssistantThread(id) {
        this.assertOpen();
        const threadId = assistantId(id), thread = await this.apps.get(threadId);
        if (!thread) return false;
        assertAssistantThread(thread);
        await this.apps.removeMany([threadId, bookId(threadId), 'vec:' + threadId]);
        this.noteGone('assistant', [threadId], Math.max(thread.restoredAt || 0, thread.updatedAt || 0));
        this.emit('assistant', { threadId, deleted: true, persisted: true });
        return true;
    }
    // ---------- 朋友圈 ----------
    /** Moments options: {auto, every, dailyMax, images, replyToMe, toStory}. */
    saveMoments(patch) {
        const next = this.getState(), allowed = ['auto', 'every', 'dailyMax', 'images', 'replyToMe', 'toStory'];
        next.moments = normalizeMoments({ ...next.moments, ...Object.fromEntries(Object.entries(patch || {}).filter(([key]) => allowed.includes(key))) });
        return this.save(next).moments;
    }
    saveForum(patch) {
        const next=this.getState();
        next.forum=normalizeForum({...next.forum,...Object.fromEntries(Object.entries(patch||{}).filter(([key])=>['auto','every','dailyMax','images'].includes(key)))});
        return this.save(next).forum;
    }
    async forumAutoToday() {
        const start=new Date();start.setHours(0,0,0,0);
        return new Set((await this.apps.list('forum')).filter(p=>p.source==='auto'&&p.autoBatch&&p.at>=start.getTime()).map(p=>p.autoBatch)).size;
    }
    // ---------- 分区 ----------
    /** The card open in the tavern now: {key, name, members}. With 分区 on, the phone shows that card's own things. */
    setSpace(space) {
        const next = { key: String(space?.key || '').slice(0, 300), name: String(space?.name || '').slice(0, 80), members: (Array.isArray(space?.members) ? space.members : []).map(String).filter(Boolean).slice(0, 30), ...(space?.save ? { save: String(space.save) } : {}) };
        if (next.key === this.space.key && next.save === this.space.save && next.name === this.space.name && next.members.join('\n') === this.space.members.join('\n')) return;
        this.space = next;
        // 按聊天: only a usable identity can claim the card's older things. Never shorten two saves into one.
        if (next.key && validChatSave(next.save) && this.settings.chat?.partition === 'chat' && !this.settings.chat.firstSaves?.[next.key]) {
            const state = this.getState();
            state.chat.firstSaves = { ...state.chat.firstSaves, [next.key]: next.save };
            this.save(state);
        }
        // The card's own characters belong to it (so they do not show up in other cards as roles no story has met).
        if (next.key && next.members.length) this.tagRoles(next.members, next.key);
        this.emit('space', { space: clone(next) });
        if (!this.here()) return;
        this.emit('chat', { threadId: '' }); this.emit('moments', {}); this.emit('forum', {}); this.emit('peek', {});
    }
    /** The settings as the card open now sees them: of roles sharing a name, only its own (core/routes.js rolesSeen). Whoever finds a
     *  role by its name reads this. The settings themselves when nobody shares a name. */
    get seen() { const routes = rolesSeen(this.settings.routes, this.space.key); return routes === this.settings.routes ? this.settings : { ...this.settings, routes }; }
    /** The space lists are filtered by: null only when 分区 is off, pending while the host identity is unavailable. */
    here() { return activeSpace(this.settings, this.space); }
    /** A read/action belongs to this visit, not a later visit to a key with the same text (A → B → A). */
    spaceGuard() {
        const space = this.space, how = this.settings.chat?.partition;
        return () => !this.closed && this.settings.chat?.partition === how && (how === 'none' || this.space === space);
    }
    assertSpaceReady() { if (this.here()?.pending) throw Error('酒馆聊天标识尚未就绪，请等聊天加载完后再试'); }
    /** The key lists are filtered and 查手机 is stored by ('' = shared, also when 分区 is off). */
    spaceKey() { return this.here()?.key || ''; }
    /** The card open now, whether 分区 is on or not: new things remember the card they were made in, so turning 分区 on
     *  later sorts them. ('' when no card is open: shared.) */
    cardKey() { return this.space.key || ''; }
    /** The tavern chat open now, when the tavern says (分区 按聊天): `card#chat`, else ''. New things remember it too. */
    saveKey() { return this.space.key && validChatSave(this.space.save) ? `${this.space.key}#${this.space.save}` : ''; }
    /** What a new thing is marked with. Pending identities must not create shared, untagged data. */
    spaceTag() { this.assertSpaceReady(); return { space: this.cardKey(), ...(this.saveKey() ? { save: this.saveKey() } : {}) }; }
    /** Who the picture rules name: the open card/chat's people and the given speakers (strict: never dump every card). */
    drawCast(speakers = [], options = {}) { return drawCast(this.seen, this.here() || this.space, speakers, options); }
    /** Removes the open card (and its chat-save bindings) from a role's cards list without deleting the role itself. */
    untagRoleCard(id) {
        const card = this.cardKey();
        if (!card) return null;
        const next = this.getState();
        const route = next.routes.find(r => r.id === String(id));
        if (!route) return null;
        const prefix = card + '#';
        const prev = Array.isArray(route.cards) ? route.cards : [];
        const kept = prev.filter(k => k !== card && !String(k).startsWith(prefix));
        if (kept.length !== prev.length) {
            route.cards = kept;
            this.save(next);
        }
        return clone(route);
    }
    /** Contacts eligible for 正文联动手机 story rules: respects active partition, excludes roles in manual non-card
     *  drawing groups or uncarded appearance-only entries unless they belong to this card, spoke in the story, or have
     *  an active phone chat, and even with 分区 off excludes roles explicitly bound only to OTHER cards. */
    storyContacts(only = null, { chatted = null } = {}) {
        const list = this.contacts();
        const here = this.here();
        const card = this.cardKey();
        const members = new Set(this.space?.members || []);
        const spoken = new Set(Array.isArray(only) ? only.map(n => String(n).trim()).filter(Boolean) : []);
        const talked = chatted instanceof Set ? chatted : new Set(Array.isArray(chatted) ? chatted.map(n => String(n).trim()).filter(Boolean) : []);
        const byName = new Map((this.seen.routes || []).map(r => [r.name, r]));
        const groups = this.settings?.roleGroups || [];
        return list.filter(c => {
            if (members.has(c.name) || spoken.has(c.name) || talked.has(c.name)) return true;
            const r = byName.get(c.name);
            if (r && isNonStoryRole(r, groups)) return false;
            if (here || !card) return true;
            if (!r || !Array.isArray(r.cards) || !r.cards.length) return true;
            return r.cards.includes(card) || r.cards.some(k => String(k).startsWith(card + '#'));
        });
    }
    /** The roles that speak in a card's story belong to that card's contacts. Saved only when something changed. */
    tagRoles(names, key = this.space.key) {
        // Met in a tavern chat: that goes for its card as well.
        const keys = key && key === this.saveKey() ? [this.space.key, key] : [key];
        if (!key || !names?.length) return false;
        const want = new Set(names.map(String)), next = this.getState();
        let changed = false;
        for (const route of rolesSeen(next.routes, this.space.key)) {
            if (!want.has(route.name)) continue;
            const cards = Array.isArray(route.cards) ? route.cards : [], add = keys.filter(k => !cards.includes(k));
            if (add.length) { route.cards = [...cards, ...add].slice(-100); changed = true; }
            // Met in a story for the first time: it goes in that card's group.
            if (!cards.length && !route.group) this.#joinCard(next, route, keys[0], keys[0] === this.space.key ? this.space.name : '');
        }
        if (changed) this.save(next);
        return changed;
    }
    /** Contacts of the card open now (all of them when 分区 is off). */
    contacts() { return chatContacts(this.seen, this.here()); }
    /** Who 论坛 and 朋友圈 write about. With 分区 on: the open card's own people (its characters, roles met in its
     *  story or added to it, contacts added under it), not the roles no story has met yet, which can be added from
     *  联系人 →「＋」. All contacts when that leaves no one. */
    crowd() {
        const here = this.here(), all = this.contacts(), groups = this.settings?.roleGroups || [];
        const byName = new Map((this.seen.routes || []).map(r => [r.name, r]));
        const members = new Set(this.space?.members || []);
        const eligible = c => c.source === 'manual' || members.has(c.name) || !isNonStoryRole(byName.get(c.name), groups);
        if (!here) {
            const kept = all.filter(eligible);
            return kept.length ? kept : all;
        }
        const own = all.filter(c => eligible(c) && (c.source === 'manual' || (here.members || []).includes(c.name) || this.settings.routes.some(r => r.name === c.name && roleInSpace(r, here))));
        return own.length ? own : all;
    }
    /** Who the user has blocked here (黑名单): they neither post nor comment in 朋友圈, and their posts stay out of sight. */
    async blockedNames() { return (await this.threads()).filter(t => t.type === 'dm' && t.blocked).map(t => t.members[0]); }
    /** Phone chats of the card open now. A late read never supplies another visit's list. */
    async threads() { const here = this.here(), valid = this.spaceGuard(); const list = await this.chats.list(); return valid() ? list.filter(t => inSpace(t, here)) : []; }
    /** Full chats linked to one story reply, with the same partition/visit guard as the list. */
    async storyThreads(story) { const here = this.here(), valid = this.spaceGuard(); const list = await this.chats.forStory(story); return valid() ? list.filter(t => inSpace(t, here)) : []; }
    /** Direct ids (an open chat or a notification) obey the same filter as the list. */
    async getChatThread(id, options) {
        const here = this.here(), valid = this.spaceGuard();
        const thread = options && typeof options === 'object' ? await this.chats.getWindow(id, options) : await this.chats.get(id);
        return valid() && thread && inSpace(thread, here) ? thread : null;
    }
    /** Windowed read of a chat thread: clones only the requested message slice while preserving partition checks. */
    async getChatThreadWindow(id, options = {}) {
        const here = this.here(), valid = this.spaceGuard(), thread = await this.chats.getWindow(id, options);
        return valid() && thread && inSpace(thread, here) ? thread : null;
    }
    /** Metadata-only read of a chat thread (0 messages cloned) for partition and membership checks. */
    async getChatThreadMeta(id) {
        const here = this.here(), valid = this.spaceGuard(), meta = await this.chats.getMeta(id);
        return valid() && meta && inSpace(meta, here) ? meta : null;
    }
    /** Messages holding these words, in the chats the list shows (core/chats.js searchThreads). */
    async searchChatMessages(query, options = {}) {
        this.assertOpen();
        const here = this.here(), valid = this.spaceGuard(), list = await this.chats.exportThreads();
        return searchThreads(valid() ? list.filter(t => inSpace(t, here) && !(t.type === 'dm' && t.friend?.by === 'me')) : [], query, options);
    }
    /** Removes what was made under the open card (or everything, with 分区 off). */
    async clearHere(list, remove, clearAll) {
        const here = this.here();
        if (here?.pending) return 0;
        if (!here) return clearAll();
        const mine = (await list()).filter(x => here.card ? inSpace(x, here) : x.space === here.key);
        for (const x of mine) await remove(x.id);
        return mine.length;
    }
    hotId() { const key = this.spaceKey(); return key ? 'forum-hot:' + key : 'forum-hot'; }

    // ---------- 我的主题 (core/looks.js) ----------
    /** The themes kept, newest first, without their files. One that came from another device gets its small picture here. */
    async listLooks() {
        const out = [];
        for (const { blob, ...row } of await this.apps.listFrom('looks:')) {
            if (!row.thumb && blob) {
                const { lookThumb } = await loadLooks();
                row.thumb = await lookThumb({ blob }).catch(() => null);
                if (row.thumb) await this.apps.change(row.id, doc => { doc.thumb = row.thumb; }).catch(() => {});
            }
            out.push(row);
        }
        return out;
    }
    async saveLook(look) {
        if (!/^looks:[\w-]{1,80}$/.test(look?.id || '') || typeof look.blob?.arrayBuffer !== 'function') throw Error('主题内容无效');
        await this.appsMutate('looks', () => this.apps.put([{ ...look, kind: 'look' }]));
        return true;
    }
    async renameLook(id, { name, author }) {
        const line = text => String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 40);
        if (!line(name)) throw Error('要有名字');
        await this.appsMutate('looks', () => this.apps.change(id, doc => { doc.name = line(name); doc.author = line(author); doc.updatedAt = Date.now(); }));
        return true;
    }
    /** A theme the phone is showing pictures of stays until another is put on. */
    async deleteLook(id) {
        const phone = await this.library.getPhone();
        if ([phone.wallpaper, phone.wallpaperNight, ...Object.values(phone.icons)].some(one => one?.kind === 'look' && one.id === id)) throw Error('手机现在正在用这个主题，先换一个再删');
        this.noteGone('looks', [id]);
        await this.appsMutate('looks', () => this.apps.remove(id));
        return true;
    }
    /** A theme's pictures, as the phone shows them. */
    async lookFiles(id) {
        const look = await this.apps.get(id);
        if (!(look?.kind === 'look' && look.blob)) return null;
        const { lookPictures } = await loadLooks();
        return lookPictures(look);
    }

    // ---------- 相册的分类 (core/albums.js) ----------
    /** 收藏 and the 相簿 one made, in order: [{id, name, photos, at, order}]. */
    async listAlbums() { this.assertOpen(); return albumsInOrder(await this.apps.listFrom('albums:')); }
    async favoritePhotoIds() { this.assertOpen(); return (await this.apps.get(FAVORITES))?.photos || []; }
    /** Keep album edits and protected cleanup in one order, including other tabs when Web Locks is available. */
    #keepPhotoChange(work) {
        const run=()=>globalThis.navigator?.locks?.request
            ? globalThis.navigator.locks.request('st-iphonie-photo-keep:'+this.settings.scope,work) : work();
        const job=(this.photoKeepJob||Promise.resolve()).then(run);
        this.photoKeepJob=job.catch(()=>{});
        return job;
    }
    /** Confirmed candidate ids only; recheck favourites and user albums before each batch. */
    async appPhotoIds() {
        const [wardrobe, books] = await Promise.all([this.apps.listFrom('wardrobe:'),this.bookshelf.list()]);
        return new Set([...wardrobe.flatMap(wardrobePhotos),...books.flatMap(book => (book.illustrations || []).flatMap(pic => [pic.photoId, ...(pic.versions || []).map(version => version.photoId)]))].filter(Boolean));
    }
    /** Active photos pinned by avatars, wallpapers, icons, chat backgrounds, stickers, apps or journal. */
    async protectedPhotoIds() {
        const [phone, appIds] = await Promise.all([this.getPhone(), this.appPhotoIds()]);
        const chat = this.settings.chat || {};
        const shown = a => a?.kind === 'photo' ? a.photoId : null;
        const bgPhoto = v => typeof v === 'string' && v.startsWith('photo:') ? v.slice(6) : null;
        const journalHeroPhotos = () => {
            try {
                const raw = globalThis.localStorage?.getItem?.('st-iphonie-journal-hero-looks');
                if (!raw) return [];
                const parsed = JSON.parse(raw);
                const entries = [parsed?.default, ...Object.values(parsed?.byChat || {}), ...(Array.isArray(parsed?.recent) ? parsed.recent : [])];
                return entries.filter(x => x?.kind === 'photo' && x.value).map(x => String(x.value));
            } catch { return []; }
        };
        const extra = typeof this.extraProtectedPhotos === 'function' ? ((await Promise.resolve(this.extraProtectedPhotos()).catch(() => [])) || []) : [];
        return new Set([
            shown(phone.wallpaper),
            shown(phone.wallpaperNight),
            ...Object.values(phone.icons || {}).map(shown),
            ...Object.values(chat.avatars || {}).map(shown),
            chat.profile?.backgroundPhoto,
            ...Object.values(chat.bgOf || {}).map(bgPhoto),
            ...(Array.isArray(chat.stickers) ? chat.stickers.map(s => s?.photoId) : []),
            ...Object.values(chat.roleStickers || {}).flatMap(list => Array.isArray(list) ? list.map(s => s?.photoId) : []),
            ...appIds,
            ...journalHeroPhotos(),
            ...extra,
        ].filter(Boolean));
    }
    async unkeptPhotos() {
        this.assertOpen();
        const [photos,albums,protectedIds]=await Promise.all([this.library.listPhotos(),this.listAlbums(),this.protectedPhotoIds()]);
        const keep=new Set([...albums.flatMap(a=>a.photos||[]),...protectedIds].filter(Boolean));
        const rows=photos.filter(p=>!keep.has(p.id));
        return {photos:rows.map(({id,name,size})=>({id,name,size})),count:rows.length,bytes:rows.reduce((n,p)=>n+(p.size||0),0),kept:photos.length-rows.length};
    }
    async deleteUnkeptPhotos(ids) {
        this.assertOpen();
        return this.#keepPhotoChange(async()=>{
        const requested=new Set((Array.isArray(ids)?ids:[]).map(String));
        if(!requested.size)return {count:0,bytes:0,kept:0};
        let count=0,bytes=0;const initial=await this.unkeptPhotos(),pending=initial.photos.filter(p=>requested.has(p.id));
        for(let i=0;i<pending.length;i+=16){
            const safe=new Set((await this.unkeptPhotos()).photos.map(p=>p.id)),batch=pending.slice(i,i+16).filter(p=>safe.has(p.id));
            if(!batch.length)continue;
            await this.deletePhotos(batch.map(p=>p.id));count+=batch.length;bytes+=batch.reduce((n,p)=>n+(p.size||0),0);
        }
        return {count,bytes,kept:requested.size-count};
        });
    }
    /** Gives these photos the heart, or takes it away. */
    async favoritePhotos(ids, on = true) {
        this.assertOpen();
        return this.#keepPhotoChange(async()=>{
        const list = [...new Set((ids || []).map(String))], now = Date.now();
        const out = new Set(list), edit = row => { const have = Array.isArray(row.photos) ? row.photos : [], inside = new Set(have); row.photos = on ? [...list.filter(id => !inside.has(id)), ...have] : have.filter(id => !out.has(id)); row.updatedAt = now; };
        await this.appsMutate('albums', () => this.apps.change(FAVORITES, edit).catch(async error => {
            if (error?.code !== 'MISSING') throw error;
            const row = { id: FAVORITES, kind: 'album', name: '收藏', at: now, updatedAt: now, photos: [] };
            edit(row);
            await this.apps.put([row]);
        }));
        return true;
        });
    }
    /** Makes a 相簿 ({name}) or renames one ({id, name}). */
    async saveAlbum({ id = '', name = '' } = {}) {
        this.assertOpen();
        const title = albumName(name), all = await this.listAlbums();
        if (!title) throw Error('给相簿起个名字');
        if (title === '收藏' || all.some(row => row.name === title && row.id !== id)) throw Error(`已经有叫「${title}」的相簿了`);
        if (id === FAVORITES) throw Error('收藏不能改名');
        if (id) return this.appsMutate('albums', () => this.apps.change(id, row => { row.name = title; row.updatedAt = Date.now(); }));
        if (all.filter(row => row.id !== FAVORITES).length >= ALBUM_LIMITS.albums) throw Error(`最多建 ${ALBUM_LIMITS.albums} 个相簿`);
        const now = Date.now(), row = { id: 'albums:' + now.toString(36) + Math.random().toString(36).slice(2, 8), kind: 'album', name: title, at: now, updatedAt: now, order: Math.max(0, ...all.map(a => a.order || 0)) + 1, photos: [] };
        await this.appsMutate('albums', () => this.apps.put([row]));
        return row;
    }
    /** A 相簿 goes; its photos stay in the album. */
    async deleteAlbum(id) {
        if (id === FAVORITES) throw Error('收藏不能删');
        this.noteGone('albums', [id]);
        await this.appsMutate('albums', () => this.apps.remove(id));
        return true;
    }
    /** Puts photos into a 相簿, on top; {added: how many were not in it yet}. */
    async addToAlbum(id, ids) {
        this.assertOpen();
        return this.#keepPhotoChange(async()=>{
        let added = 0;
        await this.appsMutate('albums', () => this.apps.change(id, row => {
            const have = Array.isArray(row.photos) ? row.photos : [], inside = new Set(have), fresh = [...new Set((ids || []).map(String))].filter(x => !inside.has(x));
            added = fresh.length;
            row.photos = [...fresh, ...have];
            row.updatedAt = Date.now();
        }));
        return { added };
        });
    }
    /** Takes photos out of a 相簿 (they stay in the album). */
    async removeFromAlbum(id, ids) {
        this.assertOpen();
        const gone = new Set((ids || []).map(String));
        await this.appsMutate('albums', () => this.apps.change(id, row => { row.photos = (Array.isArray(row.photos) ? row.photos : []).filter(x => !gone.has(x)); row.updatedAt = Date.now(); }));
        return true;
    }
    /** The 相簿 one made, in this order (收藏 stays first). */
    async arrangeAlbums(ids) {
        this.assertOpen();
        const rows = await this.listAlbums(), now = Date.now(), place = new Map((ids || []).map((id, i) => [String(id), i + 1]));
        const moved = rows.filter(row => place.has(row.id) && row.id !== FAVORITES && row.order !== place.get(row.id)).map(row => ({ ...row, order: place.get(row.id), updatedAt: now }));
        if (moved.length) await this.appsMutate('albums', () => this.apps.put(moved));
        return true;
    }
    /** Photos deleted: no 相簿 lists them any more. */
    async albumsForget(gone) {
        const changed = (await this.apps.listFrom('albums:')).filter(row => (row.photos || []).some(id => gone.has(id))).map(row => ({ ...row, photos: row.photos.filter(id => !gone.has(id)), updatedAt: Date.now() }));
        if (changed.length) await this.appsMutate('albums', () => this.apps.put(changed));
    }

    // ---------- 论坛 ----------
    /** Runs a change to an app's documents and tells the phone ('forum' or 'peek'). */
    async appsMutate(type, task) {
        this.assertOpen();
        const result = await task();
        this.emit(type, {});
        return result;
    }
    /** New posts from the board (characters and strangers), with made-up likes and 热度; the oldest go past the limit. */
    async addForumPosts(posts, { source = 'auto', autoBatch = '', space = this.cardKey(), save = this.saveKey() } = {}) {
        // The first post the model wrote is shown on top (newest first).
        const now = Date.now(), id = () => crypto.randomUUID();
        const docs = posts.map((p, i) => cleanForumPost({ ...p, source, autoBatch, space, ...(save ? { save } : {}), ...(source === 'me' ? { likes: 0, heat: 1 } : startingHeat(p)) }, id(), now - i * 10, id));
        return this.appsMutate('forum', () => this.apps.put(docs, { keep: FORUM_LIMITS.posts }));
    }
    /** id: the 热搜 of the card the request was made for (hotId() when it was asked). */
    async setForumHot(topics, id = this.hotId()) {
        const list = [...new Set((topics || []).map(t => String(t).trim().slice(0, 40)).filter(Boolean))].slice(0, FORUM_LIMITS.hot);
        if (!list.length) return [];
        await this.appsMutate('forum', () => this.apps.put([{ id, kind: 'forum-hot', at: Date.now(), topics: list }]));
        return list;
    }
    /** Updates a forum post's picture state (drawn photo, versions, prompt tags or failure note). */
    async setForumImage(postId, patch = {}) {
        return this.appsMutate('forum', () => this.apps.change(postId, post => {
            if (post.kind !== 'forum') throw Error('这个帖子已经不在了');
            if ('photoId' in patch) {
                if (patch.photoId) { post.photoId = String(patch.photoId).slice(0, 120); delete post.imageRemoved; }
                else { delete post.photoId; if (patch.imageRemoved) post.imageRemoved = true; }
            }
            if ('imageTags' in patch) {
                const tags = String(patch.imageTags || '').trim().slice(0, 600);
                if (tags) post.imageTags = tags; else delete post.imageTags;
            }
            if ('imageVersions' in patch) {
                const list = [...new Set((Array.isArray(patch.imageVersions) ? patch.imageVersions : []).filter(Boolean))].slice(-100);
                if (list.length) post.imageVersions = list; else delete post.imageVersions;
            }
            if ('imageState' in patch) {
                if (['waiting', 'done', 'failed'].includes(patch.imageState)) post.imageState = patch.imageState;
                else delete post.imageState;
            }
            if ('imageNote' in patch) {
                const note = String(patch.imageNote || '').trim().slice(0, 200);
                if (note) post.imageNote = note; else delete post.imageNote;
            }
        }));
    }
    /** Replies added under a post; each one makes it a little hotter. */
    async addForumReplies(postId, replies) {
        const now = Date.now();
        return this.appsMutate('forum', () => this.apps.change(postId, post => {
            if (post.kind !== 'forum') throw Error('这个帖子已经不在了');
            replies.forEach((r, i) => post.replies.push(cleanForumReply(r, crypto.randomUUID(), now + i)));
            post.replies = post.replies.slice(-FORUM_LIMITS.replies);
            post.heat += replies.length * (20 + Math.round(Math.random() * 80));
            post.likes += replies.filter(r => r.from !== 'me').length ? Math.round(Math.random() * 6) : 0;
        }));
    }
    // ---------- 衣柜 (core/backend-wardrobe.js) ----------
    // ---------- 小剧场 (core/generator.js) ----------
    /** The 小剧场 kept here (this card's, with 分区), newest first. */
    async theaters() {
        this.assertOpen();
        const here = this.here();
        return (await this.apps.listFrom('theater:')).filter(d => d.kind === 'theater' && inSpace(d, here)).sort((a, b) => b.at - a.at);
    }
    /** A 小剧场 kept (where it was written: its card, with 分区); the oldest go past the limit. */
    async saveTheater(doc) {
        this.assertOpen();
        const old = doc?.id ? await this.apps.get(doc.id) : null;
        const kept = cleanTheater({ ...(old || this.spaceTag()), ...doc, ...(old ? { at: old.at, space: old.space, save: old.save } : {}) });
        const all = (await this.apps.listFrom('theater:')).filter(d => d.kind === 'theater' && d.id !== kept.id).sort((a, b) => b.at - a.at);
        const gone = all.slice(GENERATOR_LIMITS.theaters - 1).map(d => d.id);
        const [saved] = await this.appsMutate('theater', async () => { if (gone.length) await this.apps.removeMany(gone); return this.apps.put([kept]); });
        if (gone.length) this.noteGone('theater', gone);
        return saved;
    }
    async deleteTheater(ids) {
        this.assertOpen();
        const list = [...new Set((ids || []).map(String).filter(id => /^theater:/.test(id)))];
        if (!list.length) return false;
        await this.appsMutate('theater', () => this.apps.removeMany(list));
        this.noteGone('theater', list);
        return true;
    }
    // ---------- 查手机 ----------
    /** A character's phone as the model made it up; replaces the earlier one of the same person. space: the card it was
     *  looked at under (spaceKey() when the look began; the tavern may have moved to another card while it was written). */
    async savePeek(snapshot, space = this.spaceKey()) { const doc = cleanPeek({ ...snapshot, space }, Date.now()); return (await this.appsMutate('peek', () => this.apps.put([doc])))[0]; }

    /** Runs a change to the moments and tells the phone. */
    async momentsMutate(task) {
        this.assertOpen();
        const result = await task();
        this.emit('moments', {});
        return result;
    }
    async chatMutate(threadId, task, meta = {}) {
        this.assertOpen();
        this.assertSpaceReady();
        const valid = this.spaceGuard(), here = this.here();
        // Shared mode needs no membership read: keep its original write/read ordering and cost.
        const thread = threadId && here ? await this.chats.getMeta(threadId) : null;
        if (!valid()) throw Object.assign(Error('酒馆聊天已切换，这次操作没有继续'), {name: 'AbortError'});
        if (threadId && here && (!thread || !inSpace(thread, here))) throw Error('这段聊天不在当前手机分区');
        const result = await task(thread);
        if (valid()) this.emit('chat', { ...meta, threadId });
        return result;
    }
    /** Messages that left a chat other than by 删除 (a round replaced, a version switched): gone for the sync too, and the
     *  memory follows, as when they are deleted. */
    async #chatLeft(threadId, before, after) {
        const kept = new Set((after?.messages || []).map(m => m.id));
        this.noteGone('chats', (before?.messages || []).filter(m => !kept.has(m.id)).map(m => `${threadId}/${m.id}`));
        await this.memoryAfterDelete(threadId, before, after).catch(() => {});
    }
    /** 重新回复 came back: the chat's last round gives way to these messages (core/chats.js replaceRound). */
    async replaceChatRound(threadId, after, messages, options) {
        const before = await this.chats.get(threadId), saved = await this.chats.replaceRound(threadId, after, messages, options);
        await this.#chatLeft(threadId, before, saved);
        return saved;
    }
    /** Another version of the chat's last round shows (core/chats.js showRound). */
    chatShowVersion(threadId, index) {
        return this.chatMutate(threadId, async () => {
            const before = await this.chats.get(threadId), after = await this.chats.showRound(threadId, index);
            await this.#chatLeft(threadId, before, after);
            return after;
        });
    }
    // ---------- 删好友 ----------
    /** The private chat with `name` on this card (made when there is none yet). */
    async dmThread(name) {
        this.assertSpaceReady();
        const valid = this.spaceGuard(), here = currentDm(await this.threads(), name);
        if (!valid()) throw Object.assign(Error('酒馆聊天已切换，这次操作没有继续'), {name: 'AbortError'});
        return here || this.chats.create({ type: 'dm', members: [name], ...this.spaceTag() });
    }
    /** The user deletes a contact: the chat is put away (kept), and what they send meanwhile becomes 好友申请. */
    async unfriend(name) {
        this.assertOpen();
        if (!this.contacts().some(c => c.name === name)) throw Error(`联系人里没有「${name}」`);
        const thread = await this.dmThread(name);
        const saved = await this.chats.update(thread.id, { friend: { by: 'me', at: Date.now(), requests: [] }, pinned: false });
        this.emit('chat', { threadId: thread.id, friend: true });
        return saved;
    }
    /** Adds a deleted contact back: the chat comes back, with the 好友申请 they sent in it. */
    async refriend(threadId) {
        this.assertOpen();
        const thread = await this.chats.get(threadId);
        if (thread?.friend?.by !== 'me') throw Error('TA 已经是你的好友了');
        const name = thread.members[0], requests = thread.friend.requests || [];
        await this.chats.append(threadId, [{ from: 'me', kind: 'system', text: `你已添加了${name}，现在可以开始聊天了` }, ...requests.map(r => ({ from: name, kind: 'text', text: r.text }))], { read: true });
        const saved = await this.chats.update(threadId, { friend: null, befriended: Date.now() });
        this.emit('chat', { threadId, friend: true });
        return saved;
    }
    /** A 好友申请 from a contact the user deleted or blocked (kept until the user answers it). */
    async friendRequest(threadId, texts, receipt = '') {
        this.assertOpen();
        const saved = await this.chats.addRequest(threadId, texts, receipt);
        this.emit('chat', { threadId, friend: true, request: true });
        return saved;
    }
    /** 黑名单: the user blocks a contact. The chat stays; what they send meanwhile is held (拦截记录), a 好友申请 waits. */
    async blockContact(name) {
        this.assertOpen();
        if (!this.contacts().some(c => c.name === name)) throw Error(`联系人里没有「${name}」`);
        const thread = await this.dmThread(name);
        if (thread.blocked) return thread;
        await this.chats.update(thread.id, { blocked: { at: Date.now(), held: [], requests: [] } });
        const saved = await this.chats.append(thread.id, [{ from: 'me', kind: 'system', text: `你已把${name}加入黑名单` }], { read: true });
        this.emit('chat', { threadId: thread.id, friend: true });
        return saved;
    }
    /** Out of the 黑名单: what was held was never delivered and goes with it. */
    async unblockContact(threadId) {
        this.assertOpen();
        const thread = await this.chats.get(threadId);
        if (!thread?.blocked) throw Error('TA 不在黑名单里');
        await this.chats.update(threadId, { blocked: null });
        const saved = await this.chats.append(threadId, [{ from: 'me', kind: 'system', text: `你已把${thread.members[0]}移出黑名单` }], { read: true });
        this.emit('chat', { threadId, friend: true });
        return saved;
    }
    /** What a blocked contact sends: into the 拦截记录 only. */
    async holdMessages(threadId, items, receipt = '') {
        this.assertOpen();
        const saved = await this.chats.hold(threadId, items, receipt);
        this.emit('chat', { threadId, held: true });
        return saved;
    }
    /**
     * A 好友申请 answered (from someone the user deleted or blocked). Accepted: friends again and out of the 黑名单, the
     * 申请 put in the chat; turned down: the 申请 go, and the story is told (refused) while they stay apart.
     */
    async answerFriendRequest(threadId, accept, options) {
        return this.chatMutate(threadId, () => this.chats.answerFriendRequest(threadId, accept, options));
    }
    /** The user's messages to someone who deleted them: sent, then refused with the usual note. */
    async appendChat(id, messages, options) {
        return this.chatMutate(id, async () => {
            let saved = await this.chats.append(id, messages, options);
            if (saved?.friend?.by === 'them' && messages.some(m => m?.from === 'me' && m.kind !== 'system')) {
                const name = saved.members[0];
                saved = await this.chats.append(id, [{ from: 'me', kind: 'system', text: `消息已发出，但被对方拒收了。${name}开启了好友验证，你还不是TA的好友。请先发送好友申请，对方通过后才能聊天。` }], { read: true });
            }
            return saved;
        });
    }
    /** 重新配音 of a voice message: its kept audio is let go (core/player.js retake), then it plays, made anew. */
    async retakeVoice(line) {
        const one = { role: line?.role, emotion: line?.emotion || 'calm', text: line?.text, translation: line?.translation || '' };
        if (!one.role || !one.text) throw Error('这条语音没有内容');
        await this.player.retake(one);
        return this.speak(one);
    }
    /** Plays one voice message through the normal player (cache, favourites and the island all work). */
    speak(line) {
        const lines = (Array.isArray(line) ? line : [line]).filter(l => l?.role && l.text);
        if (!lines.length) throw Error('这条语音没有内容');
        return this.player.start(lines.map(l => ({ role: l.role, emotion: l.emotion || 'calm', text: l.text, translation: l.translation || '', ...(l.narration ? { narration: true } : {}), ...(l.effect ? { effect: l.effect } : {}) })), () => !this.closed);
    }
    /** Reports how many voiced lines already exist in AudioCache vs require fresh synthesis (for call replay cost notice). */
    async voiceCacheStats(lines = []) {
        this.assertOpen();
        const s = this.seen;
        let total = 0, cached = 0, uncached = 0, paidUncached = 0;
        const customUrl = String(s.connections.custom?.params?.url || '');
        const localCustom = /^https?:\/\/(?:127\.|localhost|0\.0\.0\.0|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1\])/i.test(customUrl);
        for (const raw of Array.isArray(lines) ? lines : []) {
            const role = String(raw?.role || '').trim();
            const text = String(raw?.text || '').trim();
            if (!role || !text) continue;
            const route = findRoute(s.routes, role);
            const hasVoice = Boolean(
                route?.voice?.trim()
                || (route?.engine === 'fish' && s.connections.fish?.params?.references?.length)
                || (route?.engine === 'mini' && s.connections.mini?.params?.timbre_weights?.length),
            );
            if (!route || !hasVoice) continue;
            total++;
            let hit = false;
            if (s.general.cacheEnabled) {
                try {
                    const line = { role: route.name, emotion: String(raw?.emotion || 'calm'), text, translation: String(raw?.translation || '') };
                    const { key } = await this.player.requestOf(line, route, s);
                    hit = this.player.readyAudio.has(key) || Boolean(await this.cache.get(key));
                } catch { hit = false; }
            }
            if (hit) cached++;
            else {
                uncached++;
                if (!(route.engine === 'custom' && localCustom)) paidUncached++;
            }
        }
        return { total, cached, uncached, paidUncached };
    }
    /**
     * Synthesizes a single audiobook segment into an audio Blob without interrupting chat dialogue playback.
     * Supports: (1) Companion free Edge-TTS (`edgeVoice`), (2) configured role / narration TTS engine with AudioCache + Ledger,
     * and (3) signaling browser speechSynthesis when narration uses system speech.
     */
    async synthesizeBookSpeech({ text, role = '', narration = false, emotion = 'calm', speed = 1, edgeVoice = '' } = {}) {
        this.assertOpen();
        const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 1200);
        if (!clean) throw Error('没有可朗读的正文内容');
        const rate = Math.max(0.5, Math.min(2, Number(speed) || 1));
        if (edgeVoice) {
            const blob = await this.companionRequest('/tts/v1/audio/speech', {
                method: 'POST',
                body: { input: clean, voice: String(edgeVoice).trim(), speed: rate },
                timeoutMs: 28000,
                responseType: 'blob',
            });
            return { blob, engine: 'edge', free: true, fromCache: false, useSystemSpeech: false };
        }
        const s = this.seen;
        if (!role && narration && s.narration?.voice !== 'role') {
            return {
                blob: null,
                engine: 'system',
                free: true,
                fromCache: false,
                useSystemSpeech: true,
                systemVoice: String(s.narration?.systemVoice || ''),
                rate,
            };
        }
        const targetName = String(role || NARRATOR).trim();
        const route = findRoute(s.routes, targetName);
        const hasVoice = Boolean(
            route?.voice?.trim()
            || (route?.engine === 'fish' && s.connections.fish?.params?.references?.length)
            || (route?.engine === 'mini' && s.connections.mini?.params?.timbre_weights?.length),
        );
        if (!route || !hasVoice) {
            throw Error(`「${targetName}」还没有绑定音色，请先去角色页选择音色，或切到免费 Edge-TTS / 系统朗读`);
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(Error('语音合成超时，请重试')), 45000);
        try {
            const line = { role: route.name, emotion: String(emotion || 'calm'), text: clean, translation: '' };
            const made = await this.player.make(line, route, s, controller.signal, () => {}, () => !this.closed && !controller.signal.aborted);
            if (!made?.blob) throw Error('语音合成已取消');
            const usedEngine = made.effective?.engine || made.engine || route.engine;
            const customUrl = String(s.connections.custom?.params?.url || '');
            const localCustom = usedEngine === 'custom' && /^https?:\/\/(?:127\.|localhost|0\.0\.0\.0|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1\])/i.test(customUrl);
            return {
                blob: made.blob,
                engine: usedEngine,
                free: localCustom,
                fromCache: Boolean(made.fromCache),
                useSystemSpeech: false,
            };
        } finally {
            clearTimeout(timer);
        }
    }
    /**
     * Album photos the phone drew, by where they were drawn (told apart by the name generateImage gives them):
     * {count, bytes, ids, sources: {draw|chat|peek|moments: {label, count, bytes, ids}}}. Imported photos and photos
     * actively used as avatars, wallpapers, icons, chat backgrounds, stickers, wardrobe/bookshelf or journal are kept.
     */
    async generatedPhotos() {
        const kept = await this.protectedPhotoIds();
        const rows = await this.library.listPhotos(), sources = {}, all = [];
        for (const [key, label, pattern] of DRAWN_SOURCES) {
            const mine = rows.filter(row => !kept.has(row.id) && pattern.test(row.name || ''));
            sources[key] = { label, count: mine.length, bytes: mine.reduce((n, row) => n + (row.size || 0), 0), ids: mine.map(row => row.id) };
            all.push(...mine);
        }
        return { count: all.length, bytes: all.reduce((n, row) => n + (row.size || 0), 0), ids: all.map(row => row.id), sources };
    }
    /**
     * Deletes the drawn photos of the given sources (all when none are given), skipping actively used photos (avatars,
     * wallpapers, icons, chat backgrounds, stickers, wardrobe, bookshelf, journal). Whatever showed a deleted photo lets
     * go: a 朋友圈 post's picture and a 查手机 photo go back to «not drawn» (they can be drawn again).
     */
    async deleteGeneratedPhotos(sources = null) {
        const found = await this.generatedPhotos();
        const keys = Array.isArray(sources) && sources.length ? sources.filter(k => found.sources[k]) : Object.keys(found.sources);
        const gone = new Set(keys.flatMap(k => found.sources[k].ids));
        for (const id of gone) await this.library.deletePhoto(id);
        this.noteGone('photos', [...gone]);
        if (gone.size) await this.#forgetPhotos(gone);
        this.emit('library', { collection: 'photos' });
        this.emit('phone', { preferences: await this.getPhone() });
        return gone.size;
    }
    /** A photo's small picture for grids: the kept one, else made from the photo now and kept (core/thumbnail.js).
     *  null when the photo is gone or cannot be read; the grid then shows the photo itself. */
    photoThumb(id) {
        const job = this.#thumbs.then(async () => {
            if (this.closed) return null;
            const kept = await this.library.getThumb?.(id);
            if (kept) return kept.blob;
            // nothing here can read a picture (not a browser): the grid shows the photo itself
            if (typeof createImageBitmap !== 'function') return null;
            const photo = await this.library.getPhoto(id);
            if (!photo?.blob) return null;
            const made = await makeThumb(photo.blob);
            if (!this.closed) await this.library.saveThumb?.(id, made);
            return made.blob;
        }).catch(() => null);
        this.#thumbs = job;
        return job;
    }
    /** A new photo gets its small picture a moment later, in the background. */
    #thumbSoon(id) { if (id && typeof createImageBitmap === 'function') setTimeout(() => this.photoThumb(id), 400); }
    /** A photo's middle-sized picture for chat bubbles, posts and the 今天 widget (core/thumbnail.js): the kept one, else
     *  null, and the photo itself shows. One not made yet is made when the page is idle, for next time (making it on the
     *  spot would hold the bubble back); a photo hardly bigger, or one that moves, needs none. */
    async photoPreview(id) {
        if (this.closed) return null;
        const kept = await this.library.getPreview?.(id).catch(() => null);
        if (kept) return kept.blob || null;
        this.#previewSoon(id);
        return null;
    }
    #previewSoon(id) {
        if (!id || typeof createImageBitmap !== 'function' || this.#previewing.has(id)) return;
        this.#previewing.add(id);
        const idle = () => new Promise(resolve => typeof requestIdleCallback === 'function' ? requestIdleCallback(() => resolve(), { timeout: 2000 }) : setTimeout(resolve, 250));
        this.#previews = this.#previews.then(idle).then(async () => {
            if (this.closed || await this.library.getPreview?.(id)) return;
            const photo = await this.library.getPhoto(id);
            if (!photo?.blob) return;
            const made = await makePreview(photo.blob);
            if (!this.closed) await this.library.savePreview?.(id, made);
        }).catch(() => {}).finally(() => this.#previewing.delete(id));
    }
    /** 压缩旧图: the album's PNGs not made smaller yet, saved more than `days` days ago (0: all), leaving out the ones the
     *  phone shows as wallpaper, an icon, an avatar or the chat background. {photos: [{id, name, size}], count, bytes}. */
    async packablePhotos(days = 0) {
        this.assertOpen();
        const phone = await this.getPhone(), chat = this.getState().chat || {};
        const shown = a => a?.kind === 'photo' ? a.photoId : null;
        const bgPhoto = v => typeof v === 'string' && v.startsWith('photo:') ? v.slice(6) : null;
        const used = new Set([shown(phone.wallpaper), shown(phone.wallpaperNight), ...Object.values(phone.icons || {}).map(shown), ...Object.values(chat.avatars || {}).map(shown), chat.profile?.backgroundPhoto, ...Object.values(chat.bgOf || {}).map(bgPhoto)].filter(Boolean));
        const before = Date.now() - Math.max(0, Number(days) || 0) * 864e5;
        const rows = (await this.library.listPhotos()).filter(r => r.type === 'image/png' && !r.packed && r.packTried !== r.size && !used.has(r.id) && (!days || (r.createdAt || 0) <= before));
        return { photos: rows.map(({ id, name, size }) => ({ id, name, size })), count: rows.length, bytes: rows.reduce((n, r) => n + (r.size || 0), 0) };
    }
    /** Makes these photos smaller one by one (core/thumbnail.js packPicture); ones not worth it stay as they are (and are
     *  not offered again).
     *  {count, skipped, before, after} (bytes of the ones made smaller). */
    async packPhotos(ids) {
        this.assertOpen();
        if (typeof createImageBitmap !== 'function') throw Error('这里压缩不了图片，请在浏览器里打开小手机');
        let count = 0, skipped = 0, before = 0, after = 0;
        for (const id of ids) {
            if (this.closed) break;
            const photo = await this.library.getPhoto(id);
            if (!photo?.blob || photo.packed) continue;
            const small = await packPicture(photo.blob).catch(() => null);
            if (small && await this.library.packPhoto(id, small)) { count++; before += photo.size; after += small.size; } else { skipped++; await this.library.packPhoto(id, null).catch(() => {}); }
        }
        if (count) this.emit('library', { collection: 'photos' });
        return { count, skipped, before, after };
    }
    async #forgetPhotos(gone) {
        await this.albumsForget(gone);
        let posts = 0;
        for (const post of await this.moments.list()) {
            if (![post.photoId, ...(post.imageVersions || [])].some(id => gone.has(id))) continue;
            const imageVersions = [...new Set([...(post.imageVersions || []), post.photoId].filter(id => id && !gone.has(id)))];
            const photoId = gone.has(post.photoId) ? imageVersions.at(-1) || '' : post.photoId;
            await this.moments.setImage(post.id, photoId ? { photoId, imageVersions } : post.imageTags ? { photoId: '', imageVersions, imageState: 'failed', imageNote: '配图已清理' } : { photoId: '', imageVersions });
            posts++;
        }
        if (posts) this.emit('moments', {});
        const forumAffected = (await this.apps.list('forum')).filter(post => [post.photoId, ...(post.imageVersions || [])].some(id => gone.has(id)));
        if (forumAffected.length) {
            await this.appsMutate('forum', () => this.apps.put(forumAffected.map(post => {
                const versions = [...new Set([...(post.imageVersions || []), post.photoId].filter(id => id && !gone.has(id)))];
                const nextPhoto = gone.has(post.photoId) ? versions.at(-1) || '' : post.photoId;
                const copy = { ...post };
                if (nextPhoto) copy.photoId = nextPhoto; else delete copy.photoId;
                if (versions.length) copy.imageVersions = versions; else delete copy.imageVersions;
                if (!nextPhoto) {
                    if (copy.imageTags) { copy.imageState = 'failed'; copy.imageNote = '配图已清理'; }
                    else { copy.imageRemoved = true; delete copy.imageState; delete copy.imageNote; }
                }
                return copy;
            })));
        }
        // Account-wide reference maintenance, not a user edit in the current chat.
        // Only threads referencing deleted photos are changed, including reply versions.
        for (const threadId of await this.chats.forgetPhotos([...gone])) this.emit('chat', {threadId});
        const versionsOf = picture => [...new Set([...(picture?.imageVersions || []), picture?.photoId].filter(Boolean))];
        const referencesGone = picture => versionsOf(picture).some(id => gone.has(id));
        const snaps = (await this.apps.list('peek')).filter(doc => [...(doc.photos || []), doc.wallpaper].some(referencesGone));
        const strip = picture => {
            if (!referencesGone(picture)) return picture;
            const {photoId, imageVersions, state, note, ...rest} = picture;
            const kept = versionsOf(picture).filter(id => !gone.has(id));
            const current = gone.has(photoId) ? kept.at(-1) : photoId;
            return {...rest, ...(kept.length ? {imageVersions: kept} : {}), ...(current ? {photoId: current, state: 'done'} : {})};
        };
        if (snaps.length) await this.appsMutate('peek', () => this.apps.put(snaps.map(doc => ({ ...doc, photos: (doc.photos || []).map(strip), ...(doc.wallpaper ? { wallpaper: strip(doc.wallpaper) } : {}) }))));
        const wardrobeRows = (await this.apps.listFrom('wardrobe:')).filter(row =>
            (row.kind === 'wardrobe-item' || row.kind === 'wardrobe-set') && wardrobePhotos(row).some(id => gone.has(id)));
        if (wardrobeRows.length) {
            const now = Date.now();
            await this.appsMutate('wardrobe', () => this.apps.put(wardrobeRows.map(row => {
                const kept = wardrobePhotos(row).filter(id => !gone.has(id));
                const copy = { ...row, updatedAt: now };
                if (kept.length) copy.photoId = kept[0]; else delete copy.photoId;
                if (kept.length > 1) copy.photoIds = kept; else delete copy.photoIds;
                return copy;
            })));
        }
        const next = this.getState(), avatars = { ...next.chat.avatars }, bgOf = { ...(next.chat.bgOf || {}) };
        let changed = false;
        for (const [key, a] of Object.entries(avatars)) if (a.kind === 'photo' && gone.has(a.photoId)) { delete avatars[key]; changed = true; }
        if (gone.has(next.chat.profile.backgroundPhoto)) { next.chat.profile = { ...next.chat.profile, backgroundPhoto: '' }; changed = true; }
        for (const [key, bg] of Object.entries(bgOf)) if (typeof bg === 'string' && bg.startsWith('photo:') && gone.has(bg.slice(6))) { delete bgOf[key]; changed = true; }
        if (changed) { next.chat.avatars = avatars; next.chat.bgOf = bgOf; this.save(next); }
    }
    /** The shared cloud queue from the drawing settings, or null when it is off or incomplete. */
    cloudQueue() {
        const c = this.settings.draw.queue.cloud;
        if (!c.enabled || !c.url) return null;
        if (c.kind === 'keyhash') {
            if (!(this.cloud instanceof KeyHashQueue) || !this.cloud.matches(c)) this.cloud = new KeyHashQueue(c, { keyHash: () => this.naiKeyHash() });
            return this.cloud;
        }
        if (!validRoom(c.room)) return null;
        if (!(this.cloud instanceof CloudQueue) || !this.cloud.matches(c)) this.cloud = new CloudQueue(c);
        return this.cloud;
    }
    /** SHA-256 of the NovelAI key, for queues that group people by key. Cached per key. */
    async naiKeyHash() {
        const key = this.novelai.key;
        if (!key) return '';
        if (this.keyHashFor !== key) { this.keyHashValue = await sha256Hex(key); this.keyHashFor = key; }
        return this.keyHashValue;
    }
    /** Checks the cloud queue address and room: {ok, length, holder} or {ok: false, message}. */
    async testCloudQueue(value) {
        const c = { ...this.settings.draw.queue.cloud, ...clone(value || {}) };
        try {
            const queue = c.kind === 'keyhash' ? new KeyHashQueue(c, { keyHash: () => this.naiKeyHash() }) : new CloudQueue(c);
            const s = await queue.status();
            return { ok: true, length: s.length, holder: s.holder, cooldown: s.cooldown };
        }
        catch (error) { return { ok: false, message: error.message }; }
    }
    async base64(blob) {
        const bytes = new Uint8Array(await blob.arrayBuffer()); let text = '';
        for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return btoa(text);
    }
    /** Keeps a reference audio (Fish) or clone sample (MiMo). wav: MiMo takes only mp3 and wav, so anything else
     *  (an iPhone recording is m4a) is decoded here and kept as a mono wav. */
    async reference(file, { wav = false } = {}) {
        const plain = /wav|wave|mpeg|mp3/i.test(file?.type || '') || /\.(wav|mp3)$/i.test(file?.name || '');
        if (wav && file && !plain) {
            const { decodeMono, encodeWav } = await loadAudioJoin();
            let samples;
            try { samples = await decodeMono(globalThis, file, 24000); } catch { throw Error('这个音频读不出来，请换成 mp3 或 wav'); }
            file = new File([encodeWav(samples, 24000)], String(file.name || '样本').replace(/\.[^.]+$/, '') + '.wav', { type: 'audio/wav' });
        }
        const record = await this.library.saveReference({ name: file?.name || '参考音频', blob: file });
        const audio = await this.base64(file);
        this.assertOpen();
        this.providers.references.set(record.id, audio);
        this.emit('references', {});
        return record.id;
    }
    async deleteReference(id) {
        const next = this.getState();
        next.connections.fish.params.references = next.connections.fish.params.references.filter(reference => reference.audio !== id);
        next.connections.mimo.params.samples = next.connections.mimo.params.samples.filter(sample => sample.audio !== id);
        for (const voice of [next.connections.custom?.params, ...(next.connections.custom?.configs?.presets || []).map(p => p.params)].flatMap(p => p?.voices || [])) if (voice.ref_file === id) voice.ref_file = '';
        this.save(next); await this.library.deleteReference(id); this.providers.references.delete(id);
        this.noteGone('references', [id]);
    }
    getEngineSchema(engine, connection = this.settings.connections[engine]) {
        engineCheck(engine); modelCheck(engine, connection.model);
        const current = clone(connection); TTSParameters.normalize(engine, current);
        const catalog = clone(TTSParameters.catalogs[engine]);
        catalog.models = engine === 'custom' ? catalog.models.map(id => ({id, supported:true, reason:''})) : mergeVoiceModels(engine, catalog.models, this.providers.modelCache?.get(engine)?.models || [], current.model);
        // Models only on Fish's own /v1/tts: without a relay they go through the tavern's proxy, which must be on.
        const native = engine === 'fish' && TTSParameters.fishBase(current) === FISH_API ? catalog.models.filter(m => TTSParameters.fishNative({ ...current, model: m.id })).map(m => m.id) : [];
        catalog.modelNote = native.length && tauriTavern() ? `${native.join('、')} 现在只在 Fish 自己的接口上，网页不能直接调用。TauriTavern 现在还没有酒馆的转发功能，要在下面的「中转」里填一个 Fish 格式的中转才能用这个模型；TauriTavern 以后加上转发，或者 Fish 把它放进网页能用的接口，就不用中转了。` : native.length ? `${native.join('、')} 现在只在 Fish 自己的接口上，网页不能直接调用，要借酒馆转发：在酒馆的 config.yaml 里把 enableCorsProxy 改成 true，然后重启酒馆（用中转的不用改）。Fish 把它放进网页能用的接口以后会自动直连。` : '';
        // Which models the subscription's credits cover is Fish's own say, read from its tool schema — not the API's
        // list, which says nothing about credits. With no list published we say so instead of guessing, and only a
        // model the service itself declares as the default is shown as one.
        if (engine === 'fish') {
            const connected = !!this.providers.fishMcp?.status().connected;
            const channel = TTSParameters.fishChannel(current, connected);
            const speech = connected ? this.providers.fishMcp.speechModels() : {known: false, models: [], declared: ''};
            catalog.channel = channel;
            catalog.channelChosen = current.channel === 'api' || current.channel === 'subscription';
            catalog.subscriptionModels = speech;
            if (channel === 'subscription') {
                catalog.models = speech.known
                    ? catalog.models.map(m => ({...m, supported: speech.models.includes(m.id), reason: speech.models.includes(m.id) ? '' : 'Fish 的订阅工具没有列出这个模型，订阅积分不能保证用它'}))
                    : catalog.models;
                catalog.modelNote = speech.known
                    ? `订阅积分目前只保证这些模型：${speech.models.join('、')}。Fish 以后增减模型，点模型旁的箭头就能刷新，不需要小手机发版。`
                    : '订阅支持的模型未确认：Fish 的订阅工具没有公布模型列表，小手机无法确认订阅积分能用哪些模型。选中的模型会照发，Fish 不接受时会报错；点模型旁的箭头可以再问一次。';
            }
        }
        catalog.groups = catalog.groups.map(group => ({ ...group, fields: group.fields.map(field => ({
            ...field, ...(field.type === 'select' ? { options: TTSParameters.allowed(engine, field, current) } : {}),
            unavailable: TTSParameters.unavailable(engine, field, current),
            ...(field.key === 'references' ? { help: '参考音频保存在当前浏览器，按酒馆账户隔离。' } : {}),
            ...(field.key === 'samples' ? { help: '上传 mp3 或 wav（编码后不超过 10 MB），起个名字，角色的音色填这个名字。保存在当前浏览器，按酒馆账户隔离。' } : {}),
        })) }));
        return { engine, ...catalog, connection: current, tags: TTSParameters.tags(engine, current.model), tagNote: TTSParameters.tagNote(engine, current.model), sounds: current.model === 's1' && engine === 'fish' ? [...TTSParameters.vocab.FISH_S1_TONES, ...TTSParameters.vocab.FISH_S1_SOUNDS] : [], sourceDate: engine==='doubao'?'2026-10-18':'2026-09-30' };
    }
    audioInfo(audio) {
        return { key: audio.key, line: clone(audio.line), route: clone(audio.route), bytes: audio.blob.size, fromCache: audio.fromCache };
    }
    /** The audio of a favorite ({favorite: id}), a cached line ({key}) or a line as spoken now ({line}), with a file name. */
    async audioFile({ favorite, key, line } = {}) {
        this.assertOpen();
        if (favorite) {
            const row = await this.library.getFavorite(favorite);
            if (!row?.blob) throw Error('这段收藏已经不在了');
            return { blob: row.blob, name: audioName(row.role, row.translation || row.text) };
        }
        if (!key && line) key = await this.player.lineKey(line);
        const prepared = key && this.prepared?.key === key ? this.prepared : null;
        const record = prepared || !key ? null : await this.cache.getRecord(key);
        const blob = prepared?.blob || record?.blob;
        if (!blob?.size) throw Error('这句还没有生成语音，先播放一次再下载');
        const said = prepared?.line || record?.metadata?.line || line || {};
        return { blob, name: audioName(said.role, said.translation || said.text) };
    }
    async favoriteAudio(key) {
        this.assertOpen();
        const prepared = this.prepared?.key === key ? this.prepared : null;
        const row = prepared ? null : await this.cache.getRecord(key);
        const blob = prepared?.blob || row?.blob;
        if (!blob) throw Error('音频已不在缓存中，请先手动播放一次');
        const line = prepared?.line || row?.metadata?.line || {};
        const route = prepared?.route || row?.metadata?.route || {};
        if (!route.engine) throw Error('旧版缓存缺少角色信息，请先手动播放这句台词再收藏');
        const favorite = await this.library.saveFavorite({ id: 'audio-' + key, requestKey: key, blob, role: line.role || route.name || '未标注角色', text: line.text || '旧版缓存音频', translation: line.translation || '', engine: route.engine || '', model: route.model || '', voice: route.voice || '' });
        this.emit('library', { collection: 'favorites' });
        return favorite;
    }
    /**
     * 自己的接口 → 试一试: one line said with the first voice of the settings being edited (saved or not), so the
     * address, the body and the answer can be checked before any role uses them. {voice, bytes, type}.
     */
    async customTest(connection) {
        this.assertOpen();
        this.player.stop('试一试自己的接口');
        const unlock = Promise.resolve(this.player.sink.unlock?.());
        const c = clone(connection || this.settings.connections.custom);
        const activeSet = c.model || this.customActive();
        const originGuard = checkCustomKeyAuthorization(c.params, c.params?.url, this.providers.customKeys.has(activeSet));
        if (!originGuard.ok) throw Object.assign(Error(originGuard.message), { code: originGuard.code });
        let voice = (c.params?.voices || []).find(v => String(v.name || '').trim());
        // None added: the first the service lists.
        if (!voice && c.params?.listUrl) {
            const listed = await this.providers.voices('custom', c).catch(() => null);
            if (listed?.error && /已暂停携带密钥请求|域名已从/.test(listed.error)) throw Error(listed.error);
            if (listed?.voices?.[0]) voice = { name: listed.voices[0].id };
        }
        // Still none where one is needed: what to do, not 「请先选择角色音色」 (there is no role here).
        if (!voice && customSlots(c.params || {}).has('voice')) {
            const { voiceIsName } = await loadCustomDetect();
            throw Error(voiceIsName(c.params) ? '先在下面的「音色」里添加一个音色再试：名字随便起，音色 ID 填服务里的（粘贴音色页的网址也行）' : '先在下面的「音色」里添加一个音色再试：参考音频和它说的话');
        }
        const lang = languageCode(this.settings.general.defaultLanguage || 'zh').split('-')[0] || 'zh';
        const text = ({ zh: '你好，这是一句试音。', ja: 'こんにちは、テストです。', en: 'Hello, this is a test.', ko: '안녕하세요, 테스트입니다.' })[lang] || '你好，这是一句试音。';
        const request = buildRequest('custom', c, { voice: voice ? String(voice.name).trim() : '', language: lang }, { text, emotion: '' }, this.providers.references, { pronunciation: this.settings.pronunciation });
        // A first line may load the voice's model: as long as a line in the story may take (two minutes).
        const [blob] = await Promise.all([this.providers.synthesize(request, new AbortController().signal), unlock]);
        this.assertOpen();
        this.player.playBlob(blob, { speaker: voice ? String(voice.name).trim() : '自己的接口', engine: 'custom', line: { role: voice ? String(voice.name).trim() : '', text, translation: '', emotion: '' } });
        return { voice: voice ? String(voice.name).trim() : '', bytes: blob.size, type: blob.type };
    }
    /** Whether a service can be reached, and if not why, in plain words. */
    async customReach(address, headerTemplate = '') {
        this.assertOpen();
        const { cleanAddress, reachService, explainReach, API_PROBES } = await loadCustomDetect();
        const { base, notes, error } = cleanAddress(address);
        if (error || !base) return { ok: false, message: error || '先填服务的地址', notes };
        const reach = await reachService(base, { ...this.providers.customTools(this.customActive(), headerTemplate), alsoTry: API_PROBES });
        return reach.via ? { ok: true, base, notes, via: reach.via } : { ok: false, base, notes, ...explainReach(reach, base) };
    }
    /** 自动识别: which service answers there, and the settings for it (nothing is saved here). */
    async customDetect(address) {
        const { cleanAddress, detectService } = await loadCustomDetect();
        const cleaned = cleanAddress(address);
        const service = officialSpeechService(cleaned.base);
        if (service) return {ok:true, base:service.origin, notes:cleaned.notes, found:{id:service.id,name:service.name,needsKey:true,params:service.fill(service.origin)}};
        const reach = await this.customReach(address);
        if (!reach.ok) return reach;
        const found = await detectService(reach.base, this.customAsk(reach));
        // The empty request went with an id (Idempotency-Key) and got there (the service lets pages send one, or the tavern
        // asked): every line carries one, and a service that keeps ids does not make a line twice when asked again.
        if (found?.id === 'openai' && found.ids && !/idempotency-key/i.test(found.params.headers || '')) found.params.headers = [found.params.headers, 'Idempotency-Key: {{id}}'].filter(Boolean).join('\n');
        return { ...reach, found };
    }
    /** How a service that can be reached is asked while it is set up (through the tavern when only it reaches it). */
    customAsk(reach, headerTemplate = '') {
        return async (path, init) => {
            const { headerTemplate: overrideTemplate, ...restInit } = init || {};
            const tools = this.providers.customTools(this.customActive(), overrideTemplate ?? headerTemplate);
            const target = /^https?:/i.test(path) ? path : reach.base + path;
            const sentInit = Object.keys(restInit).length ? restInit : undefined;
            try { const r = await (reach.via === 'proxy' ? tools.proxy(target, sentInit) : tools.direct(target, sentInit)); return { status: r.status, statusText: r.statusText, ok: r.ok, type: r.headers.get('content-type') || '', text: await r.text() }; } catch { return null; }
        };
    }
    /** The voices a service lists, for settings that name no list (picked by hand, read from a curl command): {listUrl, count} or null. */
    async customFindVoices(params) {
        this.assertOpen();
        const { voiceIsName, findVoiceList } = await loadCustomDetect();
        if (String(params?.listUrl || '').trim() || !voiceIsName(params)) return null;
        let origin = '';
        try { origin = new URL(proxyUpstream(params.url) || String(params.url || '').replace(/^\/proxy\//, '')).origin; } catch { return null; }
        const headerTemplate = String(params.headers || '');
        const reach = await this.customReach(origin, headerTemplate);
        return reach.ok ? findVoiceList(reach.base, this.customAsk(reach, headerTemplate)) : null;
    }
    /** No address typed: the addresses where something answers, among those such services usually take. */
    async customScan() {
        this.assertOpen();
        const { scanTargets } = await loadCustomDetect();
        const { direct } = this.providers.customTools(this.customActive());
        const answers = await Promise.all(scanTargets().map(async url => { try { await direct(url, { mode: 'no-cors', signal: AbortSignal.timeout(1500) }); return url; } catch { return ''; } }));
        return answers.filter(Boolean);
    }
    async playFavorite(id) {
        this.assertOpen();
        // Unlock is called during the original click, before the database await.
        this.player.stop('准备播放收藏');
        const unlock = Promise.resolve(this.player.sink.unlock());
        const epoch = this.player.epoch;
        const [favorite] = await Promise.all([this.library.getFavorite(id), unlock]);
        this.assertOpen();
        if (epoch !== this.player.epoch) return;
        if (!favorite) throw Error('收藏不存在');
        this.player.playBlob(favorite.blob, { speaker: favorite.role, engine: favorite.engine, requestKey: favorite.requestKey,
            line: { role: favorite.role, text: favorite.text, translation: favorite.translation, emotion: '' } });
    }
    audition(route, options = {}) {
        const temporary = this.getState();
        route = normalizeRoute(clone(route));
        if (!route.name?.trim() || isPlaceholderRole(route.name)) throw Error('请填写实际角色名');
        route.name = route.name.trim();
        temporary.routes = temporary.routes.filter(row => row.name !== route.name); temporary.routes.push(route);
        const revision = this.revision;
        const customText = String(options?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
        const customEmotion = String(options?.emotion ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
        const fallback = ({ zh: '雨还没停，再坐一会儿吧。', en: 'The rain has not stopped. Stay a little longer.', ja: '雨はまだ止んでいません。もう少しここにいましょう。', ko: '비가 아직 그치지 않았어요.' })[languageCode(route.language || temporary.general.defaultLanguage).split('-')[0]] || '雨还没停，再坐一会儿吧。';
        const text = customText || fallback;
        const emotion = customEmotion || 'calm';
        this.player.start([{ role: route.name, emotion, text, translation: '' }], () => !this.closed && revision === this.revision, temporary);
    }
    async clearCache() {
        this.player.stop('缓存已清理'); this.prepared = null;
        await this.cache.clear(); this.assertOpen(); this.player.played.clear();
        this.emit('library', { collection: 'cache' }); return this.cache.stats();
    }
    async getPhone() { return { ...await this.library.getPhone(), theme: this.settings.theme }; }
    async savePhone(patch) {
        const { theme, ...local } = clone(patch);
        if (theme !== undefined && !['system', 'light', 'dark'].includes(theme)) throw Error('主题无效');
        const phone = await this.library.savePhone(local);
        if (theme !== undefined) this.save({ ...this.getState(), theme });
        this.assertOpen();
        this.player.setVolume(phone.volume);
        if (this.settings.sync.phoneAppearance) this.scheduleSync();
        this.emit('phone', { preferences: { ...phone, theme: this.settings.theme } });
        return { ...phone, theme: this.settings.theme };
    }
    /** Deletes album photos; whatever showed them lets go (朋友圈 and 查手机 pictures go back to «not drawn»). */
    async deletePhotos(ids) {
        const gone = new Set((Array.isArray(ids) ? ids : [ids]).map(String).filter(Boolean));
        for (const id of gone) await this.library.deletePhoto(id);
        this.noteGone('photos', [...gone]);
        if (gone.size) await this.#forgetPhotos(gone);
        this.emit('library', { collection: 'photos' });
        this.emit('phone', { preferences: await this.getPhone() });
        return gone.size;
    }
    async mutateLibrary(collection, method, ...args) {
        const result = await this.library[method](...args.map(clone));
        if (method === 'addPhoto') this.#thumbSoon(result?.id);
        if (method === 'deleteNote') this.noteGone('notes', [args[0]]);
        if (method === 'deletePhoto') this.noteGone('photos', [args[0]]);
        if (method === 'deleteBook') this.noteGone('books', [args[0]]);
        if (method === 'deleteFavorite') this.noteGone('favorites', [args[0]]);
        this.emit('library', { collection });
        if (method === 'deletePhoto') this.emit('phone', { preferences: await this.getPhone() });
        return result;
    }
    reportDiagnostic(source, detail, level = 'error') {
        if (this.closed) return;
        const value = detail && typeof detail.message === 'string' ? {message: detail.message, stack: detail.stack, name: detail.name, ...detail} : detail;
        const safe = this.requestLog.clean(value), name = String(source || '小手机').slice(0, 80);
        const signature = JSON.stringify([name, level, safe]);
        const now = Date.now();
        if (this.lastDiagnostic?.signature === signature && now - this.lastDiagnostic.at < 1500) return;
        this.lastDiagnostic = {signature, at: now};
        const id = this.requestLog.add(name, safe, ['info','warn','error'].includes(level) ? level : 'error');
        this.requestLog.finish(id, {recorded: true});
    }
    api() {
        const methods = {
            listReadingBooks: () => this.bookshelf.list(),
            getReadingBook: id => this.bookshelf.get(String(id)),
            readingBookFile: id => this.bookshelf.files.get(String(id)),
            addReadingBook: (data, blob, cover) => this.addReadingBook(data, blob, cover),
            updateReadingBook: (id, patch) => this.updateReadingBook(id, patch),
            deleteReadingBook: id => this.deleteReadingBook(id),
            // 多选 (0.9.52): the same on several books — a category, or taking them off the shelf for good.
            updateReadingBooks: (ids, patch) => this.updateReadingBooks(ids, patch),
            deleteReadingBooks: ids => this.deleteReadingBooks(ids),
            reportDiagnostic: (source, detail, level) => this.reportDiagnostic(source, detail, level),
            backupCounts: () => this.backupCounts(), paintChanged: gone => this.paintChanged(clone(gone || [])),
            ledgerDays: (from, to) => this.ledger.days(from, to), clearLedger: async () => { this.noteGone('ledger', await this.ledger.clear()); },
            getRequestLogs: () => this.requestLog.list(), clearRequestLogs: () => this.requestLog.clear(),
            /** 系统提示词: one block as the user changed it ({enabled?, parts: {key: text}}), or null for the shipped one. */
            savePromptRule: (id, rule) => {
                const block = PROMPT_BLOCKS.find(b => b.id === id);
                if (!block && id !== 'legacy') throw Error('未知提示词');
                const next = this.getState(); next.promptRules = {...next.promptRules};
                if (rule === null) delete next.promptRules[id];
                else if (!rule || typeof rule !== 'object') throw Error('提示词格式无效');
                else next.promptRules[id] = clone(rule);
                next.promptRules = normalizePromptRules(next.promptRules);
                this.save(next);
            },
            ...songFacade(this), getState: () => this.getState(), readState: () => { this.assertOpen(); return this.settings; }, getSnapshot: () => this.getSnapshot(), save: (next, revision) => this.save(next, revision),
            updateGeneral: patch => this.updateGeneral(patch), saveNarration: patch => this.saveNarration(patch), saveVn: patch => this.saveVn(patch), vnCast: () => this.vnCast(), vnSpriteRequest: (name, options) => clone(spriteRequest(this.seen, String(name || ''), clone(options || {}))), saveRoute: (route, options) => this.saveRoute(route, clone(options || {})), saveVoicePool: (list, groups = null) => this.saveVoicePool(clone(list), groups === null ? null : clone(groups)), deleteRoute: id => this.deleteRoute(id),
            switchRouteEngine, cleanAliases, validRoleName: name => typeof name === 'string' && !!name.trim() && !isPlaceholderRole(name),
            saveConnection: (engine, patch) => this.saveConnection(engine, patch),
            savePreset: preset => this.savePreset(preset), deletePreset: id => this.deletePreset(id), selectPreset: id => this.selectPreset(id),
            validatePreset: preset => { try { validatePreset(preset); return ''; } catch (error) { return message(error); } },
            previewPrompt: preset => this.previewPrompt(preset), promptPlan: () => clone(promptPlan(this.seen, modelRules(this.seen))), rolesHere: () => clone(this.seen.routes), parse: text => this.parse(text),
            voiceBalance: (engine, refresh) => this.voiceBalance(engine, refresh), keyStatus: engine => this.keyStatus(engine), keyHint: engine => this.keyHint(engine), keyPool: engine => this.keyPool(engine), keyList: engine => this.keyList(engine), keyNote: (engine, selector) => this.keyNote(engine, selector), setKeyNote: (engine, note, selector) => this.setKeyNote(engine, note, selector), addKeys: (engine, value) => this.addKeys(engine, value), removeKey: (engine, index) => this.removeKey(engine, index), useKey: (engine, index) => this.useKey(engine, index), setKey: (engine, key) => this.setKey(engine, key), clearKey: engine => this.clearKey(engine), keyStoreStatus: () => this.keyStoreStatus(), flushKeys: engines => this.flushKeys(engines), recoverKeyStore: () => this.recoverKeyStore(),
            setStyleCover: (id, blob) => this.setStyleCover(String(id), blob), clearStyleCover: id => this.clearStyleCover(String(id)),
            setRoleRef: (id, blob) => this.setRoleRef(String(id), blob), clearRoleRef: id => this.clearRoleRef(String(id)),
            arrangeRoles: tree => this.arrangeRoles(clone(tree)), savePronunciation: value => this.savePronunciation(clone(value)), arrangePronunciation: tree => this.arrangePronunciation(clone(tree)), sortRolesByCard: cards => this.sortRolesByCard(clone(cards || [])), untagRoleCard: id => this.untagRoleCard(id), deleteRoutes: ids => this.deleteRoutes(clone(ids || [])), mergeRoutes: ids => this.mergeRoutes(clone(ids || [])), saveDraw: patch => this.saveDraw(patch), importStylePack: data => this.importStylePack(data), saveStyle: style => this.saveStyle(style), deleteStyle: id => this.deleteStyle(id), deleteStyles: ids => this.deleteStyles(clone(ids || [])), arrangeStyles: tree => this.arrangeStyles(clone(tree)), arrangeChunks: tree => this.arrangeChunks(clone(tree)),
            imageConnectionList: engine => this.imageConnectionList(engine), saveImageConnection: (engine, patch) => this.saveImageConnection(engine, patch), selectImageConnection: (engine, id) => this.selectImageConnection(engine, id), deleteImageConnection: (engine, id) => this.deleteImageConnection(engine, id),
            drawReady: () => this.drawReady(), drawMissing: () => this.drawMissing(), paidPrompt: () => this.paidPrompt(), comfyCatalog: url => this.comfyCatalog(url), comfyClips: options => this.comfyClips(options), comfyWorkflows: () => this.comfyWorkflows(), comfyWorkflow: name => this.comfyWorkflow(name),
            saveComfyWorkflow: patch => this.saveComfyWorkflow(patch), selectComfyWorkflow: id => this.selectComfyWorkflow(id), deleteComfyWorkflow: id => this.deleteComfyWorkflow(id),
            comfyLoraInfo: () => this.comfyLoraInfo(), editComfyLoras: change => this.editComfyLoras(clone(change || {})), restoreComfyWorkflow: () => this.restoreComfyWorkflow(),
            comfyLoras: options => this.comfyLoras(options),
            naiSuggestTags: (word, options) => this.naiSuggestTags(word, options),
            comfyNodeSpecs: options => this.comfyNodeSpecs(options), comfyNodeList: () => this.comfyNodeList(), editComfyNodes: change => this.editComfyNodes(clone(change || {})), prepareComfyImport: source => this.prepareComfyImport(source),
            comfySavedWorkflows: () => this.comfySavedWorkflows(), comfySavedWorkflow: name => this.comfySavedWorkflow(name), comfyRecentRuns: () => this.comfyRecentRuns(), comfyUploadPicture: file => this.comfyUploadPicture(file),
            saveDrawPreset: preset => this.saveDrawPreset(preset), deleteDrawPreset: id => this.deleteDrawPreset(id), previewDrawPrompt: preset => this.previewDrawPrompt(preset),
            naiSubscription: refresh => this.naiSubscription(refresh), naiProbe: () => this.naiProbe(), voiceModels: (engine, connection, refresh) => this.providers.voiceModels(engine, connection || this.settings.connections[engine], refresh), fishCatalog: () => this.providers.fishCatalog(), fishProbe: () => { this.assertOpen(); keyCheck('fish'); return this.providers.probeFish(clone(this.settings.connections.fish)); },
            listVibes: () => this.listVibes(), compactVibes: () => this.compactVibes(), importVibes: files => this.importVibes(files), updateVibe: (id, patch) => this.updateVibe(id, clone(patch || {})), deleteVibe: id => this.deleteVibe(id), deleteVibes: ids => this.deleteVibes([...(ids || [])]), exportVibes: target => this.exportVibes(clone(target || {})), embedVibes: (target, picture, name) => this.embedVibes(clone(target || {}), picture, name), importPictureVibes: (list, options) => this.importPictureVibes(clone(list || []), clone(options || {})), vibePlan: model => clone(this.vibePlan(model || this.settings.draw.params.model)), drawQuote: (params, extra) => this.drawQuote(params, extra), naiTool: input => this.naiTool(clone(input || {})),
            generateImage: input => this.generateImage(input).then(({ blob, ...result }) => input?.temporary ? { ...result, blob } : result),
            drawQueue: () => this.drawQueue.list(), cancelDraw: key => this.drawQueue.cancel(key), cancelAllDraws: () => this.drawQueue.cancelAll(),
            cloudQueueError: () => this.drawQueue.remoteError, testCloudQueue: value => this.testCloudQueue(value), newRoomCode: () => newRoomCode(),
            reference: (file, options) => this.reference(file, clone(options || {})), listReferences: () => this.library.listReferences(), deleteReference: id => this.deleteReference(id),
            engineSchema: (engine, connection) => this.getEngineSchema(engine, connection),
            validateConnection: (engine, connection) => { try { modelCheck(engine, connection.model); return TTSParameters.validate(engine, connection); } catch (error) { return message(error); } },
            voices: (engine, connection, query) => { engineCheck(engine); return this.providers.voices(engine, connection || this.settings.connections[engine], query); },
            previewRequest: (engine, connection, route, line) => { const request = this.player.buildVoiceRequest(engine, connection || this.settings.connections[engine], route, line); if (request.body.provider?.options?.['fish-audio']?.references) for (const ref of request.body.provider.options['fish-audio'].references) ref.audio = '[本地参考音频]'; if (request.body.audio?.voice?.startsWith?.('data:')) request.body.audio.voice = '[本地克隆样本：' + route.voice + ']'; return request; },
            fishSubscriptionStatus: () => this.providers.fishMcp.status(), fishSubscriptionConnect: () => this.providers.fishMcp.connect(), fishSubscriptionResume: () => this.providers.fishMcp.resume(), fishSubscriptionCompleteManual: text => this.providers.fishMcp.completeManual(text), fishSubscriptionTrace: () => this.providers.fishMcp.trace(), fishSubscriptionDisconnect: () => this.providers.fishMcp.disconnect(), fishSubscriptionBalance: () => this.providers.fishMcp.balance(), fishSubscriptionCredits: refresh => this.providers.fishMcp.credits(refresh),
            fishSpeechModels: () => this.providers.fishMcp.speechModels(), fishSpeechModelsLoad: () => this.providers.fishMcp.loadSpeechModels(), fishSpeechModelsRefresh: () => this.providers.fishMcp.refreshSpeechModels(),
            status: () => this.player.snapshot(), subscribe: listener => this.subscribe(listener), levels: () => this.player.sink.levels(),
            pendingRole: () => this.player.pending, stop: () => this.player.stop(), toggle: () => this.player.toggle(), resume: () => this.player.continuePending(),
            customSetList: () => this.customSetList(), saveCustomSet: patch => this.saveCustomSet(clone(patch || {})), selectCustomSet: id => this.selectCustomSet(String(id)), deleteCustomSet: id => this.deleteCustomSet(String(id)),
            customBalance: (refresh, setId) => this.customBalance(!!refresh, setId ? String(setId) : ''),
            authorizeCustomKeyOrigin: setId => this.authorizeCustomKeyOrigin(setId ? String(setId) : ''),
            exportCustomPreset: setId => this.exportCustomPreset(setId ? String(setId) : ''),
            inspectCustomPresetImport: source => this.inspectCustomPresetImport(source),
            importCustomPreset: (source, options) => this.importCustomPreset(source, clone(options || {})),
            audition: (route, options) => this.audition(route, clone(options || {})), customTest: connection => this.customTest(clone(connection || null)), customReach: (address, headers) => this.customReach(String(address ?? ''), String(headers ?? '')), customDetect: address => this.customDetect(String(address ?? '')), customScan: () => this.customScan(), customFindVoices: params => this.customFindVoices(clone(params || {})), lineState: line => this.player.lineState(line),
            setVolume: value => this.savePhone({ volume: value }), getVolume: () => this.player.getVolume(),
            cacheStats: () => this.cache.stats(), clearCache: () => this.clearCache(), listAudio: () => this.cache.list(),
            deleteAudio: async key => { if (this.player.requestKey === key) this.player.stop('音频已删除'); if (this.prepared?.key === key) this.prepared = null; await this.cache.remove(key); this.emit('library', { collection: 'cache' }); },
            latestAudio: () => this.prepared ? this.audioInfo(this.prepared) : null,
            favoriteAudio: key => this.favoriteAudio(key), audioFile: ref => this.audioFile(ref),
            backupParts: () => ({ ...BACKUP_PARTS }), exportBackup: (parts, version, options) => typeof version === 'object' && version ? this.exportBackup(parts, '', version) : this.exportBackup(parts, version, options || {}), inspectBackup: file => this.inspectBackup(file), importBackup: (file, options) => this.importBackup(file, options), listFavorites: query => this.library.listFavorites(query),
            getFavorite: id => this.library.getFavorite(id), playFavorite: id => this.playFavorite(id),
            deleteFavorite: id => this.mutateLibrary('favorites', 'deleteFavorite', id),
            listPhotos: () => this.library.listPhotos(), addPhoto: value => this.mutateLibrary('photos', 'addPhoto', value),
            getPhoto: id => this.library.getPhoto(id), photoThumb: id => this.photoThumb(id), photoThumbs: ids => this.library.getThumbs([...(ids || [])].map(String)), photoPreview: id => this.photoPreview(id), packablePhotos: days => this.packablePhotos(days), packPhotos: ids => this.packPhotos([...(ids || [])].map(String)), deletePhoto: id => this.deletePhotos([id]).then(n => n > 0), deletePhotos: ids => this.deletePhotos(ids),
            listNotes: () => this.library.listNotes(), saveNote: value => this.mutateLibrary('notes', 'saveNote', value), deleteNote: id => this.mutateLibrary('notes', 'deleteNote', id),
            listBooks: () => this.library.listBooks(), getBook: id => this.library.getBook(id), saveBook: (value, options) => this.mutateLibrary('books', 'saveBook', clone(value), clone(options || {})), deleteBook: id => this.mutateLibrary('books', 'deleteBook', id),
            getPhone: () => this.getPhone(), savePhone: patch => this.savePhone(patch), libraryStats: () => this.library.stats(), storageBudget: () => this.budget.read(),
            listAlbums: () => this.listAlbums(), favoritePhotoIds: () => this.favoritePhotoIds(), favoritePhotos: (ids, on) => this.favoritePhotos([...(ids || [])], on !== false), saveAlbum: value => this.saveAlbum(clone(value || {})), deleteAlbum: id => this.deleteAlbum(String(id)), addToAlbum: (id, ids) => this.addToAlbum(String(id), [...(ids || [])]), removeFromAlbum: (id, ids) => this.removeFromAlbum(String(id), [...(ids || [])]), arrangeAlbums: ids => this.arrangeAlbums([...(ids || [])]),
            unkeptPhotos: () => this.unkeptPhotos(), deleteUnkeptPhotos: ids => this.deleteUnkeptPhotos([...(Array.isArray(ids)?ids:[])]),
            listLooks: () => this.listLooks(), getLook: id => this.apps.get(String(id)), saveLook: look => this.saveLook(look), renameLook: (id, patch) => this.renameLook(String(id), clone(patch || {})), deleteLook: id => this.deleteLook(String(id)), lookFiles: id => this.lookFiles(String(id)),
            generatedPhotos: () => this.generatedPhotos().then(({ count, bytes, sources }) => ({ count, bytes, sources: Object.fromEntries(Object.entries(sources).map(([k, { ids, ...rest }]) => [k, rest])) })), deleteGeneratedPhotos: sources => this.deleteGeneratedPhotos(sources),
            saveMoments: patch => this.saveMoments(clone(patch)), saveForum: patch => this.saveForum(clone(patch)), saveCalls: patch => this.saveCalls(clone(patch)),
            visitWeb: (url, options) => this.visitWeb(String(url || ''), options || {}),
            searchWeb: (query, options) => this.searchWeb(String(query || ''), options || {}),
            webAsset: (url, options) => this.webAsset(String(url || ''), options || {}),
            saveCompanion: patch => this.saveCompanion(clone(patch || {})),
            companionHealth: options => this.companionHealth(clone(options || {})),
            companionRequest: (routePath, options) => this.companionRequest(String(routePath || ''), clone(options || {})),
            companionUpdate: options => this.companionUpdate(clone(options || {})),
            companionEnableMusic: enable => this.companionEnableMusic(enable !== false),
            saveAssistant: patch => this.saveAssistant(patch), assistantThreads: query => this.assistantThreads(query), assistantThread: id => this.assistantThread(id),
            forkAssistantThread: (id, mid) => this.forkAssistantThread(id, mid),
            newAssistantThread: () => this.newAssistantThread(), appendAssistantMessage: (id, value, expectedLastId, expectedRevision) => this.appendAssistantMessage(id, value, expectedLastId, expectedRevision),
            renameAssistantThread: (id, title) => this.renameAssistantThread(id, title),
            editAssistantMessage: (id, mid, text, expectedText) => this.editAssistantMessage(id, mid, text, expectedText),
            deleteAssistantMessage: (id, mid) => this.deleteAssistantMessage(id, mid),
            selectAssistantVariant: (id, mid, selected) => this.selectAssistantVariant(id, mid, selected),
            deleteAssistantThread: id => this.deleteAssistantThread(id), clearAssistantThread: id => this.clearAssistantThread(id),
            assistantMemoryBook: id => this.assistantMemoryBook(id),
            assistantMemoryEdit: (id, nodeId, text) => {
                const value = String(text ?? '').trim();
                if (value.length < 2 || value.length > 6000) throw Error('记忆内容请填写 2–6000 个字符');
                return this.assistantMemoryRevise(id, book => { const node = book.nodes.find(n => n.id === nodeId); if (!node) throw Error('这条记忆已经不在了'); node.text = value; node.edited = true; return book; });
            },
            assistantMemoryRemove: (id, nodeId) => this.assistantMemoryRevise(id, book => removeNode(book, nodeId)),
            assistantMemoryForget: id => this.assistantMemoryForget(id),
            goMusicQrSources: id => this.goMusicQrSources(clone(id)), goMusicLogins: id => this.goMusicLogins(clone(id)), goMusicSetCookie: (id, platform, cookie) => this.goMusicSetCookie(clone(id), String(platform), String(cookie ?? '')), goMusicQr: (id, way) => this.goMusicQr(clone(id), String(way)), goMusicQrCheck: (id, way, key) => this.goMusicQrCheck(clone(id), String(way), String(key)), goMusicAccountLists: (id, platform) => this.goMusicAccountLists(clone(id), String(platform)), goMusicDiscover: (id, options) => this.goMusicDiscover(clone(id), clone(options || {})),
            saveMusic: patch => this.saveMusic(clone(patch || {})), searchMusic: (query, sourceId, options) => this.searchMusic(query, clone(sourceId), clone(options || {})), groupSongs: (sourceId, kind, id, page, options) => this.groupSongs(sourceId, kind, String(id), Number(page) || 0, clone(options || {})),
            listHeard: () => this.listHeard(), forgetHeard: ids => this.forgetHeard([...(ids || [])]), clearHeard: () => this.clearHeard(), musicLink: (sourceId, songId, hint) => this.musicLink(clone(sourceId), songId, clone(hint || {})), musicLyric: (sourceId, songId, hint) => this.musicLyric(sourceId, songId, clone(hint || {})),
            listSongs: () => this.listSongs(), songBlob: id => this.songBlob(id), addSongs: list => this.addSongs(list), updateSong: (id, patch) => this.updateSong(id, clone(patch || {})), deleteSongs: ids => this.deleteSongs([...(ids || [])]),
            addSongsTo: (id, list) => this.addSongsTo(String(id), list), addSongFiles: (list, options) => this.addSongFiles(list, clone(options || {})), addLyrics: list => this.addLyrics(clone(list || [])), listPlaylists: () => this.listPlaylists(), savePlaylist: value => this.savePlaylist(clone(value || {})), deletePlaylist: (id, options) => this.deletePlaylist(String(id), clone(options || {})),
            addToPlaylist: (id, ids) => this.addToPlaylist(String(id), [...(ids || [])]), removeFromPlaylist: (id, ids) => this.removeFromPlaylist(String(id), [...(ids || [])]),
            saveSounds: patch => this.saveSounds(clone(patch)), listSounds: () => this.listSounds(), soundBlob: id => this.soundBlob(id), addSounds: list => this.addSounds(list), updateSound: (id, patch) => this.updateSound(id, clone(patch || {})), deleteSounds: ids => this.deleteSounds([...(ids || [])]),
            packInfo: () => this.packInfo(), soundMissing: () => this.soundMissing(), dismissMissing: (type, name) => this.dismissMissing(type, name), generateSound: input => this.generateSound(clone(input || {})), makeSoundTake: input => this.makeSoundTake(clone(input || {})), keepSoundTake: input => this.keepSoundTake({ ...(input || {}) }), exportSounds: (ids, name) => this.exportSounds(ids ? [...ids] : null, name), importSounds: (file, options) => this.importSounds(file, clone(options || {})),
            saveText: patch => this.saveText(clone(patch)), setTextKey: (id, key) => this.setTextKey(id, key), clearTextKey: id => this.clearTextKey(id), textKeyHint: id => this.textKeyHint(id), textModels: draft => this.textModels(clone(draft || {})),
            syncStatus: () => this.syncStatus(), saveSync: patch => this.saveSync(clone(patch)), syncNow: () => this.syncNow().then(() => this.syncStatus()), clearSyncFiles: () => this.clearSyncFiles(),
            inspectKeyVault: () => this.inspectKeyVault(), enableKeyVault: password => this.enableKeyVault(String(password ?? '')), unlockKeyVault: (password, options) => this.unlockKeyVault(String(password ?? ''), clone(options || {})), changeKeyVaultPassword: password => this.changeKeyVaultPassword(String(password ?? '')), disableKeyVault: options => this.disableKeyVault(clone(options || {})), clearKeyVault: () => this.clearKeyVault(), syncKeyVaultNow: () => this.syncKeyVaultNow(),
            listMoments: async () => { const here = this.here(); return (await this.moments.list()).filter(p => inSpace(p, here)); }, getMoment: id => this.moments.get(id),
            postMoment: ({ text, photoId, imageCaption, visibility } = {}) => this.momentsMutate(async () => (await this.moments.add([{ author: 'me', source: 'me', text, photoId, ...(imageCaption ? { imageCaption } : {}), ...(visibility ? { visibility } : {}), ...this.spaceTag() }]))[0]),
            updateMomentVisibility: (id, visibility) => this.momentsMutate(() => this.moments.updateVisibility(id, visibility)),
            likeMoment: (id, on = true) => this.momentsMutate(() => this.moments.like(id, 'me', on)),
            // One of the pictures drawn for a post becomes the one shown.
            momentsPickImage: (id, photoId, replace=false) => this.momentsMutate(async () => { const post = await this.moments.get(id); if (replace && post && await this.library.getPhoto(photoId)) return this.moments.setImage(id,{photoId,imageState:'done',imageVersions:[...new Set([...(post.imageVersions||[]),post.photoId,photoId].filter(Boolean))]}); if (!post || ![post.photoId, ...(post.imageVersions || [])].includes(photoId)) throw Error('这张配图已经不在了'); return this.moments.setImage(id, { photoId }); }),
            commentMoment: (id, { text, to } = {}) => this.momentsMutate(() => this.moments.comment(id, { from: 'me', text, to })),
            deleteMoment: id => this.momentsMutate(async () => { const done = await this.moments.remove(id); this.noteGone('moments', [id]); return done; }), deleteMomentComment: (id, commentId) => this.momentsMutate(async () => { const post = await this.moments.removeComment(id, commentId); this.noteGone('moments', [`${id}/${commentId}`]); return post; }),
            clearMoments: () => this.momentsMutate(() => this.dropping('moments', () => this.moments.list(), () => this.clearHere(() => this.moments.list(), id => this.moments.remove(id), () => this.moments.clear()))),
            listForum: async () => { const here = this.here(); return (await this.apps.list('forum')).filter(p => inSpace(p, here)); }, getForumPost: id => this.apps.get(id),
            forumHot: async () => (await this.apps.get(this.hotId()))?.topics || [],
            postForum: async ({ title = '', text = '', photoId = '' } = {}) => (await this.addForumPosts([{ author: 'me', title, text, ...(photoId ? { photoId, imageState: 'done', imageVersions: [photoId] } : {}) }], { source: 'me' }))[0],
            forumPickImage: async (id, photoId, replace = false) => {
                const post = await this.apps.get(id);
                if (replace && post && await this.library.getPhoto(photoId)) {
                    return this.setForumImage(id, { photoId, imageState: 'done', imageNote: '', imageVersions: [...new Set([...(post.imageVersions || []), post.photoId, photoId].filter(Boolean))] });
                }
                if (!post || ![post.photoId, ...(post.imageVersions || [])].includes(photoId)) throw Error('这张配图已经不在了');
                return this.setForumImage(id, { photoId });
            },
            replyForum: async (id, { text, to } = {}) => { const post = await this.addForumReplies(id, [{ from: 'me', text, to }]); return { post, reply: post.replies.at(-1) }; },
            likeForum: (id, on = true) => this.appsMutate('forum', () => this.apps.change(id, post => { if (post.liked === !!on) return; post.liked = !!on; post.likes = Math.max(0, post.likes + (on ? 1 : -1)); })),
            deleteForumReply: (id, replyId) => { this.noteGone('forum', [`${id}/${replyId}`]); return this.appsMutate('forum', () => this.apps.change(id, post => { post.replies = post.replies.filter(r => r.id !== replyId); })); },
            deleteForum: id => { this.noteGone('forum', [id]); return this.appsMutate('forum', () => this.apps.remove(id)); },
            clearForum: () => this.appsMutate('forum', () => this.dropping('forum', () => this.partRows('forum'), async () => { const here = this.here(), hot = this.hotId(); if (here?.pending) return 0; const n = await this.clearHere(() => this.apps.list('forum'), id => this.apps.remove(id), () => this.apps.clear('forum')); if (here) await this.apps.remove(hot); else await this.apps.clear('forum-hot'); return n; })),
            // 查手机: the open card's snapshot of a person, else the shared one from before 分区.
            listPeeks: async () => { const here = this.here(); return (await this.apps.list('peek')).filter(p => inSpace(p, here)); },
            getPeek: async name => (await this.apps.get(peekId(name, this.spaceKey()))) || (this.spaceKey() ? this.apps.get(peekId(name)) : null),
            /** 查手机 × 聊天 (0.9.35): the user looked into this one's phone (what: the parts opened); the next private chat is told. */
            markPeeked: (name, what = '') => {
                const who = String(name || '').trim();
                if (!who) return false;
                const here = this.here();
                if (here?.pending) return false;
                const base = roleStore(findRoute(this.seen.routes, who)) || who;
                const key = scopedContactKey(base, here?.key || '');
                this.saveChatOptions({ peeked: { [key]: { at: Date.now(), what: String(what || '').slice(0, 60) } } });
                this.emit('peeked', { name: who, spaceKey: here?.key || '' });
                return true;
            },
            deletePeek: name => this.appsMutate('peek', async () => { await this.apps.remove(peekId(name, this.spaceKey())); if (this.spaceKey()) await this.apps.remove(peekId(name)); this.noteGone('peek', [peekId(name, this.spaceKey()), peekId(name)]); return true; }),
            /** 分区: the card open now ({key, name}) and whether 分区 is on. */
            phoneSpace: () => ({ ...clone(this.space), on: !!this.here(), ...(this.here()?.pending ? {pending: true} : {}) }),
            saveChatPreset: preset => this.saveChatPreset(preset), deleteChatPreset: id => this.deleteChatPreset(id), selectChatPreset: id => this.selectChatPreset(id),
            previewChatPrompt: preset => this.previewChatPrompt(preset), validateChatPreset: preset => { try { validateChatPreset(normalizeChatPreset(clone(preset))); return ''; } catch (error) { return message(error); } },
            saveChatOptions: patch => this.saveChatOptions(clone(patch)),
            saveBubbleSet: set => this.saveBubbleSet(clone(set)), deleteBubbleSet: id => this.deleteBubbleSet(String(id || '')),
            wallet: () => this.wallet(), buyDecoration: (kind, key) => this.buyDecoration(kind, key), saveGift: gift => this.saveGift(gift), deleteGift: id => this.deleteGift(id),
            sendPaid: (threadId, message) => this.sendPaid(threadId, message), takeSent: (threadId, messageId, accept) => this.takeSent(threadId, messageId, accept !== false),
            shopCatalog: () => clone({ premium: PREMIUM, kinds: DECOR_KINDS, gifts: shopGifts(this.settings.chat.wallet), ledgerKinds: LEDGER_KINDS }), saveContact: contact => this.saveContact(contact), deleteContact: id => this.deleteContact(id), chatContacts: all => clone(all ? chatContacts(this.seen) : this.contacts()), addRoleContact: name => this.addRoleContact(name),
            searchChatMessages: (query, options) => this.searchChatMessages(String(query ?? ''), clone(options || {})),
            listThreads: () => this.threads(), getThread: (id, options) => this.getChatThread(id, options ? clone(options) : undefined), getThreadWindow: (id, options) => this.getChatThreadWindow(id, clone(options || {})), chatUnread: async () => (await this.threads()).reduce((n, t) => n + (t.muted ? 0 : t.unread), 0),
            createThread: value => this.chatMutate(null, () => this.chats.create({ ...clone(value), ...this.spaceTag() })),
            updateThread: (id, patch) => this.chatMutate(id, () => {
                if (patch.manage?.action === 'invite' && patch.manage.names?.some(n => !this.contacts().some(c => c.name === n))) throw Error('只能邀请联系人里的好友');
                return this.chats.update(id, clone(patch));
            }),
            deleteThread: id => this.chatMutate(id, async () => { const done = await this.chats.remove(id); this.noteGone('chats', [id]); await this.memoryForget(id).catch(() => {}); return done; }),
            // 记忆: what a chat remembers; a summary can be corrected or deleted (what it covered is used again).
            memoryBook: threadId => this.memoryBook(threadId),
            memoryEdit: (threadId, nodeId, text) => { const value = String(text ?? '').trim(); if (value.length < 2) throw Error('写点内容再保存'); return this.memoryChange(threadId, book => { const node = book.nodes.find(n => n.id === nodeId); if (!node) throw Error('这条记忆已经不在了'); node.text = value; node.edited = true; return book; }); },
            memoryRemove: (threadId, nodeId) => this.memoryChange(threadId, book => removeNode(book, nodeId)),
            memoryForget: threadId => this.memoryForget(threadId),
            saveEmbed: patch => this.saveEmbed(clone(patch)), setEmbedKey: (id, key) => this.setEmbedKey(id, key), clearEmbedKey: id => this.clearEmbedKey(id), embedKeyHint: id => this.embedKeyHint(id), embedReady: () => this.embedReady(), embedModels: draft => this.embedModels(clone(draft || {})),
            gptModels: () => this.gptModels(),
            embedTest: async draft => {
                const samples = draft?.advanced ? ['测试一下向量模型', '第二条公开测试文本', '用于测试的公开样例。Sample text. 日本語の例。'.repeat(36)] : ['测试一下向量模型'];
                const vectors = await this.embed(samples, clone(draft || {}), { maxRequests: draft?.advanced ? 12 : 2 });
                return vectors[0].length;
            },
            appendChat: (id, messages, options) => { this.assertOpen(); return this.appendChat(id, clone(messages), clone(options || {})); },
            wardrobe: owner => this.wardrobe(String(owner || '')), exportWardrobePack: ids => this.exportWardrobePack(ids), previewWardrobePack: file => this.previewWardrobePack(file), importWardrobePack: (file, options) => this.importWardrobePack(file, clone(options || {})), editWardrobeCategory: options => this.editWardrobeCategory(clone(options || {})), setWardrobeCandidate: (owner, id, on) => this.setWardrobeCandidate(owner, id, on), saveWardrobeItem: item => this.saveWardrobeItem(clone(item)), saveWardrobeSet: set => this.saveWardrobeSet(clone(set)), deleteWardrobe: ids => this.deleteWardrobe([...(ids || [])]), setWardrobeWear: wear => this.setWardrobeWear(clone(wear || {})), clearWardrobeWear: owner => this.clearWardrobeWear(String(owner || '')), theaters: () => this.theaters(), saveTheater: doc => this.saveTheater(clone(doc)), deleteTheater: ids => this.deleteTheater([...(ids || [])]),
            unfriend: name => this.unfriend(name), refriend: threadId => this.refriend(threadId), blockContact: name => this.blockContact(name), blockedNames: () => this.blockedNames(), unblockContact: threadId => this.unblockContact(threadId), answerFriendRequest: (threadId, accept, options) => this.answerFriendRequest(threadId, accept, clone(options || {})),
            sendChatRecording: (id, value) => this.chatMutate(id, () => this.chats.saveRecording(id, { ...value, blob: ownBlob(value?.blob) })),
            getChatRecording: async (id, recordingId) => {
                const valid = this.spaceGuard();
                if (!await this.getChatThreadMeta(id) || !valid()) return null;
                const blob = await this.chats.getRecording(id, recordingId);
                return valid() ? blob : null;
            },
            deleteChatMessages: (id, ids) => this.chatMutate(id, async () => { const before = await this.chats.get(id); const thread = await this.chats.removeMessages(id, clone(ids)); this.noteGone('chats', (ids || []).map(m => `${id}/${m}`)); await this.memoryAfterDelete(id, before, thread).catch(() => {}); return thread; }),
            updateChatMessage: (id, messageId, patch) => this.chatMutate(id, async () => {
                const before = await this.chats.get(id).catch(() => null);
                const after = await this.chats.updateMessage(id, messageId, clone(patch || {}));
                this.recordBoardFinishIfNew(before, after, messageId).catch(() => {});
                return after;
            }),
            recordLifeEvent: event => clone(this.recordLifeEvent(clone(event || {}))),
            listLifeEvents: limit => clone(this.listLifeEvents(limit)),
            clearLifeEvents: () => this.clearLifeEvents(),
            journalDrawRequest: options => clone(buildJournalDrawRequest(this.seen, clone(options || {}))),
            markThreadRead: (id, options) => this.chatMutate(id, () => this.chats.markRead(id, options ? clone(options) : undefined), { reason: 'read' }),
            chatShowVersion: (id, index) => this.chatShowVersion(id, index),
            speak: line => this.speak(clone(line)), retakeVoice: line => this.retakeVoice(clone(line)), voiceFormat: () => this.voiceFormat(),
            synthesizeBookSpeech: input => this.synthesizeBookSpeech(clone(input || {})),
            voiceCacheStats: lines => this.voiceCacheStats(clone(lines || [])),
        };
        const settings = () => this.settings;
        return Object.freeze({ apiVersion: BACKEND_API_VERSION, defaultPrompt: DEFAULT_PROMPT, get defaultFormat() { return builtinVoiceFormat(DEFAULT_FORMAT,settings().general.shortTags); },
            get picTagFormat() { return settings().general.shortTags ? PIC_TAG_FORMAT.replaceAll('img>', 'i-img>') : PIC_TAG_FORMAT; }, defaultDrawRule: DEFAULT_DRAW_RULE, drawCountMax: DRAW_COUNT_MAX, defaultChatPreset: Object.freeze((({ id, ...rest }) => rest)(defaultChat().presets[0])),
            // The shipped presets of each kind, without ids: for 恢复默认 in the preset app.
            get defaultVoicePreset() { const {id, ...preset} = freshState().presets[0]; preset.format = this.defaultFormat; return Object.freeze(preset); }, defaultDrawPreset: Object.freeze((({ id, ...rest }) => rest)(defaultDraw().presets[0])),
            drawCatalog: Object.freeze({ models: NAI_MODELS, modelNames: NAI_MODEL_NAMES, samplers: NAI_SAMPLERS, schedules: NAI_SCHEDULES, engines: DRAW_ENGINES, engineNames: DRAW_ENGINE_NAMES, gptModels: GPT_IMAGE_MODELS, gptProtocols: GPT_PROTOCOLS, gptProtocolNames: GPT_PROTOCOL_NAMES, gptTemplates: GPT_TEMPLATES, gptQualities: GPT_QUALITIES, comfyWorkflow: DEFAULT_COMFY_WORKFLOW }),
            phoneCatalog: Object.freeze({ apps: PHONE_APPS, wallpapers: PHONE_WALLPAPERS, glyphs: PHONE_GLYPHS, skins: PHONE_SKINS }),
            ...Object.fromEntries(Object.entries(methods).map(([name, fn]) => [name, (...args) => { if(name==='reportDiagnostic'&&this.closed)return; this.assertOpen(); const failed = error => { if (!['reportDiagnostic','getRequestLogs','clearRequestLogs'].includes(name)) this.reportDiagnostic('小手机操作', {operation: name, message: error?.message || String(error), stack: error?.stack}, error?.name === 'AbortError'||error?.operation==='subscription' ? 'warn' : 'error'); throw error; }; try { const result = fn(...args); return result?.catch ? result.catch(failed) : result; } catch (error) { return failed(error); } }])),
        });
    }
    lifeSpaceKey() {
        const here = this.here?.();
        if (here?.pending) return '';
        return here?.key || this.cardKey?.() || 'default';
    }
    recordLifeEvent(event) {
        const key = this.lifeSpaceKey();
        if (this.closed || !this.lifeMemory || !event || !key) return null;
        const saved = this.lifeMemory.record(event, key);
        if (saved) this.emit('life-memory', { event: saved });
        return saved;
    }
    lifeMemoryContext({ audience = 'chat', members = [], maxItems = 6 } = {}) {
        const key = this.lifeSpaceKey();
        if (this.closed || !this.lifeMemory || !key || this.settings?.chat?.withLifeMemory === false) return '';
        const list = this.lifeMemory.forAudience(key, { audience, members, maxItems });
        return formatLifeMemoryForPrompt(list, { audience });
    }
    /** Recent 朋友圈 posts visible to the given phone audience (0-API, live-filtered by visibility & blacklist). */
    async momentsContextFor({ audience = 'chat', members = [], user = '我', max = 3, maxAgeHours = 168 } = {}) {
        if (this.closed || !this.moments || this.settings?.chat?.withLifeMemory === false) return '';
        const list = (Array.isArray(members) ? members : []).map(m => String(m || '').trim()).filter(Boolean);
        if (!list.length) return '';
        const here = this.here();
        const [allPosts, blocked] = await Promise.all([
            this.moments.list().catch(() => []),
            this.blockedNames?.().catch(() => []) || [],
        ]);
        const cutoff = Date.now() - Math.max(1, maxAgeHours) * 3600 * 1000;
        const blockedSet = new Set(blocked || []);
        const visible = [];
        for (const p of allPosts) {
            if (visible.length >= max) break;
            if (!inSpace(p, here)) continue;
            if (Number.isFinite(p.at) && p.at < cutoff) continue;
            if (!canAudienceSeeMoment(p, list, { blocked: blockedSet })) continue;
            visible.push(p);
        }
        return formatMomentsForPhone(visible, { user, max, blocked: blockedSet });
    }
    listLifeEvents(limit = 24) {
        const key = this.lifeSpaceKey();
        return this.lifeMemory && key ? this.lifeMemory.list(key, { limit }) : [];
    }
    clearLifeEvents() {
        const key = this.lifeSpaceKey();
        if (!this.lifeMemory || !key) return false;
        const ok = this.lifeMemory.clear(key);
        if (ok) this.emit('life-memory', { cleared: true });
        return ok;
    }
    async recordBoardFinishIfNew(beforeThread, afterThread, messageId) {
        const beforeMsg = beforeThread?.messages?.find(m => m.id === messageId);
        const afterMsg = afterThread?.messages?.find(m => m.id === messageId);
        if (!afterMsg || afterMsg.kind !== 'game' || !BOARD_TYPES.includes(afterMsg.game?.type)) return;
        if (beforeMsg?.game?.winner || !afterMsg.game?.winner) return;
        const g = afterMsg.game, who = String(g.them || '').trim();
        if (!who) return;
        const name = BOARDS[g.type]?.name || '棋类小游戏';
        const outcome = g.winner === 'draw' ? '打成平局' : g.winner === 'me' ? '你赢了' : `${who}赢了`;
        this.recordLifeEvent({ kind: 'game', scope: 'direct', actors: [who], text: `在私聊和${who}下了一局${name}（${outcome}）`, dedupKey: `board:${messageId}` });
    }
    async close() {
        if (this.closing) return this.closing;
        this.closed = true; this.textTasks?.close(); this.prepared = null; this.listeners.clear(); this.providers.clear();
        this.chats.close();
        clearTimeout(this.syncTimer);
        clearTimeout(this.vaultTimer);
        clearTimeout(this.anlasTimer);
        this.moments.close();
        this.paintWorks.close();
        this.memoryStore.close();
        this.sounds.close();
        this.stopSongs();
        this.music.close();
        this.bookshelf.close();
        this.drawQueue.cancelAll();
        // The 账本 writes what is waiting first: it keeps its numbers with the apps.
        this.closing = Promise.all([this.ledger.close().finally(() => this.apps.close()), this.player.close(), this.cache.close(), this.library.close(), Promise.resolve(this.keyStore.flush?.()).then(() => this.keyStore.close?.())]);
        await this.closing;
    }
}
installDrawSettings(TTSBackend);
installSongs(TTSBackend);
installWardrobe(TTSBackend);
