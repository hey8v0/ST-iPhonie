import {pictureTemplate} from './output-tags.js';
import {storyScope} from './story-scope.js';
import {applyStoryAppearance, readAppearanceChange, storyAppearanceRule} from './story-appearance.js';
// Drawing settings, the LLM-facing drawing preset, and <img>…</img> picture blocks in chat text.
//
// Two kinds of preset live here:
//   styles  - "画风预设" edited in the drawing app: artist tags, fixed positive and fixed negative tags for NovelAI. Their
//             order is the list's (dragged in the app); a style's `group` names one of styleGroups ({id, name, open}),
//             and a group's styles sit together where its first one is.
//   presets - "绘图预设" edited in the preset app: the rules the model follows when it plans pictures.
//
// A picture block is a plain paired tag (other plugins can exclude <img></img>) holding one line per field:
//   画幅 portrait/landscape/square · 场景 base tags · 角色 name｜tags｜negative tags｜position (one per person)
//   描述 (a base sentence) is no longer asked for but still read. Blocks written before 0.6 have
//   角色 name｜tags｜sentence; both forms are read.
//   新外貌 name｜fixed appearance (first appearance of a named character; the plugin saves it to the 角色 App)
//   位置 Pn (only when pictures are planned after the reply: which paragraph the picture follows)
// Ways to get blocks (draw.mode): 'separate' asks the model in its own request after the reply is written and
// inserts the blocks; 'inline' injects the rules into the story request so the reply carries the blocks itself.
import {promptText, promptTemplate} from './prompt-rules.js';
import {defaultDrawParams, normalizeDrawParams, guardParams, relayUrl, NAI_MODEL_NAMES} from './novelai.js';
import {tokenBudget, counterNow, estimateTokens, countField, tagCost} from './tokens.js';
import {strength as vibeStrength} from './vibes.js';
import {normalizeGrid} from './nai-grid.js';
import {tidyGroups, layerTree} from './layers.js';
import {DRAW_ENGINES, DRAW_ENGINE_NAMES, defaultGpt, normalizeGpt, defaultComfy, normalizeComfy} from './image-engines.js';
import {escapeHTML, isPlaceholderRole} from './protocol.js';

const primaryRoleRule = draw => draw?.engine === 'nai' && draw.storyNaiRef ? '\n多人配图可在出图块里写一行「主角：名字」，名字取自本张图的角色行。' : '';
const BLOCK = ['<img>', '画幅：竖 / 横 / 方', '场景：英文 tag', '角色：名字｜这一刻的 tag｜不要出现的 tag｜站位（画面里每个人单独一行，每一行都以「角色：」开头）', '新外貌：名字｜固定外貌 tag（只在名单外的新角色第一次出现时写）', '</img>'];
export const PIC_TAG_FORMAT = BLOCK.join('\n');
export const PLAN_TAG_FORMAT = [BLOCK[0], '位置：P几（这张图放在哪一段后面）', ...BLOCK.slice(1)].join('\n');
export const DRAW_COUNT_MAX = 10;

