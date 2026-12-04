import fs from 'node:fs/promises';
import path from 'node:path';

const SECTIONS = ['petwear', 'gifts', 'toys', 'vehicles', 'food', 'strollers', 'eggs'];
const OUTPUT_FILE = path.resolve('AMVGG_ALL_OTHER_ITEMS.txt');

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

function extractFlightPayload(html) {
  const parts = [];
  const pattern = /self\.__next_f\.push\(\s*(\[[\s\S]*?\])\s*\)/g;
  let match;

  while ((match = pattern.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (Array.isArray(parsed) && typeof parsed[1] === 'string') {
        parts.push(parsed[1]);
      } else {
        parts.push(match[1]);
      }
    } catch {
      parts.push(match[1]);
    }
  }

  return parts.join('\n');
}

function extractSectionItems(text, section) {
  const items = [];
  const seen = new Set();
  const marker = '"items":[';
  let pos = 0;

  while ((pos = text.indexOf(marker, pos)) !== -1) {
    const start = pos + marker.length - 1;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;

    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\' && inStr) {
        esc = true;
        continue;
      }
      if (ch === '"') {
        inStr = !inStr;
        continue;
      }
      if (!inStr) {
        if (ch === '[') depth++;
        else if (ch === ']' && --depth === 0) {
          end = i + 1;
          break;
        }
      }
    }

    if (end > start) {
      try {
        const parsed = JSON.parse(text.slice(start, end));
        if (Array.isArray(parsed)) {
          for (const el of parsed) {
            if (el && typeof el === 'object' && el.name && 'value' in el) {
              const idPart = el.id ? String(el.id) : String(el.name);
              const key = `${section}:${idPart}`;
              if (!seen.has(key)) {
                seen.add(key);
                items.push({ section, ...el });
              }
            }
          }
        }
      } catch {
        // Пропускаем срезы со ссылками RSC вроде "$L..."
      }
    }

    pos += marker.length;
  }

  return items;
}

async function fetchOneSection(section) {
  const url = `https://amvgg.com/values/${section}`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Не удалось открыть ${url}: HTTP ${res.status}`);
  }

  const html = await res.text();
  const payload = extractFlightPayload(html);
  const items = extractSectionItems(payload, section);

  if (!items.length) {
    throw new Error(`Не найдены items для раздела "${section}" в RSC payload`);
  }

  console.log(`[${section}] найдено ${items.length} шт.`);
  return items;
}

async function main() {
  const allItems = [];

  for (const section of SECTIONS) {
    const items = await fetchOneSection(section);
    allItems.push(...items);
  }

  const lines = allItems.map((item) => JSON.stringify(item)).join('\n') + '\n';
  await fs.writeFile(OUTPUT_FILE, lines, 'utf8');
  console.log(`Сохранено всего предметов в ${path.basename(OUTPUT_FILE)}: ${allItems.length}`);
}

main().catch((err) => {
  console.error('Ошибка fetch-other-items:', err);
  process.exit(1);
});
