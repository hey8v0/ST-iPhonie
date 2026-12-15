// Literary Theater 3.0 (文字剧场) — 12 layered animated procedural backdrops, straddling nameplate
// dialogue cinema, emotion-reactive stage frames, comic SFX stamps, 350+ built-in SFX/ambience +
// Web Audio tactile foley, fullscreen cinema layout, and an interactive Director's Console.

import {esc} from './common.js';
import {icon} from './icons.js';
import {createFx} from '../vn-fx.js';
import {parseBookBeats, scanOpeningMood, extractChapterDialogueSlots, theaterCastPrompt, parseTheaterCastReply} from '../core/book-theater.js';
import {VN_SPEEDS, transitionOf} from '../core/vn.js';

const STYLE_ID = 'st-book-theater-style';
const SPEEDS = [
  {id: 1, label: '慢', per: VN_SPEEDS[0]},
  {id: 2, label: '中', per: VN_SPEEDS[1]},
  {id: 3, label: '快', per: VN_SPEEDS[2]},
  {id: 4, label: '瞬间', per: 0},
];
const PAUSE = {'，': 3.5, ',': 3.5, '、': 2.2, '；': 4.5, ';': 4.5, '：': 3.2, '。': 6.4, '.': 5.0, '！': 7.0, '!': 5.8, '？': 7.0, '?': 5.8, '…': 6.5, '—': 5.2, '～': 2.4, '~': 2.4};
const PACE = {shout: 0.52, whisper: 1.4, tremble: 1.14, slow: 1.46, bounce: 0.85};

const BACKDROPS = [
  ['auto', '自动感应'], ['night', '星月夜'], ['crimson', '血月诡夜'], ['temple', '古刹幽林'],
  ['dusk', '残阳暮色'], ['dawn', '破晓晨曦'], ['cold', '烟雨长街'], ['storm', '雷暴阴云'],
  ['warm', '烛火书斋'], ['snow', '寒夜飞雪'], ['blossom', '落英庭院'], ['aurora', '极夜星河'],
  ['paper', '素纸墨韵'],
];
const WEATHERS = [
  ['auto', '自动'], ['rain', '细雨'], ['storm', '雷雨'], ['snow', '落雪'],
  ['petals', '落樱'], ['feathers', '飘羽'], ['fireflies', '流萤'], ['embers', '余烬'],
  ['aurora', '极光'], ['stars', '星空'], ['shooting', '流星'], ['fog', '薄雾'], ['none', '无'],
];
const AMBIENCES = [
  ['auto', '自动'], ['雨夜', '雨夜'], ['雷雨', '雷雨'], ['风声', '阴风'], ['壁炉', '炉火'],
  ['篝火', '篝火'], ['竹林', '竹林'], ['森林', '深林'], ['海浪轻拍', '海浪'],
  ['咖啡馆', '茶馆'], ['列车车厢', '列车'], ['钟摆滴答', '钟摆'], ['none', '静音'],
];
const GRADE_LABEL = {
  night: '星月夜', crimson: '血月诡夜', temple: '古刹幽林', dusk: '残阳暮色', dawn: '破晓晨曦',
  day: '晴空', warm: '烛火书斋', cold: '烟雨长街', storm: '雷暴阴云', snow: '寒夜飞雪',
  aurora: '极夜星河', blossom: '落英庭院', paper: '素纸墨韵',
};
const WEATHER_LABEL = {
  rain: '细雨', storm: '雷雨', snow: '落雪', petals: '落樱', leaves: '秋叶', feathers: '飘羽',
  aurora: '极光', stars: '星空', shooting: '流星', fireflies: '流萤', embers: '余烬', fog: '薄雾',
  dust: '浮尘', sparkles: '星尘', bubbles: '气泡', wind: '疾风', fireworks: '烟花',
};

const EMOTE_SVG = {
  anger: `<svg viewBox="0 0 64 64" fill="none"><g stroke="#ff4558" stroke-width="5.2" stroke-linecap="round"><path d="M16 26c6 0 10-4 10-10"/><path d="M48 26c-6 0-10-4-10-10"/><path d="M16 38c6 0 10 4 10 10"/><path d="M48 38c-6 0-10 4-10 10"/></g><g stroke="#fff3f5" stroke-width="1.8" stroke-linecap="round"><path d="M16 26c6 0 10-4 10-10"/><path d="M48 26c-6 0-10-4-10-10"/><path d="M16 38c6 0 10 4 10 10"/><path d="M48 38c-6 0-10 4-10 10"/></g></svg>`,
  surprise: `<svg viewBox="0 0 64 64" fill="none"><path d="M32 10l-3.6 25h7.2L32 10z" fill="#ffd84d" stroke="#8a4b00" stroke-width="2.4" stroke-linejoin="round"/><circle cx="32" cy="46" r="4.5" fill="#ffd84d" stroke="#8a4b00" stroke-width="2.4"/><g stroke="#fff2a6" stroke-width="2.8" stroke-linecap="round"><path d="M15 18l5 4"/><path d="M49 18l-5 4"/><path d="M12 31h6"/><path d="M46 31h6"/></g></svg>`,
  sweat: `<svg viewBox="0 0 64 64" fill="none"><path d="M32 10C32 10 47 29 47 40a15 15 0 0 1-30 0c0-11 15-30 15-30z" fill="#74caff" stroke="#ffffff" stroke-width="2.6" stroke-linejoin="round"/><path d="M26 37c0-4 2-8 5-12" stroke="#ffffff" stroke-width="3" stroke-linecap="round" opacity=".9"/></svg>`,
  heart: `<svg viewBox="0 0 64 64" fill="none"><path d="M28 48S11 37.5 11 25.5A9.5 9.5 0 0 1 28 19.8a9.5 9.5 0 0 1 17 5.7C45 37.5 28 48 28 48z" fill="#ff6b98" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/><path d="M47 24s-6.5-4-6.5-8.5a3.8 3.8 0 0 1 6.5-2.4 3.8 3.8 0 0 1 6.5 2.4C53.5 20 47 24 47 24z" fill="#ffadc8" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  blush: `<svg viewBox="0 0 64 64" fill="none"><ellipse cx="32" cy="34" rx="22" ry="12" fill="rgba(255,130,170,.36)"/><g stroke="#ff6b98" stroke-width="3.2" stroke-linecap="round"><path d="M20 40l6-12"/><path d="M29 40l6-12"/><path d="M38 40l6-12"/></g></svg>`,
  note: `<svg viewBox="0 0 64 64" fill="none"><path d="M26 44V18l22-5v25" stroke="#fff" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M26 44V18l22-5v25" stroke="#ff9dc2" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="21" cy="45" rx="7" ry="5.2" fill="#ff9dc2" stroke="#fff" stroke-width="2.2"/><ellipse cx="43" cy="39" rx="7" ry="5.2" fill="#ff9dc2" stroke="#fff" stroke-width="2.2"/></svg>`,
  drop: `<svg viewBox="0 0 64 64" fill="none"><g stroke="#7fa6ff" stroke-width="4.2" stroke-linecap="round"><path d="M18 14v28"/><path d="M28 10v36"/><path d="M38 14v32"/><path d="M48 18v24"/></g></svg>`,
  dots: `<svg viewBox="0 0 64 64" fill="none"><rect x="7" y="18" width="50" height="28" rx="14" fill="rgba(22,26,48,.88)" stroke="#ffffff" stroke-width="2.4"/><circle cx="21" cy="32" r="3.6" fill="#ffffff"/><circle cx="32" cy="32" r="3.6" fill="#ffffff"/><circle cx="43" cy="32" r="3.6" fill="#ffffff"/></svg>`,
  sigh: `<svg viewBox="0 0 64 64" fill="none"><path d="M12 36c6-2 10-8 17-8 6 0 11 4 11 9s-4 9-10 9c-4 0-7-2-8-5" stroke="#e9f2ff" stroke-width="4.2" stroke-linecap="round"/><path d="M24 22c5-3 12-4 18-1 5 2 8 7 7 12" stroke="rgba(233,242,255,.75)" stroke-width="3.2" stroke-linecap="round"/></svg>`,
};

/**
 * Multi-layered procedural SVG cinema scenery with true radial gradient light falloff,
 * transparent SVG mask crescent moon (zero flat cut circle), twinkling star layers,
 * drifting cloud wisps, and scene-specific architectural/natural silhouettes.
 */
const SCENERY_SVG = `<svg class="bt-scenery-svg" viewBox="0 0 420 760" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <defs>
    <radialGradient id="btGlowCool" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#c9deff" stop-opacity=".42"/><stop offset="42%" stop-color="#8bb4ff" stop-opacity=".14"/><stop offset="100%" stop-color="#8bb4ff" stop-opacity="0"/></radialGradient>
    <radialGradient id="btGlowWarm" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ffd08a" stop-opacity=".54"/><stop offset="44%" stop-color="#ff944d" stop-opacity=".18"/><stop offset="100%" stop-color="#ff944d" stop-opacity="0"/></radialGradient>
    <radialGradient id="btGlowRed" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ff4858" stop-opacity=".52"/><stop offset="45%" stop-color="#9e1428" stop-opacity=".22"/><stop offset="100%" stop-color="#600814" stop-opacity="0"/></radialGradient>
    <radialGradient id="btGlowPink" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#ffd0e4" stop-opacity=".46"/><stop offset="48%" stop-color="#ff8ab8" stop-opacity=".15"/><stop offset="100%" stop-color="#ff8ab8" stop-opacity="0"/></radialGradient>
    <linearGradient id="btMistG" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#05060d" stop-opacity="0"/><stop offset="68%" stop-color="#05060d" stop-opacity=".68"/><stop offset="100%" stop-color="#05060d" stop-opacity=".95"/></linearGradient>
    <linearGradient id="btCloudG" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#ffffff" stop-opacity="0"/><stop offset="35%" stop-color="#ffffff" stop-opacity=".12"/><stop offset="70%" stop-color="#ffffff" stop-opacity=".08"/><stop offset="100%" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
    <mask id="btCrescentMask"><rect x="0" y="0" width="420" height="760" fill="#fff"/><circle class="bt-mask-bite" cx="328" cy="138" r="24" fill="#000"/></mask>
  </defs>

  <!-- Twinkling Starfield (2 alternating phases) -->
  <g class="bt-stars bt-stars-a" fill="#fff8ec">
    <circle cx="48" cy="92" r="1.3"/><circle cx="122" cy="64" r=".9"/><circle cx="184" cy="118" r="1.5"/>
    <circle cx="246" cy="78" r="1"/><circle cx="78" cy="176" r="1.1"/><circle cx="364" cy="84" r="1.4"/>
    <circle cx="156" cy="206" r=".9"/><circle cx="282" cy="198" r="1.2"/><circle cx="34" cy="248" r="1"/>
  </g>
  <g class="bt-stars bt-stars-b" fill="#d8e8ff">
    <circle cx="92" cy="128" r="1"/><circle cx="212" cy="62" r="1.3"/><circle cx="346" cy="172" r="1.1"/>
    <circle cx="140" cy="154" r=".9"/><circle cx="264" cy="144" r="1.2"/><circle cx="386" cy="220" r="1"/>
    <circle cx="62" cy="224" r="1.2"/><circle cx="198" cy="236" r=".8"/>
  </g>

  <!-- Feathered Celestial Halo + Masked Crescent / Full Orb -->
  <g class="bt-celestial">
    <circle class="bt-halo-cool" cx="316" cy="148" r="118" fill="url(#btGlowCool)"/>
    <circle class="bt-halo-warm" cx="316" cy="148" r="132" fill="url(#btGlowWarm)"/>
    <circle class="bt-halo-red" cx="316" cy="148" r="136" fill="url(#btGlowRed)"/>
    <circle class="bt-halo-pink" cx="316" cy="148" r="122" fill="url(#btGlowPink)"/>
    <circle class="bt-orb-crescent" cx="316" cy="148" r="27" mask="url(#btCrescentMask)"/>
    <circle class="bt-orb-full" cx="316" cy="148" r="30"/>
  </g>

  <!-- Candlelit Lattice Window Glow (warm study mood) -->
  <g class="bt-sc-window">
    <ellipse class="bt-candle-glow" cx="210" cy="268" rx="170" ry="150" fill="url(#btGlowWarm)"/>
    <g stroke="rgba(16,9,4,.58)" stroke-width="5" fill="none" opacity=".68">
      <rect x="64" y="96" width="292" height="316" rx="4"/>
      <path d="M210 96v316M64 202h292M64 308h292M137 96v316M283 96v316"/>
    </g>
  </g>

  <!-- Sweeping Blossom Bough Silhouette (blossom mood) -->
  <g class="bt-sc-branch">
    <path d="M-12 162 Q68 184 148 164 T266 196" fill="none" stroke="rgba(26,10,24,.78)" stroke-width="5.5" stroke-linecap="round"/>
    <path d="M84 174 Q112 208 158 214" fill="none" stroke="rgba(26,10,24,.66)" stroke-width="3" stroke-linecap="round"/>
    <g fill="rgba(255,192,216,.38)">
      <circle cx="62" cy="166" r="9"/><circle cx="118" cy="168" r="11"/><circle cx="152" cy="158" r="8"/>
      <circle cx="198" cy="176" r="10"/><circle cx="242" cy="192" r="9"/><circle cx="134" cy="208" r="7"/>
    </g>
  </g>

  <!-- Drifting Cloud & Mist Wisps -->
  <g class="bt-clouds">
    <path class="bt-cloud bt-cloud-a" d="M-90 238 Q12 206 118 228 T330 222 T520 242 L520 292 L-90 292 Z" fill="url(#btCloudG)"/>
    <path class="bt-cloud bt-cloud-b" d="M-70 318 Q48 294 166 312 T392 304 T540 324 L540 368 L-70 368 Z" fill="url(#btCloudG)"/>
  </g>

  <!-- Ancient Temple Eaves, Pagoda & Warm Distant Lanterns (temple / cold / storm / crimson) -->
  <g class="bt-sc-eaves">
    <path d="M-10 584 Q56 542 128 564 T276 544 T430 572 L430 760 L-10 760 Z" fill="rgba(12,15,28,.76)"/>
    <path d="M268 552 L314 510 L360 552 Q342 544 314 544 Q286 544 268 552 Z" fill="rgba(8,10,20,.92)"/>
    <path d="M282 522 L314 492 L346 522 Q332 516 314 516 Q296 516 282 522 Z" fill="rgba(8,10,20,.94)"/>
    <rect x="296" y="544" width="36" height="68" fill="rgba(8,10,20,.92)"/>
    <path d="M18 614 L96 574 L172 614 Q146 604 96 604 Q46 604 18 614 Z" fill="rgba(6,8,16,.94)"/>
    <rect x="44" y="604" width="104" height="96" fill="rgba(6,8,16,.94)"/>
    <g class="bt-lanterns" fill="#ffb868">
      <circle cx="96" cy="624" r="3"/><circle cx="314" cy="564" r="2.6"/><circle cx="144" cy="622" r="2.2"/>
    </g>
  </g>

  <!-- Layered Mountain Ridges & Pines (default scenic depth) -->
  <g class="bt-sc-ridges">
    <path class="bt-ridge-far" d="M-10 568 Q72 508 154 544 T306 522 T430 558 L430 760 L-10 760 Z"/>
    <path class="bt-ridge-mid" d="M-10 612 Q104 562 216 602 T430 582 L430 760 L-10 760 Z"/>
    <path class="bt-ridge-near" d="M-10 658 Q96 620 208 652 T430 634 L430 760 L-10 760 Z"/>
  </g>

  <!-- Bottom Vignette Fog -->
  <rect class="bt-mist" x="0" y="480" width="420" height="280" fill="url(#btMistG)"/>
</svg>`;

