// Chat long-memory settings defaults and normalization, kept as a leaf module with no back-imports
// so core/chat.js and core/memory.js share one source of truth without forming a static cycle.
export const MEMORY_LIMITS = Object.freeze({batch: [10, 200], stage: [2, 20], epic: [2, 20], recall: [0, 10], text: 6000, nodes: 600, chunk: 8, cap: 8000});

export function defaultMemory() {
  // story: the memory also goes into the story's own requests (off: it takes room there). storyKeys: the extension
  // prompts other plugins inject that hold the story's long memory, read into the phone's requests (更早的剧情).
  return {enabled: true, batch: 40, stage: 5, epic: 4, recall: 3, story: false, storyKeys: ['bakemono_memory', '1_memory']};
}

export const clampMemoryCount = (value, [min, max], fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function normalizeMemory(value) {
  const base = defaultMemory(), v = value && typeof value === 'object' ? value : {};
  return {
    enabled: v.enabled !== false,
    batch: clampMemoryCount(v.batch, MEMORY_LIMITS.batch, base.batch),
    stage: clampMemoryCount(v.stage, MEMORY_LIMITS.stage, base.stage),
    epic: clampMemoryCount(v.epic, MEMORY_LIMITS.epic, base.epic),
    recall: clampMemoryCount(v.recall, MEMORY_LIMITS.recall, base.recall),
    story: v.story === true,
    storyKeys: Array.isArray(v.storyKeys) ? [...new Set(v.storyKeys.map(k => String(k).trim().slice(0, 120)).filter(k => k && !k.startsWith('sttts.')))].slice(0, 20) : base.storyKeys,
  };
}
