// Cinema-grade stage & dialogue-box directing add-on for Visual Novel (vn-stage.js):
// - 9 expressive animated SVG anime emote bubbles above/beside speakers (zero emoji)
// - Emotion-reactive dialogue box rim, bevel sheen sweep, nameplate jewel & true soft breathing halo
// - Tri-mode box morphing (Spoken Dialogue / Editorial Narration Ribbon / Inner Thought / Shout Impact)
// - Pure GPU-composited kinetic typography + bottom scene progress hairline (zero blur/text-shadow repaints)
// - GPU ambient speaker spotlight (zero per-frame sprite drop-shadow rasterization!) + two-shot blocking
// - Cinematic top-left location/time chyron (.vn-chyron)
// Kept in its own stylesheet (#sttts-vn-cinema-style) so vn-stage.js's baseline CSS stays untouched.

const CINEMA_STYLE_ID = 'sttts-vn-cinema-style';

const CINEMA_CSS = `
/* Disable mobile native tap-highlight flash across the whole VN stage and controls */
.sttts-vn,.sttts-vn *{-webkit-tap-highlight-color:transparent}

/* GPU-friendly stage depth & ambient spotlight behind speaking actor (zero per-frame PNG drop-shadow blur!) */
.sttts-vn[data-fx] .vn-actor{filter:none;will-change:transform}
.sttts-vn[data-lite] .vn-actor{will-change:auto}
.sttts-vn[data-fx] .vn-actor[data-dim]{transform:translateX(-50%) scale(.965);filter:brightness(.62) saturate(.86)}
.sttts-vn[data-lite] .vn-actor:not([data-talking]){animation:none}
.vn-spot{position:absolute;inset:0;pointer-events:none;z-index:1;opacity:0;transition:opacity .55s ease;background:radial-gradient(ellipse 36% 62% at var(--vn-focus,50%) 52%,var(--vn-spot-color,rgba(255,220,190,.16)),transparent 72%)}
.sttts-vn[data-fx][data-grade=night] .vn-spot{--vn-spot-color:rgba(145,190,255,.22);opacity:1}
.sttts-vn[data-fx][data-grade=dusk] .vn-spot{--vn-spot-color:rgba(255,152,96,.24);opacity:1}
.sttts-vn[data-fx][data-grade=dawn] .vn-spot{--vn-spot-color:rgba(255,204,148,.22);opacity:1}
.sttts-vn[data-fx][data-grade=warm] .vn-spot{--vn-spot-color:rgba(255,192,102,.24);opacity:1}
.sttts-vn[data-fx][data-grade=cold] .vn-spot{--vn-spot-color:rgba(148,210,238,.2);opacity:1}
.sttts-vn[data-lite] .vn-spot{display:none}
.sttts-vn[data-lite][data-cg]:is([data-whole],[data-hidden]) .vn-bg-layer{filter:brightness(.32) saturate(.85);transition:opacity .75s ease}
.sttts-vn[data-lite] .vn-grade{mix-blend-mode:normal}
.sttts-vn[data-lite][data-fx][data-grade] .vn-grade{opacity:.38}
.sttts-vn[data-lite] .vn-rays{display:none}

/* Two-shot blocking: intimacy glide & confrontation diagonal tension beam */
.sttts-vn[data-fx][data-duo=close] .vn-actor[data-side=left]{transform:translateX(calc(-50% + 4.5%))}
.sttts-vn[data-fx][data-duo=close] .vn-actor[data-side=right]{transform:translateX(calc(-50% - 4.5%))}
.sttts-vn[data-fx][data-duo=close] .vn-actor[data-dim][data-side=left]{transform:translateX(calc(-50% + 4.5%)) scale(.97)}
.sttts-vn[data-fx][data-duo=close] .vn-actor[data-dim][data-side=right]{transform:translateX(calc(-50% - 4.5%)) scale(.97)}
.vn-clash{position:absolute;inset:0;pointer-events:none;z-index:3;opacity:0;background:linear-gradient(112deg,transparent 46.5%,rgba(255,255,255,.78) 49.6%,rgba(255,96,110,.65) 50.4%,transparent 53.5%)}
.sttts-vn[data-fx]:not([data-lite]) .vn-clash[data-on]{will-change:transform,opacity}
.sttts-vn[data-fx] .vn-clash[data-on]{animation:vn-clash .72s cubic-bezier(.16,1,.3,1)}
@keyframes vn-clash{0%{opacity:0;transform:scale(1.14) translateY(-3%)}18%{opacity:.92;transform:scale(1)}100%{opacity:0;transform:scale(.98) translateY(2%)}}

/* === Dialogue Box Cinema Choreography (lightweight GPU compositing, zero contain/layer-churn on overflow menu) === */
.sttts-vn .vn-box{--vn-box-tx:-50%;--vn-box-ty:0px;--vn-swipe-x:0px;transform:translate3d(calc(var(--vn-box-tx) + var(--vn-swipe-x)),var(--vn-box-ty),0);transition:opacity .25s ease,transform .25s ease,border-color .22s ease;-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px)}
.sttts-vn[data-hidden] .vn-box{--vn-box-ty:16px;transform:translate3d(calc(var(--vn-box-tx) + var(--vn-swipe-x)),var(--vn-box-ty),0)}
.sttts-vn[data-hidden]>.vn-menu{opacity:0;pointer-events:none}
.sttts-vn[data-fx] .vn-box[data-jolt]{animation:vn-jolt-var .38s linear}
@keyframes vn-jolt-var{0%,100%{transform:translate3d(calc(var(--vn-box-tx,-50%) + var(--vn-swipe-x,0px)),var(--vn-box-ty,0px),0)}20%{transform:translate3d(calc(var(--vn-box-tx,-50%) - 7px),var(--vn-box-ty,0px),0)}40%{transform:translate3d(calc(var(--vn-box-tx,-50%) + 6px),var(--vn-box-ty,0px),0)}60%{transform:translate3d(calc(var(--vn-box-tx,-50%) - 4px),var(--vn-box-ty,0px),0)}80%{transform:translate3d(calc(var(--vn-box-tx,-50%) + 2px),var(--vn-box-ty,0px),0)}}
.sttts-vn[data-lite] :is(.vn-box,.vn-menu button,.vn-more,.vn-log),
.sttts-vn[data-mobile] :is(.vn-box,.vn-menu button,.vn-more,.vn-log){-webkit-backdrop-filter:none;backdrop-filter:none}
.sttts-vn[data-lite] .vn-menu button,
.sttts-vn[data-mobile] .vn-menu button{background:rgba(10,12,28,.74)}
.sttts-vn[data-lite] .vn-menu button[aria-pressed=true],
.sttts-vn[data-mobile] .vn-menu button[aria-pressed=true]{background:var(--vn-plate)}
.sttts-vn[data-mobile] .vn-box-sheen,
.sttts-vn[data-mobile] .vn-name::before{display:none}
.sttts-vn[data-mobile] .vn-name[data-pop]{animation:none !important}
.sttts-vn[data-mobile][data-fx][data-cam] :is(.vn-bg,.vn-cast){animation:none !important}
.sttts-vn[data-mobile][data-fx] :is(.vn-bg-layer[data-on][data-reveal],.vn-fit[data-reveal]){animation:none}
.sttts-vn .vn-tail{display:none;pointer-events:none}

/* Zero-flicker dual-buffer BG / CG / sprite layers (keeps vn-stage.js baseline CSS untouched) */
.sttts-vn .vn-bg{z-index:0;isolation:isolate}
.sttts-vn .vn-cast{z-index:1;isolation:isolate}
.sttts-vn .vn-bg-layer{z-index:0;transition:opacity .75s ease,filter .75s ease}
.sttts-vn .vn-bg-layer[data-hold]{opacity:1;z-index:1;transition:filter .75s ease}
.sttts-vn .vn-bg-layer[data-on]{z-index:2}
.sttts-vn .vn-bg-layer[data-on][data-loading]{opacity:0;transition:none;animation:none}
.sttts-vn .vn-fit-hold{position:absolute;inset:0;background:50% 40%/contain no-repeat;opacity:0;z-index:3;transition:opacity .55s ease}
.sttts-vn .vn-fit{z-index:4;transition:opacity .55s ease}
.sttts-vn[data-cg]:is([data-whole],[data-hidden]) .vn-fit-hold[data-hold]{opacity:1;transition:none}
.sttts-vn[data-cg]:is([data-whole],[data-hidden]) .vn-fit[data-loading]{opacity:0;transition:none;animation:none}
.sttts-vn[data-soft] .vn-fit-hold{filter:brightness(.74) saturate(.92)}
.sttts-vn[data-fx] .vn-bg-layer[data-on]:not([data-loading])[data-reveal=zoom]{animation:vn-zoomin-soft 1.2s cubic-bezier(.22,1,.36,1),vn-drift 28s ease-in-out 1.2s infinite alternate}
.sttts-vn[data-fx] .vn-fit:not([data-loading])[data-reveal=wipe]{animation:vn-wipe 1s cubic-bezier(.65,0,.35,1)}
.sttts-vn[data-fx] .vn-fit:not([data-loading])[data-reveal=diag]{animation:vn-diag 1.1s cubic-bezier(.65,0,.35,1)}
.sttts-vn[data-fx] .vn-fit:not([data-loading])[data-reveal=zoom]{animation:vn-zoomin-soft 1.2s cubic-bezier(.22,1,.36,1)}
@keyframes vn-zoomin-soft{from{transform:scale(1.14);opacity:0}to{transform:scale(1);opacity:1}}
.sttts-vn .vn-actor img[data-loading]{opacity:0;transition:opacity .26s ease}
.sttts-vn .vn-actor img.vn-was{position:static;left:auto;bottom:auto;transform:none;opacity:1;transition:opacity .26s ease}
.sttts-vn .vn-actor img.vn-was[data-gone]{opacity:0}
.sttts-vn .vn-actor img.vn-in{position:absolute;left:50%;bottom:0;height:100%;width:auto;max-width:none;transform:translateX(-50%);opacity:0;transition:opacity .26s ease;pointer-events:none}
.sttts-vn .vn-actor[data-speaking] img.vn-in{transform:translateX(-50%) scale(1.015)}
.sttts-vn .vn-actor img.vn-in[data-ready]{opacity:1}
.sttts-vn .vn-actor[data-pose=turn] img.vn-in{transform:translateX(-50%)}
@media (orientation:portrait){
  .sttts-vn .vn-fit-hold{background-position:50% 26%}
  .sttts-vn[data-layout=comic]:not([data-end]):not([data-hidden]) :is(.vn-fit-hold,.vn-fit){background-position:50% 64%}
}
/* Top bevel light sweep on line entry (pure transform/opacity) */
.vn-box-sheen{position:absolute;inset:0;border-radius:inherit;pointer-events:none;overflow:hidden;z-index:0}
.vn-box-sheen::before{content:'';position:absolute;top:0;left:0;width:44%;height:2px;background:linear-gradient(90deg,transparent,var(--vn-plate,#ff8fb1),rgba(255,255,255,.92),transparent);opacity:0;transform:translateX(-110%);will-change:transform,opacity}
.sttts-vn[data-fx] .vn-box-sheen[data-on]::before{animation:vn-bevel-sweep .82s cubic-bezier(.22,1,.36,1)}
@keyframes vn-bevel-sweep{0%{transform:translateX(-110%);opacity:0}18%{opacity:.95}100%{transform:translateX(260%);opacity:0}}

/* Emotion-reactive box frames (subtle border & static inner wash — zero animated box-shadow repaints) */
.sttts-vn[data-fx][data-feel=angry] .vn-box,
.sttts-vn[data-fx][data-feel=sulky] .vn-box{border-color:rgba(255,82,102,.68);box-shadow:0 16px 38px rgba(0,0,0,.44),inset 0 -24px 32px -20px rgba(255,64,84,.4)}
.sttts-vn[data-fx][data-feel=shy] .vn-box,
.sttts-vn[data-fx][data-feel=tender] .vn-box,
.sttts-vn[data-fx][data-feel=moved] .vn-box{border-color:rgba(255,152,192,.6);box-shadow:0 16px 38px rgba(0,0,0,.4),inset 0 0 28px rgba(255,144,188,.2)}
.sttts-vn[data-fx][data-feel=happy] .vn-box{border-color:rgba(255,214,126,.58);box-shadow:0 16px 38px rgba(0,0,0,.38),inset 0 -18px 26px -18px rgba(255,204,112,.26)}
.sttts-vn[data-fx][data-feel=sad] .vn-box,
.sttts-vn[data-fx][data-feel=tired] .vn-box{border-color:rgba(132,168,236,.52);box-shadow:0 16px 38px rgba(0,0,0,.44),inset 0 -24px 32px -20px rgba(96,138,220,.3)}
.sttts-vn[data-fx][data-feel=surprised] .vn-box{border-color:rgba(255,220,104,.74);box-shadow:0 16px 38px rgba(0,0,0,.42)}
.sttts-vn[data-fx][data-feel=fearful] .vn-box,
.sttts-vn[data-fx][data-feel=nervous] .vn-box{border-color:rgba(128,136,188,.52);box-shadow:0 16px 38px rgba(0,0,0,.52),inset 0 0 36px rgba(8,10,26,.4)}

/* Signature nameplate: outer pill carries true soft breathing halo (opacity-only!), inner span has NO box-shadow */
.sttts-vn .vn-name{isolation:isolate}
.sttts-vn[data-fx] .vn-name::before{content:'';position:absolute;inset:-4px;border-radius:inherit;background:var(--vn-plate,#ff8fb1);filter:blur(11px);opacity:.22;pointer-events:none;z-index:-1;transition:opacity .35s ease;will-change:opacity}
.sttts-vn[data-fx][data-voice=playing] .vn-name::before{animation:vn-plate-breathe 2.2s ease-in-out infinite}
@keyframes vn-plate-breathe{0%,100%{opacity:.22}50%{opacity:.68}}
.sttts-vn[data-lite] .vn-name::before{display:none}
.sttts-vn .vn-name>span{position:relative;display:inline-flex;align-items:center;gap:7px;box-shadow:none;border:0}
.sttts-vn[data-fx] .vn-name>span::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.85;flex:none}
.sttts-vn[data-fx][data-feel=angry] .vn-name>span::before,
.sttts-vn[data-fx][data-feel=sulky] .vn-name>span::before{background:#ffe066}
.sttts-vn[data-fx][data-feel=shy] .vn-name>span::before,
.sttts-vn[data-fx][data-feel=tender] .vn-name>span::before{background:#ffd6e8}
.sttts-vn[data-fx][data-feel=sad] .vn-name>span::before{background:#bfe0ff}

/* Editorial Cinema Narration Ribbon (when no character speaks, classic bottom box) */
.sttts-vn[data-fx][data-narrate]:not([data-end]):not([data-layout=comic]):not([data-layout=vertical]) .vn-box{border-radius:14px;border-left-color:transparent;border-right-color:transparent;border-top-color:var(--vn-plate,#ff8fb1);box-shadow:0 16px 36px rgba(0,0,0,.36)}
.sttts-vn[data-fx][data-narrate]:not([data-end]):not([data-layout=comic]):not([data-layout=vertical]) .vn-box::before{content:'◆';position:absolute;top:-8px;left:50%;transform:translateX(-50%);font-size:11px;line-height:1;color:var(--vn-plate,#ff8fb1);pointer-events:none;z-index:2}
.sttts-vn[data-fx][data-narrate]:not([data-end]) .vn-text{letter-spacing:.025em}

/* Inner-thought dialogue framing */
.sttts-vn[data-thought] .vn-box{border-style:dashed;box-shadow:0 16px 38px rgba(0,0,0,.42),inset 0 0 26px rgba(196,216,255,.15)}
.sttts-vn[data-thought] .vn-text{font-style:italic;opacity:.92;letter-spacing:.035em}
.sttts-vn[data-thought] .vn-name{opacity:.82}

/* Kinetic per-character choreography (strictly transform + opacity ONLY — zero text-shadow/blur repaints!) */
.sttts-vn[data-fx][data-tone=tremble]:not([data-lite]) .vn-text .vn-ch.on{animation:vn-ch .2s ease-out both,vn-ch-shiver .24s linear 5;animation-delay:0s,calc(var(--vn-ci,0) * -47ms)}
@keyframes vn-ch-shiver{0%,100%{transform:translate(0,0)}25%{transform:translate(-.7px,.5px)}50%{transform:translate(.7px,-.4px)}75%{transform:translate(-.4px,-.6px)}}
.sttts-vn[data-fx][data-tone=shout] .vn-text .vn-ch.on{animation:vn-ch-punch .24s cubic-bezier(.16,1.35,.32,1) both}
@keyframes vn-ch-punch{0%{opacity:0;transform:scale(1.18) translateY(2px)}100%{opacity:1;transform:scale(1) translateY(0)}}
.sttts-vn[data-fx][data-tone=whisper] .vn-text .vn-ch.on{animation:vn-ch-whisper .38s ease-out both}
@keyframes vn-ch-whisper{0%{opacity:0;transform:translateY(3.5px) scale(.97)}100%{opacity:.9;transform:translateY(0) scale(1)}}
.sttts-vn[data-fx][data-tone=bounce] .vn-text .vn-ch.on{animation:vn-ch-hop .32s cubic-bezier(.22,1.4,.36,1) both}
@keyframes vn-ch-hop{0%{opacity:0;transform:translateY(6px)}60%{opacity:1;transform:translateY(-2px)}100%{opacity:1;transform:translateY(0)}}
.sttts-vn[data-fx][data-tone=slow] .vn-text .vn-ch.on{animation:vn-ch-slow .42s ease-out both}
@keyframes vn-ch-slow{0%{opacity:0;transform:translateY(2px)}100%{opacity:1;transform:translateY(0)}}
/* Instant zero-blink reveal when typing finishes or user taps mid-line, and zero per-char GPU layer churn on mobile */
.sttts-vn[data-done]:not([data-tone=tremble]) .vn-text .vn-ch.on,
.sttts-vn[data-mobile] .vn-text .vn-ch.on{animation:none !important;opacity:1;transform:none}
@media (pointer:coarse),(any-pointer:coarse),(max-width:900px){
  .sttts-vn :is(.vn-box,.vn-menu button,.vn-more,.vn-log){-webkit-backdrop-filter:none;backdrop-filter:none}
  .sttts-vn .vn-menu button{background:rgba(10,12,28,.74)}
  .sttts-vn .vn-menu button[aria-pressed=true]{background:var(--vn-plate)}
  .sttts-vn .vn-box-sheen,.sttts-vn .vn-name::before,.sttts-vn .vn-spot,.sttts-vn .vn-focus-veil{display:none}
  .sttts-vn .vn-name[data-pop]{animation:none !important}
  .sttts-vn .vn-text .vn-ch.on{animation:none !important;opacity:1;transform:none}
  .sttts-vn[data-fx][data-cam] :is(.vn-bg,.vn-cast){animation:none !important}
  .sttts-vn[data-fx] :is(.vn-bg-layer[data-on][data-reveal],.vn-fit[data-reveal]){animation:none}
}

/* Live voice amplitude sync: drives real-time .vn-voice bars + nameplate halo + speaking actor buoyancy */
.sttts-vn[data-fx][data-voice-live] .vn-voice i{animation:none !important;height:12px;transform-origin:50% 100%;transform:scaleY(var(--vn-b1,.3));transition:transform 60ms linear}
.sttts-vn[data-fx][data-voice-live] .vn-voice i:nth-child(2){transform:scaleY(var(--vn-b2,.55))}
.sttts-vn[data-fx][data-voice-live] .vn-voice i:nth-child(3){transform:scaleY(var(--vn-b3,.45))}
.sttts-vn[data-fx][data-voice-live] .vn-voice i:nth-child(4){transform:scaleY(var(--vn-b4,.35))}
.sttts-vn[data-fx][data-voice-live] .vn-name::before{animation:none !important;opacity:calc(.22 + var(--vn-amp,0) * .58)}
.sttts-vn[data-fx][data-voice-live] .vn-actor[data-talking] img{transform:translateY(calc(var(--vn-amp,0) * -4.5px)) scale(calc(1 + var(--vn-amp,0) * .014))}
.sttts-vn[data-lite][data-voice-live] .vn-actor[data-talking] img{transform:none}

/* Static-sprite dynamic camera framing (pseudo-camera close-up push / wide confrontation pull) */
.sttts-vn[data-fx] .vn-stage{transition:transform .95s cubic-bezier(.22,1,.36,1);transform-origin:var(--vn-focus,50%) 24%}
.sttts-vn[data-fx][data-shot=closeup] .vn-stage{transform:scale(1.085) translateY(2.8%)}
.sttts-vn[data-fx][data-shot=closeup][data-lite] .vn-stage{transform:scale(1.065) translateY(2%)}
.sttts-vn[data-fx][data-shot=wide] .vn-stage{transform:scale(.985)}
.sttts-vn[data-mobile] .vn-stage{transform:none !important;transition:none !important}
.vn-focus-veil{position:absolute;inset:0;pointer-events:none;z-index:2;opacity:0;transition:opacity .7s ease;background:radial-gradient(ellipse 52% 62% at var(--vn-focus,50%) 36%,transparent 48%,rgba(6,8,18,.48) 100%)}
.sttts-vn[data-fx][data-shot=closeup]:not([data-lite]) .vn-focus-veil{opacity:1}

/* Semantic Cinematic Transition Curtains (eyelid blink, diagonal wipe, camera shutter flash) */
.vn-curtain{position:absolute;inset:0;pointer-events:none;z-index:7;overflow:hidden;opacity:0}
.vn-curtain:not([data-kind]){display:none}
.vn-curtain[data-kind]{opacity:1}
.vn-curtain i,.vn-curtain b{position:absolute;display:block;pointer-events:none}
.sttts-vn[data-fx]:not([data-lite]) .vn-curtain[data-kind] :is(i,b){will-change:transform,opacity}
.vn-curtain .vn-lid-t,.vn-curtain .vn-lid-b{left:0;right:0;height:54%;background:#04050a;opacity:0}
.vn-curtain .vn-lid-t{top:0;transform-origin:50% 0;box-shadow:0 24px 36px #04050a}
.vn-curtain .vn-lid-b{bottom:0;transform-origin:50% 100%;box-shadow:0 -24px 36px #04050a}
.vn-curtain[data-kind=eyelid-open] .vn-lid-t{animation:vn-lid-open 1.25s cubic-bezier(.22,1,.36,1) forwards}
.vn-curtain[data-kind=eyelid-open] .vn-lid-b{animation:vn-lid-open 1.25s cubic-bezier(.22,1,.36,1) forwards}
@keyframes vn-lid-open{0%{opacity:1;transform:scaleY(1.06)}24%{opacity:1;transform:scaleY(.62)}44%{opacity:1;transform:scaleY(.78)}100%{opacity:0;transform:scaleY(0)}}
.vn-curtain[data-kind=eyelid-close] .vn-lid-t,
.vn-curtain[data-kind=eyelid-close] .vn-lid-b{animation:vn-lid-close 1.45s cubic-bezier(.4,0,.2,1) forwards}
@keyframes vn-lid-close{0%{opacity:0;transform:scaleY(0)}42%{opacity:1;transform:scaleY(1.08)}72%{opacity:1;transform:scaleY(1.08)}100%{opacity:0;transform:scaleY(0)}}
.vn-curtain .vn-wipe{inset:-10% -25%;background:linear-gradient(104deg,transparent 0%,rgba(8,10,20,.96) 22%,rgba(240,196,130,.28) 49%,rgba(8,10,20,.96) 54%,transparent 82%);opacity:0}
.vn-curtain[data-kind=wipe] .vn-wipe{animation:vn-wipe-sweep .92s cubic-bezier(.24,.88,.32,1) forwards}
@keyframes vn-wipe-sweep{0%{opacity:0;transform:translateX(-105%)}15%{opacity:1}85%{opacity:1}100%{opacity:0;transform:translateX(105%)}}
.vn-curtain .vn-shutter{inset:0;background:radial-gradient(ellipse at center,rgba(255,252,244,.95),rgba(255,244,220,.72) 55%,rgba(12,10,18,.9) 100%);opacity:0}
.vn-curtain[data-kind=shutter] .vn-shutter{animation:vn-shutter-flash .78s cubic-bezier(.16,1,.3,1) forwards}
@keyframes vn-shutter-flash{0%{opacity:0;transform:scale(1.06)}14%{opacity:.92;transform:scale(1)}46%{opacity:.34;transform:scale(1)}100%{opacity:0;transform:scale(.99)}}

/* Sleek bottom progress filament inside .vn-box (GPU transform: scaleX) */
.vn-progress{position:absolute;left:18px;right:18px;bottom:6px;height:2px;border-radius:999px;background:rgba(255,255,255,.1);pointer-events:none;overflow:hidden;z-index:2;opacity:.75;transition:opacity .25s ease}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-progress{left:22px;right:22px;bottom:5px}
.sttts-vn[data-layout=vertical]:not([data-end]) .vn-progress{left:10px;right:10px;bottom:4px}
.vn-progress i{display:block;height:100%;width:100%;border-radius:inherit;background:linear-gradient(90deg,var(--vn-plate,#ff8fb1),rgba(255,255,255,.9));transform-origin:0 50%;transform:scaleX(var(--vn-prog,0));transition:transform .34s cubic-bezier(.22,1,.36,1)}
.sttts-vn[data-end] .vn-progress{opacity:0}

/* Anime-grade SVG emote bubble positioned beside/above speaker's head */
.vn-emote-layer{position:absolute;inset:0;pointer-events:none;z-index:4;overflow:hidden;contain:strict}
.vn-emote{position:absolute;width:62px;height:62px;margin:-31px 0 0 -31px;transform-origin:50% 65%;will-change:transform,opacity}
.vn-emote svg{display:block;width:100%;height:100%;overflow:visible}
.vn-emote[data-mark=anger]{animation:vn-em-anger 1.45s cubic-bezier(.22,1,.36,1) forwards}
.vn-emote[data-mark=surprise]{animation:vn-em-pop 1.3s cubic-bezier(.22,1.35,.36,1) forwards}
.vn-emote[data-mark=sweat]{animation:vn-em-sweat 1.5s ease-out forwards}
.vn-emote[data-mark=heart]{animation:vn-em-float 1.65s ease-out forwards}
.vn-emote[data-mark=blush]{animation:vn-em-glow 1.6s ease-in-out forwards}
.vn-emote[data-mark=note]{animation:vn-em-lilt 1.6s ease-out forwards}
.vn-emote[data-mark=drop]{animation:vn-em-drop 1.55s ease-out forwards}
.vn-emote[data-mark=dots]{animation:vn-em-dots 1.55s ease-out forwards}
.vn-emote[data-mark=sigh]{animation:vn-em-sigh 1.6s ease-out forwards}
@keyframes vn-em-anger{0%{opacity:0;transform:scale(.3) rotate(-14deg)}18%{opacity:1;transform:scale(1.18) rotate(5deg)}32%{transform:scale(.95) rotate(-4deg)}48%{transform:scale(1.12) rotate(3deg)}75%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(.85) translateY(-6px)}}
@keyframes vn-em-pop{0%{opacity:0;transform:scale(.2) translateY(14px)}22%{opacity:1;transform:scale(1.22) translateY(-6px)}38%{transform:scale(.96) translateY(0)}76%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(.9) translateY(-8px)}}
@keyframes vn-em-sweat{0%{opacity:0;transform:translateY(-14px) scale(.6)}20%{opacity:1;transform:translateY(0) scale(1.06)}78%{opacity:.95;transform:translateY(14px) scale(1)}100%{opacity:0;transform:translateY(22px) scale(.85)}}
@keyframes vn-em-float{0%{opacity:0;transform:translateY(12px) scale(.45) rotate(-8deg)}22%{opacity:1;transform:translateY(-4px) scale(1.1) rotate(5deg)}65%{opacity:.95;transform:translateY(-20px) scale(1) rotate(-4deg)}100%{opacity:0;transform:translateY(-34px) scale(.9) rotate(4deg)}}
@keyframes vn-em-glow{0%{opacity:0;transform:scale(.75)}28%{opacity:.95;transform:scale(1.04)}72%{opacity:.9;transform:scale(1)}100%{opacity:0;transform:scale(1.05)}}
@keyframes vn-em-lilt{0%{opacity:0;transform:translate(0,10px) scale(.5) rotate(-12deg)}24%{opacity:1;transform:translate(5px,-4px) scale(1.08) rotate(8deg)}56%{opacity:1;transform:translate(-4px,-16px) scale(1) rotate(-6deg)}100%{opacity:0;transform:translate(6px,-30px) scale(.9) rotate(8deg)}}
@keyframes vn-em-drop{0%{opacity:0;transform:translateY(-18px) scaleY(.5)}26%{opacity:.95;transform:translateY(2px) scaleY(1.04)}75%{opacity:.88;transform:translateY(10px) scaleY(1)}100%{opacity:0;transform:translateY(18px) scaleY(.95)}}
@keyframes vn-em-dots{0%{opacity:0;transform:scale(.7) translateY(6px)}22%{opacity:1;transform:scale(1.04) translateY(0)}78%{opacity:1;transform:scale(1)}100%{opacity:0;transform:translateY(-6px)}}
@keyframes vn-em-sigh{0%{opacity:0;transform:translate(-6px,4px) scale(.55)}25%{opacity:.92;transform:translate(6px,-2px) scale(1.02)}75%{opacity:.78;transform:translate(20px,-8px) scale(1.14)}100%{opacity:0;transform:translate(32px,-14px) scale(1.24)}}

/* Cinematic top-left scene / location chyron (crisp dark glass, zero backdrop-filter readback) */
.vn-chyron{position:absolute;top:max(18px,env(safe-area-inset-top,18px));left:max(18px,env(safe-area-inset-left,18px));z-index:5;pointer-events:none;display:flex;align-items:center;gap:10px;padding:7px 14px 7px 11px;border-radius:10px;background:rgba(12,14,26,.84);border:1px solid rgba(255,255,255,.16);color:#f7f5ff;opacity:0;transform:translateX(-16px);transition:opacity .4s ease,transform .4s cubic-bezier(.22,1,.36,1);max-width:min(76vw,340px)}
.sttts-vn:not([data-lite]) .vn-chyron[data-on]{will-change:transform,opacity}
.vn-chyron::before{content:'';width:3px;height:20px;border-radius:999px;background:var(--vn-plate,#ff8fb1);flex:none}
.vn-chyron-text{display:flex;flex-direction:column;gap:1px;min-width:0}
.vn-chyron small{font-size:10px;font-weight:800;letter-spacing:.14em;opacity:.7;text-transform:uppercase;line-height:1.2}
.vn-chyron strong{font-size:13.5px;font-weight:800;letter-spacing:.06em;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vn-chyron[data-on]{opacity:1;transform:translateX(0)}

/* Touch gesture swipe edges + hold-to-skip pill + follow-finger box response */
.vn-edge-l,.vn-edge-r{position:absolute;top:0;bottom:0;width:44px;z-index:5;pointer-events:none;opacity:0;transition:opacity .16s ease}
.vn-edge-l{left:0;background:linear-gradient(90deg,rgba(255,220,185,.28),transparent)}
.vn-edge-r{right:0;background:linear-gradient(270deg,rgba(255,220,185,.28),transparent)}
.vn-edge-l[data-on],.vn-edge-r[data-on]{opacity:.88}
.vn-hold-pill{position:absolute;top:max(18px,env(safe-area-inset-top,18px));left:50%;transform:translate(-50%,-8px);z-index:6;pointer-events:none;padding:5px 13px;border-radius:999px;background:rgba(16,18,32,.86);border:1px solid rgba(255,255,255,.22);color:#fff8ee;font:800 11.5px/1.2 "PingFang SC",system-ui,sans-serif;letter-spacing:.1em;opacity:0;transition:opacity .18s ease,transform .18s ease}
.sttts-vn[data-hold-skip] .vn-hold-pill{opacity:1;transform:translate(-50%,0)}
.sttts-vn[data-swiping] .vn-box{transition:none}

/* Switchable Dialogue Layouts: comic (漫画气泡) & vertical (竖排对白) */
.sttts-vn>.vn-menu{position:absolute;top:max(10px,env(safe-area-inset-top));right:max(12px,env(safe-area-inset-right));bottom:auto;z-index:9;transition:opacity .25s ease}
.sttts-vn>.vn-menu .vn-more{top:calc(100% + 8px);bottom:auto;right:0}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-actor{height:min(76%,150vw)}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-box{--vn-box-tx:-50%;top:max(54px,calc(env(safe-area-inset-top) + 46px));bottom:auto;left:50%;right:auto;width:min(460px,46vw);min-height:84px;max-height:36vh;padding:22px 22px 20px;border-radius:26px;border-width:2px;box-shadow:0 14px 36px rgba(0,0,0,.34),inset 0 1px 0 rgba(255,255,255,.16);transition:opacity .25s ease,transform .25s ease,left .36s cubic-bezier(.22,1,.36,1),border-color .22s ease}
.sttts-vn[data-layout=comic]:not([data-end])[data-anchor=solo] .vn-box{left:67%;--vn-tail-x:24%}
.sttts-vn[data-layout=comic]:not([data-end])[data-anchor=left] .vn-box{left:27%;--vn-tail-x:42%}
.sttts-vn[data-layout=comic]:not([data-end])[data-anchor=right] .vn-box{left:73%;--vn-tail-x:58%}
.sttts-vn[data-layout=comic]:not([data-end])[data-anchor=center] .vn-box{left:50%;width:min(540px,64vw);--vn-tail-x:50%}
.sttts-vn[data-layout=comic]:not([data-end])[data-face] .vn-box{padding-left:86px}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-face{width:56px;left:16px;top:50%;bottom:auto;transform:translateY(-50%);border-radius:14px}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-name{top:-15px;left:18px;min-width:74px;padding:3px 14px;border-radius:999px;font-size:14px;transform:none;letter-spacing:.06em}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-name>span{transform:none}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-text{min-height:2.2em;max-height:calc(36vh - 48px);overflow-y:auto;line-height:1.72;touch-action:pan-y}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-tail{display:block;position:absolute;top:100%;left:var(--vn-tail-x,50%);width:20px;height:11px;transform:translateX(-50%);background:var(--vn-line);clip-path:polygon(0 0,100% 0,50% 100%);transition:left .32s cubic-bezier(.22,1,.36,1)}
.sttts-vn[data-layout=comic]:not([data-end]) .vn-tail::after{content:'';position:absolute;inset:0 2px 2px;background:var(--vn-box2);clip-path:polygon(0 0,100% 0,50% 100%)}
.sttts-vn[data-layout=comic]:not([data-end])[data-tone=shout] .vn-box{border-radius:16px;border-color:var(--vn-plate)}
.sttts-vn[data-layout=comic]:not([data-end])[data-tone=shout] .vn-tail{background:var(--vn-plate)}
.sttts-vn[data-layout=comic]:not([data-end])[data-thought] .vn-box{border-radius:30px;border-style:dashed}
.sttts-vn[data-layout=comic]:not([data-end])[data-thought] .vn-tail{top:calc(100% + 6px);width:12px;height:12px;border-radius:50%;clip-path:none;background:var(--vn-box2);border:1.5px solid var(--vn-line)}
.sttts-vn[data-layout=comic]:not([data-end])[data-thought] .vn-tail::after{inset:auto;left:50%;top:15px;width:7px;height:7px;border-radius:50%;clip-path:none;transform:translateX(-50%);background:var(--vn-box2);border:1.5px solid var(--vn-line)}
.sttts-vn[data-layout=comic][data-narrate]:not([data-end]) .vn-box{left:50%;width:min(580px,76vw);padding:14px 20px 15px;border-radius:12px;border:1px solid var(--vn-line);border-left:4px solid var(--vn-plate);border-right:1px solid var(--vn-line)}
.sttts-vn[data-layout=comic][data-narrate]:not([data-end]) .vn-tail{display:none}
.sttts-vn[data-layout=comic][data-hidden]:not([data-end]) .vn-box{--vn-box-ty:-14px}

.sttts-vn[data-layout=vertical]:not([data-end]) .vn-box{--vn-box-tx:0%;top:max(56px,calc(env(safe-area-inset-top) + 48px));right:max(18px,env(safe-area-inset-right));left:auto;bottom:auto;width:auto;min-width:clamp(94px,16vw,136px);max-width:min(48vw,320px);min-height:0;height:clamp(240px,58vh,470px);padding:20px 22px 28px 18px;border-radius:18px;display:flex;align-items:stretch;justify-content:flex-end}
.sttts-vn[data-layout=vertical]:not([data-end])[data-face] .vn-box{padding-left:18px;padding-bottom:76px}
.sttts-vn[data-layout=vertical]:not([data-end]) .vn-face{width:52px;left:auto;right:12px;bottom:14px;border-radius:12px}
.sttts-vn[data-layout=vertical]:not([data-end]) .vn-name{top:14px;left:auto;right:-15px;min-width:0;min-height:66px;padding:12px 5px;border-radius:10px;font-size:14px;letter-spacing:.14em;writing-mode:vertical-rl;text-orientation:mixed;transform:none}
.sttts-vn[data-layout=vertical]:not([data-end]) .vn-name>span{transform:none;gap:5px}
.sttts-vn[data-layout=vertical]:not([data-end]) .vn-text{writing-mode:vertical-rl;text-orientation:mixed;min-height:0;height:100%;max-width:100%;overflow-x:auto;overflow-y:hidden;line-height:1.78;letter-spacing:.06em;touch-action:pan-x}
.sttts-vn[data-layout=vertical]:not([data-end]) .vn-next{left:12px;right:auto;bottom:10px}
.sttts-vn[data-layout=vertical]:not([data-end]) .vn-voice{left:34px;right:auto;bottom:10px}
.sttts-vn[data-layout=vertical][data-narrate]:not([data-end]) .vn-box{border:1px solid var(--vn-line);border-top:2px solid var(--vn-plate);border-bottom:2px solid var(--vn-plate);border-radius:14px;padding-right:18px}
.sttts-vn[data-layout=vertical][data-hidden]:not([data-end]) .vn-box{--vn-box-ty:-12px}

@media (max-width:600px){
  .vn-emote{width:50px;height:50px;margin:-25px 0 0 -25px}
  .vn-chyron{padding:6px 12px 6px 10px}
  .vn-chyron strong{font-size:12.5px}
  .sttts-vn>.vn-menu{top:max(8px,env(safe-area-inset-top));right:max(10px,env(safe-area-inset-right));bottom:auto}
  .sttts-vn[data-layout=comic]:not([data-end]) .vn-actor{height:min(74%,190vw)}
  .sttts-vn[data-layout=comic]:not([data-end]) .vn-box{top:max(50px,calc(env(safe-area-inset-top) + 44px));width:min(88vw,356px);max-height:36vh;padding:20px 16px 16px;border-radius:22px}
  .sttts-vn[data-layout=comic]:not([data-end])[data-anchor=solo] .vn-box{left:50%;--vn-box-tx:-50%;--vn-tail-x:56%}
  .sttts-vn[data-layout=comic]:not([data-end])[data-anchor=left] .vn-box{left:10px;right:auto;--vn-box-tx:0%;width:min(80vw,312px);--vn-tail-x:26%}
  .sttts-vn[data-layout=comic]:not([data-end])[data-anchor=right] .vn-box{left:auto;right:10px;--vn-box-tx:0%;width:min(80vw,312px);--vn-tail-x:74%}
  .sttts-vn[data-layout=comic]:not([data-end])[data-anchor=center] .vn-box{left:50%;right:auto;--vn-box-tx:-50%;width:min(90vw,366px);--vn-tail-x:50%}
  .sttts-vn[data-layout=comic]:not([data-end])[data-face] .vn-box{padding-left:74px}
  .sttts-vn[data-layout=comic]:not([data-end]) .vn-face{width:48px;left:12px}
  .sttts-vn[data-layout=comic][data-narrate]:not([data-end]) .vn-box{left:50%;right:auto;--vn-box-tx:-50%;width:min(92vw,370px);padding:12px 15px 13px}
  .sttts-vn[data-layout=vertical]:not([data-end]) .vn-box{top:max(50px,calc(env(safe-area-inset-top) + 44px));right:max(10px,env(safe-area-inset-right));height:clamp(200px,52vh,390px);min-width:86px;max-width:min(62vw,246px);padding:16px 18px 24px 12px}
  .sttts-vn[data-layout=vertical]:not([data-end])[data-face] .vn-box{padding-left:12px;padding-bottom:68px}
  .sttts-vn[data-layout=vertical]:not([data-end]) .vn-face{width:44px;right:10px;bottom:10px}
  .sttts-vn[data-layout=vertical]:not([data-end]) .vn-name{right:-12px;padding:10px 4px;font-size:13px;min-height:56px}
}
@media (prefers-reduced-motion:reduce){
  .sttts-vn .vn-actor[data-dim],
  .sttts-vn[data-duo] .vn-actor{transform:translateX(-50%) !important}
  .vn-emote,.vn-clash,.vn-box-sheen::before,.vn-name::before,.vn-curtain i,.vn-curtain b{animation:none !important}
  .vn-emote,.vn-clash,.vn-curtain,.vn-focus-veil{display:none !important}
  .sttts-vn .vn-stage{transform:none !important;transition:none !important}
  .sttts-vn .vn-text .vn-ch{animation:none !important}
  .vn-chyron,.vn-box,.vn-progress i,.vn-spot,.vn-edge-l,.vn-edge-r,.vn-hold-pill{transition:none}
}
`;

