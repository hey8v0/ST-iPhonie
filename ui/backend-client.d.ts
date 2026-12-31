/** Public API returned by the installed ST-iPhonie panel bridge (backend API 1.0.0 plus drawing). */
type ReadingSources = {userPersona?: boolean; persona: boolean; lore: boolean; story: boolean; history: boolean};

export type Engine = 'fish' | 'mini' | 'eleven' | 'mimo' | 'doubao' | 'custom';
/** Keys cover the voice engines and NovelAI. */
/** llm: the key of the phone's own text model (an OpenAI-compatible API). */
export type KeyEngine = Engine | 'nai' | 'llm' | 'embed' | 'gpt' | 'stepfun' | 'lyria' | 'replicate' | 'brave';
/** What the drawing App and every picture use: NovelAI, a GPT image model, or the user's ComfyUI. */
export type DrawEngine = 'nai' | 'gpt' | 'comfy';
export type Theme = 'system' | 'light' | 'dark';
export type InjectionPosition = 'in_chat' | 'in_prompt' | 'before_prompt';
export type MessageRole = 'system' | 'user' | 'assistant';

export interface VoiceBinding { voice: string; model: string; /** Absolute synthesis speed. Omitted to follow the engine. */ speed?: number; }
/** 视觉小说 (core/vn.js). speed: index of VN_SPEEDS (4 = at once); wait: index of VN_WAITS; cast: each character's 立绘 (a tavern image path). */
export interface VnSettings {
    speed: number;
    wait: number;
    voice: boolean;
    /** 旁白读叙述: the story between the lines in 整篇朗读's voice. */
    narrate: boolean;
    font: 's' | 'm' | 'l';
    box: 'night' | 'day' | 'sakura' | 'ink' | 'tavern' | 'phone';
    /** 对白版式: classic (经典底框), comic (漫画气泡), vertical (竖排对白). */
    layout: 'classic' | 'comic' | 'vertical';
    /** 跟随小手机: the phone's colours, copied by the 视觉小说 App. */
    palette: { box: string; box2: string; ink: string; soft: string; plate: string; plateInk: string; line: string } | null;
    opacity: number;
    effects: boolean;
    /** What every 立绘 asks of the picture (after the 画风, before the looks). */
    rule: string;
    /** Each character's 立绘: the usual one (and its seed), 表情 and 动作 by id in looks, their own 动作. */
    /** 不演的标签: tag names whose content the stage leaves out. */
    skip: string[];
    cast: Record<string, VnCastEntry>;
    globalActions?: VnAction[];
    moves: VnMoveFile[];
}
export interface VnAction { kind?: 'expression'; id: string; label: string; tags: string; words: string[]; }
/** One picture in use and the others of its group (mix: they take turns at random). */
export interface VnGroup { sprite: string; at: number; alts: Array<{ sprite: string; at: number; seed?: number }>; mix: boolean; }
/** A set of 立绘: the usual one (with its seed) and the 表情 / 动作 pictures by id. */
export interface VnSet extends VnGroup { seed?: number; looks: Record<string, VnGroup>; }
/** 形象: another set of 立绘 (a school uniform, a robe), drawn with its own looks. */
export interface VnOutfit extends VnSet { id: string; label: string; appearance: string; }
/** 模型 (core/model-files.js normalizeModel): a VRM or Live2D model the stage shows in place of the 立绘. frame: 取景; map: a Live2D model's 表情 / 动作 ('group:index') for each of the five 情绪. */
/** A motion file (.vrma) the user added, for every VRM character, brought on by its words. */
export interface VnMoveFile { id: string; label: string; words: string[]; path: string; file: string; size: number; seconds: number; at: number; }
/** 绘本 (core/book.js normalizeBook / normalizeSpread). */
export interface BookLine { role: string; text: string; emotion: string; from?: { id: number; line: number } }
export type BookPicture = { url: string } | { id: string } | null;
/** A piece of a spread's words (what is printed is what is read); bubble: shown in a speech bubble, at: the side its speaker is on. */
export interface BookWord extends BookLine { bubble: boolean; at: 'left' | 'right' }
/** A spread (two pages seen together): its layout; side: the page its picture (or 立绘) is on, or for one across both pages the page its words are on; space / tone: where a picture across both pages leaves room for the words and whether that room is light or dark; heading; pictures; words; cast: who stands on it as their 立绘 (人物出场); fx: the weather drawn over it; sound: its ambience and sound (音效 library names). */
/** who (0.9.40): the book's people in the picture (their looks go with it). A 'cast' spread (出场人物, the page after the cover) keeps its people in cast, each with a line and a picture of their own. */
export interface BookSpread { layout: 'quiet' | 'page' | 'window' | 'spread' | 'fade' | 'ground' | 'pair' | 'stage' | 'text' | 'cast'; side: 'left' | 'right'; space: 'top' | 'bottom'; tone: 'light' | 'dark'; heading: string; pictures: Array<{ prompt: string; picture: BookPicture; people: boolean; who: string[] }>; words: BookWord[]; cast: Array<{ name: string; emotion: string; line?: string; prompt?: string; picture?: BookPicture; people?: boolean; who?: string[] }>; fx: string[]; sound: { ambience: string; sfx: string } }
export interface Book { id: string; version: 3; title: string; subtitle: string; author: string; theme: string; art: 'book' | 'app'; mode: 'story' | 'retell'; source: { chat: string; name: string; from: number; to: number; kind?: 'theater' | 'paste'; people?: string[]; references?: string }; cover: { prompt: string; picture: BookPicture; who: string[] }; spreads: BookSpread[]; ending: string; at: number; made: number; /** 读后感 (0.9.40): what each person it was sent to said of it, the latest each. */ readers: Array<{ name: string; at: number; text: string }> }
export interface VnModel { /** Live2D: the model's own motions ('group:index') and their words. */ acts?: Record<string, string[]>; id: string; kind: 'vrm' | 'live2d'; version: string; path: string; file: string; size: number; title: string; frame: 'half' | 'full' | 'face'; zoom: number; lift: number; map: Record<string, { expression: string; motion: string }>; /** Live2D 表情 kept on (its look); absent: guessed. */ keep?: string[]; at: number; }
export interface VnCastEntry extends VnSet { hiddenActions?: string[]; actions: VnAction[]; outfits: VnOutfit[]; /** Up to 8, to switch between. */ models?: VnModel[]; /** The one in use ('' = the 立绘). */ useModel?: string; }
/** 整篇朗读 (core/narration.js). voice: 'system' = the browser's speech; 'role' = the 旁白 role in the 角色 App. */
export interface NarrationSettings {
    enabled: boolean;
    voice: 'system' | 'role';
    /** A system voice's id (voiceURI); empty: the first Chinese one. */
    systemVoice: string;
    rate: number;
    /** Tag names whose contents are not read. */
    skip: string[];
    /** 正文标签: when a reply wraps its story in one of these tags, only what is inside is read. */
    body: string[];
}
export interface Route {
    customModel?: string;
    customModelSet?: string;
    voiceChoice?: {key: string; name: string};
    id?: string;
    name: string;
    engine: Engine;
    voice: string;
    /** Empty string follows the engine connection's model. */
    model: string;
    /** Empty string follows general.defaultLanguage. */
    language?: string;
    bindings: Partial<Record<Engine, VoiceBinding>>;
    /** Fixed appearance tags added when this character appears in a picture. */
    appearance?: string;
    /** Multiple saved appearance tag presets that the user can switch between. */
    appearances?: Array<{ id: string; name: string; appearance: string; negative?: string }>;
    /** Currently active preset id inside `appearances`. */
    activeAppearance?: string;
    storyAppearance?: boolean;
    /** 固定负面: tags kept away from this character in every picture. */
    negative?: string;
    /** 参考图: what GPT draws this character from, two tavern files; changed only by setRoleRef / clearRoleRef. */
    ref?: { thumb: string; full: string };
    /** The group it is in, in the 角色 App (Settings.roleGroups). */
    group?: string;
    /** Taken out of a group by hand: it does not go in its card's group by itself. */
    loose?: boolean;
    /** The voice was picked by 自动挑音色 (cleared when it is changed by hand), with the voice's name and why. */
    autoVoice?: boolean; autoName?: string; autoReason?: string;
    /** 别名: other names the story calls this role by; their lines use this voice. */
    aliases?: string[];
    /** Per-role pronunciation dictionary group overrides ('on' forces enable, 'off' forces disable; omitted follows group global state). */
    pronunciationGroups?: Record<string, 'on' | 'off'>;
    /** The cards this role is of. None: it is everyone's. */
    cards?: string[];
    /** What its 立绘, avatar and 备注 are kept under when it was made where its name was taken (another card has someone of that name). */
    ownKey?: string;
}
export type RouteInput = Pick<Route, 'name'> & Partial<Omit<Route, 'name'>>;
export type RequestRoute = Pick<Route, 'voice'> & Partial<Omit<Route, 'voice'>>;
export interface Connection {
    model: string;
    region?: 'cn' | 'uw' | 'global';
    /** Fish Audio only: a relay address in front of api.fish.audio ('' = straight to Fish). */
    relay?: string;
    /** Fish relay only: Fish's own paths ('fish') or OpenAI's /v1/audio/speech ('openai'). */
    relayApi?: 'fish' | 'openai';
    /** 自己的接口 only: its saved sets; the one in use is also `params` (changed by the custom set methods only). */
    configs?: { active: string; presets: Array<{ id: string; name: string; params: Record<string, unknown> }> };
    /** Keys are the engine schema field keys, including dotted names. */
    params: Record<string, unknown>;
    parametersVersion?: number;
}
export type ConnectionPatch = Partial<Connection>;
export interface GeneralSettings {
    shortTags?: boolean;
    defaultLanguage: string;
    /** Voice lines in the story and voice messages in the phone chat. Off: no voice rules are sent, tagged lines show only their translation. */
    voiceEnabled: boolean;
    hideStoryWaves: boolean;
    /** 楼层工具按钮 on each reply (default on). */
    storyTools?: boolean;
    cacheEnabled: boolean;
    /** 提前生成: a new reply's lines are made in the background and kept (not played). */
    pregenerate?: boolean;
    floatingEnabled: boolean;
    waveformEnabled: boolean;
    /** Built-in wallpapers move slowly (clouds, stars, bubbles, leaves, fireflies). */
    wallpaperMotion?: boolean;
    /** 3-tier global motion intensity preference ('system' follows prefers-reduced-motion; 'light' dials down heavy blur/particles/travel). */
    motionLevel?: 'system' | 'full' | 'light';
    /** Story requests send older replies without voice tags (each line becomes its translation). */
    stripVoice?: boolean;
    /** Keep the newest voiced reply as it is, as an example of the format (off by default). */
    voiceExample?: boolean;
    /** 自动挑音色: a character met without a voice gets one picked by the text model (候选池 first). */
    autoVoice?: boolean;
    /** 台词小窗: the latest reply's lines in a pill on the tavern page, to hear one by one (off by default). */
    voiceIsland?: boolean;
    voiceMode?: 'inline' | 'separate' | 'manual';
}
export interface Injection {
    position: InjectionPosition;
    depth: number;
    role: MessageRole;
}
export interface PresetEntry {
    id: string;
    title: string;
    enabled: boolean;
    text: string;
    /** Omit to inherit the preset's insertion configuration. */
    injection?: Injection;
}
export interface Preset {
    id: string;
    name: string;
    format: string;
    injection: Injection;
    entries: PresetEntry[];
}
export type PresetInput = Omit<Preset, 'id'> & { id?: string };
export interface CompanionSettings {
    url: string;
    biliDanmaku: boolean;
    biliAutoNext: boolean;
    biliAudioOnly: boolean;
    biliChatTogether: boolean;
}
export interface CompanionHealth {
    connected: boolean;
    base: string;
    checkedAt: number;
    version: string;
    protocolVersion: number;
    node: string;
    capabilities: string[];
    modules: Array<{ id: string; name: string; version: string; capabilities: string[] }>;
    update: { version?: string; installMode?: string; gitBranch?: string; bundledAvailable?: boolean; bundledVersion?: string; bundledNewer?: boolean; canAutoUpdate?: boolean; repoUrl?: string } | null;
    error: string;
}
export interface BiliHostPlayerState {
    open: boolean;
    docked: boolean;
    minimized: boolean;
    pipOnly?: boolean;
    audioOnly: boolean;
    danmaku: boolean;
    autoNext: boolean;
    chatTogether: boolean;
    playing: boolean;
    currentTime: number;
    duration: number;
    pageIndex: number;
    queueLength?: number;
    queueIndex?: number;
    video: { bvid?: string; aid?: number; cid?: number; title?: string; author?: string; cover?: string; desc?: string; pages?: Array<{ page: number; cid: number; part: string; duration: number }>; related?: Array<Record<string, unknown>> } | null;
}
export interface PronunciationEntry {
    id: string;
    find: string;
    replace: string;
    enabled: boolean;
    caseSensitive: boolean;
    wholeWord: boolean;
    group?: string;
    note?: string;
}
export interface PronunciationGroup {
    id: string;
    name: string;
    open: boolean;
    enabled: boolean;
    roles: string[];
    languages: string[];
}
export interface PronunciationState {
    groups: PronunciationGroup[];
    entries: PronunciationEntry[];
}
export interface Settings {
    /** 系统提示词 the user changed: per block, parts by key; legacy = sentence-level changes from before 0.8.23 (not used). */
    promptRules: Record<string, {enabled?: boolean; parts?: Record<string, string>}> & {legacy?: {id: string; text: string; enabled: boolean}[]};
    version: 1;
    scope: string;
    enabled: boolean;
    theme: Theme;
    general: GeneralSettings;
    /** 候选音色池 for 自动挑音色. */
    voicePool?: VoicePoolEntry[];
    voicePoolGroups?: DrawStyleGroup[];
    /** Cross-engine unified pronunciation dictionary (Procreate-style groups with master switch and optional role/language scope). */
    pronunciation?: PronunciationState;
    selected: string;
    roleGroups: RoleGroup[];
    /** The roles from before there were groups have been sorted by card. */
    roleGroupsSorted?: boolean;
    activePreset: string;
    routes: Route[];
    connections: Record<Engine, Connection>;
    presets: Preset[];
    floating?: { side: 'left' | 'right'; y: number };
    draw: DrawSettings;
    chat: ChatSettings;
    moments: MomentsSettings;
    forum: {auto: boolean; every: number; dailyMax: number; images: boolean};
    keyNotes?: Record<string, Record<string, string>>;
    calls: CallsSettings;
    assistant: AssistantSettings;
    sounds: SoundSettings;
    music: MusicSettings;
    narration: NarrationSettings;
    vn: VnSettings;
    text: TextSettings;
    /** 向量模型 for 记忆 (key kept as KeyEngine 'embed'). */
    embed: EmbedSettings;
    sync: SyncSettings;
    companion: CompanionSettings;
}
export interface DrawParams {
    model: string; width: number; height: number; steps: number; scale: number;
    sampler: string; schedule: string; /** -1 picks a random seed. */ seed: number; cfgRescale: number; variety: boolean;
    /** V5 Full: 'medium' is its smaller model, with steps and sampler fixed. */ effort: 'high' | 'medium'; /** What the prompt starts with on V4 and newer. */ mode: 'anime' | 'furry' | 'background';
    /** Preset ids of the model (qualityPresets, ucPresets in core/novelai.js). */ quality: string; ucPreset: string; /** V3 only. */ smea: 'auto' | 'on' | 'dyn' | 'off'; decrisper: boolean; transparent?: boolean;
    /** 旧版负面: V4 only. */ legacyUc?: boolean; /** 负面强度, only with a picture of 参数网格; 1 is what is sent without it. */ uncondScale?: number;
}
export type AssistantPresetId = 'companion';
export interface AssistantPresetEntry { id: string; title: string; text: string; enabled: boolean; }
export interface AssistantPreset { id: AssistantPresetId; name: string; entries: AssistantPresetEntry[]; }
export interface AssistantSettings {
    source: 'builtin' | 'tavern';
    activePreset: AssistantPresetId;
    presets: AssistantPreset[];
    /** Saved Chat Completion preset ID; must be selected explicitly for source tavern. */
    tavernPreset: string;
    /** Per-preset overrides; absent entries inherit the tavern preset's enabled state. */
    tavernEntries: Record<string, Record<string, boolean>>;
    /** Use the last actual story request snapshot. Off by default. */
    readContext: boolean;
    stream: boolean;
    /** 智能界面: the model may add small native UI (choices, cards, tables, forms) to replies. */
    visuals: boolean;
    /** Recent messages sent verbatim while assistant memory is enabled. */
    history: number;
    memory: MemoryOptions;
}
export interface AssistantAttachment { kind: 'text' | 'image'; name: string; size: number; text?: string; data?: string; }
export interface AssistantMeta { image?: {photoId: string; prompt: string}; elapsedMs: number; requestedModel: string; reportedModel: string; provider: string; reasoning: string; reasoningMs?: number; reasoningFormat?: {prefix: string; suffix: string}; /** Not whole: cut by the model's length limit, 停止, an error, or kept only up to the limit. */ cut?: 'length' | 'stopped' | 'error' | 'limit'; }
export interface AssistantVariant { text: string; at: number; meta?: AssistantMeta; }
export interface AssistantMessage extends AssistantVariant { id: string; role: 'user' | 'assistant'; attachments?: AssistantAttachment[]; editedAt?: number; variants?: AssistantVariant[]; selected?: number; }
export interface AssistantThread { id: string; kind: 'assistant'; title: string; titleEdited?: boolean; revision?: number; memoryRevision?: number; restoredAt?: number; createdAt: number; updatedAt: number; at: number; messages: AssistantMessage[]; }
export interface AssistantThreadSummary extends Omit<AssistantThread, 'messages'> { messageCount: number; preview: string; /** With a search: the words around where it was found. */ match?: string; }
/** 画风预设: artist and fixed tags sent to NovelAI. */
export type DrawStyleParams = Pick<DrawParams, 'model' | 'steps' | 'scale' | 'sampler' | 'schedule' | 'cfgRescale' | 'variety' | 'effort' | 'mode' | 'quality' | 'ucPreset' | 'smea' | 'decrisper'>;
export interface DrawStyle { id: string; name: string; artist: string; positive: string; negative: string; params?: DrawStyleParams; cover?: {thumb: string; full: string}; /** The 画风 group it is in. */ group?: string; }
/** A group in the 角色 App; card: the tavern card whose new roles go in it. */
export interface RoleGroup { id: string; name: string; open: boolean; card?: string; }
/** A 画风 group in the drawing app: shown open (its styles under it) or closed. */
export interface DrawStyleGroup { id: string; name: string; open: boolean; }
/** 绘图预设: rules injected into the chat request so the model writes <img> tags. */
export interface DrawPreset { id: string; name: string; /** Pictures per reply, 1 to drawCountMax. */ count: number; injection: Injection; entries: PresetEntry[]; }
/** 提示词片段: words kept under a name (!macro:name!). */
export interface PromptChunk { id: string; name: string; text: string; /** Its tint in the prompt box. */ color?: string; /** The 分类 it is in. */ group?: string; }
/** 参数网格: the parameters along each axis, as written. */
export interface DrawGridEntry { param: string; text: string; choices: string[]; }
export interface DrawGrid { x: DrawGridEntry[]; y: DrawGridEntry[]; }
/** The guide lines over V5's free-position pad. */
export interface DrawPositionGrid { type: 'none' | 'thirds' | 'golden' | 'grid'; columns: number; rows: number; }
/** How 局部重绘's paint looks while painting. */
export interface DrawMaskLook { color: string; opacity: number; border: boolean; pattern: 'solid' | 'stripes' | 'dots' | 'crosshatch' | 'grid' | 'checker' | 'hearts'; }
export interface DrawSettings {
    selectionDraw?: boolean;
    /** Whether each story illustration picks a random 画风 automatically (avoiding immediate repeats). */
    randomStyle?: boolean;
    compatGallery?: boolean;
    storyNaiRef?: boolean;
    storyPaidSource?: string;
    /** 提示词片段, and their 分类 (groups as 画风 has them). */
    chunks: PromptChunk[]; chunkGroups: DrawStyleGroup[];
    /** 边画边看 in the drawing app. */
    stream: boolean;
    /** Each picture drawn in the drawing app is downloaded. */
    autoDownload: boolean;
    /** 锁定设置: what 读图 and 用它的设置 leave as it is (LOCKS in core/draw.js). */
    locks: string[];
    grid: DrawGrid; positionGrid: DrawPositionGrid; maskLook: DrawMaskLook;
    connections: Record<'nai' | 'gpt', {active: string; presets: ImageConnection[]}>;
    /** Inject the drawing preset into chat requests. */
    enabled: boolean;
    /** Draw new replies' pictures automatically when free. */
    auto: boolean;
    /** Keep requests inside the free tier (<=28 steps, <=1024x1024). */
    guard: boolean;
    /** Pictures in the chat start folded. */
    fold: boolean;
    /** 'separate': plan pictures in a request of their own after the reply; 'inline': the reply writes them. */
    mode: 'separate' | 'inline' | 'manual';
    /** Leave picture blocks out of the messages sent to the model. */
    strip: boolean;
    queue: DrawQueueSettings;
    params: DrawParams;
    styles: DrawStyle[]; styleGroups: DrawStyleGroup[]; activeStyle: string;
    presets: DrawPreset[]; activePreset: string;
    /** A NovelAI relay ('' = NovelAI itself); assumeOpus counts small pictures as free when the relay gives no subscription. */
    relay: { url: string; assumeOpus: boolean };
    /** Vibe Transfer for every picture (V4/V4.5): what is in use and the groups; the vibes are in the local library. */
    vibe: VibeSettings;
    /** The engine pictures are drawn with. */
    engine: DrawEngine;
    gpt: GptImageSettings;
    comfy: ComfySettings;
}
/** Saved drawing endpoint; its secret is kept in the key store, outside settings. */
export interface ImageConnection { id: string; name: string; url: string; model?: string; assumeOpus?: boolean; }
export interface ImageConnectionInfo extends ImageConnection { current: boolean; configured: boolean; tail: string; }
/** url: '' for OpenAI, else a relay ending at /v1. ask: confirm every (paid) picture; off also lets new replies draw. style: its own 画风 ('' = NovelAI's). */
export interface GptImageSettings { url: string; model: string; quality: 'auto' | 'low' | 'medium' | 'high'; orientation: 'portrait' | 'landscape' | 'square'; ask: boolean; style: string; }
/** Reached through the tavern's ComfyUI proxy. workflow: API-format JSON with "%prompt%" and the other placeholders ('' = the default one). */
export interface ComfyWorkflow { id: string; name: string; workflow: string; sourceWorkflow?: string; disabledLoras: string[]; loader: 'checkpoint' | 'unet' | 'gguf'; clip: string; clipType: string; denoise: number; disabledNodes?: string[]; output?: string; model: string; vae: string; sampler: string; scheduler: string; steps: number; scale: number; width: number; height: number; clipSkip: number; }
/** The ComfyUI scheme in use as the drawing app shows it. auto: where a new LoRA goes ('' when the user chooses among sources);
 *  controls: the parameters its workflow takes; missing: what stops a picture; restorable: its imported workflow can be put back. */
