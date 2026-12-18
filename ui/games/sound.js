// 游戏音效: short sounds made on the spot with Web Audio (no sound files), soft enough to play over music. One audio
// context for all the games, started by the first touch (browsers keep it silent before that). Sound on or off is
// kept in this browser.

const KEY = 'st-iphonie-game-sound';
const NOTE = n => 440 * 2 ** ((n - 69) / 12);

export function gameSounds(win) {
  const Ctx = win.AudioContext || win.webkitAudioContext;
  let audio = null, on = true, gestureUnlocked = false, noiseBuffer = null;
  const lastAt = Object.create(null);
  try { on = win.localStorage.getItem(KEY) !== 'off'; } catch { /* on */ }
  const configKey = KEY + '-mix';
  let volume = .8, ambient = false, light = false, active = false, bed, bus, output;
  const lanes = new Map();
  try {
    const mix = JSON.parse(win.localStorage.getItem(configKey));
    if (Number.isFinite(mix?.volume)) volume = Math.max(0, Math.min(1, mix.volume));
    ambient = mix?.ambient === true;
    light = mix?.light === true;
  } catch { /* use defaults */ }
  function updateBed() {
    const enable = ambient && active && on && volume > 0 && !win.document?.hidden;
    if (!enable && bed) {
      bed.stop(); bed = null;
    }
    if (!enable || !audio || bed || !bus) return;
    // Filtered moving surf. One looping noise buffer per session, no timers.
    try {
      const source = audio.createBufferSource(), filter = audio.createBiquadFilter();
      const gain = audio.createGain(), lfo = audio.createOscillator(), depth = audio.createGain();
      source.buffer = sharedNoiseBuffer(audio);
      source.loop = true;
      filter.type = 'lowpass'; filter.frequency.value = 530;
      gain.gain.value = .042; depth.gain.value = .027; lfo.frequency.value = .14;
      source.connect(filter).connect(gain).connect(bus);
      lfo.connect(depth).connect(gain.gain);
      source.start(); lfo.start();
      bed = {stop() {
        source.stop(); lfo.stop();
        for (const node of [source, filter, gain, depth, lfo]) node.disconnect?.();
      }};
    } catch { /* optional on older WebViews */ }
  }
  function lane(pan) {
    if (!audio.createStereoPanner || !pan || !bus) return bus || audio.destination;
    const key = Math.round(Math.max(-1, Math.min(1, pan)) * 3);
    if (!lanes.has(key)) {
      const p = audio.createStereoPanner();
      p.pan.value = key * .23; p.connect(bus); lanes.set(key, p);
    }
    return lanes.get(key);
  }
  const ready = () => {
    if (!Ctx || !on) return null;
    if (!audio) { try { audio = new Ctx(); noiseBuffer = null; } catch { return null; } }
    if (!bus && audio.createGain) {
      bus = audio.createGain(); bus.gain.value = volume; bus.connect(audio.destination);
    }
    updateBed();
    if (audio.state === 'suspended') audio.resume?.().catch(() => {});
    return audio;
  };
  const sharedNoiseBuffer = a => {
    if (noiseBuffer && noiseBuffer.sampleRate === a.sampleRate) return noiseBuffer;
    const frames = Math.max(1, Math.round(a.sampleRate * 0.65));
    const buf = a.createBuffer(1, frames, a.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffer = buf;
    return buf;
  };
  /** A tone: freq (to: glides there), wave, when (s from now), length (s), level. Auto-disconnects on finish. */
  function tone(a, {freq, to = 0, type = 'sine', at = 0, len = .1, level = .12}) {
    const t = a.currentTime + .005 + at, osc = a.createOscillator(), gain = a.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t + len);
    gain.gain.setValueAtTime(0, t); gain.gain.linearRampToValueAtTime(level, t + .006); gain.gain.exponentialRampToValueAtTime(.0008, t + len);
    osc.connect(gain).connect(output || a.destination);
    osc.onended = () => { try { osc.disconnect?.(); gain.disconnect?.(); } catch { /* ignore */ } };
    osc.start(t); osc.stop(t + len + .02);
  }
  /** A burst of noise through a band: reuses one cached noise buffer per AudioContext (zero per-call Float32Array allocs). */
  function noise(a, {freq = 1200, at = 0, len = .08, level = .2, q = 1.2}) {
    const t = a.currentTime + .005 + at;
    const buf = sharedNoiseBuffer(a);
    const src = a.createBufferSource(), band = a.createBiquadFilter(), gain = a.createGain();
    src.buffer = buf; band.type = 'bandpass'; band.frequency.value = freq; band.Q.value = q;
    gain.gain.setValueAtTime(level, t);
    gain.gain.exponentialRampToValueAtTime(.001, t + Math.max(.015, len));
    src.connect(band).connect(gain).connect(output || a.destination);
    src.onended = () => { try { src.disconnect?.(); band.disconnect?.(); gain.disconnect?.(); } catch { /* ignore */ } };
    const maxOffset = Math.max(0, (buf.duration || 0.65) - len - 0.01);
    const offset = maxOffset > 0 ? Math.random() * maxOffset : 0;
    src.start(t, offset, Math.max(.015, len));
  }
  const notes = (a, list, {type = 'triangle', gap = .09, len = .16, level = .1} = {}) => list.forEach((n, i) => tone(a, {freq: NOTE(n), type, at: i * gap, len, level}));
  const SOUNDS = {
    tap: a => tone(a, {freq: 880, type: 'triangle', len: .05, level: .06}),
    slide: a => {
      noise(a, {freq: 1050, len: .055, level: .13, q: 1.4});
      tone(a, {freq: 340, to: 460, type: 'triangle', len: .07, level: .06});
      tone(a, {freq: 680, to: 820, type: 'sine', at: .015, len: .045, level: .028});
    },
    // 2048: higher for bigger tiles with subtle harmonic shimmer.
    merge: (a, {value = 4} = {}) => {
      const n = 60 + Math.min(14, Math.log2(value)) * 2;
      tone(a, {freq: NOTE(n), to: NOTE(n + 7), type: 'sine', len: .125, level: .12});
      tone(a, {freq: NOTE(n + 12), type: 'triangle', at: .025, len: .09, level: .048});
    },
    eat: a => notes(a, [76, 83], {type: 'square', gap: .05, len: .07, level: .045}),
    turn: a => tone(a, {freq: 620, type: 'square', len: .035, level: .035}),
    pour: (a,{count=1}={}) => {
      noise(a,{freq:850,len:.14,q:1.4,level:.19});
      for(let i=0;i<Math.min(count+1,5);i++)tone(a,{freq:410+i*95,to:610+i*145,at:i*.048,len:.064,level:.18});
    },
    drop: a => {
      noise(a, {freq: 320, len: .11, level: .26, q: .9});
      tone(a, {freq: 160, to: 68, type: 'triangle', len: .14, level: .13});
      tone(a, {freq: 92, to: 48, type: 'sine', len: .12, level: .09});
    },
    line: (a, {count = 1} = {}) => notes(a, [72, 76, 79, 84, 88].slice(0, 1 + Math.min(4, count)), {type: 'triangle', gap: .055, len: .14, level: .085}),
    bounce: a => {
      tone(a, {freq: 460, to: 520, type: 'triangle', len: .045, level: .06});
      noise(a, {freq: 2200, len: .016, level: .08, q: 2.0});
    },
    brick: a => {
      tone(a, {freq: 990, to: 1280, type: 'triangle', len: .065, level: .075});
      noise(a, {freq: 3100, len: .022, level: .11, q: 2.2});
    },
    miss: a => notes(a, [64, 60], {type: 'triangle', gap: .095, len: .15, level: .085}),
    flip: a => {
      noise(a, {freq: 2500, len: .048, level: .17, q: .9});
      tone(a, {freq: 520, to: 760, type: 'sine', len: .04, level: .045});
    },
    match: a => {
      notes(a, [79, 84], {type: 'sine', gap: .065, len: .18, level: .1});
      tone(a, {freq: NOTE(91), type: 'triangle', at: .09, len: .14, level: .045});
    },
    place: a => {
      noise(a, {freq: 1850, len: .036, level: .28, q: 2.1});
      tone(a, {freq: 235, to: 165, type: 'triangle', len: .07, level: .1});
      tone(a, {freq: 540, to: 380, type: 'sine', len: .03, level: .04});
    },
    open: a => {
      tone(a, {freq: 720, to: 880, type: 'triangle', len: .042, level: .065});
      noise(a, {freq: 2800, len: .014, level: .07, q: 2.4});
    },
    flag: a => notes(a, [81, 86], {type: 'triangle', gap: .042, len: .065, level: .075}),
    boom: a => { noise(a, {freq: 140, len: .6, level: .7, q: .5}); tone(a, {freq: 90, to: 35, len: .5, level: .15}); },
    win: a => {
      notes(a, [72, 76, 79, 84, 88], {type: 'triangle', gap: .075, len: .24, level: .105});
      tone(a, {freq: NOTE(96), type: 'sine', at: .32, len: .32, level: .065});
    },
    lose: a => notes(a, [67, 63, 60, 55], {type: 'triangle', gap: .115, len: .24, level: .095}),
    // Minecart retro chiptune & decompression tactile foley
    jump: a => tone(a, {freq: 250, to: 590, type: 'square', len: .095, level: .048}),
    coin: (a, {combo = 0} = {}) => {
      const shift = Math.min(10, Math.max(0, Math.floor(combo)));
      tone(a, {freq: NOTE(83 + shift), to: NOTE(88 + shift), type: 'square', len: .075, level: .042});
    },
    spring: a => tone(a, {freq: 220, to: 860, type: 'triangle', len: .14, level: .085}),
    boost: a => { noise(a, {freq: 1800, len: .08, level: .12, q: 1.4}); tone(a, {freq: 420, to: 980, type: 'sawtooth', len: .11, level: .045}); },
    shield: a => notes(a, [74, 79, 86, 91], {type: 'triangle', gap: .04, len: .1, level: .06}),
    star: a => notes(a, [76, 80, 83, 88, 92], {type: 'square', gap: .045, len: .1, level: .048}),
    hurt: a => { noise(a, {freq: 420, len: .16, level: .32, q: .8}); tone(a, {freq: 210, to: 75, type: 'sawtooth', len: .2, level: .075}); },
    pop: (a, {gold = false} = {}) => {
      const f = gold ? 760 : 420 + Math.random() * 200;
      noise(a, {freq: f * 2.4, len: .035, level: .26, q: 1.6});
      tone(a, {freq: f, to: f * 1.9, type: 'sine', len: .055, level: .11});
      if (gold) notes(a, [84, 88, 91], {type: 'triangle', gap: .04, len: .12, level: .07});
    },
    wood: (a, {pitch = 0} = {}) => {
      const base = 360 * 2 ** (pitch / 12);
      tone(a, {freq: base, to: base * .84, type: 'triangle', len: .11, level: .16});
      tone(a, {freq: base * 2.18, to: base * 1.9, type: 'sine', len: .055, level: .08});
      noise(a, {freq: 1450, len: .022, level: .16, q: 2.5});
    },
    click: (a, {style = 'blue', on = true, step = 0} = {}) => {
      if (style === 'brown') { noise(a, {freq: 1900, len: .026, level: .2, q: 2.1}); tone(a, {freq: 240, to: 130, type: 'triangle', len: .045, level: .09}); }
      else if (style === 'red') { noise(a, {freq: 900, len: .028, level: .16, q: 1.4}); tone(a, {freq: 170, to: 110, type: 'sine', len: .04, level: .08}); }
      else if (style === 'toggle-metal' || style === 'toggle') {
        const hi = on ? 880 : 560;
        noise(a, {freq: on ? 3200 : 2200, len: .024, level: .3, q: 2.8});
        tone(a, {freq: hi, to: hi * .62, type: 'square', len: .032, level: .055});
        tone(a, {freq: on ? 280 : 190, to: 110, type: 'triangle', at: .008, len: .045, level: .09});
      } else if (style === 'toggle-rocker') {
        noise(a, {freq: on ? 1400 : 1050, len: .034, level: .26, q: 1.5});
        tone(a, {freq: on ? 320 : 230, to: on ? 210 : 140, type: 'triangle', len: .055, level: .13});
      } else if (style === 'toggle-flip') {
        noise(a, {freq: 4200, len: .018, level: .28, q: 3.4});
        tone(a, {freq: on ? 1680 : 1260, to: on ? 1960 : 980, type: 'sine', len: .065, level: .08});
        tone(a, {freq: 420, to: 260, type: 'square', len: .022, level: .04});
      } else if (style === 'dial-lens') {
        const f = 1480 + (step % 8) * 75;
        noise(a, {freq: 4600, len: .014, level: .22, q: 4.0});
        tone(a, {freq: f, to: f * .82, type: 'triangle', len: .024, level: .065});
      } else if (style === 'dial-safe') {
        const zero = (step % 8) === 0;
        noise(a, {freq: 820, len: .032, level: .26, q: 2.2});
        tone(a, {freq: zero ? 520 : 210 + (step % 8) * 14, to: zero ? 780 : 135, type: 'triangle', len: zero ? .09 : .05, level: .13});
        if (zero) tone(a, {freq: 1040, type: 'sine', at: .02, len: .11, level: .07});
      } else if (style === 'dial-wheel') {
        noise(a, {freq: 1150, len: .018, level: .18, q: 1.6});
        tone(a, {freq: 290 + (step % 4) * 28, to: 185, type: 'sine', len: .03, level: .09});
      } else { noise(a, {freq: 3400, len: .022, level: .32, q: 2.8}); tone(a, {freq: 1120, to: 680, type: 'square', len: .025, level: .05}); tone(a, {freq: 240, to: 150, type: 'triangle', at: .012, len: .04, level: .07}); }
    },
    squish: (a, {heavy = false} = {}) => {
      const lo = heavy ? 140 : 190, hi = heavy ? 310 : 410;
      tone(a, {freq: lo, to: hi, type: 'sine', len: .11, level: .1});
      tone(a, {freq: hi, to: lo * 1.15, type: 'sine', at: .08, len: .1, level: .07});
    },
    chime: (a, {step = 0, big = false} = {}) => {
      const pent = [60, 62, 64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88];
      const note = pent[Math.max(0, Math.min(pent.length - 1, Math.round(step)))];
      tone(a, {freq: NOTE(note), type: 'sine', len: big ? .28 : .13, level: big ? .11 : .07});
      if (big) tone(a, {freq: NOTE(note + 12), type: 'triangle', at: .035, len: .22, level: .06});
    },
    // Board, card, roguelike & puzzle tactile foley (v1.1.28)
    stone: a => {
      noise(a, {freq: 2600, len: .028, level: .26, q: 2.6});
      tone(a, {freq: 520, to: 210, type: 'triangle', len: .055, level: .11});
    },
    flipDisc: (a, {step = 0} = {}) => {
      const f = 440 + Math.min(8, Math.max(0, step)) * 45;
      noise(a, {freq: 2200, len: .022, level: .16, q: 2.0});
      tone(a, {freq: f, to: f * 1.28, type: 'sine', len: .065, level: .08});
    },
    chessMove: a => {
      noise(a, {freq: 1200, len: .032, level: .24, q: 1.8});
      tone(a, {freq: 260, to: 150, type: 'triangle', len: .065, level: .13});
    },
    chessCap: a => {
      noise(a, {freq: 820, len: .065, level: .36, q: 1.2});
      tone(a, {freq: 195, to: 92, type: 'triangle', len: .1, level: .16});
      tone(a, {freq: 480, to: 290, type: 'sine', at: .015, len: .06, level: .06});
    },
    check: a => {
      noise(a, {freq: 3400, len: .02, level: .14, q: 3.0});
      notes(a, [81, 88], {type: 'triangle', gap: .075, len: .16, level: .115});
      tone(a, {freq: NOTE(93), type: 'sine', at: .075, len: .14, level: .05});
    },
    xqMove: a => {
      noise(a, {freq: 1450, len: .035, level: .3, q: 2.0});
      tone(a, {freq: 310, to: 175, type: 'triangle', len: .075, level: .15});
      tone(a, {freq: 680, to: 420, type: 'sine', len: .035, level: .06});
    },
    xqCap: a => {
      noise(a, {freq: 980, len: .07, level: .42, q: 1.3});
      tone(a, {freq: 240, to: 105, type: 'triangle', len: .12, level: .18});
      tone(a, {freq: 620, to: 320, type: 'sine', at: .01, len: .07, level: .08});
    },
    c4Drop: a => {
      noise(a, {freq: 1650, len: .028, level: .2, q: 2.2});
      tone(a, {freq: 380, to: 220, type: 'sine', len: .07, level: .11});
      tone(a, {freq: 260, to: 190, type: 'triangle', at: .075, len: .05, level: .07});
    },
    vanish: a => {
      tone(a, {freq: 780, to: 310, type: 'sine', len: .14, level: .09});
      tone(a, {freq: 1180, to: 620, type: 'triangle', at: .02, len: .11, level: .05});
      noise(a, {freq: 3600, len: .045, level: .13, q: 2.2});
    },
    deal: a => {
      noise(a, {freq: 2900, len: .042, level: .2, q: .9});
      tone(a, {freq: 420, to: 680, type: 'triangle', len: .035, level: .045});
    },
    chip: a => {
      noise(a, {freq: 4400, len: .018, level: .18, q: 3.8});
      tone(a, {freq: 1850, to: 2240, type: 'sine', len: .055, level: .065});
      tone(a, {freq: 2640, type: 'sine', at: .022, len: .05, level: .045});
    },
    blackjack: a => notes(a, [72, 76, 79, 84, 88, 91], {type: 'triangle', gap: .055, len: .22, level: .1}),
    reel: a => {
      noise(a, {freq: 2400, len: .02, level: .18, q: 2.6});
      tone(a, {freq: 540, to: 360, type: 'square', len: .03, level: .035});
    },
    jackpot: a => notes(a, [76, 81, 84, 88, 93, 96], {type: 'sine', gap: .05, len: .19, level: .09}),
    combo: (a, {step = 1} = {}) => {
      const pent = [64, 67, 69, 72, 74, 76, 79, 81, 84, 86, 88];
      const base = pent[Math.max(0, Math.min(pent.length - 3, Math.floor(step)))];
      notes(a, [base, base + 4, base + 7], {type: 'triangle', gap: .045, len: .15, level: .085});
    },
    undo: a => tone(a, {freq: 520, to: 340, type: 'triangle', len: .08, level: .07}),
    clear: a => notes(a, [72, 76, 79, 83, 88], {type: 'sine', gap: .055, len: .24, level: .095}),
    connect: (a, {step = 0} = {}) => {
      const pent = [67, 69, 72, 74, 76, 79, 81, 84, 86];
      const n = pent[Math.max(0, Math.min(pent.length - 1, Math.floor(step)))];
      tone(a, {freq: NOTE(n), type: 'sine', len: .14, level: .09});
      tone(a, {freq: NOTE(n + 7), type: 'triangle', at: .035, len: .15, level: .065});
    },
    pencil: a => {
      noise(a, {freq: 3600, len: .018, level: .12, q: 2.2});
      tone(a, {freq: 1120, type: 'sine', len: .025, level: .04});
    },
    warn: a => notes(a, [62, 58], {type: 'triangle', gap: .07, len: .11, level: .085}),
    // Rich arcade, dungeon, survivor, ballz, match3, naval & board foley (v1.1.32)
    select: a => {
      noise(a, {freq: 2200, len: .016, level: .13, q: 2.6});
      tone(a, {freq: 680, to: 840, type: 'triangle', len: .04, level: .065});
    },
    castle: a => {
      noise(a, {freq: 1200, len: .028, level: .22, q: 1.8});
      tone(a, {freq: 250, to: 150, type: 'triangle', len: .06, level: .12});
      noise(a, {freq: 1420, at: .085, len: .03, level: .24, q: 1.8});
      tone(a, {freq: 310, to: 185, type: 'triangle', at: .085, len: .065, level: .13});
    },
    promote: a => {
      notes(a, [72, 76, 79, 84], {type: 'triangle', gap: .055, len: .18, level: .095});
      tone(a, {freq: NOTE(96), type: 'sine', at: .17, len: .22, level: .065});
    },
    checkmate: (a, {win = true} = {}) => {
      if (win) {
        notes(a, [60, 67, 72, 76, 79, 84], {type: 'triangle', gap: .06, len: .28, level: .105});
        tone(a, {freq: NOTE(91), type: 'sine', at: .3, len: .34, level: .07});
      } else {
        notes(a, [64, 60, 57, 52], {type: 'triangle', gap: .11, len: .26, level: .1});
        tone(a, {freq: NOTE(45), type: 'sine', at: .33, len: .32, level: .09});
      }
    },
    streak: (a, {step = 1} = {}) => {
      const shift = Math.min(7, Math.max(0, Math.floor(step) - 1));
      notes(a, [72 + shift, 76 + shift, 79 + shift, 84 + shift], {type: 'triangle', gap: .055, len: .2, level: .1});
    },
    // Dungeon / Card (scoundrel)
    sword: a => {
      noise(a, {freq: 3200, len: .055, level: .28, q: 1.4});
      tone(a, {freq: 1480, to: 520, type: 'triangle', len: .085, level: .095});
      tone(a, {freq: 2240, to: 980, type: 'sine', at: .012, len: .07, level: .06});
    },
    equip: a => {
      noise(a, {freq: 4200, len: .03, level: .18, q: 3.0});
      notes(a, [76, 83, 88], {type: 'sine', gap: .042, len: .12, level: .08});
    },
    potion: a => {
      tone(a, {freq: 520, to: 780, type: 'sine', at: 0, len: .075, level: .09});
      tone(a, {freq: 660, to: 990, type: 'sine', at: .06, len: .08, level: .09});
      tone(a, {freq: 880, to: 1320, type: 'triangle', at: .12, len: .12, level: .085});
    },
    punch: a => {
      noise(a, {freq: 540, len: .075, level: .36, q: .9});
      tone(a, {freq: 195, to: 62, type: 'triangle', len: .11, level: .16});
    },
    flee: a => {
      noise(a, {freq: 1650, len: .05, level: .15, q: 1.1});
      noise(a, {freq: 2300, at: .065, len: .055, level: .14, q: 1.2});
      tone(a, {freq: 540, to: 290, type: 'sine', len: .13, level: .075});
    },
    roomClear: a => notes(a, [67, 71, 74, 79], {type: 'sine', gap: .045, len: .16, level: .085}),
    // Survivor bullet-heaven
    shoot: a => {
      tone(a, {freq: 1080, to: 540, type: 'sine', len: .045, level: .042});
      noise(a, {freq: 3800, len: .016, level: .06, q: 2.4});
    },
    xp: (a, {combo = 0} = {}) => {
      const pent = [79, 81, 84, 86, 88, 91, 93, 96];
      const n = pent[Math.max(0, Math.min(pent.length - 1, Math.floor(combo) % pent.length))];
      tone(a, {freq: NOTE(n), to: NOTE(n + 5), type: 'sine', len: .075, level: .068});
    },
    zap: a => {
      noise(a, {freq: 4200, len: .05, level: .24, q: 2.0});
      tone(a, {freq: 2200, to: 620, type: 'sawtooth', len: .075, level: .05});
      tone(a, {freq: 1450, to: 420, type: 'square', at: .035, len: .055, level: .038});
    },
    nova: a => {
      noise(a, {freq: 1500, len: .14, level: .18, q: 1.0});
      tone(a, {freq: 260, to: 720, type: 'sine', len: .14, level: .095});
      tone(a, {freq: 720, to: 210, type: 'triangle', at: .08, len: .16, level: .07});
    },
    levelUp: a => {
      notes(a, [72, 76, 79, 84, 88], {type: 'triangle', gap: .055, len: .22, level: .1});
      tone(a, {freq: NOTE(96), type: 'sine', at: .22, len: .26, level: .065});
    },
    bossWarn: a => {
      tone(a, {freq: 138, to: 112, type: 'sawtooth', at: 0, len: .24, level: .085});
      tone(a, {freq: 138, to: 104, type: 'sawtooth', at: .28, len: .3, level: .09});
      noise(a, {freq: 260, at: .02, len: .22, level: .2, q: .8});
    },
    bossDown: a => {
      noise(a, {freq: 220, len: .35, level: .42, q: .6});
      notes(a, [67, 72, 76, 79, 84, 91], {type: 'triangle', gap: .06, len: .26, level: .11});
    },
    // Ballz brick-breaker
    launch: a => {
      tone(a, {freq: 290, to: 660, type: 'triangle', len: .075, level: .085});
      noise(a, {freq: 2400, len: .022, level: .12, q: 1.8});
    },
    brickHit: (a, {combo = 0} = {}) => {
      const pent = [67, 69, 72, 74, 76, 79, 81, 84, 86, 88, 91];
      const n = pent[Math.max(0, Math.min(pent.length - 1, Math.floor(combo)))];
      tone(a, {freq: NOTE(n), to: NOTE(n + 2), type: 'triangle', len: .055, level: .078});
      tone(a, {freq: NOTE(n + 12), type: 'sine', len: .03, level: .035});
    },
    brickBreak: a => {
      noise(a, {freq: 3100, len: .048, level: .24, q: 1.6});
      tone(a, {freq: 1260, to: 640, type: 'triangle', len: .075, level: .085});
      tone(a, {freq: 420, to: 210, type: 'sine', len: .06, level: .075});
    },
    plusBall: a => {
      notes(a, [79, 86], {type: 'sine', gap: .045, len: .11, level: .088});
      tone(a, {freq: NOTE(91), type: 'triangle', at: .08, len: .09, level: .05});
    },
    recall: a => tone(a, {freq: 1180, to: 300, type: 'triangle', len: .12, level: .075}),
    // Match-3 gem workshop
    gemSwap: a => {
      tone(a, {freq: 620, to: 940, type: 'sine', len: .065, level: .075});
      noise(a, {freq: 3200, len: .025, level: .09, q: 2.2});
    },
    gemBad: a => {
      tone(a, {freq: 290, to: 210, type: 'triangle', at: 0, len: .065, level: .085});
      tone(a, {freq: 230, to: 175, type: 'triangle', at: .07, len: .07, level: .08});
    },
    gemClear: (a, {combo = 1} = {}) => {
      const pent = [69, 72, 74, 76, 79, 81, 84, 86, 88, 91];
      const base = pent[Math.max(0, Math.min(pent.length - 3, Math.floor(combo) - 1))];
      notes(a, [base, base + 4, base + 7], {type: 'sine', gap: .038, len: .17, level: .092});
      tone(a, {freq: NOTE(base + 12), type: 'triangle', at: .075, len: .15, level: .055});
    },
    stripe: a => {
      noise(a, {freq: 3600, len: .11, level: .2, q: 1.5});
      tone(a, {freq: 1620, to: 460, type: 'triangle', len: .12, level: .09});
      tone(a, {freq: 780, to: 1860, type: 'sine', at: .04, len: .11, level: .07});
    },
    bomb: a => {
      noise(a, {freq: 240, len: .26, level: .46, q: .7});
      tone(a, {freq: 135, to: 42, type: 'sine', len: .24, level: .15});
      notes(a, [84, 88, 91], {type: 'sine', gap: .03, len: .11, level: .05});
    },
    rainbow: a => {
      notes(a, [72, 76, 79, 83, 86, 91, 96], {type: 'sine', gap: .038, len: .22, level: .095});
      noise(a, {freq: 4200, len: .14, level: .14, q: 2.0});
    },
    stageClear: a => notes(a, [72, 76, 79, 84, 83, 88, 91], {type: 'triangle', gap: .058, len: .22, level: .1}),
    record: a => notes(a,[72,76,79,84,88,91],{type:'triangle',gap:.068,len:.23,level:.1}),
    blade: (a,{force=.5}={}) => noise(a,{freq:800+force*3400,len:.12,q:.75,level:.05+force*.08}),
    melon: (a,{combo=1}={}) => {
      noise(a,{freq:720,len:.14,q:.65,level:.36});
      tone(a,{freq:240+Math.min(combo,8)*24,to:74,len:.13,level:.16});
      noise(a,{freq:3400,len:.045,level:.17});
    },
    crunch: (a,{combo=1}={}) => {
      for (let i=0;i<3;i++) noise(a,{freq:3200+i*670,at:i*.019,len:.038,level:.24,q:1.8});
      tone(a,{freq:650+Math.min(8,combo)*72,to:370,len:.068,level:.08});
    },
    juice: (a,{combo=1}={}) => {
      noise(a,{freq:2700,len:.09,q:.8,level:.27});
      for(let i=0;i<3;i++)tone(a,{freq:220+170*i,to:510+Math.min(7,combo)*80+90*i,at:i*.025,len:.058,level:.06});
    },
    rattle: a => {
      for(let i=0;i<6;i++)noise(a,{freq:1400+i%3*620,at:i*.039,len:.034,q:3,level:.3});
    },
    dawn: a => notes(a,[74,81,86,85],{type:'sine',gap:.098,len:.28,level:.07}),
    midnight: a => notes(a,[56,51,44],{type:'triangle',gap:.15,len:.35,level:.085}),
    hammer: a => {
      noise(a,{freq:470,len:.1,level:.4});
      tone(a,{freq:210,to:100,len:.08,type:'triangle'});
      tone(a,{freq:1250,at:.09,len:.23,level:.048});
    },
    cue: (a, {power = .6} = {}) => {
      const k = Math.max(.35, Math.min(1.15, Number(power) || .6));
      noise(a, {freq: 1450 + k * 650, len: .038, level: .28 * k, q: 1.7});
      tone(a, {freq: 460 + k * 140, to: 165, type: 'triangle', len: .065, level: .13 * k});
      tone(a, {freq: 1850, to: 1120, type: 'sine', len: .024, level: .06 * k});
    },
    clack: (a, {force = .6} = {}) => {
      const k = Math.max(.25, Math.min(1.2, Number(force) || .6));
      noise(a, {freq: 3400, len: .022, level: .26 * k, q: 2.8});
      tone(a, {freq: 2680, to: 2150, type: 'sine', len: .034, level: .105 * k});
      tone(a, {freq: 4460, to: 3680, type: 'triangle', len: .022, level: .058 * k});
      tone(a, {freq: 980, to: 620, type: 'triangle', len: .028, level: .065 * k});
    },
    cushion: (a, {force = .5} = {}) => {
      const k = Math.max(.2, Math.min(1, Number(force) || .5));
      noise(a, {freq: 520, len: .055, level: .18 * k, q: 1.1});
      tone(a, {freq: 175, to: 88, type: 'sine', len: .075, level: .11 * k});
    },
    sink: a => {
      noise(a, {freq: 420, len: .09, level: .26, q: .9});
      noise(a, {freq: 620, at: .065, len: .075, level: .2, q: 1.2});
      tone(a, {freq: 310, to: 180, type: 'triangle', len: .08, level: .1});
      notes(a, [62, 57, 52], {type: 'sine', gap: .055, len: .12, level: .085});
    },
    tile: a => {noise(a,{freq:1600,len:.042,q:2,level:.3});tone(a,{freq:740,to:480,at:.025,len:.035});},
    rail: a => notes(a,[76,83],{type:'sine',gap:.086,len:.2,level:.065}),
    // Hardcore handheld & strategy board foley (v1.1.34)
    ledKey: (a, {step = 0} = {}) => {
      const scale = [69, 71, 74, 76, 79, 81, 84];
      const n = scale[Math.abs(Math.floor(step)) % scale.length];
      noise(a, {freq: 3600, len: .018, level: .18, q: 3.0});
      tone(a, {freq: NOTE(n), type: 'sine', len: .085, level: .085});
      tone(a, {freq: NOTE(n + 12), type: 'triangle', at: .01, len: .05, level: .035});
    },
    dialConfirm: a => {
      noise(a, {freq: 1200, len: .028, level: .26, q: 2.2});
      tone(a, {freq: 320, to: 190, type: 'triangle', len: .055, level: .13});
      tone(a, {freq: 760, to: 1080, type: 'sine', at: .022, len: .065, level: .075});
    },
    clueReveal: (a, {exact = 0, misplaced = 0} = {}) => {
      const ex = Math.min(5, Math.max(0, Math.floor(exact)));
      const mi = Math.min(5, Math.max(0, Math.floor(misplaced)));
      let at = 0;
      for (let i = 0; i < ex; i++) {
        tone(a, {freq: NOTE(81 + i * 2), type: 'sine', at, len: .11, level: .09});
        tone(a, {freq: NOTE(93 + i * 2), type: 'triangle', at: at + .012, len: .075, level: .04});
        at += .065;
      }
      for (let i = 0; i < mi; i++) {
        tone(a, {freq: NOTE(74 + i), type: 'triangle', at, len: .075, level: .065});
        at += .055;
      }
      if (!ex && !mi) notes(a, [57, 53], {type: 'triangle', gap: .07, len: .1, level: .075});
    },
    vaultUnlock: a => {
      noise(a, {freq: 1400, len: .035, level: .24, q: 2.4});
      notes(a, [72, 76, 79, 84, 88, 91], {type: 'sine', gap: .05, len: .22, level: .095});
      tone(a, {freq: NOTE(96), type: 'triangle', at: .26, len: .3, level: .07});
    },
    woodSlide: (a, {heavy = false} = {}) => {
      noise(a, {freq: heavy ? 780 : 1280, len: heavy ? .065 : .045, level: heavy ? .26 : .2, q: 1.7});
      tone(a, {freq: heavy ? 220 : 340, to: heavy ? 145 : 230, type: 'triangle', len: heavy ? .09 : .06, level: heavy ? .14 : .11});
      tone(a, {freq: heavy ? 460 : 690, to: heavy ? 320 : 510, type: 'sine', at: .028, len: .035, level: .05});
    },
    cubeTurn: (a, {step = 0} = {}) => {
      const f = 520 + (Math.abs(Math.floor(step)) % 5) * 65;
      noise(a, {freq: 2800, len: .028, level: .22, q: 2.2});
      tone(a, {freq: f, to: f * 1.24, type: 'triangle', len: .055, level: .08});
      noise(a, {freq: 4100, at: .03, len: .018, level: .16, q: 3.1});
    },
    ledPulse: (a, {state = 1, step = 0} = {}) => {
      const base = 67 + (Math.abs(Math.floor(step)) % 8) * 2;
      if (state === 0) {
        tone(a, {freq: NOTE(base), to: NOTE(base - 5), type: 'sine', len: .08, level: .075});
      } else if (state === 2) {
        tone(a, {freq: NOTE(base + 4), type: 'sine', len: .14, level: .09});
        tone(a, {freq: NOTE(base + 11), type: 'triangle', at: .018, len: .12, level: .06});
      } else {
        tone(a, {freq: NOTE(base + 2), type: 'sine', len: .12, level: .085});
        tone(a, {freq: NOTE(base + 14), type: 'sine', at: .015, len: .08, level: .04});
      }
      noise(a, {freq: 3200, len: .015, level: .11, q: 2.8});
    },
    wallDrop: a => {
      noise(a, {freq: 720, len: .055, level: .32, q: 1.5});
      tone(a, {freq: 210, to: 98, type: 'triangle', len: .11, level: .16});
      tone(a, {freq: 480, to: 260, type: 'sine', at: .018, len: .05, level: .065});
    },
    pawnJump: a => {
      tone(a, {freq: 380, to: 660, type: 'triangle', len: .075, level: .095});
      tone(a, {freq: 540, to: 290, type: 'triangle', at: .07, len: .07, level: .1});
      noise(a, {freq: 1900, at: .08, len: .024, level: .18, q: 2.2});
    },
    hexPlace: (a, {side = 1} = {}) => {
      const base = side === 1 ? 74 : 79;
      noise(a, {freq: 3100, len: .02, level: .2, q: 3.0});
      tone(a, {freq: NOTE(base), to: NOTE(base - 2), type: 'sine', len: .09, level: .1});
      tone(a, {freq: NOTE(base + 12), type: 'triangle', at: .01, len: .055, level: .045});
    },
    hexSwap: a => notes(a, [74, 79, 86, 83], {type: 'sine', gap: .05, len: .16, level: .09}),
    hintPing: a => {
      tone(a, {freq: NOTE(83), type: 'sine', len: .14, level: .08});
      tone(a, {freq: NOTE(90), type: 'triangle', at: .065, len: .18, level: .075});
    },
    // Battleship naval combat
    shipPlace: a => {
      noise(a, {freq: 2100, len: .028, level: .24, q: 2.2});
      tone(a, {freq: 330, to: 185, type: 'triangle', len: .065, level: .12});
    },
    radar: a => {
      tone(a, {freq: 1318, type: 'sine', at: 0, len: .26, level: .09});
      tone(a, {freq: 1318, type: 'sine', at: .17, len: .22, level: .038});
    },
    cannon: a => {
      noise(a, {freq: 620, len: .08, level: .3, q: .9});
      tone(a, {freq: 175, to: 58, type: 'triangle', len: .1, level: .14});
    },
    splash: a => {
      noise(a, {freq: 980, len: .11, level: .22, q: 1.0});
      noise(a, {freq: 1780, at: .045, len: .09, level: .16, q: 1.3});
      tone(a, {freq: 420, to: 250, type: 'sine', at: .02, len: .065, level: .075});
      tone(a, {freq: 320, to: 620, type: 'sine', at: .08, len: .06, level: .055});
    },
    shipHit: a => {
      noise(a, {freq: 480, len: .18, level: .42, q: .8});
      noise(a, {freq: 2100, at: .02, len: .09, level: .24, q: 1.4});
      tone(a, {freq: 130, to: 46, type: 'triangle', len: .2, level: .16});
    },
    shipSink: a => {
      noise(a, {freq: 180, len: .42, level: .55, q: .6});
      tone(a, {freq: 100, to: 34, type: 'sine', len: .42, level: .16});
      notes(a, [64, 59, 55, 50], {type: 'sine', gap: .075, len: .14, level: .075});
    },
    hullHit: a => {
      noise(a, {freq: 520, len: .14, level: .34, q: .9});
      tone(a, {freq: 185, to: 85, type: 'sawtooth', len: .16, level: .08});
      notes(a, [69, 64], {type: 'triangle', gap: .07, len: .11, level: .08});
    },
  };
  const THROTTLE_S = {
    blade: .105, melon: .045, crunch: .045, juice: .045, clack: .035, cushion: .045, tile: .05, rail: .085, ledKey: .025, cubeTurn: .035, ledPulse: .025, woodSlide: .04, hexPlace: .03,
    coin: .028, bounce: .025, brick: .028, pop: .025, merge: .03, chime: .025, flipDisc: .03, deal: .03, chip: .03,
    reel: .03, pencil: .025, tap: .025, connect: .03, select: .025, shoot: .075, xp: .04, brickHit: .026, brickBreak: .035,
  };
  return {
    unlock() {
      if (gestureUnlocked && audio && audio.state === 'running') return;
      const a = ready();
      if (!a || gestureUnlocked && a.state === 'running') return;
      try {
        const silent = a.createBufferSource();
        silent.buffer = a.createBuffer(1, 1, 22050); silent.connect(a.destination);
        silent.onended = () => { try { silent.disconnect?.(); } catch { /* ignore */ } };
        silent.start();
        gestureUnlocked = true;
      } catch { /* resume alone is enough on browsers without a buffer source */ }
    },
    play(name, options) {
      const a = ready();
      if (!a || !SOUNDS[name]) return;
      const minGap = THROTTLE_S[name];
      if (minGap && a.currentTime > 0) {
        const prev = lastAt[name] ?? -1;
        if (a.currentTime - prev < minGap) return;
        lastAt[name] = a.currentTime;
      }
      try { output = lane(Number(options?.pan) || 0); SOUNDS[name](a, options); } catch { /* a sound is never worth an error */ }
    },
    get mix() { return {volume, ambient, light}; },
    configure(next) {
      if (Number.isFinite(next.volume)) volume = Math.max(0, Math.min(1, next.volume));
      if (typeof next.ambient === 'boolean') ambient = next.ambient;
      if (typeof next.light === 'boolean') light = next.light;
      if (bus) bus.gain.value = volume;
      if (active && ambient && on) ready();
      updateBed();
      try { win.localStorage.setItem(configKey, JSON.stringify({volume, ambient, light})); } catch {}
    },
    active(value) { active = !!value; updateBed(); },
    get on() { return on; },
    set on(value) { on = !!value; updateBed(); try { win.localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* this visit only */ } if (!on) audio?.suspend?.().catch(() => {}); },
    close() { active = false; updateBed(); lanes.clear(); bus = output = null; audio?.close?.().catch(() => {}); audio = null; noiseBuffer = null; gestureUnlocked = false; },
  };
}
