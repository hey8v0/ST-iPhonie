// Keep the native fullscreen element untransformed. Rotate its contents (including
// controls and danmaku) even on WebViews where screen.orientation.lock is unavailable.
export function createBiliFullscreen({win, doc, getFrame, onFallback, showHud}) {
  let frame = null, landscape = true, fallback = false;
  function layout() {
    if (!frame) return;
    const w = frame.clientWidth || win.innerWidth;
    const h = frame.clientHeight || win.innerHeight;
    const rotate = (h > w) === landscape;
    const plane = frame.querySelector('[data-bili-plane]');
    if (plane) {
      plane.style.width = rotate ? h + 'px' : '100%';
      plane.style.height = rotate ? w + 'px' : '100%';
      plane.style.transform = rotate ? 'translate(-50%,-50%) rotate(90deg)' : 'translate(-50%,-50%)';
    }
    const button = frame.querySelector('[data-bili-rotate]');
    if (button) button.textContent = landscape ? '切竖屏' : '切横屏';
  }
  const observer = win?.ResizeObserver ? new win.ResizeObserver(layout) : null;
  function exit() {
    if (!frame) return;
    const old = frame;
    frame = null;
    observer?.disconnect();
    win.removeEventListener('resize', layout);
    doc.removeEventListener('fullscreenchange', changed);
    if (fallback) onFallback(false, false);
    fallback = false;
    old.querySelector('[data-bili-plane]')?.removeAttribute('style');
    if (doc.fullscreenElement === old) doc.exitFullscreen?.().catch?.(() => {});
  }
  function changed() {
    if (frame && !fallback && doc.fullscreenElement !== frame) exit();
  }
  function rotate() {
    if (!frame) return;
    landscape = !landscape;
    if (fallback) onFallback(true, landscape);
    layout();
    showHud(true);
  }
  async function toggle() {
    if (frame) return exit();
    const el = getFrame();
    const video = el?.querySelector('video');
    if (!video) return;
    frame = el;
    landscape = !(video.videoHeight > video.videoWidth);
    if (el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        if (frame !== el) {
          if (doc.fullscreenElement === el) doc.exitFullscreen?.().catch?.(() => {});
          return;
        }
      } catch { /* the host may prohibit native fullscreen */ }
    }
    if (frame !== el) return;
    fallback = doc.fullscreenElement !== el;
    if (fallback) onFallback(true, landscape);
    observer?.observe(el);
    win.addEventListener('resize', layout);
    doc.addEventListener('fullscreenchange', changed);
    layout();
    showHud(true);
  }
  return {toggle, exit, rotate, get active() { return Boolean(frame); }};
}
