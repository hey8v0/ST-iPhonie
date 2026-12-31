// Compact in-viewer album picker for story pictures (long-press ♡ 收藏 or 更多 → 放入相簿).
// Adds/removes the picture in user albums without adding it to the ♥ Favorites album.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

const BACK_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
const CLOSE_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
const ADD_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const CHECK_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';
const ALBUM_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3 15 4.8-4.5a1.5 1.5 0 0 1 2.1 0L15 15.5"/><path d="m13.5 14 2.2-2a1.5 1.5 0 0 1 2 0L21 15"/><circle cx="8.5" cy="9.5" r="1.2" fill="currentColor" stroke="none"/></svg>';

export function buildAlbumPicker({
  doc = document,
  getAlbums,
  isInAlbum,
  onToggleAlbum,
  onCreateAlbum,
  onBack,
  onError = () => {},
  backLabel = '返回',
  direct = false,
}) {
  const wrap = doc.createElement('div');
  wrap.className = 'sttts-sp sttts-sp-viewer sttts-ap-viewer';
  let creating = false;
  let busy = false;

  const head = doc.createElement('div');
  head.className = 'sttts-sp-head';
  head.innerHTML = `<button type="button" class="sttts-sp-back" data-ap="back" aria-label="${esc(backLabel)}">${direct ? CLOSE_SVG : BACK_SVG}<span>${esc(backLabel)}</span></button><strong class="sttts-sp-title">放入相簿</strong><button type="button" class="sttts-sp-roll" data-ap="toggle-create" aria-expanded="false">${ADD_SVG}<span>新建</span></button>`;
  wrap.append(head);

  const hint = doc.createElement('p');
  hint.className = 'sttts-ap-hint';
  hint.textContent = '直接归入相簿，不会自动加入「♥ 收藏」';
  wrap.append(hint);

  const createBox = doc.createElement('div');
  createBox.className = 'sttts-ap-create';
  createBox.hidden = true;
  const input = doc.createElement('input');
  input.type = 'text';
  input.maxLength = 40;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = '输入新相簿名字…';
  input.setAttribute('aria-label', '新相簿名称');
  const submitBtn = doc.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'sttts-ap-submit';
  submitBtn.dataset.ap = 'create-submit';
  submitBtn.textContent = '创建并放入';
  createBox.append(input, submitBtn);
  wrap.append(createBox);

  const list = doc.createElement('div');
  list.className = 'sttts-sp-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-multiselectable', 'true');
  list.setAttribute('aria-label', '相簿列表');
  wrap.append(list);

  const toggleCreateBtn = head.querySelector('[data-ap="toggle-create"]');

  function syncCreateVisibility(albums) {
    const showCreate = creating || albums.length === 0;
    createBox.hidden = !showCreate;
    toggleCreateBtn.setAttribute('aria-expanded', String(showCreate));
    toggleCreateBtn.hidden = albums.length === 0;
  }

  function paint() {
    const albums = Array.isArray(getAlbums?.()) ? getAlbums() : [];
    syncCreateVisibility(albums);
    if (!albums.length) {
      list.innerHTML = '<p class="sttts-sp-empty">还没有自建相簿，填个名字就能新建并放入</p>';
      return;
    }
    list.innerHTML = albums.map(a => {
      const on = Boolean(isInAlbum?.(a.id));
      const count = Array.isArray(a.photos) ? a.photos.length : 0;
      return `<button type="button" class="sttts-sp-row${on ? ' is-active' : ''}" role="option" aria-selected="${on}" data-ap-album="${esc(a.id)}"${busy ? ' disabled' : ''}>`
        + `<span class="sttts-ap-ic" aria-hidden="true">${ALBUM_SVG}</span>`
        + `<span class="sttts-sp-text"><span class="sttts-sp-name">${esc(a.name)}</span><small class="sttts-sp-artist">${count} 张照片</small></span>`
        + (on ? `<span class="sttts-sp-mark" aria-label="已放入">${CHECK_SVG}<span>已放入</span></span>` : '<span class="sttts-ap-add">放入</span>')
        + '</button>';
    }).join('');
  }

  async function submitCreate() {
    if (busy) return;
    const name = input.value.trim();
    if (!name) {
      onError(Error('请先填写相簿名字'));
      input.focus({preventScroll: true});
      return;
    }
    busy = true;
    submitBtn.disabled = true;
    input.disabled = true;
    paint();
    try {
      await onCreateAlbum?.(name);
      input.value = '';
      creating = false;
    } catch (error) {
      onError(error);
    } finally {
      busy = false;
      submitBtn.disabled = false;
      input.disabled = false;
      if (wrap.isConnected) paint();
    }
  }

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      submitCreate();
      return;
    }
    if (e.key === 'Escape') {
      const albums = Array.isArray(getAlbums?.()) ? getAlbums() : [];
      if (creating && albums.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        creating = false;
        syncCreateVisibility(albums);
        toggleCreateBtn.focus({preventScroll: true});
      }
      return;
    }
    e.stopPropagation();
  });

  wrap.addEventListener('click', async e => {
    const btn = e.target.closest('button');
    if (!btn || !wrap.contains(btn)) return;
    e.preventDefault();
    e.stopPropagation();
    if (btn.dataset.ap === 'back') { onBack?.(); return; }
    if (btn.dataset.ap === 'toggle-create') {
      creating = !creating;
      paint();
      if (creating) input.focus({preventScroll: true});
      return;
    }
    if (btn.dataset.ap === 'create-submit') {
      await submitCreate();
      return;
    }
    const albumId = btn.dataset.apAlbum;
    if (!albumId || busy) return;
    const albums = Array.isArray(getAlbums?.()) ? getAlbums() : [];
    const target = albums.find(a => a.id === albumId);
    if (!target) return;
    const put = !isInAlbum?.(albumId);
    busy = true;
    paint();
    try {
      await onToggleAlbum?.(target, put);
    } catch (error) {
      onError(error);
    } finally {
      busy = false;
      if (wrap.isConnected) paint();
    }
  });

  paint();
  return {
    el: wrap,
    paint,
    focus: () => {
      if (!createBox.hidden) input.focus({preventScroll: true});
      else (list.querySelector('[data-ap-album]') || head.querySelector('[data-ap="back"]'))?.focus?.({preventScroll: true});
    },
  };
}
