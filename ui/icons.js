// Icons for the phone UI. Desktop glyphs are drawn on a 64x64 grid: currentColor is the
// main shape, --t2 the tile's deep colour and --tac its accent colour.

const gear = (() => {
  let teeth = '';
  for (let k = 0; k < 8; k++) teeth += `<rect x="28" y="8" width="8" height="11" rx="2" transform="rotate(${k * 45} 32 32)"/>`;
  return `<circle cx="32" cy="32" r="15"/>${teeth}<circle cx="32" cy="32" r="6" fill="var(--tac)"/>`;
})();

const GLYPHS = {
  bookshelf: '<rect x="9" y="12" width="12" height="39" rx="2"/><rect x="25" y="8" width="12" height="43" rx="2"/><path d="m40 15 9-3 11 36-10 3z" fill="var(--tac)"/><path d="M6 55h54M13 21h4M29 17h4" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>',
  story: '<rect x="8" y="21" width="48" height="33" rx="6"/><path d="M8 21 10 11a4 4 0 0 1 4-3h36a4 4 0 0 1 4 3l2 10z" fill="var(--tac)"/><path d="M18 8l-5 13M31 8l-5 13M44 8l-5 13" stroke="var(--t2)" stroke-width="3.2" stroke-linecap="round"/><path d="M16 32h22M16 40h30M16 47h16" stroke="var(--t2)" stroke-width="3" stroke-linecap="round"/>',
  journal: '<rect x="12" y="8" width="40" height="48" rx="7"/><path d="M20 8v48" stroke="var(--t2)" stroke-width="3.2"/><path d="M40 8h8v17l-4-3.5-4 3.5z" fill="var(--tac)"/><path d="M36 27c1 4.2 2.4 5.6 6.6 6.6-4.2 1-5.6 2.4-6.6 6.6-1-4.2-2.4-5.6-6.6-6.6 4.2-1 5.6-2.4 6.6-6.6z" fill="var(--t2)"/><path d="M27 45h16" stroke="var(--t2)" stroke-width="3" stroke-linecap="round"/>',
  indie: '<g transform="translate(0 -2)"><path d="M18 24h28c6 0 10 5 11 11l3 15c1 6-5 9-9 5l-9-9H22l-9 9c-4 4-10 1-9-5l3-15c1-6 5-11 11-11z"/><path d="M18 30v12M12 36h12" fill="none" stroke="var(--t2)" stroke-width="4" stroke-linecap="round"/><circle cx="43" cy="32" r="3" fill="var(--tac)"/><circle cx="50" cy="39" r="3" fill="var(--tac)"/><path d="m34 5 2.4 6.6L43 14l-6.6 2.4L34 23l-2.4-6.6L25 14l6.6-2.4z" fill="var(--tac)"/><path d="m16 8 1.2 3.8L21 13l-3.8 1.2L16 18l-1.2-3.8L11 13l3.8-1.2z"/></g>',
  logs: '<rect x="7" y="10" width="50" height="44" rx="7"/><path d="m17 23 8 7-8 7M32 39h14" fill="none" stroke="var(--t2)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="48" cy="19" r="3" fill="var(--tac)"/>',
  assistant: '<path d="M9 12h46v33H32L19 55V45H9z"/><path d="M23 26v5M41 26v5M27 36q5 4 10 0" fill="none" stroke="var(--t2)" stroke-width="3" stroke-linecap="round"/><path d="M48 5l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="var(--tac)"/>',
  roles: '<path d="M14 57c1-10 8-15 18-15s17 5 18 15z"/><circle cx="32" cy="28" r="13"/><path d="M31 15c-1-5 2-9 7-9-3 2-4 5-3 9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M25 29q2.5-3 5 0M34 29q2.5-3 5 0" fill="none" stroke="var(--t2)" stroke-width="2.2" stroke-linecap="round"/><ellipse cx="24" cy="34" rx="3" ry="1.8" fill="var(--tac)"/><ellipse cx="40" cy="34" rx="3" ry="1.8" fill="var(--tac)"/>',
  engines: '<rect x="23" y="8" width="18" height="30" rx="9"/><path d="M16 30a16 16 0 0 0 32 0M32 46v9M24 55h16" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><path d="M52 15q4 5 0 10M57 11q7 9 0 18" fill="none" stroke="var(--tac)" stroke-width="3" stroke-linecap="round"/>',
  presets: '<rect x="14" y="9" width="36" height="46" rx="6"/><path d="M21 25h22M21 33h22M21 41h14" stroke="var(--t2)" stroke-width="3" stroke-linecap="round"/><path d="M39 9h8v16l-4-3-4 3z" fill="var(--tac)"/>',
  library: '<rect x="8" y="15" width="48" height="34" rx="6"/><rect x="15" y="21" width="34" height="14" rx="7" fill="var(--t2)"/><circle cx="23" cy="28" r="4"/><circle cx="41" cy="28" r="4"/><path d="M19 49l4-7h18l4 7z" fill="var(--tac)"/>',
  gallery: '<g transform="rotate(-8 32 32)"><rect x="12" y="9" width="40" height="47" rx="4"/><rect x="17" y="14" width="30" height="28" rx="2" fill="var(--t2)"/><circle cx="39" cy="21" r="4" fill="var(--tac)"/><path d="M17 42l10-12 8 8 5-5 7 9z"/></g>',
  notes: '<rect x="13" y="9" width="38" height="47" rx="6"/><path d="M13 15a6 6 0 0 1 6-6h26a6 6 0 0 1 6 6v6H13z" fill="var(--tac)"/><path d="M20 31h24M20 39h24M20 47h14" stroke="var(--t2)" stroke-width="2.5" stroke-linecap="round" opacity=".6"/>',
  listen: '<path d="M14 38v-6a18 18 0 0 1 36 0v6" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><rect x="9" y="34" width="13" height="21" rx="6.5"/><rect x="42" y="34" width="13" height="21" rx="6.5"/><path d="M51 3c.7 3.4 1.6 4.3 5 5-3.4.7-4.3 1.6-5 5-.7-3.4-1.6-4.3-5-5 3.4-.7 4.3-1.6 5-5z" fill="var(--tac)"/>',
  settings: gear,
  browser: '<circle cx="32" cy="32" r="23"/><ellipse cx="32" cy="32" rx="10" ry="22" fill="none" stroke="var(--t2)" stroke-width="3"/><path d="M10 32h44" stroke="var(--t2)" stroke-width="3"/><circle cx="44" cy="32" r="5" fill="var(--tac)"/>',
  draw: '<rect x="8" y="10" width="40" height="44" rx="5"/><path d="M13 44l10-12 7 8 5-6 9 10z" fill="var(--t2)"/><circle cx="38" cy="21" r="4" fill="var(--tac)"/><path d="M40 52 58 18l4 3-17 35-6 2z" fill="currentColor" stroke="var(--t2)" stroke-width="2.5" stroke-linejoin="round"/>',
  wave: '<path d="M10 28v8M18 20v24M26 12v40M34 22v20M42 16v32M50 26v12" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><path d="M56 6c.6 2.8 1.3 3.5 4 4-2.7.6-3.4 1.3-4 4-.6-2.7-1.3-3.4-4-4 2.7-.5 3.4-1.2 4-4z" fill="var(--tac)"/>',
  star: '<path d="m32 7 7.4 15 16.6 2.4-12 11.7 2.8 16.5L32 44.8l-14.8 7.8L20 36.1 8 24.4l16.6-2.4z"/><circle cx="26" cy="30" r="2.4" fill="var(--t2)"/><circle cx="38" cy="30" r="2.4" fill="var(--t2)"/><ellipse cx="23" cy="36" rx="3" ry="1.6" fill="var(--tac)"/><ellipse cx="41" cy="36" rx="3" ry="1.6" fill="var(--tac)"/>',
  // A palette with a brush.
  paint: '<path d="M32 7C17 7 6 17 6 30c0 12 10 21 22 21 4 0 6-2 6-5 0-2-1-3-1-5 0-3 2-5 5-5h6c8 0 14-5 14-13C58 13 46 7 32 7z"/><circle cx="19" cy="27" r="4" fill="var(--tac)"/><circle cx="27" cy="17" r="4" fill="var(--t2)"/><circle cx="40" cy="17" r="4" fill="var(--tac)"/>',
  // A game pad: the cross on the left, two buttons on the right.
  games: '<rect x="6" y="18" width="52" height="30" rx="15"/><path d="M19 26v14M12 33h14" stroke="var(--t2)" stroke-width="4.5" stroke-linecap="round"/><circle cx="42" cy="29" r="3.6" fill="var(--tac)"/><circle cx="49" cy="36" r="3.6" fill="var(--tac)"/>',
  // An open picture book: two pages, a picture on the left, a ribbon.
  picbook: '<path d="M32 16C24 11 15 10 6 12v38c9-2 18-1 26 4 8-5 17-6 26-4V12c-9-2-18-1-26 4z"/><path d="M32 16v38" stroke="var(--t2)" stroke-width="3"/><path d="M11 38l6-8 5 5 4-4 3 7z" fill="var(--t2)"/><circle cx="20" cy="22" r="3" fill="var(--tac)"/><path d="M38 22h14M38 29h14M38 36h10" stroke="var(--t2)" stroke-width="2.6" stroke-linecap="round"/><path d="M45 8v14l3-3 3 3V8z" fill="var(--tac)"/>',
  // A shirt on a hanger (its bar seen across the shoulders), a pocket in the accent. The hook curls round the middle line
  // (one curling off to the right made the icon look tilted), and the whole sits so its ink centres like the others'
  // (promo/wall/capture/audit/icon_balance.py).
  wardrobe: '<path d="M32 16v-4a3.6 3.6 0 1 0-3.6-3.6" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/><path d="M26 16 16 19 6 28l6.5 7.5 4.5-3.8V52h30V31.7l4.5 3.8L58 28l-10-9-10-3q-6 7-12 0z" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><path d="M26 16q6 7 12 0" fill="none" stroke="var(--t2)" stroke-width="3" stroke-linecap="round"/><rect x="36" y="34" width="7" height="7" rx="2" fill="var(--tac)"/><path d="M32 14.6 14.5 22.5M32 14.6l17.5 7.9" fill="none" stroke="var(--t2)" stroke-width="2.4" stroke-linecap="round"/>',
  // A page being written, a sparkle on its corner; page and sparkle together centred.
  generator: '<rect x="13" y="10" width="36" height="44" rx="7"/><path d="M21 25h20M21 33h20M21 41h12" stroke="var(--t2)" stroke-width="3.2" stroke-linecap="round"/><path d="M50 3c1.2 6.6 3.4 8.8 10 10-6.6 1.2-8.8 3.4-10 10-1.2-6.6-3.4-8.8-10-10 6.6-1.2 8.8-3.4 10-10z" fill="var(--tac)"/>',
  // An account book with a coin on it.
  ledger: '<rect x="12" y="7" width="40" height="50" rx="6"/><path d="M20 7v50" stroke="var(--t2)" stroke-width="3"/><path d="M27 20h18M27 29h18M27 38h7" stroke="var(--t2)" stroke-width="3.2" stroke-linecap="round"/><circle cx="46" cy="46" r="10" fill="var(--tac)"/><path d="M42 41l4 5 4-5M46 46v6M42.5 48h7" fill="none" stroke="var(--t2)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  // A scene with someone in it and a text box over it.
  vn: '<rect x="7" y="8" width="50" height="46" rx="7"/><circle cx="32" cy="23" r="8" fill="var(--t2)"/><path d="M19 41c2-7 7-10 13-10s11 3 13 10z" fill="var(--t2)"/><rect x="11" y="37" width="42" height="13" rx="4" fill="var(--tac)"/><path d="M16 43.5h20" stroke="var(--t2)" stroke-width="2.5" stroke-linecap="round"/><path d="M47 41l2 3 2-3z" fill="var(--t2)"/>',
  music: '<path d="M24 46V14l26-6v32" fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round"/><circle cx="18" cy="46" r="8"/><circle cx="44" cy="40" r="8"/><path d="M24 20l26-6" stroke="var(--tac)" stroke-width="4"/>',
  chat: '<path d="M8 12h34a4 4 0 0 1 4 4v18a4 4 0 0 1-4 4H22l-9 7v-7H8a4 4 0 0 1-4-4V16a4 4 0 0 1 4-4z"/><path d="M50 22h4a4 4 0 0 1 4 4v16a4 4 0 0 1-4 4h-2v6l-8-6H30" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/><circle cx="15" cy="25" r="3" fill="var(--t2)"/><circle cx="25" cy="25" r="3" fill="var(--t2)"/><circle cx="35" cy="25" r="3" fill="var(--t2)"/><ellipse cx="13" cy="31" rx="3" ry="1.7" fill="var(--tac)"/>',
  forum: '<rect x="8" y="10" width="48" height="36" rx="7"/><path d="M18 46v9l11-9z"/><path d="M17 21h20M17 29h30M17 37h14" stroke="var(--t2)" stroke-width="3.5" stroke-linecap="round"/><path d="M45 15c5 3 6 9 3 12-1-3-3-4-5-4 1-3 1-5 2-8z" fill="var(--tac)"/>',
  sounds: '<path d="M8 25h10l15-13v40L18 39H8z"/><path d="M41 23c4 4 4 14 0 18" fill="none" stroke="var(--tac)" stroke-width="4.5" stroke-linecap="round"/><path d="M48 15c8 8 8 26 0 34" fill="none" stroke="var(--t2)" stroke-width="4.5" stroke-linecap="round"/>',
  peek: '<rect x="17" y="6" width="30" height="52" rx="7"/><rect x="21" y="13" width="22" height="34" rx="3" fill="var(--t2)"/><circle cx="38" cy="38" r="10" fill="none" stroke="var(--tac)" stroke-width="4.5"/><path d="M45 45l9 9" stroke="var(--tac)" stroke-width="5.5" stroke-linecap="round"/>',
  sliders: '<path d="M12 18h40M12 32h40M12 46h40" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><circle cx="24" cy="18" r="6" fill="var(--tac)"/><circle cx="42" cy="32" r="6" fill="var(--tac)"/><circle cx="30" cy="46" r="6" fill="var(--tac)"/>'
};