const CSS = `
.bt-stage{position:absolute;inset:0;z-index:58;display:flex;flex-direction:column;overflow:hidden;background:#080912;color:#f5f1ea;font-family:"Songti SC","STSong","Noto Serif SC","PingFang SC",serif;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation;opacity:0;transition:opacity .32s ease}
.bt-stage[data-in]{opacity:1}
.bt-stage *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
/* On mobile/lite devices, disable infinite SVG-internal animations and card sheen so full-screen SVG masks never force 60fps CPU raster or tap flashes */
.bt-stage[data-lite] .bt-stars-a,.bt-stage[data-lite] .bt-stars-b,.bt-stage[data-lite] .bt-cloud-a,.bt-stage[data-lite] .bt-cloud-b,.bt-stage[data-lite] .bt-candle-glow,.bt-stage[data-lite] .bt-lanterns,.bt-stage[data-lite] .bt-sheen::after,.bt-stage[data-lite] .bt-crest::before{animation:none}
.bt-stage[data-lite] .bt-sheen{display:none}

/* === 12 Living Atmospheric Scenery Backdrops === */
.bt-bg{position:absolute;inset:0;z-index:0;background:radial-gradient(ellipse 90% 62% at 72% 16%,#202c5e 0%,#0d1126 56%,#060710 100%);transition:background .9s ease}
.bt-scenery-svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;transition:opacity .8s ease}
.bt-halo-cool,.bt-halo-warm,.bt-halo-red,.bt-halo-pink,.bt-orb-crescent,.bt-orb-full,.bt-sc-window,.bt-sc-branch,.bt-sc-eaves{opacity:0;transition:opacity .85s ease}
.bt-orb-crescent{fill:#f4f8ff}
.bt-orb-full{fill:#ffd394}
.bt-stars{opacity:.78;transition:opacity .85s ease}
.bt-stars-a{animation:bt-twinkle 4.4s ease-in-out infinite}
.bt-stars-b{animation:bt-twinkle 5.6s ease-in-out 1.8s infinite}
@keyframes bt-twinkle{0%,100%{opacity:.38}50%{opacity:.95}}
.bt-cloud-a{animation:bt-drift-a 26s ease-in-out infinite alternate}
.bt-cloud-b{animation:bt-drift-b 34s ease-in-out infinite alternate}
@keyframes bt-drift-a{from{transform:translateX(-18px)}to{transform:translateX(22px)}}
@keyframes bt-drift-b{from{transform:translateX(16px)}to{transform:translateX(-22px)}}
.bt-candle-glow{transform-origin:210px 268px;animation:bt-candle 3.2s ease-in-out infinite}
@keyframes bt-candle{0%,100%{opacity:.78;transform:scale(1)}42%{opacity:1;transform:scale(1.06)}74%{opacity:.86;transform:scale(.98)}}
.bt-lanterns{animation:bt-candle 2.6s ease-in-out infinite}
.bt-ridge-far{fill:rgba(15,20,42,.74);transition:fill .85s ease}
.bt-ridge-mid{fill:rgba(10,13,28,.84);transition:fill .85s ease}
.bt-ridge-near{fill:rgba(6,8,18,.94);transition:fill .85s ease}

/* 1. Night (星月夜) */
.bt-stage[data-grade=night] .bt-bg{background:radial-gradient(ellipse 88% 60% at 74% 16%,#22326b 0%,#0e132d 56%,#060812 100%)}
.bt-stage[data-grade=night] .bt-halo-cool,.bt-stage[data-grade=night] .bt-orb-crescent{opacity:1}
/* 2. Crimson (血月诡夜) */
.bt-stage[data-grade=crimson] .bt-bg{background:radial-gradient(ellipse 92% 62% at 72% 18%,#6a1526 0%,#260811 54%,#0a0307 100%)}
.bt-stage[data-grade=crimson] .bt-halo-red,.bt-stage[data-grade=crimson] .bt-orb-full,.bt-stage[data-grade=crimson] .bt-sc-eaves{opacity:1}
.bt-stage[data-grade=crimson] .bt-orb-full{fill:#e4384a;opacity:.88}
.bt-stage[data-grade=crimson] .bt-stars{opacity:.28}
.bt-stage[data-grade=crimson] .bt-ridge-far{fill:rgba(38,8,18,.82)}
.bt-stage[data-grade=crimson] .bt-ridge-mid{fill:rgba(22,5,12,.9)}
.bt-stage[data-grade=crimson] .bt-ridge-near{fill:rgba(10,3,7,.96)}
/* 3. Temple (古刹幽林) */
.bt-stage[data-grade=temple] .bt-bg{background:radial-gradient(ellipse 90% 62% at 64% 18%,#1b3c42 0%,#0d1f26 56%,#060d12 100%)}
.bt-stage[data-grade=temple] .bt-halo-cool,.bt-stage[data-grade=temple] .bt-orb-crescent,.bt-stage[data-grade=temple] .bt-sc-eaves{opacity:1}
.bt-stage[data-grade=temple] .bt-orb-crescent{fill:#e4f4f0;opacity:.85}
.bt-stage[data-grade=temple] .bt-ridge-far{fill:rgba(12,28,34,.78)}
.bt-stage[data-grade=temple] .bt-ridge-mid{fill:rgba(8,18,24,.88)}
/* 4. Dusk (残阳暮色) */
.bt-stage[data-grade=dusk] .bt-bg{background:radial-gradient(ellipse 96% 64% at 74% 22%,#934252 0%,#3e1e36 52%,#120a18 100%)}
.bt-stage[data-grade=dusk] .bt-halo-warm,.bt-stage[data-grade=dusk] .bt-orb-full{opacity:1}
.bt-stage[data-grade=dusk] .bt-orb-full{fill:#ffb270;opacity:.92}
.bt-stage[data-grade=dusk] .bt-stars{opacity:.2}
.bt-stage[data-grade=dusk] .bt-ridge-far{fill:rgba(50,20,40,.78)}
.bt-stage[data-grade=dusk] .bt-ridge-mid{fill:rgba(28,12,26,.88)}
/* 5. Dawn (破晓晨曦) */
.bt-stage[data-grade=dawn] .bt-bg{background:radial-gradient(ellipse 94% 64% at 32% 18%,#745478 0%,#2f284b 52%,#101122 100%)}
.bt-stage[data-grade=dawn] .bt-halo-warm,.bt-stage[data-grade=dawn] .bt-orb-full{opacity:.88}
.bt-stage[data-grade=dawn] .bt-orb-full{fill:#ffe0be}
.bt-stage[data-grade=dawn] .bt-stars{opacity:.28}
.bt-stage[data-grade=dawn] .bt-ridge-far{fill:rgba(38,30,60,.74)}
/* 6. Cold Misty Rain (烟雨长街) */
.bt-stage[data-grade=cold] .bt-bg{background:radial-gradient(ellipse 90% 62% at 50% 16%,#2b3f54 0%,#131c28 58%,#080c12 100%)}
.bt-stage[data-grade=cold] .bt-halo-cool{opacity:.52}
.bt-stage[data-grade=cold] .bt-sc-eaves{opacity:.92}
.bt-stage[data-grade=cold] .bt-stars{opacity:.12}
.bt-stage[data-grade=cold] .bt-ridge-far{fill:rgba(18,28,40,.8)}
/* 7. Storm (雷暴阴云) */
.bt-stage[data-grade=storm] .bt-bg{background:radial-gradient(ellipse 95% 60% at 50% 10%,#263044 0%,#101522 56%,#060810 100%)}
.bt-stage[data-grade=storm] .bt-sc-eaves{opacity:.85}
.bt-stage[data-grade=storm] .bt-stars{opacity:0}
.bt-stage[data-grade=storm] .bt-ridge-far{fill:rgba(12,16,28,.86)}
/* 8. Warm Candlelit Study (烛火书斋) */
.bt-stage[data-grade=warm] .bt-bg{background:radial-gradient(ellipse 84% 64% at 50% 32%,#633a1e 0%,#26160d 58%,#0d0805 100%)}
.bt-stage[data-grade=warm] .bt-sc-window{opacity:1}
.bt-stage[data-grade=warm] .bt-stars{opacity:.08}
.bt-stage[data-grade=warm] .bt-ridge-far{fill:rgba(34,18,10,.76)}
.bt-stage[data-grade=warm] .bt-ridge-mid{fill:rgba(20,11,6,.88)}
/* 9. Snow (寒夜飞雪) */
.bt-stage[data-grade=snow] .bt-bg{background:radial-gradient(ellipse 90% 62% at 68% 16%,#334a68 0%,#152134 56%,#080e18 100%)}
.bt-stage[data-grade=snow] .bt-halo-cool,.bt-stage[data-grade=snow] .bt-orb-full{opacity:.9}
.bt-stage[data-grade=snow] .bt-orb-full{fill:#e8f2ff}
.bt-stage[data-grade=snow] .bt-stars{opacity:.52}
.bt-stage[data-grade=snow] .bt-ridge-far{fill:rgba(30,44,64,.76)}
/* 10. Blossom (落英庭院) */
.bt-stage[data-grade=blossom] .bt-bg{background:radial-gradient(ellipse 88% 62% at 68% 18%,#6c3556 0%,#29172c 58%,#100a14 100%)}
.bt-stage[data-grade=blossom] .bt-halo-pink,.bt-stage[data-grade=blossom] .bt-orb-full,.bt-stage[data-grade=blossom] .bt-sc-branch{opacity:1}
.bt-stage[data-grade=blossom] .bt-orb-full{fill:#fff0f6;opacity:.92}
.bt-stage[data-grade=blossom] .bt-stars{opacity:.42}
/* 11. Aurora (极夜星河) */
.bt-stage[data-grade=aurora] .bt-bg{background:radial-gradient(ellipse 82% 52% at 30% 16%,rgba(44,196,174,.4),transparent 58%),radial-gradient(ellipse 74% 48% at 76% 24%,rgba(148,96,242,.4),transparent 56%),linear-gradient(180deg,#081226 0%,#0f142e 60%,#060812 100%)}
.bt-stage[data-grade=aurora] .bt-halo-cool{opacity:.65}
.bt-stage[data-grade=aurora] .bt-stars{opacity:.95}
/* 12. Paper (素纸墨韵) */
.bt-stage[data-grade=paper] .bt-bg{background:radial-gradient(ellipse 84% 64% at 50% 24%,#221f1c 0%,#141210 64%,#0c0b0a 100%)}
.bt-stage[data-grade=paper] .bt-scenery-svg{opacity:.16}

.bt-stage[data-memory] .bt-bg{filter:sepia(.55) contrast(.94)}
.bt-stage .vn-fx{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1}

/* Cinema letterbox bars + atmospheric overlays */
.bt-bars::before,.bt-bars::after{content:'';position:absolute;left:0;right:0;height:26px;background:#040409;z-index:3;pointer-events:none;transition:transform .6s cubic-bezier(.22,1,.36,1)}
.bt-stage[data-wide] .bt-bars::before,.bt-stage[data-wide] .bt-bars::after{height:40px}
.bt-bars::before{top:0;transform:translateY(-100%)}
.bt-bars::after{bottom:0;transform:translateY(100%)}
.bt-stage[data-bars] .bt-bars::before,.bt-stage[data-bars] .bt-bars::after{transform:none}

.bt-rays{position:absolute;inset:-20%;z-index:2;pointer-events:none;opacity:0;background:repeating-conic-gradient(from 205deg at 18% -10%,rgba(255,242,208,0) 0deg 7deg,rgba(255,242,208,.17) 9deg 12deg,rgba(255,242,208,0) 14deg 22deg);transition:opacity .9s ease}
.bt-stage[data-rays] .bt-rays{opacity:1}
.bt-lines{position:absolute;inset:-10%;z-index:2;pointer-events:none;opacity:0;background:repeating-conic-gradient(from 0deg at 50% 48%,transparent 0deg 2.2deg,rgba(255,255,255,.38) 2.4deg 2.7deg,transparent 2.9deg 5.6deg);-webkit-mask:radial-gradient(ellipse at 50% 48%,transparent 28%,#000 74%);mask:radial-gradient(ellipse at 50% 48%,transparent 28%,#000 74%);will-change:transform,opacity}
.bt-lines[data-on]{animation:bt-rush .68s ease-out}
@keyframes bt-rush{0%{opacity:0;transform:scale(1.18)}18%{opacity:.9}100%{opacity:0;transform:scale(1)}}
.bt-tint{position:absolute;inset:0;z-index:2;pointer-events:none;opacity:0;will-change:opacity}
.bt-tint[data-tint=beat]{background:radial-gradient(ellipse at center,transparent 38%,rgba(210,30,62,.54) 100%)}
.bt-tint[data-tint=red]{background:radial-gradient(ellipse at center,transparent 52%,rgba(220,42,64,.4) 100%)}
.bt-tint[data-tint=pink]{background:radial-gradient(ellipse at center,transparent 52%,rgba(255,134,180,.32) 100%)}
.bt-tint[data-tint=blue]{background:radial-gradient(ellipse at center,transparent 50%,rgba(74,122,220,.34) 100%)}
.bt-tint[data-on]{animation:bt-tint 1.35s ease}
@keyframes bt-tint{0%{opacity:0}26%{opacity:.92}100%{opacity:0}}
.bt-flash{position:absolute;inset:0;z-index:3;pointer-events:none;background:#fff;opacity:0}
.bt-flash[data-kind=boom]{background:#ffb868}
.bt-flash[data-kind=black]{background:#000}
.bt-flash[data-on]{animation:bt-flash .6s ease-out}
.bt-flash[data-kind=black][data-on]{animation:bt-black 1.75s ease}
@keyframes bt-flash{0%{opacity:.78}100%{opacity:0}}
@keyframes bt-black{0%{opacity:0}22%,55%{opacity:1}100%{opacity:0}}
.bt-stage[data-shake] .bt-shell{animation:bt-shake .36s linear}
@keyframes bt-shake{0%,100%{transform:none}18%{transform:translate(-7px,3px)}40%{transform:translate(6px,-3px)}62%{transform:translate(-4px,2px)}82%{transform:translate(3px,-1px)}}

/* Left/Right edge swipe feedback & speaker-tracking spotlight + clash tension beam + fast-forward badge */
.bt-spot{position:absolute;inset:0;z-index:1;pointer-events:none;opacity:0;background:radial-gradient(ellipse 46% 52% at var(--bt-spot-x,50%) 52%,hsla(var(--bt-hue,38),82%,64%,.2),transparent 72%);transition:opacity .48s ease}
.bt-stage[data-spot] .bt-spot{opacity:1}
.bt-stage[data-lite] .bt-spot{opacity:.55}
.bt-clash{position:absolute;inset:0;z-index:3;pointer-events:none;opacity:0;background:linear-gradient(114deg,transparent 46%,rgba(255,244,236,.72) 49.6%,rgba(255,88,108,.62) 50.5%,transparent 54%);will-change:transform,opacity}
.bt-clash[data-on]{animation:bt-clash .68s cubic-bezier(.16,1,.3,1)}
@keyframes bt-clash{0%{opacity:0;transform:scale(1.12) translateY(-3%)}18%{opacity:.88;transform:scale(1)}100%{opacity:0;transform:scale(.98) translateY(2%)}}
.bt-edge-back,.bt-edge-next{position:absolute;top:0;bottom:0;width:44px;z-index:5;pointer-events:none;opacity:0;transition:opacity .16s ease}
.bt-edge-back{left:0;background:linear-gradient(90deg,rgba(255,220,175,.3),transparent)}
.bt-edge-next{right:0;background:linear-gradient(270deg,rgba(255,220,175,.3),transparent)}
.bt-edge-back[data-on],.bt-edge-next[data-on]{animation:bt-edge .32s ease-out}
.bt-edge-back[data-drag],.bt-edge-next[data-drag]{opacity:.85}
@keyframes bt-edge{0%{opacity:1}100%{opacity:0}}
.bt-ff-pill{position:absolute;top:max(82px,calc(env(safe-area-inset-top,0px) + 78px));left:50%;transform:translate(-50%,-6px);z-index:10;pointer-events:none;padding:5px 12px;border-radius:999px;background:rgba(240,194,123,.92);color:#1d1408;font:800 11.5px/1.2 "PingFang SC",system-ui,sans-serif;letter-spacing:.08em;opacity:0;transition:opacity .18s ease,transform .18s ease;box-shadow:0 6px 18px rgba(0,0,0,.38)}
.bt-stage[data-full] .bt-ff-pill,.bt-stage[data-zen] .bt-ff-pill{top:24px}
.bt-stage[data-ff] .bt-ff-pill{opacity:1;transform:translate(-50%,0)}
.bt-stage[data-swiping] [data-bt-active]{will-change:transform}
.bt-stage:not([data-swiping]) [data-bt-active]{transition:transform .22s cubic-bezier(.22,1,.36,1)}
.bt-cast-chip{cursor:pointer;transition:transform .12s ease,background .16s ease}
.bt-cast-chip:active{transform:scale(.96)}
.bt-cast-chip[aria-pressed=true]{background:hsla(var(--bt-hue,342),82%,62%,.38);border-color:hsla(var(--bt-hue,342),92%,82%,.9);color:#fff}
.bt-cast-editor{margin-top:4px;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);display:grid;gap:8px}
.bt-cast-editor small{font-size:11.5px;color:rgba(243,240,234,.72)}

/* Top Cinema HUD */
.bt-shell{position:relative;z-index:4;flex:1;display:flex;flex-direction:column;min-height:0}
.bt-top{display:flex;align-items:center;gap:5px;padding:max(38px,calc(env(safe-area-inset-top,0px) + 34px)) 10px 8px;background:linear-gradient(180deg,rgba(5,6,14,.84),transparent);min-width:0;transition:transform .32s cubic-bezier(.22,1,.36,1),opacity .28s ease}
.bt-stage[data-full] .bt-top{padding-top:max(16px,env(safe-area-inset-top,16px))}
.bt-stage[data-zen] .bt-top{transform:translateY(-115%);opacity:0;pointer-events:none}
.bt-stage[data-zen] .bt-foot{transform:translateY(115%);opacity:0;pointer-events:none}
.bt-zen-exit{position:absolute;top:max(14px,env(safe-area-inset-top,14px));right:12px;z-index:12;display:inline-flex;align-items:center;gap:5px;min-width:34px;height:34px;padding:0 10px;border:1px solid rgba(255,255,255,.18);border-radius:999px;background:rgba(10,12,24,.46);color:rgba(245,241,234,.82);font:700 11.5px/1 "PingFang SC",system-ui,sans-serif;cursor:pointer;opacity:0;pointer-events:none;transition:opacity .26s ease,background .2s ease}
.bt-zen-exit .icon{width:14px;height:14px}
.bt-stage[data-zen] .bt-zen-exit{opacity:.32;pointer-events:auto}
.bt-stage[data-zen] .bt-zen-exit:hover,.bt-stage[data-zen] .bt-zen-exit:focus-visible{opacity:.95;background:rgba(16,18,34,.84)}
.bt-zen-prog{position:absolute;left:0;right:0;bottom:0;height:2px;z-index:8;pointer-events:none;opacity:0;transition:opacity .28s ease;background:rgba(255,255,255,.08)}
.bt-stage[data-zen] .bt-zen-prog{opacity:1}
.bt-zen-prog i{display:block;height:100%;width:100%;background:linear-gradient(90deg,rgba(240,194,123,.72),rgba(255,155,181,.72));transform-origin:0 50%;transform:scaleX(var(--bt-p,0));transition:transform .28s ease}
.bt-top button{display:inline-flex;align-items:center;justify-content:center;gap:3px;min-width:32px;height:32px;padding:0 7px;border:1px solid rgba(255,255,255,.16);border-radius:999px;background:rgba(14,16,32,.74);color:#f5f1ea;font:700 12px/1 "PingFang SC",system-ui,sans-serif;cursor:pointer;white-space:nowrap;flex:none}
.bt-top button:hover{background:rgba(255,255,255,.16)}
.bt-top button[aria-pressed=true]{background:rgba(246,194,126,.24);border-color:rgba(246,194,126,.68);color:#ffe4be}
.bt-top button .icon{width:15px;height:15px}
.bt-top .bt-meta{flex:1 1 0;min-width:0;overflow:hidden;display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:0 4px;cursor:pointer;text-align:left;border:0 !important;background:none !important;color:inherit;height:auto !important}
.bt-meta strong{font-size:12.5px;font-weight:700;letter-spacing:.04em;color:rgba(245,241,234,.95);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:"PingFang SC",system-ui,sans-serif;max-width:100%}
.bt-meta small{font-size:10.5px;color:rgba(255,214,166,.84);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:"PingFang SC",system-ui,sans-serif;max-width:100%}

/* Location chyron (top-left) & Live SFX cue pill (top-right) */
.bt-chyron{position:absolute;top:max(82px,calc(env(safe-area-inset-top,0px) + 78px));left:14px;z-index:6;pointer-events:none;display:flex;align-items:center;gap:8px;padding:5px 11px 5px 8px;border-radius:8px;background:rgba(10,12,24,.84);border:1px solid rgba(255,255,255,.16);color:#f6f2eb;font:700 11.5px/1.3 "PingFang SC",system-ui,sans-serif;opacity:0;transform:translateX(-12px);transition:opacity .35s ease,transform .35s ease}
.bt-stage[data-full] .bt-chyron,.bt-stage[data-full] .bt-sfx-pill{top:60px}
.bt-chyron::before{content:'';width:3px;height:14px;border-radius:999px;background:#f0c27b}
.bt-chyron[data-on]{opacity:1;transform:none}
.bt-sfx-pill{position:absolute;top:max(82px,calc(env(safe-area-inset-top,0px) + 78px));right:14px;z-index:6;pointer-events:none;display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;background:rgba(240,194,123,.2);border:1px solid rgba(240,194,123,.48);color:#ffe7c2;font:700 11px/1.3 "PingFang SC",system-ui,sans-serif;opacity:0;transform:translateY(-6px);transition:opacity .28s ease,transform .28s ease}
.bt-sfx-pill[data-on]{opacity:1;transform:none}

/* Living Storyboard Stage */
.bt-viewport{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;justify-content:center;padding:18px 18px 18px;overflow:hidden;cursor:pointer;width:100%}
.bt-stage[data-wide] .bt-viewport{max-width:740px;margin:0 auto;padding:24px 36px}
.bt-history{display:flex;flex-direction:column;gap:8px;margin-bottom:26px;pointer-events:none;opacity:.52;mask-image:linear-gradient(180deg,transparent 0%,#000 55%);-webkit-mask-image:linear-gradient(180deg,transparent 0%,#000 55%)}
.bt-prev{font-size:13px;line-height:1.65;color:rgba(238,234,226,.76);max-height:3.3em;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.bt-prev b{color:hsl(var(--bt-hue,38),78%,78%);font-weight:700;margin-right:6px;font-family:"PingFang SC",system-ui,sans-serif;font-size:12px}

.bt-card{position:relative;contain:layout style;animation:bt-enter .34s cubic-bezier(.22,1,.36,1)}
@keyframes bt-enter{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.bt-card[data-side=left]{animation-name:bt-enter-l}
.bt-card[data-side=right]{animation-name:bt-enter-r}
@keyframes bt-enter-l{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:none}}
@keyframes bt-enter-r{from{opacity:0;transform:translateX(14px)}to{opacity:1;transform:none}}

/* Mode 1: Literary Narration Ribbon */
.bt-card[data-kind=narrate]{padding:18px 8px;border-top:1px solid rgba(255,234,205,.24);border-bottom:1px solid rgba(255,234,205,.16);background:linear-gradient(180deg,rgba(8,10,20,.26),rgba(8,10,20,.1))}
.bt-card[data-kind=narrate]::before{content:'◆';position:absolute;top:-7px;left:50%;transform:translateX(-50%);font-size:9px;line-height:1;color:rgba(240,194,123,.9)}
.bt-card[data-kind=narrate] .bt-text{font-size:clamp(17px,4.5vw,21px);line-height:1.95;letter-spacing:.04em;color:#f7f3eb}
.bt-stage[data-wide] .bt-card[data-kind=narrate] .bt-text{font-size:22px}

/* Inline Kinetic Exclamation & Onomatopoeia Stamps inside Narration ("啊！", "哆", "咔嚓") */
.bt-q-sfx{display:inline-block;margin:0 4px 0 0;padding:1px 8px;border-radius:8px;font-weight:900;line-height:1.25;vertical-align:baseline;letter-spacing:.08em}
.bt-q-sfx[data-sfx-style=cry]{font-size:1.38em;color:#ffdede;background:radial-gradient(ellipse at center,rgba(235,52,78,.36),rgba(140,16,38,.12) 76%);border:1px solid rgba(255,104,122,.46);text-shadow:0 2px 14px rgba(255,58,86,.72);animation:bt-q-cry .52s cubic-bezier(.22,1.3,.36,1) both}
.bt-q-sfx[data-sfx-style=hit]{font-size:1.32em;color:#ffe6b6;background:radial-gradient(ellipse at center,rgba(255,176,84,.34),rgba(160,86,24,.12) 76%);border:1px solid rgba(255,198,118,.48);text-shadow:0 3px 16px rgba(255,126,56,.68);transform:rotate(-3.5deg);animation:bt-q-hit .46s cubic-bezier(.18,1.5,.36,1) both}
@keyframes bt-q-cry{0%{opacity:0;transform:scale(1.55) translateX(-4px)}25%{opacity:1;transform:scale(1.06) translateX(4px)}50%{transform:translateX(-3px)}75%{transform:translateX(2px)}100%{transform:none}}
@keyframes bt-q-hit{0%{opacity:0;transform:scale(1.85) rotate(-9deg)}45%{opacity:1;transform:scale(.94) rotate(-2deg)}100%{transform:rotate(-3.5deg)}}

/* Mode 2: Straddling-Nameplate Theatrical Dialogue Frame */
.bt-card[data-kind=dialogue]{position:relative;margin-top:12px;padding:28px 18px 18px;border-radius:18px;background:linear-gradient(155deg,hsla(var(--bt-hue,342),34%,14%,.88),rgba(9,11,22,.92) 72%);border:1px solid hsla(var(--bt-hue,342),68%,70%,.38);box-shadow:0 18px 40px -14px rgba(0,0,0,.66),inset 0 1px 0 rgba(255,255,255,.14);overflow:visible}
.bt-card[data-kind=dialogue][data-unnamed]{margin-top:0;padding:18px 18px 18px 22px;background:linear-gradient(155deg,rgba(24,22,36,.84),rgba(10,12,24,.9));border-color:rgba(240,210,164,.32)}
.bt-card[data-kind=dialogue][data-unnamed]::before{content:'“';position:absolute;top:4px;left:9px;font:900 30px/1 "Songti SC",serif;color:rgba(240,194,123,.32);pointer-events:none}
.bt-card[data-kind=dialogue][data-side=left]:not([data-unnamed]){margin-right:8px}
.bt-card[data-kind=dialogue][data-side=right]:not([data-unnamed]){margin-left:8px}
/* Luminous speaker-side accent rail & subtle corner filigree */
.bt-card-rail{position:absolute;top:16px;bottom:16px;width:3px;border-radius:999px;background:linear-gradient(180deg,hsl(var(--bt-hue,342),86%,74%),hsla(var(--bt-hue,342),78%,58%,.2));pointer-events:none}
.bt-card[data-side=left] .bt-card-rail{left:0}
.bt-card[data-side=right] .bt-card-rail{right:0}
/* One-shot bevel sheen sweep on entry */
.bt-sheen{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none}
.bt-sheen::after{content:'';position:absolute;top:-20%;bottom:-20%;left:-45%;width:38%;background:linear-gradient(105deg,transparent,rgba(255,255,255,.11),transparent);animation:bt-sheen .9s cubic-bezier(.22,1,.36,1) both}
@keyframes bt-sheen{from{transform:translateX(0)}to{transform:translateX(380%)}}

/* Emotion-reactive dialogue box morphing */
.bt-card[data-kind=dialogue][data-feel=angry],
.bt-card[data-kind=dialogue][data-tone=shout]{border-color:rgba(255,86,104,.74);background:linear-gradient(155deg,rgba(56,14,22,.9),rgba(14,8,18,.94) 70%);box-shadow:0 18px 42px -12px rgba(255,44,68,.34),inset 0 -24px 32px -18px rgba(255,64,84,.42),inset 0 1px 0 rgba(255,180,186,.26)}
.bt-card[data-kind=dialogue][data-feel=shy],
.bt-card[data-kind=dialogue][data-feel=tender],
.bt-card[data-kind=dialogue][data-feel=moved]{border-color:rgba(255,162,198,.64);box-shadow:0 18px 38px -14px rgba(255,120,174,.26),inset 0 0 28px rgba(255,148,190,.18),inset 0 1px 0 rgba(255,228,238,.24)}
.bt-card[data-kind=dialogue][data-feel=sad],
.bt-card[data-kind=dialogue][data-feel=tired]{border-color:rgba(134,172,240,.52);box-shadow:0 18px 38px -14px rgba(0,0,0,.64),inset 0 -22px 28px -18px rgba(96,138,220,.3)}
.bt-card[data-kind=dialogue][data-feel=fearful],
.bt-card[data-kind=dialogue][data-feel=nervous]{border-color:rgba(164,132,232,.56);box-shadow:0 18px 38px -14px rgba(0,0,0,.7),inset 0 0 30px rgba(94,64,168,.26)}
.bt-card[data-kind=dialogue][data-tone=shout]{animation:bt-jolt .34s linear}
@keyframes bt-jolt{0%,100%{transform:none}20%{transform:translateX(-6px)}45%{transform:translateX(5px)}70%{transform:translateX(-3px)}}

/* Straddling Floating Nameplate + Medallion */
.bt-plate-bar{position:absolute;top:-21px;display:flex;align-items:center;gap:8px;max-width:calc(100% - 24px);z-index:2}
.bt-card[data-side=left] .bt-plate-bar{left:14px}
.bt-card[data-side=right] .bt-plate-bar{right:14px;flex-direction:row-reverse}
.bt-crest{position:relative;flex:none;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:radial-gradient(circle at 30% 26%,hsla(var(--bt-hue,342),80%,64%,.9),hsla(var(--bt-hue,342),56%,24%,.96));border:1.5px solid hsla(var(--bt-hue,342),90%,82%,.82);box-shadow:0 4px 14px rgba(0,0,0,.46),inset 0 0 0 2.5px rgba(10,12,24,.45);color:#fff;font:900 17px/1 "Songti SC","STSong","Noto Serif SC",serif;isolation:isolate}
.bt-crest::before{content:'';position:absolute;inset:-10px;border-radius:50%;background:radial-gradient(circle,hsla(var(--bt-hue,342),86%,66%,.56) 0%,hsla(var(--bt-hue,342),80%,60%,.2) 48%,transparent 72%);opacity:.55;z-index:-1;animation:bt-crest-pulse 2.4s ease-in-out infinite}
@keyframes bt-crest-pulse{0%,100%{opacity:.32}50%{opacity:.85}}
.bt-speaker{display:inline-flex;align-items:center;gap:6px;padding:5px 12px 5px 9px;border-radius:999px;background:linear-gradient(135deg,rgba(16,19,36,.95),rgba(10,12,24,.94));border:1px solid hsla(var(--bt-hue,342),78%,74%,.58);box-shadow:0 6px 16px rgba(0,0,0,.45);color:hsl(var(--bt-hue,342),90%,88%);font:800 12.5px/1.2 "PingFang SC",system-ui,sans-serif;letter-spacing:.06em;white-space:nowrap;max-width:190px;overflow:hidden;text-overflow:ellipsis}
.bt-speaker i{flex:none;width:6px;height:6px;border-radius:50%;background:hsl(var(--bt-hue,342),92%,76%)}
.bt-part-pill{position:absolute;right:12px;bottom:8px;font:700 10.5px/1 "PingFang SC",system-ui,sans-serif;color:rgba(244,224,190,.54);letter-spacing:.06em;pointer-events:none}
.bt-dir{display:block;margin:-2px 0 8px;font:500 12px/1.5 "PingFang SC",system-ui,sans-serif;font-style:italic;color:rgba(244,216,174,.76);letter-spacing:.04em}
.bt-card[data-side=right] .bt-dir{text-align:right}
.bt-emote{position:absolute;top:-48px;width:40px;height:40px;pointer-events:none;z-index:4;animation:bt-em-pop 1.5s cubic-bezier(.22,1.35,.36,1) forwards}
.bt-card[data-side=left] .bt-emote{left:14px}
.bt-card[data-side=right] .bt-emote{right:14px}
.bt-emote svg{display:block;width:100%;height:100%;overflow:visible}
@keyframes bt-em-pop{0%{opacity:0;transform:scale(.3) translateY(10px)}20%{opacity:1;transform:scale(1.16) translateY(-4px)}38%{transform:scale(.96) translateY(0)}76%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(.88) translateY(-10px)}}
.bt-card[data-kind=dialogue] .bt-text{font-size:clamp(17.5px,4.6vw,21.5px);line-height:1.86;letter-spacing:.025em;color:#fffdf9}
.bt-card[data-kind=dialogue][data-tone=shout] .bt-text{font-weight:700;font-size:clamp(19px,5vw,23.5px)}
.bt-stage[data-wide] .bt-card[data-kind=dialogue]{padding:32px 26px 24px}
.bt-stage[data-wide] .bt-card[data-kind=dialogue] .bt-text{font-size:23px}

/* Mode 3: Inner Monologue */
.bt-card[data-kind=thought]{padding:18px 18px;border-radius:16px;background:rgba(18,22,42,.66);border:1px dashed rgba(190,210,255,.44);text-align:center}
.bt-card[data-kind=thought] .bt-text{font-size:clamp(16px,4.2vw,19.5px);line-height:1.9;font-style:italic;letter-spacing:.05em;color:rgba(232,238,255,.94)}

/* Mode 4: Letter / Note / Inscription Epistle Card */
.bt-card[data-kind=letter]{padding:22px 18px 18px;border-radius:10px;background:linear-gradient(165deg,rgba(246,238,220,.96),rgba(232,220,196,.95));color:#2c2218;border:1px solid rgba(196,162,110,.68);box-shadow:0 18px 38px -12px rgba(0,0,0,.62)}
.bt-card[data-kind=letter]::before{content:'';position:absolute;top:-9px;right:18px;width:20px;height:20px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#e25656,#981f28);box-shadow:0 3px 8px rgba(0,0,0,.4)}
.bt-card[data-kind=letter] .bt-text{font-size:clamp(16px,4.2vw,19px);line-height:1.9;letter-spacing:.04em;color:#2c2218}

/* Mode 5: Dramatic Impact & Comic Onomatopoeia SFX Stamp */
.bt-card[data-kind=impact],
.bt-card[data-kind=sfx]{padding:28px 8px;text-align:center}
.bt-card[data-kind=impact] .bt-text{font-size:clamp(28px,7.8vw,42px);font-weight:900;line-height:1.35;letter-spacing:.14em;color:#fff7ec}
.bt-card[data-kind=sfx] .bt-text{display:inline-block;padding:10px 24px;border-radius:14px;background:radial-gradient(ellipse at center,rgba(255,176,92,.22),transparent 72%);font-size:clamp(32px,8.8vw,48px);font-weight:900;line-height:1.25;letter-spacing:.16em;color:#ffe6b8;transform:rotate(-3deg);text-shadow:0 4px 22px rgba(255,112,68,.55)}

/* Mode 6: Hardbound Editorial Chapter Curtain & Interlude Title-Plate */
.bt-card[data-kind=title],
.bt-card[data-kind=skip]{padding:28px 18px;border-radius:16px;background:radial-gradient(ellipse at 50% 40%,rgba(240,194,123,.09),rgba(10,12,24,.64) 78%);border:1px solid rgba(240,194,123,.28);box-shadow:inset 0 0 0 4px rgba(10,12,24,.45),inset 0 0 0 5px rgba(240,194,123,.14),0 22px 48px -18px rgba(0,0,0,.62);text-align:center;display:grid;justify-items:center;gap:12px}
.bt-card[data-kind=title]::before,.bt-card[data-kind=title]::after,
.bt-card[data-kind=skip]::before,.bt-card[data-kind=skip]::after{content:'';width:min(220px,62%);height:1px;background:linear-gradient(90deg,transparent,rgba(240,194,123,.78),transparent)}
.bt-folio-crest{width:34px;height:34px;color:rgba(240,194,123,.88);opacity:.92;animation:bt-enter .5s cubic-bezier(.22,1,.36,1) both}
.bt-folio-crest svg{display:block;width:100%;height:100%}
.bt-eyebrow{font:800 10.5px/1 "PingFang SC",system-ui,sans-serif;letter-spacing:.28em;color:rgba(240,194,123,.86);text-transform:uppercase}
.bt-folio-sub{font:600 11.5px/1.3 "PingFang SC",system-ui,sans-serif;letter-spacing:.14em;color:rgba(243,240,234,.68)}
.bt-card[data-kind=title] .bt-text,
.bt-card[data-kind=skip] .bt-text{font-size:clamp(22px,5.8vw,30px);font-weight:800;letter-spacing:.18em;line-height:1.45;color:#fff8ee}

/* Dual-Stage Opposite Speaker Echo (dimmed presence on opposite side during exchanges) */
.bt-stage-echo{display:flex;align-items:center;gap:8px;margin-bottom:8px;opacity:.52;pointer-events:none;transition:opacity .28s ease;animation:bt-echo-in .32s cubic-bezier(.22,1,.36,1) both}
.bt-stage-echo[data-side=right]{justify-content:flex-end}
.bt-stage-echo[data-side=right] .bt-echo-crest{order:2}
.bt-echo-crest{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font:800 11px/1 "PingFang SC",system-ui,sans-serif;color:#fff;background:hsla(var(--bt-hue,342),60%,46%,.55);border:1px solid hsla(var(--bt-hue,342),80%,76%,.45)}
.bt-echo-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;background:rgba(16,18,34,.62);border:1px solid hsla(var(--bt-hue,342),70%,72%,.34);color:hsla(var(--bt-hue,342),80%,86%,.88);font:700 11.5px/1.2 "PingFang SC",system-ui,sans-serif;letter-spacing:.06em}
.bt-echo-pill small{font-size:10px;opacity:.68;font-weight:600}
@keyframes bt-echo-in{from{opacity:0;transform:translateY(4px)}to{opacity:.52;transform:none}}

/* Semantic Cinema Transition Curtain (eyelid blink, diagonal wipe, camera shutter) */
.bt-curtain{position:absolute;inset:0;pointer-events:none;z-index:16;overflow:hidden;opacity:0}
.bt-curtain[data-kind]{opacity:1}
.bt-curtain i,.bt-curtain b{position:absolute;display:block;pointer-events:none;will-change:transform,opacity}
.bt-curtain .bt-lid-t,.bt-curtain .bt-lid-b{left:0;right:0;height:54%;background:#04050a;opacity:0}
.bt-curtain .bt-lid-t{top:0;transform-origin:50% 0;box-shadow:0 22px 32px #04050a}
.bt-curtain .bt-lid-b{bottom:0;transform-origin:50% 100%;box-shadow:0 -22px 32px #04050a}
.bt-curtain[data-kind=eyelid-open] .bt-lid-t,
.bt-curtain[data-kind=eyelid-open] .bt-lid-b{animation:bt-lid-open 1.2s cubic-bezier(.22,1,.36,1) forwards}
@keyframes bt-lid-open{0%{opacity:1;transform:scaleY(1.06)}25%{opacity:1;transform:scaleY(.62)}46%{opacity:1;transform:scaleY(.76)}100%{opacity:0;transform:scaleY(0)}}
.bt-curtain[data-kind=eyelid-close] .bt-lid-t,
.bt-curtain[data-kind=eyelid-close] .bt-lid-b{animation:bt-lid-close 1.4s cubic-bezier(.4,0,.2,1) forwards}
@keyframes bt-lid-close{0%{opacity:0;transform:scaleY(0)}42%{opacity:1;transform:scaleY(1.08)}70%{opacity:1;transform:scaleY(1.08)}100%{opacity:0;transform:scaleY(0)}}
.bt-curtain .bt-wipe{inset:-10% -25%;background:linear-gradient(104deg,transparent 0%,rgba(8,10,20,.96) 22%,rgba(240,196,130,.28) 49%,rgba(8,10,20,.96) 54%,transparent 82%);opacity:0}
.bt-curtain[data-kind=wipe] .bt-wipe{animation:bt-wipe-sweep .9s cubic-bezier(.24,.88,.32,1) forwards}
@keyframes bt-wipe-sweep{0%{opacity:0;transform:translateX(-105%)}15%{opacity:1}85%{opacity:1}100%{opacity:0;transform:translateX(105%)}}
.bt-curtain .bt-shutter{inset:0;background:radial-gradient(ellipse at center,rgba(255,252,244,.92),rgba(255,244,220,.68) 55%,rgba(12,10,18,.88) 100%);opacity:0}
.bt-curtain[data-kind=shutter] .bt-shutter{animation:bt-shutter-flash .76s cubic-bezier(.16,1,.3,1) forwards}
@keyframes bt-shutter-flash{0%{opacity:0;transform:scale(1.05)}14%{opacity:.9;transform:scale(1)}46%{opacity:.32;transform:scale(1)}100%{opacity:0;transform:scale(.99)}}
.bt-ai-btn{background:linear-gradient(135deg,rgba(240,194,123,.28),rgba(255,155,181,.24)) !important;border-color:rgba(240,194,123,.55) !important;color:#fff4dc !important}
.bt-ai-note{font-size:11px;color:rgba(243,240,234,.58);line-height:1.45;margin:0}

/* Kinetic per-character reveal (pure GPU transform + opacity ONLY) */
.bt-text{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.bt-ch{display:inline-block;opacity:0;white-space:pre-wrap}
.bt-ch.on{opacity:1;animation:bt-ch .22s ease-out both}
@keyframes bt-ch{from{opacity:0;transform:translateY(.2em)}to{opacity:1;transform:none}}
.bt-card[data-tone=shout] .bt-ch.on{animation:bt-ch-slam .24s cubic-bezier(.2,1.45,.4,1) both}
@keyframes bt-ch-slam{from{opacity:0;transform:scale(1.62)}to{opacity:1;transform:none}}
.bt-card[data-tone=bounce] .bt-ch.on{animation:bt-ch-hop .3s cubic-bezier(.28,1.5,.45,1) both}
@keyframes bt-ch-hop{from{opacity:0;transform:translateY(.42em) scale(.86)}to{opacity:1;transform:none}}
.bt-card[data-tone=whisper] .bt-ch.on,
.bt-card[data-tone=slow] .bt-ch.on{animation:bt-ch-soft .48s ease both}
@keyframes bt-ch-soft{from{opacity:0;transform:translateY(-.12em)}to{opacity:1;transform:none}}
.bt-card[data-tone=tremble] .bt-ch.on{animation:bt-ch .2s ease-out both,bt-ch-jit .22s linear 4;animation-delay:0s,calc(var(--bt-ci,0) * -41ms)}
@keyframes bt-ch-jit{0%,100%{transform:none}33%{transform:translate(-.7px,.5px)}66%{transform:translate(.7px,-.4px)}}

/* Bottom Control Bar */
.bt-foot{display:flex;align-items:center;gap:7px;padding:8px 12px max(14px,env(safe-area-inset-bottom,14px));background:linear-gradient(0deg,rgba(5,6,14,.9),transparent);font:700 11.5px/1 "PingFang SC",system-ui,sans-serif;color:rgba(243,240,234,.78);transition:transform .32s cubic-bezier(.22,1,.36,1),opacity .28s ease}
.bt-stage[data-wide] .bt-foot{max-width:740px;width:100%;margin:0 auto;padding:12px 36px 20px}
.bt-foot button{display:inline-flex;align-items:center;gap:3px;min-height:32px;padding:0 10px;border:1px solid rgba(255,255,255,.15);border-radius:999px;background:rgba(16,18,34,.76);color:#f3f0ea;font:700 11.5px/1 "PingFang SC",system-ui,sans-serif;cursor:pointer;white-space:nowrap}
.bt-stage[data-voices] .bt-foot button{min-height:38px;padding:0 9px}
.bt-stage[data-voices] .bt-foot button[aria-pressed=true]{background:#f0c27b;color:#1b1308;border-color:transparent}
.bt-stage[data-compact] .bt-foot{gap:4px;padding-inline:8px}
.bt-stage[data-compact] .bt-foot button{padding:0 7px}
.bt-stage[data-compact] .bt-next-hint,.bt-stage[data-speaking] .bt-next-hint{display:none}
.bt-stage[data-voices] .bt-prog-meta{white-space:nowrap;overflow:hidden}
.bt-foot button:disabled{opacity:.35;cursor:default}
.bt-prog-wrap{flex:1;display:grid;gap:4px;min-width:0}
.bt-prog-meta{display:flex;justify-content:space-between;font-size:10.5px;color:rgba(243,240,234,.66)}
.bt-prog-track{position:relative;height:3px;border-radius:999px;background:rgba(255,255,255,.14);overflow:hidden}
.bt-prog-fill{height:100%;width:100%;background:linear-gradient(90deg,#f0c27b,#ff9bb5);transform-origin:0 50%;transform:scaleX(var(--bt-p,0));transition:transform .28s ease}
.bt-next-hint{color:#f0c27b;opacity:0;transition:opacity .2s ease}
.bt-stage[data-done] .bt-next-hint{opacity:1}

/* Director's Console Bottom Sheet */
.bt-console{position:absolute;inset:0;z-index:22;display:flex;flex-direction:column;justify-content:flex-end;background:rgba(4,5,12,.58)}
.bt-console[hidden]{display:none}
.bt-console-sheet{max-height:80%;overflow:auto;padding:14px 16px max(20px,env(safe-area-inset-bottom,20px));border-radius:22px 22px 0 0;background:#121424;border-top:1px solid rgba(255,255,255,.16);color:#f3f0ea;font-family:"PingFang SC",system-ui,sans-serif;display:grid;gap:14px}
.bt-stage[data-wide] .bt-console-sheet{max-width:680px;width:100%;margin:0 auto}
.bt-console-head{display:flex;align-items:center;justify-content:space-between}
.bt-console-head strong{font-size:15px;letter-spacing:.06em}
.bt-console-head button{padding:6px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.2);background:none;color:#fff;font:700 12px/1 inherit;cursor:pointer}
.bt-sec{display:grid;gap:7px}
.bt-sec > span{font-size:11.5px;font-weight:700;color:rgba(243,240,234,.64)}
.bt-pills{display:flex;flex-wrap:wrap;gap:6px}
.bt-pill{min-height:32px;padding:4px 11px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:rgba(243,240,234,.85);font:700 12px/1.2 inherit;cursor:pointer}
.bt-pill[aria-pressed=true]{background:#f0c27b;color:#1b1308;border-color:transparent}
.bt-cast-chip{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;background:hsla(var(--bt-hue,342),65%,55%,.2);border:1px solid hsla(var(--bt-hue,342),75%,72%,.45);color:hsl(var(--bt-hue,342),86%,84%);font-size:11.5px;font-weight:700}
.bt-cast-chip i{width:6px;height:6px;border-radius:50%;background:hsl(var(--bt-hue,342),86%,74%)}

/* Transcript Log Drawer */
.bt-log{position:absolute;inset:0;z-index:24;display:flex;flex-direction:column;background:rgba(10,11,22,.96);color:#f3f0ea}
.bt-log[hidden]{display:none}
.bt-log header{display:flex;align-items:center;justify-content:space-between;padding:max(38px,calc(env(safe-area-inset-top,0px) + 34px)) 16px 10px;border-bottom:1px solid rgba(255,255,255,.1);font:800 14px/1 "PingFang SC",system-ui,sans-serif;letter-spacing:.12em}
.bt-stage[data-full] .bt-log header{padding-top:max(18px,env(safe-area-inset-top,18px))}
.bt-log header button{padding:6px 13px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:none;color:#fff;font:700 12px/1 "PingFang SC",system-ui,sans-serif;cursor:pointer}
.bt-log ol{flex:1;overflow:auto;margin:0;padding:10px 16px 24px;list-style:none;display:grid;gap:9px;align-content:start;user-select:text;-webkit-user-select:text}
.bt-stage[data-wide] .bt-log ol{max-width:720px;width:100%;margin:0 auto}
.bt-log li{padding:8px 10px;border-radius:10px;background:rgba(255,255,255,.04);font-size:14px;line-height:1.7;cursor:pointer}
.bt-log li:hover{background:rgba(255,255,255,.1)}
.bt-log li b{display:inline-block;margin-right:6px;color:hsl(var(--bt-hue,38),78%,76%);font-family:"PingFang SC",system-ui,sans-serif;font-size:12px}

@media (prefers-reduced-motion:reduce){
  .bt-stage,.bt-bg,.bt-spot,.bt-chyron,.bt-sfx-pill,.bt-ff-pill,.bt-prog-fill,.bt-bars::before,.bt-bars::after,.bt-scenery-svg,[data-bt-active]{transition:none}
  .bt-card,.bt-ch,.bt-lines,.bt-clash,.bt-tint,.bt-flash,.bt-shell,.bt-emote,.bt-crest::before,.bt-stars-a,.bt-stars-b,.bt-cloud-a,.bt-cloud-b,.bt-candle-glow,.bt-lanterns,.bt-sheen::after,.bt-q-sfx,.bt-stage-echo,.bt-folio-crest,.bt-curtain i,.bt-curtain b{animation:none !important}
  .bt-curtain{display:none !important}
  .bt-ch{opacity:1 !important}
}
`;

