// Логика очистки чата. Без зависимостей от SillyTavern: модуль можно гонять в node на файлах .jsonl.

// Текстовые поля в extra, которые HUD и ExtBlocks хранят рядом с mes. SillyTavern рендерит
// display_text вместо mes, поэтому чистить только mes бесполезно.
export const TEXT_EXTRA_KEYS = ['display_text', 'reproRaw', 'extblocks'];

export const DEFAULT_SETTINGS = Object.freeze({
    keepLast: 10,
    cleanSwipes: true,
    dropSwipeCopies: true,
    backupMode: 'auto',        // auto | ask | off
    backupTarget: 'chat',      // chat | download
    stripHtml: true,
    collapseSpaces: true,
    spacesKeepLast: 10,
    keepNames: false,
    spImagenData: false,       // действует, только если установлен SP Imagen
    protectedBlocks: '',
    rules: [],
});

// Элементы, которые вырезаются вместе с содержимым: внутри них только код.
// <html> здесь нет намеренно: модели заворачивают в него весь ответ, и вместе с кодом ушла бы история.
// Он снимается как <body>, а код внутри (<head>, <style>, <script>) всё равно удаляется.
const CODE_ELEMENTS = ['style', 'script', 'head', 'svg', 'iframe', 'canvas', 'video', 'audio', 'noscript', 'template', 'object'];
// Теги без текста.
const VOID_TAGS = ['img', 'input', 'source', 'track', 'meta', 'link', 'base', 'embed', 'param', 'wbr', 'area', 'col'];
// Блочные теги: снимаются, на их месте остаётся перевод строки.
const BLOCK_TAGS = ['html', 'body', 'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'header', 'footer', 'article',
    'aside', 'main', 'nav', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption',
    'blockquote', 'pre', 'details', 'summary', 'figure', 'figcaption', 'form', 'fieldset', 'legend', 'dl', 'dt', 'dd',
    'center', 'address', 'menu', 'dialog', 'textarea', 'select', 'option'];
// Строчные теги: снимаются бесследно. <time> здесь нет намеренно: в ролевых чатах это сюжетный тег.
const INLINE_TAGS = ['span', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'font', 'a', 'small', 'big',
    'sub', 'sup', 'mark', 'abbr', 'cite', 'q', 'code', 'kbd', 'samp', 'var', 'button', 'label', 'tt', 'dfn', 'bdi',
    'bdo', 'ruby', 'rt', 'rp', 'output', 'meter', 'progress'];

// Имя тега может быть и на кириллице, поэтому буквы берём из Unicode, а не \w.
const NAME_CHAR = '[\\p{L}\\p{N}_:.-]';
// Конец имени тега: `<b>` не должен цеплять `<body>`, а `<мысли>` — `<мыслитель>`.
const NAME_END = `(?!${NAME_CHAR})`;
// Атрибуты тега. Значение в кавычках может содержать `>` (например, `onclick="a => b"`), но не `<`:
// так кавычка без пары не утащит за собой текст до следующего тега. Альтернативы начинаются
// с разных символов, поэтому выражение не уходит в экспоненциальный перебор.
const ATTRS = `(?:[^<>"']|"[^"<]*"|'[^'<]*')*`;
const tagAlt = list => list.join('|');
const anyTag = names => new RegExp(`<\\/?(?:${names})${NAME_END}${ATTRS}>`, 'giu');

const RE_DOCTYPE = /<!DOCTYPE[^>]*>/gi;
const RE_CODE_ELEMENT = new RegExp(`<(${tagAlt(CODE_ELEMENTS)})${NAME_END}${ATTRS}>[\\s\\S]*?<\\/\\1\\s*>`, 'giu');
const RE_CODE_LEFTOVER = anyTag(tagAlt(CODE_ELEMENTS));
const RE_VOID = anyTag(tagAlt(VOID_TAGS));
const RE_BREAK = anyTag('br|hr');
const RE_BLOCK = anyTag(tagAlt(BLOCK_TAGS));
const RE_INLINE = anyTag(tagAlt(INLINE_TAGS));
// Стык `</span><span>`: в HTML-панелях соседние ячейки идут без пробела, и без него
// после снятия тегов слова слиплись бы: `<span>88</span><span>BPM</span>` → `88BPM`.
const RE_INLINE_SEAM = new RegExp(`<\\/(?:${tagAlt(INLINE_TAGS)})${NAME_END}\\s*>(?=<(?:${tagAlt(INLINE_TAGS)})${NAME_END})`, 'giu');
const RE_FENCE = /```[^\n`]*\n[\s\S]*?```/g;
// Ровно один тег, без содержимого: <br>, </div>, <hr/>, <тег attr="…">.
const RE_LONE_TAG = new RegExp(`^<\\/?[\\p{L}_]${NAME_CHAR}*${NAME_END}${ATTRS}>$`, 'u');
// Теги, на месте которых должен остаться перевод строки.
const RE_LINE_BREAK_TAG = new RegExp(`^<\\/?(?:br|hr|${tagAlt(BLOCK_TAGS)})${NAME_END}${ATTRS}>$`, 'iu');
// Блок кода, как его видит markdown: ``` в начале строки открывает, ``` в начале строки закрывает.
// Упоминание ```json посреди фразы блоком не считается. Незакрытый блок — код до конца текста:
// так ничего внутри него не тронется по ошибке.
const END_OF_TEXT = '(?![\\s\\S])';
const FENCE_OPEN = '^[ \\t]{0,3}```[^\\n`]*';
const FENCE_CLOSE = `\\n[ \\t]{0,3}\`\`\`[ \\t]*\\r?(?=\\n|${END_OF_TEXT})`;
const RE_FENCE_SPLIT = new RegExp(`(${FENCE_OPEN}(?:\\n[\\s\\S]*?(?:${FENCE_CLOSE}|${END_OF_TEXT})|${END_OF_TEXT}))`, 'm');
// Отступ строки, кроме пунктов списка: их отступ задаёт вложенность.
// [ \t] в проверке заставляет снять отступ целиком, а не оставить пробел перед маркером списка.
const RE_INDENT = /^[ \t]+(?![ \t]|[-*+][ \t]|\d+[.)][ \t])/gm;

