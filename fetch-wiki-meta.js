import fs from 'node:fs/promises';
import path from 'node:path';

const PETS_FILE = path.resolve('AMVGG_ALL_PETS.txt');
const OUT_FILE = path.resolve('wiki_meta.json');
const WIKI_API = 'https://adoptme.fandom.com/api.php';

const SCHEMA_VERSION = 2;
const BATCH_SIZE = 20;
const DELAY_MS = 400;
const HEADERS = {
  'User-Agent': 'adopt-me-values-personal-tracker/2.0 (Node.js)',
  'Accept': 'application/json',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function loadPetNames() {
  const raw = await fs.readFile(PETS_FILE, 'utf8');
  const names = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t);
      if (obj?.name) names.add(String(obj.name).trim());
    } catch {}
  }
  return [...names];
}

async function loadExisting() {
  try {
    return JSON.parse(await fs.readFile(OUT_FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

function cleanWikiText(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref[^/]*\/>/gi, '')
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/\[\[(?:File|Image):([^|\]]*(?:robux|bucks|candy|gingerbread|ticket|blossom|amc|pearl|acorn)[^|\]]*).*?\]\]/gi, (_, fn) => {
      const m = fn.match(/robux|bucks|candy|gingerbread|ticket|blossom|amc|pearl|acorn/i);
      return m ? `${m[0]} ` : '';
    })
    .replace(/\[\[(?:File|Image):[^\]]+\]\]/gi, '')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
    .replace(/\{\{([^}|]+)(?:\|([^}]*))?\}\}/g, (_, tpl, arg) => {
      const t = tpl.trim();
      if (/robux|candy|gingerbread|bucks|amc|tickets?|blossom/i.test(t)) {
        return `${t} ${arg ? arg.replace(/\|/g, ' ') : ''}`.trim();
      }
      return arg ? arg.split('|')[0].trim() : '';
    })
    .replace(/<[^>]+>/g, '')
    .replace(/''+/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractInfoboxFields(wikitext) {
  const fields = {};
  if (!wikitext) return fields;
  const head = wikitext.slice(0, 4500);
  const lines = head.split(/\r?\n/);
  let currentKey = null;

  for (const line of lines) {
    const m = line.match(/^\s*\|\s*([a-zA-Z0-9_ -]+?)\s*=\s*(.*)$/);
    if (m) {
      currentKey = m[1].trim().toLowerCase().replace(/\s+/g, '_');
      if (!(currentKey in fields)) fields[currentKey] = m[2].trim();
    } else if (currentKey && /^\s*\}\}\s*$/.test(line)) {
      currentKey = null;
    } else if (currentKey && line.trim() && !line.trim().startsWith('{{')) {
      fields[currentKey] += ' ' + line.trim();
    }
  }
  return fields;
}

