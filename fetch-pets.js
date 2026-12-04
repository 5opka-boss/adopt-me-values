import fs from 'node:fs/promises';
import path from 'node:path';

const ENTRY_PAGE_URL = 'https://amvgg.com/values/pets';
const OUTPUT_FILE = path.resolve('AMVGG_ALL_PETS.txt');

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

function extractNextFlightChunks(html) {
  const chunks = [];
  const pattern = /self\.__next_f\.push\(\s*(\[[\s\S]*?\])\s*\)/g;
  let match;

  while ((match = pattern.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (Array.isArray(parsed) && typeof parsed[1] === 'string') {
        chunks.push(parsed[1]);
      }
    } catch {
      // Fallback: декодируем строковый литерал вручную
      const rawArg = match[1].trim();
      const commaIdx = rawArg.indexOf(',');
      if (commaIdx !== -1) {
        let strPart = rawArg.slice(commaIdx + 1, -1).trim();
        if (strPart.startsWith('"') && strPart.endsWith('"')) {
          try {
            chunks.push(JSON.parse(strPart));
          } catch {
            chunks.push(strPart.slice(1, -1));
          }
        }
      }
    }
  }

  return chunks;
}

function extractPetArraysFromText(text) {
  const pets = [];
  const seen = new Set();

  // Ищем объекты питомцев по характерным полям regularValue + name/id
  let pos = 0;
  while ((pos = text.indexOf('"regularValue"', pos)) !== -1) {
    let start = pos;
    let depth = 0;
    while (start > 0) {
      const ch = text[start];
      if (ch === '}') depth++;
      else if (ch === '{') {
        if (depth === 0) break;
        depth--;
      }
      start--;
    }

    if (text[start] === '{') {
      let end = start;
      let braceDepth = 0;
      let inString = false;
      let escaped = false;

      for (let i = start; i < text.length; i++) {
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
          if (ch === '{') braceDepth++;
          else if (ch === '}') {
            braceDepth--;
            if (braceDepth === 0) {
              end = i + 1;
              break;
            }
          }
        }
      }

      if (end > start) {
        const slice = text.slice(start, end);
        try {
          const obj = JSON.parse(slice);
          if (obj && typeof obj === 'object' && obj.name && 'regularValue' in obj) {
            const key = obj.id ? String(obj.id) : String(obj.name);
            if (!seen.has(key)) {
              seen.add(key);
              pets.push(obj);
            }
          }
        } catch {
          // Пропускаем фрагменты с невалидным JSON
        }
      }
    }

    pos += '"regularValue"'.length;
  }

  return pets;
}

async function main() {
  const res = await fetch(ENTRY_PAGE_URL, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`Не удалось загрузить ${ENTRY_PAGE_URL}: HTTP ${res.status}`);
  }

  const html = await res.text();
  const flightChunks = extractNextFlightChunks(html);
  const combinedFlight = flightChunks.join('\n');

  let pets = extractPetArraysFromText(combinedFlight);
  if (!pets.length) {
    // Запасной проход по всему HTML, если данные лежат вне стандартного push
    pets = extractPetArraysFromText(html);
  }

  if (!pets.length) {
    throw new Error('Не удалось найти массив питомцев в RSC payload');
  }

  // Сохраняем в JSONL (по одному объекту питомца на строку), как в AMVGG_ALL_PETS.txt
  const lines = pets.map((p) => JSON.stringify(p)).join('\n') + '\n';
  await fs.writeFile(OUTPUT_FILE, lines, 'utf8');
  console.log(`Сохранено питомцев в ${path.basename(OUTPUT_FILE)}: ${pets.length}`);
}

main().catch((err) => {
  console.error('Ошибка fetch-pets:', err);
  process.exit(1);
});
