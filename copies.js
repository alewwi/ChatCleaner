// Копии чатов персонажа: какие бывают, чьи они и какие предложить удалить.
// Без зависимостей от SillyTavern: можно проверять в node.
//
// Бывает три вида:
//   copy  — «Имя чата - backup 2026-12-27 (1)»: их делают Chat Cleaner и SP Imagen, лежат в списке чатов;
//   maybe — в имени есть backup или «копия», но сделаны они чем-то другим: сами мы их не отмечаем;
//   auto  — chat_имя_20261227-101500.jsonl: их делает сама Таверна при сохранении, в списке чатов их не видно.
import { backupStem, cleanText, compileSettings, fileSafe, newStats } from './cleaner.js';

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
    id: `${kind === 'auto' ? 'auto' : 'chat'}|${info.file_name}`,
    file: String(info.file_name),
    name: withoutExt(info.file_name),
    size: info.file_size ?? null,
    bytes: parseSize(info.file_size),
    messages: Number(info.chat_items) || 0,
    lastDate: info.last_mes === undefined ? null : String(info.last_mes),
    preview: String(info.mes ?? ''),
    // Пришли только имена файлов: вес и число сообщений ещё неизвестны.
    pending: info.chat_items === undefined,
});

/** Делит чаты персонажа на копии и обычные чаты. day и number — из имени копии. */
export function sortChats(list) {
    const copies = [];
    const chats = [];
    for (const info of list) {
        if (!info?.file_name) continue;
        const name = withoutExt(info.file_name);
        const match = RE_COPY.exec(name);
        if (match) copies.push({ ...toItem('copy', info), root: rootOf(name), day: match[2], number: Number(match[3]) || 0 });
        else if (RE_MAYBE.test(name)) copies.push(toItem('maybe', info));
        else chats.push(toItem('chat', info));
    }
    return { copies, chats };
}

/** Имя чата, с которого всё началось. У копии с копии приставка «- backup дата» стоит дважды: снимаем обе. */
export function rootOf(name) {
    let root = name;
    for (let match; (match = RE_COPY.exec(root));) root = match[1];
    return root;
}

/** Чаты, с которых снята копия. Их может быть два, если длинные имена укоротились до одного. */
export function chatsOf(copy, chats) {
    const exact = chats.filter(chat => same(chat.name) === same(copy.root));
    return exact.length ? exact : chats.filter(chat => same(backupStem(chat.name)) === same(copy.root));
}

/** Папки: по одной на чат, внутри его копии. Папка открытого чата первая. */
export function makeFolders(copies, chats, current = []) {
    const folders = new Map();
    for (const item of copies) {
        if (item.kind !== 'copy') continue;
        const roots = chatsOf(item, chats);
        const key = same(roots[0]?.name ?? item.root);
        if (!folders.has(key)) folders.set(key, { key, name: roots[0]?.name ?? item.root, chats: roots, items: [] });
        folders.get(key).items.push(item);
    }
    const open = new Set(current.filter(Boolean).map(name => same(fileSafe(name))));
    for (const folder of folders.values()) {
        folder.current = [...folder.chats, ...folder.items].some(item => open.has(same(item.name)));
    }
    return [...folders.values()].sort((a, b) => b.current - a.current);
}

// ---------- Имена для людей ----------

const RE_STAMP = /(\d{4})[-_](\d{2})[-_](\d{2})[ _]?@(\d{2})h(\d{2})m(?:\d{2}s)?(?:\d{1,3}ms)?/;
const letters = text => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** «2026-10-23» → «23 октября», а не этого года — с годом. */
export function dayText(date, now = new Date()) {
    const year = date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' };
    return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...year }).replace(/\s*г\.$/, '');
}

/**
 * Короткое имя чата: «от 13 октября», время и хвост («Branch #1», «imported»).
 * Таверна называет чаты именем персонажа и датой, поэтому имя персонажа повторять незачем.
 */
export function chatLabel(name, characterName, now = new Date()) {
    const match = RE_STAMP.exec(name);
    if (!match || (match.index && letters(name.slice(0, match.index)) !== letters(characterName))) return { label: `«${name}»`, time: '', note: '' };
    const [stamp, year, month, day, hour, minute] = match;
    const note = name.slice(match.index + stamp.length).replace(/^[\s_-]+/, '');
    return { label: `от ${dayText(new Date(+year, +month - 1, +day), now)}`, time: `${hour}:${minute}`, note };
}

// ---------- Сверка по сообщениям ----------

