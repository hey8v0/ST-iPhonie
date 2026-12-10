// A message's long-press menu as QQ / Telegram shows it: a floating dark card right above or under the bubble with
// spotlight lift on the pressed bubble, 回应 in a row on top, and icon actions below. It stays a standard dialog
// (closing, focus, tests), falling back to a bottom sheet when opened without an on-screen bubble anchor.
export function popAt(d, anchor, {win, reduced = false} = {}) {
  const sheet = d?.overlay?.querySelector('.sheet');
  if (!sheet || !anchor?.isConnected) return false;
  d.overlay.classList.add('msg-pop', 'is-spotlight');
  const row = anchor.closest?.('.msg[data-mid]');
  row?.setAttribute('data-spotlight', '');
  const cleanup = () => {
    row?.removeAttribute('data-spotlight');
    anchor.removeAttribute('data-spot-hidden');
  };
  d.onClose?.(cleanup);
  const o = d.overlay.getBoundingClientRect(), a = anchor.getBoundingClientRect();
  if (!o.width || !o.height) return true;

  // Lift a crisp non-interactive visual clone above the dimmed spotlight overlay without shifting the list layout.
  if (a.width > 0 && a.height > 0 && win?.document) {
    const doc = win.document;
    const threadEl = row?.closest?.('.chat-thread');
    const host = doc.createElement('div');
    host.className = 'msg-spot-host';
    host.setAttribute('aria-hidden', 'true');
    if (threadEl?.dataset?.bubble) host.dataset.bubble = threadEl.dataset.bubble;
    if (threadEl?.hasAttribute?.('data-bsets')) host.setAttribute('data-bsets', '');
    const wrap = doc.createElement('div');
    wrap.className = 'msg' + (row?.classList?.contains('me') ? ' me' : '');
    if (row?.dataset?.engine) wrap.dataset.engine = row.dataset.engine;
    if (row?.dataset?.kind) wrap.dataset.kind = row.dataset.kind;
    if (row?.dataset?.bset) wrap.dataset.bset = row.dataset.bset;
    if (row?.dataset?.grp) wrap.dataset.grp = row.dataset.grp;
    const clone = anchor.cloneNode(true);
    clone.removeAttribute?.('id');
    for (const el of clone.querySelectorAll?.('[id]') || []) el.removeAttribute('id');
    wrap.append(clone);
    host.append(wrap);
    Object.assign(host.style, {
      left: `${Math.round(a.left - o.left)}px`,
      top: `${Math.round(a.top - o.top)}px`,
      width: `${Math.round(a.width)}px`,
    });
    anchor.setAttribute('data-spot-hidden', '');
    d.overlay.insertBefore(host, sheet);
    if (!reduced && typeof host.animate === 'function') {
      host.animate([{transform: 'scale(1)'}, {transform: 'scale(1.035)'}], {duration: 210, easing: 'cubic-bezier(.22,1.28,.36,1)', fill: 'forwards'});
    } else {
      host.style.transform = 'scale(1.02)';
    }
  }

  const w = sheet.offsetWidth, h = sheet.offsetHeight, gap = 12, edge = 8;
  const mid = a.left - o.left + a.width / 2;
  const left = Math.max(edge, Math.min(o.width - w - edge, mid - w / 2));
  let top, side;
  if (a.top - o.top - h - gap >= edge) { top = a.top - o.top - h - gap; side = 'down'; }
  else if (a.bottom - o.top + gap + h <= o.height - edge) { top = a.bottom - o.top + gap; side = 'up'; }
  else { top = Math.max(edge, (o.height - h) / 2); side = ''; }
  const ax = Math.max(18, Math.min(w - 18, mid - left));
  Object.assign(sheet.style, {left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, transformOrigin: `${Math.round(ax)}px ${side === 'up' ? 0 : side === 'down' ? h : h / 2}px`});
  sheet.style.setProperty('--ax', `${Math.round(ax)}px`);
  sheet.dataset.arrow = side;
  if (!reduced && typeof sheet.animate === 'function') sheet.animate([{opacity: 0, transform: 'scale(.86)'}, {opacity: 1, transform: 'scale(1)'}], {duration: 200, easing: 'cubic-bezier(.2,1.35,.4,1)'});
  return true;
}
