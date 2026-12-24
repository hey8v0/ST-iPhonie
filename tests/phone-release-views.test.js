import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {APPS} from '../ui/apps.js';

const phone = readFileSync(new URL('../ui/phone.js', import.meta.url), 'utf8');

/** The Apps the phone closes when it is closed (their pages are let go), read out of the phone's own source. */
function releasedApps() {
  const match = phone.match(/const RELEASED = new Set\(\[([^\]]*)\]\)/);
  assert.ok(match, 'ui/phone.js 里应有 RELEASED 名单');
  return match[1].split(',').map(name => name.trim().replace(/^'|'$/g, '')).filter(Boolean);
}

test('小手机关闭时只回收只看数据的 App，播放、阅读、游戏类一律保留', () => {
  const released = releasedApps();
  // The Apps that play, read or run something of their own: closing their page could stop it.
  const keep = ['music', 'listen', 'bookshelf', 'browser', 'picbook', 'games', 'sounds', 'vn', 'paint', 'indie'];
  for (const name of keep) {
    assert.ok(APPS[name], `名单里的 ${name} 应是真实存在的 App`);
    assert.ok(!released.includes(name), `${name} 在关掉小手机后还可能继续播放或运行，不能回收`);
  }
  for (const name of released) assert.ok(APPS[name], `回收名单里的 ${name} 应是真实存在的 App`);
  // Every App is either closed with the phone or on purpose kept: a new one is not closed by accident.
  assert.deepEqual([...released, ...keep].sort(), Object.keys(APPS).sort(), '每个 App 都应明确归入「回收」或「保留」');
  for (const name of ['chat', 'assistant']) {
    assert.ok(released.includes(name), `${name} 的回复在酒馆页面里生成，界面可以回收`);
  }
});

test('回收只发生在小手机关闭时，不在 App 之间切换时', () => {
  const calls = [...phone.matchAll(/releaseViews\(\)/g)].length;
  assert.equal(calls, 2, 'releaseViews 只应被定义一次、调用一次');
  const closing = phone.match(/win\.stTtsPanelVisibility = \(visible, \{preserveView = false\} = \{\}\) => \{[\s\S]*?\n  \};/);
  assert.ok(closing, '应有 stTtsPanelVisibility');
  assert.match(closing[0], /if \(!visible\) \{[^\n]*\} releaseViews\(\);/, '回收应挂在「小手机关闭」分支上');
  const showHome = phone.match(/function showHome\(immediate = false\) \{[\s\S]*?\n  \}/);
  assert.ok(showHome, '应有 showHome');
  assert.ok(!/releaseViews\(\)/.test(showHome[0]), '回到桌面不回收');
  const open = phone.match(/function open\(name, roleId, from = null, opts = null\) \{[\s\S]*?\n  \}/);
  assert.ok(open, '应有 open');
  assert.ok(!/releaseViews\(\)/.test(open[0]), '打开别的 App 不回收');
});

test('回收时会先停掉视图的监听，再把页面从界面上拿掉', () => {
  const body = phone.match(/function releaseViews\(\) \{[\s\S]*?\n  \}/);
  assert.ok(body, '应有 releaseViews');
  assert.match(body[0], /view\.dispose\(\)/);
  assert.match(body[0], /views\.delete\(name\)/);
  assert.match(body[0], /view\.root\?\.remove\?\.\(\)/);
  // The App that is showing is left as it is: the next opening may bring the phone back to it.
  assert.match(body[0], /name === active/);
  // One App failing to close must not keep the others alive.
  assert.match(body[0], /try \{ view\.dispose\(\); \} catch \(error\)/);
});

test('关掉小手机或离开聊天不会打断正在生成的回复：只有「停止回复」按钮会取消', () => {
  // A chat's reply is written in the tavern page (host-chat.js), never in the phone's page: the page only watches.
  // So nothing the page does when it closes — letting the chat view go, leaving the chat App — may cancel one.
  const chat = readFileSync(new URL('../ui/chat.js', import.meta.url), 'utf8');
  const calls = [...chat.matchAll(/api\.chatCancel\?\.\(/g)];
  assert.equal(calls.length, 1, '整个聊天界面只能有一处取消回复');
  // The one call, and the button that makes it: a tap by the user on 停止回复.
  assert.match(chat, /case 'stop-reply': api\.chatCancel\?\.\(threadId\); break;/);
  assert.match(chat, /data-action="stop-reply"|btn\('stop-reply'/);
  // The chat view's own closing never reaches a cancel: it is read here in full.
  const dispose = chat.match(/v\.dispose = \(\) => \{ watchMessageList\(null\);[\s\S]*?\};/);
  assert.ok(dispose, '聊天视图应有自己的 dispose');
  assert.ok(!/chatCancel|chats\.cancel|\.abort\(/.test(dispose[0]), '聊天视图关闭时不能取消回复');
  // A reply asked for before the page closed is not reported as failed once the page is gone.
  assert.match(chat, /job\.catch\(error => \{\s*if \(error\?\.name === 'AbortError' \|\| v\.disposed\) return;/);
  // The assistant's reply is written in the tavern page too (host-assistant.js) and shown as it comes: its page
  // asks the tavern page whether a reply is still being written (assistantBusy), so a page opened again picks it up.
  const assistant = readFileSync(new URL('../ui/assistant.js', import.meta.url), 'utf8');
  for (const hook of ['v.leave = () => {', 'v.dispose = () => {']) {
    const body = assistant.slice(assistant.indexOf(hook));
    const end = body.indexOf('};');
    assert.ok(assistant.includes(hook), `助手应有 ${hook.slice(0, 9)}`);
    assert.ok(!/assistantCancel/.test(body.slice(0, end)), `助手 ${hook.slice(2, 8)} 时不能取消回复`);
  }
  // Cancelling is the user's own act only: the cancel button, or deleting the whole conversation.
  const cancels = [...assistant.matchAll(/api\.assistantCancel\?\.\(/g)];
  assert.equal(cancels.length, 2, '助手里取消回复的地方不应增加');
  assert.match(assistant, /case 'cancel': \{ const job = pending\.get\(threadId\); if \(job\) job\.cancelled = true; api\.assistantCancel\?\.\(threadId\); return; \}/);
  assert.match(assistant, /const busy = id => pending\.has\(id\) \|\| !!api\.assistantBusy\?\.\(id\);/, '重开的助手页面要能向酒馆页面问到回复是否还在生成');
});