const RE_COMMENT = /<!--[\s\S]*?-->/g;
const RE_TAG = /<\/?[\p{L}!][^<>]*>/gu;
const RE_SENTENCE_END = /[.!?…\n]+/u;
const RE_NOT_LETTER = /[^\p{L}\p{N}]+/gu;

/**
 * Читает рассказ так, как он выглядел бы после очистки: без блоков из правил игрока и без вёрстки.
 * Тогда копия до очистки и чат после неё совпадают, а пропавший или переписанный текст виден.
 */
export function storyReader(settings) {
    const textOf = storyText(settings);
    return text => textOf(text).split(RE_SENTENCE_END).map(lettersOf).filter(Boolean);
}
const lettersOf = part => part.toLowerCase().replace(RE_NOT_LETTER, '');

/** Сам рассказ, без блоков и вёрстки. */
export function storyText(settings) {
    const cfg = compileSettings({ ...settings, stripHtml: true, collapseSpaces: false });
    return text => String(cleanText(text, cfg, newStats()) ?? '').replace(RE_COMMENT, '\n').replace(RE_TAG, ' ');
}

/**
 * Рассказ по кусочкам для показа: [текст, нет ли его в другом файле].
 * @param {string} text рассказ из storyText
 * @param {number[]|null} there отпечатки предложений того же сообщения в другом файле; null — сравнивать не с чем
 */
export function markLost(text, there) {
    const short = text.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!short) return [];
    if (!there) return [[short, false]];
    const known = new Set(there);
    const parts = [];
    for (const piece of short.match(/[^.!?…\n]*[.!?…\n]+|[^.!?…\n]+$/gu) ?? [short]) {
        const sentence = lettersOf(piece);
        const lost = sentence ? !known.has(pack(sentence)) : Boolean(parts.at(-1)?.[1]);
        if (parts.at(-1)?.[1] === lost) parts.at(-1)[0] += piece;
        else parts.push([piece, lost]);
    }
    return parts;
}

/** Правила, с которыми прочитан чат. Поменялись правила — опись устарела. */
export const storyKey = settings => String(fnv(JSON.stringify(['v2', settings?.rules ?? [], settings?.protectedBlocks ?? '', settings?.keepPhrases ?? ''])));

// В одном числе отпечаток предложения и его длина.
const LONG = 4096;
const pack = sentence => fnv(sentence) * LONG + Math.min(sentence.length, LONG - 1);
const lengthOf = packed => packed % LONG;

/**
 * Краткая опись чата: по ней видно, какие сообщения в нём есть. Самих текстов в ней нет.
 *   d — даты сообщений, h — отпечатки текста, f — 1: пишет игрок, 2: сообщение пустое,
 *   c — отпечатки рассказа (текста без того, что убирает очистка), p — отпечатки его предложений,
 *   s — даты остальных свайпов по номеру сообщения.
 * Ищем сообщения по датам: очистка их не меняет. Потом сверяем рассказ.
 */
export function describe(messages, story = storyReader({})) {
    const about = { d: [], h: [], f: [], c: [], p: [], s: {} };
    messages.forEach((message, i) => {
        const date = String(message?.send_date ?? '');
        const text = String(message?.mes ?? '');
        const sentences = story(text);
        about.d.push(date);
        about.h.push(fnv(text));
        about.f.push((message?.is_user ? 1 : 0) + (text.trim() ? 0 : 2));
        about.c.push(fnv(sentences.join('')));
        about.p.push(sentences.map(pack));
        const swipes = [...new Set((Array.isArray(message?.swipe_info) ? message.swipe_info : []).map(info => String(info?.send_date ?? '')))]
            .filter(other => other && other !== date);
        if (swipes.length) about.s[i] = swipes;
    });
    // После импорта у всех сообщений бывает одна дата или её нет совсем: тогда ищем ещё и по тексту.
    about.weak = new Set(about.d.filter(Boolean)).size < about.d.length * 0.9;
    return about;
}

function fnv(text) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return hash >>> 0;
}

const isUser = flag => (flag & 1) === 1;
const isBlank = flag => (flag & 2) === 2;

const RE_OLD_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2}) ?@ ?(\d{1,2})h ?(\d{1,2})m ?(\d{1,2})s/;

