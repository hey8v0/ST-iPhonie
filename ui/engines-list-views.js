// Pure view helpers extracted from ui/engines.js: Fish relay report, voice balance card rows,
// and extra-params fold markup. Stateless renderers with explicit read-only inputs.
import { esc, btn, field, textArea, groupTitle, help } from './common.js';
import { icon } from './icons.js';
import { billingDate } from './fish-account.js';
import { countExtraParams, normalizeExtraParams } from '../core/extra-params.js';

const number = n => Number(n).toLocaleString('zh-CN');

export const formatCustomAmount = (value, {prefix = '', unit = '', decimals = 2} = {}) => {
  const n = Number(value);
  const digits = Number.isInteger(decimals) ? Math.max(0, Math.min(4, decimals)) : 2;
  const formatted = Number.isFinite(n) ? n.toLocaleString('zh-CN', {minimumFractionDigits: digits, maximumFractionDigits: digits}) : '—';
  return `${prefix || ''}${formatted}${unit ? (prefix ? '' : ' ') + unit : ''}`;
};

export function fishProbeReportHTML(r, switched = '') {
  const where = r.relay ? '中转' : 'Fish Audio', path = p => `「${esc(r.base)}${p}」`;
  const speech = r.speech.status === 0 ? `✗ 连不上${where}：地址不对，或${r.relay ? '中转没有允许跨域（CORS）；酒馆用 HTTPS 打开时中转也要用 HTTPS' : '网络不通'}`
    : [401, 403].includes(r.speech.status) ? `✗ ${where}拒绝了密钥（${r.speech.status}）：请填写${r.relay ? '中转要求的' : '正确的'}密钥`
    : r.speech.status === 404 ? `✗ 合成接口 404：试过${path('/compat/v1/audio/speech')}${r.relay ? `和「${esc(r.openaiUrl || r.base + '/v1/audio/speech')}」` : ''}，${where}都不认。中转地址只填到这些路径前面为止；如果这个中转用的是别的路径，把它的说明发给插件作者。`
    : r.speech.status === 402 ? `✓ 合成接口通了，但${where}说额度不够（402）`
    : r.speech.status === 429 ? `✓ 合成接口通了，现在请求太多（429），稍后再试`
    : r.speech.status >= 500 ? `✗ ${where}自己出错了（HTTP ${r.speech.status}），稍后再试或者问问站长`
    : `✓ 合成接口通了（测试请求故意是空的，返回 ${r.speech.status} 是正常的）`;
  const kind = switched ? `<p class="probe-line">✓ 这个中转是${switched === 'openai' ? ' OpenAI 格式（/v1/audio/speech）' : ' Fish 官方路径'}，已经自动切换</p>` : '';
  const voices = (r.detected || r.api) === 'openai' ? '— 这种中转没有音色列表：在角色的「音色」里直接填 Fish 的音色 ID' : r.voices.ok ? '✓ 音色列表也能读' : r.voices.status === 0 ? '— 读不到音色列表（不影响合成，音色 ID 可以手动填）' : `— 音色列表返回 ${r.voices.status}（不影响合成，音色 ID 可以手动填）`;
  return `<div class="group pad">${kind}<p class="probe-line">${speech}</p><p class="probe-line">${voices}</p></div>`;
}