// Заглушки для защищённых блоков: символы из Private Use Area в тексте чата не встречаются.
const PH_OPEN = String.fromCharCode(0xE000);
const PH_CLOSE = String.fromCharCode(0xE001);
const RE_PLACEHOLDER = new RegExp(`${PH_OPEN}(\\d+)${PH_CLOSE}`, 'g');

const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Применяет fn к тексту вне блоков ```код```. Сами блоки остаются как есть. */
function outsideFences(text, fn) {
    if (!text.includes('```')) return fn(text);
    return text.split(RE_FENCE_SPLIT).map((part, i) => (i % 2 ? part : fn(part))).join('');
}

// Всё, что выглядит как пробел: обычный пробел, таб, неразрывный, узкие и широкие пробелы Unicode,
// а также «невидимки», которыми модели подменяют пробелы: пустой символ Брайля ⠀ и пустые знаки хангыля.
// Брайль и хангыль для JavaScript не пробелы (не входят в \s), поэтому перечислены явно.
const SPACE_LIKE = '[ \\t\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000\\u2800\\u3164\\uFFA0]';
const NOT_SPACE = '[^\\s\\u2800\\u3164\\uFFA0]';
// Пробелы между словами. Отступ в начале строки сюда не попадает: перед ним нет символа.
const RE_SPACE_RUN = new RegExp(`(?<=${NOT_SPACE})${SPACE_LIKE}+(?=${NOT_SPACE})`, 'g');
// Только перед переводом строки: кусок текста может кончаться посреди строки, прямо перед ```.
const RE_TRAILING_SPACE = new RegExp(`${SPACE_LIKE}+(?=\\r?\\n)`, 'g');
const RE_HAS_DOUBLE = new RegExp(`${NOT_SPACE}(?:${SPACE_LIKE}{2,}|(?! )${SPACE_LIKE})${NOT_SPACE}`);

// Куски, внутри которых пробелы не трогаются: это код, разметка или данные для других расширений.
const RE_INLINE_CODE = /`[^`\n]+`/g;
const RE_COMMENT = /<!--[\s\S]*?-->/g;
// Любой тег целиком вместе с атрибутами: <div style="a  b">, </time>, <st-row k="…" v="…"/>.
const RE_ANY_TAG = new RegExp(`<\\/?[\\p{L}_]${NAME_CHAR}*${NAME_END}${ATTRS}>`, 'gu');
// ::БЛОК_START:: … ::БЛОК_END:: целиком и отдельные метки ::ЧТО-ТО::.
const RE_COLON_BLOCK = /::\s*([^\s:]+?)_START\s*::[\s\S]*?::\s*\1_END\s*::/giu;
const RE_COLON_MARK = /::[^\s:][^:\n]{0,80}::/gu;
// Заглушки для этих кусков на время сжатия. Другие символы, чем у защищённых блоков, чтобы не спутать.
const CODE_OPEN = String.fromCharCode(0xE002);
const CODE_CLOSE = String.fromCharCode(0xE003);
const RE_CODE_PLACEHOLDER = new RegExp(`${CODE_OPEN}(\\d+)${CODE_CLOSE}`, 'g');

/** Выражение для фраз, которые нельзя сжимать, или null. Длинные первыми, чтобы короткая не отрезала часть длинной. */
function keepPhrasesRegex(phrases) {
    const list = [...new Set((phrases ?? []).map(String).filter(p => RE_HAS_DOUBLE.test(p)))]
        .sort((a, b) => b.length - a.length);
    return list.length ? new RegExp(list.map(escapeRegex).join('|'), 'g') : null;
}

/** Диапазоны кода, разметки и меток в куске текста: `код`, теги, комментарии, стили, скрипты, {{…}}, […], ::…::. */
function codeRanges(text, keepRe) {
    const ranges = [];
    const addAll = re => { for (const m of text.matchAll(re)) ranges.push([m.index, m.index + m[0].length]); };
    addAll(RE_INLINE_CODE);
    if (text.includes('<')) {
        addAll(RE_COMMENT);
        addAll(RE_CODE_ELEMENT);
        addAll(RE_ANY_TAG);
    }
    if (text.includes('{{')) for (const [start, end] of macroPairs(text)) ranges.push([start, end]);
    if (text.includes('[')) for (const [start, end] of bracketPairs(text)) ranges.push([start, end]);
    if (text.includes('::')) {
        addAll(RE_COLON_BLOCK);
        addAll(RE_COLON_MARK);
    }
    if (keepRe) addAll(keepRe);
    return mergeRanges(ranges);
}

/**
 * Объединяет пересекающиеся диапазоны. Для защиты от сжатия это надёжнее, чем брать только внешние:
 * `[` до скрипта и `]` внутри него иначе оставили бы конец скрипта без защиты.
 */
function mergeRanges(ranges) {
    ranges.sort((a, b) => a[0] - b[0]);
    const result = [];
    for (const [start, end] of ranges) {
        const last = result[result.length - 1];
        if (last && start < last[1]) last[1] = Math.max(last[1], end);
        else result.push([start, end]);
    }
    return result;
}

/**
 * Превращает двойные и «странные» пробелы между словами в один обычный и убирает пробелы в конце строк.
 * Не трогает: ```код``` и `код`, теги с атрибутами, комментарии, стили и скрипты, {{макросы}},
 * [метки], ::блоки::, отступы в начале строк. keep — фразы, где двойной пробел настоящий.
 */
export function collapseSpaces(text, stats = null, keep = null) {
    let count = 0;
    const keepRe = keep instanceof RegExp ? keep : keepPhrasesRegex(keep);
    const result = outsideFences(text, part => {
        const codes = [];
        const ranges = codeRanges(part, keepRe);
        const masked = ranges.length
            ? replaceRanges(part, ranges, found => `${CODE_OPEN}${codes.push(found) - 1}${CODE_CLOSE}`)
            : part;
        const collapsed = masked
            .replace(RE_SPACE_RUN, run => {
                if (run === ' ') return run;
                count++;
                return ' ';
            })
            .replace(RE_TRAILING_SPACE, () => { count++; return ''; });
        return codes.length ? collapsed.replace(RE_CODE_PLACEHOLDER, (_, i) => codes[Number(i)]) : collapsed;
    });
    if (!count) return text;
    if (stats) stats.spaces = (stats.spaces || 0) + count;
    return result;
}

/** Убирает переносы и пробелы, оставшиеся после вырезания. */
function tidy(s) {
    return outsideFences(s, part => part.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')).trim();
}

/**
 * Снимает теги с куска текста. Совпадения, внутри которых спрятан защищённый блок, не трогает.
 * Теги внутри `кода` — это упоминания, а не вёрстка: модель пишет в плане «выведи `<html><script>`».
 * Без маски такое упоминание считалось началом скрипта, и всё до настоящего </script> вырезалось.
 */
function stripSegment(text, counter) {
    if (!text.includes('`')) return stripTags(text, counter);
    const codes = [];
    const masked = text.replace(RE_INLINE_CODE, found => `${CODE_OPEN}${codes.push(found) - 1}${CODE_CLOSE}`);
    if (!codes.length) return stripTags(text, counter);
    const s = stripTags(masked, counter);
    if (s === masked) return text;
    // Заглушка внутри вырезанного скрипта уходит вместе с ним: это код из скрипта, а не упоминание.
    return s.replace(RE_CODE_PLACEHOLDER, (_, i) => codes[Number(i)]);
}

