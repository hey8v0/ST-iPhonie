// Pure request builder for Journal <-> Draw 1-click generation.
// Mirrors Visual Novel's transparent-background convention:
// - When current image engine is NovelAI V5: calls native `transparent: true` + `2::transparent background::`.
// - When current image engine is non-V5 (NAI V4.5/V4/V3, Universal GPT/Gemini, ComfyUI):
//   draws on a clean key colour / simple background so cutout-editor.js can strip it cleanly.

import { activeStyle, sizeFor } from '../draw.js';
import { isV5 } from '../novelai.js';
import { keyColorFor, SPRITE_NEGATIVE, SPRITE_RULE } from '../vn.js';

const ITEM_RULE = 'no humans, rpg item icon, game inventory prop, solo object, centered, crisp silhouette, high detail';
const ITEM_NEGATIVE = 'human, person, girl, boy, hands, text, watermark, signature, frame, border, multiple items, messy background';

export function isJournalV5TransparentEngine(settings) {
  const draw = settings?.draw || {};
  const engine = draw.engine || 'nai';
  return engine === 'nai' && isV5(draw.params?.model || '');
}

/**
 * Builds a ready-to-send `api.generateImage` request for:
 * - target: 'hero' | 'character' | 'item'
 */
export function buildJournalDrawRequest(settings, {
  target = 'hero',
  name = '',
  appearance = '',
  wear = '',
  desc = '',
  extra = '',
  seed = -1,
} = {}) {
  const draw = settings?.draw || {};
  const style = activeStyle(draw) || {};
  const head = [style.artist, style.positive].map(x => String(x || '').trim()).filter(Boolean);
  const clearV5 = isJournalV5TransparentEngine(settings);
  const cleanName = String(name || '').trim();
  const cleanExtra = String(extra || '').trim();

  const baseParams = { width: 832, height: 1216, ...(draw.params || {}) };
  if (target === 'item') {
    const subject = [cleanName, String(desc || '').trim(), cleanExtra].filter(Boolean).join(', ');
    const hasBg = /\bbackground\b/i.test(subject);
    const backdrop = hasBg
      ? ''
      : clearV5
        ? '2::transparent background::'
        : 'simple background, white background';
    return {
      v5Transparent: clearV5 && !!backdrop,
      prompt: [...head, ITEM_RULE, subject, backdrop].filter(Boolean).join(', '),
      negative: [String(style.negative || '').trim(), ITEM_NEGATIVE].filter(Boolean).join(', '),
      characters: [],
      params: {
        ...baseParams,
        ...sizeFor(baseParams, '方'),
        seed: Number.isInteger(seed) && seed >= 0 ? seed : -1,
        transparent: clearV5 && !!backdrop,
      },
    };
  }

  // 'hero' | 'character'
  const route = target === 'character'
    ? (settings?.routes || []).find(r => r.name === cleanName)
    : null;
  const baseLooks = String(appearance || route?.appearance || '').trim();
  const wearPart = String(wear || '').trim();
  const looks = [baseLooks, wearPart && !baseLooks.toLowerCase().includes(wearPart.toLowerCase()) ? wearPart : ''].filter(Boolean).join(', ');
  const rule = String(settings?.vn?.rule || SPRITE_RULE).trim();
  const hasBg = /\bbackground\b/i.test(`${rule}, ${cleanExtra}, ${looks}`);
  const backdrop = hasBg
    ? ''
    : clearV5
      ? '2::transparent background::'
      : `simple background, ${keyColorFor(looks)} background`;

  const promptParts = [...head, rule, cleanExtra, backdrop, looks ? '' : cleanName].filter(Boolean);
  return {
    v5Transparent: clearV5 && !!backdrop,
    prompt: promptParts.join(', '),
    negative: [String(style.negative || '').trim(), SPRITE_NEGATIVE].filter(Boolean).join(', '),
    characters: looks ? [{ prompt: looks, negative: String(route?.negative || '').trim(), position: -1 }] : [],
    params: {
      ...baseParams,
      ...sizeFor(baseParams, '竖'),
      seed: Number.isInteger(seed) && seed >= 0 ? seed : -1,
      transparent: clearV5 && !!backdrop,
    },
  };
}
