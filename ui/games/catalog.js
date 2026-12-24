// Lightweight metadata catalog for the 46 mini-games (loaded on entering the Games lobby).
// Individual game implementations are loaded lazily on first tap via loadGame(id).
export const GAME_CATALOG = [
  {id: "minecart", name: "星轨矿车", icon: "star", art: "🚃", accent: "#22c79d", accentLight: "#dff9ff", note: "像素横屏矿车", live: true, how: "短按低跃 · 长按高跳", load: () => import("./minecart.js").then(m => m.default)},
  {id: "scoundrel", name: "单人扑克地牢", icon: "crown", art: "🗡️", accent: "#a855d4", accentLight: "#ffe0f0", note: "一副扑克闯地牢，算血算耐久", how: "黑桃/梅花是怪物，方块是武器（砍怪后会变钝，只能砍更弱的怪），红桃是血瓶（每房限喝一次）。每间 4 张牌解 3 张留 1 张进下间，可点「逃离」跳过整间但不能连逃。", load: () => import("./scoundrel.js").then(m => m.default)},
  {id: "balatro", name: "小丑牌", icon: "star", art: "🤡", accent: "#ec4d7a", accentLight: "#ffebc2", note: "凑牌型叠倍率卡牌肉鸽", continuous: true, how: "选 1–5 张牌组成扑克牌型打出得分，在出牌次数用完前达标过关！过关后进商店购买小丑卡叠加筹码与倍率，也可升级牌型。", load: () => import("./balatro.js").then(m => m.default)},
  {id: "sudoku", name: "数独", icon: "grid", art: "🔢", accent: "#3b8ff5", accentLight: "#d6f8f5", note: "三档难度唯一解数独", unit: "秒", lower: true, how: "点格子再点下方数字填入；每行、每列与每个 3×3 宫内 1–9 不重复。支持草稿笔记、同数高亮、冲突提示与悔棋。", load: () => import("./sudoku.js").then(m => m.default)},
  {id: "survivor", name: "星夜幸存者", icon: "star", art: "🌠", accent: "#7456e6", accentLight: "#f8d9ff", note: "单指走位，弹幕超武进化打 Boss", live: true, how: "在画布任意处按住拖动走位（电脑可用方向键/WASD）；武器满 5 级并搭配对应被动可触发超武进化，撑过 2 分半挑战星夜 Boss！", load: () => import("./survivor.js").then(m => m.default)},
  {id: "ballz", name: "弹球破砖", icon: "breakout", art: "🎯", accent: "#f77034", accentLight: "#fff0ba", note: "反弹连发·爆裂砖与棱镜折射", live: true, how: "按住画布瞄准反射虚线、松手连发弹球轰碎数字砖块；绿色 +1 增球，青紫激光球横扫整行/列，爆裂砖击碎后 3×3 炸伤邻砖，棱镜砖随机折射击碎远处砖块！", load: () => import("./ballz.js").then(m => m.default)},
  {id: "match3", name: "宝石工坊", icon: "gem", art: "💎", accent: "#ec488a", accentLight: "#ffe6cc", note: "4连条纹·5连彩虹·超级合体爆破", how: "滑动或点选相邻宝石交换消除：4 连合成条纹激光、L/T 字合成 3×3 炸弹、5 连合成彩虹星核。条纹+炸弹触发 3×3 超级十字激光，双炸弹触发 5×5 核爆！", load: () => import("./match3.js").then(m => m.default)},
  {id: "flow", name: "彩色连线", icon: "chain", art: "🌈", accent: "#20b8cf", accentLight: "#dcffd6", note: "一笔连同色，铺满全盘", continuous: true, how: "单指按住彩色圆点拖动到同色终点连线；所有线条不能交叉，并且铺满 100% 格子即可过关！", load: () => import("./flow.js").then(m => m.default)},
  {id: "battleship", name: "经典海战", icon: "compass", art: "🚢", accent: "#367ce0", accentLight: "#d4f1ff", note: "排兵布阵，雷达盲打沉敌舰", how: "先在 8×8 海域排好 5 艘战舰（可点船改位置或一键随机），开战后点击敌方雷达开炮，率先击沉对方全部 5 艘战舰即胜！", versus: true, load: () => import("./battleship.js").then(m => m.default)},
  {id: "ultimatettt", name: "终极井字棋", icon: "grid", art: "⭕", accent: "#b954de", accentLight: "#ffe2f0", note: "九宫套九宫烧脑对决", unit: "步", lower: true, how: "你执 ✕ 先手。你在小九宫格里落子的位置，会决定对手下一步必须进入的大九宫格！高亮发光的小格就是当前必须落的区域；先在大九宫连成三格者胜。", versus: true, load: () => import("./ultimatettt.js").then(m => m.default)},
  {id: "snake", name: "贪吃蛇", icon: "snake", art: "🐍", accent: "#3ab86b", accentLight: "#ebffc7", note: "越吃越长", live: true, how: "滑动、方向键或下面的按钮转向；从一边出去会从另一边回来，咬到自己才结束。每吃 4 颗就会出现限时金果，及时吃掉得 3 分。", load: () => import("./snake.js").then(m => m.default)},
  {id: "orchard", name: "果雨飞刃", icon: "arcorchard", art: "🍊", accent: "#fa6c52", accentLight: "#ffedc2", note: "果心暴击 · 彩虹果潮", live: true, continuous: true, light: "#ffedc2", how: "划过果心拿完美，三连后切中果心暴击，每十果无失误加 20 分。冰霜减速、金星双倍、闪电连锁、磁力聚果、分裂成双、彩虹果潮。巨果需五刀，躲开黑弹。", load: () => import("./orchard.js").then(m => m.default)},
  {id: "blockblast", name: "方块拼图", icon: "blocks", art: "🟦", accent: "#5774f5", accentLight: "#d6f0ff", note: "8×8 拖块连消", continuous: true, how: "把下方 3 个方块拖进 8×8 棋盘（也可先点方块再点棋盘格子）。填满整行或整列即消除，连续消除有连击加分；3 个都不再放得下时结束。", load: () => import("./blockblast.js").then(m => m.default)},
  {id: "nonogram", name: "数织填色", icon: "grid", art: "🎨", accent: "#24c99e", accentLight: "#dfffd6", note: "按数字涂出像素画", continuous: true, how: "行列数字表示连续涂黑的格数。选「涂黑」或「标 ×」并拖动涂抹（电脑右键直接标 ×）；全部满足数字提示即可揭晓像素画。", load: () => import("./nonogram.js").then(m => m.default)},
  {id: "mahjong", name: "麻将连连看", icon: "puzzle", art: "🎋", accent: "#ed538c", accentLight: "#ffebd9", note: "两折以内配对消除", continuous: true, how: "点两张相同的牌，只要连线拐弯不超过 2 次（可绕外圈）就能消除。连续快速配对有连击加分，僵局会自动洗牌。", load: () => import("./mahjong.js").then(m => m.default)},
  {id: "tetris", name: "俄罗斯方块", icon: "blocks", art: "🧱", accent: "#6474f2", accentLight: "#dceeff", note: "消掉整行", live: true, how: "左右滑或 ←→ 移动，点一下或 ↑ 转，↓ 加速，往下一划（或空格）直接落下。", load: () => import("./tetris.js").then(m => m.default)},
  {id: "bubble", name: "泡泡龙", icon: "star", art: "🫧", accent: "#26b8d4", accentLight: "#e0fbff", note: "反射连击·彩虹与炸弹泡", live: true, continuous: true, how: "拖动或点击瞄准反射发射泡泡，3 颗同色爆破并让悬空整串坠落。连续消除蓄满能量赐予彩虹万能泡或范围炸弹泡！点左下可换色；键盘 ←/→ 瞄准、空格发射、↓ 换色。", load: () => import("./bubble.js").then(m => m.default)},
  {id: "2048", name: "2048", icon: "grid", art: "🎲", accent: "#f29638", accentLight: "#fff3c4", note: "合出 2048", how: "滑动（或方向键）让方块一起移动，相同的数字撞在一起合成一个。", load: () => import("./g2048.js").then(m => m.default)},
  {id: "chess", name: "国际象棋", icon: "crown", art: "👑", accent: "#b88052", accentLight: "#fff0d1", note: "完整规则人机对弈", unit: "步", lower: true, how: "点击己方棋子查看可走格，再点目标格落子；支持王车易位、吃过路兵与兵底线升变。可切执白/执黑与休闲/高手难度，赢下步数越少纪录越好。", versus: true, load: () => import("./chess.js").then(m => m.default)},
  {id: "liars", name: "吹牛骰子", icon: "arcliars", art: "🎭", accent: "#4c89f2", accentLight: "#ffefc4", note: "斋/飞双模式，猜点博弈", light: "#ffefc4", how: "按住自己的盅偷看，轻点可固定开合。猜全桌至少几个同点，同数量要加大点数。飞局 1 点万能。双人先赢三轮，三人局输一轮减一骰，留到最后获胜。", versus: true, load: () => import("./liars.js").then(m => m.default)},
  {id: "reversi", name: "黑白棋", icon: "board", art: "⚪", accent: "#40ba5a", accentLight: "#e5ffc9", note: "夹子翻盘人机对弈", how: "你执黑先下，把对手白子夹在中间即可全部翻转。点亮圆点为可落子位置；无子可下时自动让步，棋盘满或双方无子可落时子多者胜。", versus: true, load: () => import("./reversi.js").then(m => m.default)},
  {id: "connect4", name: "四子棋", icon: "board", art: "🔴", accent: "#eb4b4b", accentLight: "#ffebc2", note: "重力四连人机对弈", unit: "步", lower: true, how: "点击任意一列，棋子沿重力落到底部，先在横、竖或斜向连成 4 颗就赢。键盘按 1–7 也可快速落子。", versus: true, load: () => import("./connect4.js").then(m => m.default)},
  {id: "quoridor", name: "步步为营", icon: "arcquoridor", art: "🚧", accent: "#e07a38", accentLight: "#ffebd2", note: "9×9 筑墙迷宫竞速对决", continuous: true, how: "轮流走一步棋子，或放一面木墙拦住对手去路！先抵达对面底线者胜。木墙不能把任何一方彻底封死，面对面时可直接跳过对方！", versus: true, load: () => import("./quoridor.js").then(m => m.default)},
  {id: "blackjack", name: "21 点", icon: "dice", art: "🎰", accent: "#34ad58", accentLight: "#edffc7", note: "和 AI 庄家比点数", continuous: true, how: "选好筹码后发牌：点数尽量接近 21 且不能超过。A 可算 1 或 11，庄家小于 17 点必补牌；起手 21 点按 3:2 派彩。", versus: true, load: () => import("./blackjack.js").then(m => m.default)},
  {id: "pocket", name: "迷你台球", icon: "arcpocket", art: "🎱", accent: "#1db09c", accentLight: "#e9ffbf", note: "幽灵球瞄准 · 连进清台", live: true, light: "#e9ffbf", how: "开杆前点左下切模式，右下换击点。反向拖动蓄力，松手击球，拉回取消。限杆 15 杆。分组局你打全色，电脑打花色，清完己方再打黑八。先碰错球或白球落袋换手，违规进黑八判负。", versus: true, load: () => import("./pocket.js").then(m => m.default)},
  {id: "gomoku", name: "五子棋", icon: "board", art: "⚫", accent: "#cc964e", accentLight: "#fff2c9", note: "和手机下一盘", unit: "步", lower: true, how: "你执黑先下，点交叉点落子；先连成五个的赢。可切换高手 / 休闲难度，最好成绩是用最少的步数赢。", versus: true, load: () => import("./gomoku.js").then(m => m.default)},
  {id: "hex", name: "蜂巢连棋", icon: "archex", art: "🐝", accent: "#ec5876", accentLight: "#ffe0ea", note: "绝无平局的六边形连通博弈", continuous: true, how: "红方连通上下两条红边即胜，蓝方连通左右两条蓝边即胜！蜂巢棋数学上绝无平局；第二手支持经典「交换规则 (Pie Rule)」平衡先手优势。", versus: true, load: () => import("./hex.js").then(m => m.default)},
  {id: "stack3", name: "三消叠叠乐", icon: "layers", art: "🐑", accent: "#58c260", accentLight: "#f1ffc4", note: "三个一样就消", unit: "", how: "点没被压住的牌，放进下面的槽里；三张一样的就消掉。槽满 7 张就输了。移出、撤销、洗牌每关各能用一次。", load: () => import("./stack3.js").then(m => m.default)},
  {id: "mastermind", name: "超级密码机", icon: "arcmastermind", art: "🔐", accent: "#52b748", accentLight: "#e4fad0", note: "LED 掌机破译，单双人皆可", continuous: true, how: "点亮彩色密码键，按下右下角橙色确认旋钮！右侧绿灯＝颜色与位置全对，白灯＝颜色对但位置错。支持单人破译、我设密码给 AI 猜、双人同屏互出密码。", versus: true, load: () => import("./mastermind.js").then(m => m.default)},
  {id: "mines", name: "扫雷", icon: "bomb", art: "💣", accent: "#7d8ca3", accentLight: "#e6effc", note: "10×10，15 个雷", unit: "秒", lower: true, how: "点开格子；长按（电脑上右键）或打开「插旗」再点是插旗。数字旁的旗插够了，点数字能一次翻开周围；支持逻辑提示与每日一题。", load: () => import("./mines.js").then(m => m.default)},
  {id: "water", name: "倒水排序", icon: "vial", art: "🧪", accent: "#3fa4f2", accentLight: "#d6fff8", note: "一管一种颜色", unit: "", how: "点一管，再点另一管，把上面的颜色倒过去：只能倒在同样的颜色上，或者倒进空管。每管只剩一种颜色就过关；支持路径提示与撤销。", load: () => import("./water.js").then(m => m.default)},
  {id: "memory", name: "记忆翻牌", icon: "copy", art: "🧠", accent: "#f06299", accentLight: "#ffead6", note: "找出一对对", unit: "步", lower: true, how: "每次翻两张，一样的就留着；用最少的步数把牌全翻开。", load: () => import("./memory.js").then(m => m.default)},
  {id: "tower", name: "叠叠高", icon: "tower", art: "🏗️", accent: "#f05e9c", accentLight: "#ffe9d6", note: "叠得越高越好", live: true, how: "方块左右来回滑，点一下（或空格）放下。超出下面那块的部分会掉下去，正好对齐就不会变窄。没叠上就结束了。", load: () => import("./tower.js").then(m => m.default)},
  {id: "slide", name: "数字华容道", icon: "puzzle", art: "🧩", accent: "#3daee6", accentLight: "#d9fff5", note: "1 到 15 排好", unit: "步", lower: true, how: "点空格旁边的数字（或滑动、方向键）把它推进空格，排成 1 到 15；支持步数提示与每日一题。", load: () => import("./slide.js").then(m => m.default)},
  {id: "loopover", name: "魔方滑格", icon: "arcloopover", art: "🌀", accent: "#2ea8e6", accentLight: "#dcf6ff", note: "2D 循环滑动平面魔方", continuous: true, how: "拖动任意一行或一列（或点边缘箭头），整行整列循环首尾相接滑动！把 1 到 N² 按顺序归位，相同色系会连成彩虹渐变。", load: () => import("./loopover.js").then(m => m.default)},
  {id: "jelly", name: "云朵合合", icon: "grid", art: "☁️", accent: "#8655cb", accentLight: "#f4c6ff", note: "投放果冻 · 追逐连合", continuous: true, resetLabel: "重开棋盘", resetHint: "清空棋盘和本局分数。历史最大果冻和解锁的勺子数量保留。", how: "点一列投放。与下方或左右同数合并，每多一块翻一倍。连续合并补一次换位。首次合到 64、128、256、512 都会永久多一把勺子。", load: () => import("./jelly.js").then(m => m.default)},
  {id: "fuse", name: "拆弹对决", icon: "arcfuse", art: "🧨", accent: "#a06be8", accentLight: "#ffe0f2", note: "探测、换位、洗牌，逆转危局", light: "#ffe0f2", how: "轮流抽牌，每回合可先用一个工具：探测看前三张，换位调换前两张，跳过免抽，洗牌打乱牌堆。拆除自动触发，安全牌补工具。", versus: true, load: () => import("./fuse.js").then(m => m.default)},
  {id: "suika", name: "合成大西瓜", icon: "melon", art: "🍉", accent: "#49bf58", accentLight: "#f2ffc4", note: "两个一样的合成大的", live: true, how: "左右拖动选位置，松手（或点一下）把水果扔下去；相同水果碰到会合成。每合成 3 次就能和下一个水果交换，别让水果堆过红线。", load: () => import("./suika.js").then(m => m.default)},
  {id: "klotski", name: "三国华容道", icon: "arcklotski", art: "🛡️", accent: "#d9534f", accentLight: "#ffe3c4", note: "十关经典磁力滑块脱困", continuous: true, how: "拖动或点击滑块，把红金色的「曹操」大块从底部华容道出口滑出去！卡关时点「提示」，内置广度优先算法会为你算出最短路径的下一步。", load: () => import("./klotski.js").then(m => m.default)},
  {id: "hop", name: "跳一跳", icon: "paw", art: "🐰", accent: "#7f5af0", accentLight: "#ffe0f7", note: "按住蓄力跳", live: true, how: "按住屏幕（或空格）蓄力，松开就跳；按得越久跳得越远。跳到台子中间分更多，连续跳中多加分。", load: () => import("./hop.js").then(m => m.default)},
  {id: "solitaire", name: "纸牌接龙", icon: "copy", art: "🎴", accent: "#36b064", accentLight: "#dcffe6", note: "有解发牌 · 聪明提示接龙", continuous: true, how: "红黑交替降序接龙，A 到 K 按花色归入右上角。新局自动保证有解，点提示会避开陷阱并检测死局；连点同一张牌可自动归位，全翻后一键收牌。", load: () => import("./solitaire.js").then(m => m.default)},
  {id: "xiangqi", name: "中国象棋", icon: "board", art: "🏯", accent: "#e64949", accentLight: "#ffeacc", note: "楚河汉界人机对弈", unit: "步", lower: true, how: "你执红先行，点击己方棋子查看合法落点再点目标格落子；完整支持马蹩脚、象塞眼、炮隔打与飞将规则。", versus: true, load: () => import("./xiangqi.js").then(m => m.default)},
  {id: "lightsout", name: "灭灯矩阵", icon: "arclightsout", art: "💡", accent: "#f5a623", accentLight: "#fff3c7", note: "反推线性代数矩阵全灭挑战", continuous: true, how: "点亮或熄灭一个 LED 按键，会同时翻转它和上下左右相邻四颗灯！把全部灯光熄灭即过关；支持 3×3 / 4×4 / 5×5 与高阶三态彩灯，内置矩阵算法最优步数提示。", load: () => import("./lightsout.js").then(m => m.default)},
  {id: "tablemj", name: "四人麻将", icon: "arctablemj", art: "🀄", accent: "#1db59d", accentLight: "#ffefc4", note: "碰杠、听牌提示与横屏排牌", light: "#ffefc4", how: "四人局，四组牌加一对将或七对可胡，支持碰、明杠、暗杠、加杠及清一色/七对/碰碰胡/杠上开花，可切换横屏单排看牌。带金点的牌打出可听牌，点两次打出。点牌河可看四家弃牌和碰杠，听牌下标为尚未见到的张数。", versus: true, load: () => import("./tablemj.js").then(m => m.default)},
  {id: "infinitettt", name: "无限三子棋", icon: "grid", art: "⚡", accent: "#845ef7", accentLight: "#e3edff", note: "消失井字棋，绝不平局", continuous: true, how: "每人棋盘上最多留 3 颗子！落第 4 颗时，最早那颗（带虚线闪烁标记）会立刻消失。三连即胜，连胜越多分越高。", versus: true, load: () => import("./infinitettt.js").then(m => m.default)},
  {id: "doudizhu", name: "斗地主", icon: "arcdoudizhu", art: "🃏", accent: "#f05b72", accentLight: "#ffebc2", note: "叫抢、炸弹和春天", light: "#ffebc2", how: "三人各一次叫抢机会。点选或横划手牌，提示自动选牌，轮到你时点倍数栏看记牌器和最近出牌。叫抢前可选七张残局。两家不出后重新领出，炸弹、王炸和春天翻倍。", versus: true, load: () => import("./doudizhu.js").then(m => m.default)},
];

const loaded = new Map();
const inflight = new Map();

/** Returns a previously loaded game implementation synchronously, or null if not yet loaded. */
export const getLoadedGame = id => loaded.get(id) || null;

/** Dynamically loads one game implementation on demand (failures clear cache so retry works). */
export function loadGame(id) {
  if (loaded.has(id)) return Promise.resolve(loaded.get(id));
  const meta = GAME_CATALOG.find(g => g.id === id);
  if (!meta) return Promise.resolve(null);
  let job = inflight.get(id);
  if (!job) {
    job = Promise.resolve().then(() => meta.load()).then(
      mod => { inflight.delete(id); loaded.set(id, mod); return mod; },
      err => { inflight.delete(id); throw err; }
    );
    inflight.set(id, job);
  }
  return job;
}

/** Test helper: loads all 46 full game modules in parallel without adding static imports to ui/games.js. */
export function loadAllGames() {
  return Promise.all(GAME_CATALOG.map(g => loadGame(g.id)));
}