function stripTags(text, counter) {
    const replaceWith = value => match => {
        if (match.includes(PH_OPEN)) return match;
        counter.n++;
        return value;
    };
    const drop = replaceWith('');
    const newline = replaceWith('\n');
    const s = text.replace(RE_DOCTYPE, drop).replace(RE_CODE_ELEMENT, drop).replace(RE_CODE_LEFTOVER, drop)
        .replace(RE_VOID, drop).replace(RE_BREAK, newline).replace(RE_BLOCK, newline)
        .replace(RE_INLINE_SEAM, seam => `${seam} `).replace(RE_INLINE, drop);
    if (s === text) return text;
    // Отступы от вложенной вёрстки markdown принял бы за блок кода, поэтому снимаем их.
    return s.replace(RE_INDENT, '');
}

/**
 * Снимает HTML-оформление, оставляя текст. Код (<style>, <script>, <html>, <svg>…) удаляется целиком.
 * @param {string} text
 * @param {{fences?: boolean}} options fences=true — удалить и блоки ```код```;
 *        fences=false — блоки ```код``` не трогать вообще: это код, показанный читателю, а не вёрстка.
 * @param {object|null} stats сюда добавляется число снятых тегов
 */
export function stripHtml(text, { fences = false } = {}, stats = null) {
    const counter = { n: 0 };
    let s;
    if (fences) {
        s = text.replace(RE_FENCE, match => {
            if (match.includes(PH_OPEN)) return match;
            counter.n++;
            return '';
        });
        s = stripSegment(s, counter);
    } else {
        s = outsideFences(text, part => stripSegment(part, counter));
    }
    if (!counter.n) return text;
    if (stats) stats.htmlTags += counter.n;
    return tidy(s);
}

/**
 * Разбирает то, что ввёл пользователь: `<тег>`, `[МЕТКА]`, `[МЕТКА С ПРОБЕЛОМ]`, `{{макрос}}`,
 * `::БЛОК_START::` (или `::БЛОК_END::`, `::БЛОК::`), `⟦ИМЯ⟧`, `⟦…⟧` (любое имя) или слово без скобок.
 * @returns {{kind: 'tag'|'bracket'|'macro'|'colon'|'arrow'|'white'|'any', name: string, label: string}|null}
 */