const EMOTE_SVG = {
  anger: `<svg viewBox="0 0 64 64" fill="none"><g stroke="#ff4558" stroke-width="5.2" stroke-linecap="round"><path d="M16 26c6 0 10-4 10-10"/><path d="M48 26c-6 0-10-4-10-10"/><path d="M16 38c6 0 10 4 10 10"/><path d="M48 38c-6 0-10 4-10 10"/></g><g stroke="#fff3f5" stroke-width="1.8" stroke-linecap="round"><path d="M16 26c6 0 10-4 10-10"/><path d="M48 26c-6 0-10-4-10-10"/><path d="M16 38c6 0 10 4 10 10"/><path d="M48 38c-6 0-10 4-10 10"/></g></svg>`,
  surprise: `<svg viewBox="0 0 64 64" fill="none"><path d="M32 10l-3.6 25h7.2L32 10z" fill="#ffd84d" stroke="#8a4b00" stroke-width="2.4" stroke-linejoin="round"/><circle cx="32" cy="46" r="4.5" fill="#ffd84d" stroke="#8a4b00" stroke-width="2.4"/><g stroke="#fff2a6" stroke-width="2.8" stroke-linecap="round"><path d="M15 18l5 4"/><path d="M49 18l-5 4"/><path d="M12 31h6"/><path d="M46 31h6"/></g></svg>`,
  sweat: `<svg viewBox="0 0 64 64" fill="none"><path d="M32 10C32 10 47 29 47 40a15 15 0 0 1-30 0c0-11 15-30 15-30z" fill="url(#vnSwG)" stroke="#ffffff" stroke-width="2.6" stroke-linejoin="round"/><path d="M26 37c0-4 2-8 5-12" stroke="#ffffff" stroke-width="3" stroke-linecap="round" opacity=".88"/><defs><linearGradient id="vnSwG" x1="32" y1="10" x2="32" y2="55" gradientUnits="userSpaceOnUse"><stop stop-color="#b8ebff"/><stop offset="1" stop-color="#4da8ff"/></linearGradient></defs></svg>`,
  heart: `<svg viewBox="0 0 64 64" fill="none"><path d="M28 48S11 37.5 11 25.5A9.5 9.5 0 0 1 28 19.8a9.5 9.5 0 0 1 17 5.7C45 37.5 28 48 28 48z" fill="#ff6b98" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/><path d="M47 24s-6.5-4-6.5-8.5a3.8 3.8 0 0 1 6.5-2.4 3.8 3.8 0 0 1 6.5 2.4C53.5 20 47 24 47 24z" fill="#ffadc8" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  blush: `<svg viewBox="0 0 64 64" fill="none"><ellipse cx="32" cy="34" rx="22" ry="12" fill="rgba(255,130,170,.34)"/><g stroke="#ff6b98" stroke-width="3.2" stroke-linecap="round"><path d="M20 40l6-12"/><path d="M29 40l6-12"/><path d="M38 40l6-12"/></g></svg>`,
  note: `<svg viewBox="0 0 64 64" fill="none"><path d="M26 44V18l22-5v25" stroke="#fff" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M26 44V18l22-5v25" stroke="#ff9dc2" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="21" cy="45" rx="7" ry="5.2" fill="#ff9dc2" stroke="#fff" stroke-width="2.2"/><ellipse cx="43" cy="39" rx="7" ry="5.2" fill="#ff9dc2" stroke="#fff" stroke-width="2.2"/></svg>`,
  drop: `<svg viewBox="0 0 64 64" fill="none"><g stroke="#7fa6ff" stroke-width="4.2" stroke-linecap="round"><path d="M18 14v28"/><path d="M28 10v36"/><path d="M38 14v32"/><path d="M48 18v24"/></g><g stroke="#dce8ff" stroke-width="1.5" stroke-linecap="round"><path d="M18 14v12"/><path d="M28 10v16"/><path d="M38 14v14"/></g></svg>`,
  dots: `<svg viewBox="0 0 64 64" fill="none"><rect x="7" y="18" width="50" height="28" rx="14" fill="rgba(22,26,48,.84)" stroke="#ffffff" stroke-width="2.4"/><circle cx="21" cy="32" r="3.6" fill="#ffffff"/><circle cx="32" cy="32" r="3.6" fill="#ffffff"/><circle cx="43" cy="32" r="3.6" fill="#ffffff"/></svg>`,
  sigh: `<svg viewBox="0 0 64 64" fill="none"><path d="M12 36c6-2 10-8 17-8 6 0 11 4 11 9s-4 9-10 9c-4 0-7-2-8-5" stroke="#e9f2ff" stroke-width="4.2" stroke-linecap="round"/><path d="M24 22c5-3 12-4 18-1 5 2 8 7 7 12" stroke="rgba(233,242,255,.75)" stroke-width="3.2" stroke-linecap="round"/></svg>`,
};

