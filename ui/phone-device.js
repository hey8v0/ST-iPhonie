// Status bar device telemetry (network & battery) and Dock background preload policy.
// Extracted from ui/phone.js during R4-F to isolate device listeners and status-bar painting.

export const BARS = n => `<svg viewBox="0 0 18 12" fill="currentColor" aria-hidden="true">${[[0, 8, 4], [5, 5.5, 6.5], [10, 3, 9], [15, 0, 12]].map(([x, y, h], i) => `<rect x="${x}" y="${y}" width="3" height="${h}" rx="1"${i < n ? '' : ' opacity=".3"'}/>`).join('')}</svg>`;
export const WIFI = (n, off = false) => `<svg viewBox="0 0 18 13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">${['M1.6 4.9a10.5 10.5 0 0 1 14.8 0', 'M4.4 7.7a6.6 6.6 0 0 1 9.2 0', 'M7.2 10.5a2.6 2.6 0 0 1 3.6 0'].map((d, i) => `<path d="${d}"${3 - i <= n ? '' : ' opacity=".3"'}/>`).join('')}${off ? '<path d="M2.5 1.2 15.5 12"/>' : ''}</svg>`;
export const BOLT = '<svg class="bolt" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true"><path d="M4.8 0 0 7h3.2L2.6 12 8 4.6H4.6z"/></svg>';

/** What the browser knows about the connection: offline, mobile data (with a guess at its strength) or Wi-Fi/wired. */
export function networkState(nav) {
  const c = nav?.connection, strength = ({'slow-2g': 1, '2g': 2, '3g': 3, '4g': 4})[c?.effectiveType] || 4;
  if (nav && nav.onLine === false) return {kind: 'offline', level: 0, label: '没有网络'};
  if (c?.type === 'cellular') return {kind: 'cell', level: strength, label: '移动网络' + (c.effectiveType ? ' · ' + c.effectiveType.toUpperCase().replace('SLOW-', '慢速 ') : '')};
  return {kind: 'wifi', level: Math.max(1, strength - 1), label: c?.type === 'ethernet' ? '有线网络' : c?.type === 'wifi' ? 'Wi-Fi' : '已联网'};
}

/** Background Dock preload policy: respects offline, Save-Data, and slow networks so prefetching never starves user taps. */
export function preloadPolicy(nav) {
  if (nav && nav.onLine === false) return {allow: false, reason: 'offline', delay: 0, maxApps: 0};
  const c = nav?.connection;
  if (c?.saveData === true) return {allow: false, reason: 'save-data', delay: 0, maxApps: 0};
  const eff = String(c?.effectiveType || '').toLowerCase();
  if (eff === 'slow-2g' || eff === '2g') return {allow: false, reason: 'slow-network', delay: 0, maxApps: 0};
  if (eff === '3g' || c?.type === 'cellular') return {allow: true, reason: 'constrained', delay: 1200, maxApps: 2};
  return {allow: true, reason: 'normal', delay: 450, maxApps: Infinity};
}

/** Battery from navigator.getBattery(); null when the browser does not tell (Firefox, Safari). */
export function batteryState(b) {
  if (!b || !Number.isFinite(b.level)) return null;
  const level = Math.round(b.level * 100);
  return {level, charging: !!b.charging, low: level <= 20 && !b.charging};
}

export function createDeviceMonitor({win, mount, $, signal, isDisposed, onNetworkChange, getToday}) {
  const nav = win.navigator;
  let battery = null;
  function paintDevice() {
    if (isDisposed()) return;
    const n = networkState(nav), b = batteryState(battery);
    const netIcon = n.kind === 'cell' ? BARS(n.level) : WIFI(n.level, n.kind === 'offline');
    const batteryText = b ? `电量 ${b.level}%${b.charging ? '，正在充电' : ''}` : '这个浏览器不提供电量';
    for (const el of mount.querySelectorAll('[data-net]')) { el.innerHTML = netIcon; el.dataset.kind = n.kind; }
    for (const el of mount.querySelectorAll('[data-battery]')) {
      el.style.setProperty('--level', b ? Math.max(b.level, 4) + '%' : '100%');
      el.toggleAttribute('data-unknown', !b);
      el.toggleAttribute('data-charging', !!b?.charging);
      el.toggleAttribute('data-low', !!b?.low);
      el.innerHTML = b?.charging ? BOLT : '';
    }
    for (const el of mount.querySelectorAll('[data-net-label]')) el.textContent = n.label;
    for (const el of mount.querySelectorAll('[data-battery-label]')) el.textContent = b ? `${b.level}%${b.charging ? ' · 充电中' : b.low ? ' · 电量低' : ''}` : '电量未知';
    $('.status-icons')?.setAttribute('aria-label', `打开控制中心，或向下拖动（${n.label}，${batteryText}）`);
    getToday()?.paint(['battery']);
  }
  const handleNetwork = () => { paintDevice(); onNetworkChange?.(); };
  win.addEventListener('online', handleNetwork, {signal});
  win.addEventListener('offline', handleNetwork, {signal});
  nav.connection?.addEventListener?.('change', handleNetwork, {signal});
  Promise.resolve(nav.getBattery?.()).then(b => {
    if (!b || isDisposed()) return;
    battery = b;
    for (const type of ['levelchange', 'chargingchange']) b.addEventListener(type, paintDevice, {signal});
    paintDevice();
  }).catch(() => {});
  return {
    paintDevice,
    battery: () => batteryState(battery),
  };
}
