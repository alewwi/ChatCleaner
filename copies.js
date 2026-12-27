// Копии чатов персонажа: какие бывают, чьи они и какие предложить удалить.
// Без зависимостей от SillyTavern: можно проверять в node.
//
// Бывает три вида:
//   copy  — «Имя чата - backup 2026-12-27 (1)»: их делают Chat Cleaner и SP Imagen, лежат в списке чатов;
//   maybe — в имени есть backup или «копия», но сделаны они чем-то другим: сами мы их не отмечаем;
//   auto  — chat_имя_20261227-101500.jsonl: их делает сама Таверна при сохранении, в списке чатов их не видно.
import { fileSafe, backupStem } from './cleaner.js';

/** Столько последних автокопий персонажа остаётся без галочки. */
export const AUTO_KEPT = 2;

const RE_COPY = /^(.+) - backup (\d{4}-\d{2}-\d{2})(?: \((\d+)\))?$/i;
// Слово целиком: «Копия» и «_backup_2026» подходят, «photocopy» и «Копиястан» — нет.
const RE_MAYBE = /(?<!\p{L})(?:backup|бэкап|бекап|копия|copy)(?!\p{L})/iu;
const RE_AUTO = /^chat_(.*)_(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.jsonl$/;

const same = name => String(name).normalize().toLowerCase();
const withoutExt = name => String(name ?? '').replace(/\.jsonl$/i, '');

/** Вес из ответа Таверны («2.5MB») в байтах. */
export function parseSize(text) {
    const match = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(String(text ?? '').trim());
    return match ? Number(match[1]) * 1024 ** ['B', 'KB', 'MB', 'GB', 'TB'].indexOf(match[2].toUpperCase()) : 0;
}

// ---------- Копии в списке чатов ----------

const toItem = (kind, info) => ({
    kind,
    file: String(info.file_name),
    name: withoutExt(info.file_name),
    bytes: parseSize(info.file_size),
    messages: Number(info.chat_items) || 0,
    lastDate: info.last_mes,
    preview: String(info.mes ?? ''),
});

/** Копии среди чатов персонажа. base — имя чата, с которого копия снята. */
export function findCopies(chats) {
    const found = [];
    for (const info of chats) {
        if (!info?.file_name) continue;
        const name = withoutExt(info.file_name);
        const match = RE_COPY.exec(name);
        if (match) found.push({ ...toItem('copy', info), base: match[1], day: match[2], number: Number(match[3]) || 0 });
        else if (RE_MAYBE.test(name)) found.push(toItem('maybe', info));
    }
    return found;
}

/** Чаты, с которых могла быть снята копия. Их может быть два, если длинные имена укоротились до одного. */
export function originalsOf(copy, chats) {
    const names = chats.map(info => withoutExt(info?.file_name)).filter(name => name && name !== copy.name);
    const exact = names.filter(name => same(name) === same(copy.base));
    // Укороченное имя у соседних копий совпало бы с именем чата, поэтому по нему ищем только среди обычных чатов.
    return exact.length ? exact : names.filter(name => !RE_COPY.test(name) && same(backupStem(name)) === same(copy.base));
}

/**
 * Решает, что отметить. Меняет переданные копии: locked, picked, reason.
 * @param {object[]} copies из findCopies
 * @param {object[]} chats все чаты персонажа
 * @param {string[]} current имена чатов, которые сейчас основные или открыты: они не удаляются никогда
 * @param {Map<string, {dates: Set, count: number}>} originals прочитанные исходные чаты: даты сообщений и их число
 */
export function planCopies(copies, chats, current, originals) {
    const main = new Set(current.filter(Boolean).map(name => same(fileSafe(name))));
    const bases = copies.filter(item => item.kind === 'copy').flatMap(item => originalsOf(item, chats)).map(same);
    const spare = new Map();
    for (const item of copies) {
        Object.assign(item, { locked: false, picked: false, reason: '' });
        if (main.has(same(item.name))) {
            Object.assign(item, { locked: true, reason: 'main' });
        } else if (item.kind === 'maybe') {
            item.reason = 'maybe';
        } else if (bases.includes(same(item.name))) {
            // С этой копии снимали другие копии: значит, в ней играли.
            item.reason = 'played';
        } else {
            const known = originalsOf(item, chats).map(name => originals.get(name));
            if (!known.length) item.reason = 'orphan';
            else if (known.some(original => !original)) item.reason = 'unread';
            else if (item.messages && !known.some(original => original.dates.has(item.lastDate) && original.count >= item.messages)) {
                // Последнего сообщения копии нет в исходном чате: в ней играли дальше или исходный чат урезали.
                item.reason = 'played';
            } else {
                item.picked = true;
                const key = same(item.base);
                spare.set(key, [...(spare.get(key) ?? []), item]);
            }
        }
    }
    // Последняя копия каждого чата остаётся как страховка.
    for (const items of spare.values()) {
        const [latest] = items.sort(newestFirst);
        Object.assign(latest, { picked: false, reason: 'latest' });
    }
    return copies;
}

function newestFirst(a, b) {
    return b.day.localeCompare(a.day)
        || (Date.parse(b.lastDate) || 0) - (Date.parse(a.lastDate) || 0)
        || b.messages - a.messages
        || b.number - a.number;
}

// ---------- Автокопии Таверны ----------

/** Имя, под которым Таверна складывает автокопии персонажа (getBackupKey в её коде). */
export function autoKeys(cardName) {
    const plain = String(cardName).replace(/[^a-z0-9]/gi, '_').toLowerCase();
    if (!/[^\x20-\x7E]/.test(cardName)) return { key: plain, old: null };
    // До версии с хэшем имена не латиницей превращались в одни подчёркивания, и такие файлы ещё могут лежать.
    return { key: `${plain}_${sha256(cardName).slice(0, 8)}`, old: plain };
}

/**
 * Автокопии одного персонажа, новые сверху. Галочки стоят у всех, кроме последних двух и самой длинной.
 * Самую длинную бережём, потому что последними могут оказаться копии только что начатого чата в пару сообщений.
 * @param {object[]} backups все автокопии Таверны
 * @param {string} cardName имя файла карточки без .png
 * @param {string[]} otherCards карточки остальных персонажей: с одинаковым ключом хозяина не узнать
 */
export function planAuto(backups, cardName, otherCards) {
    const { key, old } = autoKeys(cardName);
    const others = new Set(otherCards.flatMap(card => Object.values(autoKeys(card))));
    const items = [];
    for (const info of backups) {
        const match = RE_AUTO.exec(String(info?.file_name ?? ''));
        if (!match || (match[1] !== key && match[1] !== old)) continue;
        const [, owner, year, month, day, hour, minute, second] = match;
        const shared = others.has(owner);
        items.push({
            ...toItem('auto', info),
            time: new Date(+year, +month - 1, +day, +hour, +minute, +second).getTime(),
            locked: false,
            picked: !shared,
            reason: shared ? 'shared' : '',
        });
    }
    items.sort((a, b) => b.time - a.time);
    const own = items.filter(item => item.picked);
    for (const item of own.slice(0, AUTO_KEPT)) Object.assign(item, { picked: false, reason: 'latest' });
    const longest = Math.max(...own.map(item => item.messages));
    const kept = own.find(item => item.messages === longest);
    if (kept?.picked) Object.assign(kept, { picked: false, reason: 'longest' });
    return items;
}

// ---------- SHA-256 ----------

/**
 * Свой SHA-256, потому что встроенный в браузер (crypto.subtle) не работает по http:
 * а с телефона Таверну обычно открывают именно так, по адресу в домашней сети.
 */
export function sha256(text) {
    const primes = [];
    for (let n = 2; primes.length < 64; n++) if (primes.every(p => n % p)) primes.push(n);
    const fraction = x => ((x - Math.floor(x)) * 2 ** 32) >>> 0;
    const K = primes.map(p => fraction(Math.cbrt(p)));
    const H = primes.slice(0, 8).map(p => fraction(Math.sqrt(p)));
    const rotate = (x, n) => (x >>> n) | (x << (32 - n));

    const bytes = new TextEncoder().encode(String(text));
    const view = new DataView(new ArrayBuffer(((bytes.length + 8 >> 6) + 1) * 64));
    bytes.forEach((byte, i) => view.setUint8(i, byte));
    view.setUint8(bytes.length, 0x80);
    view.setUint32(view.byteLength - 4, bytes.length * 8);

    for (let start = 0; start < view.byteLength; start += 64) {
        const w = Array.from({ length: 16 }, (_, i) => view.getUint32(start + i * 4));
        for (let i = 16; i < 64; i++) {
            const s0 = rotate(w[i - 15], 7) ^ rotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotate(w[i - 2], 17) ^ rotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, h] = H;
        for (let i = 0; i < 64; i++) {
            const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
            const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
            [h, g, f, e, d, c, b, a] = [g, f, e, (d + t1) >>> 0, c, b, a, (t1 + t2) >>> 0];
        }
        [a, b, c, d, e, f, g, h].forEach((value, i) => { H[i] = (H[i] + value) >>> 0; });
    }
    return H.map(value => value.toString(16).padStart(8, '0')).join('');
}