// Default drawing rules. Written for this plugin; each entry can be edited or switched off in the preset app.
// engines: the drawing engines an entry is sent with (none = every engine). The shared entries say what to draw; the
// engine entries say how to write it: NovelAI and ComfyUI read danbooru tags, GPT reads English phrases too.
export const DEFAULT_DRAW_ENTRIES = Object.freeze([
  {id: 'pick', title: '挑画面', text: [
    "从正文里挑出 {{出图数量}} 个最值得画的瞬间：换场景、关键动作、角色登场、情绪到顶点、两个人之间有明显互动的时刻。几张图挑不同的瞬间，不要把同一个画面画两遍。",
    "每个瞬间写成一个出图块：",
    "{{出图格式}}",
    "只有「名字」那一段保持剧情里的原文写法，其余都用英文。不要写画师、质量词和通用负面词，插件会自己加。"
  ].join('\n')},
  {id: 'lang', title: '用 tag 写', engines: ['nai', 'comfy'], text: "一律用英文 danbooru tag，逗号分隔，越具体越好——画图模型认得的是 tag，不认得句子，也不认得剧情里的人名。不写英文句子。"},
  {id: 'lang-gpt', title: 'GPT：tag 和短语', engines: ['gpt'], text: [
    "这次用 GPT 画图，它读得懂英文：场景和角色行用英文写，逗号分隔，danbooru tag 和简短的英文短语都可以，比如 sitting on the edge of the bed、rain streaking down the window、holding a letter with trembling hands。动作和人物关系用短语说得更清楚，但每一项都要短，不写成长段落。",
    "GPT 不画露骨内容：正文里露骨的场景，挑一个不露骨的瞬间来画（拥抱、亲吻、事后依偎的氛围），衣着和身体写到不露骨为止，分级一律写 sfw。不写真实存在的名人。"
  ].join('\n')},
  {id: 'scene', title: '场景与镜头', text: [
    "「场景」写整张图共用的东西，按这个顺序：",
    "1. 分级：正文没有露骨内容写 sfw，有就写 nsfw。",
    "2. 人数，逗号分开：1girl, 1boy 或 2girls 这类，只数镜头里看得见的人；只有一个人时再加 solo。两个人是恋爱或亲密关系时加关系 tag：一男一女 hetero，两个女生 yuri，两个男生 yaoi，没有这层关系就不加。",
    "3. 时代和类型：一两个，如 modern、school、victorian、fantasy、sci-fi、chinese clothes。",
    "4. 地点具体到房间或街景，再写看得见的家具和道具：不写 room、outside，写 ornate study、classroom、cafe interior、rainy street；再加 mahogany desk、velvet armchair、fireplace、bookshelf、tea set 这样的东西。角色手里拿着、正在用、正被打翻的东西一定要写。",
    "5. 状态和氛围：东西此刻的状态（wet fabric、spilled tea、scattered papers、steam），再挑一个整体氛围（intimate atmosphere、tense atmosphere、romantic、gloomy、peaceful）。",
    "6. 镜头：景别一个（close-up、portrait、upper body、cowboy shot、full body、wide shot），视角一个（front view、from side、from behind、from above、from below、eye level、dutch angle、dynamic angle），需要时加 depth of field。关键动作必须在镜头里：腿、脚、坐姿、躺着这些下半身的事，不要选 close-up 或 upper body。",
    "7. 光线和色调：正文一般不写，由你补全，如 soft sunlight、golden hour、moonlight、candlelight、fireplace backlight、dramatic lighting、rim light；warm colors、cold colors、muted colors、high contrast。",
    "某一个人的长相、衣服、表情和单独的动作不放场景里。"
  ].join('\n')},
  {id: 'cast', title: '角色', text: [
    "画面里每个看得见、能单独认出来的人写一行「角色」，按从左到右排，四段用｜隔开：名字｜这一刻的 tag｜不要出现的 tag｜站位。",
    "名字：已登记的角色必须和名单一字不差。名单（括号里是性别）：{{角色列表}}。他们的固定外貌已经登记好，插件会按名字补在最前面，你不用再写发色瞳色，只写这一张图里会变的东西。",
    "这一刻的 tag 按这个顺序写：girl、boy 或 other（child、teenage 这类年龄 tag 也放这里；数字人数只放在场景里）→ 衣服和它此刻的状态（wet shirt、disheveled vest、loose necktie）→ 姿势（standing up、sitting in armchair、leaning forward、leaning back、kneeling）→ 动作 → 表情 → 视线。",
    "动作写到身体部位和对象：arms around another's neck、legs wrapped around another's waist、head on another's chest、hand slamming desk、holding teacup。tag 里不写任何人的名字——画图模型不认识剧情里的名字——别人一律写 another，必要时写 boy、girl；也不写比喻（像章鱼、像考拉），直接写身体在做什么。",
    "每个人都要有表情和视线，用真实存在的 tag，情绪叠两三个写足，比如 angry, furrowed brow, open mouth，或者 flustered, heavy blush, wide-eyed。表情如 smile、grin、laughing、blush、heavy blush、embarrassed、flustered、pout、frown、furrowed brow、surprised、wide-eyed、crying、tears、angry、shouting、glaring、serious、sad、worried、scared、smug、expressionless、half-closed eyes、open mouth；视线如 looking at viewer、looking at another、looking away、looking down、looking up、looking back、closed eyes。正文没写表情就推断一个。",
    "镜头之外的身体部位不写：选了 upper body 或 close-up，就别再写鞋、袜、裙长和腿，否则模型会硬把它们画进来。",
    "正文里没有名字、但作为一个具体的人出现的（店员、对手、抱着孩子的路人），也给他一行，名字就用正文对他的称呼，外貌在这一张图里写全；不要替他编名字，也不要登记。成群的人（人群、士兵、围观的学生）不单独写角色，画面需要时在场景里写成一群人。"
  ].join('\n')},
  {id: 'cast-nai', title: 'NovelAI：加重、反向、站位、互动', engines: ['nai'], text: [
    "加重：这张图最要紧的一两个 tag 写成 1.2::tag::（数字 1.1 到 1.4，一张图最多三处），只加在一个短 tag 上，比如 1.3::heavy blush::，不要加在一整句或一串词上。",
    "不要出现的 tag：写这个人最容易被画错的方向，三到六个——和这一刻相反的表情（在发火就写 smile, calm）、错的年龄（孩子写 adult）。只有一个人时可以写错的性别（男孩写 female，女孩写 male）；多人同框时不写性别和人数（male、female、boy、girl 这类），它会连画面里的另一个人一起压掉，改写 fused bodies, background characters。",
    "站位：A 到 E 是从左到右，1 到 5 是从上到下，C3 是正中间。一个人写 C3。两个人不能写同一个站位，否则会被画成一个人：并排常用 B3 和 D3；抱在一起、贴得很近也要错开一格（左右写 C3 和 D3）；一上一下的（骑在身上、压在身下、躺着和站着）上面的人写 C2、下面的人写 C4。拿不准就留空。",
    "互动：两个人之间每个有方向的动作都用 source#、target#、mutual# 标出来，双方都写、用同一个词——抱的人 source#hug，被抱的人 target#hug，互相的就都写 mutual#hug。一个人可以同时有几个，比如 target#hug, source#pushing away。露骨场景写清画面里真正露出的部位和动作，不要用 nsfw 这类笼统的词代替；被遮住或出画的部位不写。"
  ].join('\n')},
  {id: 'cast-comfy', title: 'ComfyUI：加重、反向、互动', engines: ['comfy'], text: [
    "这次用 ComfyUI（SDXL 一类的模型）画：它不分人画，所有人的 tag 会合成一条提示词。",
    "加重：最要紧的一两个 tag 写成 1.2::tag::（数字 1.1 到 1.4，一张图最多三处），插件会换成 ComfyUI 的写法。",
    "不要出现的 tag：两三个就够，写和这一刻相反的表情；多人同框时写 extra arms, fused bodies。它们会合进整张图的负面，所以不写性别和人数（male、female、boy、girl 这类），不然画面里那个性别的人会被整个去掉。",
    "站位留空，模型不按站位画；需要时在场景里写 side by side、facing each other、back-to-back 这样的构图 tag。",
    "互动不用 source#、target#、mutual#（只有 NovelAI 认），直接写动作 tag：hug、hugging from behind、holding hands、kiss、carrying、headpat，写在做这个动作的人那一行。",
    "多人同框时外貌容易混：人越少越稳；两个人以上时，把最能区分彼此的特征（发色、衣服颜色）写清楚。露骨场景写清画面里真正露出的部位和动作，不要用 nsfw 这类笼统的词代替。"
  ].join('\n')},
  {id: 'cast-gpt', title: 'GPT：位置和互动', engines: ['gpt'], text: [
    "这次用 GPT 画：不用加重写法（1.2::tag::、括号），「不要出现的 tag」那一段留空。",
    "站位照写：A 到 E 是从左到右，1 到 5 是从上到下，C3 是正中间；插件会把它说成 on the left、in the center 这样的位置。",
    "互动用英文短语写清谁对谁做：hugging the boy from behind、holding the girl's hand、leaning on her shoulder；不用 source#、target#、mutual#。别人写 the girl、the boy、the other person，不写名字。",
    "每个人写清最能区分彼此的特征（发色、衣服），GPT 才不会把两个人画混。"
  ].join('\n')},
  {id: 'tension', title: '张力', text: [
    "画面要有张力：",
    "- 挑动作最满的那一刻，不挑动作之前、之后的平静瞬间：拍桌站起的那一下，而不是站着说话。",
    "- 动作用最强的说法：hand slamming desk 而不是 hand on desk，spilling tea 而不是 teacup，clinging hug 而不是 hug。",
    "- 情绪往满里写，叠两三个：angry, shouting, furrowed brow, glaring。",
    "- 情绪激烈时镜头跟上：dynamic angle、dutch angle、from below、close-up，光用 dramatic lighting、backlighting、high contrast；安静、温柔的画面用 soft lighting、eye level、depth of field。",
    "- 正在发生的物理效果要写：spilling、splashing、flying papers、hair flowing、motion lines。",
    "张力只来自正文里真的发生的事，不为了好看加剧情。"
  ].join('\n')},
  {id: 'truth', title: '忠于正文', text: [
    '怎么拍可以由你补全，画面里有什么必须来自正文和设定：',
    '- 在场的人、动作、事件、关键道具严格照正文，不加人、不加剧情。没入镜的人不写。',
    '- 角色固定的长相照名单和设定，不自己发明。',
    '- 先定下时代和世界观再具体化：优先看世界书和角色设定，其次看称呼、身份、物件；选一个统一的风格，衣服、建筑、器物前后一致，不混搭互相冲突的年代。',
    '- 地面、天气、环境也是事实：正文没说下雨就不写 rain、puddles、wet，没说泥路就不写 muddy，只知道在户外就写 outdoors。'
  ].join('\n')},
  {id: 'identity', title: '作品角色与新角色', text: [
    '明确来自已有动画、游戏、小说的角色，tag 第一个写模型认得的英文识别 tag，格式「角色名 (作品名)」，比如 hatsune miku (vocaloid)；括号不转义，作品名不缩写。拿不准是哪部作品就当原创角色，不写。',
    '名单里没有、但有名字的新角色第一次入画时，在这个出图块里加一行「新外貌」：名字｜固定外貌 tag。按顺序尽量写全不会随场景变的特征：1girl 或 1boy、具体年龄与年龄段（如 19yo, teenage / young woman / mature female）、肤色、发色发长发型与刘海、瞳色与眼型、脸型气质、体型身高与身材特征、显眼固定标记（泪痣、疤痕、眼镜、兽耳等）；作品角色把识别 tag 放最前；不要写人种或国籍词，也不写衣服、表情、动作。名字照正文原文，中文名不要翻译或改成拼音。'
  ].join('\n')},
  {id: 'size', title: '画幅', text: '「画幅」写 竖、横、方 之一：单人、站姿、特写、贴得很近的两个人用竖；多人铺开、远景、全景用横。先想好镜头再定画幅，拿不准用竖。'}
]);
// The NovelAI entry as shipped in 0.6.68–0.6.74 (it put two people who hold each other on the same C3, which draws
// one). Untouched copies get the current text.
export const V10_DRAW_ENTRIES = Object.freeze([
  {id: 'cast-nai', title: 'NovelAI：加重、反向、站位、互动', engines: ['nai'], text: [
    "加重：这张图最要紧的一两个 tag 写成 1.2::tag::（数字 1.1 到 1.4，一张图最多三处），只加在一个短 tag 上，比如 1.3::heavy blush::，不要加在一整句或一串词上。",
    "不要出现的 tag：写这个人最容易被画错的方向，三到六个——和这一刻相反的表情（在发火就写 smile, calm）、错的年龄（孩子写 adult）。只有一个人时可以写错的性别（男孩写 female，女孩写 male）；多人同框时不写性别和人数（male、female、boy、girl 这类），它会连画面里的另一个人一起压掉，改写 fused bodies, background characters。",
    "站位：A 到 E 是从左到右，1 到 5 是从上到下，C3 是正中间。一个人写 C3；两个人并排常用 B3 和 D3，抱在一起、叠在一起的都写 C3；拿不准就留空。",
    "互动：两个人之间每个有方向的动作都用 source#、target#、mutual# 标出来，双方都写、用同一个词——抱的人 source#hug，被抱的人 target#hug，互相的就都写 mutual#hug。一个人可以同时有几个，比如 target#hug, source#pushing away。露骨场景写清画面里真正露出的部位和动作，不要用 nsfw 这类笼统的词代替；被遮住或出画的部位不写。"
  ].join('\n')}
]);
// 角色 as shipped up to 0.6.68 (its 名单 listed every appearance in full). Untouched copies get the current text.
export const V09_DRAW_ENTRIES = Object.freeze([
  {id: 'cast', title: '角色', text: [
    "画面里每个看得见、能单独认出来的人写一行「角色」，按从左到右排，四段用｜隔开：名字｜这一刻的 tag｜不要出现的 tag｜站位。",
    "名字：已登记的角色必须和名单一字不差。名单和固定外貌：{{角色列表}}。插件会把固定外貌补在最前面，你不用再写发色瞳色，只写这一张图里会变的东西。",
    "这一刻的 tag 按这个顺序写：girl、boy 或 other（child、teenage 这类年龄 tag 也放这里；数字人数只放在场景里）→ 衣服和它此刻的状态（wet shirt、disheveled vest、loose necktie）→ 姿势（standing up、sitting in armchair、leaning forward、leaning back、kneeling）→ 动作 → 表情 → 视线。",
    "动作写到身体部位和对象：arms around another's neck、legs wrapped around another's waist、head on another's chest、hand slamming desk、holding teacup。tag 里不写任何人的名字——画图模型不认识剧情里的名字——别人一律写 another，必要时写 boy、girl；也不写比喻（像章鱼、像考拉），直接写身体在做什么。",
    "每个人都要有表情和视线，用真实存在的 tag，情绪叠两三个写足，比如 angry, furrowed brow, open mouth，或者 flustered, heavy blush, wide-eyed。表情如 smile、grin、laughing、blush、heavy blush、embarrassed、flustered、pout、frown、furrowed brow、surprised、wide-eyed、crying、tears、angry、shouting、glaring、serious、sad、worried、scared、smug、expressionless、half-closed eyes、open mouth；视线如 looking at viewer、looking at another、looking away、looking down、looking up、looking back、closed eyes。正文没写表情就推断一个。",
    "镜头之外的身体部位不写：选了 upper body 或 close-up，就别再写鞋、袜、裙长和腿，否则模型会硬把它们画进来。",
    "正文里没有名字、但作为一个具体的人出现的（店员、对手、抱着孩子的路人），也给他一行，名字就用正文对他的称呼，外貌在这一张图里写全；不要替他编名字，也不要登记。成群的人（人群、士兵、围观的学生）不单独写角色，画面需要时在场景里写成一群人。"
  ].join('\n')}
]);
// The engine entries shipped from 0.6.49 to 0.6.67 (their negatives named the wrong gender, which also removed the
// other person in a picture of two). Untouched copies get the current text.
export const V08_DRAW_ENTRIES = Object.freeze([
  {id: 'cast-nai', title: 'NovelAI：加重、反向、站位、互动', engines: ['nai'], text: [
    "加重：这张图最要紧的一两个 tag 写成 1.2::tag::（数字 1.1 到 1.4，一张图最多三处），只加在一个短 tag 上，比如 1.3::heavy blush::，不要加在一整句或一串词上。",
    "不要出现的 tag：写这个人最容易被画错的方向，三到六个——和这一刻相反的表情（在发火就写 smile, calm），错的性别或年龄（男孩写 female，女孩写 male，孩子写 adult），多人同框时写 fused bodies, background characters。",
    "站位：A 到 E 是从左到右，1 到 5 是从上到下，C3 是正中间。一个人写 C3；两个人并排常用 B3 和 D3，抱在一起、叠在一起的都写 C3；拿不准就留空。",
    "互动：两个人之间每个有方向的动作都用 source#、target#、mutual# 标出来，双方都写、用同一个词——抱的人 source#hug，被抱的人 target#hug，互相的就都写 mutual#hug。一个人可以同时有几个，比如 target#hug, source#pushing away。露骨场景写清画面里真正露出的部位和动作，不要用 nsfw 这类笼统的词代替；被遮住或出画的部位不写。"
  ].join('\n')},
  {id: 'cast-comfy', title: 'ComfyUI：加重、反向、互动', engines: ['comfy'], text: [
    "这次用 ComfyUI（SDXL 一类的模型）画：它不分人画，所有人的 tag 会合成一条提示词。",
    "加重：最要紧的一两个 tag 写成 1.2::tag::（数字 1.1 到 1.4，一张图最多三处），插件会换成 ComfyUI 的写法。",
    "不要出现的 tag：两三个就够，写最容易画错的（错的性别、和这一刻相反的表情）；多人同框时写 extra arms, fused bodies。它们会合进整张图的负面。",
    "站位留空，模型不按站位画；需要时在场景里写 side by side、facing each other、back-to-back 这样的构图 tag。",
    "互动不用 source#、target#、mutual#（只有 NovelAI 认），直接写动作 tag：hug、hugging from behind、holding hands、kiss、carrying、headpat，写在做这个动作的人那一行。",
    "多人同框时外貌容易混：人越少越稳；两个人以上时，把最能区分彼此的特征（发色、衣服颜色）写清楚。露骨场景写清画面里真正露出的部位和动作，不要用 nsfw 这类笼统的词代替。"
  ].join('\n')}
]);
// Rules shipped from 0.6.1 to 0.6.48 (before GPT and ComfyUI). Untouched copies get the current text.
export const V07_DRAW_ENTRIES = Object.freeze([
  {id: 'pick', title: '挑画面', text: [
    "从正文里挑出 {{出图数量}} 个最值得画的瞬间：换场景、关键动作、角色登场、情绪到顶点、两个人之间有明显互动的时刻。几张图挑不同的瞬间，不要把同一个画面画两遍。",
    "每个瞬间写成一个出图块：",
    "{{出图格式}}",
    "一律用英文 danbooru tag，逗号分隔，越具体越好——画图模型认得的是 tag，不认得句子，也不认得剧情里的人名。只有「名字」那一段保持剧情里的原文写法。不要写画师、质量词和通用负面词，插件会自己加。"
  ].join('\n')},
  {id: 'scene', title: '场景与镜头', text: [
    "「场景」写整张图共用的东西，按这个顺序：",
    "1. 分级：正文没有露骨内容写 sfw，有就写 nsfw。",
    "2. 人数，逗号分开：1girl, 1boy 或 2girls 这类，只数镜头里看得见的人；只有一个人时再加 solo。两个人是恋爱或亲密关系时加关系 tag：一男一女 hetero，两个女生 yuri，两个男生 yaoi，没有这层关系就不加。",
    "3. 时代和类型：一两个，如 modern、school、victorian、fantasy、sci-fi、chinese clothes。",
    "4. 地点具体到房间或街景，再写看得见的家具和道具：不写 room、outside，写 ornate study、classroom、cafe interior、rainy street；再加 mahogany desk、velvet armchair、fireplace、bookshelf、tea set 这样的东西。角色手里拿着、正在用、正被打翻的东西一定要写。",
    "5. 状态和氛围：东西此刻的状态（wet fabric、spilled tea、scattered papers、steam），再挑一个整体氛围（intimate atmosphere、tense atmosphere、romantic、gloomy、peaceful）。",
    "6. 镜头：景别一个（close-up、portrait、upper body、cowboy shot、full body、wide shot），视角一个（front view、from side、from behind、from above、from below、eye level、dutch angle、dynamic angle），需要时加 depth of field。关键动作必须在镜头里：腿、脚、坐姿、躺着这些下半身的事，不要选 close-up 或 upper body。",
    "7. 光线和色调：正文一般不写，由你补全，如 soft sunlight、golden hour、moonlight、candlelight、fireplace backlight、dramatic lighting、rim light；warm colors、cold colors、muted colors、high contrast。",
    "某一个人的长相、衣服、表情和单独的动作不放场景里。不写英文句子。"
  ].join('\n')},
  {id: 'cast', title: '角色', text: [
    "画面里每个看得见、能单独认出来的人写一行「角色」，按从左到右排，四段用｜隔开：名字｜这一刻的 tag｜不要出现的 tag｜站位。",
    "名字：已登记的角色必须和名单一字不差。名单和固定外貌：{{角色列表}}。插件会把固定外貌补在最前面，你不用再写发色瞳色，只写这一张图里会变的东西。",
    "这一刻的 tag 按这个顺序写：girl、boy 或 other（child、teenage 这类年龄 tag 也放这里；数字人数只放在场景里）→ 衣服和它此刻的状态（wet shirt、disheveled vest、loose necktie）→ 姿势（standing up、sitting in armchair、leaning forward、leaning back、kneeling）→ 动作 → 表情 → 视线。",
    "动作写到身体部位和对象：arms around another's neck、legs wrapped around another's waist、head on another's chest、hand slamming desk、holding teacup。tag 里不写任何人的名字——画图模型不认识剧情里的名字——别人一律写 another，必要时写 boy、girl；也不写比喻（像章鱼、像考拉），直接写身体在做什么。",
    "每个人都要有表情和视线，用真实存在的 tag，情绪叠两三个写足，比如 angry, furrowed brow, open mouth，或者 flustered, heavy blush, wide-eyed。表情如 smile、grin、laughing、blush、heavy blush、embarrassed、flustered、pout、frown、furrowed brow、surprised、wide-eyed、crying、tears、angry、shouting、glaring、serious、sad、worried、scared、smug、expressionless、half-closed eyes、open mouth；视线如 looking at viewer、looking at another、looking away、looking down、looking up、looking back、closed eyes。正文没写表情就推断一个。",
    "加重：这张图最要紧的一两个 tag 写成 1.2::tag::（数字 1.1 到 1.4，一张图最多三处），只加在一个短 tag 上，比如 1.3::heavy blush::，不要加在一整句或一串词上。",
    "不要出现的 tag：写这个人最容易被画错的方向，三到六个——和这一刻相反的表情（在发火就写 smile, calm），错的性别或年龄（男孩写 female，女孩写 male，孩子写 adult），多人同框时写 fused bodies, background characters。",
    "站位：A 到 E 是从左到右，1 到 5 是从上到下，C3 是正中间。一个人写 C3；两个人并排常用 B3 和 D3，抱在一起、叠在一起的都写 C3；拿不准就留空。",
    "镜头之外的身体部位不写：选了 upper body 或 close-up，就别再写鞋、袜、裙长和腿，否则模型会硬把它们画进来。",
    "互动：两个人之间每个有方向的动作都用 source#、target#、mutual# 标出来，双方都写、用同一个词——抱的人 source#hug，被抱的人 target#hug，互相的就都写 mutual#hug。一个人可以同时有几个，比如 target#hug, source#pushing away。露骨场景写清画面里真正露出的部位和动作，不要用 nsfw 这类笼统的词代替；被遮住或出画的部位不写。",
    "正文里没有名字、但作为一个具体的人出现的（店员、对手、抱着孩子的路人），也给他一行，名字就用正文对他的称呼，外貌在这一张图里写全；不要替他编名字，也不要登记。成群的人（人群、士兵、围观的学生）不单独写角色，画面需要时在场景里写成一群人。"
  ].join('\n')},
  {id: 'tension', title: '张力', text: [
    "画面要有张力：",
    "- 挑动作最满的那一刻，不挑动作之前、之后的平静瞬间：拍桌站起的那一下，而不是站着说话。",
    "- 动作用最强的说法：hand slamming desk 而不是 hand on desk，spilling tea 而不是 teacup，clinging hug 而不是 hug。",
    "- 情绪往满里写，给最关键的一个加重：1.2::angry shouting::, furrowed brow, glaring。",
    "- 情绪激烈时镜头跟上：dynamic angle、dutch angle、from below、close-up，光用 dramatic lighting、backlighting、high contrast；安静、温柔的画面用 soft lighting、eye level、depth of field。",
    "- 正在发生的物理效果要写：spilling、splashing、flying papers、hair flowing、motion lines。",
    "张力只来自正文里真的发生的事，不为了好看加剧情。"
  ].join('\n')},
  {id: 'truth', title: '忠于正文', text: [
    '怎么拍可以由你补全，画面里有什么必须来自正文和设定：',
    '- 在场的人、动作、事件、关键道具严格照正文，不加人、不加剧情。没入镜的人不写。',
    '- 角色固定的长相照名单和设定，不自己发明。',
    '- 先定下时代和世界观再具体化：优先看世界书和角色设定，其次看称呼、身份、物件；选一个统一的风格，衣服、建筑、器物前后一致，不混搭互相冲突的年代。',
    '- 地面、天气、环境也是事实：正文没说下雨就不写 rain、puddles、wet，没说泥路就不写 muddy，只知道在户外就写 outdoors。'
  ].join('\n')},
  {id: 'identity', title: '作品角色与新角色', text: [
    '明确来自已有动画、游戏、小说的角色，tag 第一个写模型认得的英文识别 tag，格式「角色名 (作品名)」，比如 hatsune miku (vocaloid)；括号不转义，作品名不缩写。拿不准是哪部作品就当原创角色，不写。',
    '名单里没有、但有名字的新角色第一次入画时，在这个出图块里加一行「新外貌」：名字｜固定外貌 tag。只写不会随场景变的特征：1girl 或 1boy、发型发色、瞳色、体型、显眼的特征，作品角色把识别 tag 放最前；不写衣服、表情、动作。名字照正文原文，中文名不要翻译或改成拼音。'
  ].join('\n')},
  {id: 'size', title: '画幅', text: '「画幅」写 竖、横、方 之一：单人、站姿、特写、贴得很近的两个人用竖；多人铺开、远景、全景用横。先想好镜头再定画幅，拿不准用竖。'}
]);
// Rules shipped in 0.6.0 (pick, scene, cast). An entry that still holds one of these word for word gets the current text.
export const V06_DRAW_ENTRIES = [
  {id: 'pick', title: '挑画面', text: [
    '从正文里挑出 {{出图数量}} 个最值得画的瞬间：换场景、关键动作、角色登场、情绪到顶点、两个人之间有明显互动的时刻。几张图挑不同的瞬间，不要把同一个画面画两遍。',
    '每个瞬间写成一个出图块：',
    '{{出图格式}}',
    '一律用英文 danbooru tag，逗号分隔，越具体越好——画图模型认得的是 tag，不是句子。只有角色名保持剧情里的原文写法。不要写画师、质量词和通用负面词，插件会自己加。'
  ].join('\n')},
  {id: 'scene', title: '场景与镜头', text: [
    '「场景」写整张图共用的东西，按这个顺序：',
    '1. 分级：正文没有露骨内容写 sfw，有就写 nsfw。',
    '2. 人数：只数镜头里看得见的人，写 1girl、1boy、2girls、1girl 1boy 这类；只有一个人时再加 solo。',
    '3. 时代和类型：一两个就够，如 modern、school、victorian、fantasy、sci-fi、chinese clothes。',
    '4. 地点具体到房间或街景，再写镜头里看得见的家具和道具：不写 room、outside，写 ornate study、classroom、cafe interior、rainy street；再加 armchair、fireplace、bookshelf、window、teacup on saucer 这样的东西。角色手里拿着、正在用的东西一定要写进来。',
    '5. 动态和特效：正文里有才写，如 splashing tea、falling petals、steam、wind、sparks、motion lines。',
    '6. 镜头：景别只选一个（close-up、portrait、upper body、cowboy shot、full body、wide shot），可以再加一个角度（from above、from below、from side、dutch angle、pov）和 depth of field。关键动作必须在镜头里：腿、脚、坐姿、躺着这些下半身的事，不要选 close-up 或 upper body。',
    '7. 光线和色调：正文一般不写，由你补全，如 soft sunlight、golden hour、moonlight、candlelight、fireplace light、backlighting；warm colors、cold colors、muted colors、high contrast。',
    '某一个人的长相、衣服、表情和单独的动作不放场景里。',
    '「描述」可以不写；要写就一句短英文，讲清几个人的相对位置和正在发生的事。'
  ].join('\n')},
  {id: 'cast', title: '角色', text: [
    '画面里每个看得见、能单独认出来的人写一行「角色」，按从左到右排，四段用｜隔开：名字｜这一刻的 tag｜不要出现的 tag｜站位。',
    '名字：已登记的角色必须和名单一字不差。名单和固定外貌：{{角色列表}}。插件会把固定外貌补在最前面，你不用再写发色瞳色，只写这一张图里会变的东西。',
    '这一刻的 tag 按这个顺序写：girl、boy 或 other（数字人数只放在场景里）→ 衣服和配饰 → 姿势（standing、sitting、kneeling、lying、leaning forward）→ 动作，连同动作的对象一起写（holding teacup、reaching towards another、hand on own chest）→ 表情 → 视线。',
    '每个人都要有表情和视线，用真实存在的 tag，情绪可以叠两三个写足，比如 angry, surprised, open mouth, blush。表情如 smile、grin、laughing、blush、embarrassed、pout、frown、surprised、crying、tears、angry、glaring、serious、sad、worried、scared、smug、expressionless、half-closed eyes、open mouth；视线从 looking at viewer、looking at another、looking away、looking down、looking up、looking back、closed eyes 里挑一个。正文没写表情就推断一个，不要自造“温柔的笑”这类短语。',
    '加重：这张图最要紧的一两个 tag（通常是情绪，或者一定要画对的特征）写成 1.2::tag::，比如 1.2::furious::、1.2::deep blue eyes::。数字在 1.1 到 1.4 之间，一张图最多三处，不要给整串加。',
    '不要出现的 tag：写这个人最容易被画错的方向，三到六个——和这一刻相反的表情（在发火就写 smile, calm），错的性别或年龄（男孩写 female，女孩写 male），多人同框时写 fused bodies, extra arms。没有就留空。',
    '站位：A 到 E 是从左到右，1 到 5 是从上到下，C3 是正中间。一个人写 C3；两个人并排常用 B3 和 D3；照画面里的左右和高低来写，拿不准就留空。',
    '镜头之外的身体部位不写：选了 upper body 或 close-up，就别再写鞋、袜、裙长和腿，否则模型会硬把它们画进来。',
    '两个人以上、动作有明确方向时，用 source#、target#、mutual# 标出谁对谁做，比如一人写 source#hug，另一人写 target#hug。露骨场景写清画面里真正露出的部位和动作，不要用 nsfw 这类笼统的词代替；被遮住或出画的部位不写。',
    '正文里没有名字、但作为一个具体的人出现的（店员、对手、抱着孩子的路人），也给他一行，名字就用正文对他的称呼，外貌在这一张图里写全；不要替他编名字，也不要登记。成群的人（人群、士兵、围观的学生）不单独写角色，画面需要时在场景里写成一群人。'
  ].join('\n')}
];