export function customBalanceGroupHTML({ saved, needsKey, authOk, entry }) {
  const canQuery = (!needsKey || saved) && authOk;
  const b = entry?.value;
  const state = !authOk ? '需先确认新域名授权' : needsKey && !saved ? '填写密钥后可以查看' : entry?.loading && !b ? '读取中' : entry?.error && !b ? '读取失败' : '点右上角刷新查看';
  const fmtStatus = s => ({active: '生效中', trialing: '试用中', past_due: '待付款', incomplete: '未完成付款', free_disabled: '免费额度已停用'}[String(s || '').toLowerCase()] || s || '');
  const fmtTier = t => t ? t.charAt(0).toUpperCase() + t.slice(1).replace(/_/g, ' ') : '';
  let rows;
  if (b?.kind === 'balance') {
    rows = `<div class="setting-row"><span>当前余额</span><strong>${esc(formatCustomAmount(b.value, b))}</strong></div>`
      + (b.tier || b.status ? `<div class="setting-row"><span>账户状态</span><small>${esc([fmtTier(b.tier), fmtStatus(b.status)].filter(Boolean).join(' · '))}</small></div>` : '')
      + (b.pending === true ? `<div class="setting-row"><span>结算状态</span><small>有待结算款项</small></div>` : '')
      + (typeof b.free === 'boolean' ? `<div class="setting-row"><span>免费额度</span><small>${b.free ? '还有' : '没有或已用完'}</small></div>` : '');
  } else if (b?.kind === 'quota') {
    const ratio = b.limit ? Math.min(1, b.used / b.limit) : 0;
    const unit = b.unit ? ' ' + b.unit : '';
    rows = (b.tier || b.status ? `<div class="setting-row"><span>档位</span><small>${esc([fmtTier(b.tier), fmtStatus(b.status)].filter(Boolean).join(' · '))}</small></div>` : '')
      + `<div class="field balance-meter"><div class="meter-label"><span>本期已用</span><output>${esc(number(b.used))}${b.limit ? ' / ' + esc(number(b.limit)) : ''}${esc(unit)}</output></div><span class="meter-track" role="img" aria-label="已用 ${Math.round(ratio * 100)}%"><i style="width:${(ratio * 100).toFixed(1)}%"></i></span></div>`
      + `<div class="setting-row"><span>剩余额度</span><strong>${esc(number(b.left))}${esc(unit)}</strong></div>`
      + (b.resetAt ? `<div class="setting-row"><span>下次重置</span><small>${esc(billingDate(b.resetAt) || '—')}</small></div>` : '');
  } else if (b?.kind === 'usage') {
    rows = `<div class="setting-row"><span>当前已用</span><strong>${esc(formatCustomAmount(b.used, b))}</strong></div>`
      + (b.period ? `<div class="setting-row"><span>统计周期</span><small>${esc(b.period)}</small></div>` : '')
      + (b.tier || b.status ? `<div class="setting-row"><span>账户状态</span><small>${esc([fmtTier(b.tier), fmtStatus(b.status)].filter(Boolean).join(' · '))}</small></div>` : '');
  } else {
    rows = `<div class="setting-row"><span>账户额度</span><small>${esc(state)}</small></div>`;
  }
  return '<section data-voice-balance-group>' + groupTitle('额度', help('按当前预设声明的余额接口读取（支持余额、额度进度、已用量三种模式）；配音后自动更新，查询失败不会影响正常配音。') + btn('refresh-balance', icon('refresh') + '刷新', 'chip-button', canQuery ? '' : 'disabled'))
    + `<div class="group${b?.kind === 'quota' ? ' pad' : ''}">${rows}</div>${entry?.error ? `<p class="error-copy hint">${esc(entry.error)}</p>` : ''}` + '</section>';
}

