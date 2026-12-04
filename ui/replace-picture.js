import {pickReplacement} from './replacement-album.js';
import {installFastScroll} from './fast-scroll.js';

// Return an album ID so reusing a photo never edits the original asset.
export function replacePicture(ctx,api,close,apply) {
  return {label:'替换图片',async run() {
    close?.();
    try {
      const selected=await pickReplacement(ctx,api);
      if(!selected) return false;
      const id=typeof selected==='string' ? selected : (await api.addPhoto({name:selected.name || '替换图片',blob:selected})).id;
      await apply(id);
      ctx.notify('已替换图片，原图保留在历史版本里');
    } catch(error) {ctx.notify(error.message,{error:true});}
    return false;
  }};
}

// The story viewer lives in the tavern document, outside the phone's dialog stack.
export function storyPickerContext(doc,notify) {
  return {doc,win:doc.defaultView,notify,confirm(title, text) {
    return new Promise(resolve => {
      let confirmed = false;
      const d = this.dialog(title, '<p></p><div class="stip-confirm-actions"><button type="button" data-confirm="cancel" autofocus>取消</button><button type="button" data-confirm="yes">确认</button></div>');
      d.body.querySelector('p').textContent = text;
      d.onClose(() => resolve(confirmed));
      d.body.addEventListener('click', event => {
        const button = event.target.closest('[data-confirm]');
        if (!button) return;
        confirmed = button.dataset.confirm === 'yes';
        d.close();
      });
    });
  }, dialog(title,html) {
    if (!doc.querySelector('link[data-stip-replacement]')) {
      for (const file of ['replacement.css', 'fast-scroll.css']) {
        const css = doc.createElement('link');
        css.rel = 'stylesheet';
        css.href = new URL(file, import.meta.url).href;
        css.dataset.stipReplacement = '';
        doc.head.append(css);
      }
    }
    const el = doc.createElement('dialog');
    el.className = 'stip-replace-dialog';
    el.setAttribute('aria-label', title);
    el.innerHTML = '<header><strong></strong><button type="button" aria-label="关闭">×</button></header><div></div>';
    el.querySelector('strong').textContent = title;
    const body = el.lastElementChild;
    body.innerHTML = html;
    doc.body.append(el);
    el.showModal();
    const controller = new doc.defaultView.AbortController();
    installFastScroll(doc.defaultView, el, controller.signal);
    el.querySelector('header button').onclick = () => el.close();
    el.addEventListener('close', () => { controller.abort(); el.remove(); }, {once:true});
    return {body,close:()=>el.close(),onClose:fn=>el.addEventListener('close',fn,{once:true})};
  }};
}
