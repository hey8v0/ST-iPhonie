// The range keeps its value, keyboard controls and input/change events. Pointer gestures are
// handled here so a native range cannot change value before a tap, drag or scroll is known.
const THUMB = 46;
const SLOP = 6;
const STORE_KEY = 'stiphonie.draw.sliderLocks';
const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 12V8a4 4 0 0 0-8 0"/><path class="sl-latch" d="M8 8v3"/><rect class="sl-shell" x="5" y="10.5" width="14" height="10.5" rx="2.6"/><path class="sl-keyhole" d="M12 14.8v2.2"/></svg>';
const KINDS = ['param', 'queue', 'comfy', 'refSlider', 'vnSlider', 'loraStrength', 'roleVolume', 'roleSpeed', 'soundVolume', 'musicVolume', 'settingSlider', 'customControl'];
const MOVES = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];
const byWindow = new WeakMap();

function savedLocks(win) {
  if (byWindow.has(win)) return byWindow.get(win);
  const locks = new Set();
  try {
    const kept = JSON.parse(win.localStorage.getItem(STORE_KEY) || '[]');
    if (Array.isArray(kept)) for (const key of kept) if (typeof key === 'string') locks.add(key);
  } catch { /* storage may be unavailable */ }
  byWindow.set(win, locks);
  return locks;
}

export function lockSliders(root, win, onGestureEnd) {
  const locks = savedLocks(win);
  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  for (const el of root.querySelectorAll('input.slider[type=range]:not([data-lock])')) {
    const kind = KINDS.find(k => el.dataset[k] !== undefined);
    const field = el.parentElement;
    if (!kind || !field?.classList.contains('field') || el !== field.lastElementChild) continue;
    const key = kind + ':' + (el.dataset.index ?? el.dataset.id ?? '') + ':' + el.dataset[kind];
    el.dataset.lock = key;
    field.classList.add('has-lock');

    const art = el.ownerDocument.createElement('span');
    art.className = 'sl-art';
    art.setAttribute('aria-hidden', 'true');
    art.innerHTML = '<i class="sl-fill"></i><i class="sl-beam"></i><i class="sl-knob"><i class="sl-face">' + LOCK + '</i></i>';
    el.after(art);

    let gesture = null;
    const min = el.min === '' ? 0 : Number(el.min);
    const max = el.max === '' ? 100 : Number(el.max);
    const step = el.step === 'any' ? 0 : Number(el.step) || 1;
    const paint = () => art.style.setProperty('--p', String((el.valueAsNumber - min) / (max - min) || 0));
    const syncLock = () => {
      field.classList.toggle('locked', locks.has(key));
      el.setAttribute('aria-readonly', String(locks.has(key)));
      art.classList.toggle('beaming', false);
    };
    const toggle = () => {
      if (locks.has(key)) locks.delete(key); else locks.add(key);
      syncLock();
      if (!locks.has(key) && !reduced?.matches) art.classList.add('beaming');
      try { win.localStorage.setItem(STORE_KEY, JSON.stringify([...locks])); } catch { /* kept for this visit */ }
    };
    const refuse = () => { if (!reduced?.matches) art.classList.add('refused'); };
    art.addEventListener('animationend', event => {
      if (event.animationName === 'sl-refuse') art.classList.remove('refused');
      if (event.animationName === 'sl-beam') art.classList.remove('beaming');
    });

    const notify = type => el.dispatchEvent(new win.Event(type, {bubbles:true}));
    function moveValue(delta) {
      const next = gesture.start + delta * (max - min) / gesture.travel;
      const value = Math.min(max, Math.max(min, step ? min + Math.round((next - min) / step) * step : next));
      const old = el.value;
      el.valueAsNumber = value;
      if (el.value !== old) notify('input');
    }
    el.addEventListener('input', paint);
    art.addEventListener('pointerdown', event => {
      if (el.disabled || event.isPrimary === false || event.button !== 0 || gesture) return;
      event.preventDefault();
      const knob = art.querySelector('.sl-knob').getBoundingClientRect();
      if (event.clientX < knob.left || event.clientX > knob.right || event.clientY < knob.top || event.clientY > knob.bottom) return;
      const width = el.getBoundingClientRect().width;
      const travel = width - THUMB * (width / (el.offsetWidth || width));
      if (!(travel > 0)) return;
      el.focus({preventScroll:true});
      gesture = {id:event.pointerId, x:event.clientX, y:event.clientY, start:el.valueAsNumber, startValue:el.value, travel, mode:'tap'};
      field.classList.add('held');
      art.setPointerCapture?.(event.pointerId);
    });
    art.addEventListener('pointermove', event => {
      if (!gesture || gesture.id !== event.pointerId) return;
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (gesture.mode === 'tap' && Math.hypot(dx, dy) > SLOP) {
        gesture.mode = Math.abs(dx) > Math.abs(dy) ? 'drag' : 'scroll';
        if (gesture.mode === 'drag' && locks.has(key)) refuse();
        if (gesture.mode === 'drag' && !locks.has(key)) field.classList.add('dragging');
      }
      if (gesture.mode === 'drag' && !locks.has(key)) moveValue(dx);
    });
    const end = event => {
      if (!gesture || gesture.id !== event.pointerId) return;
      const {mode, x, y, startValue} = gesture;
      gesture = null;
      field.classList.remove('held', 'dragging');
      if (event.type === 'pointerup') {
        if (mode === 'tap' && Math.hypot(event.clientX - x, event.clientY - y) <= SLOP) toggle();
        if (mode === 'drag' && el.value !== startValue) notify('change');
      } else if (el.value !== startValue) {
        el.value = startValue;
        notify('input');
      }
      onGestureEnd?.();
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) art.addEventListener(type, end);
    el.addEventListener('keydown', event => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) toggle();
      } else if (locks.has(key) && MOVES.includes(event.key)) {
        event.preventDefault();
        refuse();
      }
    });
    syncLock();
    paint();
  }
}