/** Время сообщения. Таверна в разные годы писала даты по-разному. Непонятная дата — NaN. */
export function whenOf(date) {
    const old = RE_OLD_DATE.exec(date);
    if (old) return new Date(+old[1], +old[2] - 1, +old[3], +old[4], +old[5], +old[6]).getTime();
    // Число — это время в миллисекундах.
    if (/^\d{12,14}$/.test(date)) return Number(date);
    return Date.parse(String(date).replace(/(\d)([ap]m)$/i, '$1 $2'));
}

const SMALL_EDIT = 0.05;

/** Что стало с рассказом сообщения: 0 — на месте, 1 — мелкая правка, 2 — часть текста пропала или переписана. */
function textLoss(part, i, whole, j) {
    if (isBlank(part.f[i])) return 0;
    if (isBlank(whole.f[j])) return 2;
    if (part.h[i] === whole.h[j] || part.c[i] === whole.c[j]) return 0;
    const there = new Set(whole.p[j]);
    let all = 0;
    let lost = 0;
    for (const sentence of part.p[i]) {
        all += lengthOf(sentence);
        if (!there.has(sentence)) lost += lengthOf(sentence);
    }
    return !lost ? 0 : lost <= all * SMALL_EDIT ? 1 : 2;
}

/** По чему узнаём сообщение. Без даты — только по тексту. */
const keyOf = (about, i, weak) => (weak || !about.d[i] ? `${about.d[i]}|${about.c[i]}` : about.d[i]);

const volume = (about, i) => about.p[i].reduce((sum, sentence) => sum + lengthOf(sentence), 0);

/**
 * Чего из чата part нет в чате whole.
 * @returns {{own: number, changed: number, edited: number, tail: boolean, swipes: boolean, cleaned: boolean}}
 *   own — сколько сообщений есть только в part; changed — в скольких пропал или переписан текст;
 *   edited — в скольких мелкие правки; tail — отличается один последний ответ: его потом свайпнули или дописали;
 *   swipes — в part есть свайпы, которых нет в whole; cleaned — тексты различаются только тем, что убирает очистка.
 */
export function compare(part, whole) {
    const weak = part.weak || whole.weak;
    const key = (about, i) => keyOf(about, i, weak);
    const places = new Map();
    whole.d.forEach((_, i) => {
        const k = key(whole, i);
        if (places.has(k)) places.get(k).push(i);
        else places.set(k, [i]);
    });
    const last = part.d.length - 1;
    const missing = [];
    const changed = [];
    let edited = 0;
    let swipes = false;
    let cleaned = false;
    let before = -1;
    let lastPlace = -1;
    part.d.forEach((_, i) => {
        const found = places.get(key(part, i)) ?? [];
        if (!found.length) return missing.push(i);
        let at = 0;
        let loss = textLoss(part, i, whole, found[0]);
        for (let n = 1; loss && n < found.length; n++) {
            const other = textLoss(part, i, whole, found[n]);
            if (other < loss) [at, loss] = [n, other];
        }
        const [place] = found.splice(at, 1);
        if (loss === 2) changed.push(i);
        else if (loss === 1) edited++;
        if (part.h[i] !== whole.h[place]) cleaned = true;
        if (part.s[i]?.some(date => date !== whole.d[place] && !whole.s[place]?.includes(date))) swipes = true;
        if (i === last - 1) before = place;
        if (i === last) lastPlace = place;
    });
    const result = { own: missing.length, changed: changed.length, edited, tail: false, swipes, cleaned };
    if (missing.length + changed.length !== 1 || (missing[0] ?? changed[0]) !== last || isUser(part.f[last])) return result;
    if (changed.length) {
        // Та же дата, а текст другой: ответ дописали. Если он стал короче, это уже потеря.
        return lastPlace > 0 && !isBlank(whole.f[lastPlace]) && volume(whole, lastPlace) >= volume(part, last) ? { ...result, changed: 0, tail: true } : result;
    }
    const next = before + 1;
    if (before < 0 || next >= whole.d.length || isUser(whole.f[next]) || isBlank(whole.f[next])) return result;
    // Прежний ответ мог остаться среди свайпов: тогда не потеряется и он.
    if (!weak && whole.s[next]?.includes(part.d[last])) return { ...result, own: 0 };
    // Заменой считается только более поздний ответ. Или тот, после которого историю повели дальше.
    const later = next + 1 < whole.d.length || whenOf(whole.d[next]) >= whenOf(part.d[last]);
    return later ? { ...result, own: 0, tail: true } : result;
}

