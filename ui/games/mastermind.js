// 超级密码机 (Super Codebreaker / Mastermind Handheld):
// Modeled after a tactile neon-lime / matte-charcoal LED handheld cipher console.
// Supports 4 difficulties (入门 4色无重 / 进阶 6色无重 / 高手 6色可重 / 宗师 7色5位)
// and 3 modes: 单人破译 (Solo), AI 破译 (You set code, AI uses real Knuth/entropy deduction),
// and 双人互出 (Pass-and-play with privacy cover).

import {thinkDelay} from './kit.js';

export const MM_COLORS = Object.freeze([
  {id: 0, name: '红', key: 'R', hex: '#ff4757', glow: '#ff6b81', sym: '●'},
  {id: 1, name: '橙', key: 'O', hex: '#ff8c24', glow: '#ffa94d', sym: '▲'},
  {id: 2, name: '黄', key: 'Y', hex: '#ffd43b', glow: '#ffe066', sym: '◆'},
  {id: 3, name: '绿', key: 'G', hex: '#2ed573', glow: '#63e6be', sym: '■'},
  {id: 4, name: '青', key: 'C', hex: '#18dcff', glow: '#66e9ff', sym: '✦'},
  {id: 5, name: '蓝', key: 'B', hex: '#4c7cf3', glow: '#74a0ff', sym: '★'},
  {id: 6, name: '紫', key: 'P', hex: '#b06bff', glow: '#cc99ff', sym: '♥'},
]);

export const MM_DIFFS = Object.freeze({
  easy: {key: 'easy', label: '入门', note: '4色4位 · 无重复', colors: 4, slots: 4, repeat: false, rows: 7, mult: 1},
  mid: {key: 'mid', label: '进阶', note: '6色4位 · 无重复', colors: 6, slots: 4, repeat: false, rows: 7, mult: 2},
  hard: {key: 'hard', label: '高手', note: '6色4位 · 可重复', colors: 6, slots: 4, repeat: true, rows: 7, mult: 3},
  master: {key: 'master', label: '宗师', note: '7色5位 · 可重复', colors: 7, slots: 5, repeat: true, rows: 8, mult: 5},
});

const MODES = Object.freeze({
  solo: {key: 'solo', label: '单人破译'},
  ai: {key: 'ai', label: '我设·AI猜'},
  duo: {key: 'duo', label: '双人互出'},
});

/** Evaluates a guess against the secret code.
 *  exact (绿灯): right color in the exact right position.
 *  misplaced (白灯): right color in the wrong position. */
export function evaluateGuess(secret, guess) {
  const n = secret.length;
  let exact = 0, misplaced = 0;
  const sRem = new Int8Array(8), gRem = new Int8Array(8);
  for (let i = 0; i < n; i++) {
    if (secret[i] === guess[i]) exact++;
    else {
      if (secret[i] >= 0 && secret[i] < 8) sRem[secret[i]]++;
      if (guess[i] >= 0 && guess[i] < 8) gRem[guess[i]]++;
    }
  }
  for (let c = 0; c < 8; c++) misplaced += Math.min(sRem[c], gRem[c]);
  return {exact, misplaced};
}

/** Generates a random valid secret for the given difficulty. */
export function generateSecret(diffKey = 'mid', rng = Math.random) {
  const d = MM_DIFFS[diffKey] || MM_DIFFS.mid;
  if (!d.repeat) {
    const pool = Array.from({length: d.colors}, (_, i) => i);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, d.slots);
  }
  return Array.from({length: d.slots}, () => Math.floor(rng() * d.colors));
}

/** Builds all valid candidate codes for 4-slot difficulties (<= 1296 codes). */
export function allCandidates(diffKey = 'mid') {
  const d = MM_DIFFS[diffKey] || MM_DIFFS.mid;
  if (d.slots > 4) return [];
  const out = [];
  const cur = new Array(d.slots);
  const used = new Uint8Array(d.colors);
  function dfs(pos) {
    if (pos === d.slots) { out.push(cur.slice()); return; }
    for (let c = 0; c < d.colors; c++) {
      if (!d.repeat && used[c]) continue;
      used[c] = 1;
      cur[pos] = c;
      dfs(pos + 1);
      used[c] = 0;
    }
  }
  dfs(0);
  return out;
}