export interface ComfyLoraInfo { error?: string; nodes: Array<{id: string; name: string; strength_model: number; strength_clip?: number; modelOnly: boolean; manager?: boolean; active?: boolean; reason?: string}>; sources: Array<{id: string; name: string; modelOnly: boolean}>;
    disabled: string[]; auto: string; builtIn: boolean; restorable: boolean; controls: string[]; fills: string[]; modelKind: '' | 'checkpoint' | 'unet' | 'gguf'; missing: string; }
export interface ComfyNodeField { key: string; label: string; kind: 'text' | 'number' | 'bool' | 'combo' | 'link' | 'other'; value?: unknown; role?: string; follow?: string; absent?: boolean; options?: unknown[]; upload?: boolean; long?: boolean; min?: number; max?: number; step?: number | string; from?: {id: string; title: string}; }
export interface ComfyNode { id: string; type: string; title: string; fills: string[]; off: boolean; canOff: boolean; isOutput: boolean; output: boolean; unknown: boolean; fields: ComfyNodeField[]; }
export interface ComfySettings extends Omit<ComfyWorkflow, 'id' | 'name'> { url: string; loraTransport: 'tavern' | 'direct'; style: string; activeWorkflow: string; workflows: ComfyWorkflow[]; }
export interface VibeGroup { id: string; name: string; items: Array<{ vibe: string; strength: number; /** false: switched off, not used. */ enabled?: boolean }>; }
export interface VibeSettings { enabled: boolean; use: { kind: '' | 'group' | 'vibe'; id: string }; groups: VibeGroup[]; /** Strengths adding up to more than 1 are scaled down. */ normalize: boolean; }
/** One saved vibe as the phone sees it: never the image or the encodings. keys: models it is encoded for (v4-5full …); ready: those needing no encoding at its 提取信息量 now; ies: the values each is encoded at. */
export interface VibeSummary { id: string; name: string; thumb: string; strength: number; ie: number; image: boolean; keys: string[]; ready?: string[]; ies?: Record<string, number[]>; }
/** The vibes a picture would use: encode = how many need encoding first (2 Anlas each), over = left out by the free-tier guard. */
export interface VibePlan { on: boolean; model: boolean; used: Array<{ id: string; name: string; strength: number; encode: boolean }>; skipped: Array<{ name: string; why: 'missing' | 'model' | 'no-encoding' }>; over: number; encode: number; extra: number; }
export interface DrawSettingsPatch { storyNaiRef?: boolean; selectionDraw?: boolean; randomStyle?: boolean; compatGallery?: boolean; storyPaidSource?: string; mode?: 'separate' | 'inline' | 'manual'; strip?: boolean; chunks?: PromptChunk[]; stream?: boolean; autoDownload?: boolean; locks?: string[]; grid?: DrawGrid; positionGrid?: Partial<DrawPositionGrid>; maskLook?: Partial<DrawMaskLook>; enabled?: boolean; auto?: boolean; guard?: boolean; fold?: boolean; queue?: Partial<DrawQueueSettings>; params?: Partial<DrawParams>; activeStyle?: string; activePreset?: string; relay?: Partial<{ url: string; assumeOpus: boolean }>; vibe?: Partial<VibeSettings>; engine?: DrawEngine; gpt?: Partial<GptImageSettings>; comfy?: Partial<ComfySettings>; }
/** gap: seconds between two NovelAI requests (0-60). retries: how often an "account busy" (429) is retried (0-10). */
export interface DrawQueueSettings { gap: number; retries: number; cloud: CloudQueueSettings; }
/** Shared queue service (cloud-queue/worker.js) that everyone using one NovelAI account joins with the same room code. */
/** kind 'room': our own service (cloud-queue/), joined with a room code. kind 'keyhash': a service that groups people by the
 *  SHA-256 of their NovelAI key (the 智绘姬 / st-chatu8 queue protocol); no room code, only the hash is sent. */
export interface CloudQueueSettings { enabled: boolean; kind: 'room' | 'keyhash'; url: string; room: string; }
/** A NovelAI job: waiting in line, keeping the gap (spacing), waiting after a 429 (busy), or running. */
export interface DrawJob { key: string; label: string; state: 'waiting' | 'spacing' | 'remote' | 'busy' | 'running'; attempt: number; until: number; position: number;
    /** While waiting in the cloud queue: people ahead, who is drawing, and the shared cooldown in ms. */
    cloud: { position: number; holder: string; cooldown: number } | null; }
/** unlimited: an active Opus subscription (free small images). usage: the V5 allowance, when NovelAI reports it. */
export interface NovelAISubscription { tier: number; active: boolean; /** Subscription end as Unix milliseconds. */ expiresAt?: number; unlimited: boolean; usage: { percent: number; negative: boolean; /** Bought on top, in percent. */ purchased?: number; /** Over 100%: it does not come back meanwhile. */ over?: boolean; /** Seconds until one percent more. */ nextPercentIn?: number } | null; anlas: number; checkedAt: number; }
export interface DrawQuote { params: DrawParams; clamped: boolean; /** null when the subscription is unknown. */ free: boolean | null; guard: boolean; v5: boolean; usage: NovelAISubscription['usage'];
    /** The vibes this picture would use; vibeAnlas: what encoding them and vibes past four add (2 each). */
    vibes: VibePlan; vibeAnlas: number; /** 角色参考: Anlas they add; base: a base picture is used. */ referenceAnlas?: number; base?: boolean;
    /** GPT / ComfyUI only: which engine; paid: GPT (every picture costs money). */
    engine?: DrawEngine; paid?: boolean; }
export interface DrawCharacter { prompt: string; negative?: string; /** 0-24 on a 5x5 grid, -1 lets the model decide. */ position: number; /** V5: anywhere in the picture, 0-1 (other models take the nearest grid cell). */ center?: { x: number; y: number }; /** false: left out of this picture. */ enabled?: boolean; }
export interface DrawInput { prompt: string; negative?: string; characters?: DrawCharacter[]; params?: Partial<DrawParams>; allowPaid?: boolean; name?: string; /** Queue key; the same key joins the waiting job. */ key?: string; label?: string; /** Optional style preset name recorded in album photo metadata. */ styleName?: string;
    /** GPT: the 角色参考图 of the people in it (pictureInputs), by the characters' order; null for one with none. */
    roleRefs?: Array<{ name: string; path: string } | null>;
    /** NovelAI: 图生图 (no mask) or 局部重绘 (mask: white where it is drawn again); the picture is drawn at the base's size. */
    base?: { image: string; width: number; height: number; strength: number; noise?: number; mask?: string; /** 局部重绘: put the untouched parts back as they were. */ overlay?: boolean; /** 增强. */ enhance?: boolean; /** 增强 at 最大 (V5): the picture as it is, doubled by NovelAI. */ upscaled?: boolean } | null;
    /** 边画边看 when it is switched on: the steps and the picture on its way come as 'draw' events. */
    preview?: boolean;
    /** Preview before keeping: returns the blob and an empty photoId, without writing to the album. */
    temporary?: boolean;
    /** NovelAI 角色参考 / 精准参考 (fitted pictures). */
    refs?: Array<{ image: string; kind: 'character' | 'style' | 'both' | 'outfit'; strength: number; fidelity?: number; sameOutfit?: boolean }>; }
/** seed is -1 for GPT (it takes none); params are what the engine used (GPT has no steps). */
export interface DrawResult { blob: Blob; info: Array<[string, string | number]>; photoId: string; seed: number; params: DrawParams; prompt: string; engine: DrawEngine; styleName?: string; actual?: Pick<DrawInput, 'prompt' | 'negative' | 'characters'>; }
export interface SettingsSnapshot { state: Settings; revision: number; }

/** 聊天预设: how phone contacts reply, how much they see, and how a chat is brought into the story. */
export interface ChatPreset {
    id: string; name: string;
    storyMode?: 'tavern' | 'exact' | 'recent' | 'off';
    storyEntries?: Record<string, Record<string, boolean>>;
    /** Recent story messages the reply prompt includes (0-100). */ context: number;
    /** Recent chat messages the reply prompt includes (2-500). */ history: number;
    /** Characters of one story message, of all of them, of 世界书 a phone request takes (0: no limit of the phone's own). */
    storyEach?: number; storyTotal?: number; loreMax?: number;
    /** Template for 带进剧情; must contain {{聊天记录}}. */ bring: string;
    /** Where the brought chat is injected into the next story request. */ injection: Injection;
    /** Most posts one 朋友圈 refresh makes (1-5). */ posts: number;
    /** 记忆 of the phone chats (core/memory.js). */ memory: MemoryOptions;
    /** use: where the rule is used. */
    entries: Array<{ id: string; title: string; enabled: boolean; text: string; use: Array<'dm' | 'group' | 'moments'> }>;
}
/** A contact added by hand; story roles come from the 角色 App. */
export interface Contact { id: string; name: string; persona: string; }
/** Voice messages show only the voice bar until 转文字 (or `auto`); then the translation, the original line, or both. */
export interface VoiceTextOptions { mode: 'translation' | 'original' | 'both'; auto: boolean; }
/** 朋友圈 preset: rules for posts and reactions, how much story the model reads, and posts per refresh. */
/** 朋友圈 options; its rules are the chat preset's rules used in 朋友圈. */
/** 来电: characters call by themselves every `every` story replies, at most `dailyMax` a day; `ring` seconds before a missed call. */
/** 文字模型: who writes the phone's text. 'tavern' = the tavern's connected model; 'custom' = an OpenAI-compatible API (key kept as KeyEngine 'llm'). */
export interface SyncSettings { enabled: boolean; bookshelfFiles?: boolean; phoneAppearance?: boolean; keyVault?: boolean; hintDismissed?: boolean; }
export interface KeyVaultRemoteMeta { updatedAt: number; device: string; deviceName: string; engines: KeyEngine[]; count: number; salt: string; rounds: number; }
export interface KeyVaultStatus { busy: boolean; unlocked: boolean; hasRemote: boolean; needsUnlock: boolean; passwordChanged: boolean; pendingPush: boolean; error: string; syncedAt: number; remote: KeyVaultRemoteMeta | null; cryptoAvailable: boolean; }
export interface SyncStatus { enabled: boolean; bookshelfFiles: boolean; phoneAppearance: boolean; keyVault: boolean; hintDismissed: boolean; available: boolean; parts: Record<string, string>; busy: boolean; pending: boolean; error: string; lastAt: number; memoryAt: number;
    remote: { savedAt: number; deviceName: string; device: string } | null; lastResult?: { pulled: string[]; pushed: string[]; merged: string[] }; vault: KeyVaultStatus; }
export interface TextPreset { id: string; name: string; url: string; model: string; temperature: number; maxTokens: number; /** 关掉思考 sends enable_thinking: false and thinking: disabled */ thinking?: 'auto' | 'off'; stream?: boolean; /** Route direct OpenAI-compatible requests through SillyTavern's /proxy/ endpoint. */ proxy?: boolean; /** Route requests through a saved SillyTavern Connection Manager profile id. */ profile?: string; }
export interface TextSettings { source: 'tavern' | 'custom'; active: string; presets: TextPreset[]; }
/** 向量模型: an OpenAI-compatible Embeddings API; off = 记忆 searches locally. */
export interface EmbedLimits { maxTokens?: number; maxBatch?: number; totalTokens?: number; dimensions?: number; inputFormat?: 'string' | 'array'; protocol?: 'ollama'; }
export interface EmbedPreset { id: string; name: string; url: string; model: string; limits?: EmbedLimits; }
export interface EmbedSettings { enabled: boolean; active: string; presets: EmbedPreset[]; url: string; model: string; limits?: EmbedLimits; }
/** 记忆: batch = messages per 聊天摘要, stage = 摘要 per 阶段总结, epic = nodes per higher merge, recall = old pieces brought back, story = also into the story. */
export interface MemoryOptions { enabled: boolean; batch: number; stage: number; epic: number; recall: number; story: boolean; /** extension prompt keys read as 更早的剧情 */ storyKeys: string[]; }
/** A summary: level 0 聊天摘要, 1 阶段总结, 2+ 长期总览; coveredBy: the higher one it was merged into ('' = sent to the model). */
export interface MemoryNode { id: string; level: number; text: string; from: number; to: number; count: number; covers: string[]; coveredBy: string; at: number; edited?: boolean; }
export interface MemoryBook { id: string; kind: 'memory'; threadId: string; name: string; at: number; through: string; throughAt: number; nodes: MemoryNode[]; }
export interface MemoryStatus { busy: boolean; error?: string; vectorError?: string; at?: number;
    used?: { at: number; nodes: number; vector: boolean; recalled: Array<{ from: number; to: number; score: number; text: string }> }; }
/** A change to the text settings: whole presets, or name/url/model/temperature/maxTokens of the preset in use. */
export type TextPatch = Partial<TextSettings> & Partial<Omit<TextPreset, 'id'>>;
export interface SpokenLine { role: string; text: string; emotion?: string; translation?: string; }
/** A call as the phone draws it. `since`/`answeredAt` are ms timestamps; `ended` is set once it is over. */
export interface CallState { id: number; name: string; dir: 'in' | 'out'; state: 'ringing' | 'talking' | 'ended'; since: number; answeredAt: number; lines: CallLine[]; thinking: boolean; speaking: boolean; voiced: boolean; error: string; auto: boolean;
    ended: { state: 'answered' | 'missed' | 'declined' | 'cancelled'; by: string; duration: number } | null; }
export interface CallsSettings { effect: boolean; auto: boolean; every: number; dailyMax: number; ring: number; }
/** 音效: volumes 0..1; vary: each playing a little different; generate: missing sounds made by ElevenLabs, at most `versions` of a name. */
export interface SoundSettings { enabled: boolean; ambienceVolume: number; sfxVolume: number; vary: boolean; generate: boolean; versions: number; /** 自带音效包 in use */ pack: boolean; /** shipped sounds taken out */ packHidden: string[]; /** 「ElevenLabs 做一个声音」 as last used (0.9.37) */ make: { model: 'v3' | 'v2'; loop: boolean; seconds: number; influence: number; rewrite: boolean; count: number; format: 'mp3' | 'mp3hq' | 'wav' }; }
/** A sound in the library (no audio): an ambience is a 底子 (bed, loops) or a 点缀 (dot, now and then). */
export interface SoundRow { id: string; name: string; type: 'sfx' | 'ambience'; layer: '' | 'bed' | 'dot'; strength: '' | '轻' | '重'; source: 'mine' | 'eleven' | 'pack'; describe: string; seconds: number; mime: string; size: number; at: number; /** the shipped pack: original title and author */ credit?: string; }
/** A name the story asked for that the library has none of. */
export interface MissingSound { type: 'sfx' | 'ambience'; name: string; describe: string; count: number; at: number; }
export interface MomentsSettings { auto: boolean; every: number; dailyMax: number; images: boolean; replyToMe: boolean; toStory?: boolean; }
/** The user in the chat app. name '' shows the tavern's persona name. */
export interface ChatProfile { name: string; status: 'online' | 'qme' | 'busy' | 'away' | 'hidden'; statusText: string; signature: string; bubble: 'default' | 'candy' | 'mint' | 'night' | 'ink'; frame: 'none' | 'star' | 'cat' | 'flower' | 'halo'; background: 'none' | 'clouds' | 'stars' | 'grid' | 'sakura'; backgroundPhoto: string; }
/** 论坛: a post by a character, a stranger (any screen name) or the user ('me'); heat is how many have looked. */
export interface ForumReply { id: string; from: string; to?: string; text: string; at: number; }
export interface ForumPost { id: string; kind: 'forum'; author: string; title: string; text: string; at: number; source: 'auto' | 'me'; autoBatch?: string; likes: number; liked: boolean; heat: number; replies: ForumReply[]; photoId?: string; imageTags?: string; imageVersions?: string[]; imageState?: 'waiting' | 'done' | 'failed'; imageNote?: string; imageRemoved?: boolean; }
/** 查手机: a character's phone as the model made it up. */
export interface PeekSnapshot { id: string; kind: 'peek'; name: string; at: number; chats: Array<{ with: string; lines: Array<{ from: string; text: string }> }>; searches: string[]; notes: Array<{ title: string; text: string }>; photos: PeekPicture[]; cart: Array<{ name: string; price: number; note: string }>; calls?: Array<{ with: string; dir: 'in' | 'out' | 'missed'; long: string }>; events?: Array<{ when: string; what: string }>; songs?: Array<{ title: string; artist: string }>; wallpaper?: PeekPicture; }
export interface PeekPicture { text: string; tags: string; photoId?: string; imageVersions?: string[]; state?: 'waiting' | 'done' | 'failed'; note?: string; }
export interface MomentComment { id: string; from: string; to?: string; text: string; at: number; }
export interface MomentVisibility { mode: 'all' | 'private' | 'only' | 'except'; names?: string[]; }
/** author and comment names are 'me' for the user. */
export interface MomentPost { id: string; author: string; text: string; at: number; source: 'manual' | 'auto' | 'me' | 'chat'; photoId?: string; imageTags?: string; imageCaption?: string; imageVersions?: string[]; imageState?: 'waiting' | 'done' | 'failed'; imageNote?: string; visibility?: MomentVisibility; likes: string[]; comments: MomentComment[]; }
/** 表情包: a picture on the web by name (the name is what the model writes). */
export interface Sticker { name: string; url: string; }
export interface WebPageShare {
    url: string; title: string; site: string; author?: string; duration?: string; timepoint?: string;
    summary?: string; text?: string; selection?: string; captions?: string; note?: string;
    coverUrl?: string; coverId?: string; screenshotId?: string;
    mediaKind?: 'video' | 'article' | 'page'; source?: 'user' | 'search';
}
export interface WebSearchSettings {
    mode: 'off' | 'demand' | 'auto';
    provider: 'auto' | 'tavily' | 'serper' | 'zai' | 'brave';
    judgeMode?: 'inline' | 'preset';
    judgePresetId?: string;
    disabledThreads: string[];
}
export interface WebSearchTrace {
    state: 'done' | 'partial' | 'empty' | 'limited' | 'failed' | 'cancelled';
    queries: string[];
    pages: Array<{ url: string; title: string; site: string; status: 'read' | 'listed' | 'failed' }>;
    readCount: number;
    error?: string;
}
export interface ParsedWebDocument {
    url: string; title: string; site: string; author: string; summary: string; cover: string; icon: string;
    media: { kind: 'bilibili' | 'youtube'; videoId: string; embedUrl: string; siteName: string } | null;
    mediaKind: 'video' | 'article'; captions?: string;
    blocks: Array<{ type: string; text?: string; src?: string; alt?: string; runs?: Array<{ text: string; href: string }> }>;
    plainText: string;
}
export interface WebSearchResponse {
    query: string; source: string;
    results: Array<WebPageShare & { index: number }>;
}
export interface ChatSettings { /** 表情包 */ stickers?: Sticker[]; presets: ChatPreset[]; activePreset: string; contacts: Contact[]; voiceText: VoiceTextOptions; profile: ChatProfile; /** 特别关心 */ starred: string[];
    /** Avatar choices by name ('me' = the user); names not listed use the tavern's avatar, else built-in universal default or first letter. */
    avatars: Record<string, AvatarChoice>;
    /** Auto-assign sticky non-repeating built-in universal avatars for groups/contacts/strangers without explicit photos (default true). */
    defaultAvatars?: boolean;
    /** Whether phone unfriending / blocking / friend-request outcomes are injected into the story prompt (default true). */
    syncFriends?: boolean;
    /** One wallet for the whole phone. */
    wallet: Wallet;
    /** 逐条显示回复: an open chat shows a reply's messages one by one, after a typing bubble as long as each message. */
    pace: boolean;
    /** 跨 App 共同生活记忆联动（默认开启，严格按知情范围与分区隔离）。 */
    withLifeMemory?: boolean;
    /** 角色联网搜索设置 */
    webSearch?: WebSearchSettings; }
