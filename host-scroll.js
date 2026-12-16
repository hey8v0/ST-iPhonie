// Viewport scroll anchoring for #chat when earlier floors redraw (updateMessageBlock) or picture boxes change height
// (idle -> generating -> done / folded / img load). Never fights active user scrolling.

export function findChatScroller(doc = globalThis.document, hintEl = null) {
  return hintEl?.closest?.('#chat') || doc?.querySelector?.('#chat') || null;
}

function visibleMes(scroller, sRect, exclude = null) {
  const list = scroller.querySelectorAll?.('.mes[mesid]') || [];
  for (const m of list) {
    if (exclude && (m === exclude || exclude.contains(m))) continue;
    const r = m.getBoundingClientRect?.();
    if (r && r.height > 0 && r.bottom > sRect.top + 4 && r.top < sRect.bottom - 4) return {el: m, rect: r};
  }
  return null;
}

function visibleBlockBelow(scroller, sRect, target, tRect) {
  const mes = target?.closest?.('.mes[mesid]');
  const body = mes?.querySelector?.('.mes_text');
  const minTop = Math.max(sRect.top - 4, tRect.bottom - 2);
  if (body) {
    for (const child of body.children) {
      if (child === target || child.contains(target)) continue;
      const r = child.getBoundingClientRect?.();
      if (r && r.height > 0 && r.top >= minTop && r.top < sRect.bottom - 4) return {el: child, rect: r};
    }
  }
  const after = visibleMes(scroller, sRect, mes);
  if (after && after.rect.top >= sRect.top - 4) return after;
  // Even if the next floor starts just below the fold, its top still shifts by the exact height delta of target.
  let next = mes?.nextElementSibling;
  while (next) {
    if (next.matches?.('.mes[mesid]')) {
      const r = next.getBoundingClientRect?.();
      if (r && r.height > 0) return {el: next, rect: r};
    }
    next = next.nextElementSibling;
  }
  return null;
}

function pickAnchor(scroller, {avoid = null, target = null} = {}) {
  const sRect = scroller.getBoundingClientRect?.();
  if (!sRect || sRect.height <= 0 || scroller.clientHeight <= 0) return null;

  if (target?.isConnected) {
    const tRect = target.getBoundingClientRect?.();
    if (tRect && tRect.height >= 0) {
      // Picture box's top is inside the viewport -> pin the picture box itself so it grows smoothly downward.
      if (tRect.top >= sRect.top - 4 && tRect.top < sRect.bottom - 4) {
        return {el: target, mesId: null, top: tRect.top - sRect.top};
      }
      // Picture box is above or straddling the top edge -> pin the visible content below it so reading position never shifts.
      if (tRect.top < sRect.top - 4) {
        const below = visibleBlockBelow(scroller, sRect, target, tRect);
        if (below) return {el: below.el, mesId: below.el.getAttribute?.('mesid') ?? null, top: below.rect.top - sRect.top};
      }
      // Picture box is completely below the viewport -> height change below fold won't shift what is on screen.
      return null;
    }
  }

  if (avoid?.isConnected) {
    const aRect = avoid.getBoundingClientRect?.();
    if (aRect) {
      if (aRect.top >= sRect.bottom) return null; // Redrawn floor is completely below the viewport.
      if (aRect.top < sRect.top - 4) {
        // User has scrolled past the top of the redrawn floor: if a newer floor below it is visible in the viewport,
        // pin that intact floor so height changes inside `avoid` never shove the newer floor around.
        const vis = visibleMes(scroller, sRect, avoid);
        if (vis && vis.rect.top >= sRect.top - 4 && vis.rect.top < sRect.bottom - 16) {
          return {el: vis.el, mesId: vis.el.getAttribute?.('mesid') ?? null, top: vis.rect.top - sRect.top};
        }
      }
      // Redrawn floor itself owns the viewport -> keep its top offset steady while minHeight prevents collapse clamping.
      return {el: avoid, mesId: avoid.getAttribute?.('mesid') ?? null, top: aRect.top - sRect.top};
    }
  }

  const vis = visibleMes(scroller, sRect, avoid);
  return vis ? {el: vis.el, mesId: vis.el.getAttribute?.('mesid') ?? null, top: vis.rect.top - sRect.top} : null;
}

