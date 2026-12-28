// Чтение копий для сверки: отдельный поток и память о том, что уже прочитано.
import { describe, markLost, storyKey, storyReader, storyText } from './copies.js';

/** Ключ, под которым Chat Cleaner подписывает свои копии (в chat_metadata). */
export const MARK = 'chat_cleaner_copy';

/**
 * Читает файл и возвращает его опись. Работает и в потоке, и на странице.
 * etag — отпечаток файла с прошлого чтения: если он тот же, тело не качаем и возвращаем null.
 */
export async function readAbout(request) {
    const { rows, etag } = await readRows(request) ?? {};
    return rows ? { ...describe(rows.slice(1), storyReader(request.rules)), mark: rows[0]?.chat_metadata?.[MARK] ?? null, etag } : null;
}

/** Тексты сообщений для показа. texts — номера сообщений и отпечатки того, что от них есть в другом файле. */
async function readTexts(request) {
    const { rows } = await readRows(request);
    const textOf = storyText(request.rules);
    return request.texts.map(({ i, there }) => {
        const message = rows[i + 1] ?? {};
        const mes = String(message.mes ?? '');
        const story = markLost(textOf(mes), there);
        // Очистка убрала бы всё: показываем как есть, иначе казалось бы, что сообщение пустое.
        const { extra } = message;
        const media = Boolean(extra && [extra.image, extra.video, extra.file, ...[extra.media, extra.files, extra.image_swipes].flat()].some(Boolean));
        return { name: String(message.name ?? ''), date: String(message.send_date ?? ''), media, parts: story.length ? story : markLost(mes, there) };
    });
}

/** Что просят: опись файла или тексты нескольких сообщений. */
export const answerTo = request => (request.texts ? readTexts(request) : readAbout(request));

async function readRows({ url, headers, body, lines, etag }) {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!response.ok) throw Object.assign(new Error(`${url}: ${response.status}`), { status: response.status });
    const tag = response.headers.get('ETag');
    if (etag && tag === etag) {
        await response.body?.cancel();
        return null;
    }
    let rows;
    if (lines) {
        // Последняя строка может быть недописана: пропускаем её, как и сама Таверна.
        rows = (await response.text()).split('\n').filter(line => line.trim()).flatMap(line => {
            try { return [JSON.parse(line)]; } catch { return []; }
        });
    } else {
        rows = await response.json();
    }
    if (!Array.isArray(rows) || !rows.length) throw new Error(`${url}: пустой ответ`);
    return { rows, etag: tag };
}

/** @returns {{read: (request: object) => Promise<object>, close: () => void}} */
export function openReader() {
    let worker = null;
    let ready = null;
    let jobs = 0;
    const waiting = new Map();
    const drop = reason => {
        for (const { reject } of waiting.values()) reject(new Error(reason));
        waiting.clear();
    };
    try {
        worker = new Worker(new URL('./copies-worker.js', import.meta.url), { type: 'module' });
        ready = new Promise(resolve => {
            worker.addEventListener('message', ({ data }) => {
                if (data.ready) {
                    clearTimeout(silence);
                    return resolve(true);
                }
                const job = waiting.get(data.job);
                waiting.delete(data.job);
                if (data.error) job?.reject(Object.assign(new Error(data.error), { status: data.status }));
                else job?.resolve(data.about);
            });
            // Браузер не умеет такие потоки, поток упал или молчит: дальше читаем на самой странице.
            const giveUp = () => {
                resolve(false);
                worker?.terminate();
                worker = null;
                drop('поток чтения остановился');
            };
            worker.addEventListener('error', giveUp);
            const silence = setTimeout(giveUp, 15000);
        });
    } catch {
        ready = Promise.resolve(false);
    }
    return {
        async read(request) {
            await ready;
            if (!worker) return answerTo(request);
            return new Promise((resolve, reject) => {
                const job = ++jobs;
                waiting.set(job, { resolve, reject });
                worker.postMessage({ job, request });
            });
        },
        close() {
            worker?.terminate();
            worker = null;
            drop('окно закрыто');
        },
    };
}

// ---------- Память о прочитанном ----------

let store;

/** Описи хранятся в браузере: только даты и отпечатки сообщений, без текстов. */
function openStore() {
    try {
        store ??= SillyTavern.libs.localforage.createInstance({ name: 'ChatCleaner', storeName: 'copies' });
    } catch (error) {
        console.warn('[ChatCleaner] copies are not remembered', error);
        store = null;
    }
    return store;
}

const quietly = async run => {
    try {
        return await run();
    } catch (error) {
        console.warn('[ChatCleaner] copies are not remembered', error);
        return null;
    }
};

/**
 * Похоже, что чат тот же: не изменились число сообщений, последняя дата и вес. Вес Таверна округляет, и мелкую правку
 * старого текста так не увидеть, поэтому перед удалением файлы сверяются ещё и по отпечатку.
 */
export const sameFile = (saved, item) => saved.messages === item.messages && saved.lastDate === item.lastDate && saved.size === item.size;

/** rules — настройки очистки: опись зависит от них, и с другими правилами файл читается заново. */
export function openMemory(avatar, rules) {
    const db = openStore();
    const story = storyKey(rules);
    const keyOf = id => `${avatar}|${id}`;
    return {
        /** Описи всех файлов из списка, которые не менялись с прошлого раза. */
        async recall(items) {
            const known = new Map();
            if (!db) return known;
            await Promise.all(items.map(item => quietly(async () => {
                const saved = await db.getItem(keyOf(item.id));
                if (saved?.about && saved.story === story && sameFile(saved, item)) known.set(item.id, saved.about);
            })));
            return known;
        },
        async remember(item, about) {
            if (db) await quietly(() => db.setItem(keyOf(item.id), { messages: item.messages, lastDate: item.lastDate, size: item.size, story, about }));
        },
        /** Список с прошлого раза: окно показывает его сразу, пока Таверна собирает свежий. */
        lastList: () => (db ? quietly(() => db.getItem(keyOf('list'))) : null),
        saveList: list => (db ? quietly(() => db.setItem(keyOf('list'), list)) : null),
        /** Забывает файлы, которых больше нет. */
        async forget(ids) {
            if (!db) return;
            const keep = new Set([keyOf('list'), ...ids.map(keyOf)]);
            await quietly(async () => {
                for (const key of await db.keys()) if (key.startsWith(`${avatar}|`) && !keep.has(key)) await db.removeItem(key);
            });
        },
    };
}