/** 零钱 and its 明细 (newest first), decorations bought ('bubble:aurora'), the user's own shop gifts, gifts taken from characters. */
export interface Wallet { balance: number; ledger: Array<{ id: string; at: number; amount: number; kind: string; note: string; who: string }>; owned: string[]; gifts: ShopGift[]; received: Array<{ id: string; at: number; from: string; name: string; emoji: string; note: string }>; }
export interface ShopGift { id: string; name: string; emoji: string; price: number; note: string; /** true for a gift the user added */ own?: boolean; }
export type AvatarChoice = { kind: 'photo'; photoId: string } | { kind: 'builtin'; avatarId: string } | { kind: 'text' };
export interface ChatContact { name: string; source: 'role' | 'manual'; id?: string; voice: boolean; engine: Engine | 'none'; language: string; persona: string; }
export type ChatKind = 'text' | 'voice' | 'photo' | 'sticker' | 'system' | 'redpacket' | 'transfer' | 'location' | 'pat' | 'dice' | 'notice' | 'recall' | 'call' | 'gift' | 'song' | 'file' | 'forward' | 'game' | 'post' | 'outfit' | 'web' | 'book' | 'letter';
/** 自定义气泡 (0.9.33): two CSS texts written against .bubble; worn as profile.bubble 'custom:<id>'. */
export interface BubbleSet { id: string; name: string; me: string; them: string; at: number; }
/** 合并转发: one line of a forwarded record. */
export interface ForwardItem { from: string; text: string; }
export interface CallLine { heard?: 'pending' | 'generating' | 'playing' | 'played'; from: 'me' | string; text: string; translation: string; emotion: string; }
/** notice: `text` says what `from` did, with {对方} standing for `target`. recall: a withdrawn message (no content). */
export type ChatGame =
    | {type: 'vote'; question: string; options: string[]; votes: Array<{from: string; option: number; why: string}>; open: boolean}
    | {type: 'truth'; pool: string[]; target: string; choice: '' | '真心话' | '大冒险'}
    | {type: 'chain'; mode: 'idiom' | 'story'; entries: Array<{from: string; text: string}>; open: boolean; loser: string}
    | {type: 'ttt' | 'gomoku'; them: string; first: string; moves: Array<{by: string; at: number}>; resigned: string; turn: string; winner: string; line: number[]; open: boolean};
export interface ChatMessage {
    recording?: {id: string; duration: number};
    voiceDuration?: number;
    updatedAt?: number; url?: string; name?: string; size?: number; fileText?: string; suffix?: string; said?: string;
    song?: {title: string; artist: string; draft?: string};
    game?: ChatGame;
    post?: {id: string; title: string; author: string; text: string; note?: string};
    outfit?: {name: string; text: string; owner: string; photoId?: string; note?: string};
    page?: WebPageShare;
    searchTrace?: WebSearchTrace;
    book?: {id: string; title: string; subtitle: string; theme: string; spreads: number; coverId: string; text: string};
    letter?: {text: string; arriveAt: number; opened: boolean; answered: boolean};
    reactions?: Array<{from: string; emoji: string}>; readingPage?: string; story?: string; storyVer?: string;
 id: string; from: 'me' | string; kind: ChatKind; text: string; /** kind 'forward' (合并转发) */ title?: string; items?: ForwardItem[]; translation?: string; emotion?: string; photoId?: string; amount?: string; /** kind 'gift': what it is (price 0 when a character sends it) */ gift?: { name: string; emoji: string; price: number }; state?: 'sent' | 'opened' | 'accepted' | 'returned' | 'answered' | 'missed' | 'declined' | 'cancelled'; openedBy?: string; detail?: string; target?: string; quote?: { from: string; text: string }; at: number;
    imageTags?: string; imageVersions?: string[]; imageState?: 'waiting' | 'done' | 'failed'; imageNote?: string;
    /** call: who called (from), how it ended, how long it lasted, what was said and a missed call's voice message. */
    dir?: 'in' | 'out'; duration?: number; lines?: CallLine[]; voicemail?: Omit<CallLine, 'from'>[]; }
/** pinned: 置顶. muted: 免打扰 (its unread messages do not count toward the badge). */
/** 删好友 on a private chat: by 'me' the user deleted the contact (their messages wait as requests); by 'them' the contact deleted the user. */
/** A music source the user added: search and link addresses ({{query}}, {{id}}) and where the answers keep each field. */
export interface MusicSource { id: string; name: string; enabled: boolean; /** 'go-music': the user's go-music-api (base, platforms); the address fields stay empty. */ kind?: 'go-music'; base?: string; platforms?: string[]; search: string; url: string; lyric: string; listPath: string; idPath: string; titlePath: string; artistPath: string; urlPath: string; lyricPath: string; direct: boolean; albumSearch: string; albumListPath: string; albumSongs: string; albumSongsPath: string; artistSearch: string; artistListPath: string; artistSongs: string; artistSongsPath: string; playlistSearch: string; playlistListPath: string; playlistSongs: string; playlistSongsPath: string; }
/** 音乐: bgm 'off' | 'tap' | 'auto' (the story picks songs with <bgm>), its rule, the volume, turning down for voice lines, songs shared in chats, how lists go on, whether some of the 歌单 goes with the rule as a taste. */
export interface MusicSettings { writing: Omit<SongForm, 'about' | 'who' | 'instrumental'>; sing: {engine: string; lyriaModel: string; lyriaUrl: string; replicateModel: string; comfyOn: boolean; comfyOwn: boolean; comfyWorkflow: string; comfyName: string; comfyMap: {lyrics: string; style: string}}; bgm: 'off' | 'tap' | 'auto'; rule: string; volume: number; duck: boolean; share: boolean; mode: 'order' | 'shuffle' | 'one'; taste: boolean; sources: MusicSource[]; }
/** A 歌单 song: a file on this device, or a song of a source (its link is fetched when it plays). */
export interface SongForm { about?: string; who?: string; story?: boolean; instrumental?: boolean; language?: string; genre?: string; wording?: string; voice?: string; length?: 'short' | 'mid' | 'long'; }
export interface SongDraft { id: string; kind: 'draft'; at: number; updatedAt: number; title: string; style: string; lyrics: string; instrumental: boolean; language: string; who: string; about: string; seconds: number; songs: string[]; state?: 'singing'; note?: string; job?: {engine: string; model: string; task: string; at: number}; }
export interface SongWorkflowInfo { lyrics: string; style: string; output: string; seconds: number; seeds: number; fields: {at: string; title: string; text: string}[]; }
export interface SingOption { id: string; name: string; ready: boolean; model: string; price: {free: boolean; text: string}; /** Whether the length asked for (SongDraft.seconds) reaches the service. */ timed: boolean; }
export interface MusicSong { id: string; kind: 'song'; at: number; title: string; artist: string; origin: 'file' | 'source'; source?: string; songId?: string; lyric?: string; size?: number; mime?: string; file?: string; }
export interface MusicFound { source: string; sourceName: string; id: string; title: string; artist: string; /** Go Music: the platform it was found on */ platform?: string; }
/** An album or an artist a search found (an album's artist; how many songs, when the source says). */
export interface MusicGroup { source: string; sourceName: string; kind: 'album' | 'artist' | 'playlist'; id: string; name: string; artist: string; count: number; }
/** 正文点的歌: a song the story picked (where it was found, once it was). */
export interface MusicHeard { id: string; kind: 'heard'; at: number; title: string; artist: string; source?: string; songId?: string; }
/** A 歌单 the user made: its songs (ids of 全部's songs), the newest on top. */
export interface MusicPlaylist { id: string; kind: 'playlist'; at: number; name: string; songs: string[]; }
/** What plays now (the tavern page's player). */
export interface MusicStatus { phase: 'idle' | 'loading' | 'playing' | 'paused' | 'error'; message: string; track: { title: string; artist: string; from: string; origin: string; id: string; source: string; songId: string } | null; position: number; duration: number; volume: number; queue: number; index: number; mode: 'order' | 'shuffle' | 'one'; from: string; lyric: string; lyricIndex: number; lyrics: { at: number; text: string }[]; }
export type MusicTrack = Partial<MusicSong> & { title: string; artist?: string; from?: string };
export interface WardrobeItem { shared?: boolean; collections?: string[]; cut?: string; age?: string; id: string; kind: 'wardrobe-item'; owner: string; name: string; category: string; description: string; photoId?: string; photoIds?: string[]; naiTags?: string; recognized: boolean; at: number; updatedAt: number; }
export interface WardrobeSet { id: string; kind: 'wardrobe-set'; photoId?: string; photoIds?: string[]; tags?: string; recordedAt?: number; owner: string; name: string; description: string; items: string[]; at: number; updatedAt: number; }
export interface WardrobePiece { name: string; category: string; description: string; tags?: string; itemId?: string; }
export interface WardrobePackPreview { added: number; duplicate: number; conflicts: number; names: string[]; revision: string; }
export interface WardrobeWear { id: string; kind: 'wardrobe-wear'; owner: string; text: string; from: 'phone' | 'story'; pending: boolean; at: number; items?: string[]; setId?: string; tags?: string; pieces?: WardrobePiece[]; layering?: string; }
/** 小剧场 (core/generator.js): a script's line (旁白 lines are narration) or a card's HTML. */
export interface TheaterLine { role: string; text: string; translation: string; emotion: string; narration?: boolean; }
export interface Theater { id: string; kind: 'theater'; form: 'script' | 'card' | 'custom'; title: string; lines?: TheaterLine[]; html?: string; body?: string; source: 'story' | 'card'; wish: string; at: number; space?: string; save?: string; }
export interface GeneratorDirection { title: string; text: string; }
export interface ChatFriendState { by: 'me' | 'them'; at: number; requests: { text: string; at: number }[]; /** when the user last turned down a 好友申请 */ refused?: number; reason?: string; }
export interface ChatThread {
    space?: string; save?: string; story?: boolean; openedAt?: number; label?: string; windowOf?: string; watch?: boolean; left?: boolean; crowd?: boolean; scene?: string;
    notice?: {text: string; by: string; at: number}; nicks?: Record<string, string>;
    post?: Array<{id: string; from: string; text: string; sentAt: number; arriveAt: number}>;
 id: string; type: 'dm' | 'group'; name: string; members: string[]; silenced?: Record<string, number>; unread: number; pinned: boolean; muted: boolean; createdAt: number; updatedAt: number; messages: ChatMessage[]; friend?: ChatFriendState; /** 黑名单: what they sent meanwhile (held, never in the chat) and their 好友申请; refused: when the user last turned one down. The list carries count instead of held. */ blocked?: {at: number; held?: {kind: string; text: string; at: number}[]; count?: number; requests: {text: string; at: number}[]; refused?: number; reason?: string}; /** 重新回复的版本 of the last round: what the user's message it answers is, each version's messages, which one shows. */ alts?: {after: string; versions: ChatMessage[][]; shown: number}; }
/** streak: 聊天火花, days in a row both sides wrote. */
export interface ChatThreadSummary extends Omit<ChatThread, 'messages' | 'alts'> { count: number; last: ChatMessage | null; streak: number; }
export interface ChatThreadWindowOptions { limit?: number; beforeId?: string; afterId?: string; aroundId?: string; fromId?: string; startId?: string; fallbackStart?: number; }
export interface ChatThreadWindow extends ChatThread {
    totalMessages: number; windowStart: number; windowEnd: number;
    hasOlder: boolean; olderCount: number; hasNewer: boolean; newerCount: number;
    lastMessageId: string | null; lastContactAt?: number; unreadAnchorId?: string | null;
    lastRoundAfter?: string; openBoards?: ChatMessage[]; partial: boolean;
}
export type ChatMessageInput = Omit<ChatMessage, 'id' | 'at'>;
export interface PromptPlanEntry {
    key: string;
    text: string;
    /** SillyTavern's insertion-position number. */
    position: 0 | 1 | 2;
    depth: number;
    /** SillyTavern's role number: system 0, user 1, assistant 2. */
    role: 0 | 1 | 2;
}

export interface DialogueLine {
    role: string;
    emotion: string;
    /** Complete original-language text, including supported speech tags. */
    text: string;
    translation: string;
    start?: number;
    end?: number;
    uiIndex?: number;
}
export interface ParsedDialogueLine extends DialogueLine { start: number; end: number; }
export interface ParsedDialogue { format: string | undefined; lines: ParsedDialogueLine[]; }
export type PlaybackPhase = 'idle' | 'waiting' | 'generating' | 'playing' | 'paused' | 'error';
export type LineState = 'ungenerated' | 'ready' | 'played';
export interface PlaybackSnapshot {
    phase: PlaybackPhase;
    message: string;
    index: number;
    total: number;
    engine: Engine | '';
    speaker: string;
    line: DialogueLine | null;
    source: 'dialogue' | 'favorite';
    requestKey: string | null;
    volume: number;
}
export interface ReadyAudio {
    key: string;
    line: DialogueLine;
    route: Route;
    bytes: number;
    fromCache: boolean;
}
export interface RequestPreview {
    engine: Engine;
    url: string;
    body: Record<string, unknown>;
    format: string;
    sampleRate: number;
    channels: number;
}

export type ParameterType = 'number' | 'select' | 'boolean' | 'text' | 'lines' | 'textarea' | 'rows' | 'file';
export type ParameterOption = [value: string | number, label: string | number];
export interface ParameterField {
    key: string;
    label: string;
    type: ParameterType;
    value: unknown;
    help: string;
    min?: number;
    max?: number;
    step?: number;
    optional?: boolean;
    options?: ParameterOption[];
    columns?: ParameterField[];
    /** Empty means available; otherwise contains the reason this field is disabled. */
    unavailable?: string;
}
export interface EngineSchema {
    engine: Engine;
    model: string;
    models: Array<{ id: string; supported: boolean; reason: string }>;
    source: string;
    sourceDate: string;
    groups: Array<{ id: string; title: string; fields: ParameterField[] }>;
    connection: Connection;
    tags: string[];
    /** How this model reads emotion and tags, for the engine card. */
    tagNote: string;
    /** Fish S1 tone and sound tags (empty for other models). */
    sounds: string[];
}
/** What is left on a custom TTS account when the preset declares a balance endpoint. */
export type CustomBalance =
    | { engine: 'custom'; setId?: string; kind: 'balance'; value: number; prefix: string; unit: string; decimals: number; pending: boolean | null; free: boolean | null; tier: string; status: string }
    | { engine: 'custom'; setId?: string; kind: 'quota'; used: number; limit: number; left: number; prefix: string; unit: string; decimals: number; resetAt: number | null; tier: string; status: string }
    | { engine: 'custom'; setId?: string; kind: 'usage'; used: number; prefix: string; unit: string; decimals: number; period: string; tier: string; status: string }
    | { engine: 'custom'; setId?: string; kind: 'unsupported'; note: string };
/** What is left on a voice account. ElevenLabs: credits of the current period. Fish: API balance in US dollars. Custom: declarative balance. */
export type VoiceBalance =
    | { engine: 'eleven'; kind: 'characters'; used: number; limit: number; left: number; resetAt: number | null; tier: string; status: string }
    | { engine: 'fish'; kind: 'credit'; credit: number; free: boolean }
    | CustomBalance;
export interface VoiceQuery { kind?: 'voice' | 'model'; search?: string; page?: number; token?: string; }
export interface VoiceList {
    error?: string;
    voices: Array<{ id: string; name: string; info?: string }>;
    more: boolean;
    token: string;
    note: string;
}

export type PhoneApp = 'roles' | 'engines' | 'presets' | 'library' | 'gallery' | 'notes' | 'listen' | 'settings' | 'draw' | 'chat' | 'forum' | 'peek' | 'sounds' | 'assistant' | 'music' | 'picbook' | 'games' | 'paint' | 'vn' | 'logs' | 'indie' | 'ledger' | 'wardrobe' | 'generator' | 'bookshelf' | 'browser' | 'story' | 'journal';
export type BuiltinWallpaper = 'sky' | 'silver' | 'midnight' | 'rose' | 'sand' | 'aero' | 'fresh' | 'custom';
/** Look of the whole phone: colours, cards, buttons and icons. Each skin also has a matching wallpaper of the same key. */
export type PhoneSkin = 'sky' | 'aero' | 'fresh' | 'custom';
export type PhoneGlyph = 'default' | PhoneApp | 'wave' | 'book' | 'music' | 'camera' | 'sliders' | 'note' | 'person' | 'microphone' | 'star' | 'headphones';
export type Wallpaper = { kind: 'builtin'; key: BuiltinWallpaper } | { kind: 'photo'; photoId: string } | { kind: 'look'; id: string };
export type AppIcon = { kind: 'glyph'; key: PhoneGlyph } | { kind: 'photo'; photoId: string } | { kind: 'look'; id: string };
export type PhoneWidgetKind = 'calendar' | 'clock' | 'playing' | 'chat' | 'cast' | 'photo' | 'notes' | 'battery' | 'wallet' | 'journal';
export interface PhoneWidget { id: string; kind: PhoneWidgetKind; size: 's' | 'm' | 'l'; }
export interface PhonePreferences {
    widgets: PhoneWidget[];
    wallpaper: Wallpaper;
    wallpaperNight?: Wallpaper | null;
    icons: Partial<Record<PhoneApp, AppIcon>>;
    iconStyle: 'color' | 'glass' | 'mono';
    /** The colour of 单色 icons; none: grey. */
    monoHue?: number | 'theme' | null;
    /** The 主题 last put on (core/looks.js). */
    look?: {id: string; at: number} | null;
    /** 自定义主题 (core/theme-colors.js). */
    customTheme?: {name: string; accent: string; tint: number; pink: string; ownPink?: boolean; day: Record<string, string>; night: Record<string, string>} | null;
    skin: PhoneSkin;
    lockOnOpen: boolean;
    volume: number;
    theme: Theme;
}
export interface PhonePatch extends Partial<Omit<PhonePreferences, 'icons'>> {
    /** Entries merge with saved icons; null resets only that app's icon. */
    icons?: Partial<Record<PhoneApp, AppIcon | null>>;
}
export interface PhoneCatalog {
    readonly apps: readonly PhoneApp[];
    readonly wallpapers: readonly BuiltinWallpaper[];
    readonly glyphs: readonly PhoneGlyph[];
    readonly skins: readonly PhoneSkin[];
}
export interface LocalTimestamps { createdAt: number; updatedAt: number; }
export interface NoteSource { chatId: string; chat: string; characterId: string; character: string; messageId: number; sentAt?: string | number; }
export interface Note extends LocalTimestamps { id: string; title: string; text: string; source?: NoteSource; }
export interface NoteInput { id?: string; title?: string; text?: string; source?: NoteSource; }
export interface MediaMetadata extends LocalTimestamps {
    id: string;
    name: string;
    type: string;
    size: number;
    /** Photos made smaller by 压缩旧图: when, and how big the original was. */
    packed?: {at: number; size: number};
}
export interface Photo extends MediaMetadata { blob: Blob; }
export interface PhotoInput { name?: string; blob: Blob; }
export type ReferenceMetadata = MediaMetadata;
export interface FavoriteMetadata extends LocalTimestamps {
    id: string;
    requestKey: string;
    role: string;
    text: string;
    translation: string;
    engine: Engine;
    model: string;
    voice: string;
    type: string;
    size: number;
}
export interface Favorite extends FavoriteMetadata { blob: Blob; }
export interface FavoriteQuery { role?: string; }
export interface AudioMetadata {
    /** Earlier plugin cache entries can have no metadata. */
    line?: DialogueLine;
    route?: Partial<Pick<Route, 'name' | 'engine' | 'model' | 'voice'>>;
    requestKey?: string;
}
export interface CachedAudio { key: string; at: number; bytes: number; metadata: AudioMetadata; }
export interface CacheStats { count: number; bytes: number; /** The most it keeps before the oldest go. */ limit: number; available: boolean; }
export interface VoicePoolEntry { engine: 'fish' | 'mini' | 'eleven' | 'mimo' | 'doubao' | 'custom'; voice: string; model: string; name: string; gender: 'female' | 'male' | ''; age: 'child' | 'young' | 'adult' | 'old' | ''; style: string; group?: string; }
export interface LibraryStats { bytes: number; limit: number; notes: number; photos: number; favorites: number; references: number; vibes: number; /** Bytes by kind: notes, photos, favorites, references, vibes, phone. */ sizes: Record<string, number>; }
export type GeneratedPhotoSource = 'draw' | 'chat' | 'peek' | 'moments' | 'chatapp' | 'assistant' | 'book' | 'wardrobe' | 'plugin';
export type LibraryCollection = 'favorites' | 'cache' | 'photos' | 'notes' | 'books';

