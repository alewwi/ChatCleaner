// Лишние данные расширения SP Imagen внутри чата. Как они устроены, знает только оно само:
// мы спрашиваем вес и просим убрать лишнее через его вход globalThis.SPImagenChatWeight.
// Без SP Imagen все функции отвечают «нечего делать», и очистка идёт как обычно.

/**
 * Что просим убрать. scenes — собранный текст истории у старых картинок, doubles — дословные повторы.
 * Незаконченные картинки (drafts) не просим: это уже потеря для игрока, их убирают в самом SP Imagen.
 */
const WHAT = Object.freeze(['scenes', 'doubles']);

/** Вход SP Imagen или null. Спрашиваем каждый раз заново: порядок загрузки расширений не гарантирован. */
function entry() {
    const api = globalThis.SPImagenChatWeight;
    return typeof api?.measure === 'function' && typeof api?.trim === 'function' ? api : null;
}

export const hasSpImagen = () => entry() !== null;

/** Сколько байт лишнего в чате. 0 — нет расширения или лишнего, null — SP Imagen не смог ответить. */
export function spareBytes(chat) {
    const api = entry();
    if (!api) return 0;
    try {
        const weight = api.measure(chat);
        const bytes = WHAT.reduce((sum, kind) => sum + weight[kind].bytes, 0);
        return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
    } catch (error) {
        console.warn('[ChatCleaner] SP Imagen did not weigh its data', error);
        return null;
    }
}

/** Убирает лишнее прямо из переданных сообщений. Ошибку не прячем: чат мог остаться убранным наполовину. */
export function trimSpare(chat) {
    entry()?.trim(chat, { what: [...WHAT] });
}

/** SP Imagen сейчас готовит или рисует картинку: чат лучше не трогать. */
export function isSpImagenWorking(chat) {
    try {
        return entry()?.isWorking?.(chat) === true;
    } catch (error) {
        console.warn('[ChatCleaner] SP Imagen did not say whether it is working', error);
        return false;
    }
}
