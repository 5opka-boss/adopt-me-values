import fs from 'node:fs/promises';
import path from 'node:path';

const PETS_FILE = path.resolve('AMVGG_ALL_PETS.txt');
const OUT_FILE = path.resolve('wiki_meta.json');
const WIKI_API = 'https://adoptme.fandom.com/api.php';

const BATCH_SIZE = 20;
const DELAY_MS = 400;
const HEADERS = {
  'User-Agent': 'adopt-me-values-personal-tracker/1.0 (Node.js)',
  'Accept': 'application/json',
};

const args = new Set(process.argv.slice(2));
const DEBUG = args.has('--debug');
const REFRESH = args.has('--refresh');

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
    // Сохраняем название валюты из File:-иконок до удаления остальных картинок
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

  // Берём строки вида "| key = value" в первых ~4000 символах страницы (там всегда инфобокс)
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

function parseMetaFromPage(page) {
  const wikitext = page.revisions?.[0]?.slots?.main?.content || '';
  const fields = extractInfoboxFields(wikitext);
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

  const release = cleanWikiText(rawRelease) || null;
  const removed = cleanWikiText(rawRemoved) || null;
  const status = cleanWikiText(rawStatus) || null;
  const source = cleanWikiText(rawSource) || null;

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

  const combinedStatus = `${price || ''} ${status || ''} ${removed || ''} ${categories.join(' ')}`;
  const offSale = /off-?sale|removed|unavailable|no longer|retired|limited/i.test(combinedStatus) && !/\bavailable\b|\bon-?sale\b/i.test(status || '');

  const result = {
    image: page.thumbnail?.source || null,
    rarity,
    price,
    isRobux,
    costRobux,
    offSale,
    release,
    removed,
    source,
    wikiTitle: page.title,
    fetchedAt: new Date().toISOString().slice(0, 10),
  };

  return { result, fields };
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

  // Восстанавливаем цепочку normalized -> redirects -> page
  const normMap = new Map((data.query?.normalized || []).map((x) => [x.from, x.to]));
  const redirMap = new Map((data.query?.redirects || []).map((x) => [x.from, x.to]));
  const pageByTitle = new Map((data.query?.pages || []).map((p) => [p.title, p]));

  const resolved = {};
  for (const origTitle of titles) {
    let cur = normMap.get(origTitle) || origTitle;
    let guard = 0;
    while (redirMap.has(cur) && guard++ < 5) cur = redirMap.get(cur);
    const page = pageByTitle.get(cur);
    if (!page || page.missing) {
      resolved[origTitle] = null;
      continue;
    }
    resolved[origTitle] = parseMetaFromPage(page);
  }
  return resolved;
}

async function main() {
  if (DEBUG) {
    const sample = ['Bat Dragon', 'Strawberry Hatchlings'];
    const batch = await fetchBatch(sample);
    for (const name of sample) {
      console.log(`\n=== ${name} ===`);
      if (!batch[name]) {
        console.log('Страница не найдена');
      } else {
        console.log('Распознанные ключи инфобокса:', Object.keys(batch[name].fields));
        console.log('Результат:', batch[name].result);
      }
    }
    return;
  }

  const petNames = await loadPetNames();
  const existing = await loadExisting();

  const todo = petNames.filter((name) => {
    const cur = existing[name];
    if (!cur) return true;
    if (REFRESH && (!cur.offSale || !cur.image)) return true;
    return false;
  });

  console.log(`Всего петов: ${petNames.length}, уже в базе: ${Object.keys(existing).length}, к загрузке: ${todo.length}`);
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
          existing[name] = batch[name].result;
          found++;
        } else {
          existing[name] = { missing: true, fetchedAt: new Date().toISOString().slice(0, 10) };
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
