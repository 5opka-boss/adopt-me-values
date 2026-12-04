import fs from 'node:fs/promises';
import path from 'node:path';

const ENTRY_PAGE_URL = 'https://amvgg.com/values/petwear';
const OUTPUT_FILE = path.resolve('AMVGG_ALL_PETWEAR.txt');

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

function extractPetwearItems(text) {
  const items = [];
  const seen = new Set();

  // Ищем массив "items":[ ... ] с объектами одежды
  const marker = '"items":[';
  let pos = 0;

  while ((pos = text.indexOf(marker, pos)) !== -1) {
    const arrStart = pos + marker.length - 1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let arrEnd = -1;

    for (let i = arrStart; i < text.length; i++) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (!inString) {
        if (ch === '[') depth++;
        else if (ch === ']') {
          depth--;
          if (depth === 0) {
            arrEnd = i + 1;
            break;
          }
        }
      }
    }

    if (arrEnd > arrStart) {
      const slice = text.slice(arrStart, arrEnd);
      try {
        const parsed = JSON.parse(slice);
        if (Array.isArray(parsed)) {
          for (const el of parsed) {
            if (el && typeof el === 'object' && el.name && 'value' in el) {
              const key = el.id ? String(el.id) : String(el.name);
              if (!seen.has(key)) {
                seen.add(key);
                items.push(el);
              }
            }
          }
        }
      } catch {
        // Если внутри массива встретились RSC-ссылки вроде "$L...", пропускаем этот срез
      }
    }

    pos += marker.length;
  }

  return items;
}

async function main() {
  const res = await fetch(ENTRY_PAGE_URL, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Не удалось открыть ${ENTRY_PAGE_URL}: HTTP ${res.status}`);
  }

  const html = await res.text();
  const payload = extractFlightPayload(html);
  const petwear = extractPetwearItems(payload);

  if (!petwear.length) {
    throw new Error('Не удалось найти items для petwear в RSC payload');
  }

  const lines = petwear.map((item) => JSON.stringify(item)).join('\n') + '\n';
  await fs.writeFile(OUTPUT_FILE, lines, 'utf8');
  console.log(`Сохранено вещей в ${path.basename(OUTPUT_FILE)}: ${petwear.length}`);
}

main().catch((err) => {
  console.error('Ошибка fetch-petwear:', err);
  process.exit(1);
});
