// Modal bottom/top sheet stack, drag-to-close gesture, confirm & help dialogs.
// Extracted from ui/phone.js during R4-F.
import {esc} from './common.js';
import {icon} from './icons.js';

export function createSheetManager({win, doc, screen, inert, motion, hideFastScroll, syncInert, getSheet, setSheet}) {
  /** Every sheet open, the one on top first. */
  function closeSheets() { while (getSheet()) getSheet().close(null); }

  const motionMode = () => {
    if (motion?.matches) return 'reduce';
    const m = doc.documentElement.dataset.motion;
    return m === 'reduce' || m === 'light' ? m : 'full';
  };

  /**
   * A sheet that closes slides down as its shade fades. It is out of the way at once: no clicks, and it is no longer
   * an .overlay (a new sheet, or a look for an open one, does not find it). from: where a drag let go of it.
   */
  function leave(overlay, from = 0) {
    const panel = overlay.querySelector('.sheet');
    const isBottom = overlay.className === 'overlay';
    const isTop = overlay.classList.contains('top') && !overlay.classList.contains('pulling');
    const mode = motionMode();
    if (mode === 'reduce' || (!isBottom && !isTop) || typeof panel?.animate !== 'function') { overlay.remove(); return; }
    inert.set(overlay, true);
    overlay.classList.replace('overlay', 'overlay-out');
    const gone = () => { inert.set(overlay, false); overlay.remove(); }, h = panel.offsetHeight || 400;
    const dur = mode === 'light' ? 150 : (isTop ? 220 : 240);
    overlay.animate([{opacity: 1}, {opacity: 0}], {duration: dur, easing: 'ease-in', fill: 'forwards'});
    const targetY = isTop ? -Math.min(72, Math.max(40, h * .18)) : Math.max(from + 40, h + 24);
    panel.animate([{transform: `translateY(${from}px)`, opacity: 1}, {transform: `translateY(${targetY}px)`, opacity: isTop ? 0 : 1}], {duration: dur, easing: 'cubic-bezier(.45,0,.8,.55)', fill: 'forwards'}).finished.then(gone, gone);
    win.setTimeout(gone, 500);
  }

  /**
   * A sheet pulled down by its top (grabber/title) OR from the sheet body once scrolled to top follows the finger,
   * its shade lightening; let go far or fast enough it closes, otherwise it springs back cleanly.
   */
  const DRAG_EXCLUDE = 'button,input,select,textarea,a,label,canvas,[contenteditable],[data-hscroll],.sw-row,.sl-art,.slider,.story-tabs,.segmented';
  function dragToClose(overlay, d) {
    const panel = overlay.querySelector('.sheet'), head = overlay.querySelector('.sheet-header'), body = overlay.querySelector('.sheet-body');
    let g = null, frame = 0, settleTimer = 0, shade = null;
    const clearDragVisuals = () => {
      win.clearTimeout(settleTimer);
      settleTimer = 0;
      panel.style.transition = '';
      panel.style.transform = '';
      panel.style.animation = '';
      overlay.style.backgroundColor = '';
      if (shade) { shade.remove(); shade = null; }
    };
    const bodyAtTop = target => {
      if (body && body.scrollTop > 1) return false;
      let cur = target;
      while (cur && cur !== panel && cur !== body) {
        if (cur.scrollHeight > cur.clientHeight + 2 && cur.scrollTop > 1) return false;
        cur = cur.parentElement;
      }
      return true;
    };
    const paint = () => {
      frame = 0;
      if (!g?.on || !d.live) return;
      panel.style.transform = `translateY(${g.dy}px)`;
      if (shade) shade.style.opacity = String(1 - Math.min(1, Math.max(0, g.dy) / g.h));
    };
    const cancelDrag = () => {
      if (!g) return;
      const prev = g;
      g = null;
      if (frame) { win.cancelAnimationFrame(frame); frame = 0; }
      try { if (panel.hasPointerCapture?.(prev.id)) panel.releasePointerCapture?.(prev.id); } catch { /* synthetic */ }
      if (prev.on && d.live) clearDragVisuals();
    };
    panel.addEventListener('pointerdown', e => {
      if (e.button > 0 || overlay.className !== 'overlay') return;
      if (g) {
        if (g.on && e.pointerId === g.id) return;
        cancelDrag();
      }
      const onHead = e.target === panel || head.contains(e.target);
      const onBody = !onHead && body?.contains(e.target);
      if (!onHead && !onBody) return;
      if (e.target.closest(onBody ? DRAG_EXCLUDE : 'button,input,select,textarea,a')) return;
      if (onBody && !bodyAtTop(e.target)) return;
      g = {
        id: e.pointerId, x: e.clientX, y: e.clientY, dy: 0, startDy: 0, v: 0,
        lastY: e.clientY, lastTime: e.timeStamp, on: false, fromBody: onBody, target: e.target,
        touch: e.pointerType === 'touch', sawButtons: typeof e.buttons === 'number' && e.buttons > 0,
      };
      if (onHead) {
        try { panel.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      }
    });
    panel.addEventListener('pointermove', e => {
      if (!g || e.pointerId !== g.id) return;
      if (!g.touch && typeof e.buttons === 'number' && (e.buttons & 1) === 0 && (g.sawButtons || e.isTrusted)) {
        cancelDrag();
        return;
      }
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.on) {
        if (g.fromBody) {
          if (Math.hypot(dx, dy) < 6) return;
          if (Math.abs(dx) > Math.abs(dy) || dy <= 0 || !bodyAtTop(g.target)) { g = null; return; }
          try { panel.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
          g.startDy = Math.min(dy, 6);
        } else if (dy < 6) {
          return;
        }
        g.on = true;
        g.h = panel.offsetHeight || 400;
        win.clearTimeout(settleTimer);
        settleTimer = 0;
        // Continue from the displayed position when caught during a spring or entrance.
        const transform = win.getComputedStyle(panel).transform;
        g.base = transform === 'none' || !win.DOMMatrixReadOnly ? 0 : new win.DOMMatrixReadOnly(transform).m42;
        if (!shade) {
          shade = doc.createElement('div');
          shade.className = 'sheet-drag-shade';
          shade.style.backgroundColor = win.getComputedStyle(overlay).backgroundColor;
          overlay.style.backgroundColor = 'transparent';
          overlay.prepend(shade);
        }
        shade.style.transition = panel.style.transition = 'none';
        panel.style.animation = 'none';
      }
      g.dy = Math.max(0, (dy - g.startDy) + g.base);
      if (e.timeStamp > g.lastTime) {
        g.v = (e.clientY - g.lastY) / (e.timeStamp - g.lastTime);
        g.lastY = e.clientY;
        g.lastTime = e.timeStamp;
      }
      if (!frame) frame = win.requestAnimationFrame(paint);
    });
    const end = e => {
      if (!g || e.pointerId !== g.id) return;
      if (frame) { win.cancelAnimationFrame(frame); paint(); }
      const was = g;
      g = null;
      try { if (panel.hasPointerCapture?.(was.id)) panel.releasePointerCapture?.(was.id); } catch { /* synthetic */ }
      if (!was.on || !d.live) return;
      const snapBack = () => {
        const mode = motionMode();
        if (mode === 'reduce') { clearDragVisuals(); return; }
        panel.style.transition = mode === 'light' ? 'transform .16s ease-out' : 'transform .26s cubic-bezier(.2,1.08,.3,1)';
        if (shade) shade.style.transition = mode === 'light' ? 'opacity .14s ease-out' : 'opacity .22s ease-out';
        panel.style.transform = '';
        if (shade) shade.style.opacity = '1';
        win.clearTimeout(settleTimer);
        settleTimer = win.setTimeout(() => { if (!g && d.live) clearDragVisuals(); }, mode === 'light' ? 190 : 300);
      };
      const fresh = e.timeStamp - was.lastTime < 90;
      if (e.type === 'pointerup' && (was.dy > was.h * .28 || (fresh && was.v > .55 && was.dy > 20))) {
        if (typeof d.requestClose === 'function') {
          Promise.resolve(d.requestClose(null, {from: was.dy})).then(closed => { if (!closed && d.live) snapBack(); });
        } else {
          d.close(null, {from: was.dy});
        }
        return;
      }
      snapBack();
    };
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) panel.addEventListener(name, end);
    win.addEventListener('blur', cancelDrag);
    d.onClose(() => { win.removeEventListener('blur', cancelDrag); cancelDrag(); win.clearTimeout(settleTimer); settleTimer = 0; });
  }

  /**
   * add: a 「＋」 in the title bar (its label), for a list that grows there; listened for as a click on [data-sheet-add].
   * over: this sheet goes on top of the one open, which is there again when this one closes. Any other sheet takes the
   * place of the one on top.
   */
  function dialog(title, html, {top = false, add = '', over = false, beforeClose = null} = {}) {
    hideFastScroll();
    const cur = getSheet();
    const under = (over ? cur : cur?.under) || null;
    if (!over) cur?.close(null);
    const focus = doc.activeElement, overlay = doc.createElement('div');
    overlay.className = 'overlay' + (top ? ' top' : '');
    if (under) inert.set(under.overlay, true);
    if (over) overlay.dataset.over = '';
    overlay.innerHTML = `<section class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header class="sheet-header"><h2>${esc(title)}</h2>${add ? `<button type="button" class="sheet-add" data-sheet-add aria-label="${esc(add)}">${icon('add')}</button>` : ''}<button class="nav-button" data-sheet-close aria-label="关闭">${icon('close')}</button></header><div class="sheet-body">${html}</div></section>`;
    screen.append(overlay);
    let live = true, closing = false;
    const callbacks = [];
    const result = {
      overlay, under,
      body: overlay.querySelector('.sheet-body'),
      get live() { return live; },
      onClose(fn) { callbacks.push(fn); },
      async requestClose(value = null, opts = {}) {
        if (!live || closing) return false;
        if (typeof beforeClose === 'function') {
          closing = true;
          try {
            const allowed = await beforeClose(value, result);
            if (allowed === false || !live) return false;
          } finally {
            closing = false;
          }
        }
        result.close(value, opts);
        return true;
      },
      close(value = null, {from = 0} = {}) {
        if (!live) return;
        live = false;
        hideFastScroll();
        leave(overlay, from);
        if (getSheet() === result) setSheet(under?.live ? under : null);
        if (under?.live && getSheet() === under) inert.set(under.overlay, false);
        syncInert();
        for (const callback of callbacks) callback(value);
        if (focus?.isConnected && !focus.closest('[inert]')) focus.focus({preventScroll: true});
      }
    };
    overlay.addEventListener('click', e => { if (e.target === overlay || e.target.closest('[data-sheet-close]')) result.requestClose(null); });
    // An 「i」 inside a sheet opens its note right under the row (opening the 说明 sheet would close this one); again to fold it.
    overlay.addEventListener('click', e => {
      const info = e.target.closest('[data-help]');
      if (!info || !overlay.contains(info)) return;
      e.preventDefault();
      const row = info.closest('.setting-row, .field, .actions, .row-heading') || info.parentElement, next = row.nextElementSibling;
      if (next?.classList.contains('sheet-help')) { next.remove(); info.setAttribute('aria-expanded', 'false'); return; }
      const note = doc.createElement('p');
      note.className = 'help-copy sheet-help';
      note.textContent = info.dataset.help;
      row.after(note);
      info.setAttribute('aria-expanded', 'true');
    });
    overlay.addEventListener('keydown', e => {
      if (e.key !== 'Tab') return;
      const controls = [...overlay.querySelectorAll('button,input,select,textarea,a[href]')].filter(el => !el.disabled && !el.hidden);
      if (!controls.length) return;
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    if (!top) dragToClose(overlay, result);
    setSheet(result);
    syncInert();
    // A bottom sheet takes the focus itself (its × is hidden; focusing it would bring it back into view).
    const sheetEl = overlay.querySelector('.sheet');
    if (top) overlay.querySelector('button').focus({preventScroll: true}); else { sheetEl.tabIndex = -1; sheetEl.focus({preventScroll: true}); }
    return result;
  }

  function confirm(title, text = '', options = {}) {
    return new Promise(resolve => {
      const over = options.over !== undefined ? Boolean(options.over) : Boolean(getSheet()?.live);
      const d = dialog(title, `<p class="help-copy" data-keep-hint>${esc(text)}</p><div class="actions"><button type="button" class="secondary" data-action="cancel">取消</button><button type="button" class="primary" data-action="confirm">确认</button></div>`, {...options, over});
      d.overlay.dataset.confirm = '';
      d.onClose(value => resolve(value === true));
      d.body.addEventListener('click', e => {
        const action = e.target.closest('button')?.dataset.action;
        if (action === 'confirm') d.close(true);
        if (action === 'cancel') d.close(false);
      });
    });
  }

  const help = text => dialog('说明', `<p class="help-copy" data-keep-hint>${esc(text)}</p>`);

  return {closeSheets, dialog, leave, dragToClose, confirm, help};
}
