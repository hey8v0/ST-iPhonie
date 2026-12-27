// Column allocation and block read/write helpers for a 16×16 world column, separated from gen.js
// so structure generators (village, monument, desert, ocean) do not form a static import cycle with gen.js.
import {MINY, HEIGHT, SECTIONS} from './blocks.js';

/** A new column: {cx, cz, sections: [Uint16Array(4096) | null] × 24, height: Int16Array(256), biome: Uint8Array(256)}. */
export function newColumn(cx, cz) { return {cx, cz, sections: new Array(SECTIONS).fill(null), height: new Int16Array(256), biome: new Uint8Array(256)}; }
export function getBlock(col, x, y, z) { const s = col.sections[(y - MINY) >> 4]; return s ? s[((y - MINY) & 15) << 8 | z << 4 | x] : 0; }
export function setBlock(col, x, y, z, v) {
  if (y < MINY || y >= MINY + HEIGHT) return;
  const si = (y - MINY) >> 4;
  let s = col.sections[si];
  if (!s) { if (!v) return; s = col.sections[si] = new Uint16Array(4096); }
  s[((y - MINY) & 15) << 8 | z << 4 | x] = v;
}