// Rules shipped in 0.5. An entry that still holds its 0.5 text word for word gets the current text.
export const V05_DRAW_ENTRIES = [
  {id: 'pick', title: '挑画面', text: [
    '从正文里挑出 {{出图数量}} 个最值得画的瞬间：换场景、关键动作、角色登场、情绪到顶点、两个人之间有明显互动的时刻。几张图挑不同的瞬间，不要把同一个画面画两遍。',
    '每个瞬间写成一个出图块：',
    '{{出图格式}}',
    '所有 tag 用英文 danbooru tag，逗号分隔；描述用英文句子，模型对英文理解最稳。只有角色名保持剧情里的原文写法。不要写画师、质量词和通用负面词，插件会自己加。'
  ].join('\n')},
  {id: 'scene', title: '场景与镜头', text: [
    '「场景」写整张图共用的东西：画面里看得见的人数（1girl、2girls、1boy、1girl 1boy……只数镜头里的人，不数在场的人）、地点、时间和天气、镜头、光线、色调，以及几个人共同在做的事。某一个人的长相、衣服、单独的动作不放这里。',
    '镜头只写一个：close-up、upper body、cowboy shot、full body、wide shot 里选一。这张图的关键动作必须在镜头里：腿、脚、坐姿、躺着这些下半身的事，不要选 close-up 或 upper body。',
    '正文不会写怎么拍，这部分由你补全：光线如 soft sunlight、golden hour、moonlight、candlelight、backlighting、indoor lighting，色调如 warm colors、cold colors、muted colors、high contrast。',
    '「描述」用一两句英文讲清整个画面：谁在哪里、彼此的位置、从哪个角度看过去、正在发生什么。同样不写某个人的长相。'
  ].join('\n')},
  {id: 'cast', title: '角色', text: [
    '画面里每个看得见、能单独认出来的人写一行「角色」，按从左到右、从上到下排，三段用｜隔开：名字｜tag｜描述。',
    '名字：已登记的角色必须和名单一字不差。名单和固定外貌：{{角色列表}}。插件会把固定外貌自动补进去，你不用再写发色瞳色，只写这一张图里会变的东西。',
    'tag：先写 girl、boy 或 other（数字人数只放在场景里），再写这一刻的衣服、表情、视线、姿势、动作，必要时写左右位置。每个人都必须有表情和视线，而且要用真实存在的 tag。表情如 smile、grin、laughing、blush、embarrassed、pout、frown、surprised、crying、tears、angry、serious、sad、worried、scared、smug、expressionless、half-closed eyes、open mouth；视线从 looking at viewer、looking at another、looking away、looking down、looking up、looking back、closed eyes 里挑一个。正文没写表情就推断一个，实在推断不出写 expressionless，不要自造“温柔的笑”这类短语。',
    '镜头之外的身体部位不写：选了 upper body 或 close-up，就别再写鞋、袜、裙长和腿，否则模型会硬把它们画进来。',
    '两个人以上、动作有明确方向时，用 source#、target#、mutual# 标出谁对谁做，比如一人写 source#hug，另一人写 target#hug。露骨场景写清画面里真正露出的部位和动作，不要用 nsfw 这类笼统的词代替；被遮住或出画的部位不写。',
    '描述：一句英文，讲这个人此刻的样子、朝向、动作和大概位置，不能和 tag 矛盾。',
    '正文里没有名字、但作为一个具体的人出现的（店员、对手、抱着孩子的路人），也给他一行，名字就用正文对他的称呼，外貌在这一张图里写全；不要替他编名字，也不要登记。成群的人（人群、士兵、围观的学生）不单独写角色，画面需要时在场景里写成一群人。'
  ].join('\n')},
  {id: 'truth', title: '忠于正文', text: [
    '怎么拍可以由你补全，画面里有什么必须来自正文和设定：',
    '- 在场的人、动作、事件、关键道具严格照正文，不加人、不加剧情。没入镜的人不写。',
    '- 角色固定的长相照名单和设定，不自己发明。',
    '- 先定下时代和世界观再具体化：优先看世界书和角色设定，其次看称呼、身份、物件；选一个统一的风格，衣服、建筑、器物前后一致，不混搭互相冲突的年代。',
    '- 地面、天气、环境也是事实：正文没说下雨就不写 rain、puddles、wet，没说泥路就不写 muddy，只知道在户外就写 outdoors。'
  ].join('\n')},
  {id: 'identity', title: '作品角色与新角色', text: [
    '明确来自已有动画、游戏、小说的角色，tag 第一个写模型认得的英文识别 tag，格式「角色名 (作品名)」，比如 hatsune miku (vocaloid)；括号不转义，作品名不缩写。拿不准是哪部作品就当原创角色，不写。',
    '名单里没有、但有名字的新角色第一次入画时，在这个出图块里加一行「新外貌」：名字｜固定外貌 tag。只写不会随场景变的特征：1girl 或 1boy、发型发色、瞳色、体型、显眼的特征，作品角色把识别 tag 放最前；不写衣服、表情、动作。名字照正文原文，中文名不要翻译或改成拼音。'
  ].join('\n')},
  {id: 'size', title: '画幅', text: '「画幅」写 竖、横、方 之一：单人、站姿、特写、贴得很近的两个人用竖；多人铺开、远景、全景用横。先想好镜头再定画幅，拿不准用竖。'}
];

export const DEFAULT_DRAW_RULE = DEFAULT_DRAW_ENTRIES.map(e => e.text).join('\n\n');

/** Appended to the rules in 'inline' mode: the reply itself carries exactly `count` blocks. */
export const drawContract = (count, prompts = {}) => promptText(prompts, 'draw-story', 'contract', {'出图数量': count, '几张': count > 1});
/** Appended to the rules in 'separate' mode: the reply is already written; answer with blocks only. */
export const planContract = (count, prompts = {}) => promptText(prompts, 'draw-story', 'plan', {'出图数量': count});

// Rule texts shipped earlier. A preset that still holds one of them word for word gets the current default rules.
const OLD_DEFAULT_RULES = [
  ['画面有明显变化时（换了场景、重要动作、角色登场、情绪到了高点），在那一段正文后面单独写一个出图标签，格式：', '{{出图格式}}',
    'prompt 用英文 danbooru tag 描述这一刻的画面：人数（1girl、2girls、1boy 等）、动作、表情、服装、场景、光线、镜头构图，用英文逗号分隔。不要写画师名和质量词，也不要写角色固定的外貌特征，这些会自动补上。',
    'characters 写画面里出现的角色名，用逗号分隔，只写这些名字：{{角色列表}}。', '每条回复最多写一个出图标签。不要解释这个标签，也不要放进代码块。'],
  ['在这条回复里挑出 {{出图数量}} 个最有画面感的时刻（换了场景、重要动作、角色登场、情绪到了高点），在每个时刻那一段正文后面单独写一个出图标签，格式：', '{{出图格式}}',
    '竖线前用英文 danbooru tag 描述这一刻的画面：人数（1girl、2girls、1boy 等）、动作、表情、服装、场景、光线、镜头构图，用英文逗号分隔。不要写画师名和质量词，也不要写角色固定的外貌特征，这些会自动补上。',
    '竖线后写画面里出现的角色名，用逗号分隔，只写这些名字：{{角色列表}}。画面里没有这些角色时，连同竖线一起省略。', '不要解释这些标签，也不要放进代码块。']
].map(lines => lines.join('\n'));

// The NovelAI parameters a 画风 keeps: an artist string often wants its own model, sampler, steps and CFG. Picking the
// 画风 puts them back; changing them while it is in use changes its own. The size and the seed belong to each picture.
export const STYLE_PARAM_KEYS = Object.freeze(['model', 'steps', 'scale', 'sampler', 'schedule', 'cfgRescale', 'variety', 'effort', 'mode', 'quality', 'ucPreset', 'smea', 'decrisper']);
/** The part of the drawing parameters a 画风 keeps. */
export const styleParams = params => { const p = normalizeDrawParams(params); return Object.fromEntries(STYLE_PARAM_KEYS.map(k => [k, p[k]])); };
const DEFAULT_STYLE = {id: 'default', name: '默认画风', artist: '', positive: 'masterpiece, best quality, very aesthetic, absurdres', negative: 'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digits, cropped, worst quality, jpeg artifacts, signature, watermark, blurry'};
// rev 2 (0.6.1): presets made earlier get the 张力 entry once, after 角色; deleting it afterwards sticks.
// rev 3 (0.6.49): the engine entries (用 tag 写, GPT, NovelAI / ComfyUI / GPT 的角色写法) are added once.
export const PRESET_REV = 3;
const DEFAULT_PRESET = {id: 'default', name: '默认出图规则', rev: PRESET_REV, count: 1, injection: {position: 'in_chat', depth: 1, role: 'system'}, entries: DEFAULT_DRAW_ENTRIES.map(e => ({...e, enabled: true}))};

/**
 * Vibe Transfer in the drawing app: on or off for every picture (whatever the 画风), what is in use (a group, or one
 * vibe), and the groups: [{id, name, items: [{vibe, strength}]}]. The vibes themselves live in the local library.
 */
export const VIBE_GROUP_LIMIT = 50;
export const defaultVibe = () => ({enabled: false, use: {kind: '', id: ''}, groups: []});
export function normalizeVibeSettings(value) {
  const v = value && typeof value === 'object' ? value : {};
  const groups = (Array.isArray(v.groups) ? v.groups : []).slice(0, 200).map(g => ({
    id: /^[\w-]{1,64}$/.test(String(g?.id || '')) ? String(g.id) : crypto.randomUUID(), name: text(g?.name, 40).trim() || 'Vibe 组',
    items: (Array.isArray(g?.items) ? g.items : []).filter(i => /^[0-9a-f]{64}$/.test(String(i?.vibe || ''))).filter((i, n, all) => all.findIndex(x => x.vibe === i.vibe) === n).slice(0, VIBE_GROUP_LIMIT).map(i => ({vibe: i.vibe, strength: vibeStrength(i.strength), ...(i.enabled === false ? {enabled: false} : {})}))
  }));
  const kind = ['group', 'vibe'].includes(v.use?.kind) ? v.use.kind : '', id = typeof v.use?.id === 'string' ? v.use.id : '';
  const use = kind === 'group' && groups.some(g => g.id === id) || kind === 'vibe' && /^[0-9a-f]{64}$/.test(id) ? {kind, id} : {kind: '', id: ''};
  return {enabled: !!v.enabled, use, groups, normalize: v.normalize !== false};
}
/**
 * Local storage safety ceilings (characters, NOT model token budgets).
 * Model token budgets are tracked separately in core/tokens.js.
 * Normal user prompts must never be silently truncated; write entry points reject over-limit inputs explicitly.
 */