/** Filters candidate codes to those producing the exact same clue against `guess`. */
export function filterCandidates(candidates, guess, clue) {
  return candidates.filter(cand => {
    const r = evaluateGuess(cand, guess);
    return r.exact === clue.exact && r.misplaced === clue.misplaced;
  });
}

function sampleConsistent5(d, history, limit = 600, rng = Math.random) {
  const matches = code => history.every(h => {
    const r = evaluateGuess(code, h.guess);
    return r.exact === h.exact && r.misplaced === h.misplaced;
  });
  const found = [];
  const seen = new Set();
  // First deterministic scan if history narrows heavily, or fast randomized search + backtracking
  const cur = new Array(d.slots);
  let visited = 0;
  function dfs(pos) {
    if (found.length >= limit || visited > 22000) return;
    if (pos === d.slots) {
      visited++;
      if (matches(cur)) {
        const key = cur.join(',');
        if (!seen.has(key)) { seen.add(key); found.push(cur.slice()); }
      }
      return;
    }
    const start = Math.floor(rng() * d.colors);
    for (let k = 0; k < d.colors; k++) {
      const c = (start + k) % d.colors;
      cur[pos] = c;
      dfs(pos + 1);
      if (found.length >= limit || visited > 22000) return;
    }
  }
  dfs(0);
  return found;
}

/** Real Mastermind deduction solver:
 *  - For 4-slot modes: exact candidate set + Knuth/expected-remaining partition minimization.
 *  - For 5-slot Master mode: consistent-set sampling + entropy partition scoring. */
export function chooseMastermindAiGuess(diffKey = 'mid', history = [], rng = Math.random) {
  const d = MM_DIFFS[diffKey] || MM_DIFFS.mid;
  if (!history.length) {
    // Classic information-maximizing opening guesses
    if (d.slots === 5) return [0, 0, 1, 2, 3];
    if (!d.repeat) return [0, 1, 2, 3];
    return [0, 0, 1, 1];
  }
  if (d.slots <= 4) {
    let cands = allCandidates(diffKey);
    for (const h of history) cands = filterCandidates(cands, h.guess, h);
    if (!cands.length) return {guess: generateSecret(diffKey, rng), remaining: 0};
    if (cands.length <= 2) return {guess: cands[0], remaining: cands.length};
    // Score candidate probes using expected remaining partition size (fast & optimal ~4.3 avg moves)
    const probes = cands.length <= 160 ? cands : cands.filter((_, i) => i % Math.ceil(cands.length / 120) === 0);
    let bestGuess = cands[0], bestScore = Infinity;
    const buckets = new Int32Array(36);
    for (const probe of probes) {
      buckets.fill(0);
      let maxB = 0, sumSq = 0;
      for (const target of cands) {
        const r = evaluateGuess(target, probe);
        const key = r.exact * 6 + r.misplaced;
        buckets[key]++;
      }
      for (let i = 0; i < 36; i++) {
        const b = buckets[i];
        if (!b) continue;
        if (b > maxB) maxB = b;
        sumSq += b * b;
      }
      const sc = maxB * 1000 + sumSq / cands.length;
      if (sc < bestScore) { bestScore = sc; bestGuess = probe; }
    }
    return {guess: bestGuess, remaining: cands.length};
  }
  // 5-slot Master mode
  const cands = sampleConsistent5(d, history, 320, rng);
  if (!cands.length) return {guess: generateSecret(diffKey, rng), remaining: 0};
  if (cands.length <= 2) return {guess: cands[0], remaining: cands.length};
  const probes = cands.slice(0, Math.min(48, cands.length));
  let bestGuess = cands[0], bestScore = Infinity;
  const buckets = new Int32Array(42);
  for (const probe of probes) {
    buckets.fill(0);
    let sumSq = 0;
    for (const target of cands) {
      const r = evaluateGuess(target, probe);
      buckets[r.exact * 6 + r.misplaced]++;
    }
    for (let i = 0; i < 42; i++) sumSq += buckets[i] * buckets[i];
    if (sumSq < bestScore) { bestScore = sumSq; bestGuess = probe; }
  }
  return {guess: bestGuess, remaining: cands.length};
}