/** Multi-layer Audio Engine: 350+ shipped sound library + zero-latency Web Audio tactile foley (page/impact/heartbeat). */
function createBookAudio(api, win) {
  let audioCtx = null, rows = null, loading = null, enabled = true, tactile = true, disposed = false;
  let ducked = false;
  let ambName = '', ambNode = null, ambGain = null, pendingAmb = '';
  const buffers = new Map(), sfxCool = new Map();

  async function ensureList() {
    if (rows) return rows;
    if (!loading) {
      loading = Promise.resolve(api.listSounds?.()).then(list => {
        rows = Array.isArray(list) ? list : [];
        return rows;
      }).catch(() => (rows = []));
    }
    return loading;
  }

  function ensureCtx() {
    if (disposed || !enabled) return null;
    const AC = win.AudioContext || win.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) {
      try { audioCtx = new AC(); } catch { return null; }
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume?.().then(() => {
        if (pendingAmb && enabled && !disposed) {
          const want = pendingAmb; pendingAmb = '';
          playAmbience(want);
        }
      }).catch(() => {});
    }
    return audioCtx;
  }

  async function decode(row) {
    if (!row?.id || !api.soundBlob) return null;
    if (buffers.has(row.id)) return buffers.get(row.id);
    const ac = ensureCtx();
    if (!ac) return null;
    const job = Promise.resolve(api.soundBlob(row.id)).then(async blob => {
      if (!blob || disposed) return null;
      return ac.decodeAudioData(await blob.arrayBuffer());
    }).catch(() => null);
    buffers.set(row.id, job);
    while (buffers.size > 16) buffers.delete(buffers.keys().next().value);
    return job;
  }

  function stopAmbience(fade = 0.8) {
    ambName = ''; pendingAmb = '';
    const node = ambNode, gain = ambGain;
    ambNode = null; ambGain = null;
    if (!node || !gain || !audioCtx) return;
    try {
      const t = audioCtx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.linearRampToValueAtTime(0.0001, t + fade);
      win.setTimeout(() => { try { node.stop(); node.disconnect(); gain.disconnect(); } catch {} }, Math.round(fade * 1000) + 80);
    } catch {
      try { node.stop(); } catch {}
    }
  }

  async function playAmbience(name) {
    if (disposed || !enabled) return;
    if (!name || name === '停' || name === 'none') { stopAmbience(1.1); return; }
    if (name === ambName) return;
    const ac = ensureCtx();
    if (!ac) return;
    if (ac.state === 'suspended') { pendingAmb = name; return; }
    const list = await ensureList();
    if (disposed || !enabled) return;
    const matches = list.filter(r => r.type === 'ambience' && r.layer !== 'dot' && r.name === name);
    if (!matches.length) return;
    const pick = matches[Math.floor(Math.random() * matches.length)];
    const buf = await decode(pick);
    if (!buf || disposed || !enabled) return;
    stopAmbience(1.0);
    try {
      const src = ac.createBufferSource(), gain = ac.createGain();
      src.buffer = buf; src.loop = true;
      const t = ac.currentTime;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(ducked ? 0.12 : 0.36, t + 1.5);
      src.connect(gain); gain.connect(ac.destination);
      src.start(0, Math.random() * Math.max(0, buf.duration * 0.4));
      ambName = name; ambNode = src; ambGain = gain;
    } catch { /* ignore */ }
  }

  async function playSfx(name, onPlayed) {
    if (disposed || !enabled || !name) return false;
    const now = Date.now();
    if ((now - (sfxCool.get(name) || 0)) < 1500) return false;
    sfxCool.set(name, now);
    const ac = ensureCtx();
    if (!ac) return false;
    const list = await ensureList();
    if (disposed || !enabled) return false;
    const matches = list.filter(r => r.type === 'sfx' && r.name === name);
    if (!matches.length) return false;
    const pick = matches[Math.floor(Math.random() * matches.length)];
    const buf = await decode(pick);
    if (!buf || disposed || !enabled) return false;
    try {
      const src = ac.createBufferSource(), gain = ac.createGain();
      src.buffer = buf;
      src.playbackRate.value = 0.94 + Math.random() * 0.12;
      gain.gain.value = 0.68;
      src.connect(gain); gain.connect(ac.destination);
      src.onended = () => { try { src.disconnect(); gain.disconnect(); } catch {} };
      src.start();
      onPlayed?.(name);
      return true;
    } catch { return false; }
  }

  function synth(kind) {
    if (disposed || !enabled || !tactile) return;
    const ac = ensureCtx();
    if (!ac || ac.state !== 'running') return;
    try {
      const t = ac.currentTime;
      if (kind === 'page') {
        const osc = ac.createOscillator(), g = ac.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(420, t);
        osc.frequency.exponentialRampToValueAtTime(180, t + 0.032);
        g.gain.setValueAtTime(0.028, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);
        osc.connect(g); g.connect(ac.destination);
        osc.start(t); osc.stop(t + 0.04);
      } else if (kind === 'impact') {
        const osc = ac.createOscillator(), g = ac.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(135, t);
        osc.frequency.exponentialRampToValueAtTime(34, t + 0.24);
        g.gain.setValueAtTime(0.28, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
        osc.connect(g); g.connect(ac.destination);
        osc.start(t); osc.stop(t + 0.3);
      } else if (kind === 'heartbeat') {
        for (const offset of [0, 0.24]) {
          const osc = ac.createOscillator(), g = ac.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(76, t + offset);
          osc.frequency.exponentialRampToValueAtTime(36, t + offset + 0.14);
          g.gain.setValueAtTime(0.22, t + offset);
          g.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.16);
          osc.connect(g); g.connect(ac.destination);
          osc.start(t + offset); osc.stop(t + offset + 0.18);
        }
      }
    } catch { /* ignore */ }
  }

  return {
    get enabled() { return enabled; },
    get tactile() { return tactile; },
    duck(on) {
      if (ducked === on) return;
      ducked = on;
      if (!ambGain || !audioCtx) return;
      const gain = ambGain.gain, now = audioCtx.currentTime;
      if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(now);
      else {
        const value = gain.value;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(value, now);
      }
      gain.linearRampToValueAtTime(on ? 0.12 : 0.36, now + (on ? 0.12 : 0.38));
    },
    get ambience() { return ambName; },
    unlock: () => ensureCtx(),
    setEnabled(on) { enabled = !!on; if (!enabled) stopAmbience(0.35); else ensureCtx(); },
    setTactile(on) { tactile = !!on; },
    suspend() { try { audioCtx?.suspend?.(); } catch {} },
    resume() { if (enabled && !disposed) try { audioCtx?.resume?.(); } catch {} },
    playAmbience,
    cue(sound, {ambienceOverride = 'auto', onSfx} = {}) {
      if (!enabled) return;
      if (ambienceOverride === 'auto' && sound?.ambience) playAmbience(sound.ambience);
      if (sound?.sfx) playSfx(sound.sfx, onSfx);
    },
    synth,
    dispose() {
      disposed = true;
      stopAmbience(0.1);
      try { audioCtx?.close?.(); } catch {}
      audioCtx = null;
      buffers.clear();
    },
  };
}