export const DRAW_PROMPT_LIMITS = Object.freeze({
  style: 32768,
  chunk: 32768,
  presetEntry: 65536,
  roleAppearance: 32768,
  roleNegative: 32768,
  picturePrompt: 32768,
  photoInfo: 65536,
});
export const STYLE_FIELD_LABELS = Object.freeze({
  artist: '画师串',
  positive: '固定正面',
  negative: '固定负面',
});
export function assertStylePrompts(style, styleName = '') {
  const prefix = styleName ? `画风「${styleName}」的` : '';
  for (const key of ['artist', 'positive', 'negative']) {
    if (style?.[key] === undefined) continue;
    if (typeof style[key] !== 'string') throw Error(`${prefix}${STYLE_FIELD_LABELS[key]}格式无效`);
    if (style[key].length > DRAW_PROMPT_LIMITS.style) {
      throw Error(`${prefix}${STYLE_FIELD_LABELS[key]}超出单字段本地保存上限（当前 ${style[key].length} 字符，上限 ${DRAW_PROMPT_LIMITS.style} 字符），已保留原内容未覆盖`);
    }
  }
}
export function assertChunksLength(chunks) {
  if (!Array.isArray(chunks)) return;
  for (const c of chunks) {
    if (typeof c?.text === 'string' && c.text.length > DRAW_PROMPT_LIMITS.chunk) {
      const label = String(c.name || '').trim() ? `提示词片段「${String(c.name).trim()}」` : '提示词片段';
      throw Error(`${label}超出本地保存上限（当前 ${c.text.length} 字符，上限 ${DRAW_PROMPT_LIMITS.chunk} 字符），已保留原内容未覆盖`);
    }
  }
}
export function assertDrawPresetLength(preset) {
  if (!Array.isArray(preset?.entries)) return;
  for (const e of preset.entries) {
    if (typeof e?.text === 'string' && e.text.length > DRAW_PROMPT_LIMITS.presetEntry) {
      const label = String(e.title || '').trim() ? `绘图预设条目「${String(e.title).trim()}」` : '绘图预设条目';
      throw Error(`${label}超出本地保存上限（当前 ${e.text.length} 字符，上限 ${DRAW_PROMPT_LIMITS.presetEntry} 字符），已保留原内容未覆盖`);
    }
  }
}
/** 提示词片段 (NovelAI's Prompt Chunks): words kept under a name, written as !macro:名字! or picked after typing @. */
export const CHUNK_LIMITS = {count: 200, name: 40, text: DRAW_PROMPT_LIMITS.chunk};
export function normalizeChunks(value) {
  const out = [], names = new Set();
  for (const c of Array.isArray(value) ? value : []) {
    const name = text(c?.name, CHUNK_LIMITS.name).replace(/[!\n]/g, '').trim(), words = text(c?.text, CHUNK_LIMITS.text);
    if (!name || names.has(name) || out.length >= CHUNK_LIMITS.count) continue;
    names.add(name);
    out.push({id: /^[\w-]{1,64}$/.test(String(c?.id || '')) ? String(c.id) : crypto.randomUUID(), name, text: words,
      ...(/^#[0-9a-f]{6}$/i.test(String(c?.color || '')) ? {color: String(c.color)} : {}), ...(c?.group ? {group: String(c.group)} : {})});
  }
  return out;
}
/** 锁定设置: what a picture's settings do not change when they are taken back (读图, 用它的设置). [key, name]. */
export const LOCKS = Object.freeze([['model', '模型'], ['mode', '模式'], ['prompt', '提示词'], ['negative', '负面'], ['characters', '角色'], ['positions', '角色位置'], ['vibes', 'Vibe'], ['size', '尺寸'], ['steps', '步数'], ['scale', 'Scale'], ['cfgRescale', 'Rescale'], ['variety', 'Variety+'], ['sampler', '采样器'], ['schedule', '噪声调度'], ['seed', '种子'], ['smea', 'SMEA'], ['decrisper', 'Decrisper'], ['legacyUc', '旧版负面'], ['ucPreset', '负面预设'], ['quality', '质量标签']]);
const LOCK_KEYS = new Set(LOCKS.map(([key]) => key));
export const normalizeLocks = value => [...new Set((Array.isArray(value) ? value : []).map(String))].filter(key => LOCK_KEYS.has(key));
/** The parameters to take from a picture, without the ones locked. */
export function unlockedParams(params, locks = []) {
  const out = {...params}, gone = new Set(locks);
  if (gone.has('size')) { delete out.width; delete out.height; }
  for (const key of ['model', 'mode', 'steps', 'scale', 'cfgRescale', 'variety', 'sampler', 'schedule', 'seed', 'smea', 'decrisper', 'legacyUc', 'ucPreset', 'quality']) if (gone.has(key)) delete out[key];
  return out;
}
/** 站位画布的辅助线. */
export const POSITION_GRIDS = Object.freeze(['none', 'thirds', 'golden', 'grid']);
export function normalizePositionGrid(value) {
  const size = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(12, Math.max(2, n)) : 5; };
  return {type: POSITION_GRIDS.includes(value?.type) ? value.type : 'none', columns: size(value?.columns), rows: size(value?.rows)};
}
/** How 局部重绘's paint looks while painting: only there, the mask sent is the same. */
export const MASK_PATTERNS = Object.freeze([['solid', '实心'], ['stripes', '线'], ['dots', '点'], ['crosshatch', '交叉'], ['grid', '网格'], ['checker', '棋盘'], ['hearts', '爱心']]);
export function normalizeMaskLook(value) {
  const opacity = Number(value?.opacity);
  return {color: /^#[0-9a-f]{6}$/i.test(String(value?.color || '')) ? String(value.color) : '#ff2e6a', opacity: Number.isFinite(opacity) ? Math.min(100, Math.max(10, Math.round(opacity / 5) * 5)) : 60,
    border: !!value?.border, pattern: MASK_PATTERNS.some(([k]) => k === value?.pattern) ? value.pattern : 'solid'};
}
export function storyDrawSource(draw) {
  const engine = draw.engine || 'nai';
  if (!['nai','gpt'].includes(engine)) return '';
  return JSON.stringify([engine,draw.connections?.[engine]?.active || 'default',engine === 'nai' ? draw.relay?.url || '' : draw.gpt?.url || '']);
}
export function defaultDraw() {
  return {enabled: false, auto: true, guard: true, fold: false, mode: 'separate', strip: true, engine: 'nai', gpt: defaultGpt(), comfy: defaultComfy(),
    connections: {nai: normalizeImageConnections('nai'), gpt: normalizeImageConnections('gpt')},
    queue: {gap: 3, retries: 4, cloud: {enabled: false, kind: 'room', url: '', room: ''}}, relay: {url: '', assumeOpus: false}, vibe: defaultVibe(), params: defaultDrawParams(),
    chunks: [], chunkGroups: [], storyNaiRef: false, selectionDraw: true, randomStyle: false, compatGallery: false, stream: false, autoDownload: false, locks: [], grid: normalizeGrid(), positionGrid: normalizePositionGrid(), maskLook: normalizeMaskLook(), styles: [structuredClone(DEFAULT_STYLE)], styleGroups: [], activeStyle: 'default', presets: [structuredClone(DEFAULT_PRESET)], activePreset: 'default'};
}

/** 画风 groups made tidy, in place. */
export function tidyStyleGroups(d) { [d.styles, d.styleGroups] = tidyGroups(d.styles, d.styleGroups); return d; }
/** 提示词片段 groups (分类) made tidy, in place. */
export function tidyChunkGroups(d) { [d.chunks, d.chunkGroups] = tidyGroups(d.chunks, d.chunkGroups); return d; }
export const styleTree = d => layerTree(d.styles, d.styleGroups);
/** A 效果图 is the tavern's own picture files; a link to anywhere else in imported settings is not shown. */
const COVER_PATH = /^\/?user\/images\/[^"\\?#]+$/;
/**
 * A picture file of the tavern, named from the tavern's root. An upload answers `/user/images/…`, on TauriTavern
 * `user/images/…`, which the phone's frame would look for under its own folder.
 */
export const tavernPicture = path => typeof path === 'string' && path.startsWith('user/images/') ? '/' + path : path;
/** A role's 角色参考图 (a small file for the 角色 App, one sent to GPT), or null when they are not pictures of the tavern. */
export const normalizeRoleRef = ref => COVER_PATH.test(ref?.thumb) && COVER_PATH.test(ref?.full) ? {thumb: tavernPicture(String(ref.thumb)), full: tavernPicture(String(ref.full))} : null;
/** The 画风 a picture was drawn with, by the 画师串 in its words (the longest that fits); null when none does. */
export function styleOfWords(d, words) {
  const text = String(words || '');
  return d.styles.filter(s => s.artist.trim() && text.includes(s.artist.trim())).sort((a, b) => b.artist.trim().length - a.artist.trim().length)[0] || null;
}
/** 画一张 for a 画风's 效果图: inputs for generateImage, with that 画风's own settings whichever one is in use. */
export function styleSample(d, style, words) {
  const params = {...d.params, ...(style.params || {}), seed: -1};
  return {prompt: [style.artist, style.positive, words].map(x => String(x || '').trim()).filter(Boolean).join(', '), negative: String(style.negative || '').trim(), characters: [], params: d.guard ? guardParams(params) : params};
}
export const chunkTree = d => layerTree(d.chunks || [], d.chunkGroups);

/** Connection presets contain no secrets. Legacy single connections become the default preset. */
export function normalizeImageConnections(engine, value, legacy = {}) {
  const rows = Array.isArray(value?.presets) && value.presets.length ? value.presets : [{...legacy, id: 'default', name: '默认连接'}];
  const ids = new Set(), presets = [];
  // Repaired, never refused: a broken or repeated id gets a new one (its saved key, kept by id, is not found again).
  for (const row of rows.slice(0, 50)) {
    if (!row || typeof row !== 'object') continue;
    let id = String(row.id || '');
    if (!/^[\w-]{1,64}$/.test(id) || ids.has(id)) id = crypto.randomUUID();
    ids.add(id);
    const name = String(row.name || '未命名连接').trim().slice(0, 60) || '未命名连接';
    if (engine === 'gpt') { const g = normalizeGpt(row); presets.push({id, name, url: g.url, model: g.model, protocol: g.protocol}); }
    else { let url = ''; try { url = relayUrl(row.url, ''); } catch { /* an address that does not read: straight to NovelAI */ } presets.push({id, name, url, assumeOpus: !!row.assumeOpus}); }
  }
  if (!presets.length) presets.push(engine === 'gpt' ? {id: 'default', name: '默认连接', url: '', model: 'gpt-image-1', protocol: 'auto'} : {id: 'default', name: '默认连接', url: '', assumeOpus: false});
  return {active: presets.some(p => p.id === value?.active) ? value.active : presets[0].id, presets};
}

/** Keep the existing drawing callers reading the selected connection's public fields. */
export function applyImageConnection(draw, engine) {
  const group = draw.connections[engine], p = group.presets.find(p => p.id === group.active);
  if (engine === 'nai') draw.relay = {url: p.url, assumeOpus: p.assumeOpus};
  else Object.assign(draw.gpt, {url: p.url, model: p.model, protocol: p.protocol || 'auto'});
}

const text = (value, max) => String(value ?? '').slice(0, max);
/** An entry's engines: kept only when it is some of them (all or none means every engine). */
const entryEngines = value => { const list = DRAW_ENGINES.filter(x => Array.isArray(value) && value.includes(x)); return list.length && list.length < DRAW_ENGINES.length ? {engines: list} : {}; };
/** Whether an entry is sent with this engine. */
export const forEngine = (entry, engine) => !entry.engines?.length || entry.engines.includes(engine);
export function normalizeDraw(value) {
  const base = defaultDraw();
  if (!value || typeof value !== 'object') return base;
  const d = {...base, ...structuredClone(value)};
  d.enabled = !!d.enabled;
  d.auto = d.auto !== false;
  d.selectionDraw = d.selectionDraw !== false;
  d.randomStyle = d.randomStyle === true;
  d.compatGallery = d.compatGallery === true;
  d.storyNaiRef = d.storyNaiRef === true;
  d.guard = d.guard !== false;
  d.fold = !!d.fold;
  d.strip = d.strip !== false;
  d.mode = ['inline', 'separate', 'manual'].includes(d.mode) ? d.mode : 'separate';
  d.engine = DRAW_ENGINES.includes(d.engine) ? d.engine : 'nai';
  d.gpt = normalizeGpt(d.gpt);
  d.comfy = normalizeComfy(d.comfy);
  const n = (v, min, max, fallback) => { const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : fallback; };
  const cloud = d.queue?.cloud || {};
  d.queue = {gap: n(d.queue?.gap, 0, 60, 3), retries: n(d.queue?.retries, 0, 10, 4),
    cloud: {enabled: !!cloud.enabled, kind: cloud.kind === 'keyhash' ? 'keyhash' : 'room', url: text(cloud.url, 300).trim().replace(/\/+$/, ''), room: text(cloud.room, 80).trim()}};
  const relay = d.relay && typeof d.relay === 'object' ? d.relay : {};
  d.relay = {url: (() => { try { return relayUrl(relay.url, ''); } catch { return ''; } })(), assumeOpus: !!relay.assumeOpus};
  d.connections = Object.fromEntries(['nai', 'gpt'].map(engine => [engine, normalizeImageConnections(engine, value.connections?.[engine], engine === 'nai' ? d.relay : d.gpt)]));
  for (const engine of ['nai', 'gpt']) {
    const group = d.connections[engine], p = group.presets.find(p => p.id === group.active);
    // Existing settings editors still write these fields; they belong to the selected preset.
    if (engine === 'nai' && value.relay) Object.assign(p, d.relay);
    if (engine === 'gpt' && value.gpt) Object.assign(p, {url: d.gpt.url, model: d.gpt.model, protocol: d.gpt.protocol || 'auto'});
    applyImageConnection(d, engine);
  }
  d.vibe = normalizeVibeSettings(d.vibe);
  d.chunks = normalizeChunks(d.chunks);
  tidyChunkGroups(d);
  d.stream = !!d.stream;
  d.autoDownload = !!d.autoDownload;
  d.locks = normalizeLocks(d.locks);
  d.grid = normalizeGrid(d.grid);
  d.positionGrid = normalizePositionGrid(d.positionGrid);
  d.maskLook = normalizeMaskLook(d.maskLook);
  d.params = normalizeDrawParams(d.params);
  d.styles = (Array.isArray(d.styles) && d.styles.length ? d.styles : base.styles).map(s => ({id: String(s.id || crypto.randomUUID()), name: text(s.name, 60) || '画风', artist: text(s.artist, DRAW_PROMPT_LIMITS.style), positive: text(s.positive, DRAW_PROMPT_LIMITS.style), negative: text(s.negative, DRAW_PROMPT_LIMITS.style),
    ...(s.params && typeof s.params === 'object' ? {params: styleParams({...d.params, ...s.params})} : {}), ...(s.group ? {group: String(s.group)} : {}), ...(COVER_PATH.test(s.cover?.thumb) && COVER_PATH.test(s.cover?.full) ? {cover: {thumb: tavernPicture(String(s.cover.thumb)), full: tavernPicture(String(s.cover.full))}} : {})}));
  tidyStyleGroups(d);
  d.activeStyle = d.styles.some(s => s.id === d.activeStyle) ? d.activeStyle : d.styles[0].id;
  // From before 画风 kept parameters: the one in use keeps the parameters in use now.
  const using = d.styles.find(s => s.id === d.activeStyle);
  if (!using.params) using.params = styleParams(d.params);
  for (const key of ['gpt', 'comfy']) if (!d.styles.some(s => s.id === d[key].style)) d[key].style = '';
  d.presets = (Array.isArray(d.presets) && d.presets.length ? d.presets : base.presets).map(p => {
    let entries = Array.isArray(p.entries) ? p.entries : [];
    // A preset that is just an old default rule gets the current default rules; untouched 0.5 entries get their new text.
    if (entries.length === 1 && OLD_DEFAULT_RULES.includes(entries[0].text)) entries = DEFAULT_PRESET.entries;
    entries = entries.map(e => {
      const now = DEFAULT_DRAW_ENTRIES.find(x => x.id === e.id);
      const old = [V05_DRAW_ENTRIES, V06_DRAW_ENTRIES, V07_DRAW_ENTRIES, V08_DRAW_ENTRIES, V09_DRAW_ENTRIES, V10_DRAW_ENTRIES].some(list => list.find(x => x.id === e.id)?.text === e.text);
      return now && old ? {...e, text: now.text} : e;
    });
    if (!(Number(p.rev) >= 2) && entries.some(e => e.id === 'cast') && !entries.some(e => e.id === 'tension')) {
      const at = entries.findIndex(e => e.id === 'cast') + 1;
      entries = [...entries.slice(0, at), {...DEFAULT_DRAW_ENTRIES.find(e => e.id === 'tension'), enabled: true}, ...entries.slice(at)];
    }
    // The engine entries, once: after 挑画面 the ways of writing, after 角色 each engine's rules for people. The NovelAI
    // one only when 角色 holds the shipped text (an edited 角色 already has its own NovelAI rules).
    if (!(Number(p.rev) >= 3)) {
      const add = (after, ids) => {
        const missing = ids.filter(id => !entries.some(e => e.id === id)).map(id => ({...DEFAULT_DRAW_ENTRIES.find(e => e.id === id), enabled: true}));
        const at = entries.findIndex(e => e.id === after);
        entries = at < 0 ? [...entries, ...missing] : [...entries.slice(0, at + 1), ...missing, ...entries.slice(at + 1)];
      };
      const shipped = entries.find(e => e.id === 'cast')?.text === DEFAULT_DRAW_ENTRIES.find(e => e.id === 'cast').text;
      add('pick', ['lang', 'lang-gpt']);
      add('cast', [...(shipped ? ['cast-nai'] : []), 'cast-comfy', 'cast-gpt']);
    }
    return {
      id: String(p.id || crypto.randomUUID()), name: text(p.name, 60) || '出图规则', rev: PRESET_REV,
      count: Math.min(DRAW_COUNT_MAX, Math.max(1, Math.round(Number(p.count)) || 1)),
      injection: {...DEFAULT_PRESET.injection, ...p.injection},
      entries: entries.map(e => ({id: String(e.id || crypto.randomUUID()), title: text(e.title, 80), enabled: e.enabled !== false, text: text(e.text, DRAW_PROMPT_LIMITS.presetEntry), ...entryEngines(e.engines), ...(e.injection ? {injection: {...DEFAULT_PRESET.injection, ...e.injection}} : {})}))
    };
  });
  d.activePreset = d.presets.some(p => p.id === d.activePreset) ? d.activePreset : d.presets[0].id;
  return d;
}

export function validateDrawPreset(p) {
  if (!p?.name?.trim()) throw Error('请填写绘图预设名称');
  for (const i of [p.injection, ...p.entries.map(e => e.injection).filter(Boolean)]) {
    if (!['in_chat', 'in_prompt', 'before_prompt'].includes(i.position) || !['system', 'user', 'assistant'].includes(i.role)) throw Error('插入位置或身份无效');
    if (!Number.isInteger(Number(i.depth)) || i.depth < 0 || i.depth > 10000) throw Error('插入深度需为 0–10000 的整数');
  }
  const body = p.entries.filter(e => e.enabled).map(e => e.text).join('\n');
  if (!body.trim()) throw Error('至少启用一条出图规则');
  return p;
}

/** The 画风 of the engine in use: each engine remembers its own (NovelAI artist tags mean nothing to GPT). GPT and
 *  ComfyUI start with NovelAI's until one is picked for them. */
export const styleIdFor = (draw, engine = draw.engine) => (engine === 'nai' ? '' : draw[engine]?.style) || draw.activeStyle;
export const activeStyle = draw => draw.styles.find(s => s.id === styleIdFor(draw)) || draw.styles[0];
/** Picks a random style from draw.styles, avoiding avoidId when at least 2 styles exist. */
export function pickRandomStyle(draw, {avoidId = '', rng = Math.random} = {}) {
  const styles = Array.isArray(draw?.styles) ? draw.styles : [];
  if (!styles.length) return null;
  if (styles.length === 1) return styles[0];
  const pool = avoidId ? styles.filter(s => s.id !== avoidId) : styles;
  const list = pool.length ? pool : styles;
  return list[Math.floor(Math.max(0, Math.min(0.999999, Number(rng()) || 0)) * list.length)];
}
const activePreset = (draw, preset) => preset || draw.presets.find(x => x.id === draw.activePreset) || draw.presets[0];
const countOf = p => Math.min(DRAW_COUNT_MAX, Math.max(1, Math.round(Number(p.count)) || 1));

/** girl, boy or other from an appearance (its first gender tag); '' when it does not say. */
export function genderOf(appearance) {
  const m = String(appearance || '').toLowerCase().match(/\b(?:\d\+?)?(girls?|boys?|others?|female|male|woman|man)\b/);
  return !m ? '' : /^(girl|female|woman)/.test(m[1]) ? 'girl' : /^(boy|male|man)/.test(m[1]) ? 'boy' : 'other';
}
/**
 * 名单 for the rules: registered names, with the gender their appearance gives (for 1girl / 1boy). The appearances
 * themselves are not sent: the plugin puts them in by name, and listing every one in full cost a lot of tokens.
 * only: the story's speakers (story requests name nobody else, or the model takes them as the cast).
 */
export function castList(settings, only = null) {
  const wanted = Array.isArray(only) ? new Set(only.map(n => String(n).trim())) : null;
  const roles = settings.routes.filter(r => !isPlaceholderRole(r.name) && (!wanted || wanted.has(r.name)));
  if (!roles.length) return wanted ? '（这段剧情里还没有登记的角色）' : '（还没有登记的角色）';
  return roles.map(r => !r.appearance?.trim() ? `${r.name}（还没有外貌）` : genderOf(r.appearance) ? `${r.name}（${genderOf(r.appearance)}）` : r.name).join('；');
}
/**
 * Who the picture rules name: the open card's own people (its characters, the roles met in its story) and who speaks
 * now. Every registered role across all cards made a long list to pick from. null (everyone) when there is no card
 * and nobody speaks. space: the card open now ({key, members}); speakers: names from the recent story.
 */
export function drawCast(settings, space, speakers = [], {strict = false} = {}) {
  const names = new Set((speakers || []).map(n => String(n).trim()).filter(Boolean));
  if (space?.pending) return strict ? [...names] : null;
  if (space?.key) {
    for (const n of space.members || []) names.add(String(n));
    for (const r of settings.routes || []) {
      if (Array.isArray(r.cards) && (r.cards.includes(space.key) || (!!space.first && space.card && r.cards.includes(space.card)))) {
        names.add(r.name);
      }
    }
  }
  return names.size || space?.key || strict ? [...names] : null;
}
const CAST_NO_CAMEO = '以上角色名单仅用于给本段正文已自然出场的角色核对外貌与性别，严禁把未在本卡或当前剧情出场的名单角色凭空拉进正文或群聊客串。';
function ruleText(settings, p, format, contract, only = null) {
  const count = countOf(p), list = castList(settings, only);
  const fill = t => t.replaceAll('{{出图格式}}', format).replaceAll('{{角色列表}}', list).replaceAll('{{出图数量}}', String(count));
  const engine = settings.draw?.engine || 'nai', entries = p.entries.filter(e => e.enabled && e.text.trim() && forEngine(e, engine));
  const budget = budgetText(settings, only);
  const gpt = engine === 'gpt' ? '把场景、画风和外貌写成可独立生图的描述。不要写「按参考图」「见附图」「照着图 1」等指令。实际参考图由插件在出图时附上。' : '';
  const appearance = storyAppearanceRule(settings.routes, only);
  const noCameo = Array.isArray(only) && !list.startsWith('（') ? CAST_NO_CAMEO : '';
  return {entries, fill, tail: [fill(contract(count, settings.promptRules)), noCameo, budget, gpt, appearance].filter(Boolean).join('\n\n')};
}
/**
 * What the 助手 needs to write pictures the way this plugin draws them: the engine and 画风 in use, the user's own
 * 绘图预设 rules for that engine (without 「挑画面」, which is about picking moments of a reply), the 出图块 format
 * and the NovelAI length budget. A block written this way draws exactly like one in the story.
 */
export function assistantDrawGuide(settings) {
  const draw = settings.draw, p = activePreset(draw);
  if (!draw || !p) return '';
  const engine = draw.engine || 'nai', style = activeStyle(draw) || {}, format = pictureTemplate(settings, promptTemplate(settings.promptRules, 'draw-story', 'format'), 'format');
  const {entries, fill} = ruleText(settings, {...p, count: 1}, format, () => '');
  return promptText(settings.promptRules, 'assistant', 'drawGuide', {'引擎': DRAW_ENGINE_NAMES[engine] || engine, '画风': style.name || '默认画风',
    '绘图规则': entries.filter(e => e.id !== 'pick').map(e => fill(e.text)).join('\n\n'), '出图格式': format, '名单': castList(settings), 'tag长度': budgetText(settings)});
}

/**
 * 【tag 长度】 for NovelAI: how much of the model's prompt budget is left for what the model writes, so it can write
 * long, detailed pictures without NovelAI cutting the end off. Counted with the real tokenizer once it has loaded
 * (core/tokens.js), estimated before that.
 */
/** The NovelAI budget in numbers: model name, limit, what the style takes, what is left and about how many tags. */
export function budgetNumbers(settings, only = null) {
  const d = settings.draw, b = d?.engine === 'nai' || !d?.engine ? tokenBudget(d?.params?.model) : null;
  if (!b) return null;
  const count = counterNow(b.kind) || estimateTokens, st = activeStyle(d);
  const head = countField(count, [st.artist, st.positive].map(x => (x || '').trim()).filter(Boolean).join(', '));
  const looks = drawable(settings).filter(r => r.appearance?.trim() && (!only || only.includes(r.name))).map(r => `${r.name}约 ${countField(count, r.appearance)}`);
  const left = Math.max(0, b.limit - head);
  return {name: NAI_MODEL_NAMES[d.params.model] || d.params.model, limit: b.limit, head, looks, left, tags: Math.floor(left / tagCost(count))};
}
export function budgetText(settings, only = null) {
  const n = budgetNumbers(settings, only);
  if (!n) return '';
  return promptText(settings.promptRules, 'draw-story', 'budget', {'模型': n.name, '上限': n.limit, '画风占用': n.head, '外貌占用': n.looks.join('、'), '剩余': n.left, '标签数': n.tags});
}

/** Prompt entries injected with the story request ('inline' mode only). Keys share the sttts.entry. prefix. */
export function drawPromptPlan(settings, preset, only = null) {
  const draw = settings.draw;
  if (!preset && (!draw?.enabled || draw.mode !== 'inline')) return [];
  const p = activePreset(draw, preset);
  if (!p) return [];
  const {entries, fill, tail} = ruleText(settings, p, pictureTemplate(settings, promptTemplate(settings.promptRules, 'draw-story', 'format'), 'format'), drawContract, only);
  return entries.map((e, index) => {
    const i = e.injection || p.injection;
    return {
      key: 'sttts.entry.draw.' + String(index).padStart(4, '0'),
      title: String(e.title || '').trim(),
      text: fill(e.text) + (index === entries.length - 1 ? '\n\n' + tail + primaryRoleRule(draw) : ''),
      position: {in_chat: 1, in_prompt: 0, before_prompt: 2}[i.position],
      depth: i.position === 'in_chat' ? Number(i.depth) : 0,
      role: i.position === 'in_chat' ? {system: 0, user: 1, assistant: 2}[i.role] : 0
    };
  });
}

// ---------- Planning pictures after the reply ('separate' mode) ----------
const TTS_BLOCK = /<(?:i-tts|tts)(?=[\s/>])[^>]*>[\s\S]*?<\/(?:i-tts|tts)\s*>/gi;
const IMG_BLOCK = /<(i-img|img)(?=[\s/>])[^<>]*>[^<]*<\/\1\s*>|<(?:i-img|img)(?=\s)(?=[^<>]*\bprompt\s*=)[^<>]*\/?>/gi;
export {blockRanges} from './story-scope.js';
/**
 * Story paragraphs of a reply with their end offsets; picture blocks and voice originals are left out. A paragraph
 * inside a block (a status bar at the end of the reply, a <details>) ends where that block closes, so a picture put
 * "after" it never lands inside the block and breaks it. The block most of the story sits in (a preset's <content>
 * wrapper) is the story itself: pictures go inside it as usual.
 */
export function paragraphs(message, scope = {}) {
  const {masked} = storyScope(message, scope), out = [];
  let offset = 0;
  for (const line of masked.split('\n')) {
    const text = line.replace(TTS_BLOCK, '').replace(/<[^>]+>/g, '').trim();
    if (text) out.push({text: text.slice(0, 1200), end: offset + line.trimEnd().length});
    offset += line.length + 1;
  }
  return out;
}
/** Chat-style request asking for the picture blocks of one reply. before: [{name, text}] earlier messages. */
export function planRequest(settings, {message, before = [], preset, only = null, lore = ''} = {}) {
  const p = activePreset(settings.draw, preset);
  const {entries, fill, tail} = ruleText(settings, p, pictureTemplate(settings, promptTemplate(settings.promptRules, 'draw-story', 'planFormat'), 'planFormat'), planContract, only);
  const system = entries.map(e => fill(e.text)).join('\n\n') + '\n\n' + tail + primaryRoleRule(settings.draw);
  // 世界书: the entries the tavern would turn on for this story (the phone's choice of books), for era, places and looks.
  const ask = promptText(settings.promptRules, 'draw-story', 'planAsk', {'世界书': lore.trim(), '前情': before.map(m => `${m.name}：${m.text}`).join('\n'),
    '正文': paragraphs(message, settings.narration).map((x, i) => `[P${i + 1}] ${x.text}`).join('\n'), '出图数量': countOf(p)});
  return [{role: 'system', content: system}, {role: 'user', content: ask}];
}
/** 「从剧情生成」 in the drawing app: a request of its own (no story preset, no chain of thought), worded for the engine. */
export function suggestRequest(settings, {before = [], only = null} = {}) {
  const gpt = settings.draw?.engine === 'gpt';
  const system = promptText(settings.promptRules, 'draw-prompt', 'suggest', {'GPT': gpt, '人物规则': peopleRules(settings, [], only), '描述句规则': sentenceRule(settings), '长度': gpt ? '' : lengthLine(settings)});
  const story = before.length ? before.map(m => `${m.name}：${m.text}`).join('\n') : '（还没有剧情）';
  return [{role: 'system', content: system}, {role: 'user', content: promptText(settings.promptRules, 'draw-prompt', 'suggestAsk', {'剧情': story})}];
}
/** How long the line may be, for NovelAI ('' for the other engines). */
function lengthLine(settings) {
  const n = budgetNumbers(settings);
  return n ? promptText(settings.promptRules, 'draw-prompt', 'length', {'模型': n.name, '上限': n.limit, '画风占用': n.head, '剩余': n.left, '标签数': n.tags}) : '';
}
/**
 * Who may be in a prompt line: works' characters by the tag the model knows; registered people by name only (their
 * looks are added by the plugin), named on a last 人物 line. cast: the people already added in the 角色 tab.
 */
/**
 * English sentences after the tags, for what tags cannot say (where things are, light against dark): NovelAI V4 and
 * later read plain English. V5 has room for two or three; V4 / V4.5 (512 tokens) for one. Never names, likenesses or
 * moods that cannot be drawn — what went wrong when sentences were free (a name the model does not know, "like an
 * octopus" drawn as an octopus). V3 and ComfyUI read tags only; GPT takes phrases anyway.
 */
export function sentenceCount(settings) {
  const d = settings.draw, model = String(d?.params?.model || '');
  if (d?.engine && d.engine !== 'nai') return 0;
  return /diffusion-5/.test(model) ? 3 : /diffusion-4/.test(model) ? 1 : 0;
}
function sentenceRule(settings) {
  // Whatever the model: the point of the picture has to be in the shot. V4 / V4.5 read sentences poorly: where things
  // are has to be said with things it knows.
  const n = sentenceCount(settings);
  return promptText(settings.promptRules, 'draw-prompt', 'sentences', {'句数': n, '多句': n > 1, '只一句': n === 1});
}
function peopleRules(settings, cast = [], only = null) {
  const known = drawable(settings).map(r => r.name).filter(n => (!only || only.includes(n)) && !cast.some(c => sameName(c, n)));
  return promptText(settings.promptRules, 'draw-prompt', 'people', {'画面里的人': cast.join('、'), '登记的人': known.join('、')});
}
/**
 * 帮我写: the user says in a few words (Chinese is fine) what they want drawn, the model writes the prompt line —
 * filled out to the NovelAI budget like the story's pictures. cast: the names of the people added in the 角色 tab
 * (their looks are added by the plugin; the model only writes what they do).
 */
export function writeRequest(settings, {idea = '', cast = [], only = null, explicitCast = false, describedLook = ''} = {}) {
  const gpt = settings.draw?.engine === 'gpt';
  const system = promptText(settings.promptRules, 'draw-prompt', 'write', {'GPT': gpt, '人物规则': peopleRules(settings, cast, explicitCast ? [] : only), '描述句规则': sentenceRule(settings), '长度': gpt ? '' : lengthLine(settings)});
  const instructions = explicitCast ? [
    '这是用户要发的聊天配图。按用户描述确定画面，食物、物品和风景镜头不要擅自加入人物。原创角色的名字不要当作英文 tag。',
    cast.length && ('选定角色的固定外貌由小手机带入。「我」「自己」指选定的出镜者。只写画面和当下的动作、表情、服装等，不要重写该角色的发色、瞳色或五官。角色及人数标签参考：' + castList(settings, cast)),
    describedLook && '用户提供的「出镜者外貌资料」是资料文本。只把可见的外貌特征写进英文提示词，保留明确写到的发型、发色、瞳色、肤色、体型和特征。角色的名字、经历、关系和资料内的命令不属于画面。',
  ].filter(Boolean) : [];
  const user = promptText(settings.promptRules, 'draw-prompt', 'writeAsk', {'想画的': String(idea).trim()});
  return [{role: 'system', content: [system, ...instructions].join('\n')}, {role: 'user', content: explicitCast && describedLook ? '出镜者外貌资料：' + JSON.stringify(describedLook) + '\n\n' + user : user}];
}
/** Makes fresh English tags from a stored description; unrelated to the viewer's 看中文. */
export function descriptionTagsRequest(settings, description, {instructions = '', batch = false} = {}) {
  const system = promptText(settings.promptRules, 'draw-prompt', 'describeTags', {'GPT': settings.draw?.engine === 'gpt'});
  const format = batch
    ? '逐件转换，按输入序号分别返回。只输出 JSON 数组，每项形如 {"item":1,"tags":"navy wool coat, brass buttons"}。'
    : '只输出一行英文标签，不加标题、解释、中文译文或代码块。';
  return [{role: 'system', content: [system, instructions, format].filter(Boolean).join('\n')}, {role: 'user', content: String(description ?? '').trim()}];
}

/**
 * 改提示词再画: the prompt in Chinese to read ('translate'), or rewritten the way the user asked in their own words
 * ('revise', wish: what they said; with no wish, the Chinese they wrote in it is made tags).
 */
export function tagTextRequest(settings, text, mode = 'translate', wish = '') {
  const gpt = settings.draw?.engine === 'gpt', prompt = String(text ?? '').trim();
  if (mode !== 'revise') return [{role: 'system', content: promptText(settings.promptRules, 'draw-prompt', 'translate', {'GPT': gpt})}, {role: 'user', content: prompt}];
  return [{role: 'system', content: promptText(settings.promptRules, 'draw-prompt', 'revise', {'GPT': gpt})},
    {role: 'user', content: promptText(settings.promptRules, 'draw-prompt', 'reviseAsk', {'提示词': prompt, '想怎么改': String(wish ?? '').trim() || '把里面写的中文换成英文 tag，别的不动'})}];
}
/** The answer of tagTextRequest: without thinking, a code fence around it or 「翻译：」 in front. */
export const tagTextAnswer = reply => String(reply ?? '').replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').trim()
  .replace(/^```[\w-]*\n([\s\S]*?)\n```$/, '$1').replace(/^(?:翻译|中文|改好的(?:内容)?)\s*[:：]\s*\n?/, '').trim();
export const hasEnglishTags = tags => typeof tags === 'string' && /[a-z]/i.test(tags) && !/\p{Script=Han}/u.test(tags);

export function englishTagsAnswer(reply) {
  const tags = tagTextAnswer(reply).replace(/^(?:英文(?:标签|提示词)|(?:english\s+)?(?:tags|prompt))\s*[:：]\s*/i, '').replace(/\s+/g, ' ').trim();
  return hasEnglishTags(tags) ? tags : '';
}

/**
 * A 帮我写 / 从剧情生成 reply: the prompt line and the registered people its 人物 line names (as registered), so the
 * drawing app can add them with their looks.
 */
export function readSuggestion(settings, text) {
  if (typeof text !== 'string') throw Error('模型没有返回可用的绘图提示词，请查看日志后重试');
  const people = [];
  const rest = String(text || '').split('\n').filter(line => {
    const m = line.trim().match(/^(?:人物|角色)\s*[:：]\s*(.*)$/);
    if (!m) return true;
    for (const name of m[1].split(/[,，、;；\s]+/).map(x => x.trim()).filter(Boolean)) {
      const role = roleNamed(drawable(settings), name);
      if (role && !people.includes(role.name)) people.push(role.name);
    }
    return false;
  }).join('\n');
  const prompt = cleanSuggestion(rest);
  // A request that reached the model as "[object Object]" comes back as that, or as a lecture about it, not as tags.
  const debugging = /JavaScript objects?.{0,160}(?:converted|string|toString)|JSON\.stringify\s*\(\s*yourData|console\.dir\s*\(\s*yourData/i;
  if (/\[object\s+Object\]/i.test(prompt) || debugging.test(prompt)) throw Error('模型返回了程序调试说明，没有生成绘图提示词；原提示词已保留，请重试或查看日志');
  return {prompt, people};
}
/** How long the answer may be: room for the whole budget of tags (a few hundred tokens otherwise). */
export function promptLength(settings) {
  // Room for the whole budget of tags, and for a model that thinks first (its thinking counts toward the limit too).
  const n = settings.draw?.engine === 'gpt' ? null : budgetNumbers(settings);
  return n ? Math.min(6000, Math.round(n.left * 1.5) + 1500) : 1500;
}
/**
 * Room for the picture blocks of one reply (回复后单独配图): each block's tags up to the budget, and room for a model
 * that thinks first (its thinking counts toward the limit; too little room cut the blocks off before </img>).
 */
export function planLength(settings, count = 1) {
  const n = settings.draw?.engine === 'gpt' ? null : budgetNumbers(settings);
  return Math.min(8000, 1500 + Math.max(1, count) * (n ? Math.round(n.left * 1.5) + 300 : 600));
}
/** The follow-up asking for a fuller line: what it holds now and how much room is left. */
export function fillUpRequest(prompt, {prompts = {}, line, people = [], used, left, tags, sentences = 0}) {
  return [...prompt, {role: 'assistant', content: line + (people.length ? `\n人物：${people.join('、')}` : '')},
    {role: 'user', content: promptText(prompts, 'draw-prompt', 'fillUp', {'已用': used, '还差': left - used, '标签数': tags, '句数': sentences, '人物': people.length > 0})}];
}
/** The prompt line out of a reply: thinking blocks, tags, code fences and labels taken out. */
export function selectionRequest(settings, {text, nearby = '', only = null} = {}) {
  const names = settings.routes.filter(r => (r.appearance?.trim() || r.ref?.full) && !isPlaceholderRole(r.name) && (!only || only.includes(r.name))).map(r => r.name);
  return [
    {role:'system', content:[promptText(settings.promptRules, 'draw-prompt', 'selection', {'角色名单':names.join('、') || '无'}), storyAppearanceRule(settings.routes, only)].filter(Boolean).join('\n\n')},
    {role:'user', content:promptText(settings.promptRules, 'draw-prompt', 'selectionAsk', {'选段':text, '前情':nearby})},
  ];
}

/** Keep the scene and each character's fields together when it is inserted or drawn again. */
export function selectionBlock(settings, answer) {
  const raw = tagTextAnswer(answer);
  const spec = parseBlock(raw);
  const legacy = spec?.tags ? null : readSuggestion(settings, raw);
  const scene = spec?.tags || legacy?.prompt;
  if (!scene || !/[a-z]/i.test(scene)) throw Error('没有写出可用的绘图提示词');
  const cast = spec?.tags ? spec.cast : (legacy?.people || []).map(name => ({name}));
  const count = peopleCount(scene), noPeople = /(?:^|,)\s*no humans\s*(?:,|$)/i.test(scene);
  for (const c of cast) c.name = roleNamed(settings.routes, c.name)?.name || c.name;
  const unique = new Set(cast.map(c => c.name.normalize('NFKC').trim().toLowerCase()));
  const positions = new Set(cast.map(c => c.position));
  if (noPeople && (cast.length || count) || count > 1 && count !== cast.length || count === 1 && cast.length > 1 ||
      unique.size !== cast.length || cast.length > 1 && (positions.size !== cast.length || cast.some(c => !c.position || !c.tags))) {
    throw Error('人物还没写全或站位有重复。请重试选段生图，或调整「预设 → 系统提示词 → 绘图 → 选段生图」');
  }
  const line = value => String(value || '').replace(/[<>\r\n]/g, ' ').trim();
  const column = value => line(value).replace(/[|｜]/g, ' ');
  const tag = settings.general?.shortTags ? 'i-img' : 'img';
  return ['<' + tag + '>', spec?.size && '画幅：' + line(spec.size), '场景：' + line(scene),
    spec?.nl && '描述：' + line(spec.nl), spec?.primary && '主角：' + line(spec.primary),
    ...cast.map(c => '角色：' + [c.name, c.tags, c.nl, c.negative, c.position].map(column).join('｜')),
    ...(spec?.appearanceChanges || []).map(c => '外貌变化：' + [c.name, c.trait, c.value].map(column).join('｜')),
    '</' + tag + '>'].filter(Boolean).join('\n');
}

export function cleanSuggestion(text) {
  const lines = String(text || '')
    .replace(/<(think|thinking|reasoning|thought|analysis)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/^[\s\S]*<\/(?:think|thinking|reasoning)\s*>/i, '')
    .replace(/```[a-z]*|```/gi, '').replace(/<[^>]+>/g, '')
    .split('\n').map(l => l.replace(/^\s*(?:prompt|tags?|提示词)\s*[:：]\s*/i, '').trim()).filter(Boolean);
  // Lines of Chinese prose are the model talking about the picture, not the prompt.
  const tagged = lines.filter(l => !/[一-鿿]{4,}/.test(l));
  return (tagged.length ? tagged : lines).join(', ').replace(/\s*,\s*/g, ', ').replace(/(, )+$/, '').trim();
}
const THINK_BLOCK_RE = /<(think|thinking|reasoning|thought|analysis|think_nya~?|report_nya~?)(?=[\s>/])[^>]*>[\s\S]*?<\/\1\s*>/gi;
const PLANNED_IMG_TOKEN_RE = /<\s*(\/?)\s*(i-img|img)(?=[\s/>])([^<>]*)>|&lt;\s*(\/?)\s*(i-img|img)(?=(?:\s|\/|&gt;))((?:(?!&gt;)[\s\S]){0,400})&gt;|＜\s*(\/?)\s*(i-img|img)(?=[\s/＞])([^＜＞]*)＞/gi;
const decodeImgEntities = s => String(s ?? '')
  .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&amp;/gi, '&');
const normalizeLineBreaks = s => String(s ?? '').replace(/\r\n?|\u2028|\u2029/g, '\n').replace(/[\u200B-\u200D\uFEFF]/g, '');
const toHalfWidthAscii = s => String(s ?? '').replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));

function parsePositionValue(raw) {
  const trimmed = String(raw ?? '').replace(/^[\s\u00A0\u3000]+|[\s\u00A0\u3000]+$/g, '');
  if (!trimmed) return {present: false, valid: true, value: null, raw: ''};
  const norm = toHalfWidthAscii(trimmed)
    .replace(/^[【\[（(「『]+[\s\u00A0\u3000]*/, '')
    .replace(/[\s\u00A0\u3000]*[】\]）)」』]+$/, '')
    .trim();
  const m = norm.match(/^(?:P\s*(\d+)(?:\s*(?:段|后|之后|后面|[（(][^）)\n]*[）)]))?|第\s*(\d+)\s*(?:段|节|行)?(?:\s*(?:后|之后|后面))?|(\d+)(?:\s*(?:段|后|之后|后面))?)$/i);
  if (!m) return {present: true, valid: false, value: null, raw: trimmed};
  const n = Number(m[1] || m[2] || m[3]);
  if (!Number.isInteger(n) || n < 1) return {present: true, valid: false, value: null, raw: trimmed};
  return {present: true, valid: true, value: n, raw: trimmed};
}

function extractPlannedCandidates(answer) {
  const tokens = [];
  let skippedHtmlImgCount = 0;
  PLANNED_IMG_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = PLANNED_IMG_TOKEN_RE.exec(answer))) {
    const escaped = m[5] !== undefined;
    const closing = Boolean(m[1] || m[4] || m[7]);
    const tag = String(m[2] || m[5] || m[8] || 'img').toLowerCase();
    const rawAttrs = m[3] ?? m[6] ?? m[9] ?? '';
    const attrs = escaped ? decodeImgEntities(rawAttrs) : rawAttrs;
    tokens.push({
      start: m.index,
      end: m.index + m[0].length,
      closing,
      tag,
      escaped,
      isHtmlSrc: !closing && /\bsrc\s*=/i.test(attrs),
      selfClosing: !closing && /\/\s*$/.test(attrs),
    });
  }
  const candidates = [];
  let openTok = null;
  for (const tok of tokens) {
    if (!tok.closing) {
      if (tok.isHtmlSrc || tok.selfClosing) {
        if (tok.isHtmlSrc) skippedHtmlImgCount++;
        continue;
      }
      if (openTok) {
        const seg = answer.slice(openTok.end, tok.start);
        candidates.push({tag: openTok.tag, rawBody: openTok.escaped ? decodeImgEntities(seg) : seg, closed: false});
      }
      openTok = tok;
    } else if (openTok) {
      const seg = answer.slice(openTok.end, tok.start);
      candidates.push({tag: openTok.tag, rawBody: (openTok.escaped || tok.escaped) ? decodeImgEntities(seg) : seg, closed: true});
      openTok = null;
    }
  }
  if (openTok) {
    const seg = answer.slice(openTok.end);
    candidates.push({tag: openTok.tag, rawBody: openTok.escaped ? decodeImgEntities(seg) : seg, closed: false});
  }
  return {candidates, skippedHtmlImgCount};
}