export default {
  id: 'mastermind', name: '超级密码机', icon: 'arcmastermind', art: '🔐',
  accent: '#52b748', accentLight: '#e4fad0', continuous: true,
  note: 'LED 掌机破译，单双人皆可',
  how: '点亮彩色密码键，按下右下角橙色确认旋钮！右侧绿灯＝颜色与位置全对，白灯＝颜色对但位置错。支持单人破译、我设密码给 AI 猜、双人同屏互出密码。',
  make({doc, win, host, api, saved}) {
    const root = doc.createElement('div');
    root.className = 'mm-wrap';
    host.append(root);

    let diffKey = 'mid';
    let mode = 'solo';
    let phase = 'play'; // 'setup' | 'handoff' | 'play' | 'over'
    let secret = [];
    let history = []; // [{guess: number[], exact: number, misplaced: number}]
    let draft = []; // active row slots: number | -1
    let pickColor = 0;
    let activePos = 0;
    let streak = 0;
    let totalScore = 0;
    let aiRemaining = 0;
    let aiTimer = 0;
    let won = false;
    let statusText = '';
    let shakeRow = false;

    const diff = () => MM_DIFFS[diffKey] || MM_DIFFS.mid;

    function clearTimer() {
      if (aiTimer) { win.clearTimeout(aiTimer); aiTimer = 0; }
    }

    function emptyDraft() {
      return new Array(diff().slots).fill(-1);
    }

    function startNew({keepScore = false, nextMode = mode, nextDiff = diffKey} = {}) {
      clearTimer();
      mode = MODES[nextMode] ? nextMode : 'solo';
      diffKey = MM_DIFFS[nextDiff] ? nextDiff : 'mid';
      if (!keepScore) { totalScore = 0; streak = 0; api.score(0); }
      history = [];
      draft = emptyDraft();
      activePos = 0;
      pickColor = 0;
      aiRemaining = 0;
      won = false;
      shakeRow = false;
      api.hideOver();

      if (mode === 'solo') {
        secret = generateSecret(diffKey);
        phase = 'play';
        statusText = `第 1 / ${diff().rows} 次 · 点色块填满后按橙色确认`;
      } else if (mode === 'ai') {
        secret = [];
        phase = 'setup';
        statusText = `请先设好 ${diff().slots} 位秘密密码，看 AI 几步破译！`;
      } else {
        secret = [];
        phase = 'setup';
        statusText = `出题方请悄悄设好 ${diff().slots} 位密码（别让对方偷看）`;
      }
      render();
      api.save();
    }

    function validateCode(code) {
      const d = diff();
      if (code.length !== d.slots || code.some(c => c < 0 || c >= d.colors)) {
        return `请先填满全部 ${d.slots} 个密码键`;
      }
      if (!d.repeat && new Set(code).size !== d.slots) {
        return `${d.label}模式不允许重复颜色`;
      }
      return '';
    }

    function flashInvalid(msg) {
      statusText = msg;
      shakeRow = true;
      api.sound('miss');
      render();
      win.setTimeout(() => { shakeRow = false; root.querySelector('.mm-row.is-shake')?.classList.remove('is-shake'); }, 360);
    }

    function assignColor(colorId, pos = -1) {
      if (phase !== 'play' && phase !== 'setup') return;
      if (phase === 'play' && mode === 'ai') return;
      const d = diff();
      if (colorId < 0 || colorId >= d.colors) return;
      pickColor = colorId;
      let target = pos >= 0 ? pos : activePos;
      if (pos < 0) {
        // Prefer currently focused empty slot or first empty slot
        if (draft[target] !== -1) {
          const firstEmpty = draft.indexOf(-1);
          if (firstEmpty >= 0) target = firstEmpty;
        }
      }
      if (!d.repeat) {
        const dup = draft.indexOf(colorId);
        if (dup >= 0 && dup !== target) draft[dup] = -1;
      }
      draft[target] = colorId;
      const nextEmpty = draft.indexOf(-1);
      activePos = nextEmpty >= 0 ? nextEmpty : (target + 1) % d.slots;
      api.sound('ledKey', {step: colorId});
      render();
      api.save();
    }

    function tapSlot(pos) {
      if (phase !== 'play' && phase !== 'setup') return;
      if (phase === 'play' && mode === 'ai') return;
      const d = diff();
      if (pos < 0 || pos >= d.slots) return;
      activePos = pos;
      if (draft[pos] === -1) {
        assignColor(pickColor, pos);
      } else {
        // Cycle to next allowed color
        let next = (draft[pos] + 1) % d.colors;
        if (!d.repeat) {
          for (let k = 0; k < d.colors; k++) {
            const c = (draft[pos] + 1 + k) % d.colors;
            if (!draft.includes(c) || c === draft[pos]) { next = c; break; }
          }
        }
        draft[pos] = next;
        pickColor = next;
        api.sound('ledKey', {step: next});
        render();
        api.save();
      }
    }

    function clearDraft() {
      if (phase !== 'play' && phase !== 'setup') return;
      if (phase === 'play' && mode === 'ai') return;
      draft = emptyDraft();
      activePos = 0;
      api.sound('tap');
      render();
      api.save();
    }

    function scheduleAiStep() {
      clearTimer();
      const d = diff();
      if (phase !== 'play' || mode !== 'ai') return;
      if (history.length >= d.rows) return;
      statusText = `AI 正在分析线索（第 ${history.length + 1} / ${d.rows} 步）……`;
      render();
      aiTimer = win.setTimeout(() => {
        aiTimer = 0;
        if (phase !== 'play' || mode !== 'ai') return;
        const picked = chooseMastermindAiGuess(diffKey, history);
        const guess = Array.isArray(picked) ? picked : picked.guess;
        aiRemaining = Array.isArray(picked) ? 0 : picked.remaining;
        const clue = evaluateGuess(secret, guess);
        history.push({guess, ...clue});
        api.sound(clue.exact === d.slots ? 'vaultUnlock' : 'clueReveal', {exact: clue.exact, misplaced: clue.misplaced});
        if (clue.exact === d.slots) {
          phase = 'over';
          won = false;
          statusText = `AI 仅用 ${history.length} 步破译了你的密码！`;
          render();
          api.save();
          return;
        }
        if (history.length >= d.rows) {
          phase = 'over';
          won = true;
          const pts = d.mult * 250;
          totalScore += pts;
          api.score(totalScore);
          statusText = `太强了！AI 用光 ${d.rows} 次机会也没破译你的密码！`;
          render();
          api.save();
          return;
        }
        statusText = `AI 第 ${history.length} 步：${clue.exact} 绿 ${clue.misplaced} 白${aiRemaining ? ` · 剩余可能 ${aiRemaining}` : ''}`;
        render();
        api.save();
        scheduleAiStep();
      }, thinkDelay({fast: false, hard: true, quick: history.length === 0}));
    }

    function submitDial() {
      const d = diff();
      if (phase === 'handoff') {
        phase = 'play';
        draft = emptyDraft();
        activePos = 0;
        statusText = `猜题方开始！共 ${d.rows} 次机会`;
        api.sound('click', {style: 'toggle-metal', on: true});
        render();
        api.save();
        return;
      }
      if (phase === 'setup') {
        const err = validateCode(draft);
        if (err) { flashInvalid(err); return; }
        secret = draft.slice();
        draft = emptyDraft();
        activePos = 0;
        api.sound('dialConfirm');
        if (mode === 'duo') {
          phase = 'handoff';
          statusText = '密码已锁定！把手机交给对方开始破译';
          render();
          api.save();
        } else {
          phase = 'play';
          render();
          api.save();
          scheduleAiStep();
        }
        return;
      }
      if (phase !== 'play' || mode === 'ai') return;
      const err = validateCode(draft);
      if (err) { flashInvalid(err); return; }

      const guess = draft.slice();
      const clue = evaluateGuess(secret, guess);
      history.push({guess, ...clue});
      draft = emptyDraft();
      activePos = 0;

      if (clue.exact === d.slots) {
        phase = 'over';
        won = true;
        const rowsLeft = d.rows - history.length;
        if (mode === 'solo') {
          streak++;
          const gain = (rowsLeft + 2) * d.mult * 100 + (streak - 1) * 50;
          totalScore += gain;
          api.score(totalScore);
          api.sound('vaultUnlock');
          statusText = `破译成功！用了 ${history.length} 步 · +${gain} 分（${streak} 连胜）`;
        } else {
          api.sound('vaultUnlock');
          statusText = `猜题方用了 ${history.length} 步成功破译密码！`;
        }
        render();
        api.save();
        return;
      }

      api.sound('clueReveal', {exact: clue.exact, misplaced: clue.misplaced});

      if (history.length >= d.rows) {
        phase = 'over';
        won = false;
        const finalScore = totalScore;
        statusText = mode === 'duo'
          ? `出题方守住了密码！${d.rows} 次机会已用完`
          : `密码未解开，正确答案已揭晓`;
        render();
        if (mode === 'solo') {
          const prevStreak = streak;
          streak = 0;
          api.over({
            score: finalScore,
            win: finalScore > 0,
            text: finalScore > 0 ? `本轮破译 ${prevStreak} 局，累计 ${finalScore} 分` : `正确答案已显示在顶部灯槽`,
          });
        } else {
          api.save();
        }
        return;
      }

      statusText = `第 ${history.length} 次：${clue.exact} 绿 ${clue.misplaced} 白 · 还剩 ${d.rows - history.length} 次`;
      render();
      api.save();
    }

    function pegHTML(colorId, {active = false, hiddenCode = false, pos = -1, rowActive = false} = {}) {
      const col = colorId >= 0 ? MM_COLORS[colorId] : null;
      const cls = `mm-peg${col ? ' is-lit' : ''}${active ? ' is-focus' : ''}${hiddenCode ? ' is-secret' : ''}`;
      const style = col ? ` style="--peg-c:${col.hex};--peg-g:${col.glow}"` : '';
      const inner = hiddenCode ? '<span>?</span>' : col ? `<span>${col.sym}</span>` : '';
      if (rowActive) {
        return `<button type="button" class="${cls}" data-mm-pos="${pos}" aria-label="第 ${pos + 1} 位${col ? ' ' + col.name : ' 空'}"${style}>${inner}</button>`;
      }
      return `<span class="${cls}"${style} aria-label="${hiddenCode ? '隐藏密码' : col ? col.name : '空位'}">${inner}</span>`;
    }

    function clueHTML(exact, misplaced, slots) {
      const pips = [];
      for (let i = 0; i < slots; i++) {
        const cls = i < exact ? 'is-exact' : i < exact + misplaced ? 'is-near' : '';
        pips.push(`<i class="mm-clue-pip ${cls}"></i>`);
      }
      return `<div class="mm-clues mm-clues-${slots}" aria-label="${exact} 绿 ${misplaced} 白">${pips.join('')}</div>`;
    }

    function render() {
      const d = diff();
      const showSecret = phase === 'over' || (mode === 'ai' && phase === 'play');
      const segLeft = phase === 'setup'
        ? 'SET'
        : phase === 'handoff'
          ? 'LCK'
          : `${history.length}/${d.rows}`;

      // Top secret code bar (masked during play, revealed on over or in AI-cracks-yours mode)
      const secretBar = phase === 'setup'
        ? `<div class="mm-secret-bar is-setup">
            <span class="mm-secret-lbl">设密区</span>
            <div class="mm-secret-pegs">${draft.map((c, i) => pegHTML(c, {active: i === activePos, pos: i, rowActive: true})).join('')}</div>
            <button type="button" class="mm-mini-btn" data-mm-act="rand" title="随机一串密码">随机</button>
          </div>`
        : `<div class="mm-secret-bar${showSecret ? ' is-open' : ''}">
            <span class="mm-secret-lbl">${showSecret ? (mode === 'ai' ? '你的密码' : '密码揭晓') : '加密核心'}</span>
            <div class="mm-secret-pegs">${Array.from({length: d.slots}, (_, i) => pegHTML(showSecret ? (secret[i] ?? -1) : -1, {hiddenCode: !showSecret})).join('')}</div>
            <span class="mm-secret-tag">${d.repeat ? '可重' : '无重'}</span>
          </div>`;

      // Main 7/8-row LED matrix
      const rowsHTML = [];
      for (let r = 0; r < d.rows; r++) {
        const past = history[r];
        const isCurrent = phase === 'play' && mode !== 'ai' && r === history.length;
        const isShake = isCurrent && shakeRow;
        const rowCls = `mm-row${isCurrent ? ' is-cur' : ''}${past ? ' is-done' : ''}${isShake ? ' is-shake' : ''}`;
        const pegs = Array.from({length: d.slots}, (_, c) => {
          if (past) return pegHTML(past.guess[c]);
          if (isCurrent) return pegHTML(draft[c], {active: c === activePos, pos: c, rowActive: true});
          return pegHTML(-1);
        }).join('');
        const clues = past ? clueHTML(past.exact, past.misplaced, d.slots) : clueHTML(0, 0, d.slots);
        rowsHTML.push(`<div class="${rowCls}"><div class="mm-pegs mm-pegs-${d.slots}">${pegs}</div>${clues}</div>`);
      }

      // 7 progress indicator LEDs in the black bridge strip (just like the physical machine!)
      const stripDots = Array.from({length: d.rows}, (_, i) => {
        const lit = i < history.length ? (history[i].exact === d.slots ? 'is-win' : 'is-lit') : (i === history.length && phase === 'play' ? 'is-cur' : '');
        return `<i class="mm-strip-dot ${lit}"></i>`;
      }).join('');

      const canPick = (phase === 'play' && mode !== 'ai') || phase === 'setup';
      const dialReady = phase === 'handoff' || (canPick && draft.every(c => c >= 0));
      const dialLabel = phase === 'setup' ? (mode === 'duo' ? '锁定' : '开猜')
        : phase === 'handoff' ? '开始'
        : phase === 'over' ? '下局'
        : '确认';

      const paletteHTML = canPick
        ? `<div class="mm-palette" role="group" aria-label="选择颜色">${MM_COLORS.slice(0, d.colors).map(col => {
            const used = !d.repeat && draft.includes(col.id);
            return `<button type="button" class="mm-swatch${pickColor === col.id ? ' is-sel' : ''}${used ? ' is-used' : ''}" data-mm-col="${col.id}" style="--peg-c:${col.hex};--peg-g:${col.glow}" aria-label="${col.name}"><span>${col.sym}</span><small>${col.name}</small></button>`;
          }).join('')}<button type="button" class="mm-swatch mm-swatch-clear" data-mm-act="clear" aria-label="清空本行"><span>⌫</span><small>清空</small></button></div>`
        : '';

      const handoffOverlay = phase === 'handoff'
        ? `<div class="mm-handoff">
            <strong>密码已加密锁定</strong>
            <p>请把小手机交给猜题方，点击下方橙色旋钮开始破译！</p>
            <button type="button" class="primary" data-mm-act="dial">我准备好了，开始破译</button>
          </div>`
        : '';

      root.innerHTML = `<div class="mm-top">
        <div class="mm-seg" role="group" aria-label="玩法模式">${Object.values(MODES).map(m => `<button type="button" data-mm-mode="${m.key}" aria-pressed="${mode === m.key}">${m.label}</button>`).join('')}</div>
        <div class="mm-diffs" role="group" aria-label="难度选择">${Object.values(MM_DIFFS).map(df => `<button type="button" data-mm-diff="${df.key}" aria-pressed="${diffKey === df.key}">${df.label}</button>`).join('')}</div>
      </div>
      <div class="mm-status" role="status">${statusText}</div>
      <div class="mm-chassis">
        <div class="mm-ears" aria-hidden="true"><span></span><span></span></div>
        <div class="mm-plate">
          ${secretBar}
          <div class="mm-matrix">${rowsHTML.join('')}${handoffOverlay}</div>
        </div>
        <div class="mm-bridge">
          <div class="mm-strip" aria-hidden="true">${stripDots}</div>
          <span class="mm-brand">CODE·M</span>
        </div>
        <div class="mm-deck">
          <div class="mm-lcd" aria-label="进度显示">
            <span class="mm-lcd-val">${segLeft}</span>
            <small class="mm-lcd-sub">${d.note}</small>
          </div>
          <button type="button" class="mm-dial${dialReady ? ' is-ready' : ''}" data-mm-act="${phase === 'over' ? 'next' : 'dial'}" aria-label="${dialLabel}">
            <span>${dialLabel}</span>
          </button>
        </div>
      </div>
      ${paletteHTML}
      ${phase === 'over' ? `<div class="mm-foot-acts"><button type="button" class="primary" data-mm-act="next">${mode === 'solo' && won ? '继续下一局' : '再来一局'}</button>${mode === 'duo' ? '<button type="button" class="chip-button" data-mm-act="swap-duo">交换出题再玩</button>' : ''}</div>` : ''}`;
    }

    root.addEventListener('click', e => {
      const mBtn = e.target.closest('[data-mm-mode]');
      if (mBtn) {
        if (mBtn.dataset.mmMode !== mode) {
          api.sound('tap');
          startNew({keepScore: false, nextMode: mBtn.dataset.mmMode});
        }
        return;
      }
      const dBtn = e.target.closest('[data-mm-diff]');
      if (dBtn) {
        if (dBtn.dataset.mmDiff !== diffKey) {
          api.sound('tap');
          startNew({keepScore: false, nextDiff: dBtn.dataset.mmDiff});
        }
        return;
      }
      const colBtn = e.target.closest('[data-mm-col]');
      if (colBtn) { assignColor(Number(colBtn.dataset.mmCol)); return; }
      const posBtn = e.target.closest('[data-mm-pos]');
      if (posBtn) { tapSlot(Number(posBtn.dataset.mmPos)); return; }
      const actBtn = e.target.closest('[data-mm-act]');
      if (!actBtn) return;
      const act = actBtn.dataset.mmAct;
      if (act === 'clear') clearDraft();
      else if (act === 'rand') {
        draft = generateSecret(diffKey);
        activePos = 0;
        api.sound('rattle');
        render();
        api.save();
      } else if (act === 'dial') submitDial();
      else if (act === 'next' || act === 'swap-duo') {
        api.sound('tap');
        startNew({keepScore: mode === 'solo' && won});
      }
    });

    function key(e) {
      if (phase === 'over') return false;
      const d = diff();
      if (e.key >= '1' && e.key <= String(d.colors)) {
        assignColor(Number(e.key) - 1);
        return true;
      }
      if (e.key === 'Backspace') {
        const idx = draft.findLastIndex(c => c >= 0);
        if (idx >= 0) { draft[idx] = -1; activePos = idx; api.sound('tap'); render(); api.save(); }
        return true;
      }
      if (e.key === 'Enter') { submitDial(); return true; }
      return false;
    }

    // Restore or start fresh
    if (saved && MM_DIFFS[saved.diffKey] && MODES[saved.mode] && Array.isArray(saved.secret)) {
      diffKey = saved.diffKey;
      mode = saved.mode;
      phase = saved.phase === 'play' || saved.phase === 'setup' || saved.phase === 'handoff' ? saved.phase : 'play';
      secret = saved.secret.slice();
      history = Array.isArray(saved.history) ? saved.history.slice() : [];
      draft = Array.isArray(saved.draft) && saved.draft.length === diff().slots ? saved.draft.slice() : emptyDraft();
      streak = Number(saved.streak) || 0;
      totalScore = Number(saved.totalScore) || 0;
      api.score(totalScore);
      statusText = phase === 'setup' ? `请设好 ${diff().slots} 位密码` : `已恢复进度 · 第 ${history.length + 1} / ${diff().rows} 次`;
      render();
      if (mode === 'ai' && phase === 'play') scheduleAiStep();
    } else {
      startNew({keepScore: false});
    }

    return {
      restart: () => startNew({keepScore: false}),
      key,
      state: () => phase === 'over' && totalScore === 0 ? null : {diffKey, mode, phase, secret, history, draft, streak, totalScore},
      dispose: clearTimer,
    };
  },
};