/**
 * Runs a DOM mutation inside #chat while keeping the user's current reading position anchored.
 * - `target`: a picture box `[data-sttts-pic]` changing height/content.
 * - `avoid`: a `.mes[mesid]` about to be wiped/rebuilt via `updateMessageBlock`.
 * - `holdMs`: when > 0 and `avoid` is given, holds a temporary `min-height` on `avoid` so collapsing `.mes_text`
 *   cannot clamp `#chat.scrollTop`, releasing it cleanly after `decorate()` settles or as soon as the user scrolls.
 */
export function preserveChatScroll(scroller, run, {avoid = null, target = null, holdMs = 0} = {}) {
  if (!scroller || typeof scroller.getBoundingClientRect !== 'function' || scroller.clientHeight <= 0) {
    run();
    return {pin() {}, watchImages() {}, release() {}};
  }
  const win = scroller.ownerDocument?.defaultView || globalThis;
  const anchor = pickAnchor(scroller, {avoid, target});
  const beforeScroll = scroller.scrollTop;

  let heldEl = null, prevMinHeight = '', released = false, userScrolled = false;
  let holdTimer = 0, rafId = 0;
  let lastPinned = beforeScroll;

  const stopTracking = () => {
    for (const ev of ['wheel', 'touchstart', 'pointerdown']) scroller.removeEventListener?.(ev, onUserInput);
  };
  const onUserInput = () => {
    userScrolled = true;
    release(false);
  };

  if (avoid?.isConnected && holdMs > 0) {
    const h = avoid.getBoundingClientRect?.().height || avoid.offsetHeight || 0;
    if (h > 0) {
      heldEl = avoid;
      prevMinHeight = avoid.style.minHeight;
      avoid.style.minHeight = `${Math.round(h)}px`;
    }
  }

  const resolveAnchorEl = () => {
    if (!anchor) return null;
    if (anchor.el?.isConnected) return anchor.el;
    if (anchor.mesId != null) return scroller.querySelector?.(`.mes[mesid="${anchor.mesId}"]`) || null;
    return null;
  };

  const pin = () => {
    if (userScrolled || !anchor || !scroller.isConnected) return;
    const el = resolveAnchorEl();
    if (!el) return;
    const sRect = scroller.getBoundingClientRect?.();
    const eRect = el.getBoundingClientRect?.();
    if (!sRect || !eRect || sRect.height <= 0) return;
    const delta = (eRect.top - sRect.top) - anchor.top;
    if (Math.abs(delta) > 0.5) {
      scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
    }
    lastPinned = scroller.scrollTop;
  };

  const release = (shouldPin = true) => {
    if (released) return;
    released = true;
    if (holdTimer) { win.clearTimeout?.(holdTimer); holdTimer = 0; }
    if (rafId) { win.cancelAnimationFrame?.(rafId); rafId = 0; }
    stopTracking();
    if (heldEl?.isConnected) heldEl.style.minHeight = prevMinHeight;
    heldEl = null;
    if (shouldPin && !userScrolled && Math.abs(scroller.scrollTop - lastPinned) < 6) pin();
  };

  try {
    run();
  } finally {
    pin();
  }

  if (anchor && (holdMs > 0 || heldEl)) {
    for (const ev of ['wheel', 'touchstart', 'pointerdown']) scroller.addEventListener?.(ev, onUserInput, {passive: true});
    if (typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(() => {
        rafId = 0;
        if (!userScrolled) pin();
      });
    }
    if (holdMs > 0 && typeof win.setTimeout === 'function') {
      holdTimer = win.setTimeout(() => release(true), holdMs);
    }
  }

  const watchImages = root => {
    if (!anchor || !root) return;
    const imgs = root.matches?.('img') ? [root] : [...(root.querySelectorAll?.('img') || [])];
    const pending = imgs.filter(img => !img.complete || !(Number(img.getAttribute('width')) > 0 && Number(img.getAttribute('height')) > 0));
    if (!pending.length) return;
    for (const ev of ['wheel', 'touchstart', 'pointerdown']) scroller.addEventListener?.(ev, onUserInput, {passive: true});
    let remaining = pending.length;
    const onDone = () => {
      remaining--;
      if (!userScrolled && Math.abs(scroller.scrollTop - lastPinned) < 6) pin();
      if (remaining <= 0 && (released || !holdTimer)) stopTracking();
    };
    for (const img of pending) {
      img.addEventListener('load', onDone, {once: true});
      img.addEventListener('error', onDone, {once: true});
    }
  };

  return {pin, watchImages, release};
}
