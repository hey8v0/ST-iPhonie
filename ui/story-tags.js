import { esc, select } from './common.js';
import { tagRules, tagRuleConflicts } from '../core/story/shared/tag-preview.js';
import { parseTagRule } from '../core/story/shared/text.js';

export function bindTagPreview(root, preview, notify) {
  const input = key => root.querySelector(`[data-field="${key}"]`);
  const readingTags = () => !root.querySelector('[data-include-tags-box]')?.hidden;
  const keys = ['includeTags','excludeTags'];
  const result = root.querySelector('[data-tag-result]');
  let last;
  function renderChips() {
    for (const key of keys) {
      root.querySelector(`[data-tag-chips="${key}"]`).innerHTML = tagRules(input(key).value).map((tag,i)=>
        `<button type="button" data-drop-tag="${key}" data-index="${i}" aria-label="移除 ${esc(tag)}">${esc(tag)} ×</button>`).join('');
    }
    result.replaceChildren();
  }
  function showSample(id) {
    const sample = last.samples.find(s=>s.id === Number(id));
    if (!sample) return;
    const output = result.querySelector('[data-tag-sample]');
    const summaryBlock = readingTags()
      ? `<strong>读取到 ${sample.count} 段摘要</strong>
      <pre class="story-code-box">${esc(sample.summary || '没有匹配的标签，检查是否填写了外层标签名。')}</pre>`
      : '';
    output.innerHTML = `<p class="story-preset-note">原文 ${sample.length} 字 · 已过滤 ${sample.removed} 字 · 正文检索 ${sample.bodyLength} 字</p>
      ${summaryBlock}
      <strong>检索正文预览</strong>
      <pre class="story-code-box">${esc(sample.body || '无正文')}</pre>
      <p class="story-preset-note">每项最多展示前 1800 字。测试不会保存或发送消息。</p>`;
  }
  function run(action) {
    if (!preview) throw Error('请刷新酒馆后重试标签预览');
    const rules = Object.fromEntries(keys.map(k=>[k,input(k).value]));
    last = preview(rules);
    const {tags,samples,matched} = last;
    if (!samples.length) { result.textContent = '最近 50 楼没有可读取的内容。'; return; }
    const canRead = readingTags();
    if (action === 'test') {
      const initial = (canRead && samples.find(s=>s.count)) || samples.find(s=>!s.user) || samples[0];
      const headerLine = canRead ? `最近 ${samples.length} 楼共匹配 ${matched} 段` : `最近 ${samples.length} 楼过滤预览`;
      result.innerHTML = `<div class="story-subcard">${headerLine}
        ${select('previewFloor',initial.id,samples.map(s=>[s.id,canRead ? `#${s.id} · ${s.user ? '用户' : 'AI'} · ${s.count} 段` : `#${s.id} · ${s.user ? '用户' : 'AI'} · 滤 ${s.removed} 字`]),'aria-label="预览楼层"')}
        <div data-tag-sample class="story-sheet-stack"></div></div>`;
      showSample(initial.id);
      return;
    }
    if (!tags.length) { result.textContent = '未识别到额外标签，可以手动填写。'; return; }
    const ruleLists = keys.map(k=>tagRules(rules[k]));
    const parsedLists = ruleLists.map(list=>list.map(parseTagRule));
    const choices = canRead ? [['keep','保留'],['read','读取摘要'],['exclude','排除']] : [['keep','保留'],['exclude','排除']];
    result.innerHTML = `<p class="story-preset-note">按出现次数排序。展开查看示例，应用后仍需保存设置。</p>` + tags.map(({name,count,example,floor},i)=>{
      const lower = name.toLowerCase();
      const isExcluded = parsedLists[1].some(p => !p.title && p.name.toLowerCase() === lower);
      const isIncluded = canRead && parsedLists[0].some(p => p.name.toLowerCase() === lower);
      const action = isExcluded ? 'exclude' : isIncluded ? 'read' : 'keep';
      return `<div class="story-subcard"><details class="story-details"><summary>${esc(name)} · ${count} 次</summary>
        <p class="story-preset-note">#${floor} ${esc(example || '暂无文字示例')}</p></details>
        ${select('tagChoice'+i,action,choices,`aria-label="${esc(name)} 的处理方式"`)}</div>`;
    }).join('') + '<button type="button" class="secondary" data-tag-action="apply">应用所选规则</button>';
  }
  root.addEventListener('input',e=>{
    if (keys.includes(e.target.dataset.field)) renderChips();
  });
  root.addEventListener('change',e=>{
    if (e.target.dataset.field === 'previewFloor') showSample(e.target.value);
  });
  root.addEventListener('click',e=>{
    const button = e.target.closest('[data-tag-action],[data-drop-tag]');
    if (!button) return;
    const {dropTag,index,tagAction} = button.dataset;
    try {
      if (dropTag) {
        const rules = tagRules(input(dropTag).value);
        rules.splice(Number(index),1);
        input(dropTag).value = rules.join(', ');
      } else if (tagAction === 'apply') {
        const sets = keys.map(k=>new Set(tagRules(input(k).value)));
        last.tags.forEach(({name},i)=>{
          const field = input('tagChoice'+i);
          if (field.value === field.querySelector('[selected]')?.value) return;
          const lower = name.toLowerCase();
          for (const tag of [...sets[0]]) {
            const p = parseTagRule(tag);
            if (p.key.toLowerCase() === lower || (field.value === 'exclude' && tagRuleConflicts(tag, name)) || (field.value === 'keep' && p.name.toLowerCase() === lower)) {
              sets[0].delete(tag);
            }
          }
          for (const tag of [...sets[1]]) {
            const p = parseTagRule(tag);
            if (p.key.toLowerCase() === lower || (field.value === 'read' && tagRuleConflicts(name, tag))) {
              sets[1].delete(tag);
            }
          }
          if (field.value !== 'keep') sets[field.value === 'read' ? 0 : 1].add(name);
        });
        keys.forEach((key,i)=>{ input(key).value = [...sets[i]].join(', '); });
      } else {
        run(tagAction);
        result.tabIndex = -1;
        result.focus({preventScroll:true});
        result.scrollIntoView?.({block:'start',inline:'nearest'});
        return;
      }
      input(dropTag || keys[0]).dispatchEvent(new root.ownerDocument.defaultView.Event('input',{bubbles:true}));
      input(dropTag || keys[0]).focus();
    } catch (error) { notify(error.message,{error:true}); }
  });
  renderChips();
}