export function parseMarker(raw) {
    const str = String(raw ?? '').trim();
    if (!str) return null;
    let m;
    if (str.startsWith('{{')) {
        m = str.match(/^\{\{\s*\/?\s*([^\s{}:|]+)/u);
        return m ? { kind: 'macro', name: m[1], label: `{{${m[1]}}}` } : null;
    }
    // `<--- БЛОК_START --->`, `<---БЛОК_END--->`, `<!-- БЛОК_START -->`: стрелки из любого числа дефисов, с пробелами и без.
    if (/^<\s*!?\s*-/.test(str)) {
        m = str.match(/^<\s*!?\s*-+\s*([^<>]+?)(?:_(?:START|END))?\s*-*\s*>?$/iu);
        const name = m?.[1]?.replace(/-+$/, '').trim();
        return name ? { kind: 'arrow', name, label: `<--- ${name}_START --->` } : null;
    }
    // `⟦ Тео ⟧`, `⟦/Тео⟧`, `⟦Тео: …⟧`. Пустые скобки, `⟦…⟧`, `⟦...⟧` и `⟦*⟧` — метка с любым именем.
    if (str.startsWith('⟦')) {
        m = str.match(/^⟦\s*\/?\s*([^⟦⟧|:]*?)\s*(?:[⟧|:]|$)/u);
        const name = (m?.[1] ?? '').trim();
        return !name || /^(?:…|\.{2,}|\*)$/u.test(name)
            ? { kind: 'white', name: '', label: '⟦…⟧' }
            : { kind: 'white', name, label: `⟦${name}⟧` };
    }
    // `::БЛОК_START::`, `::БЛОК_END::`, `::БЛОК::`, а также без двоеточий в начале: `БЛОК_START::`.
    m = str.match(/^(?:::)?\s*(.+?)(?:_START|_END)?\s*(?:::)?$/iu);
    if (str.startsWith('::') || /_(?:START|END)\s*::?$/iu.test(str)) {
        return m?.[1] ? { kind: 'colon', name: m[1], label: `::${m[1]}_START::` } : null;
    }
    if (str.startsWith('<')) {
        m = str.match(/^<\s*\/?\s*([\p{L}_][\p{L}\p{N}_:.-]*)/u);
        return m ? { kind: 'tag', name: m[1], label: `<${m[1]}>` } : null;
    }
    if (str.startsWith('[')) {
        m = str.match(/^\[\s*\/?\s*([^\]|:]+?)\s*(?:[\]|:]|$)/);
        return m ? { kind: 'bracket', name: m[1], label: `[${m[1]}]` } : null;
    }
    if (/^[\p{L}_][\p{L}\p{N}_:.-]*$/u.test(str)) return { kind: 'any', name: str, label: str };
    return { kind: 'bracket', name: str, label: `[${str}]` };
}

export function parseMarkerList(text) {
    return String(text ?? '').split(/[,\n]+/).map(parseMarker).filter(Boolean);
}

/** `<тег>…</тег>` с учётом вложенности, плюс самозакрывающиеся `<тег/>`. */
function collectTagRanges(text, name, withOrphans, out) {
    const re = new RegExp(`<(\\/?)${escapeRegex(name)}${NAME_END}${ATTRS}>`, 'giu');
    const inCode = inlineCodeChecker(text);
    const stack = [];
    for (const m of text.matchAll(re)) {
        const start = m.index;
        if (inCode(start)) continue;
        const end = start + m[0].length;
        if (m[1]) {
            if (stack.length) out.push([stack.pop()[0], end]);
            else if (withOrphans) out.push([start, end]);
        } else if (/\/\s*>$/.test(m[0])) {
            out.push([start, end]);
        } else {
            stack.push([start, end]);
        }
    }
    // Незакрытый открывающий тег — сломанная вёрстка, убираем сам тег.
    if (withOrphans) out.push(...stack);
}

/**
 * Пары квадратных скобок за один проход: позиция `[` → позиция сразу после парной `]`.
 * Поиск пары от каждой `[` по отдельности на тексте с незакрытыми скобками занимал бы квадратичное время.
 */
function bracketPairs(text) {
    const pairs = new Map();
    const stack = [];
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c === 91) stack.push(i);
        else if (c === 93 && stack.length) pairs.set(stack.pop(), i + 1);
    }
    return pairs;
}

/**
 * Проверка «позиция внутри `кода`». Модели упоминают метки в плане именно так: `[HUD]`, `<snow>`.
 * Такое упоминание — не начало блока, иначе блок захватил бы весь текст до настоящего конца.
 */
