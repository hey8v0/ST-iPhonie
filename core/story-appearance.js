const colors = '(?:black|blue|blonde|blond|brown|white|silver|grey|gray|green|purple|red|pink|orange|aqua|yellow|gold|golden|amber|violet)';
const length = '(?:very long|very short|medium|short|long)';
const hairLength = new RegExp(`^${length} hair$`);
const hairCombined = new RegExp(`^(${length}) (${colors}) hair$`);
const traits = new Map([
  ['发色', new RegExp(`^(?:${colors} hair|multicolored hair|two-tone hair|gradient hair)$`)],
  ['发长', hairLength],
  ['发型', /^(?:ponytail|side ponytail|high ponytail|low ponytail|twintails|braid|single braid|twin braids|side braid|hair bun|double bun|bob cut|hime cut|pixie cut|curly hair|wavy hair|straight hair|hair down)$/],
  ['瞳色', new RegExp(`^(?:${colors} eyes|heterochromia)$`)],
  ['孕态', /^(?:pregnant|visibly pregnant|pregnancy|pregnant woman|large pregnant belly)$/],
  ['体态', /^(?:slender|skinny|petite|muscular|toned|chubby|plump)$/],
]);

const normalized = tag => String(tag).trim().toLowerCase().replaceAll('_', ' ').replace(/\s+/g, ' ');
const delimiters = {'{': '}', '[': ']'};
const weight = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)::';
const weighted = new RegExp(`^(${weight})([\\s\\S]*)::$`);

function tagsOf(text) {
  const terms = [], ends = [];
  let start = 0;
  for (const {0: mark, index} of text.matchAll(new RegExp(`${weight}|::|[{}\\[\\],]`, 'g'))) {
    if (mark === ends.at(-1)) ends.pop();
    else if (delimiters[mark]) ends.push(delimiters[mark]);
    else if (mark.length > 2) ends.push('::');
    else if (mark === ',' && !ends.length) { terms.push(text.slice(start, index)); start = index + 1; }
  }
  terms.push(text.slice(start));
  return terms.map(tag => tag.trim()).filter(Boolean);
}

/** Keep weights on any tags left in a group. */
function rewriteTags(text, rewrite) {
  return tagsOf(text).map(tag => {
    const group = weighted.exec(tag);
    if (group) {
      const inner = rewriteTags(group[2], rewrite);
      return inner && group[1] + inner + '::';
    }
    if (delimiters[tag[0]] === tag.at(-1)) {
      const inner = rewriteTags(tag.slice(1, -1), rewrite);
      return inner && tag[0] + inner + tag.at(-1);
    }
    return rewrite(tag);
  }).filter(Boolean).join(', ');
}

export function readAppearanceChange(name, trait, value) {
  const tag = normalized(value);
  if (!name || name.length > 100 || !traits.has(trait) || !(tag === '恢复' || tag === '清除' || traits.get(trait).test(tag))) return null;
  return {name, trait, value: tag};
}

export function storyAppearanceRule(roles, only) {
  const names = roles.filter(r => r.storyAppearance === true && (!only || only.includes(r.name))).map(r => r.name);
  if (!names.length) return '';
  return [
    `以下角色允许在正文配图中跟随剧情改变部分外貌：${names.join('、')}。以已明确发生、且在画面对应时间仍成立的变化为准。不要从气氛、服装、光线、猜测或角色卡推断外貌改变。角色识别 tag 与其他固定特征继续沿用，服饰由衣柜处理。`,
    '在出图块中额外加一行「外貌变化：角色名｜属性｜单个英文 tag」，写准确的角色名，每行一项。用发色（white hair）、发长（short hair）、发型（ponytail）、瞳色（red eyes）、孕态（pregnant）、体态（muscular）。正文恢复到原设时第三列用「恢复」，正文明确不再具有某特征时用「清除」（例如孩子出生后清除孕态）。变化会沿用到下一次写同属性为止。把这些变化写在外貌变化行，不要再把对应旧特征写进场景、角色 tag 或自然语言描述。',
  ].join('\n');
}

/** Keep unaffected tags verbatim, including weights and a combined tag's other attribute. */
function filterTraits(value, remove) {
  if (!remove.size) return value;
  const patterns = [...remove].map(trait => traits.get(trait));
  return rewriteTags(value, tag => {
    const word = normalized(tag), combined = word.match(hairCombined);
    if (combined) {
      const keepColor = !remove.has('发色'), keepLength = !remove.has('发长');
      if (keepColor && keepLength) return tag;
      const part = keepColor ? combined[2] : keepLength ? combined[1] : '';
      return part ? part + ' hair' : '';
    }
    return patterns.some(pattern => pattern.test(word)) ? '' : tag;
  });
}

export function applyStoryAppearance(base, scene, negative, changes) {
  const active = new Map(changes.map(({trait, value}) => [trait, value]));
  const replaced = new Set([...active].filter(([, value]) => value !== '恢复').map(([trait]) => trait));
  const positive = [...active.values()].filter(value => value !== '恢复' && value !== '清除');
  const protectedTraits = new Set(active.keys());
  rewriteTags(base, tag => {
    const word = normalized(tag);
    for (const [trait, pattern] of traits) if (pattern.test(word)) protectedTraits.add(trait);
    if (hairCombined.test(word)) { protectedTraits.add('发色'); protectedTraits.add('发长'); }
    return tag;
  });
  return {
    base: [filterTraits(base, replaced), ...positive].filter(Boolean).join(', '),
    scene: filterTraits(scene, protectedTraits),
    negative: positive.length ? rewriteTags(negative, tag => positive.includes(normalized(tag)) ? '' : tag) : negative,
  };
}
