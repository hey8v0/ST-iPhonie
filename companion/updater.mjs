// Safe self-updater for ST-iPhonie Companion.
// Supports both:
//   1. Git-installed plugins (Termux / PC `git clone`): runs `git pull --ff-only` safely without touching `data/`.
//   2. Folder-copied plugins: detects a newer bundled `ST-iPhonie/companion` folder inside the same SillyTavern install
//      and syncs code files in-place while strictly preserving `data/`.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHttpError } from './lib/router.mjs';

const execFileAsync = promisify(execFile);

export function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function readManifest(dir) {
  try {
    const raw = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8');
    const json = JSON.parse(raw);
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

/** Searches standard SillyTavern extension directories for a newer bundled ST-iPhonie/companion snapshot. */
export function findBundledCompanion(pluginRoot) {
  const stRoot = path.resolve(pluginRoot, '..', '..');
  const candidates = [
    path.join(stRoot, 'public', 'scripts', 'extensions', 'third-party', 'ST-iPhonie', 'companion'),
    path.join(stRoot, 'public', 'scripts', 'extensions', 'third-party', 'ST-TTS', 'companion'),
  ];
  const dataRoot = path.join(stRoot, 'data');
  try {
    if (fs.existsSync(dataRoot)) {
      for (const entry of fs.readdirSync(dataRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        candidates.push(path.join(dataRoot, entry.name, 'extensions', 'ST-iPhonie', 'companion'));
        candidates.push(path.join(dataRoot, entry.name, 'extensions', 'ST-TTS', 'companion'));
      }
    }
  } catch { /* ignore unreadable data subdirs */ }

  let best = null;
  for (const dir of candidates) {
    if (path.resolve(dir) === path.resolve(pluginRoot)) continue;
    const m = readManifest(dir);
    if (!m || m.id !== 'st-iphonie-companion' || !m.version) continue;
    if (!best || compareSemver(m.version, best.version) > 0) {
      best = { dir, version: m.version, manifest: m };
    }
  }
  return best;
}

async function copyTreePreservingData(srcDir, dstDir) {
  const entries = await fsp.readdir(srcDir, { withFileTypes: true });
  let copied = 0;
  for (const entry of entries) {
    if (entry.name === 'data' || entry.name === '.git' || entry.name === 'node_modules') continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await fsp.mkdir(dst, { recursive: true });
      copied += await copyTreePreservingData(src, dst);
    } else if (entry.isFile()) {
      await fsp.mkdir(path.dirname(dst), { recursive: true });
      await fsp.copyFile(src, dst);
      copied++;
    }
  }
  return copied;
}

export function createUpdater({ pluginRoot, reloadCore }) {
  const isGitRepo = () => fs.existsSync(path.join(pluginRoot, '.git'));

  async function inspect() {
    const current = readManifest(pluginRoot) || { version: '0.0.0' };
    const git = isGitRepo();
    const bundled = findBundledCompanion(pluginRoot);
    let gitAhead = false;
    let gitBranch = '';
    if (git) {
      try {
        const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: pluginRoot, timeout: 5000 });
        gitBranch = stdout.trim();
      } catch { /* git unavailable */ }
    }
    const bundledNewer = Boolean(bundled && compareSemver(bundled.version, current.version) > 0);
    return {
      version: current.version,
      installMode: git ? 'git' : 'folder',
      gitBranch,
      gitAhead,
      bundledAvailable: Boolean(bundled),
      bundledVersion: bundled?.version || '',
      bundledNewer,
      canAutoUpdate: git || bundledNewer,
      repoUrl: current.repoUrl || 'https://github.com/hey8v0/ST-iPhonie-companion',
    };
  }

  async function applyUpdate({ prefer = 'auto' } = {}) {
    const before = readManifest(pluginRoot)?.version || '0.0.0';
    const git = isGitRepo();
    const bundled = findBundledCompanion(pluginRoot);
    let method = '';
    let detail = '';

    if ((prefer === 'git' || prefer === 'auto') && git) {
      try {
        const { stdout, stderr } = await execFileAsync('git', ['pull', '--ff-only'], { cwd: pluginRoot, timeout: 30000 });
        method = 'git';
        detail = (stdout || stderr || '已执行 git pull').trim().slice(0, 400);
      } catch (err) {
        if (prefer === 'git' || !bundled) {
          throw createHttpError(500, `Git 拉取更新失败：${(err?.stderr || err?.message || '').trim().slice(0, 260)}`);
        }
      }
    }

    if (!method && bundled) {
      const copied = await copyTreePreservingData(bundled.dir, pluginRoot);
      method = 'extension-sync';
      detail = `已从本机 ST-iPhonie 扩展同步 ${copied} 个文件（data/ 用户数据已完整保留）`;
    }

    if (!method) {
      throw createHttpError(400, '当前是手动复制安装，且未检测到更高版本的扩展内置伴侣包；请在酒馆先更新 ST-iPhonie，或改用 git clone 安装以便一键拉取。');
    }

    const after = readManifest(pluginRoot)?.version || before;
    let reloaded = false;
    let reloadError = '';
    if (typeof reloadCore === 'function') {
      try {
        await reloadCore();
        reloaded = true;
      } catch (err) {
        reloadError = err?.message || '热重载失败，请重启酒馆生效';
      }
    }
    return {
      ok: true,
      method,
      previousVersion: before,
      version: after,
      updated: compareSemver(after, before) > 0 || detail.includes('Updating') || method === 'extension-sync',
      reloaded,
      restartRecommended: !reloaded,
      detail,
      ...(reloadError ? { reloadError } : {}),
    };
  }

  return { inspect, applyUpdate };
}
