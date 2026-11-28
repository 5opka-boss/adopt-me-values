// scraper.js
const puppeteer = require('puppeteer');
const fs = require('fs');

// --- КОНФИГУРАЦИЯ: ВСЕ СТРАНИЦЫ ---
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

const OUTPUT_FILE = 'matrix.js';

// Порядок состояний для петов (для предметов просто будет базовое значение)
const STATES = [
    { f: true,  r: true,  n: false, m: false, idx: 0 },
    { f: false, r: true,  n: false, m: false, idx: 2 },
    { f: false, r: false, n: false, m: false, idx: 3 },
    { f: true,  r: false, n: false, m: false, idx: 1 },
    { f: true,  r: false, n: true,  m: false, idx: 5 },
    { f: true,  r: true,  n: true,  m: false, idx: 4 },
    { f: false, r: true,  n: true,  m: false, idx: 6 },
    { f: false, r: false, n: true,  m: false, idx: 7 },
    { f: false, r: false, n: false, m: true,  idx: 11 },
    { f: true,  r: false, n: false, m: true,  idx: 9 },
    { f: true,  r: true,  n: false, m: true,  idx: 8 },
    { f: false, r: true,  n: false, m: true,  idx: 10 },
];

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const START_TIME = Date.now();
const elapsed = () => ((Date.now() - START_TIME) / 1000).toFixed(1) + 's';

async function main() {
    console.log(`[${elapsed()}] === START MULTI-PAGE PARSER ===`);
    
    const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

    const matrix = {};

    for (const pageInfo of PAGES) {
        console.log(`\n[${elapsed()}] --- Processing: ${pageInfo.name} (${pageInfo.url}) ---`);
        
        try {
            await page.goto(pageInfo.url, { waitUntil: 'networkidle2', timeout: 60000 });

            // Переключение валюты на Ride Pot
            await page.evaluate(() => {
                const buttons = Array.from(document.querySelectorAll('button'));
                const rideBtn = buttons.find(b => b.textContent.trim() === 'Ride Pot');
                if (rideBtn && !rideBtn.className.includes('bg-pink-500')) {
                    rideBtn.click();
                }
            });
            await wait(1000);

            // Универсальный селектор: ищем и петов, и предметы
            await page.waitForSelector('[data-pet-name], [data-item-name]', { timeout: 30000 });
            
            let emptyScrolls = 0;
            let lastCardCount = 0;
            const processedNames = new Set();

            while (true) {
                const cards = await page.$$('[data-pet-name], [data-item-name]');
                let newFound = false;

                for (let i = 0; i < cards.length; i++) {
                    const card = cards[i];
                    const name = await page.evaluate(el => {
                        const h2 = el.querySelector('h2');
                        if (h2) return h2.innerText.trim();
                        const dataName = el.getAttribute('data-pet-name') || el.getAttribute('data-item-name');
                        return dataName ? dataName.replace(/-/g, ' ') : '';
                    }, card);

                    if (!name || processedNames.has(name)) continue;

                    processedNames.add(name);
                    newFound = true;
                    console.log(`[${elapsed()}] ▶ ${name}`);

                    // Определяем, есть ли кнопки переключения (для петов)
                    const hasToggles = await page.evaluate(el => {
                        return el.querySelector('button[aria-label="Toggle Fly"]') !== null;
                    }, card);

                    let values = Array(12).fill(0);

                    if (hasToggles) {
                        // Логика для петов (переключение состояний)
                        for (let s = 0; s < STATES.length; s++) {
                            const st = STATES[s];
                            await setState(page, card, st);
                            const val = await getValue(page, card);
                            values[st.idx] = val;
                        }
                    } else {
                        // Логика для предметов (просто читаем базовое значение)
                        const val = await getValue(page, card);
                        values[3] = val; // Индекс 3 = No Potion (базовое)
                    }

                    matrix[name] = values;
                    console.log(`[${elapsed()}]   ✔ ${name} -> [${values.join(', ')}]`);
                }

                if (!newFound) {
                    emptyScrolls++;
                    if (emptyScrolls >= 2) break;
                } else {
                    emptyScrolls = 0;
                }

                // Скролл
                await page.evaluate(() => {
                    const cards = document.querySelectorAll('[data-pet-name], [data-item-name]');
                    if (!cards.length) return;
                    let scrollTarget = null;
                    let el = cards[0].parentElement;
                    while (el && el !== document.body) {
                        const style = window.getComputedStyle(el);
                        if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
                            scrollTarget = el;
                            break;
                        }
                        el = el.parentElement;
                    }
                    if (scrollTarget) {
                        scrollTarget.scrollBy({ top: scrollTarget.clientHeight * 0.8, behavior: 'instant' });
                    } else {
                        window.scrollBy({ top: window.innerHeight * 0.8, behavior: 'instant' });
                    }
                });
                await wait(1000);

                const newCount = (await page.$$('[data-pet-name], [data-item-name]')).length;
                if (newCount > lastCardCount) emptyScrolls = 0;
                lastCardCount = newCount;
            }
            console.log(`[${elapsed()}] Finished ${pageInfo.name}. Total items so far: ${Object.keys(matrix).length}`);
            
        } catch (e) {
            console.error(`[${elapsed()}] Error on ${pageInfo.name}:`, e.message);
        }
    }

    // Сохранение в формате matrix.js
    const lines = Object.entries(matrix).map(([name, vals]) => {
        return `  "${name}": [${vals.join(', ')}]`;
    });
    const content = 'window.amvggMatrix = {\n' + lines.join(',\n') + '\n};\n';
    fs.writeFileSync(OUTPUT_FILE, content);
    
    console.log(`[${elapsed()}] === ALL DONE ===`);
    console.log(`[${elapsed()}] Saved ${Object.keys(matrix).length} total items to ${OUTPUT_FILE}`);
    await browser.close();
}

// --- ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ---
async function getValue(page, card) {
    return await page.evaluate(el => {
        const label = Array.from(el.querySelectorAll('span')).find(s => s.innerText.trim() === 'Value');
        if (label && label.nextElementSibling) {
            const num = parseFloat(label.nextElementSibling.innerText.replace(',', '.'));
            return isNaN(num) ? 0 : num;
        }
        return 0;
    }, card);
}

async function isActive(page, card, label) {
    return await page.evaluate((el, lbl) => {
        const b = el.querySelector(`button[aria-label="Toggle ${lbl}"]`);
        return b ? !b.className.includes('bg-white/5') : false;
    }, card, label);
}

async function setToggle(page, card, label, want) {
    const active = await isActive(page, card, label);
    if (active !== want) {
        await page.evaluate((el, lbl) => {
            const b = el.querySelector(`button[aria-label="Toggle ${lbl}"]`);
            if (b) b.click();
        }, card, label);
        await wait(80);
    }
}

async function setState(page, card, st) {
    const before = await getValue(page, card);
    await setToggle(page, card, 'Neon', st.n);
    await setToggle(page, card, 'Mega', st.m);
    await setToggle(page, card, 'Fly', st.f);
    await setToggle(page, card, 'Ride', st.r);

    const start = Date.now();
    while (Date.now() - start < 400) {
        const v = await getValue(page, card);
        if (v !== before) break;
        await wait(20);
    }
}

main().catch(err => {
    console.error(`[${elapsed()}] FATAL ERROR:`, err);
    process.exit(1);
});