/** Описи не меняются, а план пересчитывается после каждого прочитанного файла: сравниваем каждую пару один раз. */
const compared = new WeakMap();
function compareOnce(part, whole) {
    if (!compared.has(part)) compared.set(part, new WeakMap());
    const results = compared.get(part);
    if (!results.has(whole)) results.set(whole, compare(part, whole));
    return results.get(whole);
}

/** Есть ли всё из item в файле other. need — что надо прочитать, чтобы ответить. */
function check(item, other, known, failed) {
    if (failed.has(other.id)) return { own: Infinity, broken: true };
    const whole = known.get(other.id);
    if (!whole) return { need: other };
    const part = known.get(item.id);
    if (!part) return failed.has(item.id) ? { own: Infinity, broken: true } : { need: item };
    const result = compareOnce(part, whole);
    const covered = !result.own && !result.changed;
    return { ...result, covered, same: covered && !result.tail && whole.d.length === part.d.length };
}

/**
 * Ищет, где ещё лежит история копии. later — файлы, которые читаем, только если не нашлось в first.
 * broken — что-то не прочиталось, поэтому ответ «больше нигде нет» был бы неправдой.
 * near — где все сообщения есть, но в changed из них другой текст.
 */
function judge(item, first, later, known, failed) {
    let need = null;
    let broken = false;
    let near = null;
    for (const [others, cheap] of [[first, true], [later, false]]) {
        for (const other of others) {
            const result = check(item, other, known, failed);
            if (result.need) need ??= { file: result.need, cheap };
            else if (result.covered) return { by: other, result };
            else if (result.broken) broken = true;
            else if (!result.own && !(near?.changed <= result.changed)) near = { file: other, changed: result.changed };
        }
        if (need) return { need };
    }
    return { broken, near };
}

/** Сколько сообщений копии не нашлось ни в одном из прочитанных файлов, которые остаются. null — посчитать нельзя. */
function countOwn(items, everything, known) {
    if (!items.length) return;
    const holders = new Map();
    for (const file of everything) for (const date of new Set(known.get(file.id)?.d)) holders.set(date, [...(holders.get(date) ?? []), file]);
    for (const item of items) {
        const part = known.get(item.id);
        // Бэкап Таверны для копии не опора: он скоро сотрётся. И то, что само уйдёт, тоже.
        const elsewhere = date => holders.get(date).some(file => file !== item && !file.advised && !(file.touched && file.picked) && (item.kind === 'auto' || file.kind !== 'auto'));
        item.own = part && !part.weak ? part.d.filter(date => !elsewhere(date)).length : null;
    }
}

/** Может ли история копии быть в этом чате: он не короче и закончился не раньше. */
function mayHold(item, other) {
    if (other === item || other.messages < item.messages) return false;
    const [mine, its] = [whenOf(item.lastDate), whenOf(other.lastDate)];
    return Number.isNaN(mine) || Number.isNaN(its) || its >= mine;
}

/** Самая полная копия: больше сообщений, потом более поздний последний ответ, потом более лёгкая, то есть уже очищенная. */
const fullestFirst = (a, b) => b.messages - a.messages || (whenOf(b.lastDate) - whenOf(a.lastDate) || 0) || a.bytes - b.bytes || (b.day ?? '').localeCompare(a.day ?? '') || (b.number ?? 0) - (a.number ?? 0);

/**
 * Решает, какие копии предложить удалить. Отмечается только то, что целиком есть в другом файле, который остаётся.
 * Копия, которую игрок отметил сам (touched и picked), скоро исчезнет, поэтому опираться на неё другим нельзя.
 * Меняет копии: locked, advised, reason, by, found, own, near.
 * @param {object} state folders, chats, auto, maybe; current — имена основного и открытого чата;
 *   known — описи прочитанных файлов; failed — что прочитать не вышло; autoFirst — сначала автокопии
 * @returns {{next: object|null, left: number, wait: boolean}} что прочитать следующим, сколько копий ещё не сверено
 *   и надо ли дочитать что-то, прежде чем спрашивать про удаление отмеченных
 */