// Glyph keys the backend accepts for custom icons that are drawn as another app's picture.
const GLYPH_ALIASES = {book: 'presets', camera: 'gallery', note: 'notes', person: 'roles', microphone: 'engines', headphones: 'listen'};

export const GLYPH_NAMES = {default: '默认', wave: '声波', book: '书本', music: '音符', camera: '相册', sliders: '滑块', note: '便签', person: '人物', microphone: '麦克风', star: '星星', headphones: '耳机'};

export function glyph(key) {
  const art = GLYPHS[GLYPH_ALIASES[key] || key] || GLYPHS.star;
  return `<svg class="glyph" viewBox="0 0 64 64" fill="currentColor" aria-hidden="true">${art}</svg>`;
}

const LINES = {
  arcorchard: 'M3 13a9 9 0 0 0 18 0H3zm4 1a5 5 0 0 0 10 0M8 8a5 5 0 0 0 8 0V6H8zm4-2q1-4 6-4',
  arcliars: 'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3zM8 8h.1M16 8h.1M12 12h.1M8 16h.1M16 16h.1',
  arcpocket: 'M4 14a7 7 0 1 0 14 0 7 7 0 0 0-14 0zm5-2a2 2 0 1 0 4 0 2 2 0 1 0-4 0zm0 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 3l6 6',
  arcauction: 'M3 20h12M5 17h8M7 8l6-6 7 7-6 6zM10 12l-7 7M10 5l7 7',
  arcdoudizhu: 'M8 6h13v15H8zM5 17 2 5l12-3M14.5 9l4 5-4 4-4-4z',
  arctablemj: 'M7 2h10q3 0 3 3v14q0 3-3 3H7q-3 0-3-3V5q0-3 3-3zm1 6h8v6H8zM12 5v13',
  arcsquad: 'M4 3l4 1 11 13-2 2L4 8zM14 20l6-6m-2 4 3 3M14 9l3-5 4-1-1 5-4 4M4 14l6 6m-7 1 8-8',
  arcoutpost: 'M5 21l2-11-3-3V3h4v3h3V3h3v3h3V3h3v4l-3 3 2 11H5zm2-11h10M10 21v-5a2 2 0 1 1 4 0v5',
  arctides: 'M6 3h12v18H6zM12 6q0 5 4 6-4 1-4 6 0-5-4-6 4-1 4-6z',
  arcnighttown: 'M3 3l6 4h6l6-4-2 12-7 6-7-6zM7 11l2 1m8-1-2 1m-4 4h2',
  arcfuse: 'M14 8a7 7 0 1 0 3 3l2-2-3-3zM17 7l2-3M14 2v1m7 3h1M6 15q0-3 3-4',
  arcrailmap: 'M5 16V6q0-4 7-4t7 4v10q0 2-2 2H7q-2 0-2-2zM5 6h14M5 12h14M8 15h.1M16 15h.1M8 18l-3 4m11-4 3 4',
  arcmastermind: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM7 7h2v2H7zm4 0h2v2h-2zm4 0h2v2h-2zM7 11h2v2H7zm4 0h2v2h-2zm4 0h2v2h-2zM7 16h5M16 16.5a1.5 1.5 0 1 0 0 .01',
  arcklotski: 'M4 3h16v18H4zM8 3h8v8H8zM4 3h4v8H4zm12 0h4v8h-4zM8 11h8v4H8zM4 15h4v4H4zm12 0h4v4h-4z',
  arcloopover: 'M6 6h12v12H6zM10 6v12m4-12v12M6 10h12M6 14h12M12 2l2 2h-4zm0 20l-2-2h4zM2 12l2-2v4zm20 0l-2 2v-4z',
  arclightsout: 'M5 5h4v4H5zm5 0h4v4h-4zm5 0h4v4h-4zM5 10h4v4H5zm5 0h4v4h-4zm5 0h4v4h-4zM5 15h4v4H5zm5 0h4v4h-4zm5 0h4v4h-4z',
  arcquoridor: 'M4 4h16v16H4zM12 7a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM9 14h6M12 11v8M6 12h4M14 16h4',
  archex: 'M12 3l4 2.3v4.6L12 12.2 8 9.9V5.3zM8 11.8l4 2.3v4.6L8 21l-4-2.3v-4.6zM16 11.8l4 2.3v4.6L16 21l-4-2.3v-4.6z',
  games: 'M7 8h10a5 5 0 0 1 5 5v1a3 3 0 0 1-5.4 1.8L15 14H9l-1.6 1.8A3 3 0 0 1 2 14v-1a5 5 0 0 1 5-5zM7 10v4M5 12h4M15.5 11h.01M18 13h.01',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2',
  plus: 'M12 5v14M5 12h14',
  gift: 'M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7C10.5 4 7 3.5 7 6s3 1 5 1m0 0c1.5-3 5-3.5 5-1s-3 1-5 1', wallet: 'M4 7h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 7l12-3v3M15 13.5h2', shop: 'M5 8h14l-1.2 12H6.2zM9 10V6a3 3 0 0 1 6 0v4',
  hanger: 'M9.6 6.2a2.4 2.4 0 1 1 2.4 2.4V10M12 10l-8.6 6.1A1.5 1.5 0 0 0 4.3 18.8h15.4a1.5 1.5 0 0 0 .9-2.7z',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  back: 'm15 5-7 7 7 7', home: 'm3 11 9-8 9 8M6 9v12h12V9M10 21v-7h4v7', close: 'm6 6 12 12M6 18 18 6', add: 'M12 5v14M5 12h14',
  next: 'm9 5 7 7-7 7', down: 'm6 9 6 6 6-6', up: 'm6 15 6-6 6 6', lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z',
  repeat: 'M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4', repeat1: 'M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4M11 10l1.5-1v6',
  shuffle: 'M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5',
  play: 'M7 4.5v15l12.5-7.5z', pause: 'M8 5v14M16 5v14', stop: 'M6.5 6.5h11v11h-11z', prev: 'M6 5v14M19 5 9 12l10 7z', skip: 'M18 5v14M5 5l10 7-10 7z',
  heart: 'M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z', minus: 'M5 12h14',
  star: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  tack: 'M8 3h8M9 3v5l-4 5v2h14v-2l-4-5V3M12 15v6', upload: 'M12 16V5M7 10l5-5 5 5M5 20h14',
  alert: 'M12 8v5M12 16.5v.5M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  wave: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13', refresh: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  eyeClosed: 'M3 10q9 11 18 0M5 13l-2 3m7-1-1 3m6-3 1 3m4-5 2 3', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6', image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5h.01',
  search: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-4.2-4.2', mute: 'M9 5.2A6 6 0 0 1 18 10v3l2 3H9M6 10v3l-2 3h3M10 20a2 2 0 0 0 4 0M3 3l18 18', moments: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3l3.2 6.8M21 12l-6.8 3.2M12 21l-3.2-6.8M3 12l6.8-3.2',
  import: 'M12 4v11M7 10l5 5 5-5M5 20h14', download: 'M12 4v11M7 10l5 5 5-5M5 20h14', share: 'M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2', key: 'M15 7a4 4 0 1 1-3.9 5H4v3H2v-5h9.1A4 4 0 0 1 15 7z', check: 'm5 12 5 5 9-10',
  nfc: 'M8 8a6 6 0 0 1 0 8M11.5 5.5a10 10 0 0 1 0 13M15 3a14 14 0 0 1 0 18', sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  float: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM9 12h.01M15 12h.01', volume: 'M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  spin: 'M12 3a9 9 0 1 0 9 9', music: 'M10 17V4l10-2v13M10 7l10-2M4 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0M14 15a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  sliders: 'M4 7h16M4 17h16M9 4v6M15 14v6', paint: 'M4 20c3 0 4-2 4-4a3 3 0 0 1 3-3l9-9-3-3-9 9a3 3 0 0 1-3 3c-2 0-4 1-4 4z', dice: 'M5 5h14v14H5zM9 9h.01M15 15h.01M15 9h.01M9 15h.01', wand: 'M4 20 16 8M14 4v3M18 8h3M17 5l2-2M19 11l2 1', insert: 'M4 6h16M4 12h9M4 18h9M17 14v6M14 17h6', layers: 'M12 3 3 8l9 5 9-5zM3 13l9 5 9-5', unlock: 'M7 11V8a5 5 0 0 1 9.6-2M5 11h14v10H5z', edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4', mic: 'M9 4a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3',
  chat: 'M5 5h14v10H10l-5 4z', phone: 'M6.6 3.5h3l1.6 4.3-2.1 1.3a12 12 0 0 0 5.8 5.8l1.3-2.1 4.3 1.6v3a2 2 0 0 1-2.1 2.1A15 15 0 0 1 4.5 5.6a2 2 0 0 1 2.1-2.1z', send: 'M4 11.5 20 4l-6.5 16-2.5-6.5zM11 13.5 20 4', reply: 'M10 7 4 12l6 5M4 12h10a6 6 0 0 1 6 6v1',
  book: 'M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10', bookmark: 'M6 4h12a1 1 0 0 1 1 1v16l-7-4-7 4V5a1 1 0 0 1 1-1z', browser: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 0 0 0 18M12 3a14.5 14.5 0 0 1 0 18', file: 'M6 3h8l5 5v13H6zM14 3v5h5M9 13h7M9 17h5', expand: 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7', group: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M3 19c0-3 2.7-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M17.5 14c2 .6 3.5 2.4 3.5 5',
  person: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21c0-4 3.6-7 8-7s8 3 8 7', album: 'M8 3h11a2 2 0 0 1 2 2v11M5 7h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM3 18l4.5-4.5 3.5 3.5 2-2 4 4', branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9', copy: 'M8 8h11v11H8zM5 16V5h11', more: 'M5 12h.01M12 12h.01M19 12h.01',
  smile: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01', packet: 'M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM5 8.5q7 4.5 14 0M12 9.5v.01',
  swap: 'M4 8h15l-4-4M20 16H5l4 4', bubble: 'M4 5h16v11H11l-5 4v-4H4zM8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01', backspace: 'M21 5H9l-6 7 6 7h12zM12 9l6 6M18 9l-6 6',undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11', pin: 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2', battery: 'M3 7h15v10H3zM21 10.5v3M6 10h6v4H6z',
  chevron: 'M9 6l6 6-6 6', fastScroll: 'M8 9l4-4 4 4m-8 6l4 4 4-4',
  vote: 'M4 20h16M6 16v-3m6 3V6m6 10V9',
  chain: 'M10 13.5l4-4M8 15l-1.4 1.4a3.5 3.5 0 0 1-5-5l4.3-4.3a3.5 3.5 0 0 1 5 0M16 9l1.4-1.4a3.5 3.5 0 0 1 5 5l-4.3 4.3a3.5 3.5 0 0 1-5 0',
  flame: 'M12 3c1 4 5 5 5 8 1-1 1.5-2 1.5-3.5 2 2 2.5 4 2.5 6.1a9 9 0 0 1-18 0c0-3 1.7-5.7 4.2-7-.3 2 0 3.4 1 4.4 1.5-2 3.3-4.5 3.8-8zM12 14c-1.5 1.5-2.5 2.7-2.5 4.5a2.5 2.5 0 0 0 5 0c0-1.6-1-3-2.5-4.5z',
  volumeOff: 'M4 9v6h4l5 4V5L8 9zM17 10l4 4m0-4-4 4',
  flag: 'M5 21V4m0 1c5-4 8 4 14 0v11c-6 4-9-4-14 0',
  car: 'M4 17v2m16-2v2M3 12l2.5-5A2 2 0 0 1 7.2 6h9.6a2 2 0 0 1 1.7 1l2.5 5M3 12h18v5H3zM7 14.5h.01m10 0h.01',
  vial: 'M7 4h10m-8 0v12a3 3 0 0 0 6 0V4m-6 7h6',
  melon: 'M3 8h18a9 9 0 0 1-18 0zm1 3h16M9 14h.01m6 0h.01m-3-1h.01',
  tower: 'M4 19v-4h16v4zM6 15v-4h12v4zM8 11V7h8v4zm2-4V3h4v4z',
  snake: 'M3 17h10a3 3 0 1 0 0-6H8a3 3 0 1 1 0-6h10a3 3 0 0 1 3 3v1m-3-2h.01',
  blocks: 'M5 5h5v5H5zm5 5h5v5h-5zm0-5h5v5h-5zm5 5h5v5h-5z',
  board: 'M4 4h16v16H4zm5 0v16m6-16v16M4 9h16M4 15h16M12 12h.01',
  bomb: 'M10 8a7 7 0 1 0 7 7 7 7 0 0 0-7-7zm5 2 2-2m1-2 1-2m1 3 2-.5M17 4l-1-2',
  puzzle: 'M4 4h6v2a2 2 0 0 0 4 0V4h6v6h-2a2 2 0 0 0 0 4h2v6h-6v-2a2 2 0 0 0-4 0v2H4v-6h2a2 2 0 0 0 0-4H4z',
  breakout: 'M4 4h7v4H4zm9 0h7v4h-7zm0 11h.01M7 20h10',
  // 0.9.36: 写信 and letters, 群公告, 宠物 (an unknown name falls back to the star).
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6', bell: 'M6 10a6 6 0 0 1 12 0v3l2 3H4l2-3zM10 20a2 2 0 0 0 4 0',
  paw: 'M12 12c-2.8 0-5 2.6-5 5 0 1.7 1.3 2.5 2.7 2.5 1 0 1.6-.5 2.3-.5s1.3.5 2.3.5c1.4 0 2.7-.8 2.7-2.5 0-2.4-2.2-5-5-5zM6.5 8.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3zM10 4.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3zM14 4.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3zM17.5 8.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3z',
  hand: 'M8 13V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v7c0 4-2.5 7-6 7-2.4 0-4-1.2-5.3-3.2L4 13.5a1.5 1.5 0 0 1 2.4-1.8L8 13.5',
  story: 'M4 9h16v11H4zM4 9l2-5h12l2 5M9 4l-1.5 5M15 4l-1.5 5M8 14h8M8 17h5',
  compass: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM15.8 8.2l-2 5.6-5.6 2 2-5.6z',
  bag: 'M6 9h12l1 11H5zM9 9V7a3 3 0 0 1 6 0v2M9.5 13h5',
  crown: 'M4 18h16M5 15l-1-8 5 4 3-6 3 6 5-4-1 8z',
  gem: 'M6 4h12l4 6-10 11L2 10zM2 10h20M12 21 8 10l4-6 4 6z'
};

export function icon(key, filled = false) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${LINES[key] || LINES.star}"/></svg>`;
}

export const spark = (className = 'spark') => `<svg class="${className}" viewBox="-10 -10 20 20" fill="currentColor" aria-hidden="true"><path d="M0-10C1-2 2-1 10 0 2 1 1 2 0 10-1 2-2 1-10 0-2-1-1-2 0-10z"/></svg>`;

export const halo = () => '<svg class="halo" viewBox="0 0 110 30" fill="none" stroke="currentColor" aria-hidden="true"><ellipse cx="55" cy="15" rx="44" ry="9" stroke-width="4"/><path d="M55 1v5M33 3l2 4M77 3l-2 4" stroke-width="2.5" stroke-linecap="round"/></svg>';

// Five-bar sound wave. Its bars are scaled by the shared animation loop while audio plays.
export const wave = '<span class="wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
