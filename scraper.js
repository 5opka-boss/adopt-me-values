// scraper.js
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const PAGES = [
  { name: 'pets', url: 'https://amvgg.com/values/pets' },
  { name: 'eggs', url: 'https://amvgg.com/values/eggs' },
  { name: 'petwear', url: 'https://amvgg.com/values/petwear' },
  { name: 'strollers', url: 'https://amvgg.com/values/strollers' },
  { name: 'food', url: 'https://amvgg.com/values/food' },
  { name: 'vehicles', url: 'https://amvgg.com/values/vehicles' },
  { name: 'toys', url: 'https://amvgg.com/values/toys' },
  { name: 'gifts', url: 'https://amvgg.com/values/gifts' },
];

const CONFIG = {
  headless: process.env.HEADLESS === 'false' ? false : 'new',
  outputFile: path.join(__dirname, 'matrix.js'),
  scrollDelayMs: 500,
  toggleDelayMs: 40,
  recalcDelayMs: 30,
  valueTimeoutMs: 400,
  maxEmptyScrolls: 3,
  viewport: { width: 1440, height: 900 },
};

// Итоговый порядок индексов в массиве:
// [FR, F, R, NoPot, NFR, NF, NR, N, MFR, MF, MR, M]
const STATES = [
  { f: true,  r: true,  n: false, m: false, idx: 0 },  // FR
  { f: false, r: true,  n: false, m: false, idx: 2 },  // R
  { f: false, r: false, n: false, m: false, idx: 3 },  // NoPot
  { f: true,  r: false, n: false, m: false, idx: 1 },  // F
  { f: true,  r: false, n: true,  m: false, idx: 5 },  // NF
  { f: true,  r: true,  n: true,  m: false, idx: 4 },  // NFR
  { f: false, r: true,  n: true,  m: false, idx: 6 },  // NR
  { f: false, r: false, n: true,  m: false, idx: 7 },  // N
  { f: false, r: false, n: false, m: true,  idx: 11 }, // M
  { f: true,  r: false, n: false, m: true,  idx: 9 },  // MF
  { f: true,  r: true,  n: false, m: true,  idx: 8 },  // MFR
  { f: false, r: true,  n: false, m: true,  idx: 10 }, // MR
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function parseCard(page, petAttrName, states, cfg) {
  return page.evaluate(
    async ({ petAttrName, states, cfg }) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));

      const card = document.querySelector(
        `[data-pet-name="${CSS.escape(petAttrName)}"]`
      );
      if (!card) return null;

      card.scrollIntoView({ block: 'center', behavior: 'instant' });

      const h2 = card.querySelector('h2');
      const name = h2
        ? h2.innerText.trim()
        : petAttrName.replace(/-/g, ' ');

      const getValue = () => {
        const label = Array.from(card.querySelectorAll('span')).find(
          (s) => s.innerText.trim() === 'Value'
        );
        if (label && label.nextElementSibling) {
          const num = parseFloat(
            label.nextElementSibling.innerText.replace(',', '.').trim()
          );
          return Number.isNaN(num) ? 0 : num;
        }
        return 0;
      };

      const isActive = (toggleLabel) => {
        const btn = card.querySelector(
          `button[aria-label="Toggle ${toggleLabel}"]`
        );
        return btn ? !btn.className.includes('bg-white/5') : false;
      };

      const setToggle = async (toggleLabel, want) => {
        const btn = card.querySelector(
          `button[aria-label="Toggle ${toggleLabel}"]`
        );
        if (!btn) return;
        if (isActive(toggleLabel) !== want) {
          btn.click();
          await wait(cfg.toggleDelayMs);
        }
      };

      const waitForValueChange = async (oldValue, timeout) => {
        const start = performance.now();
        while (performance.now() - start < timeout) {
          const current = getValue();
          if (current !== oldValue) return current;
          await wait(20);
        }
        return getValue();
      };

      const hasToggles = Boolean(
        card.querySelector('button[aria-label^="Toggle "]')
      );

      if (!hasToggles) {
        const baseVal = getValue();
        return {
          name,
          values: [0, 0, 0, baseVal, 0, 0, 0, 0, 0, 0, 0, 0],
        };
      }

      const values = Array(12).fill(0);

      for (const st of states) {
        const before = getValue();
        await setToggle('Neon', st.n);
        await setToggle('Mega', st.m);
        await setToggle('Fly', st.f);
        await setToggle('Ride', st.r);

        await wait(cfg.recalcDelayMs);
        await waitForValueChange(before, cfg.valueTimeoutMs);
        values[st.idx] = getValue();
      }

      return { name, values };
    },
    { petAttrName, states, cfg }
  );
}

async function scrollList(page) {
  await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('[data-pet-name]'));
    let scrollTarget = null;
    let el = cards[0]?.parentElement || null;

    while (el && el !== document.body) {
      const style = window.getComputedStyle(el);
      if (
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        el.scrollHeight > el.clientHeight
      ) {
        scrollTarget = el;
        break;
      }
      el = el.parentElement;
    }

    if (scrollTarget) {
      scrollTarget.scrollBy({
        top: scrollTarget.clientHeight * 0.8,
        behavior: 'instant',
      });
    } else {
      window.scrollBy({
        top: window.innerHeight * 0.8,
        behavior: 'instant',
      });
    }
  });
}

async function scrapePage(page, pageCfg, matrix, processed, cfg) {
  console.log(`\n[${pageCfg.name}] Открываю ${pageCfg.url}`);
  await page.goto(pageCfg.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('[data-pet-name]', { timeout: 20000 }).catch(() => {});

  let emptyScrolls = 0;
  let parsedInSection = 0;

  while (true) {
    const attrNames = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-pet-name]')).map((el) =>
        el.getAttribute('data-pet-name')
      )
    );

    let foundNew = false;

    for (const attrName of attrNames) {
      if (!attrName || processed.has(attrName)) continue;

      processed.add(attrName);
      foundNew = true;

      const item = await parseCard(page, attrName, STATES, cfg);
      if (item) {
        matrix[item.name] = item.values;
        parsedInSection++;
        console.log(`✔ [${pageCfg.name}] ${item.name}: [${item.values.join(', ')}]`);
      }
    }

    if (!foundNew) {
      emptyScrolls++;
      if (emptyScrolls >= cfg.maxEmptyScrolls) {
        console.log(`[${pageCfg.name}] Новых карточек больше нет.`);
        break;
      }
    } else {
      emptyScrolls = 0;
    }

    await scrollList(page);
    await sleep(cfg.scrollDelayMs);
  }

  console.log(`[${pageCfg.name}] Обработано карточек: ${parsedInSection}`);
}

function saveMatrix(filePath, matrix) {
  const entries = Object.entries(matrix).map(
    ([name, vals]) => `  ${JSON.stringify(name)}: [${vals.join(', ')}]`
  );
  const content = `window.amvggMatrix = {\n${entries.join(',\n')}\n};\n`;
  fs.writeFileSync(filePath, content, 'utf8');
}

async function main() {
  const browser = await puppeteer.launch({
    headless: CONFIG.headless,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport(CONFIG.viewport);

    const matrix = {};
    const processed = new Set();

    for (const pageCfg of PAGES) {
      await scrapePage(page, pageCfg, matrix, processed, CONFIG);
    }

    saveMatrix(CONFIG.outputFile, matrix);
    console.log(`\nГотово! Всего записей в ${path.basename(CONFIG.outputFile)}: ${Object.keys(matrix).length}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Ошибка выполнения парсера:', err);
  process.exit(1);
});
