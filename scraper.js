// scraper.js
const puppeteer = require('puppeteer');
const fs = require('fs');

// --- КОНФИГУРАЦИЯ ---
const URL = 'https://amvgg.com/values/pets';
const OUTPUT_FILE = 'matrix.json';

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

// Таймер
const START_TIME = Date.now();
const elapsed = () => ((Date.now() - START_TIME) / 1000).toFixed(1) + 's';

async function main() {
    console.log(`[${elapsed()}] === START AMVGG parser ===`);
    
    const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

    console.log(`[${elapsed()}] Navigating to ${URL}`);
    await page.goto(URL, { waitUntil: 'networkidle2', timeout: 60000 });

    // === ПЕРЕКЛЮЧЕНИЕ ВАЛЮТЫ НА RIDE POT ===
    console.log(`[${elapsed()}] Switching currency to Ride Pot...`);
    try {
        const switched = await page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const rideBtn = buttons.find(b => b.textContent.trim() === 'Ride Pot');
            if (rideBtn) {
                // Проверяем, активна ли она уже (наличие класса bg-pink-500)
                const isActive = rideBtn.className.includes('bg-pink-500');
                if (!isActive) {
                    rideBtn.click();
                }
                return true;
            }
            return false;
        });
        
        if (switched) {
            console.log(`[${elapsed()}] Currency is set to Ride Pot. Waiting for values to recalculate...`);
            await wait(2000); // Ждем, пока сайт пересчитает все цены
        } else {
            console.log(`[${elapsed()}] WARNING: Ride Pot button not found! Parsing in default currency.`);
        }
    } catch (e) {
        console.log(`[${elapsed()}] Error switching currency:`, e.message);
    }
    // ===========================================

    console.log(`[${elapsed()}] Waiting for cards...`);
    await page.waitForSelector('[data-pet-name]', { timeout: 30000 });
    
    const initialCount = (await page.$$('[data-pet-name]')).length;
    console.log(`[${elapsed()}] Page loaded. Cards visible: ${initialCount}. Starting extraction.`);

    const matrix = {};
    const processedNames = new Set();
    let emptyScrolls = 0;
    let lastCardCount = initialCount;
    let totalProcessed = 0;

    const heartbeat = setInterval(() => {
        console.log(`[${elapsed()}] ♥ heartbeat — обработано петов: ${totalProcessed}, в очереди: ${processedNames.size}`);
    }, 15000);

    while (true) {
        const cards = await page.$$('[data-pet-name]');
        let newFound = false;

        for (let i = 0; i < cards.length; i++) {
            const card = cards[i];

            const name = await page.evaluate(el => {
                const h2 = el.querySelector('h2');
                if (h2) return h2.innerText.trim();
                const dataName = el.getAttribute('data-pet-name');
                return dataName ? dataName.replace(/-/g, ' ') : '';
            }, card);

            if (!name || name === '') {
                continue;
            }
            if (processedNames.has(name)) continue;

            processedNames.add(name);
            newFound = true;
            console.log(`[${elapsed()}] ▶ ${name} (${processedNames.size})`);

            const values = Array(12).fill(0);
            for (let s = 0; s < STATES.length; s++) {
                const st = STATES[s];
                await setState(page, card, st);
                const val = await getValue(page, card);
                values[st.idx] = val;
                if (s % 4 === 3) {
                    console.log(`[${elapsed()}]    ${name}: state ${s + 1}/12 done (V=${val})`);
                }
            }
            matrix[name] = values;
            totalProcessed++;
            console.log(`[${elapsed()}] ✔ ${name} -> [${values.join(', ')}]`);
        }

        if (!newFound) {
            emptyScrolls++;
            console.log(`[${elapsed()}] No new cards. Empty scroll counter: ${emptyScrolls}/2`);
            if (emptyScrolls >= 2) {
                console.log(`[${elapsed()}] === End of list reached. Stopping. ===`);
                break;
            }
        } else {
            emptyScrolls = 0;
        }

        console.log(`[${elapsed()}] Scrolling down...`);
        await page.evaluate(() => {
            const cards = document.querySelectorAll('[data-pet-name]');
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

        const newCount = (await page.$$('[data-pet-name]')).length;
        console.log(`[${elapsed()}] Cards after scroll: ${newCount} (было ${lastCardCount})`);
        if (newCount > lastCardCount) {
            emptyScrolls = 0;
        }
        lastCardCount = newCount;
    }

    clearInterval(heartbeat);
    // --- СОХРАНЕНИЕ В JS ФОРМАТЕ ДЛЯ @require ---
    const lines = Object.entries(matrix).map(([name, vals]) => {
        return `  "${name}": [${vals.join(', ')}]`;
    });
    const content = 'window.amvggMatrix = {\n' + lines.join(',\n') + '\n};\n';
    
    fs.writeFileSync('matrix.js', content); // Сохраняем как .js
    console.log(`[${elapsed()}] === DONE ===`);
    console.log(`[${elapsed()}] Saved ${Object.keys(matrix).length} pets to matrix.js`);
    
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
