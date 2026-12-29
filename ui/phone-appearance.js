// Phone shell theme, wallpaper, icon asset decoding, and avatar URL cache controller.
// Extracted from ui/phone.js during R4-F to keep asset URL ownership & disposal cleanly bounded.
import {setAvatarPictures, setAvatarBuiltinConfig} from './common.js';
import {builtinAvatarUrl} from '../core/builtin-avatars.js';
import {wallpaperLook, customWallpaper, motionLayer, skins} from './wallpapers.js';
import {deriveTheme, paintTheme, wheelHue, DEFAULT_THEME_SOURCE} from '../core/theme-colors.js';
import {spark} from './icons.js';
import {thumbBlob} from './thumbs.js';

export const lookIcon = (look, app) => `look:${look}:${app}`;

export function createAppearanceController({
  win, doc, screen, $, api, media, motion, run, isDisposed,
  getPreferences, setPreferences, getToday, getActive, getView,
  renderHome, paintPlayback, getPlayback,
}) {
  const assets = new Map(), avatarURLs = new Map();
  let clearIcons = new Set(), wallURL = '', appearanceKey = '', appearanceEpoch = 0;
  let sidePreview = null, avatarKey = '', avatarRun = 0;

  const isDark = () => doc.documentElement.dataset.theme === 'dark';
  const customTheme = phone => phone?.customTheme || deriveTheme(DEFAULT_THEME_SOURCE);

  function applyMotionMode(st = null) {
    const raw = (st || api.getState()).general?.motionLevel || 'system';
    const reduced = !!(motion ? motion.matches : win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const effective = reduced ? 'reduce' : (raw === 'light' ? 'light' : 'full');
    doc.documentElement.dataset.motion = effective;
    return effective;
  }

  function applyThemeMode(st = null) {
    const preferences = getPreferences();
    const s = st || api.getState();
    const mode = preferences?.theme || s.theme;
    doc.documentElement.dataset.theme = sidePreview || (mode === 'system' ? (media.matches ? 'dark' : 'light') : mode);
    doc.documentElement.dataset.skin = preferences?.skin || 'sky';
    paintTheme(doc, preferences?.skin === 'custom' ? customTheme(preferences) : null);
    applyMotionMode(s);
  }

  function previewSide(side) {
    sidePreview = side;
    applyThemeMode();
    const preferences = getPreferences();
    if (preferences) run(() => appearance(preferences));
  }

  /** The hue of 单色 icons, or null for grey: 'theme' goes with the colours in use. */
  function monoHue(phone) {
    if (phone.monoHue === 'theme') return wheelHue(phone.skin === 'custom' ? customTheme(phone).day['accent-btn'] : (skins[phone.skin] || skins.sky).preview[2]);
    return typeof phone.monoHue === 'number' ? phone.monoHue : null;
  }

  /** Whether a picture has see-through parts: such an icon shows whole, a photo fills its square. */
  async function seeThrough(blob) {
    try {
      const bitmap = await win.createImageBitmap(blob), size = 32, canvas = doc.createElement('canvas');
      canvas.width = canvas.height = size;
      const g = canvas.getContext('2d');
      g.drawImage(bitmap, 0, 0, size, size);
      bitmap.close?.();
      const data = g.getImageData(0, 0, size, size).data;
      let clear = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] < 200) clear++;
      return clear >= size * size * .03;
    } catch { return false; }
  }

  function theme(st = null) {
    applyThemeMode(st);
    const preferences = getPreferences();
    if (preferences) run(() => appearance(preferences));
  }

  /** 动态壁纸 on or off (settings); also respects 3-tier motion preference and system reduced motion. */
  function wallMotion(st = null) {
    const s = st || api.getState();
    const effective = applyMotionMode(s);
    screen.dataset.wallMotion = (s.general.wallpaperMotion === false || effective !== 'full') ? 'off' : 'on';
  }

  async function appearance(phone) {
    setPreferences(phone);
    getToday()?.setList(phone.widgets);
    applyThemeMode();
    const dark = isDark();
    const activeWall = (dark && phone.wallpaperNight) || phone.wallpaper || {kind: 'builtin', key: 'sky'};
    const key = JSON.stringify([phone.wallpaper, phone.wallpaperNight || null, phone.icons, phone.iconStyle, phone.monoHue, phone.skin, phone.skin === 'custom' || activeWall.key === 'custom' ? phone.customTheme : null, dark, phone.look?.at]);
    const ticket = ++appearanceEpoch;
    if (key === appearanceKey) return;
    // The wallpaper is the photo itself; an icon, a few dozen pixels wide, the photo's small picture (ui/thumbs.js).
    const iconIds = [...new Set(Object.values(phone.icons).filter(x => x?.kind === 'photo').map(x => x.photoId))];
    const [wall, ...pictures] = await Promise.all([activeWall.kind === 'photo' ? api.getPhoto(activeWall.photoId).then(r => r?.blob) : null, ...iconIds.map(id => thumbBlob(api, {id}))]);
    // A theme's pictures are small already, and come out of its file together.
    const lookIds = [...new Set([activeWall, ...Object.values(phone.icons)].filter(x => x?.kind === 'look').map(x => x.id))];
    const lookFiles = new Map(await Promise.all(lookIds.map(async id => [id, await api.lookFiles?.(id).catch(() => null)])));
    if (isDisposed() || ticket !== appearanceEpoch) return;
    const clear = new Set((await Promise.all(iconIds.map(async (id, i) => pictures[i] && await seeThrough(pictures[i]) ? id : null))).filter(Boolean));
    // Decode first, then publish all URLs together. No shared resources change across an await.
    if (isDisposed() || ticket !== appearanceEpoch) return;
    for (const url of [...assets.values(), wallURL]) if (url) win.URL.revokeObjectURL(url);
    assets.clear();
    clearIcons = clear;
    iconIds.forEach((id, i) => { if (pictures[i]) assets.set(id, win.URL.createObjectURL(pictures[i])); });
    for (const [app, one] of Object.entries(phone.icons)) {
      const file = one?.kind === 'look' ? lookFiles.get(one.id)?.icons[app] : null;
      if (!file?.blob) continue;
      assets.set(lookIcon(one.id, app), win.URL.createObjectURL(file.blob));
      if (file.clear) clearIcons.add(lookIcon(one.id, app));
    }
    if (isDisposed() || ticket !== appearanceEpoch) return;
    const wallBlob = activeWall.kind === 'look'
      ? (dark && phone.wallpaperNight ? lookFiles.get(activeWall.id)?.wallpaperNight : lookFiles.get(activeWall.id)?.wallpaper)
      : wall;
    wallURL = wallBlob ? win.URL.createObjectURL(wallBlob) : '';
    const photo = wallURL || null;
    // A picture that is not there (its theme was deleted on another device): the theme's own wallpaper.
    const wallKey = activeWall.key || phone.skin;
    const look = wallKey === 'custom' ? customWallpaper(customTheme(phone), dark) : wallpaperLook(wallKey, dark);
    const vars = photo
      ? {'--wall': `linear-gradient(#0000001f,#0000001f),url("${photo}")`, '--wall-size': 'cover', '--wall-pos': 'center', '--wall-ink': '#fff', '--label-halo': '#000'}
      : {'--wall': look.background, '--wall-size': look.size || 'auto', '--wall-pos': look.pos || 'center', '--wall-ink': look.ink, '--clock-stroke': look.stroke, '--clock-shadow': look.shadow || look.stroke, '--label-halo': look.halo};
    for (const [name, value] of Object.entries(vars)) screen.style.setProperty(name, value);
    screen.dataset.clockStyle = photo ? 'shade' : look.clock;
    screen.dataset.iconStyle = phone.iconStyle;
    const hue = phone.iconStyle === 'mono' ? monoHue(phone) : null;
    if (hue === null) { delete screen.dataset.monoHue; screen.style.removeProperty('--mono-hue'); }
    else { screen.dataset.monoHue = ''; screen.style.setProperty('--mono-hue', String(hue)); }
    $('.wallpaper').innerHTML = (photo || look.clock === 'glow' ? '' : [['12%', '20%', 14], ['84%', '14%', 22], ['72%', '28%', 10], ['20%', '58%', 12]].map(([x, y, s]) => spark('spark').replace('<svg', `<svg style="left:${x};top:${y};width:${s}px;height:${s}px"`)).join('')) + (photo ? '' : motionLayer(look.motion));
    wallMotion();
    appearanceKey = key;
    renderHome();
  }

  async function refreshAvatars(st = null) {
    const ticket = ++avatarRun, chat = (st || api.getState()).chat || {}, chosen = chat.avatars || {};
    let tavern = {me: '', characters: {}};
    try { tavern = api.tavernAvatars?.() || tavern; } catch { /* outside the tavern */ }
    const map = {...tavern.characters, ...(tavern.me ? {me: tavern.me} : {})}, used = new Set();
    const textOnly = [], reservedIds = [];
    const photoAvatars = [];
    for (const [name, a] of Object.entries(chosen)) {
      if (a.kind === 'text') { delete map[name]; textOnly.push(name); continue; }
      if (a.kind === 'builtin') {
        const url = builtinAvatarUrl(a.avatarId);
        if (url) { map[name] = url; reservedIds.push(a.avatarId); }
        continue;
      }
      used.add(a.photoId);
      photoAvatars.push([name, a.photoId]);
    }
    const missingIds = [...new Set(photoAvatars.map(([, id]) => id).filter(id => !avatarURLs.has(id)))];
    if (missingIds.length && typeof api.photoThumbs === 'function') {
      const kept = await Promise.resolve().then(() => api.photoThumbs(missingIds)).catch(() => []) || [];
      if (ticket !== avatarRun || isDisposed()) return;
      for (const row of kept) {
        if (row?.id && row?.blob && !avatarURLs.has(row.id)) avatarURLs.set(row.id, win.URL.createObjectURL(row.blob));
      }
    }
    for (const [name, photoId] of photoAvatars) {
      if (!avatarURLs.has(photoId)) {
        // an avatar is a few dozen pixels wide: the photo's small picture (ui/thumbs.js)
        const blob = await thumbBlob(api, {id: photoId});
        if (ticket !== avatarRun || isDisposed()) return;
        avatarURLs.set(photoId, blob ? win.URL.createObjectURL(blob) : '');
      }
      if (avatarURLs.get(photoId)) map[name] = avatarURLs.get(photoId);
    }
    for (const [id, url] of avatarURLs) if (!used.has(id)) { if (url) win.URL.revokeObjectURL(url); avatarURLs.delete(id); }
    // A role with a key of its own (another card has someone of that name) shows its own choice, not the other one's.
    for (const r of api.rolesHere?.() || []) {
      if (!r.ownKey) continue;
      if (chosen[r.ownKey]?.kind === 'text') { delete map[r.name]; textOnly.push(r.name, r.ownKey); }
      else if (map[r.ownKey]) map[r.name] = map[r.ownKey];
      else if (chosen[r.name]) { delete map[r.name]; if (tavern.characters[r.name]) map[r.name] = tavern.characters[r.name]; }
      if (map[r.name]) map[r.ownKey] = map[r.name];
    }
    const defaultAvatars = chat.defaultAvatars !== false;
    const envKey = api.phoneSpace?.()?.key || 'default';
    const key = JSON.stringify({map, defaultAvatars, envKey, textOnly});
    if (key === avatarKey || isDisposed()) return;
    avatarKey = key;
    setAvatarPictures(map);
    setAvatarBuiltinConfig({enabled: defaultAvatars, envKey, textOnly, reservedIds});
    renderHome();
    paintPlayback(getPlayback());
    const active = getActive();
    const v = active && getView(active);
    if (v) ticket === avatarRun && (v.onAvatars ? v.onAvatars() : v.refresh?.());
  }

  function dispose() {
    appearanceEpoch++;
    avatarRun++;
    for (const url of avatarURLs.values()) if (url) win.URL.revokeObjectURL(url);
    avatarURLs.clear();
    setAvatarPictures({});
    setAvatarBuiltinConfig({enabled: true, envKey: 'default', textOnly: [], reservedIds: []});
    for (const url of [...assets.values(), wallURL]) if (url) win.URL.revokeObjectURL(url);
    assets.clear();
    wallURL = '';
  }

  return {
    assets,
    hasClearIcon: picture => clearIcons.has(picture),
    hasSidePreview: () => !!sidePreview,
    applyMotionMode,
    applyThemeMode,
    previewSide,
    theme,
    wallMotion,
    appearance,
    refreshAvatars,
    dispose,
  };
}
