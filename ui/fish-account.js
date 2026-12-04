import {esc, btn, groupTitle} from './common.js';
import {icon} from './icons.js';
// Keep the precision reported by the service. A calendar date by itself has no time zone or clock time.
export function billingDate(value) {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value.replaceAll('-', '/');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const withSeconds = typeof value === 'number' || /[T ]\d{2}:\d{2}:\d{2}/.test(value);
  return date.toLocaleString('zh-CN', {year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', ...(withSeconds ? {second:'2-digit'} : {}), hour12:false});
}
const num = n => Number(n).toLocaleString('zh-CN');
export function fishAccountFacts(value) {
  const a = value?.account; if (!a) return '';
  const cycle = billingDate(a.cycleEndsAt);
  const fields = [['团队',a.team],['套餐',a.plan],['订阅包',a.package == null ? '' : num(a.package)],['额外积分',a.extra == null ? '' : num(a.extra)],['本期结束',cycle]];
  return `<dl class="fish-account-facts">${fields.filter(([,v])=>v!=null&&v!=='').map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
}
export function fishAccount(status, credits) {
  const connected = !!status?.connected;
  return groupTitle('订阅账户') + `<section class="group pad fish-account">
    <div class="fish-account-head"><span class="fish-account-icon">${icon('wave')}</span><div><strong>Fish 网页订阅</strong><small>${connected ? status.transport === 'tt-mcp' ? '通过 TT 内置 MCP' : '订阅积分已启用' : '连接后可用订阅积分配音'}</small></div><span class="fish-account-badge${connected ? ' on' : ''}">${connected ? '已连接' : '未连接'}</span></div>
    ${connected ? `<div data-fish-account-facts>${fishAccountFacts(credits?.value)}</div><p class="hint" data-fish-credit-note></p>` : '<p class="hint">在 Fish 官方页面授权并选择团队。</p>'}
    <div class="actions">${connected ? btn('fish-refresh',icon('refresh')+'刷新积分','secondary',credits?.loading?'disabled':'')+btn('fish-account-menu','管理连接','text-button') : btn('fish-subscription','连接 Fish 账户','primary')+btn('fish-diagnose','连接诊断','text-button')}</div>
    <details class="fish-account-help"><summary>连接说明</summary><p class="help-copy">${status?.transport === 'tt-mcp' ? '积分和配音通过 TT 内置 MCP 使用。短期访问凭据保存在 TT 专用连接的本地配置中，可能随 TT 数据备份保存；刷新时更新，断开时清理。已有登录可以直接刷新积分，无需重新授权。' : '在「计费通道」选择网页订阅积分后，配音会使用所连接团队的积分。ST 遇到来源拒绝时需要管理员开启酒馆转发。'}授权完成不代表订阅调用一定成功；遇到错误请查看连接诊断。</p></details>
  </section>`;
}