export type BackendEvent =
    | ({ type: 'playback'; revision: number } & PlaybackSnapshot)
    | ({ type: 'audio-ready'; revision: number } & ReadyAudio)
    | { type: 'settings'; revision: number; state: Settings }
    | { type: 'assistant'; revision: number; threadId?: string; settings?: boolean; deleted?: boolean; busy?: boolean; error?: string; progress?: boolean; restored?: boolean; persisted?: boolean; memoryReset?: boolean }
    | { type: 'keys'; revision: number; engine: KeyEngine; configured: boolean }
    | { type: 'library'; revision: number; collection: LibraryCollection }
    | { type: 'phone'; revision: number; preferences: PhonePreferences }
    | { type: 'draw'; revision: number; phase?: 'generating' | 'done' | 'error' | 'cancelled'; message?: string; subscription?: NovelAISubscription; queue?: DrawJob[]; /** Why the cloud queue could not be used, when it could not. */ cloud?: string }
    /** A chat changed; typing is set while a reply is being generated. threadId is null when a chat was created. */
    | { type: 'chat'; revision: number; threadId: string | null; reason?: 'read'; typing?: boolean; searchStatus?: string; bring?: boolean; friend?: boolean; request?: boolean; held?: boolean; incoming?: {from: string; text: string; kind: string; count: number} }
    | { type: 'albums' | 'looks' | 'logs' | 'paint' | 'ledger' | 'wardrobe' | 'theater' | 'partition' | 'references' | 'journal' | 'life-memory'; revision: number }
    | { type: 'forum' | 'peek'; revision: number; busy?: boolean }
    | { type: 'sounds'; revision: number; busy?: boolean; missing?: boolean }
    | { type: 'moments'; revision: number; busy?: boolean; drawn?: boolean; kind?: string }
    | { type: 'music'; revision: number; library?: boolean; heard?: boolean; logins?: boolean; settings?: boolean; status?: boolean; draft?: string; step?: [number, number] }
    | { type: 'wallet'; revision: number; balance?: number }
    | { type: 'call'; revision: number; call: CallState | null }
    | ({ type: 'sync'; revision: number } & SyncStatus)
    | { type: 'balance'; revision: number; engine: KeyEngine; balance?: VoiceBalance; stale?: boolean; switched?: boolean }
    | { type: 'memory'; revision: number; threadId: string; persisted?: boolean; reset?: boolean }
    | { type: 'assistant-memory'; revision: number; threadId: string }
    | { type: 'peeked'; revision: number; name: string }
    | { type: 'space'; revision: number; space: ReturnType<BackendAPI['phoneSpace']> }
    | { type: 'games'; revision: number; game: string }
    | { type: 'generator'; revision: number; busy?: string; steer?: GeneratorDirection | null }
    | { type: 'story'; revision: number; scope?: string; status?: string; busy?: boolean; activated?: boolean }
    | ({ type: 'bedtime'; revision: number } & Partial<ReturnType<BackendAPI['bedtimeStatus']>>);