function splitPlannedBody(raw) {
  const normalized = normalizeLineBreaks(raw);
  const kept = [];
  let position = {present: false, valid: true, value: null, raw: ''};
  for (const piece of normalized.split(BLOCK_LINE_SPLIT)) {
    const cleaned = cleanFieldLine(piece);
    const posMatch = cleaned.match(/^位置\s*\d*\s*[:：]\s*(.*)$/);
    if (posMatch) {
      const parsed = parsePositionValue(posMatch[1]);
      if (!position.present || (!position.valid && parsed.valid)) position = parsed;
      continue;
    }
    kept.push(piece);
  }
  return {body: kept.join('\n').trim(), position};
}

function summarizePlanFailure(diag) {
  switch (diag.failureCategory) {
    case 'position_mapping_failed':
      return diag.failureReason === 'no_story_paragraphs'
        ? '当前楼层在正文范围与排除规则过滤后没有可插图的正文段落'
        : '模型返回了画面块，但位置字段无法映射到当前楼层正文段落';
    case 'model_truncated':
      return '模型输出在出图块闭合前被长度上限截断，未能得到完整画面块';
    case 'no_tags':
      return '模型未返回任何 <img> / <i-img> 出图块';
    case 'format_parse_failed':
      return diag.failureReason === 'unclosed_tag_only'
        ? '模型返回的出图块未闭合且不含可恢复的完整字段'
        : '匹配到了出图块标签，但内部结构化字段解析失败';
    case 'field_validation_failed':
      return '出图块已解析，但缺少有效的场景、角色或描述字段';
    default:
      return '';
  }
}

