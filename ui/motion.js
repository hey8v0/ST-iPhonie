// Small touches that make the phone feel alive, all skipped when the system asks for reduced motion:
// - a ripple spreading from where a row, tile or tab was pressed;
// - on devices with a mouse, a soft light following the pointer over cards and widgets.
// - the chosen button of a 分段 row: its fill slides over to the one tapped.
// Entrance, press and idle animations are plain CSS (phone.css, "Motion").
const RIPPLE = '.list-row,.conv,.control-tile,.qq-tabs button,.deco,.tool';
const SPOT = '.widget,.bank-card,.control-tile,.qq-card';

const sliding = new WeakMap();
const motionMode = win => {
  if (win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return 'reduce';
  const m = win?.document?.documentElement?.dataset?.motion;
  return m === 'reduce' || m === 'light' ? m : 'full';
};

/** A copy of the chosen button's fill, under the buttons, carried from where it was (from) to the new one (to). */
export function slidePill(win, bar, to, from) {
  const mode = motionMode(win);
  if (mode === 'reduce') return;
  const box = bar.getBoundingClientRect(), end = to.getBoundingClientRect();
  sliding.get(bar)?.();
  if (!end.width || !end.height || !from.width || !from.height || !box.width
      || (Math.abs(end.left - from.left) < 2 && Math.abs(end.top - from.top) < 2)) return;
  const scale = bar.offsetWidth ? box.width / bar.offsetWidth : 1;
  const look = win.getComputedStyle(to), pill = win.document.createElement('i');
  pill.className = 'seg-pill';
  pill.setAttribute('aria-hidden', 'true');
  Object.assign(pill.style, {
    left: (end.left - box.left) / scale - bar.clientLeft + 'px',
    top: (end.top - box.top) / scale - bar.clientTop + 'px',
    width: end.width / scale + 'px',
    height: end.height / scale + 'px',
    background: look.backgroundImage && look.backgroundImage !== 'none' ? look.backgroundImage : look.backgroundColor,
    boxShadow: look.boxShadow,
    borderRadius: look.borderRadius
  });
  to.classList.add('seg-arriving');
  bar.prepend(pill);

  const dx = (from.left - end.left) / scale, dy = (from.top - end.top) / scale;
  const animation = pill.animate([
    {transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + from.width / end.width + ',' + from.height / end.height + ')'},
    {transform: 'none'}
  ], {duration: mode === 'light' ? 145 : 210, easing: 'cubic-bezier(.22,.85,.25,1)', fill:'both'});
  const finish = () => {
    if (sliding.get(bar) !== stop) return;
    sliding.delete(bar);
    to.classList.remove('seg-arriving');
    pill.remove();
  };
  const stop = () => { finish(); animation.cancel?.(); };
  sliding.set(bar, stop);
  animation.finished.then(finish, finish);
}

/** Long notes (how a thing works) fold into a small 「ⓘ 说明」: shown when asked for, not as walls of text. */
const NOTE = 'p.hint, p.help-copy';
const NOTE_LONG = 44;
const kept = p => p.closest('[data-keep-notes],.sheet-help,.toast,[role=status],[role=alert],.note-fold') || p.matches('.sw-hint,.moments-busy,.error-copy,[data-keep-hint]');
/** A long note goes into a fold behind 「ⓘ 说明」, with the notes right after it (short ones too: they belong to it). */
function foldNotes(doc, root) {
  for (const p of root.querySelectorAll?.(NOTE) || []) {
    if (p.dataset.folded || p.hidden || !p.isConnected || kept(p)) continue;
    if (p.textContent.replace(/\s+/g, '').length < NOTE_LONG) continue;
    const fold = doc.createElement('div');
    fold.className = 'note-fold'; fold.hidden = true;
    const chip = doc.createElement('button');
    chip.type = 'button'; chip.className = 'note-chip'; chip.setAttribute('aria-expanded', 'false');
    chip.innerHTML = '<i aria-hidden="true">i</i><span>说明</span>';
    p.before(chip); chip.after(fold);
    let next = p;
    while (next && next.matches?.(NOTE) && !kept(next)) { const after = next.nextElementSibling; next.dataset.folded = ''; fold.append(next); next = after; }
  }
}

export function installMotion(win, mount, signal) {
  const hover = win.matchMedia('(hover: hover) and (pointer: fine)');
  const mode = () => motionMode(win);
  // ---------- notes: folded, and opened in place ----------
  foldNotes(win.document, mount);
  const SKIP_TAGS = new Set(['I', 'IMG', 'SVG', 'PATH', 'BR', 'HR', 'INPUT', 'BUTTON', 'AUDIO', 'VIDEO', 'CANVAS']);
  const SKIP_CLS = ['ripple', 'spotlight', 'seg-pill', 'qq-tab-ink', 'fast-scroll'];
  let noteQueue = null, pendingChoice = null, frame = 0, last = null;
  const flushNotes = () => {
    const batch = noteQueue;
    noteQueue = null;
    if (!batch) return;
    for (const root of batch) if (root.isConnected) foldNotes(win.document, root);
  };
  const watch = new win.MutationObserver(list => {
    pendingChoice?.();
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1 || SKIP_TAGS.has(n.tagName)) continue;
        if (n.classList && SKIP_CLS.some(c => n.classList.contains(c))) continue;
        const target = n.matches?.(NOTE) ? (n.parentElement || n) : (n.firstElementChild ? n : null);
        if (!target) continue;
        if (!noteQueue) { noteQueue = new Set(); queueMicrotask(flushNotes); }
        noteQueue.add(target);
      }
    }
  });
  watch.observe(mount, {childList: true, subtree: true, attributes:true, attributeFilter:['aria-pressed', 'aria-selected']});
  signal?.addEventListener?.('abort', () => {
    watch.disconnect();
    noteQueue = pendingChoice = last = null;
    if (frame) { win.cancelAnimationFrame(frame); frame = 0; }
  });
  mount.addEventListener('click', e => {
    const chip = e.target.closest?.('.note-chip');
    if (!chip) return;
    const note = chip.nextElementSibling, open = chip.getAttribute('aria-expanded') !== 'true';
    if (!note) return;
    chip.setAttribute('aria-expanded', String(open));
    note.hidden = !open;
    const m = mode();
    if (open && m !== 'reduce' && typeof note.animate === 'function') note.animate([{opacity: 0, transform: m === 'light' ? 'translateY(-3px)' : 'translateY(-6px)'}, {opacity: 1, transform: 'none'}], {duration: m === 'light' ? 160 : 260, easing: 'cubic-bezier(.2,.9,.25,1)'});
  }, {signal});
  // ---------- 展开 / 收起: a fold grows open and shrinks shut instead of jumping ----------
  mount.addEventListener('click', e => {
    const summary = e.target.closest?.('summary');
    const m = mode();
    if (!summary || m === 'reduce' || e.defaultPrevented || e.target.closest('input,button,select,textarea,a,label') && e.target.closest('input,button,select,textarea,a,label') !== summary) return;
    const fold = summary.parentElement;
    if (fold?.tagName !== 'DETAILS' || typeof fold.animate !== 'function' || fold.matches('[data-instant]')) return;
    // A menu that floats over the page (its content is placed absolutely) opens at once.
    const inside = [...fold.children].find(c => c !== summary);
    if (inside && /absolute|fixed/.test(win.getComputedStyle(inside).position)) return;
    e.preventDefault();
    const from = fold.getBoundingClientRect().height;
    const opening = fold._grow ? !fold._growOpening : !fold.open;
    fold._grow?.cancel();
    fold._growOpening = opening;
    fold.open = true;
    const edge = fold.offsetHeight - fold.clientHeight;
    const to = opening ? fold.offsetHeight : summary.offsetHeight + edge;
    fold.style.overflow = 'hidden';
    const dur = m === 'light' ? (opening ? 130 : 105) : (opening ? 210 : 155);
    const easing = m === 'light' ? 'cubic-bezier(.23,1,.32,1)' : (opening ? 'cubic-bezier(.2,1.05,.3,1)' : 'cubic-bezier(.4,0,.2,1)');
    const grow = fold._grow = fold.animate({height: [`${from}px`, `${to}px`]}, {duration: dur, easing});
    const end = () => { if (fold._grow !== grow) return; fold._grow = null; fold.style.overflow = ''; if (!opening) fold.open = false; };
    grow.finished.then(end, () => { if (fold._grow === grow) fold.style.overflow = ''; });
  }, {signal});
  mount.addEventListener('pointerdown', e => {
    if (mode() !== 'full' || e.button > 0) return;
    let target = e.target.closest(RIPPLE);
    if (!target || target.disabled || !mount.contains(target)) return;
    if (target.matches('.qq-tabs button')) {
      const icon = target.querySelector('.qq-tab-ico');
      if (icon) {
        let ink = icon.querySelector('.qq-tab-ink');
        if (!ink) { ink = win.document.createElement('span'); ink.className = 'qq-tab-ink'; icon.append(ink); }
        target = ink;
      }
    }
    const box = target.getBoundingClientRect(), size = Math.max(box.width, box.height) * 2.2;
    const wave = win.document.createElement('span');
    wave.className = 'ripple';
    wave.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - box.left - size / 2}px;top:${e.clientY - box.top - size / 2}px`;
    target.append(wave);
    wave.addEventListener('animationend', () => wave.remove(), {once: true});
    win.setTimeout(() => wave.remove(), 900);
  }, {signal, passive: true});
  // React to the final aria-pressed / aria-selected state in the same paint, including when an app redraws the buttons.
  const bars = '.segmented,.size-chips,.draw-count,.story-tabs,.engine-tabs';
  const buttons = bar => [...bar.querySelectorAll('button[aria-pressed],button[aria-selected]')];
  const isChosen = b => b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-selected') === 'true';
  const words = bar => buttons(bar).map(button => button.textContent.trim()).join('|');
  mount.addEventListener('click', e => {
    pendingChoice = null;
    const button = e.target.closest?.('button[aria-pressed],button[aria-selected]');
    const bar = button?.closest(bars);
    if (!bar || bar.hasAttribute('data-no-segment-motion') || button.disabled || mode() === 'reduce' || !mount.contains(bar)) return;
    const choices = buttons(bar), old = choices.find(isChosen);
    if (!old || old === button || typeof bar.animate !== 'function') return;
    const slot = choices.indexOf(button);
    const scope = bar.closest('.view,.overlay') || mount;
    const group = [...scope.querySelectorAll(bars)].indexOf(bar);
    const sig = words(bar);
    const from = (bar.querySelector('.seg-pill') || old).getBoundingClientRect();
    const expires = win.performance.now() + 600;
    pendingChoice = () => {
      if (mode() === 'reduce' || win.performance.now() > expires) { pendingChoice = null; return; }
      const now = bar.isConnected ? bar : scope.querySelectorAll(bars)[group];
      const to = now && words(now) === sig && buttons(now)[slot];
      if (!to || !isChosen(to)) return;
      pendingChoice = null;
      slidePill(win, now, to, from);
    };
    queueMicrotask(() => pendingChoice?.());
  }, {signal, capture: true});
  mount.addEventListener('pointermove', e => {
    if (mode() !== 'full' || !hover.matches || e.pointerType !== 'mouse') return;
    last = e;
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      if (!last) return;
      const target = last.target.closest?.(SPOT);
      if (!target) return;
      if (!target.querySelector(':scope>.spotlight')) target.insertAdjacentHTML('beforeend', '<span class="spotlight" aria-hidden="true"></span>');
      const box = target.getBoundingClientRect();
      target.style.setProperty('--mx', `${last.clientX - box.left}px`);
      target.style.setProperty('--my', `${last.clientY - box.top}px`);
    });
  }, {signal, passive: true});
}