// Берём чистый текст первого абзаца статьи (там дата выхода, событие и статус продажи!)
function extractIntroText(wikitext) {
  if (!wikitext) return '';
  let text = wikitext.replace(/<!--[\s\S]*?-->/g, '');
  // Убираем вложенные {{...}} инфобоксы в начале страницы
  let guard = 0;
  while (guard++ < 30) {
    const start = text.indexOf('{{');
    if (start === -1 || start > 120) break;
    let depth = 0;
    let end = -1;
    for (let i = start; i < text.length - 1; i++) {
      if (text[i] === '{' && text[i + 1] === '{') { depth++; i++; }
      else if (text[i] === '}' && text[i + 1] === '}') {
        depth--; i++;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    if (end === -1) break;
    text = text.slice(0, start) + ' ' + text.slice(end);
  }
  const headingIdx = text.search(/\n==/);
  if (headingIdx !== -1) text = text.slice(0, headingIdx);
  return cleanWikiText(text).slice(0, 900);
}

function parseMetaFromPage(page) {
  const wikitext = page.revisions?.[0]?.slots?.main?.content || '';
  const fields = extractInfoboxFields(wikitext);
  const intro = extractIntroText(wikitext);
  const categories = (page.categories || []).map((c) => c.title.replace(/^Category:/i, ''));

  const pickField = (...keys) => {
    for (const k of keys) {
      if (fields[k]) return fields[k];
    }
    return '';
  };

  const rawPrice = pickField('price', 'cost', 'buy', 'currency');
  const rawRarity = pickField('rarity', 'tier');
  const rawRelease = pickField('release_date', 'release', 'released', 'date_added');
  const rawRemoved = pickField('removed', 'removal_date', 'date_removed', 'off_sale', 'end_date');
  const rawStatus = pickField('availability', 'status', 'obtainable');
  const rawSource = pickField('source', 'location', 'obtained', 'event');

  const price = cleanWikiText(rawPrice) || null;
  let rarity = cleanWikiText(rawRarity) || null;
  if (!rarity) {
    const catR = categories.find((c) => /^(Common|Uncommon|Rare|Ultra-Rare|Legendary)$/i.test(c));
    if (catR) rarity = catR;
  }

  // --- Дата выхода из инфобокса ИЛИ из первого абзаца статьи ---
  let release = cleanWikiText(rawRelease) || null;
  if (!release) {
    const m = intro.match(/(?:released|added|introduced)\s+(?:on|in)\s+([A-Z][a-z]+\s+\d{1,2},?\s+20\d{2}|[A-Z][a-z]+\s+20\d{2}|\d{1,2}\s+[A-Z][a-z]+\s+20\d{2}|20\d{2})/i);
    if (m) release = m[1].trim();
  }

  // --- Год выхода ---
  let releaseYear = null;
  const ryMatch = (release || '').match(/\b(20\d{2})\b/);
  if (ryMatch) releaseYear = Number(ryMatch[1]);
  else {
    const catY = categories.map((c) => c.match(/^(?:Pets released in |)(20\d{2})$/)).find(Boolean);
    if (catY) releaseYear = Number(catY[1]);
  }

  // --- Дата ухода из инфобокса ИЛИ из текста ---
  let removed = cleanWikiText(rawRemoved) || null;
  if (!removed) {
    const m = intro.match(/(?:removed|left the game|retired|went off-?sale)\s+(?:on|in)\s+([A-Z][a-z]+\s+\d{1,2},?\s+20\d{2}|[A-Z][a-z]+\s+20\d{2}|\d{1,2}\s+[A-Z][a-z]+\s+20\d{2}|20\d{2})/i);
    if (m) removed = m[1].trim();
  }

  // --- Событие / источник из инфобокса ИЛИ из текста ---
  let source = cleanWikiText(rawSource) || null;
  if (!source) {
    const evM = intro.match(/(?:alongside|during|from|for|in)\s+the\s+([^.,;()]{3,42}?(?:Event|Festival|Update|Fair|Sanctuary|Lure)(?:\s*\(20\d{2}\))?)/i);
    const eggM = intro.match(/hatching\s+(?:the\s+|an?\s+)?([^.,;]{3,40}?Egg(?:\s+and\s+[^.,;]{3,30}?Egg)?)/i);
    if (evM) source = evM[1].trim();
    else if (eggM) source = eggM[1].trim();
  }

  const status = cleanWikiText(rawStatus) || null;

  const isRobux =
    /robux/i.test(price || '') ||
    /robux/i.test(rawPrice || '') ||
    categories.some((c) => /^Robux$/i.test(c));

  let costRobux = null;
  if (isRobux && price) {
    const m = price.match(/robux\s*([\d,]+)/i) || price.match(/([\d,]+)\s*robux/i) || price.match(/\b([\d,]{2,6})\b/);
    if (m) {
      const n = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(n) && n > 0) costRobux = n;
    }
  }

  // --- ЧЕСТНЫЙ статус offSale (БЕЗ слова "limited"!) ---
  const explicitOffSaleText = `${price || ''} ${status || ''} ${removed || ''} ${categories.join(' ')}`;
  const explicitOffSale =
    /\boff-?sale\b|\bretired\b|\bno longer (?:available|obtainable)\b|\bremoved\b|\bunavailable\b|\bunobtainable\b/i.test(explicitOffSaleText) ||
    /\bonly\s+(?:be\s+)?obtain(?:ed|able)\s+(?:through|by|via)\s+trading\b/i.test(intro) ||
    /\b(?:was|were)\s+removed\b|\bleft the game\b/i.test(intro);

  const explicitOnSale =
    /\bplayers\s+can\s+(?:purchase|buy|obtain|hatch|get)\b/i.test(intro) ||
    /\bcurrently\s+(?:available|obtainable)\b/i.test(intro) ||
    /\bis\s+obtainable\s+(?:through|by|from)\s+(?!trading\b)/i.test(intro) ||
    /\b(?:available|on-?sale)\b/i.test(status || '');

  let offSale = null;
  if (explicitOffSale) offSale = true;
  else if (explicitOnSale) offSale = false;

  return {
    v: SCHEMA_VERSION,
    image: page.thumbnail?.source || null,
    rarity,
    price,
    isRobux,
    costRobux,
    offSale,
    release,
    releaseYear,
    removed,
    source,
    wikiTitle: page.title,
    fetchedAt: new Date().toISOString().slice(0, 10),
  };
}

async function fetchBatch(titles) {
  const params = new URLSearchParams({
    action: 'query',
    titles: titles.join('|'),
    prop: 'pageimages|revisions|categories',
    piprop: 'thumbnail',
    pithumbsize: '180',
    rvprop: 'content',
    rvslots: 'main',
    cllimit: '500',
    redirects: '1',
    format: 'json',
    formatversion: '2',
  });

  const res = await fetch(`${WIKI_API}?${params}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`Wiki API HTTP ${res.status}`);
  const data = await res.json();

  const normMap = new Map((data.query?.normalized || []).map((x) => [x.from, x.to]));
  const redirMap = new Map((data.query?.redirects || []).map((x) => [x.from, x.to]));
  const pageByTitle = new Map((data.query?.pages || []).map((p) => [p.title, p]));

  const resolved = {};
  for (const origTitle of titles) {
    let cur = normMap.get(origTitle) || origTitle;
    let guard = 0;
    while (redirMap.has(cur) && guard++ < 5) cur = redirMap.get(cur);
    const page = pageByTitle.get(cur);
    resolved[origTitle] = (!page || page.missing) ? null : parseMetaFromPage(page);
  }
  return resolved;
}

async function main() {
  const petNames = await loadPetNames();
  const existing = await loadExisting();

  const todo = petNames.filter((name) => {
    const cur = existing[name];
    if (!cur) return true;
    // Пересобираем старые записи без schema version 2
    if (cur.v !== SCHEMA_VERSION && !cur.missing) return true;
    return false;
  });

  console.log(`Всего петов: ${petNames.length}, уже v${SCHEMA_VERSION}: ${petNames.length - todo.length}, к загрузке: ${todo.length}`);
  if (!todo.length) {
    console.log('Всё актуально.');
    return;
  }

  let found = 0;
  let missed = 0;

  for (let i = 0; i < todo.length; i += BATCH_SIZE) {
    const chunk = todo.slice(i, i + BATCH_SIZE);
    try {
      const batch = await fetchBatch(chunk);
      for (const name of chunk) {
        if (batch[name]) {
          existing[name] = batch[name];
          found++;
        } else {
          existing[name] = { v: SCHEMA_VERSION, missing: true, fetchedAt: new Date().toISOString().slice(0, 10) };
          missed++;
        }
      }
      console.log(`[${Math.min(i + BATCH_SIZE, todo.length)}/${todo.length}] найдено: ${found}, не найдено: ${missed}`);
    } catch (err) {
      console.error(`Ошибка на батче ${i}: ${err.message}`);
    }
    if (i + BATCH_SIZE < todo.length) await sleep(DELAY_MS);
  }

  await fs.writeFile(OUT_FILE, JSON.stringify(existing, null, 2) + '\n', 'utf8');
  console.log(`Сохранено в ${path.basename(OUT_FILE)} (${Object.keys(existing).length} записей).`);
}

main().catch((err) => {
  console.error('Ошибка fetch-wiki-meta:', err);
  process.exit(1);
});