export function decide({ folders, chats, auto = [], maybe = [], current = [], known, failed = new Set(), autoFirst = false }) {
    const open = new Set(current.filter(Boolean).map(name => same(fileSafe(name))));
    const everything = [...chats, ...folders.flatMap(folder => folder.items), ...auto, ...maybe];
    const needs = [];
    let left = 0;
    const settle = (item, first, later, order) => {
        const verdict = judge(item, first, later, known, failed);
        if (verdict.need) {
            left++;
            needs.push({ file: verdict.need.file, order: order + (verdict.need.cheap ? 0 : 1) });
            Object.assign(item, { advised: false, reason: 'waiting', by: null });
        } else if (verdict.by) {
            Object.assign(item, { advised: true, reason: 'covered', by: verdict.by, found: verdict.result });
        } else {
            Object.assign(item, { advised: false, reason: verdict.broken ? 'unread' : 'own', by: null, own: null, near: verdict.near });
        }
        return verdict;
    };

    const leaving = item => Boolean(item.touched && item.picked && !item.locked);
    // Копии, которые остаются: на них могут опираться бэкапы Таверны, но не наоборот — старые бэкапы она стирает сама.
    const staying = [];
    for (const folder of folders) {
        for (const item of folder.items) Object.assign(item, { locked: open.has(same(item.name)), advised: false, reason: '', by: null });
        const main = folder.items.filter(item => item.locked);
        for (const item of main) item.reason = 'main';
        const rest = folder.items.filter(item => !item.locked).sort(fullestFirst);
        if (!rest.length) continue;
        // Самая полная копия каждого чата остаётся как страховка.
        const spare = rest.find(item => !leaving(item) && !failed.has(item.id));
        if (spare) spare.reason = 'spare';
        const keep = [...folder.chats, ...main, ...(spare ? [spare] : [])];
        for (const item of rest.filter(item => item !== spare)) {
            const elsewhere = chats.filter(chat => !folder.chats.includes(chat) && mayHold(item, chat));
            const verdict = settle(item, keep, elsewhere, 0);
            if (!verdict.need && !verdict.by && !leaving(item)) keep.push(item);
        }
        staying.push(...keep.filter(item => item.kind === 'copy'));
    }

    const newest = auto.filter(item => item.reason !== 'shared');
    const lasting = newest.filter(item => !leaving(item));
    const longest = Math.max(...lasting.map(item => item.messages));
    const kept = lasting.slice(0, AUTO_KEPT);
    for (const item of kept) Object.assign(item, { advised: false, reason: 'latest' });
    // Последними могут оказаться автокопии только что начатого чата в пару сообщений, поэтому бережём и самую длинную.
    const long = lasting.find(item => item.messages === longest);
    if (long && !kept.includes(long)) {
        Object.assign(long, { advised: false, reason: 'longest' });
        kept.push(long);
    }
    const nearby = [...chats].sort((a, b) => open.has(same(b.name)) - open.has(same(a.name)));
    const autoKeep = [...kept];
    for (const item of newest) {
        const places = [...nearby, ...staying].filter(other => mayHold(item, other));
        if (kept.includes(item)) {
            // Для веточки «чей это бэкап»: смотрим только среди уже прочитанного.
            item.by = places.find(other => known.has(other.id) && check(item, other, known, failed).covered) ?? null;
            continue;
        }
        const verdict = settle(item, places.slice(0, 1), [...places.slice(1), ...autoKeep], autoFirst ? -4 : 2);
        if (!verdict.need && !verdict.by && !leaving(item)) autoKeep.push(item);
    }

    for (const item of maybe) {
        Object.assign(item, { locked: open.has(same(item.name)) });
        if (item.locked) {
            Object.assign(item, { advised: false, reason: 'main' });
            continue;
        }
        settle(item, [], [...nearby, ...staying].filter(other => mayHold(item, other)), 4);
        // Кто сделал такой файл и зачем, неизвестно: подсказываем, но сами не отмечаем.
        item.advised = false;
    }

    // Считаем в самом конце, когда прочитано всё нужное: раньше число было бы завышено.
    if (!left) countOwn(everything.filter(item => item.reason === 'own'), everything, known);
    needs.sort((a, b) => a.order - b.order);
    // Напоследок остальные копии: страховка обязана читаться, а внутри копии может быть подпись, кто её сделал.
    const isUnread = item => !known.has(item.id) && !failed.has(item.id);
    // Но сперва отмеченные: в вопросе об удалении их можно прочитать. И если такой истории нигде не нашлось,
    // то и короткие чаты: целиком её в них нет, а часть сообщений быть может.
    const lone = everything.filter(item => item.picked && !item.locked && item.reason === 'own');
    const asked = needs[0]?.file ?? everything.find(item => item.picked && !item.locked && isUnread(item))
        ?? (lone.length ? everything.find(item => (item.kind !== 'auto' || lone.some(other => other.kind === 'auto')) && isUnread(item)) : null);
    const unread = folders.flatMap(folder => folder.items).find(isUnread);
    return { next: asked ?? unread ?? null, left, wait: Boolean(asked) };
}