/** Framework-independent facade. Methods may throw validation/lifecycle errors. */
export interface KeyStoreStatus {
    mode: string;
    fallback: boolean;
    canRetry: boolean;
    reason: string;
    failedEngines: string[];
    count: number;
}
export interface BackendFacade {
    listReadingBooks(): Promise<any[]>;
    getReadingBook(id: string): Promise<any>;
    readingBookFile(id: string): Promise<any>;
    addReadingBook(data: any, blob: Blob, cover?: Blob): Promise<any>;
    updateReadingBook(id: string, patch: any): Promise<any>;
    deleteReadingBook(id: string): Promise<void>;
    updateReadingBooks(ids: string[], patch: any): Promise<any[]>;
    deleteReadingBooks(ids: string[]): Promise<number>;
    getRequestLogs(): Array<{id: string; at: number; source: string; level: 'info' | 'warn' | 'error'; state: string; duration?: number; request: unknown; response?: unknown}>;
    clearRequestLogs(): void;
    reportDiagnostic(source: string, detail: Record<string, unknown>, level?: 'info' | 'warn' | 'error'): void;
    /** One block of 系统提示词 ({enabled?, parts}), or null for the shipped one; id 'legacy' with null drops the old changes. */
    savePromptRule(id: string, rule: {enabled?: boolean; parts?: Record<string, string>} | null): void;
    readonly apiVersion: string;
    readonly defaultPrompt: string;
    readonly defaultFormat: string;
    readonly phoneCatalog: PhoneCatalog;
    /** The picture block format shown to the model. */
    readonly picTagFormat: string;
    readonly defaultDrawRule: string;
    readonly drawCountMax: number;
    readonly defaultChatPreset: Omit<ChatPreset, 'id'>;
    /** The shipped voice preset (without id), for 恢复默认. */
    readonly defaultVoicePreset: Omit<Preset, 'id'>;
    /** The shipped drawing preset (without id), for 恢复默认. */
    readonly defaultDrawPreset: Omit<DrawPreset, 'id'>;
    readonly drawCatalog: { readonly models: readonly string[]; readonly modelNames: Readonly<Record<string, string>>; readonly samplers: readonly string[]; readonly schedules: readonly string[];
        readonly engines: readonly DrawEngine[]; readonly engineNames: Readonly<Record<DrawEngine, string>>; readonly gptModels: readonly string[]; readonly gptQualities: readonly string[]; readonly comfyWorkflow: string };
    getState(): Settings;
    /** The settings themselves, no copy: to read and never to change. For what is read for every row drawn (getState copies them all each time). */
    readState(): Readonly<Settings>;
    getSnapshot(): SettingsSnapshot;
    save(next: Settings, expectedRevision?: number): Settings;
    updateGeneral(patch: Partial<GeneralSettings>): Settings;
    /** 整篇朗读: on/off, the 旁白's voice, the system voice and speed, the tags read past. */
    saveNarration(patch: Partial<NarrationSettings> & {skip?: string[] | string}): NarrationSettings;
    saveVn(patch: Partial<VnSettings>): VnSettings;
    /** The people of the open card (everyone when none is open), with their looks and 立绘. */
    vnCast(): Array<{ name: string; appearance: string; sprite: string; seed: number; alts: VnGroup['alts']; mix: boolean; looks: Record<string, VnGroup>; actions: VnAction[]; outfits: VnOutfit[]; models: VnModel[]; useModel: string; /** The one in use. */ model: VnModel | null }>;
    /** The drawing request for a character's 立绘; appearance / rule: changed for this one picture. */
    vnSpriteRequest(name: string, options?: { appearance?: string; rule?: string; extra?: string; seed?: number }): { prompt: string; negative: string; characters: Array<{ prompt: string; negative: string; position: number }>; params: Record<string, unknown> };
    saveRoute(route: RouteInput, options?: {mergeIds?: string[]}): Route;
    /** 候选音色池: the voices 自动挑音色 picks from first. */
    saveVoicePool(list: VoicePoolEntry[], groups?: DrawStyleGroup[] | null): VoicePoolEntry[];
    /** 自动挑音色 for one character again (in the tavern): resolves to the saved route, marked autoVoice. */
    autoPickVoice?(name: string): Promise<Route>;
    /** Lists available character card, user persona and world-info sources for one-click role extraction. */
    roleExtractSources?(): Promise<{ cardName: string; hasCharCard: boolean; cardChars: number; userName: string; hasUserPersona: boolean; userChars: number; books: Array<{ name: string; from: string[]; entryCount: number; chars: number; defaultChecked: boolean }> }>;
    /** Extracts candidate roles (and optional recommended groups) from selected character card, user persona and world-info sources. */
    roleExtractRun?(options?: { includeChar?: boolean; includeUser?: boolean; books?: string[]; includeAppearance?: boolean; includeGroups?: boolean; signal?: AbortSignal }): Promise<{ roles: Array<{ name: string; aliases: string[]; gender: string; relation: string; persona: string; appearance?: string; exists: boolean; existingName: string }>; groups?: Array<{ name: string; watch: boolean; crowd: boolean; members: string[]; missingMembers: string[]; scene: string; reason: string; exists: boolean }>; stats: { truncated: boolean; totalChars: number; loreCount: number } }>;
    /** Matches existing contacts, character card, user persona and world-info sources to a natural-language group idea. */
    groupSuggestRun?(options?: { wish?: string; includeChar?: boolean; includeUser?: boolean; books?: string[]; signal?: AbortSignal }): Promise<{ groups: Array<{ name: string; watch: boolean; crowd: boolean; members: string[]; missingMembers: string[]; scene: string; reason: string; exists: boolean }>; newRoles: Array<{ name: string; aliases: string[]; gender: string; relation: string; persona: string; exists: boolean; existingName: string }>; stats: { truncated: boolean; totalChars: number; loreCount: number } }>;
    deleteRoute(id: string): Settings;
    /** Unbinds a role from the open card (and its saves) without deleting the role itself. */
    untagRoleCard(id: string): Route | null;
    /** Several at once: one save. */
    deleteRoutes(ids: string[]): Settings;
    /** Roles that are one person: the first with a voice stays, the others' names become its 别名. Returns the one kept. */
    mergeRoutes(ids: string[]): Route;
    /** The role list in a new order with its groups (a role's id under `style`). */
    arrangeRoles(tree: Array<{style: string} | {group: Partial<RoleGroup>; styles: string[]}>): Route[];
    /** Saves the unified cross-engine pronunciation dictionary. */
    savePronunciation(value: PronunciationState): PronunciationState;
    /** Reorders and groups the unified pronunciation dictionary while preserving group master switches and scopes. */
    arrangePronunciation(tree: Array<{style: string} | {group: Partial<PronunciationGroup>; styles: string[]}>): PronunciationState;
    /** Once: roles met before there were groups go in a group of the card they were first met in. Whether anything was done. */
    sortRolesByCard(cards?: Array<{key: string; name: string}>): boolean;
    /** The tavern's cards and group chats, by the key roles remember them by (in the tavern). */
    tavernCards?(): Array<{key: string; name: string}>;
    /** Returns a changed draft; it does not save the route. */
    switchRouteEngine(route: RouteInput, engine: Engine): Route;
    /** A role's 别名 cleaned: from a comma list or an array, without its own name. */
    cleanAliases(value: string | string[] | undefined, name?: string): string[];
    validRoleName(name: unknown): boolean;
    saveConnection(engine: Engine, patch: ConnectionPatch): Connection;
    savePreset(preset: PresetInput): Preset;
    deletePreset(id: string): Settings;
    selectPreset(id: string): Settings;
    /** Returns an empty string when valid, otherwise a displayable error. */
    validatePreset(preset: PresetInput): string;
    previewPrompt(preset?: Preset): string;
    promptPlan(): PromptPlanEntry[];
    parse(text: string): ParsedDialogue;
    /** ElevenLabs, Fish, or declarative Custom balance; null without a key. Cached for a minute unless `refresh`. */
    voiceBalance(engine: 'eleven' | 'fish' | 'custom', refresh?: boolean): Promise<VoiceBalance | null>;
    keyStatus(engine: KeyEngine): boolean;
    fishSubscriptionStatus(): {connected: boolean; transport?: 'tt-mcp'};
    fishSubscriptionConnect(): Promise<{connected: boolean}>;
    fishSubscriptionResume(): Promise<{connected: boolean}>;
    fishSubscriptionCompleteManual(text: string): Promise<{connected: boolean}>;
    fishSubscriptionTrace(): {at: number, ev: string, msg: string}[];
    fishSubscriptionDisconnect(): Promise<void>;
    fishSubscriptionBalance(): Promise<string>;
    /** Subscription credits, not developer API dollars; null means the service returned no recognizable balance. */
    fishSubscriptionCredits(refresh?: boolean): Promise<{remaining: number | null; detail: string; checkedAt: number; account?: {package: number | null; extra: number | null; team: string; plan: string; cycleEndsAt: string; textLimit: number | null}}>;
    /** The models Fish's own subscription tool declares, as last read. `known` is false when Fish publishes no list:
     *  then nothing is claimed about which models credits cover, and the API's directory is not passed off as it. */
    fishSpeechModels(): {known: boolean; models: string[]; declared: string; key: string};
    /** Reads the tool list once if it has not been read yet. */
    fishSpeechModelsLoad(): Promise<{known: boolean; models: string[]; declared: string; key: string}>;
    /** Asks Fish again (the kept list is dropped first, and another account's list is never reused). */
    fishSpeechModelsRefresh(): Promise<{known: boolean; models: string[]; declared: string; key: string}>;
    /** The last 4 characters of the saved key ('' when none is saved), to tell which key is in use. */
    keyHint(engine: KeyEngine): string;
    /** Several keys (Fish): how many, which one is in use (1-based) and how many were refused while this page is open. */
    keyPool(engine: Engine): { count: number; current: number; refused: number } | null;
    /** The saved keys of a voice engine: last 4 characters, optional note, whether in use, whether refused while this page is open. */
    keyList(engine: Engine): Array<{ tail: string; current: boolean; refused: boolean; note?: string }>;
    /** Optional user note for one saved key (engine + optional index or text preset id). */
    keyNote(engine: KeyEngine, selector?: number | string): string;
    /** Sets or clears a user note for one saved key (stored by non-reversible fingerprint, never raw key). */
    setKeyNote(engine: KeyEngine, note: string, selector?: number | string): string;
    /** Adds keys (several, one per line) after those saved; returns how many were new. */
    addKeys(engine: Engine, value: string): number;
    /** Deletes the saved key at this place in keyList (0-based). */
    removeKey(engine: Engine, index: number): void;
    /** Uses this saved key from now on and moves it to the front, so it is used first next time too. */
    useKey(engine: Engine, index: number): void;
    setKey(engine: KeyEngine, key: string): void;
    clearKey(engine: KeyEngine): void;
    /** Current health and persistence status of the local browser key store. */
    keyStoreStatus(): KeyStoreStatus;
    /** Waits for pending key store writes to commit to IndexedDB (rejecting if persistence fails). */
    flushKeys(engines?: string[] | null): Promise<KeyStoreStatus>;
    /** Re-opens IndexedDB after a transient cold-start/background failure and re-hydrates/flushes keys. */
    recoverKeyStore(): Promise<KeyStoreStatus & { recovered: boolean }>;
    saveDraw(patch: DrawSettingsPatch): DrawSettings;
    imageConnectionList(engine: 'nai' | 'gpt'): ImageConnectionInfo[];
    saveImageConnection(engine: 'nai' | 'gpt', patch?: Partial<ImageConnection> & {key?: string}): ImageConnectionInfo;
    selectImageConnection(engine: 'nai' | 'gpt', id: string): void;
    deleteImageConnection(engine: 'nai' | 'gpt', id: string): void;
    /** Whether the engine in use can draw (NovelAI / GPT key saved, ComfyUI address set); drawMissing says what is missing ('' when ready). */
    drawReady(): boolean;
    drawMissing(): string;
    /** What to ask before a picture that costs money with the engine in use. note: the line shown on a picture left undrawn. */
    paidPrompt(): { title: string; text: string; note: string };
    /** Models offered by the saved GPT image connection. Reads /models without generating an image. */
    gptModels(): Promise<string[]>;
    /** ComfyUI through the tavern: connection check and what it offers. url: an address not saved yet. */
    comfyCatalog(url?: string): Promise<{ models: Array<{ value: string; text: string; loader: 'checkpoint' | 'unet' | 'gguf' }>; samplers: string[]; schedulers: string[]; vaes: string[] }>;
    /** CLIPLoader's files and types (for a model loaded on its own), read like the LoRA list. */
    comfyClips(options?: {transport?: 'tavern' | 'direct'; signal?: AbortSignal}): Promise<{ clips: string[]; types: string[] }>;
    /** Workflows saved in the tavern's own image generation (file names), and one of them as text. */
    comfyWorkflows(): Promise<string[]>;
    comfyWorkflow(name: string): Promise<string>;
    saveComfyWorkflow(patch: {id?: string; name?: string; workflow?: string; sourceWorkflow?: string; disabledLoras?: string[]; params?: Partial<ComfyWorkflow>; expected?: Partial<ComfyWorkflow>}): ComfyWorkflow;
    comfyLoraInfo(): ComfyLoraInfo;
    /** Changes the LoRAs of the scheme in use and saves it; on the built-in default a copy is made first (copied: true). */
    editComfyLoras(change: {updates?: Array<{id: string; lora_name?: string; strength_model?: number; strength_clip?: number}>; enabled?: Record<string, boolean>; remove?: string; add?: {lora_name: string; strength_model?: number; strength_clip?: number; source?: string}}): {copied: boolean; name: string; info: ComfyLoraInfo};
    restoreComfyWorkflow(): ComfyLoraInfo;
    selectComfyWorkflow(id: string): void;
    deleteComfyWorkflow(id: string): void;
    comfyLoras(options?: {transport?: 'tavern' | 'direct'; signal?: AbortSignal}): Promise<string[]>;
    /** What ComfyUI says of the node types in use (read through the tavern's proxy or directly); kept per address. */
    comfyNodeSpecs(options?: {fresh?: boolean; types?: string[]; signal?: AbortSignal}): Promise<Record<string, unknown>>;
    /** Every node of the scheme in use, with all its values. */
    comfyNodeList(): ComfyNode[];
    /** Changes the nodes of the scheme in use and saves it; on the built-in default a copy is made first (copied: true). */
    editComfyNodes(change: {set?: Array<{id: string; key: string; value: string | number | boolean | null}>; off?: Record<string, boolean>; output?: string; params?: Partial<ComfyWorkflow>}): {copied: boolean; name: string};
    /** Reads a workflow in any form (text: JSON; buffer: a picture ComfyUI saved) and works out which node takes what. */
    prepareComfyImport(source: {text?: string; buffer?: ArrayBuffer; prompt?: {id: string; key: string}}): Promise<{workflow: string; params: Partial<ComfyWorkflow>; mapped: string[]; needsPrompt: boolean; candidates: Array<{id: string; key: string; title: string; text: string}>}>;
    /** Workflows saved in ComfyUI itself, one of them as text, and what it drew lately. */
    comfySavedWorkflows(): Promise<string[]>;
    comfySavedWorkflow(name: string): Promise<string>;
    comfyRecentRuns(): Promise<Array<{id: string; label: string; graph: string}>>;
    /** Puts a picture into ComfyUI's input folder; answers the name to put in the node. */
    comfyUploadPicture(file: File): Promise<string>;
    /** after: a new style (a copy) goes right below this one, in its group. */
    importStylePack(data: unknown): number;
    saveStyle(style: Omit<DrawStyle, 'id' | 'params'> & { id?: string; after?: string; params?: Partial<DrawStyleParams> }): DrawStyle;
    deleteStyle(id: string): DrawSettings;
    /** Several at once; at least one has to stay. */
    deleteStyles(ids: string[]): DrawSettings;
    /** The 画风 list in a new order, with its groups (styles not given keep their order after the rest). */
    arrangeStyles(tree: Array<{style: string} | {group: Partial<DrawStyleGroup>; styles: string[]}>): DrawSettings;
    /** 效果图 of a 画风, from any picture: kept as files in the tavern. */
    setStyleCover(id: string, blob: Blob): Promise<{thumb: string; full: string}>;
    clearStyleCover(id: string): void;
    /** 角色参考图: kept at once, as tavern files; the role must be saved first. */
    setRoleRef(id: string, blob: Blob): Promise<{thumb: string; full: string}>;
    clearRoleRef(id: string): void;
    /** The 提示词片段 list in a new order with its 分类, in the same shape (a 片段's id under `style`). */
    arrangeChunks(tree: Array<{style: string} | {group: Partial<DrawStyleGroup>; styles: string[]}>): DrawSettings;
    saveDrawPreset(preset: Omit<DrawPreset, 'id'> & { id?: string }): DrawPreset;
    deleteDrawPreset(id: string): DrawSettings;
    /** Text injected for the active drawing preset, or for the given draft. */
    previewDrawPrompt(preset?: DrawPreset): string;
    /** Cached for ten minutes unless refresh is true; null without a NovelAI key. */
    naiSubscription(refresh?: boolean): Promise<NovelAISubscription | null>;
    /** Jobs waiting for NovelAI, first one running. */
    drawQueue(): DrawJob[];
    cancelDraw(key: string): boolean;
    cancelAllDraws(): void;
    /** Empty when the cloud queue works or is off. */
    cloudQueueError(): string;
    testCloudQueue(value?: Partial<CloudQueueSettings>): Promise<{ ok: true; length: number; holder: string; cooldown: number } | { ok: false; message: string }>;
    newRoomCode(): string;
    /** extra: a base picture (图生图 / 局部重绘) and how many 角色参考 — both cost Anlas. */
    drawQuote(params?: Partial<DrawParams>, extra?: { base?: boolean; /** 局部重绘: takes no vibes. */ mask?: boolean; refs?: number; size?: { width: number; height: number } }): DrawQuote;
    /** NovelAI's 导演工具 (tool: bg-removal | lineart | sketch | colorize | emotion | declutter) or 放大 (tool: upscale) on a picture; the result goes into the album. */
    naiTool(input: { tool: string; image: string; width: number; height: number; prompt?: string; mood?: string; defry?: number; name?: string }): Promise<DrawResult & { tool: string; more: Array<DrawResult & { tool: string }> }>;
    /** Tags beginning with a word, for the model and mode in use. */
    naiSuggestTags(word: string, options?: { signal?: AbortSignal }): Promise<Array<{ tag: string; count: number }>>;
    /** Saved vibes (summaries, newest first). */
    listVibes(): VibeSummary[];
    /** Makes the pictures of saved vibes small (encodings stay): how many changed, and the bytes before and after. */
    compactVibes(): Promise<{ count: number; before: number; after: number }>;
    /** Imports .naiv4vibe, .naiv4vibebundle, 智绘姬 exports and pictures; groups in the files become groups. */
    importVibes(files: ArrayLike<File>): Promise<{ added: number; updated: number; groups: number; errors: Array<{ name: string; message: string }> }>;
    updateVibe(id: string, patch: { name?: string; strength?: number; /** 提取信息量; a vibe without its picture cannot change it. */ ie?: number }): Promise<VibeSummary>;
    /** Vibes read from a picture's parameters: a new group in use, or added to the group in use. How many, or null when none. */
    importPictureVibes(list: Array<{ encoding: string; strength: number; ie: number }>, options?: { model?: string; name?: string; append?: boolean }): Promise<number | null>;
    /** A PNG with the target's vibes inside, where NovelAI's app reads them. */
    embedVibes(target: { vibe?: string; group?: string; encodings?: boolean }, picture: Blob, name?: string): Promise<{ name: string; blob: Blob }>;
    /** Deletes a vibe and takes it out of every group. */
    deleteVibe(id: string): Promise<void>;
    /** Deletes several vibes at once; returns how many were deleted. */
    deleteVibes(ids: string[]): Promise<number>;
    /** {vibe} → .naiv4vibe, {group} → .naiv4vibebundle, {all} → everything in the 智绘姬 form. encodings: no pictures, only what the model in use needs. */
    exportVibes(target: { vibe?: string; group?: string; all?: boolean; encodings?: boolean }): Promise<{ name: string; blob: Blob }>;
    vibePlan(model?: string): VibePlan;
    /** Generates one image and saves it to the album. Rejects paid requests unless allowPaid. */
    generateImage(input: DrawInput): Promise<DrawResult>;
    reference(file: Blob & { readonly name?: string }): Promise<string>;
    listReferences(): Promise<ReferenceMetadata[]>;
    deleteReference(id: string): Promise<void>;
    engineSchema(engine: Engine, connection?: Connection): EngineSchema;
    validateConnection(engine: Engine, connection: Connection): string;
    voices(engine: Engine, connection?: Connection | null, query?: VoiceQuery): Promise<VoiceList>;
    previewRequest(engine: Engine, connection: Connection | null | undefined, route: RequestRoute, line: DialogueLine): RequestPreview;
    status(): PlaybackSnapshot;
    /** Immediately sends the current playback state; call the result when unmounting. */
    subscribe(listener: (event: BackendEvent) => void): () => boolean;
    levels(): number[];
    pendingRole(): string | null;
    stop(): void;
    toggle(): void | Promise<void>;
    resume(): void | Promise<void>;
    audition(route: RouteInput): void;
    /** 自己的接口: whether a service can be reached; if not, why and what to do, in plain words. */
    customReach(address: string): Promise<{ok: boolean; base?: string; via?: string; notes?: string[]; message?: string; hint?: string; address?: string}>;
    /** 自己的接口 → 自动识别: which service answers there and the settings for it; nothing is saved. */
    customDetect(address: string): Promise<{ok: boolean; base?: string; via?: string; notes?: string[]; message?: string; hint?: string; address?: string; found?: {id: string; name: string; params: Record<string, unknown> | null; unknown: string[]; voices?: number; note?: string} | null}>;
    /** 自己的接口: where something answers among the ports such services usually take. */
    customScan(): Promise<string[]>;
    /** 自己的接口 → 试一试: says one line with the first voice of these (unsaved) settings. */
    customTest(connection?: unknown): Promise<{ voice: string; bytes: number; type: string }>;
    /** The voices a service lists, for settings that name no list (picked by hand, a curl command): where, and how many. */
    customFindVoices(params: Record<string, unknown>): Promise<{ listUrl: string; count: number } | null>;
    /** 自己的接口's saved sets: never a key, only its last characters. */
    customSetList(): Array<{ id: string; name: string; current: boolean; url: string; service: string; voices: number; configured: boolean; tail: string }>;
    /** With an id: renames that set. Without: a new empty set, in use from now on. */
    saveCustomSet(patch?: { id?: string; name?: string }): { id: string; name: string; current: boolean; url: string; service: string; voices: number; configured: boolean; tail: string };
    selectCustomSet(id: string): void;
    /** Its key goes too; roles that used it follow the set in use. At least one set stays. */
    deleteCustomSet(id: string): void;
    /** Binds the active (or specified) custom set's saved API key to its current upstream origin. */
    authorizeCustomKeyOrigin(setId?: string): { id: string; keyOrigin: string };
    /** Whitelist-rebuilt, credential-scrubbed declarative preset JSON export (never includes keys or personal overrides). */
    exportCustomPreset(setId?: string): { envelope: { kind: string; schemaVersion: number; preset: Record<string, unknown> }; json: string; warnings: string[] };
    /** Pure validation preview of a community custom preset JSON (zero writes, zero network calls). */
    inspectCustomPresetImport(source: string | Record<string, unknown>): { name: string; note: string; origin: string; templateId: string; templateVersion: string; params: Record<string, unknown>; controlsCount: number; hasBalance: boolean; warnings: string[]; matchingSet: { id: string; name: string; version: string } | null; activeSet: { id: string; name: string; hasKey: boolean; origin: string } | null; originChanged: boolean; prevOrigin: string };
    /** Imports a declarative custom preset JSON without issuing any network requests, preserving User Overrides on update. */
    importCustomPreset(source: string | Record<string, unknown>, options?: { mode?: 'auto' | 'update' | 'new'; targetSetId?: string }): { mode: 'updated' | 'created'; set: { id: string; name: string; current: boolean; url: string; service: string; voices: number; configured: boolean; tail: string } | undefined; originChanged: boolean; prevOrigin: string; nextOrigin: string; warnings: string[] };
    /** Declarative custom balance/quota/usage query for the active or specified set. */
    customBalance(refresh?: boolean, setId?: string): Promise<CustomBalance | null>;
    lineState(line: DialogueLine): Promise<LineState>;
    /** Persists the volume; valid values are 0 through 1. */
    setVolume(value: number): Promise<PhonePreferences>;
    getVolume(): number;
    cacheStats(): Promise<CacheStats>;
    clearCache(): Promise<CacheStats>;
    listAudio(): Promise<CachedAudio[]>;
    deleteAudio(key: string): Promise<void>;
    latestAudio(): ReadyAudio | null;
    favoriteAudio(key: string): Promise<Favorite>;
    /** The parts a backup can hold, key -> label. */
    backupParts(): Record<'settings' | 'vnFiles' | 'chats' | 'memories' | 'assistant' | 'moments' | 'forum' | 'peek' | 'notes' | 'photos' | 'favorites' | 'vibes' | 'books' | 'music' | 'sounds' | 'paint' | 'ledger' | 'keys', string>;
    /** What the backup page shows of the parts that are not simply counted. */
    backupCounts(): Promise<{wardrobe: number; theater: number; games: Array<{game: string; day: number}>; looks: number; lookBytes: number; forum: number; peek: number; ledger: number; playlists: number; songs: number; musicBytes: number; sounds: number; soundBytes: number; works: number; workBytes: number}>;
    /** 账本: one row a day between two days ('YYYY-MM-DD'), the oldest first. */
    ledgerDays(from?: string, to?: string): Promise<{day: string; text?: Record<string, {calls: number; input: number; output: number}>; voice?: Record<string, {lines: number; chars: number}>; image?: Record<string, number>; anlas?: number; embed?: {calls: number; chars: number}; sfx?: number}[]>;
    clearLedger(): Promise<void>;
    /** A work of 画画 was saved, or these were deleted. */
    paintChanged(gone?: string[]): void;
    /** A backup file of the chosen parts, named for saving. Never contains keys. */
    /** parts may include 'keys', which needs `password` (at least 6 characters): the keys are sealed with it. */
    exportBackup(parts: string[], version?: string, options?: { password?: string; skipMissing?: boolean }): Promise<{ blob: Blob; name: string; skipped?: { path: string; owner: string }[] }>;
    /** What a backup file holds; rejects when it is not an ST-iPhonie backup. */
    inspectBackup(file: Blob): Promise<{ version: string; createdAt: number; summary: { settings: { roles: number; presets: number } | null; chats: number | null; memories: number | null; assistant: number | null; moments: number | null; notes: number | null; photos: number | null; favorites: number | null; vibes: { vibes: number; groups: number } | null; keys: number | null } }>;
    /** Restores the chosen parts; replace empties those kinds of data first. Returns how many of each came back. */
    importBackup(file: Blob, options: { parts: string[]; replace?: boolean; password?: string }): Promise<{ settings?: boolean; vnFiles?: number; books?: number; bookshelf?: number; forum?: number; peek?: number; music?: number; sounds?: number; paint?: number; games?: number; ledger?: number; looks?: number; albums?: number; wardrobe?: number; theater?: number; chats?: number; memories?: number; assistant?: number; moments?: number; notes?: number; photos?: number; favorites?: number; vibes?: number; vibeGroups?: number; references?: number; phone?: number; keys?: number }>;
    /** The audio of a favorite, a cached line, or a line with its speaker's current voice, named for saving.
     *  Rejects when that line has not been generated yet. */
    audioFile(ref: { favorite: string } | { key: string } | { line: { role: string; text: string; emotion?: string; translation?: string } }): Promise<{ blob: Blob; name: string }>;
    listFavorites(query?: FavoriteQuery): Promise<FavoriteMetadata[]>;
    getFavorite(id: string): Promise<Favorite | null>;
    /** Resolves after lookup and playback handoff, not after audio playback ends. */
    playFavorite(id: string): Promise<void>;
    deleteFavorite(id: string): Promise<boolean>;
    listPhotos(): Promise<MediaMetadata[]>;
    addPhoto(value: PhotoInput): Promise<Photo>;
    getPhoto(id: string): Promise<Photo | null>;
    /** The photo's small picture for grids, made and kept the first time it is asked for; null when the photo is gone or unreadable. */
    photoThumb(id: string): Promise<Blob | null>;
    /** The small pictures of these photos, those made so far, read in one go. */
    photoThumbs(ids: string[]): Promise<{id: string; blob: Blob}[]>;
    /** The photo's middle-sized picture for chat bubbles, posts and the 今天 widget, or null: then the photo itself shows (and
     *  one is made in the background for next time, where one is worth having). */
    photoPreview(id: string): Promise<Blob | null>;
    /** 压缩旧图: the album's PNGs not made smaller yet, saved more than `days` days ago (0: all), without the wallpaper, icons,
     *  avatars and chat background. */
    packablePhotos(days?: number): Promise<{photos: {id: string; name: string; size: number}[]; count: number; bytes: number}>;
    unkeptPhotos(): Promise<{photos: {id: string; name: string; size: number}[]; count: number; bytes: number; kept: number}>;
    deleteUnkeptPhotos(ids: string[]): Promise<{count: number; bytes: number; kept: number}>;
    /** Keeps these photos as WebP (JPEG) at full size; the originals are gone. Bytes are of the ones made smaller. */
    packPhotos(ids: string[]): Promise<{count: number; skipped: number; before: number; after: number}>;
    deletePhoto(id: string): Promise<boolean>;
    /** Deletes several album photos at once; 朋友圈 and 查手机 pictures among them go back to «not drawn». */
    deletePhotos(ids: string[]): Promise<number>;
    listNotes(): Promise<Note[]>;
    saveNote(value: NoteInput): Promise<Note>;
    deleteNote(id: string): Promise<boolean>;
    /** 绘本 (core/book.js): the shelf, newest first; one book; keep one (made or changed); throw one away (its drawn pictures stay in 相册). */
    listBooks(): Promise<Book[]>;
    getBook(id: string): Promise<Book | null>;
    saveBook(book: Book, options?: {fields?: ('title' | 'subtitle')[]; preserveReaders?: boolean}): Promise<Book>;
    deleteBook(id: string): Promise<boolean>;
    getPhone(): Promise<PhonePreferences>;
    savePhone(patch: PhonePatch): Promise<PhonePreferences>;
    /** 相册的分类 (core/albums.js): 收藏 and the 相簿 one made; only ids of photos, apart from the pictures. */
    listAlbums(): Promise<{id: string; name: string; photos: string[]; at: number; order?: number}[]>;
    favoritePhotoIds(): Promise<string[]>;
    favoritePhotos(ids: string[], on?: boolean): Promise<boolean>;
    saveAlbum(value: {id?: string; name: string}): Promise<Record<string, any>>;
    deleteAlbum(id: string): Promise<boolean>;
    addToAlbum(id: string, ids: string[]): Promise<{added: number}>;
    removeFromAlbum(id: string, ids: string[]): Promise<boolean>;
    arrangeAlbums(ids: string[]): Promise<boolean>;
    /** 我的主题 (core/looks.js): the themes kept, without their files; one with its file; kept; its name; gone (not while the phone shows its pictures); its pictures. */
    listLooks(): Promise<Record<string, any>[]>;
    getLook(id: string): Promise<Record<string, any> | null>;
    saveLook(look: Record<string, any>): Promise<boolean>;
    renameLook(id: string, patch: {name: string; author?: string}): Promise<boolean>;
    deleteLook(id: string): Promise<boolean>;
    lookFiles(id: string): Promise<{wallpaper: Blob | null; wallpaperNight?: Blob | null; icons: Record<string, {blob: Blob; clear: boolean}>} | null>;
    libraryStats(): Promise<LibraryStats>;
    /** What this browser gives the site (quota, 0 when it does not say), the share for 本地资料 and for the voice cache, and whether it keeps them when space runs short. */
    storageBudget(): Promise<{ quota: number; library: number; voice: number; persisted: boolean }>;
    /** Album photos made by drawing (the workbench and in-text pictures). */
    /** The photos the phone drew, by where: 绘图 App (draw), 正文图片 (chat), 查手机 (peek), 朋友圈 (moments). */
    generatedPhotos(): Promise<{ count: number; bytes: number; sources: Record<GeneratedPhotoSource, { label: string; count: number; bytes: number }> }>;
    /** Deletes those photos from the album; returns how many were deleted. Imported photos stay. */
    /** Deletes the drawn photos of those sources (all when none); what showed them goes back to «not drawn». */
    deleteGeneratedPhotos(sources?: GeneratedPhotoSource[]): Promise<number>;
    saveChatPreset(preset: Partial<ChatPreset> & { name: string }): ChatPreset;
    /** Independent assistant settings; no conversation or model context is saved here. */
    saveAssistant(patch: Partial<AssistantSettings>): AssistantSettings;
    /** Most recently updated first, independent of the selected story/card. With a query: those whose title or words have it. */
    assistantThreads(query?: string): Promise<AssistantThreadSummary[]>;
    assistantThread(id: string): Promise<AssistantThread | null>;
    newAssistantThread(): Promise<AssistantThread>;
    /** Rejects empty/oversized messages and threads already holding 500 messages. */
    appendAssistantMessage(id: string, message: Pick<AssistantMessage, 'role' | 'text' | 'attachments' | 'meta'>, expectedLastId?: string | null, expectedRevision?: number): Promise<AssistantThread>;
    renameAssistantThread(id: string, title: string): Promise<AssistantThread>;
    /** A reply's words too (its thinking kept apart); not one with a picture. */
    editAssistantMessage(id: string, messageId: string, text: string, expectedText?: string): Promise<AssistantThread>;
    /** 从这里新开: a new conversation with the messages up to that one. */
    forkAssistantThread(id: string, messageId: string): Promise<AssistantThread>;
    deleteAssistantMessage(id: string, messageId: string): Promise<AssistantThread>;
    selectAssistantVariant(id: string, messageId: string, selected: number): Promise<AssistantThread>;
    deleteAssistantThread(id: string): Promise<boolean>;
    clearAssistantThread(id: string): Promise<AssistantThread>;
    /** 朋友圈 options. */
    saveCalls(patch: Partial<CallsSettings>): CallsSettings;
    /** 音效 options. */
    saveSounds(patch: Partial<SoundSettings>): SoundSettings;
    saveMusic(patch: Partial<MusicSettings>): MusicSettings;
    /** Searches the enabled music sources (or one): songs (kind 'song', the default), or albums / artists (groups); page 0, 1, … (more: a full page came). */
    searchMusic(query: string, sourceId?: string | Partial<MusicSource>, options?: { kind?: 'song' | 'album' | 'artist' | 'playlist'; page?: number; seen?: string[] }): Promise<{ songs?: MusicFound[]; groups?: MusicGroup[]; errors: { source: string; message: string }[]; more: boolean; unpaged?: string[] }>;
    /** The songs of an album, artist or playlist a search found: a page of `limit` (at most 200), from `offset`. */
    groupSongs(sourceId: string, kind: 'album' | 'artist' | 'playlist', id: string, page?: number, options?: { limit?: number; offset?: number; seen?: string[] }): Promise<{ songs: MusicFound[]; more: boolean; unpaged?: boolean }>;
    /** 正文点的歌, newest first. */
    listHeard(): Promise<MusicHeard[]>;
    forgetHeard(ids: string[]): Promise<boolean>;
    clearHeard(): Promise<boolean>;
    musicLink(sourceId: string | Partial<MusicSource>, songId: string, hint?: { title?: string; artist?: string }): Promise<string>;
    musicLyric(sourceId: string, songId: string, hint?: { title?: string; artist?: string }): Promise<string>;
    /** Go Music (the user's go-music-api): which platforms it holds a login for — never the Cookies themselves. */
    goMusicQrSources(sourceId: string | Partial<MusicSource>): Promise<string[]>;
    goMusicLogins(sourceId: string | Partial<MusicSource>): Promise<Record<string, boolean>>;
    /** A pasted Cookie sent on to the backend ('' logs that platform out there); the phone keeps nothing. */
    goMusicSetCookie(sourceId: string | Partial<MusicSource>, platform: string, cookie: string): Promise<Record<string, boolean>>;
    /** 扫码登录: way is netease, qq, qq_wx, kugou or bilibili; image is the platform's own picture (data:) when given, else url is drawn. */
    goMusicQr(sourceId: string | Partial<MusicSource>, way: string): Promise<{ key: string; url: string; image: string; expiresAt: number }>;
    goMusicQrCheck(sourceId: string | Partial<MusicSource>, way: string, key: string): Promise<{ status: 'waiting' | 'scanned' | 'success' | 'expired' | 'failed'; message: string }>;
    /** The logged-in account's playlists on qq, netease or kugou (401: not logged in). */
    goMusicAccountLists(sourceId: string | Partial<MusicSource>, platform: string): Promise<MusicGroup[]>;
    /** 推荐歌单 (recommend), 歌单分类 (categories: [{platform, name, categories}]) or a category's playlists (category). */
    goMusicDiscover(sourceId: string | Partial<MusicSource>, options?: { what?: 'recommend' | 'categories' | 'category'; platform?: string; category?: string; page?: number }): Promise<MusicGroup[] | { platform: string; name: string; categories: { id: string; name: string; group: string }[] }[]>;
    listSongs(): Promise<MusicSong[]>;
    /** 写歌: the songs written, newest first. */
    listSongDrafts(): Promise<SongDraft[]>;
    getSongDraft(id: string): Promise<SongDraft | null>;
    saveSongDraft(value: Partial<SongDraft>): Promise<SongDraft>;
    deleteSongDrafts(ids: string[]): Promise<boolean>;
    /** Who can sing this song, and about what it costs each. */
    singOptions(draft?: Partial<SongDraft>): SingOption[];
    /** Sings a draft; resolves when it is done, with the song's id (null when it did not come). Needs allowPaid when it costs money. */
    singDraft(id: string, options: {engine: string; allowPaid?: boolean}): Promise<string | null>;
    cancelSing(id: string): boolean;
    /** A song made elsewhere, back to its draft and into the 歌单. */
    importSongFile(id: string, file: Blob): Promise<string>;
    songComfyCheck(): Promise<{way: string; models?: {kind: string; names?: string[]; unsure?: boolean}; problem?: string; own?: SongWorkflowInfo; problems?: string[]}>;
    prepareSongWorkflow(source: {text: string}): Promise<SongWorkflowInfo & {workflow: string}>;
    songRecentRuns(): Promise<{id: string; label: string; graph: string}[]>;
    songBlob(id: string): Promise<Blob | null>;
    addSongs(list: ({ title: string; artist?: string; blob: Blob } | { title: string; artist?: string; source: string; songId: string })[]): Promise<MusicSong[]>;
    updateSong(id: string, patch: { title?: string; artist?: string; lyric?: string }): Promise<MusicSong>;
    /** Adds songs to 全部 and into a 歌单 the user made (kept: how many were not in it yet). */
    addSongsTo(playlistId: string, list: ({ title: string; artist?: string; blob: Blob } | { title: string; artist?: string; source: string; songId: string })[]): Promise<{ added: MusicSong[]; kept: number }>;
    /** Songs from files picked many at a time: those that cannot be kept are skipped (with why), files here already are
     *  not kept twice (ids: each song's own; at: the first one's time, the others a millisecond older each). */
    addSongFiles(list: { title: string; artist?: string; lyric?: string; blob: Blob; file: string }[], options?: { at?: number }): Promise<{ added: MusicSong[]; ids: string[]; same: string[]; skipped: { name: string; why: string }[]; lyrics: number }>;
    /** .lrc files picked without their songs, given to the 本机的歌 of the same name. */
    addLyrics(list: { file: string; lyric: string }[]): Promise<{ given: number; missed: string[] }>;
    /** The 歌单 the user made, in the order they were made. */
    listPlaylists(): Promise<MusicPlaylist[]>;
    /** Makes a 歌单 (no id) or renames one. */
    savePlaylist(value: { id?: string; name: string }): Promise<MusicPlaylist>;
    /** Deletes a 歌单 (withSongs: its songs too, but for those in another 歌单). */
    deletePlaylist(id: string, options?: { withSongs?: boolean }): Promise<boolean>;
    addToPlaylist(id: string, songIds: string[]): Promise<{ playlist: MusicPlaylist; kept: number }>;
    removeFromPlaylist(id: string, songIds: string[]): Promise<MusicPlaylist>;
    deleteSongs(ids: string[]): Promise<boolean>;
    listSounds(): Promise<SoundRow[]>;
    soundBlob(id: string): Promise<Blob | null>;
    /** Adds sounds (the names they answer are no longer missing). */
    addSounds(list: Array<Partial<Omit<SoundRow, 'id' | 'mime' | 'size' | 'at'>> & { name: string; blob: Blob }>): Promise<SoundRow[]>;
    updateSound(id: string, patch: Partial<Pick<SoundRow, 'name' | 'type' | 'layer' | 'strength' | 'describe'>>): Promise<SoundRow>;
    deleteSounds(ids: string[]): Promise<number>;
    /** 自带音效包: how many names and sounds, how many taken out. */
    packInfo(): Promise<{ names: number; count: number; hidden: number }>;
    soundMissing(): Promise<MissingSound[]>;
    dismissMissing(type: 'sfx' | 'ambience', name: string): Promise<void>;
    /** ElevenLabs makes the sound from an English description and it is kept. */
    generateSound(input: { name: string; type: 'sfx' | 'ambience'; describe: string }): Promise<SoundRow>;
    /** 「ElevenLabs 做一个声音」 (0.9.37): one take, not kept. model 'v3' | 'v2'; seconds 0: automatic; format 'mp3' | 'mp3hq' | 'wav'. */
    makeSoundTake(input: { text: string; model?: 'v3' | 'v2'; loop?: boolean; seconds?: number; influence?: number; format?: 'mp3' | 'mp3hq' | 'wav' }): Promise<{ blob: Blob; cost: number | null; text: string }>;
    /** A take kept: into the library as an ElevenLabs sound. */
    keepSoundTake(input: { name: string; type?: 'sfx' | 'ambience'; layer?: 'bed' | 'dot'; describe?: string; blob: Blob }): Promise<SoundRow>;
    /** 音效包 (JSON) of these sounds, all when none. */
    exportSounds(ids?: string[] | null, name?: string): Promise<Blob>;
    importSounds(file: Blob | string, options?: { source?: 'pack' | 'mine' | 'eleven' }): Promise<{ added: number; skipped: number; name: string }>;
    saveText(patch: TextPatch): TextSettings;
    saveEmbed(patch: Partial<EmbedSettings>): EmbedSettings;
    embedReady(): boolean;
    embedModels(draft?: Partial<EmbedSettings>): Promise<string[]>;
    /** Turns a test sentence into a vector; resolves with its size. */
    embedTest(draft?: Partial<EmbedSettings> & { advanced?: boolean }): Promise<number>;
    /** The key of one embedding model preset (each preset keeps its own). */
    setEmbedKey(id: string, key: string): void;
    clearEmbedKey(id: string): void;
    embedKeyHint(id: string): string;
    /** The key of one text model preset (each preset keeps its own). */
    setTextKey(id: string, key: string): void;
    clearTextKey(id: string): void;
    textKeyHint(id: string): string;
    /** 保存到酒馆: whether it is on, whether the tavern's files can be reached here, and how the last sync went. */
    syncStatus(): SyncStatus;
    saveSync(patch: Partial<SyncSettings>): SyncSettings;
    /** Syncs now: takes what changed in the tavern, writes what changed here. */
    syncNow(): Promise<SyncStatus>;
    /** Deletes the phone's copy in the tavern; resolves to how many files went (0: there was none). */
    clearSyncFiles(): Promise<number>;
    /** Inspects whether an encrypted key vault exists in the tavern without changing local keys. */
    inspectKeyVault(): Promise<KeyVaultStatus>;
    /** Enables encrypted key vault sync to the tavern using a master password (>= 6 chars). */
    enableKeyVault(password: string): Promise<{ count: number; restored: number; status: SyncStatus }>;
    /** Unlocks and restores keys from the tavern's encrypted key vault using the master password. */
    unlockKeyVault(password: string, options?: { mode?: 'merge' | 'replace' }): Promise<{ restored: number; engines: KeyEngine[]; status: SyncStatus }>;
    /** Re-encrypts local keys under a new master password and uploads to the tavern. */
    changeKeyVaultPassword(password: string): Promise<{ count: number; status: SyncStatus }>;
    /** Turns off encrypted key vault sync (optionally deleting the remote encrypted file; local keys stay untouched). */
    disableKeyVault(options?: { removeRemote?: boolean }): Promise<SyncStatus>;
    /** Deletes only the encrypted key vault file from the tavern; local keys stay untouched. */
    clearKeyVault(): Promise<SyncStatus>;
    /** Runs one encrypted key vault sync cycle with the tavern. */
    syncKeyVaultNow(): Promise<KeyVaultStatus>;
    /** Model ids the custom text API lists (a free connection check); `draft` are options not saved yet. */
    textModels(draft?: TextPatch): Promise<string[]>;
    /** Checks NovelAI or the relay: the drawing route (an empty request, nothing drawn, no Anlas) and the subscription. */
    /** Checks the Fish relay (or Fish itself): the speech path and the voice list; status 0 = no answer (address, CORS, HTTPS). */
    fishCatalog(): Promise<boolean>;
    voiceModels(engine: Exclude<Engine, 'custom'>, connection?: ConnectionPatch, refresh?: boolean): Promise<{
        models: Array<{ id: string; name: string; supported: boolean; reason: string }>;
        source: 'official' | 'cache' | 'preset'; note: string; at?: number;
    }>;
    fishProbe(): Promise<{ relay: boolean; base: string; openaiUrl: string; api: 'fish' | 'openai'; detected: '' | 'fish' | 'openai'; speech: { status: number; ok: boolean }; compat: { status: number; ok: boolean }; openai: { status: number; ok: boolean }; voices: { status: number; ok: boolean } }>;
    /** draw.reason: why a relay gave no answer at all; draw.via 'proxy': only the tavern's /proxy/ reaches it, and drawing goes that way. */
    naiProbe(): Promise<{ relay: boolean; draw: { ok: boolean; status: number; reason?: string; via?: 'proxy' }; subscription: { ok: true; tier: number } | { ok: false; status: number; message: string } }>;
    saveMoments(patch: Partial<Pick<MomentsSettings, 'auto' | 'every' | 'dailyMax' | 'images' | 'replyToMe'>>): MomentsSettings;
    saveForum(patch: Partial<{auto: boolean; every: number; dailyMax: number}>): {auto: boolean; every: number; dailyMax: number};
    /** Fetches and parses a public webpage into Smart Reader blocks and video embed metadata. */
    visitWeb(url: string, options?: { signal?: AbortSignal; timeoutMs?: number; withTranscript?: boolean }): Promise<ParsedWebDocument>;
    /** Searches the web (default keyless browser search or optional configured search provider). */
    searchWeb(query: string, options?: { provider?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<WebSearchResponse>;
    /** Fetches a public image/media asset via SillyTavern's SSRF-protected visit endpoint when direct loading fails. */
    webAsset(url: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<Blob | null>;
    /** Companion server plugin settings, health probe, generic request, one-tap updater & multi-platform music source toggle. */
    saveCompanion(patch: Partial<CompanionSettings>): CompanionSettings;
    companionHealth(options?: { force?: boolean; timeoutMs?: number }): Promise<CompanionHealth>;
    companionRequest(routePath: string, options?: { method?: string; params?: Record<string, unknown> | null; body?: unknown; timeoutMs?: number; responseType?: 'json' | 'blob' }): Promise<Record<string, unknown> | Blob>;
    companionUpdate(options?: { action?: 'update' | 'reload'; prefer?: 'auto' | 'git' | 'extension' }): Promise<Record<string, unknown>>;
    companionEnableMusic(enable?: boolean): MusicSettings;
    /** Newest first. */
    listMoments(): Promise<MomentPost[]>;
    getMoment(id: string): Promise<MomentPost | null>;
    /** A post by the user. */
    postMoment(post: { text: string; photoId?: string; imageCaption?: string; visibility?: MomentVisibility | null }): Promise<MomentPost>;
    /** Updates who can see an existing post (null or 'all' makes it public). */
    updateMomentVisibility(id: string, visibility: MomentVisibility | null): Promise<MomentPost>;
    likeMoment(id: string, on?: boolean): Promise<MomentPost>;
    /** One of the pictures drawn for a post (its photoId or imageVersions) becomes the one shown. */
    momentsPickImage(id: string, photoId: string, replace?: boolean): Promise<unknown>;
    commentMoment(id: string, comment: { text: string; to?: string }): Promise<{ post: MomentPost; comment: MomentComment }>;
    deleteMoment(id: string): Promise<boolean>;
    deleteMomentComment(id: string, commentId: string): Promise<MomentPost>;
    clearMoments(): Promise<number>;
    /** 论坛, newest first. */
    listForum(): Promise<ForumPost[]>;
    getForumPost(id: string): Promise<ForumPost | null>;
    /** The latest 热搜 topics. */
    forumHot(): Promise<string[]>;
    postForum(post: { title?: string; text?: string; photoId?: string }): Promise<ForumPost>;
    forumPickImage(id: string, photoId: string, replace?: boolean): Promise<ForumPost>;
    replyForum(id: string, reply: { text: string; to?: string }): Promise<{ post: ForumPost; reply: ForumReply }>;
    likeForum(id: string, on?: boolean): Promise<ForumPost>;
    deleteForumReply(id: string, replyId: string): Promise<ForumPost>;
    deleteForum(id: string): Promise<boolean>;
    clearForum(): Promise<number>;
    /** 分区: the character card open in the tavern ({key, name, members}) and whether 分区 is on. */
    phoneSpace(): { key: string; name: string; members: string[]; save?: string; on: boolean; pending?: boolean; pendingReason?: string; canRetry?: boolean; canFork?: boolean };
    /** The roles as the card open now sees them: of those sharing a name, only its own. */
    rolesHere(): Route[];
    /** 查手机 snapshots, newest first; one per character. */
    listPeeks(): Promise<PeekSnapshot[]>;
    getPeek(name: string): Promise<PeekSnapshot | null>;
    /** 查手机 × 聊天 (0.9.35): the user looked into this one's phone (what: the parts opened); the next private chat is told once. */
    markPeeked(name: string, what?: string): boolean;
    deletePeek(name: string): Promise<boolean>;
    deleteChatPreset(id: string): ChatSettings;
    selectChatPreset(id: string): ChatSettings;
    /** Reply prompt with sample chat content, for the preset editor. */
    previewChatPrompt(preset?: ChatPreset): string;
    /** Empty string when the preset is valid. */
    validateChatPreset(preset: ChatPreset): string;
    /** 钱包 and 商城. */
    wallet(): Wallet;
    /** Buys a decoration once (paid from the wallet; too little left: an error with code 'BROKE'). */
    /** 宠物 (0.9.36): food from the 商城 paid with 零钱 (1–10 at a time); answers the pets as they are after. */
    buyDecoration(kind: 'bubble' | 'frame' | 'background', key: string): Wallet;
    saveGift(gift: Partial<ShopGift>): ShopGift;
    deleteGift(id: string): Wallet;
    /** The user sends a red packet ({kind, amount, text}), a transfer, or a gift ({kind: 'gift', giftId, text}): paid first, refunded if it cannot be sent. */
    sendPaid(threadId: string, message: { kind: 'redpacket' | 'transfer'; amount: string; text?: string } | { kind: 'gift'; giftId: string; text?: string }): Promise<ChatThread>;
    /** Takes (or returns) what a contact sent: red packet, transfer or gift. Money goes into the wallet, a gift into 收到的礼物. */
    takeSent(threadId: string, messageId: string, accept?: boolean): Promise<ChatThread>;
    shopCatalog(): { premium: Record<'bubble' | 'frame' | 'background', Record<string, [string, number]>>; kinds: Record<string, string>; gifts: ShopGift[]; ledgerKinds: Record<string, string> };
    saveChatOptions(patch: { pace?: boolean; defaultAvatars?: boolean; timeSync?: 'off' | 'story' | 'real'; syncFriends?: boolean; stickers?: Sticker[]; voiceText?: Partial<VoiceTextOptions>; profile?: Partial<ChatProfile>; starred?: string[]; /** null: back to the tavern's avatar */ avatars?: Record<string, AvatarChoice | null>;
        /** whose 自定义气泡 is whose (a person's own key → set id; null: as the user's) */ bubbleOf?: Record<string, string | null>;
        /** 角色专属表情包: a role's own key → their stickers (null or []: none) */ roleStickers?: Record<string, { name: string; photoId: string }[] | null>;
        /** 状态和签名 (0.9.35): a person's own key → what they set (merged; null takes it away) */ statusOf?: Record<string, { status?: string; text?: string; signature?: string } | null>;
        /** 查手机 × 聊天 (0.9.35): a person's own key → when the user looked into their phone (null: told) */ peeked?: Record<string, { at: number; what?: string } | null>;
        /** 0.9.36: 自动回复; 拍一拍后缀 by a person's own key (null: none); the pets as a whole */ autoReply?: boolean; patOf?: Record<string, string | null>; pets?: unknown;
        webSearch?: Partial<WebSearchSettings>;
        proactive?: { on?: boolean; every?: number; dailyMax?: number; /** 按现实时间主动找你 */ clock?: boolean } }): ChatSettings;
    /** 自定义气泡: a set new or changed (by id); a set taken away takes back whoever wore it. */
    saveBubbleSet(set: Partial<BubbleSet> & { me?: string; them?: string }): BubbleSet;
    deleteBubbleSet(id: string): ChatSettings;
    /** 让模型改 (tavern side): the two texts rewritten to a wish; the side not asked for comes back as it was. */
    bubbleRewrite?(options: { me: string; them: string; wish: string; side?: '' | 'me' | 'them' }): Promise<{ me: string; them: string }>;
    /** 角色专属表情包 (tavern side): one mood drawn for a role and kept as theirs; code 'PAID' until allowPaid. */
    drawRoleSticker?(options: { name: string; mood: string; wish?: string; allowPaid?: boolean; preview?: boolean }): Promise<{ name: string; photoId: string }>;
    saveContact(contact: Partial<Contact> & { name: string }): Contact;
    deleteContact(id: string): ChatSettings;
    /** Story roles (角色 App) first, then manual contacts. */
    /** This card's contacts; all: every card's (to look someone up by name). */
    chatContacts(all?: boolean): ChatContact[];
    /** A role from the 角色 App joins this card's contacts. */
    addRoleContact(name: string): ChatContact[];
    /** Messages holding these words, the newest first, with the words around each find. */
    searchChatMessages(query: string, options?: {limit?: number; around?: number; tail?: number}): Promise<{hits: {thread: string; id: string; from: string; at: number; before: string; hit: string; after: string}[]; total: number}>;
    listThreads(): Promise<ChatThreadSummary[]>;
    getThread(id: string, options?: ChatThreadWindowOptions): Promise<ChatThread | null>;
    getThreadWindow(id: string, options?: ChatThreadWindowOptions): Promise<ChatThreadWindow | null>;
    /** 重新回复的版本: another version of the chat's last round shows (the one showing is kept among them). */
    chatShowVersion(id: string, index: number): Promise<ChatThread>;
    chatUnread(): Promise<number>;
    /** watch (0.9.35): a 旁观群 — a group without the user, only looked on. crowd: a 氛围大群 allowing ambient speakers. */
    createThread(value: { type: 'dm' | 'group'; members: string[]; name?: string; watch?: boolean; crowd?: boolean; scene?: string; windowOf?: string }): Promise<ChatThread>;
    updateThread(id: string, patch: { name?: string; members?: string[]; pinned?: boolean; muted?: boolean; watch?: boolean; left?: boolean; crowd?: boolean; scene?: string; notice?: {text: string; by: string; at: number} | null; nicks?: Record<string, string | null>; story?: boolean; open?: boolean; label?: string; manage?: {action: 'invite' | 'remove' | 'silence' | 'leave' | 'rejoin'; names?: string[]; by?: string; duration?: number} }): Promise<ChatThread>;
    deleteThread(id: string): Promise<boolean>;
    /** 记忆 of a chat (an empty book when nothing is written up yet). */
    memoryBook(threadId: string): Promise<MemoryBook>;
    memoryEdit(threadId: string, nodeId: string, text: string): Promise<MemoryBook>;
    /** Deletes a summary; what it covered is sent to the model again. */
    memoryRemove(threadId: string, nodeId: string): Promise<MemoryBook>;
    memoryForget(threadId: string): Promise<void>;
    /** Assistant memory is isolated per conversation from character chats. */
    assistantMemoryBook(threadId: string): Promise<MemoryBook>;
    assistantMemoryEdit(threadId: string, nodeId: string, text: string): Promise<MemoryBook>;
    assistantMemoryRemove(threadId: string, nodeId: string): Promise<MemoryBook>;
    assistantMemoryForget(threadId: string): Promise<void>;
    /** read: the chat is on screen, so new replies do not count as unread. */
    appendChat(id: string, messages: ChatMessageInput[], options?: { read?: boolean }): Promise<ChatThread>;
    /** 删除好友: the chat is put away and later messages from them arrive as 好友申请. */
    unfriend(name: string): Promise<ChatThread>;
    /** Adds a deleted contact back, with their 好友申请 as messages. */
    refriend(threadId: string): Promise<ChatThread>;
    /** 黑名单: the chat stays, what they send is held as 拦截记录, a 好友申请 waits. */
    blockContact(name: string): Promise<ChatThread>;
    unblockContact(threadId: string): Promise<ChatThread>;
    /** The contacts blocked here: left out of 朋友圈 both ways. */
    blockedNames(): Promise<string[]>;
    /** 衣柜 here (this card's, with 分区): clothes and outfits, newest first, and what each owner wears ('me' or 'role:名字'). */
    wardrobeCardKey?(): string;
    wardrobe(owner?: string): Promise<{ items: WardrobeItem[]; sets: WardrobeSet[]; wears: WardrobeWear[]; categories: string[]; candidates: {owner:string; refs:string[]}[] }>;
    exportWardrobePack(ids?: string[]): Promise<Blob>;
    previewWardrobePack(file: Blob): Promise<WardrobePackPreview>;
    importWardrobePack(file: Blob, options?: {overwrite?: boolean; expected?: WardrobePackPreview}): Promise<{added:number; replaced:number}>;
    editWardrobeCategory(options: {old?:string; name?:string; remove?:boolean; deleteItems?:boolean; expectedCount?:number; order?:string[]}): Promise<string[]>;
    setWardrobeCandidate(owner: string, id: string, on: boolean): Promise<void>;
    saveWardrobeItem(item: Partial<WardrobeItem> & { owner: string; keepNaiTags?: boolean }): Promise<WardrobeItem>;
    saveWardrobeSet(set: Partial<WardrobeSet> & ({id: string} | {owner: string; description: string})): Promise<WardrobeSet>;
    deleteWardrobe(ids: string[]): Promise<boolean>;
    /** 穿上 (from: 'phone', told to the next story reply once) or what the story changed (from: 'story'). */
    setWardrobeWear(wear: { owner: string; text?: string; from?: 'phone' | 'story'; items?: string[]; setId?: string; tags?: string; pieces?: WardrobePiece[]; layering?: string; remove?: string }): Promise<WardrobeWear | null>;
    clearWardrobeWear(owner: string): Promise<boolean>;
    theaters(): Promise<Theater[]>;
    saveTheater(doc: Partial<Theater>): Promise<Theater>;
    deleteTheater(ids: string[]): Promise<boolean>;
    /** A 好友申请 from someone deleted or blocked: accepted (friends again) or turned down. */
    sendChatRecording(threadId: string, value: {id: string; duration: number; text: string; blob: Blob; quote?: ChatMessage['quote']}): Promise<ChatThread>;
    getChatRecording(threadId: string, recordingId: string): Promise<Blob | null>;
    answerFriendRequest(threadId: string, accept: boolean, options?: {reason?: string; expected?: {at: number; text: string; count: number}}): Promise<ChatThread>;
    deleteChatMessages(id: string, ids: string[]): Promise<ChatThread>;
    /** {state, openedBy} for a red packet or transfer, or {recall: true} to withdraw a message. */
    updateChatMessage(id: string, messageId: string, patch: { text?: string; translation?: string; state?: string; openedBy?: string; recall?: boolean; photoId?: string; imageTags?: string; imageVersions?: string[] }): Promise<ChatThread>;
    recordLifeEvent(event: { kind?: string; scope?: 'direct' | 'public' | 'private'; actors?: string[]; text: string; dedupKey?: string }): Record<string, any> | null;
    listLifeEvents(limit?: number): Array<Record<string, any>>;
    clearLifeEvents(): boolean;
    journalDrawRequest(options?: { target?: 'hero' | 'character' | 'item'; name?: string; appearance?: string; wear?: string; desc?: string; extra?: string; seed?: number }): Record<string, any>;
    markThreadRead: { (id: string, options: { upTo?: string | null; receiptOnly: true }): Promise<Pick<ChatThread, 'id' | 'unread'>>; (id: string, options?: { upTo?: string | null; receiptOnly?: false }): Promise<ChatThread>; };
    /** Plays a voice message through the normal player. */
    /** Plays one voice line, or several in a row (a voicemail). */
    speak(line: SpokenLine | SpokenLine[]): Promise<void> | void;
    /** 重新配音: the line's kept audio is let go and it plays again, made anew. */
    retakeVoice(line: SpokenLine): Promise<void>;
    /** The voice tag format voice messages use (the active voice preset's format). */
    voiceFormat(): string;
    /** Synthesizes a single Bookshelf novel read-aloud segment (Companion Edge-TTS or configured role/narration engine). */
    synthesizeBookSpeech(input: { text: string; role?: string; narration?: boolean; emotion?: string; speed?: number; edgeVoice?: string }): Promise<{ blob: Blob | null; engine: string; free: boolean; fromCache: boolean; useSystemSpeech: boolean; systemVoice?: string; rate?: number }>;
    /** Reports how many voiced lines already hit AudioCache vs require fresh synthesis (for call replay cost notice). */
    voiceCacheStats(lines: { role: string; text: string; translation?: string; emotion?: string }[]): Promise<{ total: number; cached: number; uncached: number; paidUncached: number }>;
}

export interface LatestMessage { id: number; lines: ParsedDialogueLine[]; }
/** Installed-panel API: facade plus actions that access the current SillyTavern chat. */
export interface BackendAPI extends Omit<BackendFacade, 'exportBackup'> {
    /** The installed bridge supplies its own version; the raw backend facade takes (parts, version, options). */
    exportBackup(parts: string[], options?: {password?: string; skipMissing?: boolean}): Promise<{blob: Blob; name: string; skipped?: {path: string; owner: string}[]}>;
    chatReroll(threadId: string): Promise<ChatThread>;
    chatCancel(threadId: string): void;
    callReplay(index: number): Promise<void>;
    callLevel(): number;
    theaterRefineCast(prompt: string | Array<{ role: string; content: string }>): Promise<string>;
    soundState(): {ambience: string; waiting: string; running: boolean; making: string[]};
    soundListen(id: string): Promise<boolean>;
    soundTakeListen(key: string, blob: Blob): Promise<boolean>;
    soundPrompt(input: {text: string; mode?: 'english' | 'apply'; hint?: string}): Promise<string>;
    soundStopAmbience(): void;
    takeThread(): string | null;
    takeApp(): string | null;

    /** Closes the settings panel; it does not dispose the backend or stop audio. */
    close(): void;
    /** id is -1 when there is no readable assistant dialogue. */
    latest(): LatestMessage;
    /** Last selected story reply, falling back to the newest voiced reply. Revision changes with its chat/message/swipe.
     * Playback completion and stop keep the selection; editing, deleting or switching chats invalidates it. */
    currentDialogue(): LatestMessage & { revision: number; resumeAt?: number };
    /** Readable story replies, newest first; tokens validate the chat/message/swipe when selecting. */
    listDialogueReplies(): Array<{id: number; token: string; name: string; count: number; preview: string}>;
    /** Selects without generating audio. A different reply stops the previous playback. */
    selectDialogue(messageId: number, token: string): LatestMessage & {revision: number};
    /** Saved Chat Completion presets copied into the Assistant, without selecting them in the tavern. */
    assistantPresets(): Promise<Array<{ id: string; name: string; entries: Array<{ id: string; title: string; text: string; enabled: boolean; role: MessageRole; marker: boolean; position: number; depth: number; order: number }> }>>;
    assistantReasoningFormat(): {prefix: string; suffix: string};
    assistantDisplay(text: string, role: string, depth: number): string;
    assistantContext(): Promise<{ available: boolean; count: number; label: string; reason?: string; last?: { included: number; total: number; tokens: number; budget: number; truncated: boolean } }>;
    /** Appends a user message then replies. Omit text to retry a pending user message without duplicating it. */
    assistantReply(threadId: string, text?: string, options?: {allowPaid?: boolean; continueFrom?: string}): Promise<AssistantThread>;
    assistantReroll(threadId: string, messageId: string, options?: {allowPaid?: boolean; continueFrom?: string}): Promise<AssistantThread>;
    /** 重新绘制 a reply's picture from the same 出图块; its words stay (a new version of the reply). */
    assistantRedraw(threadId: string, messageId: string, options?: {allowPaid?: boolean}): Promise<AssistantThread>;
    assistantReadFiles(files: File[], options?: {chat?: boolean}): Promise<AssistantAttachment[]>;
    assistantProgress(threadId: string): {id: string; threadId: string; rerollId: string; startedAt: number; phase: 'waiting' | 'thinking' | 'responding' | 'prompting' | 'drawing'; text: string; meta: Partial<AssistantMeta>} | null;
    assistantBusy(threadId: string): boolean;
    assistantCancel(threadId: string): void;
    /** Saved SillyTavern Connection Manager profiles available for routing custom text presets through the tavern backend. */
    tavernConnectionProfiles?(): { available: boolean; profiles: Array<{ id: string; name: string; api: string; model: string }> };
    /** 画这张 on an 出图块 card in a reply: draws it as written, into a new reply. */
    assistantDrawBlock(threadId: string, block: string, options?: {allowPaid?: boolean}): Promise<AssistantThread>;
    /** Omit lineIndex to play the whole message. Generation requires an explicit user action. */
    play(messageId: number, lineIndex?: number): void;
    /** Latest chat messages, newest first, for choosing where to insert a picture. */
    recentMessages(limit?: number): Array<{ id: number; name: string; user: boolean; preview: string }>;
    /** Uploads an album photo to the tavern and attaches it to the message. */
    insertImage(messageId: number, photoId: string): Promise<{ id: number; url: string }>;
    /** Asks the chat model for picture tags describing the latest scene. */
    /** people: registered names the model put in the picture (the drawing app adds them with their looks). */
    suggestPrompt(): Promise<{ prompt: string; people: string[]; /** NovelAI: tokens the line holds, and the room it had */ tokens?: number; budget?: number }>;
    /** 帮我写: a prompt line for a picture the user describes in a few words; cast: names of the people in it. */
    /** The active tavern user's persona description for a self portrait. */
    chatDrawPersona(): string;
    writePrompt(idea: string, cast?: string[], options?: { explicitCast?: boolean; describedLook?: string }): Promise<{ prompt: string; people: string[]; /** NovelAI: tokens the line holds, and the room it had */ tokens?: number; budget?: number }>;
    /** Pictures stored in the open tavern chat. */
    chatPictureStats(): { count: number };
    /** Plans the pictures of the newest character reply again and queues them. */
    planLatestPictures(): Promise<boolean>;
    /** 回复后单独配音: voices the newest reply again; how many lines were voiced. */
    planLatestVoice?(): Promise<number>;
    /** Restore missing plain text with a delivery receipt from the latest tagged reply in this chat. */
    restoreLatestPhoneText?(): Promise<number>;
    /** Deletes every picture of the open chat from the tavern; their tags show "点击生成" again. */
    clearChatPictures(): Promise<{ count: number; failed: number }>;
    /** A picture the chat asked to open in the drawing app, if any. */
    takeDraw(): (DrawInput & { tag?: string; seed?: number }) | null;
    /** Generates the contacts' next messages with the tavern's connected model and stores them. */
    summarizeReading(prompt:Array<{role:string;content:string}>): Promise<string>;
    readingReply(options: {sources: ReadingSources; companion:string; reading:string; memoryText?:string; messages:Array<{from:string;text:string;photoId?:string}>; blob?:Blob|null}): Promise<string>;
    readingNote(options: {sources?: ReadingSources; companion: string; reading: string; blob?: Blob | null}): Promise<string>;
    chatReply(threadId: string, options?: {reading?: string; sources?: ReadingSources; pageKey?: string}): Promise<ChatThread>;
    /** Draws a contact's photo from its tags (allowPaid: even when it costs Anlas); resolves to the photo id. */
    chatDrawPhoto?(threadId: string, messageId: string, allowPaid?: boolean): Promise<string | null>;
    /** Prepares chat messages to be injected once into the next story reply. */
    chatBring(threadId: string, messageIds: string[]): Promise<{ threadId: string; name: string; count: number; text: string; ids: string[]; replaced: number }>;
    chatPendingBring(): { threadId: string; name: string; count: number } | null;
    chatCancelBring(): Promise<void>;
    /** Current effective story clock info (live floor detection or manual override). */
    storyClockInfo?(): { time: string; floor: number; manual: boolean; locked?: boolean; snippet?: string; detectedTime: string; detectedFloor: number; detectedSnippet?: string };
    /** Sets or clears (empty string) a per-chat manual story time override (optionally locked across new floors). */
    setManualStoryTime?(value: string, options?: { locked?: boolean }): { time: string; floor: number; manual: boolean; locked?: boolean; snippet?: string; detectedTime: string; detectedFloor: number; detectedSnippet?: string };
    /** Active phone friend/block relations eligible for injection into the current story prompt. */
    storyFriendsStatus?(): { enabled: boolean; items: Array<{ threadId: string; name: string; by: string; blocked: boolean; refused: number; reason: string; accepted: number }> };
    /** True while a reply for this chat is being generated. */
    chatTyping(threadId: string): boolean;
    /** 发送好友申请 to a contact who deleted the user: the contact decides (one model request). */
    chatAskFriend(threadId: string, text: string): Promise<{ accepted: boolean; thread: ChatThread }>;
    /** Whether photos the user sends reach the chat's model as pictures (else only their words). */
    chatSeesPictures?(): Promise<boolean>;
    musicStatus(): MusicStatus;
    /** Plays a list (the 歌单, search results) from one of its songs; which: the kind of list, for the music to go on with after a song the story picks. */
    musicPlayList(list: MusicTrack[], at?: number, which?: string): Promise<void>;
    /** Plays the whole 歌单 ('library'), 正文点的歌 ('heard'), both ('mixed'), or a 歌单 the user made ('playlist:…', with
     *  '+heard' for it and 正文点的歌 together); from a song at random with 随机播放. */
    musicPlayFrom?(which: string): Promise<void>;
    /** 顺序播放, 随机播放 or 单曲循环. */
    musicMode?(mode: 'order' | 'shuffle' | 'one'): void;
    /** Plays one song; a song given only by name is looked up in the 歌单, then the sources. */
    musicPlay(track: MusicTrack): Promise<void>;
    musicToggle(): Promise<void>;
    musicNext(): Promise<void>;
    musicPrev(): Promise<void>;
    musicStop(): void;
    musicSeek(seconds: number): void;
    /** 音乐定时关闭（0/'off' 关闭，'track' 播完当前这首暂停，正整数分钟定时暂停）。 */
    musicSleepTimer?(option: number | 'off' | 'track'): { mode: 'off' | 'timer' | 'track'; endsAt: number; remainingMs: number; minutes: number };
    /** 纯本地零 Token 批量读取人物简介（自定义简介、剧情档案、人设/角色卡、世界书匹配）。 */
    contactBriefs?(names: string[]): Promise<Record<string, { name: string; bio: string; headline: string; persona: string; cardText: string; storySummary: { fields: Array<{ label: string; value: string }>; relations: string[] } | null; loreEntries: Array<{ book: string; title: string; text: string }> }>>;
    /** 纯本地零 Token 读取单个人物简介。 */
    contactBrief?(name: string): Promise<{ name: string; bio: string; headline: string; persona: string; cardText: string; storySummary: { fields: Array<{ label: string; value: string }>; relations: string[] } | null; loreEntries: Array<{ book: string; title: string; text: string }> }>;
    /** New 朋友圈 posts from the characters (one model request). */
    momentsRefresh(): Promise<MomentPost[]>;
    /** 衣柜 (tavern side): a piece's photo recognized by a model that sees; an outfit put together; a 试穿图 drawn (code 'PAID' with prompt until allowPaid). */
    wardrobeInspect?(options: {photoId?: string; photoIds?: string[]; blob?: Blob; blobs?: Blob[]}): Promise<Pick<WardrobeItem, 'name' | 'category' | 'description'>>;
    wardrobeRecognizeBatch?(ids: string[]): Promise<string[]>;
    wardrobeRecognize(itemId: string, options?: {onlyEmpty?: boolean}): Promise<WardrobeItem>;
    wardrobeSuggest(options: { owner: string; mode?: 'closet' | 'free'; wish?: string; itemIds?: string[]; includeItems?: false }): Promise<string>;
    wardrobeSuggest(options: { owner: string; mode?: 'closet' | 'free'; wish?: string; itemIds?: string[]; includeItems: true }): Promise<{text:string; items:string[]}>;
    /** 存成一套: designed freely, split into pieces that go into the 衣柜 first; the same words kept again come back with again. */
    wardrobeSaveOutfit(options: { photoId?: string; owner: string; text: string; mode?: 'closet' | 'free'; itemIds?: string[]; pieces?: WardrobePiece[]; tags?: string; recordedAt?: number }): Promise<{ set: WardrobeSet; added: number; again: boolean }>;
    wardrobeTryOn(options: { owner: string; text: string; tags?: string; allowPaid?: boolean }): Promise<string>;
    wardrobeDrawItems?(options: {ids: string[]; allowPaid?: boolean}): Promise<{count: number; error: string}>;
    wardrobeDrawItem(options: { id: string; allowPaid?: boolean }): Promise<WardrobeItem>;
    /** Who is in the story just now, as 衣柜 owners ('me', 'role:<name>'): they stay in the row of faces when there are many. */
    wardrobePresent?(): string[];
    wardrobeStorySettings?(enabled?: boolean): Promise<{available:boolean; enabled:boolean}>;
    /** 生成器 (host-generator.js): the card open now, what is being written, and each kind's request. */
    generatorCard(): { name: string; group: boolean; messages: number; greetingOnly: boolean };
    generatorBusy(): string;
    generatorOpening(form: { mode?: 'random' | 'brief'; brief?: string; focus?: string; length?: string; before?: string; wish?: string }): Promise<string>;
    generatorWriteOpening(text: string, options?: { append?: boolean }): Promise<{ how: 'swipe' | 'append' | 'ask'; index?: number; messages?: number }>;
    generatorPersona(form: { wish?: string; length?: string }): Promise<{ name: string; description: string }>;
    generatorSavePersona(value: { name: string; description: string }): Promise<{ avatarId: string; name: string }>;
    generatorUsePersona(avatarId: string): Promise<void>;
    generatorDirections(form: { wish?: string }): Promise<GeneratorDirection[]>;
    generatorSteer(direction: GeneratorDirection | null): GeneratorDirection | null;
    generatorSteering(): GeneratorDirection | null;
    generatorTheater(form: { kind?: 'script' | 'card' | 'custom'; source?: 'story' | 'card'; length?: string; wish?: string; focus?: string }): Promise<Theater>;
    generatorPlay(id: string): Promise<unknown>;
    /** Friends react to the user's post. */
    momentsReact(id: string): Promise<MomentPost>;
    /** Answers to the user's comment. */
    momentsReply(id: string, commentId: string): Promise<MomentPost>;
    /** Draws a post's picture; allowPaid lets it spend Anlas. */
    /** Draws a post's picture (again); tags: changed tags, kept for next time. The pictures before stay as versions. */
    momentsDrawImage(id: string, allowPaid?: boolean, tags?: string): Promise<string | null>;
    /** Selects one moment to carry once into the next story reply. */
    momentsBring(id: string): Promise<{ postId: string; space: string; text: string }>;
    /** Currently pending moment to be carried into the next story reply, if any. */
    momentsPendingBring(): { postId: string; space: string; text: string } | null;
    /** Cancels a pending moment carry-over. */
    momentsCancelBring(): boolean;
    /** True while a 朋友圈 request is running. */
    momentsBusy(): boolean;
    /** The call going on (or just ended), null when there is none. */
    callStatus(): CallState | null;
    /** Calls a contact; they pick up after a few rings. */
    callDial(name: string): CallState;
    /** Answers the ringing incoming call. */
    callAnswer(): CallState;
    /** Declines a ringing call (or cancels the user's own). */
    callDecline(): Promise<CallState | null>;
    /** Hangs up (or cancels while it rings); the call is kept in the private chat. */
    callHangup(): Promise<CallState | null>;
    /** Says something in the call. Only puts the words in the call; the contact answers on callReply(). */
    callSay(text: string): Promise<CallState | null>;
    /** The contact answers everything said so far (goes on talking when the user said nothing), aloud. */
    callReply(): Promise<void>;
    /** Asks the contact again after a turn failed. */
    callRetry(): Promise<void>;
    /** The tavern's own avatar pictures: the current persona's, and each character card's by name (URLs). */
    tavernAvatars(): { me: string; characters: Record<string, string> };
    /** 论坛: new posts and the 热搜; replies to the user's post; answers to the user's reply. */
    forumRefresh(): Promise<ForumPost[]>;
    forumReact(id: string): Promise<ForumPost>;
    forumReply(id: string, replyId: string): Promise<ForumPost>;
    forumDrawImage(id: string, allowPaid?: boolean, tags?: string): Promise<string | null>;
    forumBusy(): boolean;
    /** 查手机: looks into a character's phone (a new snapshot). */
    /** keep: 接着上次看 — only what is new since last time, put onto the phone as last seen. */
    peekLook(name: string, keep?: boolean): Promise<PeekSnapshot>;
    /** 写歌: the text model writes the words and the style. */
    songWrite(form: SongForm): Promise<SongDraft>;
    songRewrite(id: string, wish: string): Promise<SongDraft>;
    songWriteFor(threadId: string, form: SongForm): Promise<SongDraft>;
    songBusy(): boolean;
    /** 立即整理: writes up what is due in the chat's memory; resolves with how many summaries were written. */
    memoryTidy(threadId: string): Promise<number>;
    memoryStatus(threadId: string): MemoryStatus;
    assistantMemoryTidy(threadId: string): Promise<number>;
    assistantMemoryStatus(threadId: string): MemoryStatus;
    /** The extension prompts injected now (other plugins'), to pick which hold story memory; name: a known memory plugin. */
    storyExactInfo(preset?: object): Promise<{available: boolean; reason: string; presetName?: string; entries: Array<{id: string; title: string; text: string}>}>;
    storySources(): Array<{ key: string; name: string; chars: number; preview: string; picked: boolean; text?: string; position?: number; depth?: number; role?: number }>;
    /** 剧情 App (host-story.js): snapshot, activation, summaries, drafts, facts, vector recall, prompt inspection, settings. */
    storyReady?(): Promise<boolean>;
    storySnapshot?(): Record<string, any>;
    storyActivate?(mode?: 'global' | 'auto' | 'tagged' | 'manual' | { mode?: 'global' | 'auto' | 'tagged' | 'manual'; autoActivateNewChats?: boolean }): Promise<Record<string, any>>;
    storyApplyMode?(mode: 'auto' | 'tagged' | 'manual'): Promise<Record<string, any>>;
    storyDisable?(): Promise<Record<string, any>>;
    storySaveSettings?(patch: Record<string, any>): Promise<Record<string, any>>;
    storySavePreset?(options: { id?: string; name?: string; asGlobal?: boolean; styleOnly?: boolean; prompts?: Record<string, string> }): Promise<Record<string, any>>;
    storyApplyPreset?(options: { id: string; asGlobal?: boolean; styleOnly?: boolean }): Promise<Record<string, any>>;
    storyDeletePreset?(id: string): Promise<Record<string, any>>;
    storyScan?(): Promise<Record<string, any>>;
    storyPreviewGeneration?(options?: { kind?: 'stage' | 'epic'; targetConfig?: Record<string, any> }): Record<string, any>;
    storyGenerate?(options?: { kind?: 'stage' | 'epic' | 'turn'; targetConfig?: Record<string, any>; mode?: string; batch?: boolean; from?: number; to?: number; count?: number; range?: string; includeCovered?: boolean; validOnly?: boolean; sourceMode?: string }): Promise<Record<string, any>>;
    storyPreviewTags?(rules: Record<string, string>): Record<string, any>;
    storySendPlan?(): string;
    storyTestModel?(kind: string): Promise<boolean>;
    storyFetchModels?(options?: { kind?: 'llm' | 'queryRewrite' | 'embedding' | 'rerank'; baseUrl?: string; apiKey?: string; viaTavern?: boolean; reuse?: boolean; embeddingProvider?: string }): Promise<{ models: string[]; recommended: string[]; notice: string }>;
    storyPreviewBackfill?(options?: { chatToken?: string; mode?: 'missing' | 'backfill'; range?: string; batchSize?: number; maxChars?: number }): Record<string, any>;
    storyBackfill?(options?: { chatToken?: string; planKey?: string; mode?: 'missing' | 'backfill'; range?: string; batchSize?: number; maxChars?: number }): Promise<Record<string, any>>;
    storyImportExternal?(options: { chatToken?: string; text: string; title?: string; range?: string; splitMode?: 'auto' | 'single'; maxChunkChars?: number; consolidateFacts?: boolean }): Promise<Record<string, any>>;
    storyReviewDraft?(options: { id?: string; action: 'apply' | 'applyValid' | 'applyAll' | 'discard' | 'discardAll' | 'edit' | 'reparse' | 'regenerate'; content?: string }): Promise<Record<string, any>>;
    storyQueueAction?(options: { action: 'pause' | 'resume' | 'stop' | 'retry' | 'reparse' | 'remove' | 'clearFinished'; taskId?: string }): Promise<Record<string, any>>;
    storyEditSummary?(options: { hash: string; title?: string; content?: string }): Promise<Record<string, any>>;
    storyCarryOverNewChat?(options?: { includeFacts?: boolean; includeSummaries?: boolean; includeJournal?: boolean; keepRecentMessages?: number; uncoveredMode?: 'carry' | 'stage'; summarizePending?: boolean; maxFloor?: number | null }): Promise<Record<string, any>>;
    storyPackCarryOver?(options?: { includeFacts?: boolean; includeSummaries?: boolean; includeJournal?: boolean; uncoveredMode?: 'carry' | 'stage'; crossStage?: boolean; maxFloor?: number | null }): Promise<Record<string, any>>;
    storyApplyCarryOver?(options?: { includeSummaries?: boolean; includeFacts?: boolean; includeJournal?: boolean; crossStage?: boolean; mode?: 'auto' | 'merge' | 'replace'; alignCharacterName?: boolean; keepCapsule?: boolean }): Promise<Record<string, any>>;
    storyClearCarryOver?(): Promise<Record<string, any>>;
    storyDeleteSummary?(options: { hash?: string; hashes?: string[] }): Promise<Record<string, any>>;
    storyUndoSummary?(): Promise<Record<string, any>>;
    storyHideFloors?(options: { action: 'hideCovered' | 'hideBeforeRecent' | 'restoreAll' | 'restoreAuto' | 'rangeHide' | 'rangeRestore'; preserveRecent?: number; range?: string }): Promise<Record<string, any>>;
    storyConsolidateFacts?(options?: { deep?: boolean; inspect?: boolean }): Promise<Record<string, any>>;
    storySaveFactCard?(card: Record<string, any>): Promise<Record<string, any>>;
    storyDeleteFactCard?(id: string): Promise<Record<string, any>>;
    storyMergeFactCards?(targetId: string, sourceId: string): Promise<Record<string, any>>;
    storyResolveFactConflict?(id: string, choice: 'accept' | 'keep'): Promise<Record<string, any>>;
    storyResolveAllFactConflicts?(choice: 'accept' | 'keep'): Promise<Record<string, any>>;
    storyUndoFacts?(): Promise<Record<string, any>>;
    storyFactCardHistory?(id: string): Array<Record<string, any>>;
    storyImportLegacyFacts?(): Promise<Record<string, any>>;
    storyVectorIndex?(options?: { rebuild?: boolean; hierarchyOnly?: boolean }): Promise<Record<string, any>>;
    storyVectorSearch?(query?: string): Promise<{ query: string; hits: Array<Record<string, any>> }>;
    storyLocalSearch?(query?: string): { query: string; hits: Array<Record<string, any>>; localDirectSearch: boolean };
    storyGetCardDossier?(cardId: string): Record<string, any> | null;
    storyToggleArchiveBookmark?(options?: Record<string, any>): Promise<Record<string, any>>;
    storySetArchiveMotif?(options?: Record<string, any>): Promise<Record<string, any>>;
    storyGetSummaryVeins?(summaryHash: string, options?: { maxFloor?: number; perspective?: string | { mode: string; character?: string } }): Record<string, any> | null;
    storyRejectVeinLink?(linkId: string, options?: { reason?: string }): Promise<Record<string, any>> | Record<string, any>;
    storyCorrectVeinLink?(linkId: string, patch: { type?: string; status?: 'confirmed' | 'tentative'; evidence?: string; reason?: string }): Promise<Record<string, any>> | Record<string, any>;
    storyInspectPrompt?(): Record<string, any>;
    /** Full-prompt Context X-Ray / Token Checkup (works even when Story memory is off). */
    inspectContextXray?(): Record<string, any>;
    storyGetFloor?(floor: number): { floor: number; name: string; isUser: boolean; hidden: boolean; text: string } | null;
    storyScrollFloor?(floor: number): boolean;
    storyEconomyInspector?(): Record<string, any>;
    storyEconomyCommit?(input?: Record<string, any>, options?: Record<string, any>): Promise<Record<string, any>>;
    storyEconomyRetract?(eventId: string, options?: Record<string, any>): Promise<Record<string, any>>;
    storyEconomySetLock?(fieldKey: string, locked?: boolean, options?: Record<string, any>): Promise<Record<string, any>>;
    storyEconomyResolvePending?(pendingId: string, options?: Record<string, any>): Promise<Record<string, any>>;
    storyEconomyExport?(): Record<string, any>;
    storyEconomyImport?(payload: unknown): Promise<Record<string, any>>;
    storyExportConfig?(): string;
    storyImportConfig?(json: string): Promise<Record<string, any>>;
    /** 手账 App (host-journal.js): RPG HUD snapshot, queued one-shot story actions, manual entries, world calendar, on-demand extract & floor jump. */
    journalSnapshot?(): Promise<Record<string, any>>;
    journalSetAction?(options: { kind: 'item' | 'place' | 'quest' | 'calendar' | 'plotline' | 'invite' | 'timeskip'; label: string; note?: string; remove?: boolean }): Array<{ id: string; kind: 'item' | 'place' | 'quest' | 'calendar' | 'plotline' | 'invite' | 'timeskip'; label: string; note?: string; at?: number }>;
    journalClearActions?(): Array<Record<string, any>>;
    journalSaveManual?(payload: Record<string, any>): Promise<Record<string, any>>;
    journalDeleteManual?(kind: string, id: string): Promise<Record<string, any>>;
    journalSetItemPhoto?(itemName: string, photoId?: string): Promise<Record<string, any>>;
    journalSetChatSync?(enabled?: boolean): boolean;
    journalExtractFromStory?(): Promise<Record<string, any>>;
    journalCalendarSaveConfig?(patch: Record<string, any>): Promise<Record<string, any>>;
    journalCalendarAdvance?(options?: { periods?: number; days?: number; queueToStory?: boolean }): Promise<Record<string, any>>;
    journalCalendarSaveSchedule?(item: Record<string, any>): Promise<Record<string, any>>;
    journalCalendarDeleteSchedule?(id: string): Promise<Record<string, any>>;
    journalCalendarToggleSchedule?(id: string): Promise<Record<string, any>>;
    journalCalendarSavePlotline?(item: Record<string, any>): Promise<Record<string, any>>;
    journalCalendarDeletePlotline?(id: string): Promise<Record<string, any>>;
    journalCalendarSaveInvite?(item: Record<string, any>): Promise<Record<string, any>>;
    journalCalendarUpdateInvite?(id: string, patch?: Record<string, any>): Promise<Record<string, any>>;
    journalCalendarDeleteInvite?(id: string): Promise<Record<string, any>>;
    journalCalendarSaveDateNote?(dateKey: string, note?: string): Promise<Record<string, any>>;
    journalCalendarRollEvents?(options?: { useAi?: boolean }): Promise<Array<Record<string, any>>>;
    journalCalendarAiSetup?(): Promise<Record<string, any>>;
    journalJumpFloor?(floor: number): boolean;
    peekBusy(): boolean;
    /** Draws one album photo of a character's phone with NovelAI; allowPaid when it would cost Anlas. */
    /** index 'wallpaper' draws the wallpaper. */
    peekDraw(name: string, index: number | 'wallpaper', allowPaid?: boolean, options?: { prompt?: string; version?: string; replacement?: string; expected?: { id: string; at: number; text: string; tags: string } }): Promise<string>;
    /** The World Info books turned on now (global, character, chat, persona) with their entries that are on, for picking
     *  what the phone leaves out. Entry ids are "book#uid". */
    /** extra: books the phone alone reads (listed with from 只给手机 when the tavern has them off). */
    loreBooks(options?: { full?: boolean; extra?: string[] }): Promise<Array<{ name: string; from: string[]; entries: Array<{ id: string; title: string; keys: string[]; constant: boolean; content?: string; preview: string }> }>>;
    /** Every book the tavern has (for picking ones the phone alone reads). */
    loreNames(): Promise<string[]>;
    /** 试一句: what the phone's scan takes for a chat (as its next reply would scan it) and a line more, or for a line alone;
     *  preset: the chat preset being edited (what it leaves out). Each entry not taken says why. */
    loreTry(input?: { threadId?: string; text?: string; preset?: Partial<ChatPreset> }): Promise<{
        depth: number; scanned: string[]; budget: { tokens: number; size: number; percent: number; cap: number };
        kept: Array<{ book: string; title: string; why: string; chars: number }>;
        over: Array<{ book: string; title: string; why: string; chars: number }>;
        others: Array<{ book: string; title: string; why: string }>;
    }>;
    /** On a computer the phone is a floating window beside the story (false when it is full screen). */
    panelFloating(): boolean;
    /** Moves the floating phone by its top bar, in screen coordinates; 'reset' puts it back at the right edge. */
    panelDrag(phase: 'start' | 'move' | 'end' | 'reset', screenX?: number, screenY?: number): boolean;
    /** Switches the floating phone to the next size and returns its name (小 / 中 / 大). */
    panelSize(): string;
    panelSizeName(): string;
    /** 画画 全屏: the floating phone fills the whole window (true), or goes back; returns whether it is opened up. */
    panelFull(on: boolean, source?: 'image'): boolean;
    /** 视觉小说: opens the stage over the tavern page, from the latest reply, the first message or a message id. */
    vnStart(from: 'latest' | 'first' | number): Promise<boolean>;
    /** 绘本 (host-book.js): the open chat; its story from `from` to `to` as steps (core/vn.js storySteps, whole lines); the text model's answer; a page read aloud (resolves when read; false: nothing on it can be read); a page's sound by line for an export (null: not keepable); whether the 旁白 can be read / kept. */
    bookInfo?(): { chat: string; title: string; length: number; user: string; roles?: string[] };
    bookSource?(from?: number, to?: number): { chat: string; title: string; length: number; user: string; from: number; to: number; messages: Array<{ id: number; user: boolean; name: string; steps: Array<{ kind: 'say' | 'narrate' | 'bg'; text?: string; role?: string; emotion?: string; line?: number; part?: number; url?: string; user?: boolean }> }> };
    bookMessages?(): Array<{id:number; name:string; preview:string}>;
    bookReferences?(options: {chat?:string; range?:[number,number] | null; names?:string[]; persona?:boolean; world?:boolean; skipBooks?:string[]; skipEntries?:string[]; extraBooks?:string[]; script?:string}): Promise<string>;
    bookWrite?(system: string, user: string, options?: { length?: number }): Promise<string>;
    bedtimeCreate(form: {role: string; world?: boolean; plot?: 'story'|'independent'; extraBooks?: string[]; skipBooks?: string[]; skipEntries?: string[]; kind?: string; minutes?: number | string; wish?: string; sourceId?: string; chapter?: number | string; paragraph?: number | string}): Promise<Book>;
    bedtimeRoles(): Array<{name: string; persona?: string}>;
    bedtimeSource(id: string, chapter?: number): Promise<{title: string; chapter: number; chapters: string[]; paragraphs: string[]}>;
    bedtimeStatus(): {playing: boolean; busy: boolean; id: string; index: number; text: string};
    bedtimeMix(options: {effects?: boolean; song?: string}): Promise<void>;
    bedtimePlay(id: string, options?: {timer?: number; song?: string; effects?: boolean}): Promise<void>;
    bedtimeStop(): void;
    bedtimeAudio(id: string): Promise<Blob[]>;
    bookRead?(lines: BookLine[], onLine?: (index: number) => void): Promise<boolean>;
    /** 绘本: a page's ambience ('ambience', looping until another or 停), a sound ('sfx'), or 'stop' — from the 音效 library while 音效 is on (false: off). */
    bookSound?(kind: 'ambience' | 'sfx' | 'stop', name?: string): Promise<boolean>;
    /** 绘本: the names in the 音效 library, for the text model to choose a page's sound from (empty while 音效 is off). */
    bookSounds?(): Promise<{ ambience: string[]; sfx: string[] }>;
    bookAudio?(lines: BookLine[]): Promise<Array<Blob | null>>;
    bookNarration?(): { kept: boolean; readable: boolean };
    /** 绘本 opened over the whole tavern page at sheet `at` (0 the cover, then the spreads; book-stage.js; the phone is put away). */
    bookStage?(id: string, at?: number): Promise<boolean>;
    /** 大游戏: opens a game over the whole tavern page (the phone closes); only in the tavern. */
    gameStart?(name: 'antarctic'): boolean;
    /** Keeps a 立绘 (PNG) as a tavern image for a character; null takes it away. Resolves to its path. */
    /** A new picture (in place of the one in use, or with add joining its group); use / drop / mix within a group; dropOutfit. */
    vnSprite(name: string, blob: Blob | null, options?: { look?: string; outfit?: string; seed?: number; add?: boolean; use?: string; drop?: string; mix?: boolean; dropOutfit?: boolean }): Promise<string>;
    /** The 形象 each character wears in the open chat: {name: outfit id}. */
    vnWear(): Record<string, string>;
    vnSetWear(name: string, outfit: string): Record<string, string>;
    /** A character's 模型: a .vrm or a Live2D .zip (kept in the tavern) joins their models and is put on; use: which one they stand as ('' = 立绘); remove: that one goes; else how it stands. id: which one (default: in use). */
    /** 模型的动作文件 (.vrma, for every VRM character): a new one joins them; else rename / give words to / remove the one with id. */
    vnMoveFile?(blob: Blob | null, options?: { id?: string; label?: string; words?: string | string[]; remove?: boolean }): Promise<VnMoveFile[]>;
    vnModel?(name: string, blob: Blob | null, options?: { id?: string; use?: string; remove?: boolean; acts?: Record<string, string[]>; frame?: 'half' | 'full' | 'face'; zoom?: number; lift?: number; map?: Record<string, { expression: string; motion: string }>; keep?: string[] }): Promise<VnModel | null>;
    /** What the 视觉小说 last showed for a character and why: a 动作 (and the words that brought it, before or after the line, or in its 情绪), a 表情, or the usual one. */
    vnLastPick?(name: string): { kind: 'action' | 'expression' | 'usual'; label: string; word: string; where?: 'emotion' | 'before' | 'after'; line: string } | null;
    /** 改提示词再画: a picture's English tags read in Chinese ('translate'), or changed the way the user says ('revise'), by the text model. Only in the tavern. */
    tagText?(text: string, mode: 'translate' | 'revise', wish?: string): Promise<string>;
    /** The tavern's persona name ('' outside the tavern). */
    userName(): string;
    /** Facts for the self-check report (core/diagnostics.js buildReport). Asks whether keys work; never returns them. */
    diagnose(): Promise<DiagnosticFacts>;
    /** Host-level floating half-screen Bilibili player (lives on outer SillyTavern page so RP continues uninterrupted). */
    biliDock?(payload: Record<string, unknown>): BiliHostPlayerState | null;
    biliState?(): BiliHostPlayerState | null;
    biliControl?(action: string, value?: unknown): BiliHostPlayerState | null;
    /** Retries host chat identity verification or isolates the current pending chat into a fresh phone save. */
    resolvePendingSpace?(action?: 'retry' | 'fork'): { ok: boolean; status?: { state: string; error: string; code: string; canRetry: boolean; canFork: boolean } | null };
    /** Remembers an error shown in the phone, for the self-check. */
    noteError(text: string): void;
}
/** What the self-check found in the tavern page; core/diagnostics.js buildReport turns it into the report. */
export interface DiagnosticFacts {
    at: number;
    plugin: { version: string; copies: string[] };
    tavern: { version: string; mode: 'hook' | 'legacy' };
    browser: { secure: boolean; audio: boolean; indexedDB: boolean; storage: { usage: number; quota: number } | null; agent: string };
    extensions: string[];
    perf?: {
        totalFloors: number;
        renderedFloors: number;
        domNodes: number;
        iframes: number;
        thRenders: number;
        inlineBase64Images: number;
        totalImages: number;
        backdropBlurCount: number;
        lazyPending: number;
        longTaskCount: number;
        worstLongTaskMs: number;
        pressure: number;
        grade: 'smooth' | 'moderate' | 'heavy';
        gradeLabel: string;
        bottlenecks: Array<{ level: string; label: string; detail: string }>;
    };
    voice: { enabled: boolean; preset: string; format: string; injection: string; roles: { name: string; voice: boolean }[] };
    keys: Partial<Record<'fish' | 'mini' | 'eleven' | 'mimo' | 'doubao' | 'custom' | 'nai', { set: boolean; needed: string; check?: 'ok' | 'error'; detail?: string }>>;
    reply: { id: number; name: string; lines: number; tags: boolean; problems: { at: number; role: string; reason: string; snippet: string }[];
        inChat: boolean; waves: number; stale: number; iframes: number; covered: string; streaming: boolean } | null;
    errors: { at: number; kind: 'notice' | 'error'; message: string }[];
}
export interface PanelHostBridge { connect(source: Window): BackendAPI; }

export interface PhoneController {
    ready: Promise<void>; readonly active: PhoneApp | null; readonly locked: boolean;
    open(name: PhoneApp, roleId?: string, from?: Element | null): void;
    home(immediate?: boolean): void; back(): void; lock(): void; unlock(): void; dispose(): void;
    views: Map<string, unknown>; loadApps(): Promise<unknown[]>;
}
declare global {
    interface Window {
        __stIphoniePanelBridge?: PanelHostBridge;
        stTtsPhone?: PhoneController;
        /** Legacy callbacks remain supported; new views should use subscribe(). */
        stTtsUpdate?: (state: PlaybackSnapshot) => void;
        stTtsOpenRole?: (routeId: string) => void;
        stTtsPanelVisibility?: (visible: boolean, options?: {preserveView?: boolean}) => void;
        stTtsOpenDraw?: () => void;
        stTtsOpenApp?: (name?: PhoneApp | 'chat:moments') => void;
        stTtsOpenThread?: () => void;
        stTtsBack?: () => boolean;
    }
}
/** Connect only from the installed plugin's settings iframe. Defaults to its window. */
export declare function connectBackend(view?: Window): BackendAPI;