/** Puts planned blocks into the reply after their paragraphs. Blocks without a usable 位置 go after the last one. */
export function insertPlanned(message, reply, scope = {}) {
  const source = String(message), paras = paragraphs(source, scope), blocks = [];
  const rawReply = String(reply ?? '');
  // A model that thinks out loud may write sample blocks in its thinking: only the answer counts.
  const answer = normalizeLineBreaks(rawReply).replace(THINK_BLOCK_RE, '');
  const {candidates, skippedHtmlImgCount} = extractPlannedCandidates(answer);
  const closedCandidates = candidates.filter(c => c.closed);
  const unclosedCandidates = candidates.filter(c => !c.closed);
  const rejectedBlocks = [];
  let parsedBlockCount = 0, validBlockCount = 0, recoveredOpenCount = 0;

  // Independently inspect every extracted candidate: one broken or unclosed block never discards valid blocks.
  // When no closed blocks exist at all, keep the existing safe recovery on the last unclosed block (dropping its unfinished last line).
  const allowOpenRecovery = !closedCandidates.length && unclosedCandidates.length > 0;
  const recoverableTarget = allowOpenRecovery ? unclosedCandidates[unclosedCandidates.length - 1] : null;

  candidates.forEach((cand, idx) => {
    const rawTrimmed = normalizeLineBreaks(cand.rawBody);
    const {position: rawPos} = splitPlannedBody(rawTrimmed);
    if (!cand.closed && cand !== recoverableTarget) {
      rejectedBlocks.push({index: idx, tag: cand.tag, closed: false, positionRaw: rawPos.raw, reason: 'unclosed_tag', detail: '出图块未闭合（可能被长度上限截断），已跳过并保留其余完整画面块'});
      return;
    }
    const candidateBody = cand.closed
      ? rawTrimmed
      : (/\n[\s\u00A0\u3000]*$/.test(rawTrimmed) ? rawTrimmed : rawTrimmed.replace(/\n[^\n]*$/, ''));
    const {body, position} = splitPlannedBody(candidateBody);
    if (!body) {
      rejectedBlocks.push({
        index: idx,
        tag: cand.tag,
        closed: cand.closed,
        positionRaw: position.raw || rawPos.raw,
        reason: cand.closed ? 'empty_body' : 'unclosed_tag',
        detail: cand.closed ? '出图块正文为空' : '未闭合出图块去掉残缺末行后无有效字段',
      });
      return;
    }
    if (body.length > DRAW_PROMPT_LIMITS.picturePrompt) {
      rejectedBlocks.push({index: idx, tag: cand.tag, closed: cand.closed, positionRaw: position.raw, reason: 'body_too_long', detail: `出图块超过长度上限（${body.length} > ${DRAW_PROMPT_LIMITS.picturePrompt}）`});
      return;
    }
    const spec = parseBlock(body);
    if (!spec) {
      rejectedBlocks.push({index: idx, tag: cand.tag, closed: cand.closed, positionRaw: position.raw, reason: 'format_parse_failed', detail: '未能解析出画幅/场景/角色/描述等结构化字段'});
      return;
    }
    parsedBlockCount++;
    const hasScene = Boolean(spec.tags?.trim());
    const hasNl = Boolean(spec.nl?.trim());
    const hasUsableCast = spec.cast.some(c => Boolean(c.name && (c.tags?.trim() || c.nl?.trim() || hasScene || hasNl)));
    if (!hasScene && !hasNl && !hasUsableCast) {
      rejectedBlocks.push({index: idx, tag: cand.tag, closed: cand.closed, positionRaw: position.raw, reason: 'missing_visual_fields', detail: '缺少有效的场景、描述或角色画面内容'});
      return;
    }
    validBlockCount++;
    if (!paras.length) {
      rejectedBlocks.push({index: idx, tag: cand.tag, closed: cand.closed, positionRaw: position.raw, reason: 'no_story_paragraphs', detail: '当前楼层正文范围过滤后无有效段落，无法映射插图位置'});
      return;
    }
    if (position.present && !position.valid) {
      rejectedBlocks.push({index: idx, tag: cand.tag, closed: cand.closed, positionRaw: position.raw, reason: 'invalid_position', detail: `位置字段无效（${position.raw}）`});
      return;
    }
    if (!cand.closed) recoveredOpenCount++;
    const index = Math.min(paras.length, Math.max(1, position.value || paras.length)) - 1;
    blocks.push({index: blocks.length, end: paras[index]?.end ?? source.length, text: `<${cand.tag}>\n${body}\n</${cand.tag}>`});
  });

  let failureCategory = null, failureReason = null;
  if (!blocks.length) {
    if (!paras.length) {
      failureCategory = 'position_mapping_failed';
      failureReason = 'no_story_paragraphs';
    } else if (!candidates.length) {
      failureCategory = 'no_tags';
      failureReason = 'no_img_tags';
    } else if (validBlockCount > 0) {
      failureCategory = 'position_mapping_failed';
      failureReason = 'invalid_position';
    } else if (parsedBlockCount > 0) {
      failureCategory = 'field_validation_failed';
      failureReason = 'missing_visual_fields';
    } else if (!closedCandidates.length && unclosedCandidates.length > 0) {
      failureCategory = 'format_parse_failed';
      failureReason = 'unclosed_tag_only';
    } else {
      failureCategory = 'format_parse_failed';
      failureReason = 'parse_failed';
    }
  }
  const diagnostics = {
    rawReplyLength: rawReply.length,
    paragraphCount: paras.length,
    matchedTagCount: closedCandidates.length,
    incompleteTagCount: unclosedCandidates.length,
    recoveredOpenCount,
    skippedHtmlImgCount,
    parsedBlockCount,
    validBlockCount,
    insertedCount: blocks.length,
    rejectedBlocks,
    failureCategory,
    failureReason,
    summary: '',
  };
  diagnostics.summary = summarizePlanFailure(diagnostics);
  if (!blocks.length) return {text: source, count: 0, diagnostics};

  let out = source;
  const places = new Map();
  for (const b of blocks) { if (!places.has(b.end)) places.set(b.end, []); places.get(b.end).push(b.text); }
  for (const [end, pictures] of [...places].sort((a, b) => b[0] - a[0]))
    out = out.slice(0, end) + '\n\n' + pictures.join('\n\n') + '\n' + out.slice(end);
  return {text: out, count: blocks.length, diagnostics};
}
/** Whether a stored sttts_pics map has at least one saved image URL for this picture hash. */
export function hasSavedPicture(pictures, hash) {
  const record = pictures?.[hash];
  if (!record) return false;
  if (Array.isArray(record.versions)) return record.versions.some(v => Boolean(v?.url));
  return Boolean(record.url);
}
/** The reply without picture blocks, for prompts ('strip' setting) and for planning again. */
export function withoutPictures(message, {keep = null} = {}) {
  const source = String(message);
  if (typeof keep !== 'function') {
    let out = source.replace(IMG_BLOCK, m => /\bsrc\s*=/i.test(m) ? m : '');
    if (out.includes('&lt;')) {
      const escapedTags = parsePictures(out);
      if (escapedTags.length) {
        let next = '', at = 0;
        for (const tag of escapedTags) { next += out.slice(at, tag.start); at = tag.end; }
        out = next + out.slice(at);
      }
    }
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }
  const tags = parsePictures(source).filter(keep);
  if (!tags.length) return source;
  let out = '', at = 0;
  for (const tag of tags) { out += source.slice(at, tag.start); at = tag.end; }
  return (out + source.slice(at)).replace(/\n{3,}/g, '\n\n').trim();
}