function pieces(text) {
  const out = [];
  for (const ch of String(text || '')) {
    const prev = out[out.length - 1];
    if (ch === '\n' || ch === ' ' || ch === '\u3000') { out.push(ch); continue; }
    const glue = prev && !/^[\n \u3000]$/.test(prev) && (/[，。！？、；：」』）)”’》〉】\]…—,.!?;:~～]/.test(ch) || /[「『（(“‘《〈【\[]$/.test(prev) || (/[A-Za-z0-9'’]/.test(ch) && /[A-Za-z0-9'’]$/.test(prev)));
    if (glue) out[out.length - 1] = prev + ch; else out.push(ch);
  }
  return out;
}

export function openBookTheater({
  win, doc, host, api, bookId = '', bookTitle = '', chapterIndex = 0, chapterCount = 1,
  initialChapter, startPara = 0, loadChapter, isFull = () => false, onToggleFull = null,
  onProgress = () => {}, onExit = () => {}, voice = null, voiceOn = false,
}) {
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }

  const lite = !!win.matchMedia?.('(pointer: coarse)').matches || (win.navigator?.hardwareConcurrency || 8) <= 4;
  const reduced = !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const raf = fn => win.requestAnimationFrame ? win.requestAnimationFrame(fn) : win.setTimeout(() => fn(Date.now()), 16);
  const caf = id => { if (!id) return; if (win.cancelAnimationFrame) win.cancelAnimationFrame(id); else win.clearTimeout(id); };
  const nowMs = () => win.performance?.now ? win.performance.now() : Date.now();

  const root = doc.createElement('section');
  root.className = 'bt-stage';
  if (voice) root.setAttribute('data-voices', '');
  if (lite) root.setAttribute('data-lite', '');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', `${bookTitle} · 文字剧场`);
  root.tabIndex = -1;
  root.innerHTML = `<div class="bt-bg"></div>${SCENERY_SVG}<div class="bt-spot"></div><div class="bt-rays"></div><div class="bt-lines"></div><div class="bt-clash"></div><div class="bt-tint"></div><div class="bt-flash"></div><div class="bt-curtain" aria-hidden="true"><i class="bt-lid-t"></i><i class="bt-lid-b"></i><b class="bt-wipe"></b><b class="bt-shutter"></b></div><div class="bt-bars"></div><div class="bt-edge-back"></div><div class="bt-edge-next"></div>
    <div class="bt-chyron"><span></span></div>
    <div class="bt-sfx-pill"></div>
    <div class="bt-ff-pill" aria-hidden="true">快进中</div>
    <button type="button" class="bt-zen-exit" data-bt="zen-exit" aria-label="显示控制栏">${icon('eye')}<span>显示栏位</span></button>
    <div class="bt-zen-prog"><i></i></div>
    <div class="bt-shell">
      <header class="bt-top">
        <button type="button" data-bt="close" aria-label="退出文字剧场">${icon('back')}<span>退出</span></button>
        <button type="button" class="bt-meta" data-bt="console" aria-label="打开导演台"><strong data-bt-title></strong><small data-bt-env>文字剧场</small></button>
        <button type="button" data-bt="sound" aria-pressed="true" aria-label="音效开关">${icon('volume')}</button>
        <button type="button" data-bt="console" aria-label="导演台">${icon('sliders')}</button>
        <button type="button" data-bt="log" aria-label="演出记录">${icon('book')}</button>
        <button type="button" data-bt="full" aria-pressed="${Boolean(isFull())}" aria-label="沉浸全屏">${icon('expand')}</button>
      </header>
      <div class="bt-viewport" data-bt-tap>
        <div class="bt-history" data-bt-history></div>
        <div data-bt-active></div>
      </div>
      <footer class="bt-foot">
        <button type="button" data-bt="prev" aria-label="上一句">‹ 上一句</button>
        <div class="bt-prog-wrap">
          <div class="bt-prog-meta"><span data-bt-count>1 / 1</span><span class="bt-next-hint">轻点继续 ▾</span></div>
          <div class="bt-prog-track"><div class="bt-prog-fill"></div></div>
        </div>
        <button type="button" data-bt="encore" aria-label="重演本句">重演</button>
        <button type="button" data-bt="auto" aria-pressed="false" aria-label="自动演读">自动</button>
        ${voice ? '<button type="button" data-bt="voice" aria-pressed="false" aria-label="配音">配音</button>' : ''}
      </footer>
    </div>
    <div class="bt-console" hidden><div class="bt-console-sheet" data-bt-console-body></div></div>
    <div class="bt-log" hidden><header><span>演 出 记 录</span><button type="button" data-bt="log-close">返回</button></header><ol></ol></div>`;
  host.append(root);

  const $ = s => root.querySelector(s);
  const scenerySvg = $('.bt-scenery-svg'), activeEl = $('[data-bt-active]'), histEl = $('[data-bt-history]');
  const titleEl = $('[data-bt-title]'), envEl = $('[data-bt-env]'), countEl = $('[data-bt-count]');
  const progEl = $('.bt-prog-fill'), zenProgEl = $('.bt-zen-prog i'), logEl = $('.bt-log'), chyronEl = $('.bt-chyron');
  const sfxPillEl = $('.bt-sfx-pill'), consoleEl = $('.bt-console'), consoleBody = $('[data-bt-console-body]');
  const prevBtn = $('[data-bt=prev]'), fullBtn = $('[data-bt=full]'), edgeBack = $('.bt-edge-back'), edgeNext = $('.bt-edge-next'), spotEl = $('.bt-spot'), clashEl = $('.bt-clash'), curtainEl = $('.bt-curtain');

  const fx = reduced ? null : createFx({doc, host: root, after: scenerySvg, lite});
  const audio = createBookAudio(api, win);
  audio.unlock();

  let zen = false, wasFull = Boolean(isFull());
  function setZen(on) {
    zen = !!on;
    root.toggleAttribute('data-zen', zen);
    if (fullBtn && !onToggleFull) fullBtn.setAttribute('aria-pressed', String(zen));
  }

  function syncLayout() {
    const onFull = Boolean(isFull());
    if (wasFull && !onFull && zen) setZen(false);
    wasFull = onFull;
    root.toggleAttribute('data-full', onFull);
    if (fullBtn) fullBtn.setAttribute('aria-pressed', String(onToggleFull ? onFull : zen));
    const w = root.clientWidth || host.clientWidth || 0;
    root.toggleAttribute('data-compact', Boolean(voice && w < 380));
    root.toggleAttribute('data-wide', w >= 660);
    fx?.resize();
  }
  const resizeObs = win.ResizeObserver ? new win.ResizeObserver(syncLayout) : null;
  resizeObs?.observe(root);
  const onFsChange = () => syncLayout();
  doc.addEventListener('fullscreenchange', onFsChange);
  syncLayout();

  let curChapter = chapterIndex, curTitle = initialChapter?.title || bookTitle, curParas = initialChapter?.paras || [], totalParas = Math.max(1, curParas.length);
  const castStoreKey = 'stiphonie.bt.cast.' + String(bookId || bookTitle || 'default').slice(0, 64);
  const bookCast = new Set(), customAliases = new Map(), hiddenNames = new Set();
  const chapterOverrides = new Map(); // chapterIndex -> Object({[quoteKey]: speaker})
  const aiRefinedChapters = new Set();
  try {
    const saved = JSON.parse(win.localStorage?.getItem(castStoreKey) || 'null');
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved.aliases || {})) if (k && v) customAliases.set(k, v);
      for (const n of saved.hidden || []) if (n) hiddenNames.add(n);
      for (const [ch, map] of Object.entries(saved.overrides || {})) {
        if (map && typeof map === 'object') chapterOverrides.set(Number(ch), {...map});
      }
      for (const ch of saved.ai || []) aiRefinedChapters.add(Number(ch));
    }
  } catch { /* storage unavailable */ }
  function persistCastPrefs() {
    try {
      const ovObj = {};
      for (const [ch, map] of [...chapterOverrides.entries()].slice(-16)) ovObj[String(ch)] = map;
      win.localStorage?.setItem(castStoreKey, JSON.stringify({
        aliases: Object.fromEntries(customAliases),
        hidden: [...hiddenNames],
        overrides: ovObj,
        ai: [...aiRefinedChapters].slice(-24),
      }));
    } catch { /* ignore quota */ }
  }
  const buildChapterBeats = (paras, title, fromPara = 0, chIdx = curChapter) => {
    const out = parseBookBeats(paras || [], {
      chapterTitle: title, startPara: fromPara, bookCast,
      aliasMap: customAliases, hiddenNames,
      speakerOverrides: chapterOverrides.get(chIdx) || null,
    });
    for (const n of out.cast || []) bookCast.add(n);
    return out.length ? out : [{kind: 'narrate', text: '本章暂无可演出的文字内容。', speaker: '', stageDir: '', side: 'center', hue: 38, feel: '', tone: '', mark: '', burst: '', bars: false, fx: {}, sound: {}, paraIndex: 0}];
  };
  const opening = scanOpeningMood(curParas.slice(Math.max(0, startPara)), curTitle);
  let beats = buildChapterBeats(curParas, curTitle, startPara, curChapter);

  let index = 0, typed = true, typingRaf = 0, spans = [], auto = false, autoTimer = 0, speedIdx = 2, fxEnabled = !reduced;
  let backdropPref = 'auto', weatherPref = 'auto', ambiencePref = 'auto', editingCast = '', aiBusy = false, aiStatus = '';
  let curGrade = opening.grade, curWeather = opening.weather, curAmbience = opening.ambience;
  let closed = false, loadingNext = false, lastSpokenName = '', lastSpokenIntense = false;
  let stageSides = {left: null, right: null}, narrSinceDialogue = 0, lastCurtainAt = 0;
  let chyronTimer = 0, sfxPillTimer = 0, flashTimer = 0, tintTimer = 0, linesTimer = 0, clashTimer = 0, shakeTimer = 0, edgeTimer = 0, curtainTimer = 0, ffHoldTimer = 0, ffStepTimer = 0;

  function playCurtain(kind) {
    if (!kind || !fxEnabled || reduced || !curtainEl) return;
    const now = Date.now();
    if (now - lastCurtainAt < 900) return;
    lastCurtainAt = now;
    delete curtainEl.dataset.kind;
    void curtainEl.offsetWidth;
    curtainEl.dataset.kind = kind;
    win.clearTimeout(curtainTimer);
    const ms = kind === 'eyelid-close' ? 1450 : kind === 'eyelid-open' ? 1250 : kind === 'wipe' ? 940 : 800;
    curtainTimer = win.setTimeout(() => { delete curtainEl.dataset.kind; }, ms);
  }

  function applyStageOverrides() {
    const g = backdropPref === 'auto' ? (curGrade || 'night') : backdropPref;
    root.dataset.grade = g;
    const w = !fxEnabled ? '' : (weatherPref === 'auto' ? curWeather : weatherPref === 'none' ? '' : weatherPref);
    fx?.weather(w);
    if (ambiencePref !== 'auto') {
      const a = ambiencePref === 'none' ? '' : ambiencePref;
      curAmbience = a;
      audio.playAmbience(a || '停');
    }
    envLabel();
  }

  function envLabel() {
    const g = backdropPref === 'auto' ? curGrade : backdropPref;
    const w = weatherPref === 'auto' ? curWeather : (weatherPref === 'none' ? '' : weatherPref);
    const a = ambiencePref === 'auto' ? curAmbience : (ambiencePref === 'none' ? '' : ambiencePref);
    const bits = [];
    if (g && GRADE_LABEL[g]) bits.push(GRADE_LABEL[g]);
    if (fxEnabled && w) bits.push(w.split('+').map(k => WEATHER_LABEL[k] || k).join('·'));
    if (a && audio.enabled) bits.push(`≋ ${a}`);
    envEl.textContent = bits.length ? bits.join(' · ') : '导演台 · 点击调节氛围';
  }

  function showChyron(place) {
    if (!place) return;
    chyronEl.firstElementChild.textContent = place;
    chyronEl.setAttribute('data-on', '');
    win.clearTimeout(chyronTimer);
    chyronTimer = win.setTimeout(() => chyronEl.removeAttribute('data-on'), 3000);
  }

  function showSfxPill(name) {
    if (!name) return;
    sfxPillEl.textContent = `♪ ${name}`;
    sfxPillEl.setAttribute('data-on', '');
    win.clearTimeout(sfxPillTimer);
    sfxPillTimer = win.setTimeout(() => sfxPillEl.removeAttribute('data-on'), 2100);
  }

  function pulse(el, attr, val, ms, timerSetter) {
    el.removeAttribute(attr);
    void el.offsetWidth;
    el.setAttribute(attr, val);
    timerSetter(win.setTimeout(() => el.removeAttribute(attr), ms));
  }

  let speaking = false, speechToken = 0, voiceFails = 0, paused = false;
  let voiced = false;
  const voiceBtn = $('[data-bt=voice]');
  const canSpeak = b => b && b.kind !== 'skip' && b.kind !== 'sfx' && /[\p{L}\p{N}]/u.test(b.text);
  function segment(b) {
    const dialogue = b.kind === 'dialogue' || b.kind === 'thought';
    return {text: b.text, kind: dialogue ? 'dialogue' : 'narration',
      speaker: dialogue ? b.speaker : '', emotion: b.feel || 'calm', paraIndex: b.paraIndex};
  }

  function voicePending(on) {
    if (!voiceBtn) return;
    voiceBtn.textContent = on ? '准备中' : '配音';
    voiceBtn.setAttribute('aria-busy', String(on));
    voiceBtn.disabled = on;
  }

  function stopSpeech() {
    speechToken++;
    if (voiceBtn?.disabled) voicePending(false);
    if (!speaking) return;
    speaking = false;
    root.removeAttribute('data-speaking');
    voice.stop();
    countEl.textContent = (index + 1) + ' / ' + beats.length;
    audio.duck(false);
    if (!typed) finishTyping();
  }

  function markVoice(on) {
    voiced = on;
    voiceBtn?.setAttribute('aria-pressed', String(on));
  }

  async function setVoice(on, autoStart = true) {
    if (!voice || closed) return;
    stopSpeech();
    if (!on) { markVoice(false); planAuto(); return; }
    const token = speechToken;
    setAuto(false);
    markVoice(false);
    voice.unlock(root);
    voicePending(true);
    try {
      await voice.detect();
      if (closed || token !== speechToken || !await voice.confirmPaid({dual: true})) return;
      if (closed || token !== speechToken) return;
      markVoice(true);
      voiceFails = 0;
      setAuto(autoStart);
      renderBeat(index);
    } catch (err) {
      if (!closed && token === speechToken) voice.notify(err.message || '配音准备失败', {error: true});
    } finally {
      if (token === speechToken) voicePending(false);
    }
  }

  async function editVoice() {
    const token = speechToken;
    await voice.detect();
    if (closed || token !== speechToken || consoleEl.hidden) return;
    voice.openSettings({
      cast: castInChapter().map(([name]) => name), showDualToggle: false, showAutoNext: false,
      onApply() {
        if (closed) return;
        consoleEl.hidden = true;
        if (voiced) setVoice(true, false);
      },
    });
  }

  async function speakBeat(b, when, total) {
    const token = ++speechToken;
    const isCurrent = () => !closed && voiced && token === speechToken;
    const seg = segment(b);
    speaking = true;
    root.setAttribute('data-speaking', '');
    const waiting = win.setTimeout(() => {
      if (isCurrent()) countEl.textContent = '准备配音…';
    }, 400);
    const ready = () => {
      win.clearTimeout(waiting);
      if (isCurrent()) countEl.textContent = (index + 1) + ' / ' + beats.length;
    };
    win.clearTimeout(autoTimer);
    try {
      const res = await voice.fetch(seg, {dual: true});
      if (!isCurrent()) return;
      const ok = await voice.play(res, seg, {isCurrent, onStart(duration) {
        if (!isCurrent()) return;
        ready();
        audio.duck(true);
        if (!typed) startTyping(when, duration && total ? duration * 0.92 / total : 1);
        for (let i = index + 1; i < beats.length; i++) {
          if (!canSpeak(beats[i])) continue;
          voice.fetch(segment(beats[i]), {dual: true}).catch(() => {});
          break;
        }
      }});
      if (!isCurrent()) return;
      ready();
      if (!ok) throw Error('播放中断');
      voiceFails = 0;
    } catch (err) {
      ready();
      if (!isCurrent()) return;
      speaking = false;
      root.removeAttribute('data-speaking');
      audio.duck(false);
      if (++voiceFails >= 2) {
        markVoice(false);
        voice.notify('配音连续失败，已关闭配音。' + (err.message || '请检查语音设置'), {error: true});
      }
      if (typed) planAuto();
      else if (!typingRaf) startTyping(when);
      return;
    }
    if (!typed) finishTyping();
    speaking = false;
    root.removeAttribute('data-speaking');
    audio.duck(false);
    if (auto) next();
  }

  function startTyping(when, scale = 1) {
    const startAt = nowMs();
    let shown = 0;
    const tick = now => {
      if (closed) return;
      const gone = (now - startAt) / 1000;
      while (shown < spans.length && when[shown] * scale <= gone) spans[shown++].classList.add('on');
      if (shown < spans.length) typingRaf = raf(tick);
      else finishTyping();
    };
    typingRaf = raf(tick);
  }

  function finishTyping() {
    caf(typingRaf); typingRaf = 0;
    typed = true;
    for (let i = 0; i < spans.length; i++) spans[i].classList.add('on');
    root.setAttribute('data-done', '');
    planAuto();
  }

  function planAuto() {
    win.clearTimeout(autoTimer);
    if (!auto || !typed || closed || speaking || (paused && !voiced)) return;
    const len = (beats[index]?.text || '').length;
    const waitMs = Math.max(1200, Math.min(4800, 950 + len * 45));
    autoTimer = win.setTimeout(() => { if (auto && typed && !closed) next(); }, waitMs);
  }

  function currentFraction() {
    const b = beats[index];
    if (!b) return 0;
    return Math.max(0, Math.min(1, b.paraIndex / Math.max(1, totalParas - 1)));
  }

  function castInChapter() {
    const seen = new Map();
    for (let i = 0; i < beats.length; i++) {
      const b = beats[i];
      if (b.speaker && !seen.has(b.speaker)) seen.set(b.speaker, b.hue);
    }
    return [...seen.entries()];
  }

  function rebuildWithCastEdits() {
    persistCastPrefs();
    const curBeat = beats[index];
    const curParaIdx = curBeat?.paraIndex ?? 0;
    const curText = curBeat?.text || '';
    const curKind = curBeat?.kind || '';
    beats = buildChapterBeats(curParas, curTitle, curChapter === chapterIndex ? startPara : 0, curChapter);
    let nextIdx = beats.findIndex(b => b.paraIndex === curParaIdx && b.text === curText);
    if (nextIdx < 0) nextIdx = beats.findIndex(b => b.paraIndex >= curParaIdx && (curKind === 'title' || b.kind !== 'title'));
    renderBeat(nextIdx >= 0 ? nextIdx : Math.min(index, beats.length - 1), {quiet: true});
    renderConsole();
  }

  async function refineChapterCastWithAi() {
    if (aiBusy || !api?.theaterRefineCast) return;
    const {slots, cast} = extractChapterDialogueSlots(curParas, {chapterTitle: curTitle, bookCast, aliasMap: customAliases, hiddenNames});
    if (!slots.length) { aiStatus = '本章没有需要校对的人物对白'; renderConsole(); return; }
    aiBusy = true;
    aiStatus = `正在用文字模型精校本章 ${slots.length} 句对白……`;
    renderConsole();
    try {
      const prompt = theaterCastPrompt({title: curTitle, slots, cast});
      const reply = await api.theaterRefineCast(prompt);
      if (closed) return;
      const parsed = parseTheaterCastReply(reply, slots);
      if (!parsed.resolved && !Object.keys(parsed.aliases).length) {
        aiStatus = '模型返回里没有可读的台词校对结果，请重试';
        aiBusy = false;
        renderConsole();
        return;
      }
      for (const [from, to] of Object.entries(parsed.aliases)) customAliases.set(from, to);
      const merged = {...(chapterOverrides.get(curChapter) || {}), ...parsed.overrides};
      chapterOverrides.set(curChapter, merged);
      aiRefinedChapters.add(curChapter);
      aiBusy = false;
      aiStatus = `已完成精校：标定 ${parsed.resolved} 句对白${Object.keys(parsed.aliases).length ? `、合并 ${Object.keys(parsed.aliases).length} 组别名` : ''}（已本地缓存）`;
      rebuildWithCastEdits();
    } catch (error) {
      if (closed) return;
      aiBusy = false;
      aiStatus = '精校失败：' + (error?.message || '请检查文字模型连接');
      renderConsole();
    }
  }

  function renderConsole() {
    const cast = castInChapter();
    if (editingCast && !cast.some(([n]) => n === editingCast)) editingCast = '';
    const others = editingCast ? cast.filter(([n]) => n !== editingCast) : [];
    const castEditor = editingCast
      ? `<div class="bt-cast-editor"><small>调整「${esc(editingCast)}」的识别归属（整本书生效并自动记住）：</small><div class="bt-pills">${others.slice(0, 8).map(([n]) => `<button type="button" class="bt-pill" data-bt-merge="${esc(n)}">归入「${esc(n)}」</button>`).join('')}<button type="button" class="bt-pill" data-bt="cast-hide">隐藏此名牌</button></div></div>`
      : '';
    const curBeat = beats[index];
    const lineChoices = [...new Set([...cast.map(([n]) => n), ...(beats.cast || []), ...bookCast])].filter(n => n && !hiddenNames.has(n));
    const lineFixHtml = curBeat?.kind === 'dialogue' && curBeat.quoteKey
      ? `<div class="bt-cast-editor"><small>当前对白说话人：${curBeat.speaker ? `「${esc(curBeat.speaker)}」` : '未标名'}（点选即改并自动记住）</small><div class="bt-pills">${lineChoices.slice(0, 12).map(n => `<button type="button" class="bt-pill" data-bt-line-speaker="${esc(n)}" aria-pressed="${curBeat.speaker === n}">${esc(n)}</button>`).join('')}<button type="button" class="bt-pill" data-bt-line-speaker="__none__" aria-pressed="${!curBeat.speaker}">无名牌</button></div></div>`
      : '';
    const hasAi = typeof api?.theaterRefineCast === 'function';
    const aiDone = aiRefinedChapters.has(curChapter);
    const hasCustom = customAliases.size > 0 || hiddenNames.size > 0 || chapterOverrides.has(curChapter);
    consoleBody.innerHTML = `<div class="bt-console-head"><strong>文字剧场 · 导演台</strong><button type="button" data-bt="console-close">完成</button></div>
      ${voice ? '<div class="bt-sec"><span>配音声线</span><div class="bt-pills"><button type="button" class="bt-pill" data-bt="voice-settings">旁白、角色与语速</button></div></div>' : ''}
      <div class="bt-sec"><span>画面氛围（12 景别）</span><div class="bt-pills">${BACKDROPS.map(([k, l]) => `<button type="button" class="bt-pill" data-bt-bg="${k}" aria-pressed="${backdropPref === k}">${l}</button>`).join('')}</div></div>
      <div class="bt-sec"><span>天气粒子</span><div class="bt-pills">${WEATHERS.map(([k, l]) => `<button type="button" class="bt-pill" data-bt-weather="${k}" aria-pressed="${weatherPref === k}">${l}</button>`).join('')}</div></div>
      <div class="bt-sec"><span>环境底音（内置 350+ 音效库）</span><div class="bt-pills">${AMBIENCES.map(([k, l]) => `<button type="button" class="bt-pill" data-bt-amb="${k}" aria-pressed="${ambiencePref === k}">${l}</button>`).join('')}</div></div>
      <div class="bt-sec"><span>文字节奏与特效</span><div class="bt-pills">${SPEEDS.map((s, i) => `<button type="button" class="bt-pill" data-bt-speed="${i}" aria-pressed="${speedIdx === i}">${s.label}</button>`).join('')}<button type="button" class="bt-pill" data-bt="toggle-fx" aria-pressed="${fxEnabled}">视觉特效</button><button type="button" class="bt-pill" data-bt="toggle-tactile" aria-pressed="${audio.tactile}">翻页与冲击音</button><button type="button" class="bt-pill" data-bt="toggle-zen" aria-pressed="${zen}">隐藏上下栏（沉浸）</button></div></div>
      <div class="bt-sec"><span>本章人物词表（${cast.length} 位 · 点名牌可合名或隐藏）</span>
        <div class="bt-pills">${hasAi ? `<button type="button" class="bt-pill bt-ai-btn" data-bt="ai-cast" ${aiBusy ? 'disabled' : ''}>${aiBusy ? '精校中…' : aiDone ? '已 AI 精校 · 重校本章' : 'AI 精校本章人物'}</button>` : ''}${cast.map(([name, hue]) => `<button type="button" class="bt-cast-chip" data-bt-cast="${esc(name)}" aria-pressed="${editingCast === name}" style="--bt-hue:${hue}"><i></i>${esc(name)}</button>`).join('')}${hasCustom ? `<button type="button" class="bt-pill" data-bt="cast-reset">恢复默认词表</button>` : ''}</div>
        ${aiStatus ? `<p class="bt-ai-note">${esc(aiStatus)}</p>` : hasAi ? '<p class="bt-ai-note">默认零消耗本地识别；复杂多角色章节可点一次「AI 精校本章人物」，结果按章本地缓存不重复花额度。</p>' : ''}
        ${castEditor}${lineFixHtml}
      </div>`;
  }

  function renderBeat(i, {quiet = false, fromBack = false} = {}) {
    if (closed || !beats.length) return;
    stopSpeech();
    index = Math.max(0, Math.min(beats.length - 1, i));
    const b = beats[index];
    titleEl.textContent = curTitle || bookTitle;
    countEl.textContent = `${index + 1} / ${beats.length}`;
    const progVal = ((index + 1) / Math.max(1, beats.length)).toFixed(3);
    progEl.style.setProperty('--bt-p', progVal);
    if (zenProgEl) zenProgEl.style.setProperty('--bt-p', progVal);
    if (prevBtn) prevBtn.disabled = index <= 0;

    if (fromBack) pulse(edgeBack, 'data-on', '', 340, t => { win.clearTimeout(edgeTimer); edgeTimer = t; });

    // Recent 2 beats above for continuous reading flow
    const prevList = beats.slice(Math.max(0, index - 2), index).filter(x => x.kind !== 'title' && x.kind !== 'skip');
    histEl.innerHTML = prevList.map(p => `<div class="bt-prev" style="--bt-hue:${p.hue}">${p.speaker ? `<b>${esc(p.speaker)}</b>` : ''}${esc(p.text)}</div>`).join('');

    // Apply scene atmosphere, speaker spotlight & weather
    const bf = b.fx || {};
    if (bf.grade) curGrade = bf.grade;
    root.dataset.grade = backdropPref === 'auto' ? (curGrade || 'night') : backdropPref;
    root.toggleAttribute('data-memory', fxEnabled && !!bf.memory);
    root.toggleAttribute('data-bars', fxEnabled && !!b.bars);
    if (spotEl) {
      const hasSp = fxEnabled && b.kind === 'dialogue' && !!b.speaker;
      root.toggleAttribute('data-spot', hasSp);
      if (hasSp) {
        spotEl.style.setProperty('--bt-hue', String(b.hue));
        spotEl.style.setProperty('--bt-spot-x', b.side === 'right' ? '76%' : '24%');
      }
    }
    const intenseNow = b.feel === 'angry' || b.tone === 'shout';
    if (!quiet && fxEnabled && clashEl && b.kind === 'dialogue' && b.speaker && lastSpokenName && b.speaker !== lastSpokenName && intenseNow && lastSpokenIntense) {
      pulse(clashEl, 'data-on', '', 720, t => { win.clearTimeout(clashTimer); clashTimer = t; });
    }
    if (b.kind === 'dialogue' && b.speaker) { lastSpokenName = b.speaker; lastSpokenIntense = intenseNow; }
    if (bf.rays && fxEnabled) root.setAttribute('data-rays', '');
    else if (b.kind === 'title' || b.kind === 'skip') root.removeAttribute('data-rays');
    if (bf.weather) curWeather = bf.weather === 'clear' ? '' : bf.weather;
    if (fxEnabled) fx?.weather(weatherPref === 'auto' ? curWeather : weatherPref === 'none' ? '' : weatherPref);

    if (!quiet && fxEnabled) {
      if (b.kind === 'narrate' || b.kind === 'skip' || b.kind === 'thought') {
        const curtain = transitionOf(b.text, bf);
        if (curtain) playCurtain(curtain);
      }
      if (bf.flash === 'lightning') {
        fx?.lightning?.();
        const fl = $('.bt-flash'); fl.dataset.kind = '';
        pulse(fl, 'data-on', '', 640, t => { win.clearTimeout(flashTimer); flashTimer = t; });
        pulse(root, 'data-shake', '', 380, t => { win.clearTimeout(shakeTimer); shakeTimer = t; });
      } else if (bf.flash === 'boom') {
        const fl = $('.bt-flash'); fl.dataset.kind = 'boom';
        pulse(fl, 'data-on', '', 680, t => { win.clearTimeout(flashTimer); flashTimer = t; });
        pulse(root, 'data-shake', '', 400, t => { win.clearTimeout(shakeTimer); shakeTimer = t; });
      } else if (bf.blackout) {
        const fl = $('.bt-flash'); fl.dataset.kind = 'black';
        pulse(fl, 'data-on', '', 1800, t => { win.clearTimeout(flashTimer); flashTimer = t; });
      }
      if (bf.impact || b.kind === 'impact' || b.kind === 'sfx' || b.tone === 'shout') {
        pulse($('.bt-lines'), 'data-on', '', 700, t => { win.clearTimeout(linesTimer); linesTimer = t; });
        if (bf.impact || b.kind === 'impact' || b.kind === 'sfx') {
          pulse(root, 'data-shake', '', 380, t => { win.clearTimeout(shakeTimer); shakeTimer = t; });
          audio.synth('impact');
        }
      }
      if (bf.pulse) {
        const tn = $('.bt-tint'); tn.dataset.tint = 'beat';
        pulse(tn, 'data-on', '', 1400, t => { win.clearTimeout(tintTimer); tintTimer = t; });
        audio.synth('heartbeat');
      } else if (b.inlineSfx?.style === 'cry' || b.feel === 'angry' || b.feel === 'shy' || b.feel === 'sad') {
        const tn = $('.bt-tint'); tn.dataset.tint = (b.inlineSfx?.style === 'cry' || b.feel === 'angry') ? 'red' : b.feel === 'shy' ? 'pink' : 'blue';
        pulse(tn, 'data-on', '', 1400, t => { win.clearTimeout(tintTimer); tintTimer = t; });
      }
      if (b.burst && fx) {
        const r = root.getBoundingClientRect();
        const bx = b.side === 'right' ? (r.width || 390) * 0.72 : (r.width || 390) * 0.28;
        const by = (r.height || 700) * 0.44;
        fx.burst(b.burst, bx, by);
      }
      if (bf.place) showChyron(bf.place);
    }

    // Trigger shipped sound library ambience & foley SFX + subtle page tactile sound
    if (!quiet) {
      if (b.sound?.ambience && ambiencePref === 'auto') curAmbience = b.sound.ambience === '停' ? '' : b.sound.ambience;
      audio.cue(b.sound, {ambienceOverride: ambiencePref, onSfx: showSfxPill});
      if (index > 0 && b.kind !== 'impact' && b.kind !== 'sfx' && !bf.pulse) audio.synth('page');
    }
    envLabel();

    // Update dual-stage opposite speaker presence (clears on scene cuts or long narration)
    let echoHtml = '';
    if (b.kind === 'title' || b.kind === 'skip' || bf.place) {
      stageSides = {left: null, right: null};
      narrSinceDialogue = 0;
    } else if (b.kind === 'dialogue' && b.speaker) {
      narrSinceDialogue = 0;
      const mySide = b.side === 'right' ? 'right' : 'left';
      const oppSide = mySide === 'left' ? 'right' : 'left';
      if (stageSides[oppSide]?.name === b.speaker) stageSides[oppSide] = null;
      stageSides[mySide] = {name: b.speaker, hue: b.hue};
      const opp = stageSides[oppSide];
      if (opp && opp.name !== b.speaker) {
        const oppInit = [...opp.name][0] || '·';
        echoHtml = `<div class="bt-stage-echo" data-side="${oppSide}" style="--bt-hue:${opp.hue}" aria-hidden="true"><span class="bt-echo-crest">${esc(oppInit)}</span><span class="bt-echo-pill">${esc(opp.name)}<small>对戏中</small></span></div>`;
      }
    } else {
      narrSinceDialogue++;
      if (narrSinceDialogue >= 3) stageSides = {left: null, right: null};
    }

    // Render active storyboard card
    const folioCrest = (b.kind === 'title' || b.kind === 'skip')
      ? `<span class="bt-folio-crest" aria-hidden="true"><svg viewBox="0 0 36 36" fill="none"><path d="M18 3 22 14 33 18 22 22 18 33 14 22 3 18 14 14Z" stroke="currentColor" stroke-width="1.3" fill="rgba(240,194,123,.12)"/><circle cx="18" cy="18" r="2.6" fill="currentColor"/></svg></span>`
      : '';
    const eyebrow = b.kind === 'title' ? `${folioCrest}<span class="bt-eyebrow">CHAPTER · 幕启</span>` : b.kind === 'skip' ? `${folioCrest}<span class="bt-eyebrow">INTERLUDE · 幕间</span>` : '';
    const folioSub = (b.kind === 'title' || b.kind === 'skip')
      ? (() => {
        const meta = [bf.place, GRADE_LABEL[curGrade], WEATHER_LABEL[curWeather?.split?.('+')[0]]].filter(Boolean).slice(0, 2).join(' · ');
        return meta ? `<span class="bt-folio-sub">${esc(meta)}</span>` : '';
      })()
      : '';
    let headHtml = '';
    if (b.kind === 'dialogue') {
      const sheen = fxEnabled ? '<div class="bt-sheen" aria-hidden="true"></div>' : '';
      if (b.speaker) {
        const initial = [...b.speaker][0] || '·';
        const emoteHtml = !quiet && fxEnabled && b.mark && EMOTE_SVG[b.mark] ? `<div class="bt-emote" aria-hidden="true">${EMOTE_SVG[b.mark]}</div>` : '';
        const dirHtml = b.stageDir ? `<span class="bt-dir">── ${esc(b.stageDir)}</span>` : '';
        headHtml = `${sheen}<span class="bt-card-rail" aria-hidden="true"></span>${emoteHtml}<div class="bt-plate-bar"><span class="bt-crest" aria-hidden="true">${esc(initial)}</span><span class="bt-speaker"><i></i>${esc(b.speaker)}</span></div>${dirHtml}`;
      } else {
        headHtml = sheen;
      }
    }
    const attrs = [
      `data-kind="${b.kind}"`,
      b.side && b.kind === 'dialogue' ? `data-side="${b.side}"` : '',
      b.kind === 'dialogue' && !b.speaker ? 'data-unnamed=""' : '',
      b.feel ? `data-feel="${b.feel}"` : '',
      b.tone ? `data-tone="${b.tone}"` : '',
      `style="--bt-hue:${b.hue}"`,
    ].filter(Boolean).join(' ');
    const partPill = b.partCount > 1 ? `<span class="bt-part-pill" aria-label="长台词第${b.partIndex}段，共${b.partCount}段">${b.partIndex}/${b.partCount}</span>` : '';
    activeEl.innerHTML = `${echoHtml}<article class="bt-card" ${attrs}>${eyebrow}${headHtml}<p class="bt-text"></p>${folioSub}${partPill}</article>`;
    const textEl = activeEl.querySelector('.bt-text');

    caf(typingRaf); typingRaf = 0;
    win.clearTimeout(autoTimer);
    const sp = SPEEDS[speedIdx] || SPEEDS[2];
    const inlineSfx = b.inlineSfx && b.text.includes(b.inlineSfx.quote) ? b.inlineSfx : null;
    const shouldSpeak = voiced && !quiet && canSpeak(b);
    if (quiet || reduced || !fxEnabled || !sp.per || b.kind === 'title' || b.kind === 'skip' || b.kind === 'sfx') {
      if (inlineSfx) {
        const at = b.text.indexOf(inlineSfx.quote);
        const pre = b.text.slice(0, at), post = b.text.slice(at + inlineSfx.quote.length);
        textEl.innerHTML = `${esc(pre)}<span class="bt-q-sfx" data-sfx-style="${inlineSfx.style}">${esc(inlineSfx.quote)}</span>${esc(post)}`;
      } else {
        textEl.textContent = b.text;
      }
      spans = [];
      typed = true;
      root.setAttribute('data-done', '');
      if (shouldSpeak) speakBeat(b, [], 0);
      else planAuto();
    } else {
      typed = false;
      root.removeAttribute('data-done');
      const pace = sp.per * (PACE[b.tone] || 1), when = [];
      let t = 0, ci = 0;
      const pushSegment = (segText, sfxStyle = '') => {
        if (sfxStyle) {
          when.push(t);
          t += 0.22;
          return `<span class="bt-ch bt-q-sfx" data-sfx-style="${sfxStyle}" style="--bt-ci:${ci++}">${esc(segText)}</span>`;
        }
        const raw = pieces(segText);
        // On mobile/lite devices, group adjacent non-whitespace pieces in pairs to cut DOM nodes & style recalcs in half
        const list = [];
        if (lite) {
          for (let k = 0; k < raw.length; k++) {
            const cur = raw[k];
            if (/^[\n \u3000]$/.test(cur)) { list.push(cur); continue; }
            const nxt = raw[k + 1];
            if (nxt && !/^[\n \u3000]$/.test(nxt) && !PAUSE[[...cur].pop()]) { list.push(cur + nxt); k++; }
            else list.push(cur);
          }
        } else {
          list.push(...raw);
        }
        return list.map(part => {
          if (/^[\n \u3000]$/.test(part)) return esc(part);
          when.push(t);
          const n = [...part].length, end = [...part].pop();
          t += pace * n + (PAUSE[end] ? pace * (PAUSE[end] - 1) : 0);
          return `<span class="bt-ch" style="--bt-ci:${ci++}">${esc(part)}</span>`;
        }).join('');
      };
      if (inlineSfx) {
        const at = b.text.indexOf(inlineSfx.quote);
        const pre = b.text.slice(0, at), post = b.text.slice(at + inlineSfx.quote.length);
        textEl.innerHTML = pushSegment(pre) + pushSegment(inlineSfx.quote, inlineSfx.style) + pushSegment(post);
      } else {
        textEl.innerHTML = pushSegment(b.text);
      }
      spans = [...textEl.querySelectorAll('.bt-ch')];
      if (shouldSpeak) speakBeat(b, when, t);
      else startTyping(when);
    }
    onProgress({chapterIndex: curChapter, fraction: currentFraction()});
  }

  async function next() {
    audio.unlock();
    if (closed || loadingNext) return;
    if (speaking) stopSpeech();
    else if (!typed) { finishTyping(); return; }
    win.clearTimeout(autoTimer);
    if (index + 1 < beats.length) { renderBeat(index + 1); return; }
    if (curChapter + 1 >= chapterCount || !loadChapter) {
      setAuto(false);
      envEl.textContent = '全书已演完';
      return;
    }
    loadingNext = true;
    const token = speechToken;
    try {
      const ch = await loadChapter(curChapter + 1);
      if (closed || token !== speechToken || !ch) return;
      curChapter++;
      curTitle = ch.title || bookTitle;
      curParas = ch.paras || [];
      totalParas = Math.max(1, curParas.length);
      aiStatus = '';
      beats = buildChapterBeats(curParas, curTitle, 0, curChapter);
      renderBeat(0);
    } catch (err) {
      if (!closed && token === speechToken) {
        setAuto(false);
        envEl.textContent = '下一章加载失败，轻点重试';
      }
    } finally { loadingNext = false; }
  }

  function prev() {
    audio.unlock();
    if (closed || index <= 0) return;
    renderBeat(index - 1, {quiet: true, fromBack: true});
  }

  function encore() {
    audio.unlock();
    if (closed) return;
    setAuto(false);
    renderBeat(index, {quiet: false});
  }

  function toggleFull() {
    if (onToggleFull) {
      const goingFull = !isFull();
      onToggleFull();
      setZen(goingFull);
      syncLayout();
      win.setTimeout(syncLayout, 80);
    } else {
      setZen(!zen);
      syncLayout();
    }
  }

  function setAuto(on) {
    auto = !!on;
    $('[data-bt=auto]').setAttribute('aria-pressed', String(auto));
    if (auto) planAuto(); else win.clearTimeout(autoTimer);
  }

  function openLog() {
    setAuto(false);
    stopSpeech();
    const ol = logEl.querySelector('ol');
    ol.innerHTML = beats.slice(0, index + 1).map((b, i) => `<li data-jump="${i}" style="--bt-hue:${b.hue}">${b.speaker ? `<b>${esc(b.speaker)}</b>` : ''}${esc(b.text)}</li>`).join('');
    logEl.hidden = false;
    ol.scrollTop = ol.scrollHeight;
  }

  function stopFastForward() {
    win.clearTimeout(ffHoldTimer); ffHoldTimer = 0;
    win.clearInterval(ffStepTimer); ffStepTimer = 0;
    root.removeAttribute('data-ff');
  }

  function close({silent = false} = {}) {
    if (closed) return;
    closed = true;
    stopSpeech();
    stopFastForward();
    caf(typingRaf);
    win.clearTimeout(autoTimer);
    win.clearTimeout(chyronTimer);
    win.clearTimeout(sfxPillTimer);
    win.clearTimeout(flashTimer);
    win.clearTimeout(tintTimer);
    win.clearTimeout(linesTimer);
    win.clearTimeout(clashTimer);
    win.clearTimeout(shakeTimer);
    win.clearTimeout(edgeTimer);
    win.clearTimeout(curtainTimer);
    resizeObs?.disconnect();
    doc.removeEventListener('fullscreenchange', onFsChange);
    doc.removeEventListener('keydown', onKey, true);
    fx?.dispose();
    audio.dispose();
    const pos = {chapterIndex: curChapter, fraction: currentFraction()};
    if (voice) Object.assign(pos, {paraIndex: beats[index]?.paraIndex ?? 0, voice: voiced});
    root.remove();
    if (!silent) onExit(pos);
  }

  let swipeStart = null, suppressClick = false, fastForwarding = false;
  const viewport = $('[data-bt-tap]');
  const clearSwipeVisual = () => {
    root.removeAttribute('data-swiping');
    activeEl.style.transform = '';
    edgeBack?.removeAttribute('data-drag');
    edgeNext?.removeAttribute('data-drag');
  };
  viewport.addEventListener('pointerdown', e => {
    if (e.button && e.button !== 0) return;
    swipeStart = {x: e.clientX, y: e.clientY, moved: false};
    suppressClick = false;
    fastForwarding = false;
    stopFastForward();
    if (logEl.hidden && consoleEl.hidden) {
      ffHoldTimer = win.setTimeout(() => {
        if (!swipeStart || swipeStart.moved || closed) return;
        fastForwarding = true;
        suppressClick = true;
        setAuto(false);
        stopSpeech();
        root.setAttribute('data-ff', '');
        const step = () => {
          if (closed || !fastForwarding) return;
          if (!typed) finishTyping();
          else if (index + 1 < beats.length) renderBeat(index + 1, {quiet: true});
          else stopFastForward();
        };
        step();
        ffStepTimer = win.setInterval(step, 260);
      }, 480);
    }
  });
  viewport.addEventListener('pointermove', e => {
    if (!swipeStart) return;
    const dx = e.clientX - swipeStart.x, dy = e.clientY - swipeStart.y;
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      swipeStart.moved = true;
      if (fastForwarding) { fastForwarding = false; stopFastForward(); }
      else { win.clearTimeout(ffHoldTimer); ffHoldTimer = 0; }
    }
    if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.15) {
      root.setAttribute('data-swiping', '');
      const offset = Math.max(-34, Math.min(34, dx * 0.34));
      activeEl.style.transform = `translateX(${offset.toFixed(1)}px)`;
      edgeBack?.toggleAttribute('data-drag', dx > 24 && index > 0);
      edgeNext?.toggleAttribute('data-drag', dx < -24);
    }
  });
  viewport.addEventListener('pointerup', e => {
    const wasFf = fastForwarding;
    fastForwarding = false;
    stopFastForward();
    clearSwipeVisual();
    if (!swipeStart) return;
    const dx = e.clientX - swipeStart.x, dy = e.clientY - swipeStart.y;
    swipeStart = null;
    if (wasFf) { suppressClick = true; return; }
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      suppressClick = true;
      if (dx > 0) prev();
      else {
        pulse(edgeNext, 'data-on', '', 320, t => { win.clearTimeout(edgeTimer); edgeTimer = t; });
        next();
      }
    }
  });
  viewport.addEventListener('pointercancel', () => { fastForwarding = false; stopFastForward(); swipeStart = null; clearSwipeVisual(); });

  root.addEventListener('click', e => {
    audio.unlock();
    const bgPick = e.target.closest('[data-bt-bg]');
    if (bgPick) { backdropPref = bgPick.dataset.btBg; applyStageOverrides(); renderConsole(); return; }
    const wPick = e.target.closest('[data-bt-weather]');
    if (wPick) { weatherPref = wPick.dataset.btWeather; applyStageOverrides(); renderConsole(); return; }
    const aPick = e.target.closest('[data-bt-amb]');
    if (aPick) { ambiencePref = aPick.dataset.btAmb; applyStageOverrides(); renderConsole(); return; }
    const spPick = e.target.closest('[data-bt-speed]');
    if (spPick) { const v = Number(spPick.dataset.btSpeed); speedIdx = Number.isFinite(v) ? v : 2; renderConsole(); return; }
    const castPick = e.target.closest('[data-bt-cast]');
    if (castPick) { editingCast = editingCast === castPick.dataset.btCast ? '' : castPick.dataset.btCast; renderConsole(); return; }
    const mergePick = e.target.closest('[data-bt-merge]');
    if (mergePick && editingCast) {
      customAliases.set(editingCast, mergePick.dataset.btMerge);
      editingCast = '';
      rebuildWithCastEdits();
      return;
    }
    const lineSpPick = e.target.closest('[data-bt-line-speaker]');
    if (lineSpPick) {
      const curBeat = beats[index];
      if (curBeat?.quoteKey) {
        const nextMap = {...(chapterOverrides.get(curChapter) || {}), [curBeat.quoteKey]: lineSpPick.dataset.btLineSpeaker};
        chapterOverrides.set(curChapter, nextMap);
        rebuildWithCastEdits();
      }
      return;
    }

    if (e.target === consoleEl) { consoleEl.hidden = true; return; }

    const btnEl = e.target.closest('[data-bt]');
    if (btnEl) {
      e.stopPropagation();
      const act = btnEl.dataset.bt;
      if (act === 'close') close();
      else if (act === 'prev') prev();
      else if (act === 'encore') encore();
      else if (act === 'voice') setVoice(!voiced);
      else if (act === 'voice-settings') editVoice().catch(err => voice.notify(err.message, {error: true}));
      else if (act === 'auto') setAuto(!auto);
      else if (act === 'full') toggleFull();
      else if (act === 'zen-exit') setZen(false);
      else if (act === 'toggle-zen') { setZen(!zen); consoleEl.hidden = true; }
      else if (act === 'ai-cast') {
        refineChapterCastWithAi();
      } else if (act === 'cast-hide' && editingCast) {
        hiddenNames.add(editingCast);
        editingCast = '';
        rebuildWithCastEdits();
      } else if (act === 'cast-reset') {
        customAliases.clear();
        hiddenNames.clear();
        chapterOverrides.delete(curChapter);
        aiRefinedChapters.delete(curChapter);
        editingCast = '';
        aiStatus = '';
        rebuildWithCastEdits();
      } else if (act === 'sound') {
        audio.setEnabled(!audio.enabled);
        btnEl.setAttribute('aria-pressed', String(audio.enabled));
        envLabel();
      } else if (act === 'console') {
        setAuto(false);
        stopSpeech();
        renderConsole();
        consoleEl.hidden = false;
      } else if (act === 'console-close') {
        consoleEl.hidden = true;
      } else if (act === 'toggle-fx') {
        fxEnabled = !fxEnabled;
        if (!fxEnabled) { fx?.clear(); root.removeAttribute('data-bars'); root.removeAttribute('data-rays'); }
        else applyStageOverrides();
        renderConsole();
      } else if (act === 'toggle-tactile') {
        audio.setTactile(!audio.tactile);
        renderConsole();
      } else if (act === 'log') openLog();
      else if (act === 'log-close') logEl.hidden = true;
      return;
    }

    const jumpLi = e.target.closest('[data-jump]');
    if (jumpLi) {
      logEl.hidden = true;
      renderBeat(Number(jumpLi.dataset.jump), {quiet: true});
      return;
    }
    if (!logEl.hidden || !consoleEl.hidden) return;
    if (suppressClick) { suppressClick = false; return; }
    const tapArea = e.target.closest('[data-bt-tap]');
    if (!tapArea) return;
    const r = tapArea.getBoundingClientRect();
    // In immersive zen mode, tapping the very top 10% edge gently reveals the controls again
    if (zen && r.height && (e.clientY - r.top) < r.height * 0.10) { setZen(false); return; }
    if (r.width && (e.clientX - r.left) < r.width * 0.30) prev();
    else next();
  });

  const onKey = e => {
    if (closed || doc.querySelector('.overlay:not(.overlay-out)')) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (!consoleEl.hidden) consoleEl.hidden = true;
      else if (!logEl.hidden) logEl.hidden = true;
      else if (zen) setZen(false);
      else close();
      return;
    }
    if (!logEl.hidden || !consoleEl.hidden) return;
    const k = e.key.toLowerCase();
    if (k === ' ' || k === 'enter' || k === 'arrowright' || k === 'arrowdown') { e.preventDefault(); e.stopPropagation(); next(); }
    else if (k === 'arrowleft' || k === 'backspace') { e.preventDefault(); e.stopPropagation(); prev(); }
    else if (k === 'r') { e.preventDefault(); e.stopPropagation(); encore(); }
    else if (k === 'f') { e.preventDefault(); e.stopPropagation(); toggleFull(); }
    else if (k === 'h' || k === 'z') { e.preventDefault(); e.stopPropagation(); setZen(!zen); }
    else if (k === 'a') { e.preventDefault(); e.stopPropagation(); setAuto(!auto); }
    else if (k === 'm') { e.preventDefault(); e.stopPropagation(); audio.setEnabled(!audio.enabled); $('[data-bt=sound]').setAttribute('aria-pressed', String(audio.enabled)); envLabel(); }
  };
  doc.addEventListener('keydown', onKey, true);

  renderBeat(0);
  if (voice && voiceOn) setVoice(true);
  raf(() => root.setAttribute('data-in', ''));
  root.focus({preventScroll: true});

  function pause() {
    if (closed || paused) return;
    paused = true;
    fx?.pause?.();
    if (voiced && auto) return;
    stopSpeech();
    fastForwarding = false;
    stopFastForward();
    win.clearTimeout(autoTimer); autoTimer = 0;
    caf(typingRaf); typingRaf = 0;
    audio.suspend?.();
  }
  function resume() {
    if (closed || !paused) return;
    paused = false;
    fx?.resume?.();
    audio.resume?.();
    if (speaking || (voiced && auto)) return;
    if (!typed) finishTyping();
    else planAuto();
  }

  return {
    get closed() { return closed; },
    get state() { return {chapterIndex: curChapter, index, total: beats.length, beat: beats[index] || null, auto, voice: voiced, sound: audio.enabled, full: Boolean(isFull()), zen, ambience: curAmbience, weather: curWeather, grade: curGrade, backdropPref, weatherPref, ambiencePref}; },
    next, prev, encore, toggleFull, setZen, pause, resume, close,
  };
}