/** Файл из remaining, в котором есть вся история копии, и чем она там отличается. Сначала ищет без отличий. */
export function coverOf(item, remaining, known, failed = new Set()) {
    let cover = null;
    for (const other of remaining) {
        if (other.id === item.id || (item.kind !== 'auto' && other.kind === 'auto') || !known.has(other.id)) continue;
        const found = check(item, other, known, failed);
        if (!found.covered) continue;
        if (!found.tail && !found.edited && !found.swipes) return { by: other, found };
        cover ??= { by: other, found };
    }
    return cover;
}

/** Копии, чьей истории не останется больше нигде, если удалить всё отмеченное. */
export const onlyHere = (picked, remaining, known, failed) => picked.filter(item => !coverOf(item, remaining, known, failed));

const placesByKey = new WeakMap();

/** Где в файле лежит сообщение: по дате, а при одинаковых датах — по дате и тексту. */
function placesOf(about, weak) {
    if (!placesByKey.has(about)) placesByKey.set(about, {});
    const saved = placesByKey.get(about);
    if (!saved[weak]) {
        saved[weak] = new Map();
        about.d.forEach((_, i) => {
            const key = keyOf(about, i, weak);
            if (saved[weak].has(key)) saved[weak].get(key).push(i);
            else saved[weak].set(key, [i]);
        });
    }
    return saved[weak];
}

/**
 * Какие сообщения копии пропадут, если останутся только файлы remaining.
 * @returns {{i: number, file: object|null, there: number[]|null}[]} i — номер сообщения; file — где лежит
 *   то же сообщение с другим текстом, there — отпечатки его предложений там; null — такого сообщения нигде нет
 */
export function lostOf(item, remaining, known) {
    const part = known.get(item.id);
    const files = remaining.filter(other => other.id !== item.id && known.has(other.id) && (item.kind === 'auto' || other.kind !== 'auto'));
    const lost = [];
    part.d.forEach((_, i) => {
        let near = null;
        for (const file of files) {
            const whole = known.get(file.id);
            const weak = Boolean(part.weak || whole.weak);
            for (const place of placesOf(whole, weak).get(keyOf(part, i, weak)) ?? []) {
                if (textLoss(part, i, whole, place) < 2) return;
                const there = new Set(whole.p[place]);
                const missing = part.p[i].reduce((sum, sentence) => sum + (there.has(sentence) ? 0 : lengthOf(sentence)), 0);
                if (!near || missing < near.missing) near = { file, there: whole.p[place], missing };
            }
        }
        lost.push({ i, file: near?.file ?? null, there: near?.there ?? null });
    });
    return lost;
}

/** Порядок списка: new, old, heavy, light. */
export function compareBy(order) {
    if (order === 'heavy') return (a, b) => b.bytes - a.bytes;
    if (order === 'light') return (a, b) => a.bytes - b.bytes;
    const newer = (a, b) => timeOf(b) - timeOf(a) || (b.number ?? 0) - (a.number ?? 0);
    return order === 'old' ? (a, b) => newer(b, a) : newer;
}

/** Когда сделана копия. У похожих на копии даты в имени может не быть: берём последнее сообщение. */
export function timeOf(item) {
    if (item.time) return item.time;
    if (item.day) return new Date(`${item.day}T00:00:00`).getTime();
    return Date.parse(item.lastDate) || 0;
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
 * Автокопии одного персонажа, новые сверху.
 * @param {object[]} backups все автокопии Таверны
 * @param {string} cardName имя файла карточки без .png
 * @param {string[]} otherCards карточки остальных персонажей: с одинаковым ключом хозяина не узнать
 */
export function findAuto(backups, cardName, otherCards) {
    const { key, old } = autoKeys(cardName);
    const others = new Set(otherCards.flatMap(card => Object.values(autoKeys(card))));
    const items = [];
    for (const info of backups) {
        const match = RE_AUTO.exec(String(info?.file_name ?? ''));
        if (!match || (match[1] !== key && match[1] !== old)) continue;
        const [, owner, year, month, day, hour, minute, second] = match;
        items.push({
            ...toItem('auto', info),
            time: new Date(+year, +month - 1, +day, +hour, +minute, +second).getTime(),
            locked: false,
            advised: false,
            reason: others.has(owner) ? 'shared' : '',
        });
    }
    return items.sort((a, b) => b.time - a.time);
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