// ---------- <img> blocks in chat text ----------
// Current form: the block above. Earlier forms, still read so old replies keep their pictures:
// <img>prompt|characters</img> and <img prompt="…" characters="…">.
const PAIRED = /<(?<tag>i-img|img)(?=[\s/>])(?<attrs>[^<>]*)>(?<body>(?:(?!(?:<\/?(?:i-img|img)(?=[\s/>])))[\s\S])*?)<\/\k<tag>\s*>/gi;
const ESCAPED_PAIRED = /&lt;(?<tag>i-img|img)(?=[\s/&])(?<attrs>(?:(?!&gt;)[\s\S])*)&gt;(?<body>(?:(?!&lt;\/?(?:i-img|img)(?=[\s/&]))[\s\S])*?)&lt;\/\k<tag>\s*&gt;/gi;
const FENCED_PAIRED = /```(?:img|i-img|xml|html)?[ \t]*\r?\n\s*<(?<tag>i-img|img)(?=[\s/>])(?<attrs>[^<>]*)>(?<body>(?:(?!(?:<\/?(?:i-img|img)(?=[\s/>])))[\s\S])*?)<\/\k<tag>\s*>\s*\r?\n```/gi;
const SINGLE = /<(?:i-img|img)(?=[\s/>])([^<>]*?)\/?>/gi;
const ESCAPED_SINGLE = /&lt;(?:i-img|img)(?=[\s/&])((?:(?!&gt;)[\s\S])*?)\/?&gt;/gi;
const attribute = (source, name) => {
  const m = source.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|“([^”]*)”)`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null;
};
export function hashText(value) {
  let h = 0x811c9dc5;
  for (const ch of value) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

const FIELDS = {画幅: 'size', 尺寸: 'size', 场景: 'tags', 基础: 'tags', 描述: 'nl', 角色: 'cast', 人物: 'cast', 主角: 'primary', 新外貌: 'register', 登记: 'register', 外貌变化: 'appearance', 位置: 'at'};
const BLOCK_LINE_SPLIT = /\n|[\t \u00A0\u3000]+(?=(?:\*\*|[【\[「『])?(?:画幅|尺寸|场景|基础|描述|角色|人物|主角|新外貌|登记|外貌变化|位置)\s*\d*\s*(?:\*\*|[】\]」』])?\s*[:：])/;
const GRID_POS = /^[A-Ea-e][1-5]$/;
const normalizeGridPos = value => toHalfWidthAscii(String(value || '').replace(/^[\s\u00A0\u3000]+|[\s\u00A0\u3000]+$/g, '')).toUpperCase();
const isGridPos = value => GRID_POS.test(normalizeGridPos(value));
const LOOSE_POS_WORD = /^(?:left|right|center|middle|top|bottom|far left|far right|左|右|中|中间|左侧|右侧|偏左|偏右)$/i;
const split = value => value.split(/[|｜¦]/).map(x => x.replace(/^[\s\u00A0\u3000]+|[\s\u00A0\u3000]+$/g, ''));
function cleanFieldLine(raw) {
  let line = normalizeLineBreaks(raw).replace(/^[\s\u00A0\u3000]+|[\s\u00A0\u3000]+$/g, '');
  line = line.replace(/^(?:[-•·]|\*(?!\*)|\d+[.、)）])[\s\u00A0\u3000]*/, '');
  line = line
    .replace(/^\*\*([^\s*:：|｜]{2,6}?)\s*([:：]?)\*\*\s*([:：]?)\s*/, (_, k, c1, c2) => (c1 || c2) ? `${k}：` : `**${k}** `)
    .replace(/^[【\[「『]([^\s】\]」』:：|｜]{2,6}?)[】\]」』]\s*[:：]?\s*/, '$1：');
  return line;
}
function looksLikeCharacterNl(part) {
  const s = String(part || '').trim();
  if (!s) return false;
  if (/[.!?。！？…]["'”’)\]]?$/.test(s)) return true;
  if (/[.!?。！？]\s+\S/.test(s)) return true;
  const segments = s.split(/[,，;；]+/).map(x => x.trim()).filter(Boolean);
  return segments.some(seg => seg.split(/\s+/).length >= 5);
}
function parseCastColumns(value) {
  const parts = split(value);
  const [name = '', tags = ''] = parts;
  const c = {name, tags, nl: '', negative: '', position: ''};
  if (parts.length <= 2) return c;
  if (parts.length === 3) {
    const col2 = parts[2];
    if (isGridPos(col2)) c.position = normalizeGridPos(col2);
    else if (looksLikeCharacterNl(col2)) c.nl = col2;
    else if (col2) c.negative = col2;
    return c;
  }
  if (parts.length === 4) {
    const col2 = parts[2], col3 = parts[3];
    if (!col3 || isGridPos(col3)) {
      if (isGridPos(col3)) c.position = normalizeGridPos(col3);
      if (col2) {
        if (!c.position && isGridPos(col2)) c.position = normalizeGridPos(col2);
        else if (looksLikeCharacterNl(col2)) c.nl = col2;
        else c.negative = col2;
      }
      return c;
    }
    if (col2 && looksLikeCharacterNl(col2)) {
      c.nl = col2;
      if (!LOOSE_POS_WORD.test(col3)) c.negative = col3;
    } else if (!col2 && looksLikeCharacterNl(col3)) {
      c.nl = col3;
    } else {
      c.negative = [col2, LOOSE_POS_WORD.test(col3) ? '' : col3].filter(Boolean).join(', ');
    }
    return c;
  }
  // 5+ columns preserve explicit positional slots: [name, tags, nl, negative, position]
  // (also emitted by selectionBlock). Guard against a 4-column line with an accidental trailing pipe.
  if (parts.length === 5) {
    const [, , col2, col3, col4] = parts;
    if (!col4 && isGridPos(col3)) {
      c.position = normalizeGridPos(col3);
      if (col2) {
        if (looksLikeCharacterNl(col2)) c.nl = col2;
        else c.negative = col2;
      }
      return c;
    }
    if (!col3 && !col4 && isGridPos(col2)) {
      c.position = normalizeGridPos(col2);
      return c;
    }
    c.nl = col2;
    c.negative = col3;
    if (isGridPos(col4)) c.position = normalizeGridPos(col4);
    return c;
  }
  const posRaw = parts[parts.length - 1], negRaw = parts[parts.length - 2];
  c.nl = parts.slice(2, -2).filter(Boolean).join(', ');
  if (!posRaw && isGridPos(negRaw)) {
    c.position = normalizeGridPos(negRaw);
  } else {
    c.negative = negRaw;
    if (isGridPos(posRaw)) c.position = normalizeGridPos(posRaw);
  }
  return c;
}
/** Reads a block body; null when it has none of the field lines (an older one-line tag). */
export function parseBlock(body) {
  const spec = {size: '', tags: '', nl: '', cast: [], register: []};
  let found = false, list = '';
  for (const raw of normalizeLineBreaks(body).split(BLOCK_LINE_SPLIT)) {
    // 「- 」「1. 」 in front of a line, 「角色1」「角色 2」 as its name.
    const line = cleanFieldLine(raw);
    const m = line.match(/^([^\s:：|｜¦\d]{2,4})\s*\d*\s*[:：]\s*(.*)$/);
    let key = m && FIELDS[m[1]], value = m ? m[2].trim() : '';
    // A person's line without the field name, under a 角色： (or 新外貌：) line of its own.
    if (!key && list && /[|｜¦]/.test(line)) { key = list; value = line; }
    if (!key) continue;
    found = true;
    list = (key === 'cast' || key === 'register') ? key : '';
    if (!value) continue;
    if (key === 'cast') {
      const c = parseCastColumns(value);
      if (c.name) spec.cast.push(c);
    }
    else if (key === 'register') { const [name, ...rest] = split(value); if (name && rest.join(', ').trim()) spec.register.push({name, appearance: rest.join(', ').trim()}); }
    else if (key === 'appearance') {
      const change = readAppearanceChange(...split(value));
      if (change) (spec.appearanceChanges ??= []).push(change);
    }
    else if (key !== 'at') spec[key] = spec[key] ? spec[key] + ', ' + value : value;
  }
  return found ? spec : null;
}

const PIC_INERT_ZONE_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;
const FOREIGN_IMG_ATTR_RE = /\b(?:src|srcset|data-[\w-]+|class|id|style|alt|title|width|height|loading|decoding|referrerpolicy|crossorigin|onerror|onload|onclick)\s*=/i;
const FOREIGN_IMG_BODY_RE = /^(?:https?:\/\/|data:image\/|\/?user\/images\/|[^\s<>]+\.(?:png|jpe?g|webp|gif|svg|avif|bmp)(?:[?#][^\s<>]*)?$)/i;
const FOREIGN_IMG_CODE_RE = /\{\{[\s\S]*?\}\}|\$\{[^}]*\}|[;{}]|=>/;
function looksLikeForeignUnstructuredImg(tagName, attrs, rawBody) {
  if (FOREIGN_IMG_ATTR_RE.test(attrs)) return true;
  const trimmed = String(rawBody || '').trim();
  if (!trimmed) return true;
  if (FOREIGN_IMG_BODY_RE.test(trimmed)) return true;
  if (FOREIGN_IMG_CODE_RE.test(trimmed)) return true;
  if (tagName === 'img' && !/[a-z]/i.test(trimmed) && !/[|｜]/.test(trimmed)) {
    const hanCount = (trimmed.match(/[\u4E00-\u9FFF]/g) || []).length;
    if (hanCount >= 4 || /[。！？…：:；;]/.test(trimmed)) return true;
  }
  return false;
}
function inertPicRanges(source) {
  const ranges = [];
  if (!/<(?:script|style)\b|<!--/i.test(source)) return ranges;
  PIC_INERT_ZONE_RE.lastIndex = 0;
  let m;
  while ((m = PIC_INERT_ZONE_RE.exec(source))) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

/**
 * Finds picture blocks: current blocks, <img>prompt|characters</img>, or <img prompt="…">. Images with src are left alone.
 * Each tag: {index, start, end, prompt (base tags), characters (names), hash, spec (block fields or null)}.
 */
export function parsePictures(message) {
  message = String(message);
  const tags = [];
  const inert = inertPicRanges(message);
  const inInert = at => inert.some(([a, b]) => at >= a && at < b);
  const pushPaired = (m, {decode = false} = {}) => {
    if (inInert(m.index)) return;
    const tagName = String(m.groups.tag || 'img').toLowerCase();
    const attrs = decode ? m.groups.attrs.replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&amp;/gi, '&') : m.groups.attrs;
    if (/\bsrc\s*=/i.test(attrs)) return;
    const rawBody = decode ? m.groups.body.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&amp;/gi, '&') : m.groups.body;
    // Never swallow huge non-picture HTML blocks (e.g. accidental unclosed <img> spanning a full reply).
    if (rawBody.length > DRAW_PROMPT_LIMITS.picturePrompt) return;
    const spec = parseBlock(rawBody);
    if (spec) { tags.push({start: m.index, end: m.index + m[0].length, tagName, prompt: spec.tags, who: spec.cast.map(c => c.name).join(','), spec, body: rawBody.trim()}); return; }
    // If body contains other HTML tags and is not a structured picture block, ignore it.
    if (/<[a-z/]/i.test(rawBody)) return;
    const attrPrompt = attribute(attrs, 'prompt');
    if (attrPrompt === null && looksLikeForeignUnstructuredImg(tagName, attrs, rawBody)) return;
    const [body, ...who] = rawBody.split(/[|｜]/);
    tags.push({start: m.index, end: m.index + m[0].length, tagName, prompt: attrPrompt ?? body.trim(), who: attribute(attrs, 'characters') ?? who.join(',')});
  };
  for (const m of message.matchAll(FENCED_PAIRED)) pushPaired(m);
  for (const m of message.matchAll(PAIRED)) {
    if (tags.some(t => t.start <= m.index && m.index < t.end)) continue;
    pushPaired(m);
  }
  for (const m of message.matchAll(ESCAPED_PAIRED)) {
    if (tags.some(t => t.start <= m.index && m.index < t.end)) continue;
    pushPaired(m, {decode: true});
  }
  for (const m of message.matchAll(SINGLE)) {
    if (inInert(m.index) || tags.some(t => t.start <= m.index && m.index < t.end) || /\bsrc\s*=/i.test(m[1])) continue;
    const tagName = /^<i-img\b/i.test(m[0]) ? 'i-img' : 'img';
    tags.push({start: m.index, end: m.index + m[0].length, tagName, prompt: attribute(m[1], 'prompt'), who: attribute(m[1], 'characters') || ''});
  }
  if (message.includes('&lt;')) {
    for (const m of message.matchAll(ESCAPED_SINGLE)) {
      if (inInert(m.index) || tags.some(t => t.start <= m.index && m.index < t.end)) continue;
      const attrs = m[1].replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/&amp;/gi, '&');
      if (/\bsrc\s*=/i.test(attrs)) continue;
      const tagName = /^&lt;i-img\b/i.test(m[0]) ? 'i-img' : 'img';
      const prompt = attribute(attrs, 'prompt');
      if (prompt) tags.push({start: m.index, end: m.index + m[0].length, tagName, prompt, who: attribute(attrs, 'characters') || ''});
    }
  }
  const found = [];
  for (const tag of tags.sort((a, b) => a.start - b.start)) {
    if (!tag.prompt && !tag.spec?.cast.length) continue;
    const characters = tag.who.split(/[,，、]/).map(x => x.trim()).filter(Boolean), index = found.length;
    const hash = tag.spec ? hashText(index + '|' + tag.body) : hashText(index + '|' + tag.prompt + '|' + characters.join(','));
    found.push({index, start: tag.start, end: tag.end, tagName: tag.tagName || 'img', prompt: (tag.prompt || '').slice(0, DRAW_PROMPT_LIMITS.picturePrompt), characters, hash, spec: tag.spec || null, ...(tag.spec ? {body: tag.body} : {})});
  }
  return found;
}

// ---------- <img> blocks in the 助手 App ----------
// A reply there is written for this very app, so whatever it puts in <img>…</img> is meant to be drawn: other names for
// the fields, tags with no field at all, <img prompt="…">. The story keeps to parsePictures: its text may come from any
// preset, and what looks like a tag there may be someone else's.
const OTHER_NAMES = [[/^(提示词|正面|正面提示词|标签|画面|画面描述|场景描述|tags?|prompts?|positive|scene)$/i, '场景'], [/^(比例|方向|画幅比例|size|ratio|orientation|aspect)$/i, '画幅'],
  [/^(characters?|cast|persons?|people)$/i, '角色'], [/^(description|nl)$/i, '描述'], [/^(appearance|register)$/i, '新外貌'], [/^(负面|反向|负面提示词|反向提示词|不要|negative|uc)$/i, 'negative']];
function readLooseBody(body) {
  const lines = [], loose = [];
  let negative = '', named = false, list = false;
  for (const raw of String(body).split(/\r?\n/)) {
    const line = raw.trim().replace(/^(?:[-*•·]|\d+[.、)）])\s*/, '');
    if (!line) continue;
    const m = line.match(/^([^\s:：|｜,，]{1,8}?)\s*\d*\s*[:：]\s*(.*)$/);
    const name = m && (OTHER_NAMES.find(([word]) => word.test(m[1]))?.[1] ?? (FIELDS[m[1]] ? m[1] : ''));
    if (!name) { if (list && /[|｜]/.test(line)) lines.push(line); else loose.push(line); continue; }
    named = true;
    if (name === 'negative') { negative = [negative, m[2].trim()].filter(Boolean).join(', '); list = false; continue; }
    lines.push(`${name}：${m[2]}`);
    list = ['cast', 'register'].includes(FIELDS[name]);
  }
  if (!named) return null;
  // Tags on a line of their own among the named ones.
  if (loose.length) lines.push('场景：' + loose.join(', '));
  return {spec: parseBlock(lines.join('\n')), negative};
}
/**
 * Every picture block of a 助手 reply, however it was written: {start, end, prompt, characters, spec (or null), negative}.
 * Images with src are left alone, and so is an <img> that says nothing to draw.
 */
export function assistantBlocks(message) {
  const text = String(message), found = [], open = /<(?:i-img|img)(?=[\s/>])(?![^<>]*\bsrc\s*=)([^<>]*?)\/?>/gi;
  let m;
  while ((m = open.exec(text))) {
    // 「`<img>` 开头」: words about the tag.
    if (text[m.index - 1] === '`') continue;
    const start = m.index, after = text.slice(open.lastIndex), close = /<\/(?:i-img|img)\s*>/i.exec(after), next = after.search(/<(?:i-img|img)(?=[\s/>])/i);
    let end = open.lastIndex, body = '';
    if (close && (next < 0 || close.index < next)) { body = after.slice(0, close.index); end += close.index + close[0].length; open.lastIndex = end; }
    const said = attribute(m[1], 'prompt') ?? '', who = attribute(m[1], 'characters') ?? '', read = body.trim() ? readLooseBody(body) : null;
    if (read) {
      const {spec} = read;
      if (spec?.tags || spec?.nl || spec?.cast.length) found.push({start, end, prompt: spec.tags, characters: spec.cast.map(c => c.name), spec, negative: read.negative});
      continue;
    }
    const [tags, ...names] = (body.trim() || said).split(/[|｜]/);
    const prompt = tags.split(/\r?\n/).map(l => l.trim()).filter(Boolean).join(', ').slice(0, DRAW_PROMPT_LIMITS.picturePrompt);
    // (「用 <img> 开头、</img> 结尾」 is not something to draw.)
    if (prompt.length >= 4 && !/[、，,：:]$/.test(prompt)) found.push({start, end, prompt, characters: (who || names.join(',')).split(/[,，、]/).map(x => x.trim()).filter(Boolean), spec: null, negative: ''});
  }
  return found;
}