function inlineCodeChecker(text) {
    if (!text.includes('`')) return () => false;
    const spans = [...text.matchAll(/`[^`\n]+`/g)].map(m => [m.index, m.index + m[0].length]);
    return pos => spans.some(([a, b]) => a <= pos && pos < b);
}

/**
 * `[ИМЯ]…[/ИМЯ]` — от ближайшей открывающей метки до закрывающей.
 * Ближайшей, а не первой: упоминание `[ИМЯ]` в тексте выше не должно тянуть блок за собой.
 * `[ИМЯ: …]` и `[ИМЯ| …]` — до парной закрывающей скобки.
 * Одиночная `[ИМЯ]` без `[/ИМЯ]` не трогается: чаще всего это упоминание в тексте.
 */
function collectBracketRanges(text, name, out) {
    const re = new RegExp(`\\[(\\/?)${escapeRegex(name)}(\\]|[:|])`, 'giu');
    const inCode = inlineCodeChecker(text);
    let openStart = -1;
    let pairs = null;
    for (const m of text.matchAll(re)) {
        const start = m.index;
        if (inCode(start)) continue;
        if (m[2] === ']') {
            if (!m[1]) {
                openStart = start;
            } else if (openStart >= 0) {
                out.push([openStart, start + m[0].length]);
                openStart = -1;
            }
        } else if (!m[1]) {
            pairs ??= bracketPairs(text);
            const end = pairs.get(start);
            if (end) out.push([start, end]);
        }
    }
}

/** Пары `{{` → позиция сразу после парной `}}`, за один проход, с учётом вложенных макросов. */
function macroPairs(text) {
    const pairs = new Map();
    const stack = [];
    for (let i = 0; i < text.length - 1; i++) {
        if (text[i] === '{' && text[i + 1] === '{') {
            stack.push(i);
            i++;
        } else if (text[i] === '}' && text[i + 1] === '}' && stack.length) {
            pairs.set(stack.pop(), i + 2);
            i++;
        }
    }
    return pairs;
}

/**
 * `{{ИМЯ…}}` — один макрос до парных `}}`, с вложенными макросами внутри.
 * `{{ИМЯ …}}…{{/ИМЯ}}` — блочный макрос целиком, с учётом вложенности.
 */
function collectMacroRanges(text, name, withOrphans, out) {
    if (!text.includes('{{')) return;
    const re = new RegExp(`\\{\\{\\s*(\\/?)${escapeRegex(name)}(?=\\s|\\}\\}|::|:|\\|)`, 'giu');
    const pairs = macroPairs(text);
    const stack = [];
    for (const m of text.matchAll(re)) {
        const start = m.index;
        const end = pairs.get(start);
        if (!end) continue;
        if (m[1]) {
            if (stack.length) out.push([stack.pop()[0], end]);
            else if (withOrphans) out.push([start, end]);
        } else {
            stack.push([start, end]);
        }
    }
    // Открывающий макрос без {{/ИМЯ}} — обычный одиночный макрос.
    out.push(...stack);
}

/**
 * `::ИМЯ_START::…::ИМЯ_END::` — от ближайшего начала до конца.
 * Начало без конца не трогается: иначе пришлось бы резать всё до конца сообщения.
 */
function collectColonRanges(text, name, out) {
    if (!text.includes('::')) return;
    collectStartEndRanges(text, new RegExp(`::\\s*${escapeRegex(name)}_(START|END)\\s*::`, 'giu'), out);
}

/** `<--- ИМЯ_START --->` … `<--- ИМЯ_END --->`: дефисов сколько угодно, пробелы по желанию, можно `<!-- … -->`. */
function collectArrowRanges(text, name, out) {
    if (!text.includes('<')) return;
    collectStartEndRanges(text, new RegExp(`<\\s*!?\\s*-+\\s*${escapeRegex(name)}_(START|END)\\s*-+\\s*>`, 'giu'), out);
}

/**
 * Метки в двойных скобках, как их пишет расширение Visualizer:
 * `⟦ИМЯ⟧` и `⟦ИМЯ: подпись⟧` — метка вместе со значением до конца строки (`⟦СЦЕНА⟧ описание…`);
 * `⟦ИМЯ⟧` на своей строке … `⟦/ИМЯ⟧` — блок целиком, от ближайшей открывающей метки до закрывающей.
 * Без имени (`⟦…⟧`) подходит любое имя. В отличие от `[МЕТКА]`, одиночная метка находится:
 * в обычном тексте таких скобок не пишут.
 */
function collectWhiteBracketRanges(text, name, out) {
    if (!text.includes('⟦')) return;
    const inCode = inlineCodeChecker(text);
    const want = name.toLowerCase();
    const lineEnd = pos => {
        let end = text.indexOf('\n', pos);
        if (end < 0) end = text.length;
        return text[end - 1] === '\r' ? end - 1 : end;
    };
    const opens = new Map();
    for (const m of text.matchAll(/⟦([^⟦⟧\n]*)⟧/gu)) {
        if (inCode(m.index)) continue;
        const inner = m[1].trim();
        const close = inner.startsWith('/');
        const body = close ? inner.slice(1).trim() : inner;
        const plain = !/[:|]/u.test(body);
        const key = body.split(/[:|]/u)[0].trim().toLowerCase();
        if (want && key !== want) continue;
        const start = m.index;
        const end = start + m[0].length;
        if (!plain) {
            out.push([start, lineEnd(end)]);
        } else if (!close) {
            if (!opens.has(key)) opens.set(key, []);
            opens.get(key).push([start, lineEnd(end)]);
        } else {
            const open = opens.get(key)?.pop();
            out.push([open ? open[0] : start, end]);
        }
    }
    // Открывающие метки без пары — метки со значением до конца строки.
    for (const stack of opens.values()) out.push(...stack);
}

/** От ближайшей метки START до следующей END. Незакрытый START не трогается. */
function collectStartEndRanges(text, re, out) {
    const inCode = inlineCodeChecker(text);
    let openStart = -1;
    for (const m of text.matchAll(re)) {
        if (inCode(m.index)) continue;
        if (m[1].toUpperCase() === 'START') {
            openStart = m.index;
        } else if (openStart >= 0) {
            out.push([openStart, m.index + m[0].length]);
            openStart = -1;
        }
    }
}

/** Оставляет только внешние диапазоны, без пересечений. */
function outermost(ranges) {
    ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const result = [];
    let lastEnd = -1;
    for (const r of ranges) {
        if (r[0] >= lastEnd) {
            result.push(r);
            lastEnd = r[1];
        }
    }
    return result;
}

export function findRanges(text, marker, { withOrphans = false } = {}) {
    const out = [];
    switch (marker.kind) {
        case 'macro':
            collectMacroRanges(text, marker.name, withOrphans, out);
            break;
        case 'colon':
            collectColonRanges(text, marker.name, out);
            break;
        case 'arrow':
            collectArrowRanges(text, marker.name, out);
            break;
        case 'white':
            collectWhiteBracketRanges(text, marker.name, out);
            break;
        default:
            if (marker.kind !== 'bracket') collectTagRanges(text, marker.name, withOrphans, out);
            if (marker.kind !== 'tag') collectBracketRanges(text, marker.name, out);
    }
    return outermost(out);
}

function replaceRanges(text, ranges, fn) {
    let result = '';
    let pos = 0;
    for (const [start, end] of ranges) {
        result += text.slice(pos, start) + fn(text.slice(start, end));
        pos = end;
    }
    return result + text.slice(pos);
}

/**
 * Возвращает защищённые блоки на место. Блок может лежать внутри другого защищённого блока,
 * поэтому заглушки раскрываются рекурсивно. Если хоть одна заглушка потерялась, возвращает null.
 */
function restoreProtected(text, vault) {
    const used = new Set();
    const restore = str => str.replace(RE_PLACEHOLDER, (_, i) => {
        used.add(i);
        return restore(vault[Number(i)] ?? '');
    });
    const result = restore(text);
    return used.size === vault.length ? result : null;
}

// Слово без скобок ищется как <тег> и как [МЕТКА], но не как макрос или ::БЛОК::.
const PLAIN_KINDS = ['tag', 'bracket', 'any'];
const sameMarker = (a, b) => a.name.toLowerCase() === b.name.toLowerCase()
    && (a.kind === b.kind || ((a.kind === 'any' || b.kind === 'any') && PLAIN_KINDS.includes(a.kind) && PLAIN_KINDS.includes(b.kind)));

/**
 * Имя без повторов: `имя`, если оно свободно, иначе `имя (1)`, `имя (2)` и так далее.
 * @param {string} base
 * @param {Iterable<string>} taken занятые имена, без учёта регистра
 */
export function freeName(base, taken) {
    const busy = new Set([...taken].map(name => String(name).normalize().toLowerCase()));
    if (!busy.has(base.normalize().toLowerCase())) return base;
    for (let n = 1; ; n++) {
        const candidate = `${base} (${n})`;
        if (!busy.has(candidate.normalize().toLowerCase())) return candidate;
    }
}

// Эти знаки SillyTavern молча вырезает из имени файла. Непарные половинки эмодзи диск заменяет на другой знак.
const RE_NOT_IN_FILE_NAME = /[/?<>\\:*|"\u0000-\u001f\u0080-\u009f]|\p{Surrogate}/gu;
// Имя файла — не длиннее 255 байт, в кириллице по 2 байта на букву. Длиннее SillyTavern обрезает вместе
// с .jsonl, и такого чата нет в списке. Запас: « (9999)», «.jsonl» и хвост временного файла при записи.
const BACKUP_NAME_BYTES = 255 - 7 - 6 - 11;

/** Имя чата без знаков, которые SillyTavern вырезает из имени файла. */
export const fileSafe = name => String(name).replace(RE_NOT_IN_FILE_NAME, '');

/** Имя чата, с которого начинается имя его бэкапа: без лишних знаков и не длиннее, чем влезает. */
export function backupStem(chatId) {
    let room = BACKUP_NAME_BYTES - utf8Length(' - backup 2026-12-27');
    let name = '';
    for (const char of fileSafe(chatId)) {
        room -= utf8Length(char);
        if (room < 0) break;
        name += char;
    }
    return name.trim() || 'chat';
}

/**
 * Имя бэкапа ровно в том виде, в каком оно ляжет на диск. Иначе сравнение со списком чатов скажет «свободно»,
 * и новая копия запишется поверх прежней. Длинным укорачивается только имя чата, дата остаётся.
 */
export const backupName = (chatId, date) => `${backupStem(chatId)} - backup ${date}`;

/** Приводит настройки к рабочему виду. */
export function compileSettings(settings) {
    const s = { ...DEFAULT_SETTINGS, ...settings };
    const protectedMarkers = parseMarkerList(s.protectedBlocks);
    const rules = [];
    const conflicts = [];
    for (const rule of Array.isArray(s.rules) ? s.rules : []) {
        if (rule?.enabled === false) continue;
        const marker = parseMarker(rule?.marker);
        if (!marker) continue;
        // Защищённая `⟦…⟧` накрывает любое правило с двойными скобками.
        if (protectedMarkers.some(p => sameMarker(p, marker) || (p.kind === 'white' && !p.name && marker.kind === 'white'))) {
            conflicts.push(marker.label);
            continue;
        }
        rules.push({ ...marker, mode: rule.mode === 'code' ? 'code' : 'whole' });
    }
    const count = value => Math.max(0, Math.floor(Number(value) || 0));
    return {
        keepLast: count(s.keepLast),
        spacesKeepLast: count(s.spacesKeepLast),
        cleanSwipes: Boolean(s.cleanSwipes),
        dropSwipeCopies: Boolean(s.dropSwipeCopies),
        stripHtml: Boolean(s.stripHtml),
        collapseSpaces: Boolean(s.collapseSpaces),
        keepPhrases: keepPhrasesRegex(s.keepPhrases),
        protected: protectedMarkers,
        rules,
        conflicts,
    };
}

export function newStats() {
    return { htmlTags: 0, spaces: 0, blocks: {}, protectedSkipped: 0 };
}

/** Чистит одну строку по правилам. Защищённые блоки не трогаются ни при каком правиле. */
export function cleanText(text, cfg, stats) {
    if (typeof text !== 'string' || !text) return text;
    const vault = [];
    let s = text;
    for (const marker of cfg.protected) {
        const ranges = findRanges(s, marker);
        if (ranges.length) {
            s = replaceRanges(s, ranges, slice => `${PH_OPEN}${vault.push(slice) - 1}${PH_CLOSE}`);
        }
    }
    // Вырезание блоков и тегов оставляет пустые строки, их потом подчищает tidy.
    // Одно сжатие пробелов строк не трогает, и tidy ему не нужен.
    let changed = false;
    let structural = false;
    for (const rule of cfg.rules) {
        const whole = rule.mode === 'whole';
        // Одиночные теги без пары находим в обоих режимах: у <br> и <hr> пары не бывает вовсе.
        let ranges = findRanges(s, rule, { withOrphans: true });
        ranges = ranges.filter(([a, b]) => {
            const slice = s.slice(a, b);
            return !slice.includes(PH_OPEN) || (!whole && !RE_LONE_TAG.test(slice));
        });
        if (!ranges.length) continue;
        let hits = 0;
        s = replaceRanges(s, ranges, slice => {
            let cleaned;
            if (RE_LONE_TAG.test(slice)) {
                // Сам тег без содержимого: перенос строки заменяем переводом строки, иначе строки склеятся.
                cleaned = RE_LINE_BREAK_TAG.test(slice) ? '\n' : '';
            } else {
                cleaned = whole ? '' : stripHtml(slice, { fences: true }, stats);
            }
            if (cleaned !== slice) hits++;
            return cleaned;
        });
        if (!hits) continue;
        stats.blocks[rule.label] = (stats.blocks[rule.label] || 0) + hits;
        changed = structural = true;
    }
    if (cfg.stripHtml) {
        const stripped = stripHtml(s, { fences: false }, stats);
        if (stripped !== s) {
            s = stripped;
            changed = structural = true;
        }
    }
    // После вырезания блоков и тегов: на их месте часто остаётся пара пробелов.
    if (cfg.collapseSpaces) {
        const collapsed = collapseSpaces(s, stats, cfg.keepPhrases);
        if (collapsed !== s) {
            s = collapsed;
            changed = true;
        }
    }
    if (!changed) return text;
    if (structural) s = tidy(s);
    if (!vault.length) return s;
    const restored = restoreProtected(s, vault);
    if (restored === null) {
        // Страховка: если защищённый блок всё же задело, строку не меняем вовсе.
        stats.protectedSkipped++;
        return text;
    }
    return restored;
}

/**
 * cleanText с памятью на одно сообщение. Один и тот же текст лежит в сообщении по нескольку раз:
 * mes и текущий свайп, display_text в extra и в swipe_info. Это около 40% всего текста длинного чата,
 * и чистить каждую копию заново — лишняя работа. Результат зависит только от текста и настроек,
 * а настройки внутри одного сообщения одни.
 */
function cleanTextOnce(text, cfg, stats, memo) {
    if (!memo || typeof text !== 'string' || !text) return cleanText(text, cfg, stats);
    if (memo.has(text)) return memo.get(text);
    const cleaned = cfg.recall?.get(text) ?? cleanText(text, cfg, stats);
    memo.set(text, cleaned);
    cfg.remember?.set(text, cleaned);
    return cleaned;
}

function cleanExtra(extra, cfg, stats, memo = null) {
    if (!extra || typeof extra !== 'object') return extra;
    let next = extra;
    for (const key of TEXT_EXTRA_KEYS) {
        const value = extra[key];
        if (typeof value !== 'string') continue;
        const cleaned = cleanTextOnce(value, cfg, stats, memo);
        if (cleaned !== value) {
            if (next === extra) next = { ...extra };
            next[key] = cleaned;
        }
    }
    return next;
}

/** Оставляет только выбранный свайп. Если swipe_id сбит, ищет свайп, совпадающий с видимым текстом. */
function pruneSwipes(msg, stats) {
    const swipes = msg.swipes;
    if (!Array.isArray(swipes) || swipes.length < 2) return msg;
    let idx = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
    if (swipes[idx] !== msg.mes) {
        const found = swipes.indexOf(msg.mes);
        if (found < 0) {
            stats.swipeSkipped++;
            return msg;
        }
        idx = found;
        stats.swipeFixes++;
    }
    const next = { ...msg, swipes: [swipes[idx]], swipe_id: 0 };
    if (Array.isArray(msg.swipe_info)) {
        // Запись в том же виде, в каком SillyTavern сам достраивает недостающую при загрузке.
        next.swipe_info = [msg.swipe_info[idx] ?? {
            send_date: msg.send_date,
            gen_started: msg.gen_started,
            gen_finished: msg.gen_finished,
            extra: {},
        }];
    }
    stats.swipes += swipes.length - 1;
    return next;
}

/** Пустой extra ничего не весит. Поля со значением undefined в файл чата не попадают. */
export const isEmpty = extra => !extra || typeof extra !== 'object' || Object.values(extra).every(value => value === undefined);

/**
 * Убирает лишнюю копию у старого ответа с одним свайпом. У такого ответа swipes[0] — тот же текст, что mes,
 * а swipe_info[0] — снимок его extra. Листать свайпы можно только у последнего сообщения, и перед этим
 * SillyTavern сам переписывает снимок из сообщения (syncMesToSwipe), так что старый никто не читает.
 *
 * Снимок опустошаем, а копию текста и дату оставляем. Если убрать swipes, swipe_info или swipe_id совсем,
 * SillyTavern при показе сообщения соберёт их заново вместе с полным снимком extra (ensureSwipes и syncMesToSwipe),
 * и вес вернётся от одной прокрутки вверх. А к пустому снимку он ничего не дописывает: такой же он делает и сам.
 * По дате swipe_info[0] HUD узнаёт ход, поэтому её не меняем.
 * Если какое-то расширение хранит в снимке поле, которого нет в самом сообщении, это уже не копия: не трогаем.
 * Кроме display_text: в снимке без сообщения это старый текст для показа, на экран он не попадает.
 */
function dropSwipeCopies(msg, stats) {
    if (msg.is_user || typeof msg.mes !== 'string') return msg;
    if (!Array.isArray(msg.swipes) || msg.swipes.length !== 1 || msg.swipes[0] !== msg.mes) return msg;
    if ((msg.swipe_id ?? 0) !== 0 || !Array.isArray(msg.swipe_info) || msg.swipe_info.length !== 1) return msg;
    const info = msg.swipe_info[0];
    if (!info || typeof info !== 'object' || isEmpty(info.extra)) return msg;
    if (Object.keys(info.extra).some(key => key !== 'display_text' && info.extra[key] !== undefined && msg.extra?.[key] === undefined)) return msg;
    stats.swipeCopies++;
    return { ...msg, swipe_id: 0, swipe_info: [{ ...info, extra: {} }] };
}

/**
 * Старому ответу без копий (их целиком убирали версии 1.5.0–1.8.0) заранее ставит лёгкие: текст и пустой снимок.
 * Иначе при первом же показе SillyTavern допишет тяжёлые. То же, если нет swipe_id, а снимок уже пустой.
 * Возвращает null, если дописывать нечего.
 */
function withLightCopy(msg) {
    if (!msg || typeof msg !== 'object' || msg.is_user || msg.extra?.isSmallSys || typeof msg.mes !== 'string') return null;
    const { swipes, swipe_info } = msg;
    if ((msg.swipe_id ?? 0) !== 0) return null;
    if (swipes && !(Array.isArray(swipes) && swipes.length === 1 && swipes[0] === msg.mes)) return null;
    if (swipes && typeof msg.swipe_id !== 'number' && swipe_info?.length === 1 && swipe_info[0] && isEmpty(swipe_info[0].extra)) return { ...msg, swipe_id: 0 };
    if (swipe_info && !(Array.isArray(swipe_info) && !swipe_info.some(Boolean))) return null;
    const { send_date, gen_started, gen_finished } = msg;
    return { ...msg, swipe_id: 0, swipes: [msg.mes], swipe_info: [{ send_date, gen_started, gen_finished, extra: {} }] };
}

function cleanMessageText(msg, cfg, stats) {
    // Блоки и теги считаем только по видимому тексту, иначе копии в extra и swipe_info удвоят цифры.
    const shadow = newStats();
    // Копия, уже очищенная в этом сообщении, берётся готовой и второй раз в цифры не попадает.
    const memo = new Map();
    const next = { ...msg };
    const skippedBefore = stats.protectedSkipped;
    let changed = false;
    const clean = (value, st) => {
        const cleaned = cleanTextOnce(value, cfg, st, memo);
        if (cleaned !== value) changed = true;
        return cleaned;
    };
    next.mes = clean(msg.mes, stats);
    if (Array.isArray(msg.swipes)) next.swipes = msg.swipes.map(v => clean(v, shadow));
    if (msg.extra) {
        next.extra = cleanExtra(msg.extra, cfg, shadow, memo);
        if (next.extra !== msg.extra) changed = true;
    }
    if (Array.isArray(msg.swipe_info)) {
        next.swipe_info = msg.swipe_info.map(info => {
            if (!info?.extra) return info;
            const extra = cleanExtra(info.extra, cfg, shadow, memo);
            if (extra === info.extra) return info;
            changed = true;
            return { ...info, extra };
        });
    }
    // В отчёте это число сообщений, поэтому одно сообщение — не больше единицы, сколько бы копий ни задело.
    if (stats.protectedSkipped > skippedBefore || shadow.protectedSkipped) stats.protectedSkipped = skippedBefore + 1;
    return changed ? next : msg;
}

const encoder = new TextEncoder();
let scratch = null;

/** Вес строки в UTF-8. Кодирует в один и тот же буфер: так вдвое быстрее, чем считать по буквам. */
export function utf8Length(str) {
    scratch ??= new Uint8Array(1 << 18);
    let bytes = 0;
    for (let at = 0; at < str.length;) {
        const { read, written } = encoder.encodeInto(at ? str.slice(at) : str, scratch);
        at += read;
        bytes += written;
    }
    return bytes;
}

/**
 * Чистит массив сообщений (без строки-заголовка).
 * apply=false — только подсчёт, чат не меняется.
 * measure=false — без подсчёта мегабайт (bytesBefore/After остаются нулями): на длинном чате
 * это заметная доля времени, а при самой очистке цифры уже есть из предпросмотра.
 * remember — пустой объект, куда сложить очищенные тексты; recall — такой же объект с прошлого прохода
 * с теми же настройками: знакомый текст второй раз не чистится, но и в счётчики блоков не попадает.
 */
export function cleanChat(chat, settings, { apply = false, measure = true, remember = null, recall = null } = {}) {
    const cfg = compileSettings(settings);
    const keepFrom = Math.max(0, chat.length - cfg.keepLast);
    const spacesKeepFrom = Math.max(0, chat.length - cfg.spacesKeepLast);
    const lastIndex = chat.length - 1;
    // Каким ответам ещё нужны лёгкие копии: [номер, с копией, без неё].
    const bare = [];
    // У блоков и у пробелов своя граница нетронутых сообщений, поэтому три набора работ:
    // и то и другое, только блоки и только пробелы.
    const blockWork = cfg.rules.length > 0 || cfg.stripHtml;
    // Один и тот же текст в разных наборах чистится по-разному, поэтому и память у каждого своя.
    const withMemory = (name, work) => ({
        ...work,
        remember: remember ? (remember[name] ??= new Map()) : null,
        recall: recall?.[name] ?? null,
    });
    const both = withMemory('both', cfg);
    const blocksOnly = withMemory('blocks', { ...cfg, collapseSpaces: false });
    const spacesOnly = withMemory('spaces', { ...cfg, rules: [], stripHtml: false });
    const pickWork = i => {
        const blocks = blockWork && i < keepFrom;
        const spaces = cfg.collapseSpaces && i < spacesKeepFrom;
        if (blocks && spaces) return both;
        if (blocks) return blocksOnly;
        if (spaces) return spacesOnly;
        return null;
    };
    const stats = {
        ...newStats(),
        messages: chat.length,
        keepFrom,
        spacesKeepFrom,
        touched: 0,
        changed: [],
        swipes: 0,
        swipeFixes: 0,
        swipeSkipped: 0,
        swipeCopies: 0,
        bytesBefore: 0,
        bytesAfter: 0,
        // На сколько чат потяжелеет, если его пролистать: столько SillyTavern допишет ответам совсем без копий.
        bytesReturn: 0,
        conflicts: cfg.conflicts,
    };
    for (let i = 0; i < chat.length; i++) {
        const msg = chat[i];
        // Битая строка чата (null, число) — не сообщение: оставляем как есть, а не падаем на всём чате.
        if (!msg || typeof msg !== 'object') continue;
        let next = msg;
        if (cfg.cleanSwipes && i < lastIndex) next = pruneSwipes(next, stats);
        const work = pickWork(i);
        if (work) next = cleanMessageText(next, work, stats);
        // После чистки текста: копия в swipes должна совпасть с уже очищенным mes.
        if (cfg.dropSwipeCopies && i < keepFrom && i < lastIndex) next = dropSwipeCopies(next, stats);
        if (measure) {
            const before = utf8Length(JSON.stringify(msg));
            stats.bytesBefore += before;
            stats.bytesAfter += next === msg ? before : utf8Length(JSON.stringify(next));
        }
        if (next !== msg) {
            stats.touched++;
            stats.changed.push(i);
            if (apply) chat[i] = next;
        }
        if (cfg.dropSwipeCopies && i < keepFrom && i < lastIndex) {
            const light = withLightCopy(next);
            if (light) bare.push([i, light, next]);
        }
    }
    // Лёгкие копии ставим, только если освободилось больше, чем они займут: чат от очистки тяжелее не становится.
    // Решает проход с подсчётом мегабайт, а очистка без подсчёта берёт его решение из recall.
    let lightCopies = Boolean(recall?.lightCopies);
    if (measure) {
        const added = bare.reduce((sum, [, light, was]) => sum + utf8Length(JSON.stringify(light)) - utf8Length(JSON.stringify(was)), 0);
        lightCopies = bare.length > 0 && added < stats.bytesBefore - stats.bytesAfter;
        if (lightCopies) stats.bytesAfter += added;
        else stats.bytesReturn = added + bare.reduce((sum, [, , was]) => sum + (isEmpty(was.extra) ? 0 : utf8Length(JSON.stringify(was.extra))), 0);
    }
    if (remember) remember.lightCopies = lightCopies;
    if (apply && lightCopies) for (const [i, light] of bare) chat[i] = light;
    return stats;
}
