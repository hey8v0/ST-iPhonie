// Pure-local, 0-Token contact brief assembly from user quick bio, role/contact persona,
// tavern character card, Story App person/relationship cards, and active World Info entries.

const norm = s => String(s ?? '').trim().toLowerCase().replace(/[\s「」『』“”"'·・,，。.、()（）]/g, '');

function firstLine(text, max = 48) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(l => l.replace(/^[#>*\-\s•·]+/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!lines.length) return '';
  const first = lines[0];
  const cut = first.split(/[。！？!?；;]/)[0]?.trim() || first;
  const pick = cut.length >= 4 ? cut : first;
  return pick.length > max ? pick.slice(0, max) + '…' : pick;
}

function extractStorySummary(name, storyCards = []) {
  const key = norm(name);
  if (!key || !Array.isArray(storyCards) || !storyCards.length) return null;
  const person = storyCards.find(c => {
    if (!c || c.kind !== 'person') return false;
    if (norm(c.name) === key) return true;
    return Array.isArray(c.aliases) && c.aliases.some(a => norm(a) === key);
  });
  const fields = [];
  if (person?.fields && typeof person.fields === 'object') {
    for (const label of ['性格', '处境', '目标', '外貌', '备注']) {
      const val = String(person.fields[label] || '').trim();
      if (val) fields.push({label, value: val});
    }
  }
  const relations = [];
  for (const c of storyCards) {
    if (!c || c.kind !== 'relationship' || !c.fields) continue;
    const pair = String(c.fields.双方 || c.name || '').trim();
    if (!pair) continue;
    const parts = pair.split(/[与和&、/／\-—]+/).map(s => s.trim()).filter(Boolean);
    const hit = parts.some(p => norm(p) === key) || (key.length >= 2 && norm(pair).includes(key));
    if (!hit) continue;
    const rel = String(c.fields.基础关系 || c.fields.当前关系 || '').trim();
    if (!rel) continue;
    const other = parts.find(p => norm(p) !== key);
    relations.push(other ? `与${other}：${rel}` : rel);
    if (relations.length >= 3) break;
  }
  if (!fields.length && !relations.length) return null;
  return {fields, relations};
}

function loreHeadline(name, entry) {
  if (!entry) return '';
  const title = String(entry.title || '').trim();
  const key = norm(name);
  if (title && title !== '世界书条目' && norm(title) !== key) {
    const stripped = title.replace(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-—:：·/｜|]\\s*`), '').trim();
    if (stripped && norm(stripped) !== key) return stripped.length > 48 ? stripped.slice(0, 48) + '…' : stripped;
  }
  return firstLine(entry.text, 48);
}

export function buildContactBrief({name = '', bio = '', persona = '', cardText = '', storyCards = [], loreEntries = []} = {}) {
  const cleanName = String(name ?? '').trim();
  const cleanBio = String(bio ?? '').trim();
  const cleanPersona = String(persona ?? '').trim();
  const cleanCard = String(cardText ?? '').trim();
  const cleanLore = (Array.isArray(loreEntries) ? loreEntries : [])
    .filter(e => e && String(e.text || '').trim())
    .slice(0, 3)
    .map(e => ({book: String(e.book || '').trim(), title: String(e.title || '').trim() || '世界书条目', text: String(e.text || '').trim()}));
  const storySummary = extractStorySummary(cleanName, storyCards);

  let headline = '';
  if (cleanBio) headline = firstLine(cleanBio, 48);
  else if (storySummary?.relations?.length) headline = firstLine(storySummary.relations[0], 48);
  else if (storySummary?.fields?.length) headline = firstLine(storySummary.fields[0].value, 48);
  else if (cleanPersona) headline = firstLine(cleanPersona, 48);
  else if (cleanCard) headline = firstLine(cleanCard, 48);
  else if (cleanLore.length) headline = loreHeadline(cleanName, cleanLore[0]);

  return {
    name: cleanName,
    bio: cleanBio,
    headline,
    persona: cleanPersona,
    cardText: cleanCard,
    storySummary,
    loreEntries: cleanLore,
  };
}