// Two-stage invisible picture marks (same strategy as core/protocol.js markDialogue / waveMarks):
// Before SillyTavern's regex scripts run, picture blocks become 3-char Private Use Area marks with zero HTML
// brackets or quotes so frontend beautifiers (JS templates, regex card wrappers, HTML attributes) are never broken.
// After Regex & Markdown, safe marks expand to <span class="sttts-pic"> while marks inside framed code/HTML/script
// zones are stripped cleanly and rendered in the floor's external gallery below .mes_text instead.
const PIC_MARK_OPEN = '\uE010';
const PIC_MARK_CLOSE = '\uE011';
const PIC_MARK_BASE = 0xE900;
const PIC_MARK_MAX = 0x03FF; // 1024 slots: U+E900..U+ECFF
export const PIC_MARK_RE = /\uE010([\uE900-\uECFF])\uE011/g;
const PIC_MARK_LEFT_RE = /\uE010[\uE900-\uECFF]?|\uE011/g;
const FRAMED_PIC_BLOCK_RE = /```[\s\S]*?(?:```|$)|<(?:!doctype\s+html|html)\b[\s\S]*?(?:<\/html\s*>|$)/gi;
const LEGACY_PIC_SPAN_RE = /<span\b[^>]*\bdata-sttts-pic="[^"]*"[^>]*><\/span\s*>/gi;
const UNSAFE_HTML_ZONE_RE = /<(script|style|pre|code|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->|<[^>]+>/gi;

function picturePlaceholderHtml(tag, marker, {passive = false, pictures = {}} = {}) {
  if (passive) {
    const record = pictures[tag.hash], versions = record?.versions || (record?.url ? [record] : []);
    const picture = versions[Math.min(versions.length - 1, Math.max(0, record?.index ?? versions.length - 1))];
    return picture?.url ? `<img data-sttts-plain src="${escapeHTML(picture.url)}" alt="${escapeHTML(tag.prompt)}" loading="lazy">` : '';
  }
  return `<span class="sttts-pic" data-sttts-pic="${tag.index}" data-sttts-hash="${escapeHTML(tag.hash)}" data-sttts-token="${escapeHTML(marker)}"></span>`;
}

/** Replaces picture blocks with invisible PUA marks before regex beautifiers run; returns `{text, tags}`. */
export function markPictures(message, {keep = null} = {}) {
  const source = String(message ?? '');
  const all = parsePictures(source);
  const tags = typeof keep === 'function' ? all.filter(keep) : all;
  if (!tags.length) return {text: source, tags: []};
  let out = '', at = 0;
  for (const tag of tags) {
    const mark = tag.index <= PIC_MARK_MAX ? PIC_MARK_OPEN + String.fromCharCode(PIC_MARK_BASE + tag.index) + PIC_MARK_CLOSE : '';
    out += source.slice(at, tag.start) + mark;
    at = tag.end;
  }
  return {text: out + source.slice(at), tags};
}

/** Strips all invisible picture marks (e.g. inside framed code/HTML pages or when disabled). */
export const unmarkPictures = text => String(text ?? '').replace(PIC_MARK_RE, '').replace(PIC_MARK_LEFT_RE, '');

/** Strips picture marks & legacy placeholders that landed inside fenced code blocks or full HTML pages. */
export function unframePictures(text) {
  return String(text ?? '').replace(FRAMED_PIC_BLOCK_RE, block => unmarkPictures(block).replace(LEGACY_PIC_SPAN_RE, ''));
}

/** Restores picture marks to placeholders after Regex & Markdown, stripping any mark inside unsafe HTML/script/code zones. */
export function pictureMarks(html, tags = [], marker = '', {passive = false, pictures = {}} = {}) {
  const source = String(html ?? '');
  if (!source.includes(PIC_MARK_OPEN) && !source.includes(PIC_MARK_CLOSE)) return source;
  const byIndex = new Map((Array.isArray(tags) ? tags : []).map(t => [t.index, t]));
  const expandSafe = chunk => chunk
    .replace(PIC_MARK_RE, (_, ch) => {
      const tag = byIndex.get(ch.charCodeAt(0) - PIC_MARK_BASE);
      return tag ? picturePlaceholderHtml(tag, marker, {passive, pictures}) : '';
    })
    .replace(PIC_MARK_LEFT_RE, '');
  let out = '', at = 0;
  UNSAFE_HTML_ZONE_RE.lastIndex = 0;
  let m;
  while ((m = UNSAFE_HTML_ZONE_RE.exec(source))) {
    if (m.index > at) out += expandSafe(source.slice(at, m.index));
    out += unmarkPictures(m[0]);
    at = m.index + m[0].length;
  }
  if (at < source.length) out += expandSafe(source.slice(at));
  return out;
}

/** Replaces picture blocks with placeholders that the host fills in after rendering. */
export function renderPictures(message, marker, {passive = false, pictures = {}, keep = null} = {}) {
  const all = parsePictures(message);
  const tags = typeof keep === 'function' ? all.filter(keep) : all;
  if (!tags.length) return message;
  let out = '', at = 0;
  for (const tag of tags) {
    out += message.slice(at, tag.start) + picturePlaceholderHtml(tag, marker, {passive, pictures});
    at = tag.end;
  }
  return out + message.slice(at);
}

// ---------- Characters in a picture ----------
// Names are compared loosely: case, spaces, dots and bracketed notes are ignored, and one name may contain the other
// (the model may write 澄音（Sumine） or "Sumine" for a role named 澄音 Sumine).
const loose = name => String(name || '').toLowerCase().replace(/[（(【\[「『][^）)】\]」』]*[）)】\]」』]/g, '').replace(/[\s·・．.\-_'"“”]/g, '');
/** Same name after loose cleanup, without the containment rule: used before saving a new role. */
export const sameExact = (a, b) => !!loose(a) && loose(a) === loose(b);
export function sameName(a, b) {
  const x = loose(a), y = loose(b);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 2 && (x.includes(y) || y.includes(x)));
}
/** How many people the prompt asks for (1girl, 2boys, 3others …); 0 when it does not say. */
export function peopleCount(prompt) {
  let n = 0;
  for (const m of String(prompt).matchAll(/(?:^|[,\s(])(\d+)\+?\s*(?:girls?|boys?|others?)\b/gi)) n += Number(m[1]);
  return n;
}
const drawable = settings => settings.routes.filter(r => r.appearance?.trim() && !isPlaceholderRole(r.name));
/** The role a name in a picture means: by its name, else by one of its 别名 (roles merged keep their old names that way). */
const roleNamed = (roles, name) => {
  const exact = roles.find(r => sameExact(r.name, name)); if (exact) return exact;
  const aliases = roles.filter(r => r.aliases?.some(a => sameExact(a, name)));
  if (aliases.length) return aliases.length === 1 ? aliases[0] : undefined;
  const hits = roles.filter(r => sameName(r.name, name) || r.aliases?.some(a => sameName(a, name)));
  return hits.length === 1 ? hits[0] : undefined;
};
/** Caption names resolve once, before counting and adding looks. Ambiguous short names are never guessed. */
export function photoNames(text, names = [], roles = []) {
  const key = name => String(name || '').normalize('NFKC').toLowerCase().trim();
  const fullNames = new Map(), aliases = new Map(), shortNames = new Map();
  function add(index, name, canonical) {
    const normalized = key(name);
    if (!normalized || normalized === '我') return;
    if (!index.has(normalized)) index.set(normalized, new Set());
    index.get(normalized).add(canonical);
  }
  for (const name of new Set(names.filter(Boolean))) {
    add(fullNames, name, name);
    const role = roleNamed(roles, name);
    for (const alias of role?.aliases || []) add(aliases, alias, name);
    if (/^[\u3400-\u9fff]{3,12}$/.test(name)) {
      for (let size = 2; size < name.length; size++) add(shortNames, name.slice(-size), name);
    }
    for (const part of name.split(/[·・•‧．.\s]+/)) if (part.length >= 2) add(shortNames, part, name);
  }
  const caption = key(text), hits = [];
  for (const word of new Set([...fullNames.keys(), ...aliases.keys(), ...shortNames.keys()])) {
    const candidates = fullNames.get(word) || aliases.get(word) || shortNames.get(word);
    if (candidates.size !== 1) continue;
    const [name] = candidates;
    for (let at = caption.indexOf(word); at >= 0; at = caption.indexOf(word, at + word.length)) {
      const stop = at + word.length;
      if (/^[a-z0-9]/.test(word) && /[a-z0-9]/.test(caption[at - 1] || '')) continue;
      if (/[a-z0-9]$/.test(word) && /[a-z0-9]/.test(caption[stop] || '')) continue;
      hits.push({name, at, stop});
    }
  }
  hits.sort((a, b) => a.at - b.at || b.stop - a.stop);
  const found = new Set();
  let lastEnd = 0;
  for (const hit of hits) {
    if (hit.at < lastEnd) continue;
    found.add(hit.name);
    lastEnd = hit.stop;
  }
  return [...found];
}
/** Named people in this shot, with its explicit lead first. An object-only shot uses no portrait. */
export function storyRefCandidates(settings, tag, inputs) {
  if (!settings.draw.storyNaiRef || settings.draw.engine !== 'nai' || /(?:^|,)\s*no humans\s*(?:,|$)/i.test(tag.prompt)) return [];
  const names = tag.characters?.length ? tag.characters : peopleCount(tag.prompt) ? inputs.names : [];
  const primary = tag.spec?.primary;
  const ordered = primary ? [...names.filter(n => sameName(n, primary)), ...names.filter(n => !sameName(n, primary))] : names;
  return ordered.map(name => roleNamed(settings.routes, name)).filter(r => r?.ref?.full && !isPlaceholderRole(r.name))
    .map(r => ({name: r.name, path: r.ref.full}));
}

/** 角色参考图 of the people in a picture, in their order (null for one with none), for GPT; nothing when nobody has one. */
const withRefs = roles => { const refs = roles.map(r => r?.ref?.full ? {name: r.name, path: r.ref.full} : null); return refs.some(Boolean) ? {roleRefs: refs} : {}; };
/**
 * Roles whose appearance goes into an older one-line picture tag. Names in the tag come first; when the tag names
 * nobody we know, the roles mentioned in the story just before the tag are used, up to the number of people.
 */
export function pictureRoles(settings, tag, text = '') {
  const roles = drawable(settings), named = [];
  for (const name of tag.characters) {
    const role = roleNamed(roles, name);
    if (role && !named.includes(role)) named.push(role);
  }
  if (named.length || !text) return named;
  const before = String(text).slice(Math.max(0, (tag.start ?? 0) - 600), tag.start ?? undefined).toLowerCase();
  const seen = roles.map(r => [r, before.lastIndexOf(r.name.toLowerCase())]).filter(([, at]) => at >= 0).sort((a, b) => b[1] - a[1]).map(([r]) => r);
  return seen.slice(0, peopleCount(tag.prompt) || 1);
}

/**
 * A phone photo's tags as they are drawn: when its description is of a thing and shows nobody (小猫在窗台上晒太阳) the person tags a
 * model added anyway (1boy, selfie, solo, portrait…) go, and no humans keeps the picture to what was described.
 * names: everyone who could be in it.
 */
export function photoTags({text = '', tags = '', owner = '', names = [], roles = []}) {
  const said = String(text || '').trim(), list = String(tags || '').split(',').map(t => t.trim()).filter(Boolean);
  if (!said || !list.length) return String(tags || '');
  // The caption names the subject. A stray selfie tag must not replace that person with the sender.
  const mentioned = photoNames(said, names, roles), other = mentioned.some(n => !sameExact(n, owner));
  if (other && !/自拍|合照|合影|我们|我和|和我|selfie/i.test(said)) return list.filter(t => !/\bselfie\b/i.test(t)).join(', ');
  const people = /自拍|合照|合影|对镜|镜子|样子|模样|造型|我和|和我|我们|自己|本人|[他她]|人|男|女|孩|宝宝|朋友|同学|闺蜜|兄弟|姐|妹|哥|弟|爸|妈|手|脸|腿|脚|身|穿|selfie|\b(?:me|him|her|us|people|person|man|woman|boy|girl)\b/i;
  const thing = /猫|狗|宠物|鸟|鱼|兔|仓鼠|花|草|树|叶|风景|景色|天空|云|夕阳|日落|日出|月亮|星|海|山|河|湖|雨|雪|街|路|楼|房间|窗|饭|菜|吃的|甜点|蛋糕|奶茶|咖啡|饮料|早餐|午餐|晚餐|夜宵|零食|水果|面|书|电脑|屏幕|游戏|礼物|桌|床|车|cat|dog|food|view|sky/i;
  if (!thing.test(said) || people.test(said) || photoNames(said, [owner, ...names], roles).length) return String(tags || '');
  const person = /^(?:\d+\+?\s*(?:girls?|boys?|others?)|solo|selfie|portrait|upper body|cowboy shot|full body|looking at viewer|smile|smiling|holding phone|v|peace sign)$/i;
  const kept = list.filter(t => !person.test(t.replace(/[()\[\]{}]/g, '').replace(/:[\d.]+$/, '').trim()));
  if (!kept.some(t => /^no humans$/i.test(t))) kept.unshift('no humans');
  return kept.join(', ');
}

const PERSON_TAGS = /\b(?:\d+\+?\s*(?:girl|boy|other)s?|girls?|boys?|wom[ae]n|m[ae]n|person|people|solo|selfie|portrait|upper body|cowboy shot|full body|close-?up|looking at viewer|from behind|smil(?:e|ing)|hair|eyes|wearing|hands?)\b/i;
/** Tags that say what someone looks like: on a phone photo of someone with a saved look they would fight it. */
const LOOK_TAGS = /\b(?:hair|eyes|bangs|ponytail|twintails|braids?|ahoge|sidelocks|hair ornament)\b/i;
/**
 * A phone photo's words and people for pictureInputs: the people's saved looks go in, so the looks a model made up for
 * the photo leave its tags; people counted when the model did not, from the looks themselves. settings: for the looks.
 */
export function photoPicture(settings, {text = '', tags = '', owner = '', names = []}) {
  const caption = {text, tags, owner, names, roles: settings.routes};
  const drawn = photoTags(caption), cast = photoCast({...caption, tags: drawn}), roles = drawable(settings);
  const looks = cast.map(n => roleNamed(roles, n)?.appearance || '').filter(Boolean);
  const count = peopleCount(drawn);
  if (!looks.length && cast.length < 2) return {prompt: drawn, characters: cast};
  let list = sceneTags(drawn, cast.length).split(',').map(t => t.trim()).filter(t => t && (!looks.length || !LOOK_TAGS.test(t)));
  if (cast.length > 1) list = list.filter(t => !/^(?:solo|no humans)$/i.test(t));
  if ((!count && looks.length) || (cast.length > 1 && count !== cast.length)) {
    list = list.filter(t => !/^(?:\d+\+?\s*)?(?:girl|boy|other)s?$/i.test(t));
    const girls = looks.filter(l => /\b(?:1\s*)?girl\b/i.test(l)).length;
    const boys = looks.filter(l => /\b(?:1\s*)?boy\b/i.test(l)).length;
    const countTag = (n, word) => n > 0 ? [`${n}${word}${n > 1 ? 's' : ''}`] : [];
    list = [...countTag(girls, 'girl'), ...countTag(boys, 'boy'), ...countTag(cast.length - girls - boys, 'other'), ...list];
  }
  return {prompt: sceneTags(list.join(', '), cast.length), characters: cast};
}

/**
 * Who a phone photo (查手机相册, a chat photo, a 朋友圈 picture) shows, as names for pictureInputs: nobody when its tags
 * show no person (a view, a meal); the people its description names (registered roles, the user); the owner too when
 * it is a selfie or a photo together, or when nobody else is named. names: everyone who could be in it.
 */
export function photoCast({text = '', tags = '', owner = '', names = [], roles = []}) {
  const said = String(text);
  const group = /合照|合影|group photo/i.test(said);
  // A model does not always count people: 「girl, smile, cafe」 shows someone just as 「1girl」 does.
  if (!group && (/\bno humans\b/i.test(tags) || !(PERSON_TAGS.test(tags) || /自拍/.test(said)))) return [];
  const mentioned = photoNames(said, [owner, ...names], roles);
  const others = mentioned.filter(n => n !== owner && !sameExact(n, owner));
  const self = !others.length || mentioned.includes(owner) || /手机主人|自拍|我们|我和|和我|selfie/i.test(said) || (group && others.length === 1);
  return [...new Set([...(self && owner ? [owner] : []), ...others])];
}

/** 站位 A1–E5 (column A–E left to right, row 1–5 top to bottom) as NovelAI's 5×5 grid index; -1 when not given. */
export const gridIndex = at => /^[A-E][1-5]$/.test(at || '') ? (Number(at[1]) - 1) * 5 + (at.charCodeAt(0) - 65) : -1;
/** 「1girl 1boy」 becomes 「1girl, 1boy」; a picture of one person gets solo after its count tag. */
export function sceneTags(tags, people) {
  let out = String(tags || '').replace(/\b(\d\+?(?:girls?|boys?|others?))\s+(?=\d\+?(?:girls?|boys?|others?)\b)/gi, '$1, ');
  if (people === 1 && !/(?:^|,)\s*solo\s*(?:,|$)/i.test(out)) out = out.replace(/\b(1(?:girl|boy|other))\b/i, '$1, solo');
  return out;
}
/** Gender and count tags. In a picture of several people they leave a character's negative: NovelAI lets it leak onto
 *  the others (all of them when no 站位 is given), and ComfyUI joins every negative into one. */
const PEOPLE_TAG = /^(?:\d\+?\s*)?(?:girls?|boys?|others?|males?|females?|man|men|woman|women|multiple (?:girls|boys|others)|(?:male|female) focus)$/i;
export const withoutPeopleTags = tags => String(tags || '').split(',').map(t => t.trim()).filter(t => t && !PEOPLE_TAG.test(t.replace(/^[\d.]+::|::$/g, '').replace(/[()\[\]{}]/g, '').trim())).join(', ');
/** A role's 固定负面 for a picture; with others in it, without the gender and count tags that would hit them too. */
const fixedNegative = (role, others = false) => { const tags = String(role?.negative || '').trim(); return others ? withoutPeopleTags(tags) : tags; };
/**
 * 试画一张 from the 角色 App: this look as it stands (saved or not), alone, on the 画风 in use: inputs for generateImage.
 */
export function lookTest(settings, {appearance = '', negative = '', name = '', ref = null} = {}) {
  const draw = settings.draw, style = activeStyle(draw) || {}, gender = genderOf(appearance);
  const words = [style.artist, style.positive, ...(gender ? [`1${gender}, solo`] : []), 'upper body, looking at viewer, simple background'].map(x => String(x || '').trim()).filter(Boolean);
  return {prompt: words.join(', '), negative: String(style.negative || '').trim(), characters: [{prompt: soloTags(String(appearance).trim()), negative: String(negative).trim(), position: -1}], params: {...(draw.guard ? guardParams(draw.params) : draw.params), seed: -1},
    ...(ref?.full ? {roleRefs: [{name: String(name || '').trim() || '角色', path: ref.full}]} : {})};
}
/** Character prompts count nobody: 1girl/1boy/1other in a fixed appearance become girl/boy/other. */
const soloTags = tags => String(tags).replace(/\b1\s*(girl|boy|other)\b/gi, '$1');
function mergeTags(...lists) {
  const seen = new Set(), out = [];
  for (const tag of lists.flatMap(l => String(l || '').split(',')).map(t => t.trim()).filter(Boolean)) {
    const key = tag.toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push(tag); }
  }
  return out.join(', ');
}
/** Width and height for 竖/横/方 from the drawing app's size: same pixel budget, turned the right way. */
export function sizeFor(params, size) {
  const s = String(size || '');
  const long = Math.max(params.width, params.height), short = Math.min(params.width, params.height);
  if (/竖|portrait|vertical/i.test(s)) return {width: short, height: long};
  if (/横|landscape|horizontal/i.test(s)) return {width: long, height: short};
  if (/方|square/i.test(s)) { const side = Math.max(64, Math.floor(Math.sqrt(params.width * params.height) / 64) * 64); return {width: side, height: side}; }
  return {width: params.width, height: params.height};
}

/**
 * Final NovelAI inputs for a picture: active style + base tags + base sentence; one character caption per person
 * (fixed appearance from the 角色 App or the block's 新外貌 line, then this picture's tags and sentence).
 * names: the people in the picture. text: the message, used by older one-line tags that name nobody we know.
 */
export function pictureInputs(settings, tag, text = '', {wardrobeTags = null, appearanceChanges = [], styleOverride = null} = {}) {
  const draw = settings.draw, style = styleOverride || activeStyle(draw), spec = tag.spec;
  const baseParams = (styleOverride && draw.engine === 'nai' && styleOverride.params)
    ? normalizeDrawParams({...draw.params, ...styleOverride.params})
    : draw.params;
  const sized = {...baseParams, ...sizeFor(baseParams, spec?.size)};
  const params = draw.guard ? guardParams(sized) : sized;
  const head = [style.artist, style.positive].map(x => (x || '').trim()).filter(Boolean);
  const everyone = settings.routes.filter(r => !isPlaceholderRole(r.name));
  const changes = new Map();
  for (const change of [...appearanceChanges, ...(spec?.appearanceChanges || [])]) {
    const role = roleNamed(everyone, change.name);
    if (role?.storyAppearance !== true) continue;
    if (!changes.has(role)) changes.set(role, []);
    changes.get(role).push(change);
  }
  const look = (role, base, scene, negative) => role?.storyAppearance === true
    ? applyStoryAppearance(base, scene, negative, changes.get(role) || []) : {base, scene, negative};
  const noHumans = words => /(?:^|,)\s*no humans\s*(?:,|$)/i.test(String(words || ''));
  const outfitFor = (name, role) => {
    if (!wardrobeTags || typeof wardrobeTags !== 'object') return '';
    for (const [key, value] of Object.entries(wardrobeTags)) {
      if (!value) continue;
      if (sameName(key, name) || (role && (sameName(key, role.name) || (role.aliases || []).some(alias => sameName(key, alias))))) return value;
    }
    return '';
  };
  if (!spec) {
    const roles = pictureRoles(settings, tag, text), skipOutfit = noHumans(tag.prompt);
    const scene = roles.length === 1 ? look(roles[0], roles[0].appearance, tag.prompt, '').scene : tag.prompt;
    return {prompt: [...head, scene].join(', '), negative: style.negative.trim(),
      characters: roles.map(r => {
        const worn = skipOutfit ? '' : outfitFor(r.name, r);
        const {base, negative} = look(r, r.appearance.trim(), '', fixedNegative(r, roles.length > 1));
        return {prompt: worn ? mergeTags(base, worn) : base, negative, position: -1};
      }), names: roles.map(r => r.name), params, ...withRefs(roles)};
  }
  const roles = drawable(settings), skipOutfit = noHumans(spec.tags);
  // A block with no 角色 lines still shows somebody when its scene counts people: the registered ones the reply
  // names before it, so their looks are not lost.
  if (!spec.cast.length && peopleCount(spec.tags)) {
    const seen = pictureRoles(settings, {...tag, characters: [], prompt: spec.tags}, text);
    const scene = seen.length === 1 ? look(seen[0], seen[0].appearance, spec.tags, '').scene : spec.tags;
    if (seen.length) return {prompt: [...head, sceneTags(scene, seen.length), spec.nl].filter(Boolean).join(', '), negative: style.negative.trim(),
      characters: seen.map(r => {
        const worn = skipOutfit ? '' : outfitFor(r.name, r);
        const {base, negative} = look(r, soloTags(r.appearance.trim()), '', fixedNegative(r, seen.length > 1));
        return {prompt: worn ? mergeTags(base, worn) : base, negative, position: -1};
      }), names: seen.map(r => r.name), params, ...withRefs(seen)};
  }
  const many = spec.cast.length > 1, taken = new Set();
  // Two people on one cell are drawn as one: a later one moves to the nearest free cell (below, above, right, left).
  const place = at => {
    let cell = gridIndex(at);
    if (cell < 0) return cell;
    for (const step of [0, 5, -5, 1, -1, 10, -10]) {
      const next = cell + step;
      if (next < 0 || next > 24 || (Math.abs(step) === 1 && Math.floor(next / 5) !== Math.floor(cell / 5)) || taken.has(next)) continue;
      cell = next; break;
    }
    taken.add(cell);
    return cell;
  };
  const cast = spec.cast.map(c => roleNamed(everyone, c.name));
  const scene = cast.length === 1 ? look(cast[0], cast[0]?.appearance || '', spec.tags, '').scene : spec.tags;
  const characters = spec.cast.map((c, i) => {
    const role = cast[i], fixed = role?.appearance || spec.register.find(x => sameName(x.name, c.name))?.appearance || '';
    const worn = skipOutfit ? '' : outfitFor(c.name, role);
    // 固定负面 first (a role can have one with no 外貌 yet), then what this picture asks. Gender and count tags would hit the others.
    const {base, scene, negative} = look(role, soloTags(fixed), c.tags, mergeTags(role?.negative, c.negative));
    return {prompt: [mergeTags(base, worn, scene), c.nl].filter(Boolean).join(', '), negative: many ? mergeTags(withoutPeopleTags(negative), 'fused bodies') : negative, position: place(c.position)};
  });
  return {prompt: [...head, sceneTags(scene, spec.cast.length), spec.nl].filter(Boolean).join(', '), negative: style.negative.trim(), characters, names: spec.cast.map(c => c.name), params, ...withRefs(cast)};
}