export function pricedBalanceGroupHTML({ engine, saved, entry }) {
  const b = entry?.value;
  const state = !saved ? '填写密钥后可以查看' : entry?.loading && !b ? '读取中' : entry?.error && !b ? '读取失败' : '';
  let rows;
  if (b?.kind === 'characters') {
    const ratio = b.limit ? Math.min(1, b.used / b.limit) : 0;
    const status = {active: '生效中', trialing: '试用中', past_due: '待付款', incomplete: '未完成付款', free_disabled: '免费额度已停用'}[b.status] || '';
    const tier = b.tier ? b.tier.charAt(0).toUpperCase() + b.tier.slice(1).replace(/_/g, ' ') : '未知';
    rows = `<div class="setting-row"><span>档位</span><small>${esc(tier)}${status ? ' · ' + status : ''}</small></div>
        <div class="field balance-meter"><div class="meter-label"><span>本期已用</span><output>${number(b.used)} / ${number(b.limit)}</output></div><span class="meter-track" role="img" aria-label="已用 ${Math.round(ratio * 100)}%"><i style="width:${(ratio * 100).toFixed(1)}%"></i></span></div>
        <div class="setting-row"><span>剩余额度</span><strong>${number(b.left)}</strong></div>
        <div class="setting-row"><span>下次重置</span><small>${b.resetAt ? billingDate(b.resetAt) || '—' : '—'}</small></div>`;
  } else if (b?.kind === 'credit') {
    rows = `<div class="setting-row"><span>API 余额</span><strong>$${b.credit.toFixed(2)}</strong></div>
        <div class="setting-row"><span>免费额度</span><small>${b.free ? '还有' : '没有或已用完'}</small></div>`;
  } else rows = `<div class="setting-row"><span>额度</span><small>${state || '—'}</small></div>`;
  return '<section data-voice-balance-group>' + groupTitle('额度', help(engine === 'eleven' ? '每生成一句新语音后自动重新读取。ElevenLabs 按字符扣积分，v3/v4 等模型的倍率以官网为准。' : '每生成一句新语音后自动重新读取。金额是 Fish Audio 后台的 API 余额。') + btn('refresh-balance', icon('refresh') + '刷新', 'chip-button', saved ? '' : 'disabled'))
    + `<div class="group${b?.kind === 'characters' ? ' pad' : ''}">${rows}</div>${entry?.error ? `<p class="error-copy hint">${esc(entry.error)}</p>` : ''}` + '</section>';
}

export function extraParamsFoldHTML(prefix, extraParams, isEmbed) {
  const extra = normalizeExtraParams(extraParams);
  const filled = countExtraParams(extra);
  const bodyPlaceholder = isEmbed
    ? 'YAML 或 JSON 对象，示例：\ndimensions: 1024\nencoding_format: float'
    : 'YAML 或 JSON 对象，示例：\ntop_k: 20\nrepetition_penalty: 1.1';
  const excludePlaceholder = isEmbed
    ? 'YAML 数组或每行一个参数名，示例：\n- truncate'
    : 'YAML 数组或每行一个参数名，示例：\n- frequency_penalty\n- presence_penalty';
  const headerPlaceholder = 'YAML 或 JSON 对象，示例：\nCustomHeader: 自定义值\nAnotherHeader: 自定义值';
  return `<details class="extra-params-fold" data-extra-fold="${prefix}">
      <summary><span>附加参数</span><small data-extra-badge="${prefix}">${filled ? `已填 ${filled} 项` : '点击展开'}</small></summary>
      <div class="extra-params-body">
        <p class="hint">写法与酒馆原生 Custom 源的「附加参数」相同，支持 YAML 或 JSON，每套接口单独保存。</p>
        ${field('包括主体参数', textArea(prefix + '-extra-includeBody', extra.includeBody || '', `rows="4" spellcheck="false" placeholder="${esc(bodyPlaceholder)}"`), '合并到请求主体 JSON 中的额外字段（YAML 或 JSON 对象）。')}
        ${field('排除主体参数', textArea(prefix + '-extra-excludeBody', extra.excludeBody || '', `rows="3" spellcheck="false" placeholder="${esc(excludePlaceholder)}"`), '发送前从请求主体中删除的参数名（YAML 数组、JSON 数组或每行一个字段名）。')}
        ${field('包括请求标头', textArea(prefix + '-extra-includeHeaders', extra.includeHeaders || '', `rows="3" spellcheck="false" placeholder="${esc(headerPlaceholder)}"`), '追加到 HTTP 请求头的自定义标头（YAML 或 JSON 对象）。')}
      </div>
    </details>`;
}