const CLOSE_FEELS = new Set(['shy', 'tender', 'moved']);
const CLASH_FEELS = new Set(['angry']);

export function createVnCinema({doc, win, root, stageEl, boxEl}) {
  if (!doc.getElementById(CINEMA_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = CINEMA_STYLE_ID;
    style.textContent = CINEMA_CSS;
    doc.head.append(style);
  }

  const spotEl = doc.createElement('div');
  spotEl.className = 'vn-spot';
  spotEl.setAttribute('aria-hidden', 'true');

  const veilEl = doc.createElement('div');
  veilEl.className = 'vn-focus-veil';
  veilEl.setAttribute('aria-hidden', 'true');

  const curtainEl = doc.createElement('div');
  curtainEl.className = 'vn-curtain';
  curtainEl.setAttribute('aria-hidden', 'true');
  curtainEl.innerHTML = '<i class="vn-lid-t"></i><i class="vn-lid-b"></i><b class="vn-wipe"></b><b class="vn-shutter"></b>';

  const emoteLayer = doc.createElement('div');
  emoteLayer.className = 'vn-emote-layer';
  emoteLayer.setAttribute('aria-hidden', 'true');

  const clashEl = doc.createElement('div');
  clashEl.className = 'vn-clash';
  clashEl.setAttribute('aria-hidden', 'true');

  const chyronEl = doc.createElement('div');
  chyronEl.className = 'vn-chyron';
  chyronEl.setAttribute('aria-hidden', 'true');
  chyronEl.innerHTML = '<div class="vn-chyron-text"><small></small><strong></strong></div>';

  const edgeL = doc.createElement('div');
  edgeL.className = 'vn-edge-l';
  edgeL.setAttribute('aria-hidden', 'true');

  const edgeR = doc.createElement('div');
  edgeR.className = 'vn-edge-r';
  edgeR.setAttribute('aria-hidden', 'true');

  const holdPill = doc.createElement('div');
  holdPill.className = 'vn-hold-pill';
  holdPill.setAttribute('aria-hidden', 'true');
  holdPill.textContent = '快进中';

  const sheenEl = doc.createElement('div');
  sheenEl.className = 'vn-box-sheen';
  sheenEl.setAttribute('aria-hidden', 'true');

  const progEl = doc.createElement('div');
  progEl.className = 'vn-progress';
  progEl.setAttribute('aria-hidden', 'true');
  progEl.innerHTML = '<i></i>';

  stageEl.prepend(spotEl);
  stageEl.append(veilEl, clashEl, emoteLayer);
  root.append(curtainEl, chyronEl, edgeL, edgeR, holdPill);
  if (boxEl) {
    boxEl.prepend(sheenEl);
    boxEl.append(progEl);
  }

  const voiceEl = boxEl?.querySelector?.('.vn-voice') || null;
  let chyronTimer = 0, clashTimer = 0, duoTimer = 0, sheenTimer = 0, curtainTimer = 0, shotTimer = 0;
  let lastSpeaker = '', lastFeel = '', lastChyron = '', lastCurtainAt = 0, swiping = false;
  let voiceRaf = 0, voiceAmp = 0, voiceGetter = null, voicePhase = 0, lastVoiceTick = 0;

  function syncSides(actorsMap) {
    const list = [...actorsMap.values()];
    if (list.length === 2) {
      list[0].el.dataset.side = 'left';
      list[1].el.dataset.side = 'right';
    } else {
      for (const a of list) delete a.el.dataset.side;
      delete root.dataset.duo;
    }
  }

  function showEmote(mark, actor, box) {
    if (!mark || !EMOTE_SVG[mark] || !root.hasAttribute('data-fx')) return;
    emoteLayer.innerHTML = '';
    const r = root.getBoundingClientRect();
    let x = r.width ? r.width * 0.5 : 320;
    let y = r.height ? r.height * 0.24 : 180;
    if (actor && r.width) {
      const a = actor.el.getBoundingClientRect();
      const leftSide = (a.left + a.width / 2 - r.left) < r.width / 2;
      x = (a.left - r.left) + a.width * (leftSide ? 0.72 : 0.28);
      y = (a.top - r.top) + a.height * 0.14;
    } else if (box && r.width) {
      const b = box.getBoundingClientRect();
      x = Math.min(r.width - 48, b.left - r.left + 120);
      y = Math.max(48, b.top - r.top - 22);
    }
    const el = doc.createElement('div');
    el.className = 'vn-emote';
    el.dataset.mark = mark;
    el.style.left = `${Math.max(42, Math.min((r.width || 640) - 42, x)).toFixed(1)}px`;
    el.style.top = `${Math.max(44, Math.min((r.height || 480) - 120, y)).toFixed(1)}px`;
    el.innerHTML = EMOTE_SVG[mark];
    emoteLayer.append(el);
    win.setTimeout(() => el.remove(), 1750);
  }

  function updateDuo(speakerName, feel, tone, actorsMap) {
    syncSides(actorsMap);
    if (!root.hasAttribute('data-fx') || actorsMap.size !== 2 || !speakerName) {
      delete root.dataset.duo;
      return;
    }
    const switched = !!lastSpeaker && lastSpeaker !== speakerName;
    if (CLOSE_FEELS.has(feel) || tone === 'whisper') {
      root.dataset.duo = 'close';
      win.clearTimeout(duoTimer);
      duoTimer = win.setTimeout(() => { delete root.dataset.duo; }, 5200);
    } else if (switched && (CLASH_FEELS.has(feel) || tone === 'shout') && (CLASH_FEELS.has(lastFeel) || tone === 'shout')) {
      delete root.dataset.duo;
      clashEl.removeAttribute('data-on');
      void clashEl.offsetWidth;
      clashEl.setAttribute('data-on', '');
      win.clearTimeout(clashTimer);
      clashTimer = win.setTimeout(() => clashEl.removeAttribute('data-on'), 820);
    } else if (!CLOSE_FEELS.has(feel)) {
      delete root.dataset.duo;
    }
    lastSpeaker = speakerName;
    lastFeel = feel || '';
  }

  function showChyron(label, sub = 'SCENE') {
    const clean = String(label || '').trim();
    if (!clean || clean === lastChyron || !root.hasAttribute('data-fx')) return;
    lastChyron = clean;
    chyronEl.querySelector('small').textContent = sub;
    chyronEl.querySelector('strong').textContent = clean;
    chyronEl.setAttribute('data-on', '');
    win.clearTimeout(chyronTimer);
    chyronTimer = win.setTimeout(() => chyronEl.removeAttribute('data-on'), 3400);
  }

  function setThought(on) {
    root.toggleAttribute('data-thought', !!on);
  }

  function pulseBox() {
    if (!root.hasAttribute('data-fx') || root.hasAttribute('data-mobile')) return;
    sheenEl.removeAttribute('data-on');
    void sheenEl.offsetWidth;
    sheenEl.setAttribute('data-on', '');
    win.clearTimeout(sheenTimer);
    sheenTimer = win.setTimeout(() => sheenEl.removeAttribute('data-on'), 900);
  }

  function setProgress(ratio) {
    const r = Math.max(0, Math.min(1, Number(ratio) || 0));
    progEl.style.setProperty('--vn-prog', r.toFixed(3));
  }

  function setSwipe(dx) {
    if (!dx) {
      if (!swiping) return;
      swiping = false;
      root.removeAttribute('data-swiping');
      if (boxEl) boxEl.style.removeProperty('--vn-swipe-x');
      edgeL.removeAttribute('data-on');
      edgeR.removeAttribute('data-on');
      return;
    }
    swiping = true;
    root.setAttribute('data-swiping', '');
    const off = Math.max(-28, Math.min(28, dx * 0.3));
    if (boxEl) boxEl.style.setProperty('--vn-swipe-x', `${off.toFixed(1)}px`);
    edgeL.toggleAttribute('data-on', dx > 24);
    edgeR.toggleAttribute('data-on', dx < -24);
  }

  function setHoldSkip(on) {
    root.toggleAttribute('data-hold-skip', !!on);
  }

  function playTransition(kind) {
    if (!kind || !root.hasAttribute('data-fx')) return;
    const now = Date.now();
    if (now - lastCurtainAt < 900) return;
    lastCurtainAt = now;
    delete curtainEl.dataset.kind;
    void curtainEl.offsetWidth;
    curtainEl.dataset.kind = kind;
    win.clearTimeout(curtainTimer);
    const ms = kind === 'eyelid-close' ? 1500 : kind === 'eyelid-open' ? 1300 : kind === 'wipe' ? 960 : 820;
    curtainTimer = win.setTimeout(() => { delete curtainEl.dataset.kind; }, ms);
  }

  function setShot(kind) {
    win.clearTimeout(shotTimer);
    if (!kind || !root.hasAttribute('data-fx')) {
      delete root.dataset.shot;
      return;
    }
    root.dataset.shot = kind;
    shotTimer = win.setTimeout(() => { delete root.dataset.shot; }, 5600);
  }

  function stopVoiceSync() {
    if (voiceRaf) { win.cancelAnimationFrame(voiceRaf); voiceRaf = 0; }
    voiceGetter = null;
    voiceAmp = 0;
    lastVoiceTick = 0;
    root.removeAttribute('data-voice-live');
    for (const k of ['--vn-amp', '--vn-b1', '--vn-b2', '--vn-b3', '--vn-b4']) root.style.removeProperty(k);
    if (voiceEl) for (const k of ['--vn-b1', '--vn-b2', '--vn-b3', '--vn-b4']) voiceEl.style.removeProperty(k);
  }

  function syncVoice(active, getMouth) {
    const reduced = !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!active || !getMouth || !root.hasAttribute('data-fx') || reduced || doc.hidden) {
      stopVoiceSync();
      return;
    }
    voiceGetter = getMouth;
    root.setAttribute('data-voice-live', '');
    if (voiceRaf) return;
    lastVoiceTick = 0;
    const step = now => {
      if (!voiceGetter || doc.hidden || !root.hasAttribute('data-fx')) { stopVoiceSync(); return; }
      const mobileMode = root.hasAttribute('data-mobile');
      const minGap = mobileMode ? 55 : 32;
      const ts = Number.isFinite(now) ? now : Date.now();
      if (lastVoiceTick && ts - lastVoiceTick < minGap) {
        voiceRaf = win.requestAnimationFrame(step);
        return;
      }
      lastVoiceTick = ts;
      const rawObj = voiceGetter();
      const raw = typeof rawObj === 'number' ? rawObj : Number(rawObj?.open ?? rawObj?.level ?? 0);
      const target = Math.max(0, Math.min(1, Number.isFinite(raw) ? raw : 0));
      voiceAmp += (target - voiceAmp) * (target > voiceAmp ? 0.45 : 0.22);
      voicePhase += 0.34;
      const base = Math.max(0.14, voiceAmp);
      const b1 = Math.min(1.15, Math.max(0.18, base * (0.72 + 0.35 * Math.abs(Math.sin(voicePhase)))));
      const b2 = Math.min(1.2, Math.max(0.22, base * (0.95 + 0.28 * Math.abs(Math.cos(voicePhase * 1.18)))));
      const b3 = Math.min(1.18, Math.max(0.2, base * (0.86 + 0.32 * Math.abs(Math.sin(voicePhase * 0.86 + 1.1)))));
      const b4 = Math.min(1.1, Math.max(0.16, base * (0.68 + 0.34 * Math.abs(Math.cos(voicePhase * 1.4 + .6)))));
      // On phones/tablets write bars onto .vn-voice only so we never trigger full-subtree style invalidation on .sttts-vn.
      if (mobileMode && voiceEl) {
        voiceEl.style.setProperty('--vn-b1', b1.toFixed(3));
        voiceEl.style.setProperty('--vn-b2', b2.toFixed(3));
        voiceEl.style.setProperty('--vn-b3', b3.toFixed(3));
        voiceEl.style.setProperty('--vn-b4', b4.toFixed(3));
      } else {
        root.style.setProperty('--vn-amp', voiceAmp.toFixed(3));
        root.style.setProperty('--vn-b1', b1.toFixed(3));
        root.style.setProperty('--vn-b2', b2.toFixed(3));
        root.style.setProperty('--vn-b3', b3.toFixed(3));
        root.style.setProperty('--vn-b4', b4.toFixed(3));
      }
      voiceRaf = win.requestAnimationFrame(step);
    };
    voiceRaf = win.requestAnimationFrame(step);
  }

  function clear() {
    emoteLayer.innerHTML = '';
    clashEl.removeAttribute('data-on');
    chyronEl.removeAttribute('data-on');
    sheenEl.removeAttribute('data-on');
    delete curtainEl.dataset.kind;
    delete root.dataset.shot;
    stopVoiceSync();
    setSwipe(0);
    setHoldSkip(false);
    delete root.dataset.duo;
    root.removeAttribute('data-thought');
    win.clearTimeout(chyronTimer);
    win.clearTimeout(clashTimer);
    win.clearTimeout(duoTimer);
    win.clearTimeout(sheenTimer);
    win.clearTimeout(curtainTimer);
    win.clearTimeout(shotTimer);
  }

  function dispose() {
    clear();
    spotEl.remove();
    veilEl.remove();
    curtainEl.remove();
    emoteLayer.remove();
    clashEl.remove();
    chyronEl.remove();
    edgeL.remove();
    edgeR.remove();
    holdPill.remove();
    sheenEl.remove();
    progEl.remove();
  }

  return {syncSides, showEmote, updateDuo, showChyron, setThought, pulseBox, setProgress, setSwipe, setHoldSkip, playTransition, setShot, syncVoice, clear, dispose};
}

