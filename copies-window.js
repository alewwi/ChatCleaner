// Окно «Копии чатов»: показывает копии выбранного персонажа и удаляет отмеченные.
import { fileSafe } from './cleaner.js';
import { chatLabel, compareBy, coverOf, decide, findAuto, lostOf, makeFolders, onlyHere, sortChats } from './copies.js';
import { askRemoval } from './copies-ask.js';
import { button, dateOf, icon, make, titleOf, total, weight } from './copies-parts.js';
import { openMemory, openReader, sameFile } from './copies-reader.js';

const SHOW = { all: ['Все', 'fa-layer-group'], copy: ['Копии', 'fa-copy'], auto: ['Бэкапы Таверны', 'fa-clock-rotate-left'] };
const ORDER = { new: ['Новее'], old: ['Старше'], heavy: ['Тяжелее'], light: ['Легче'] };
const HINTS = {
    auto: 'Таверна делает их сама, когда сохраняет чат. В списке чатов их не видно. Две последние и самая длинная остаются без галочки. Если недавно удалили чат и хотите его вернуть, бэкапы пока не трогайте.',
    maybe: 'В имени есть «backup» или «копия», но сделали их не Chat Cleaner и не SP Imagen. Решайте сами: по умолчанию ничего не отмечено.',
};
const VIEW_KEY = 'ChatCleaner.copiesView';
/** Дольше этого списку не верим: перед удалением он читается заново. */
const FRESH_MS = 60 * 1000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Вид окна запоминается в этом браузере. */
function readView() {
    let saved = {};
    try {
        saved = JSON.parse(localStorage.getItem(VIEW_KEY)) ?? {};
    } catch { /* хранилище закрыто или испорчено: берём обычный вид */ }
    return { show: Object.hasOwn(SHOW, saved.show) ? saved.show : 'all', order: Object.hasOwn(ORDER, saved.order) ? saved.order : 'new' };
}
function saveView(view) {
    try {
        localStorage.setItem(VIEW_KEY, JSON.stringify(view));
    } catch { /* без памяти окно тоже работает */ }
}

/**
 * @param {object} tools из index.js: title, plural, postJson, settings — правила очистки,
 *   lock(run) — не даёт чистить чат и копии одновременно
 */
export async function openCopies({ title, plural, postJson, lock, settings }) {
    const ctx = SillyTavern.getContext();
    if (ctx.groupId) {
        toastr.warning('Откройте чат с одним персонажем: копии групповых чатов здесь пока не ищутся.', title);
        return;
    }
    const character = ctx.characters?.[ctx.characterId];
    if (!character?.avatar) {
        toastr.warning('Сначала выберите персонажа.', title);
        return;
    }
    const avatar = character.avatar;
    const count = n => `${n} ${plural(n, 'копия', 'копии', 'копий')}`;
    const countToDelete = n => `${n} ${plural(n, 'копию', 'копии', 'копий')}`;
    const countMessages = n => `${n} ${plural(n, 'сообщение', 'сообщения', 'сообщений')}`;

    // Только то, от чего зависит сверка: в поток чтения уходит простая копия.
    const rules = JSON.parse(JSON.stringify({ rules: settings.rules, protectedBlocks: settings.protectedBlocks, keepPhrases: settings.keepPhrases }));
    const memory = openMemory(avatar, rules);
    const reader = openReader();
    const view = readView();
    const state = { folders: [], chats: [], auto: [], maybe: [], current: [], known: new Map(), failed: new Set() };
    const opened = new Set();
    let closed = false;
    let working = false;
    let asking = false;     // на экране вопрос об удалении: галочки под ним меняться не должны
    let pumping = false;
    let finishing = false;  // «Удалить» нажали во время сверки: вопрос откроется, когда она закончится
    let listed = false;     // список чатов свежий, а не с прошлого раза
    let autoListed = false; // то же про бэкапы Таверны
    let left = 0;
    let unsettled = false;  // до вопроса об удалении надо ещё что-то дочитать
    let listedAt = 0;
    const gone = new Set(); // id удалённых: в списке, который собирался до удаления, они ещё есть
    const sure = new Set(); // id файлов, прочитанных или сверенных только что, а не взятых из памяти
    const keep = { chats: [], auto: [] }; // что запомнить до следующего раза
    let trouble = '';       // список не прочитался: вместо подсчётов показываем это

    const allItems = () => [...state.folders.flatMap(folder => folder.items), ...state.maybe, ...state.auto];
    const isShown = item => view.show === 'all' || (view.show === 'auto') === (item.kind === 'auto');
    const shown = () => allItems().filter(isShown);

    // ---------- Каркас ----------

    const root = make('div', 'cc-report chat-cleaner-settings cc-copies');
    const primaryMix = document.querySelector('#extensions_settings2 .chat-cleaner-settings')?.style.getPropertyValue('--cc-primary-mix');
    if (primaryMix) root.style.setProperty('--cc-primary-mix', primaryMix);
    const shelf = make('div', 'cc-shelf');
    shelf.setAttribute('aria-hidden', 'true');
    const sum = make('p', 'cc-copies-sum');
    sum.setAttribute('role', 'status');
    const progress = make('p', 'cc-copies-progress');
    const controls = make('div', 'cc-copies-view');
    controls.append(
        segment('Показать', 'show', SHOW),
        segment('Порядок', 'order', ORDER),
    );
    const list = make('div', 'cc-copies-list');
    const bar = make('div', 'cc-copies-bar');
    const none = button('fa-xmark', 'Снять все', () => pick(() => false));
    const safe = button('fa-check-double', 'Все безопасные', () => pick(null));
    safe.title = 'Отметить все безопасные копии и снять остальные галочки';
    const remove = button('fa-trash-can', 'Удалить', () => void removePicked());
    remove.classList.add('cc-btn-danger');
    const hidden = make('small', 'cc-copies-hidden');
    bar.append(none, safe, remove, hidden);
    // Копии, за которые расширение не ручается: сколько их и кнопка, которая ведёт по ним по очереди.
    const doubt = make('div', 'cc-note cc-tone-warn cc-copies-doubt');
    const doubtWords = make('span');
    let doubtAt = 0;
    doubt.append(icon('fa-triangle-exclamation'), doubtWords, button('fa-arrow-down', 'Показать', () => {
        const items = doubtful();
        if (items.length) reveal(items[doubtAt++ % items.length]);
    }));
    root.append(make('h3', '', `Копии чатов: ${character.name}`), shelf, sum, progress, doubt, controls, list, bar);

    /** Переключатель из нескольких вариантов, как в настройках бэкапа. */
    function segment(caption, key, options) {
        const wrap = make('div', 'cc-copies-choice');
        const label = make('span', 'cc-label', caption);
        label.id = `chat_cleaner_copies_${key}`;
        const group = make('div', 'cc-seg cc-seg-sm');
        group.setAttribute('role', 'radiogroup');
        group.setAttribute('aria-labelledby', label.id);
        for (const [value, [text, iconName]] of Object.entries(options)) {
            const option = make('label', 'cc-seg-opt');
            const input = make('input');
            Object.assign(input, { type: 'radio', name: label.id, value, checked: view[key] === value });
            input.addEventListener('change', () => {
                view[key] = value;
                saveView(view);
                render();
                void pump();
            });
            const words = make('span', '', text);
            if (iconName) words.prepend(icon(iconName));
            option.append(input, words);
            group.append(option);
        }
        wrap.append(label, group);
        return wrap;
    }

    // ---------- Галочки ----------

    /** Галочка игрока главнее подсказки: дальнейшая сверка её не меняет. */
    function setPicked(item, picked) {
        item.touched = true;
        item.picked = picked && !item.locked;
    }

    /** Возвращает подсказке право решать. */
    const setSafe = item => Object.assign(item, { touched: false, picked: false });

    /** После любой галочки: на отмеченную копию больше нельзя опираться, поэтому подсказки соседних меняются. */
    function replan() {
        plan();
        sync();
        void pump();
    }

    /** Меняет только то, что на экране. Без правила отмечает все безопасные и только их. */
    function pick(rule) {
        for (const item of shown()) {
            if (rule) setPicked(item, rule(item));
            else setSafe(item);
        }
        replan();
    }

    /** На экране сверху вниз: копии, про которые игроку лучше решить самому. */
    function doubtful() {
        return shown().filter(item => item.row && isDoubtful(item)).sort((a, b) => (a.row.compareDocumentPosition(b.row) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    }
    const isDoubtful = item => !item.locked && item.reason !== 'waiting' && (item.kind === 'maybe' || whyOf(item)[1] === 'cc-tone-warn');

    // ---------- Слова ----------

    const labelOf = chat => {
        const { label, time, note } = chatLabel(chat.name, character.name);
        return [label, time, note].filter(Boolean).join(', ');
    };

    /** Где лежит та же история: «в самом чате», «в чате от 13 декабря», «в копии от 6 декабря». */
    function placeOf(item, other = item.by) {
        if (other.kind === 'chat') {
            // В списке без папок этот чат и так назван в веточке под строкой.
            const named = folderOf(item)?.chats.includes(other) || (item.branch && !folderOf(item) && item.by === other);
            return named ? 'в самом чате' : `в чате ${labelOf(other)}`;
        }
        return `${other.kind === 'auto' ? 'в бэкапе' : 'в копии'} ${dateOf(other)}`;
    }
    /** Чем копия отличается от файла, где лежит та же история. Пустая строка — ничем важным. */
    function differenceOf({ found, bytes, by }) {
        const parts = [];
        if (found.tail) parts.push('другой последний ответ');
        if (found.edited) parts.push(`мелкие правки в ${found.edited} ${plural(found.edited, 'сообщении', 'сообщениях', 'сообщениях')}`);
        if (found.swipes) parts.push('там меньше свайпов');
        if (parts.length) return `, но ${parts.join(', ')}`;
        if (!found.same) return '';
        if (found.cleaned) return ', отличается только тем, что убирает очистка';
        return weight(bytes) === weight(by.bytes) ? '' : ', отличается только вес';
    }
    const folderOf = item => state.folders.find(folder => folder.items.includes(item));

    /** Пояснение под строкой: значок, тон и слова. */
    function whyOf(item) {
        switch (item.reason) {
            case 'main': return ['fa-lock', 'cc-tone-ok', 'Это основной или открытый чат, он не удаляется'];
            case 'spare': return ['fa-shield-halved', 'cc-tone-ok', folderOf(item)?.items.length === 1 ? 'Единственная копия этого чата, оставляю'
                : folderOf(item)?.items.some(other => other.messages > item.messages && other.picked) ? 'Самая полная из остальных, оставляю' : 'Самая полная копия, оставляю'];
            case 'latest': return ['fa-shield-halved', 'cc-tone-ok', 'Один из двух последних, оставляю'];
            case 'longest': return ['fa-shield-halved', 'cc-tone-ok', 'В нём больше всего сообщений, оставляю'];
            case 'covered': {
                if (item.kind === 'maybe') return ['fa-triangle-exclamation', 'cc-tone-warn', `Посмотрите сами: всё это есть ${placeOf(item)}, но кто сделал этот файл, неизвестно`];
                return ['fa-check', 'cc-tone-ok', `${item.found.same ? `Те же ${countMessages(item.messages)} есть` : 'Всё это есть'} ${placeOf(item)}${differenceOf(item)}`];
            }
            case 'own': {
                if (item.near && !allItems().some(other => other.by === item)) {
                    return ['fa-triangle-exclamation', 'cc-tone-warn', `Посмотрите сами: в ${item.near.changed} ${plural(item.near.changed, 'сообщении', 'сообщениях', 'сообщениях')} другой текст, чем ${placeOf(item, item.near.file)}`];
                }
                if ((!item.own || item.own === item.messages) && allItems().some(other => other.by === item)) return ['fa-shield-halved', 'cc-tone-ok', 'Здесь эта история полнее всего, оставляю'];
                if (!item.own) return ['fa-triangle-exclamation', 'cc-tone-warn', 'Посмотрите сами: целиком такой истории больше нигде нет'];
                if (item.own === item.messages) return ['fa-triangle-exclamation', 'cc-tone-warn', 'Посмотрите сами: такой истории больше нигде нет'];
                return ['fa-triangle-exclamation', 'cc-tone-warn', `Посмотрите сами: здесь ${countMessages(item.own)}, ${plural(item.own, 'которого', 'которых', 'которых')} больше нигде нет`];
            }
            case 'unread': return ['fa-triangle-exclamation', 'cc-tone-warn', 'Посмотрите сами: файл не прочитался, сверить не получилось'];
            case 'shared': return ['fa-triangle-exclamation', 'cc-tone-warn', 'Посмотрите сами: возможно, это копия другого персонажа с похожим именем'];
            default: return ['fa-hourglass-half', '', 'Ещё не сверена'];
        }
    }

    /** Веточка к чату под строкой, когда список идёт без папок. */
    function branchOf(item) {
        const folder = folderOf(item);
        if (folder) {
            return folder.chats.length ? ['fa-lock', `Чат ${labelOf(folder.chats[0])}, на месте`] : ['fa-link-slash', `Чата ${labelOf(folder)} уже нет`];
        }
        if (item.by?.kind === 'chat') return ['fa-lock', `Чат ${labelOf(item.by)}, на месте`];
        if (item.reason === 'waiting' || !listed) return ['fa-hourglass-half', 'Ищу её чат'];
        return ['fa-link-slash', 'Чат не определён'];
    }

    // ---------- Строки ----------

    /** Строка копии: галочка, дата, пояснение, вес и последнее сообщение по кнопке. */
    function renderRow(item, index, withBranch) {
        const row = make('div', 'cc-copy');
        const label = make('label', 'cc-copy-main');
        const box = make('input');
        box.type = 'checkbox';
        box.disabled = item.locked;
        box.addEventListener('change', () => { setPicked(item, box.checked); replan(); });
        const words = make('span', 'cc-copy-words');
        words.append(make('span', 'cc-copy-date', titleOf(item)));
        const about = make('small');
        const why = make('small', 'cc-copy-why');
        words.append(about, why);
        label.append(box, words, make('span', 'cc-weight', item.pending ? '…' : weight(item.bytes)));

        const more = make('button', 'menu_button cc-btn cc-btn-icon cc-copy-more');
        more.type = 'button';
        more.title = 'Последнее сообщение';
        more.setAttribute('aria-label', 'Показать последнее сообщение');
        more.setAttribute('aria-expanded', 'false');
        more.append(icon('fa-comment-dots'));
        const preview = make('p', 'cc-copy-preview');
        preview.hidden = true;
        preview.id = `chat_cleaner_copy_${index}`;
        more.setAttribute('aria-controls', preview.id);
        more.addEventListener('click', () => {
            preview.textContent = item.preview || (listed && autoListed ? 'Сообщений нет.' : 'Ещё читаю…');
            preview.hidden = !preview.hidden;
            more.setAttribute('aria-expanded', String(!preview.hidden));
        });
        row.append(label, more, preview);
        const branch = withBranch ? make('small', 'cc-copy-branch') : null;
        if (branch) row.append(branch);
        Object.assign(item, { row, box, about, why, branch });
        return row;
    }

    /** Обновляет слова в строке на месте: пока идёт сверка, список не прыгает. */
    function describeRow(item) {
        const [iconName, tone, text] = whyOf(item);
        item.why.className = `cc-copy-why ${tone}`;
        item.why.replaceChildren(icon(iconName), make('span', '', text));
        const mark = state.known.get(item.id)?.mark;
        item.about.textContent = item.pending ? 'Узнаю вес и число сообщений…'
            : countMessages(item.messages) + (mark?.by === 'Chat Cleaner' ? ', сделал Chat Cleaner' : '');
        if (item.branch) {
            const [branchIcon, words] = branchOf(item);
            item.branch.replaceChildren(icon(branchIcon), make('span', '', words));
        }
    }

    /** Папка: сверху чат, под ним его копии. */
    function renderFolder({ key, name, chats, items, kind }, nextIndex) {
        const folder = make('section', 'cc-folder');
        const head = make('div', 'cc-folder-head');
        const box = make('input');
        box.type = 'checkbox';
        const chatWords = kind ? null : chatLabel(name, character.name);
        const words = kind === 'auto' ? 'Бэкапы Таверны' : kind === 'maybe' ? 'Похожи на копии' : `Чат ${chatWords.label}`;
        box.setAttribute('aria-label', `Отметить безопасные копии: ${words}`);
        box.addEventListener('change', () => {
            for (const item of items) {
                if (box.checked) setSafe(item);
                else setPicked(item, false);
            }
            replan();
        });
        const toggle = make('button', 'cc-folder-toggle');
        toggle.type = 'button';
        const text = make('span', 'cc-folder-words');
        text.append(make('span', 'cc-folder-name', words));
        const note = make('small');
        text.append(note);
        const pending = items.some(item => item.pending);
        toggle.append(icon('fa-folder'), text, make('span', 'cc-weight', pending ? '…' : weight(total(items))), icon('fa-chevron-down'));
        const body = make('div', 'cc-folder-body');
        body.id = `chat_cleaner_folder_${nextIndex()}`;
        toggle.setAttribute('aria-controls', body.id);
        const setOpen = open => {
            if (open) opened.add(key);
            else opened.delete(key);
            folder.classList.toggle('is-open', open);
            toggle.setAttribute('aria-expanded', String(open));
            body.hidden = !open;
        };
        toggle.addEventListener('click', () => setOpen(!opened.has(key)));
        head.append(box, toggle);
        if (kind) {
            body.append(make('small', 'cc-hint', HINTS[kind]));
        } else {
            const chat = make('p', 'cc-folder-chat');
            const [first] = chats;
            const size = first && !first.pending ? `, ${countMessages(first.messages)}, ${weight(first.bytes)}` : '';
            chat.append(icon(first ? 'fa-lock' : 'fa-link-slash'), make('span', '', first ? `Сам чат${size}. Он не удаляется` : 'Самого чата уже нет, остались только копии'));
            body.append(chat);
        }
        body.append(...items.map(item => renderRow(item, nextIndex(), false)));
        folder.append(head, body);
        const refresh = () => {
            const advised = items.filter(item => item.advised);
            const picked = items.filter(item => item.picked).length;
            // Галочка папки берёт только безопасные. Нечего брать и снимать — она не нажимается.
            box.disabled = !advised.length && !picked;
            box.title = box.disabled ? 'Безопасных копий здесь нет' : 'Отметить безопасные';
            box.checked = picked > 0 && advised.every(item => item.picked);
            box.indeterminate = picked > 0 && !box.checked;
            note.textContent = [chatWords?.time, chatWords?.note, count(items.length).replace(' ', '\u00a0'), picked ? `отмечено\u00a0${picked}` : ''].filter(Boolean).join(', ');
        };
        setOpen(opened.has(key));
        return { node: folder, refresh, items, setOpen };
    }

    let parts = [];

    function render() {
        const items = shown();
        for (const item of allItems()) Object.assign(item, { row: null, box: null, spine: null, branch: null });
        const empty = !items.length;
        shelf.hidden = bar.hidden = empty;
        controls.hidden = !allItems().length;
        let index = 0;
        const nextIndex = () => index++;
        const byOrder = compareBy(view.order);
        parts = [];
        if (empty) {
            list.replaceChildren();
            sync();
            return;
        }
        if (view.order === 'heavy' || view.order === 'light') {
            // По весу папки только мешали бы: самые тяжёлые копии разошлись бы по разным.
            list.replaceChildren(...items.sort(byOrder).map(item => renderRow(item, nextIndex(), true)));
        } else {
            const folders = state.folders.filter(folder => folder.items.some(isShown)).map(folder => ({ ...folder, items: [...folder.items].sort(byOrder) }))
                .sort((a, b) => b.current - a.current || byOrder(a.items[0], b.items[0]));
            for (const kind of ['maybe', 'auto']) {
                const own = state[kind].filter(isShown);
                if (own.length) folders.push({ key: `#${kind}`, kind, chats: [], items: own.sort(byOrder) });
            }
            if (folders.length === 1) opened.add(folders[0].key);
            parts = folders.map(folder => renderFolder(folder, nextIndex));
            list.replaceChildren(...parts.map(part => part.node));
        }
        renderShelf(items);
        sync();
    }

    /** Полка: каждая копия — корешок высотой по весу, от старых к новым. */
    function renderShelf(items) {
        const heaviest = Math.max(1, ...items.map(item => item.bytes));
        const spines = [];
        for (const kind of ['copy', 'auto', 'maybe']) {
            for (const item of items.filter(item => item.kind === kind).sort(compareBy('old'))) {
                const spine = make('span', 'cc-spine');
                spine.dataset.kind = kind;
                spine.title = `${dateOf(item)}, ${weight(item.bytes)}`;
                // Корень, а не прямая доля: иначе рядом с копией в 80 МБ лёгкие были бы не видны.
                spine.style.setProperty('--height', `${Math.round(22 + 78 * Math.sqrt(item.bytes / heaviest))}%`);
                spine.addEventListener('click', () => reveal(item));
                item.spine = spine;
                spines.push(spine);
            }
        }
        shelf.replaceChildren(...spines);
    }

    function reveal(item) {
        parts.find(part => part.items.includes(item))?.setOpen(true);
        item.row.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
        item.box.focus({ preventScroll: true });
        item.row.classList.remove('is-found');
        void item.row.offsetWidth;
        item.row.classList.add('is-found');
    }

    /** Приводит экран к текущим галочкам и пояснениям, ничего не перестраивая. */
    function sync() {
        const items = shown();
        const picked = items.filter(item => item.picked);
        for (const item of items) {
            if (!item.row) continue;
            describeRow(item);
            item.box.checked = item.picked;
            item.box.disabled = item.locked;
            item.row.classList.toggle('is-picked', item.picked);
            item.spine.classList.toggle('is-picked', item.picked);
        }
        for (const part of parts) part.refresh();
        if (!working) {
            if (trouble) {
                say(trouble);
            } else if (items.length) {
                const free = total(picked);
                sum.replaceChildren(make('b', picked.length ? 'cc-key is-picked' : '', picked.length ? `Освободится ${weight(free)}` : 'Ничего не отмечено'),
                    make('span', 'cc-key', `Останется ${count(items.length - picked.length)}${items.some(item => item.pending) ? '' : `, ${weight(total(items) - free)}`}`));
            } else if (listed && autoListed) {
                say(allItems().length ? 'Таких копий у этого персонажа нет.' : 'Копий у этого персонажа нет.');
            } else {
                say('Ищу копии…');
            }
        }
        const unseen = allItems().filter(item => item.picked && !isShown(item)).length;
        hidden.textContent = unseen ? `Ещё ${unseen} отмечено ${view.show === 'auto' ? 'в копиях' : 'в бэкапах Таверны'}. Кнопка удалит только то, что показано сейчас.` : '';
        hidden.hidden = !unseen;
        remove.querySelector('span').textContent = picked.length ? `Удалить ${countToDelete(picked.length)}` : 'Удалить';
        none.disabled = working || !picked.length;
        safe.disabled = working || !items.some(item => item.advised) || items.every(item => item.picked === Boolean(item.advised));
        const doubts = left || !listed || !autoListed || trouble ? 0 : doubtful().length;
        doubt.hidden = !doubts || working;
        doubtWords.textContent = `Посмотрите сами на всякий случай: ${count(doubts)}. Расширение не уверено, что они лишние, и само их не отмечает.`;
        // Пока список не свежий, удалять рано: копию могли открыть и играть в ней на другом устройстве.
        remove.disabled = working || finishing || !canRemove(picked);
        list.inert = controls.inert = shelf.inert = working;

        const all = allItems().length;
        let text = '';
        if (!listed) {
            text = allItems().some(item => item.pending) ? 'Читаю чаты. Копии уже видны, их вес появится чуть позже…' : 'Проверяю, не изменилось ли что-то с прошлого раза…';
        }
        else if (left) text = `Сверяю копии: ${all - left} из ${all}. ${finishing ? 'Закончу и спрошу про удаление.' : 'Галочки появляются по ходу.'}`;
        else if (finishing) text = 'Дочитываю файлы и спрошу про удаление.';
        else if (!autoListed) text = 'Ищу бэкапы Таверны…';
        progress.hidden = !text || working || Boolean(trouble);
        progress.replaceChildren(icon('fa-hourglass-half'), make('span', '', text));
    }

    /** Бэкапы с прошлого раза Таверна могла уже заменить новыми, поэтому и для них ждём свежий список. */
    const canRemove = picked => listed && picked.length > 0 && (autoListed || !picked.some(item => item.kind === 'auto'));

    function say(text) {
        sum.replaceChildren(make('span', '', text));
    }

    // ---------- Чтение ----------

    async function read(url, body) {
        const response = await postJson(ctx, url, body);
        if (!response.ok) throw new Error(`${url}: ${response.status}`);
        return response.json();
    }

    /** Имена основного и открытого чата. Основной спрашиваем у сервера: его могли сменить с другого устройства. */
    async function currentChats() {
        const fresh = await read('/api/characters/get', { avatar_url: avatar });
        if (typeof fresh?.chat !== 'string' || !fresh.chat) throw new Error('не узнать основной чат');
        const now = SillyTavern.getContext();
        const here = now.characters.find(other => other?.avatar === avatar);
        return [fresh.chat, here?.chat, now.characters[now.characterId]?.avatar === avatar ? now.getCurrentChatId() : null].filter(Boolean);
    }

    /** Кладёт новый список, сохраняя галочки игрока. */
    async function setFiles({ chats, auto }) {
        const fresh = {};
        if (chats) {
            const sorted = sortChats(chats);
            fresh.chats = sorted.chats;
            fresh.copies = sorted.copies.filter(item => !gone.has(item.id));
        }
        if (auto) {
            const card = file => String(file).replace('.png', '');
            const others = ctx.characters.map(other => other?.avatar).filter(other => other && other !== avatar);
            fresh.auto = findAuto(auto, card(avatar), others.map(card)).filter(item => !gone.has(item.id));
        }
        const files = [...(fresh.chats ?? []), ...(fresh.copies ?? []), ...(fresh.auto ?? [])];
        const recalled = await memory.recall(files);
        // Дальше без пауз: пока вспоминали прочитанное, игрок мог поменять галочки в прежнем списке.
        const before = new Map([...state.chats, ...allItems()].map(item => [item.id, item]));
        for (const item of files) {
            const old = before.get(item.id);
            if (old) Object.assign(item, { touched: old.touched, picked: old.picked });
            // Файл мог измениться с прошлого раза: такие описи не берём, и они прочитаются заново.
            const about = recalled.get(item.id) ?? (old && !old.pending && sameFile(old, item) ? state.known.get(item.id) : null);
            if (!about) sure.delete(item.id);
            if (about) state.known.set(item.id, about);
            else state.known.delete(item.id);
            state.failed.delete(item.id);
        }
        if (chats) {
            const copies = fresh.copies.filter(item => !gone.has(item.id));
            state.chats = fresh.chats;
            state.folders = makeFolders(copies, fresh.chats, state.current);
            state.maybe = copies.filter(item => item.kind === 'maybe');
        }
        if (auto) state.auto = fresh.auto.filter(item => !gone.has(item.id));
        plan();
    }

    /** Пересчитывает подсказки. Возвращает файл, который нужно прочитать следующим. */
    function plan() {
        // Пока известны одни имена, сравнивать нечего: не показываем поспешных выводов.
        if (!listed && [...state.chats, ...allItems()].some(item => item.pending)) {
            for (const item of allItems()) Object.assign(item, { advised: false, picked: item.picked ?? false, reason: item.reason === 'shared' ? 'shared' : 'waiting' });
            left = 0;
            unsettled = false;
            return null;
        }
        const step = decide({ ...state, autoFirst: view.show === 'auto' });
        left = step.left;
        unsettled = step.wait;
        for (const item of allItems()) {
            if (item.locked) item.picked = false;
            else if (!item.touched) item.picked = item.advised;
            item.picked ??= false;
        }
        return step.next;
    }

    const requestOf = item => (item.kind === 'auto'
        ? { url: '/api/backups/chat/download', headers: ctx.getRequestHeaders(), body: { name: item.file }, lines: true, rules }
        // Range здесь просит сервер не сжимать ответ: на сжатие 50 МБ уходит больше времени, чем на саму передачу.
        : { url: '/api/chats/get', headers: { ...ctx.getRequestHeaders(), Range: 'bytes=0-' }, body: { ch_name: character.name, file_name: item.name, avatar_url: avatar }, rules });

    /** Читает по одному файлу, пока есть что сверять. По одному — чтобы телефону хватало памяти. */
    async function pump() {
        if (pumping || !listed) return;
        pumping = true;
        try {
            while (!closed) {
                if (working || asking) {
                    await sleep(200);
                    continue;
                }
                const next = plan();
                sync();
                if (!next) break;
                try {
                    const about = await reader.read(requestOf(next));
                    // Пока файл читался, список мог обновиться: опись годится, только если файл в нём прежний.
                    const now = [...state.chats, ...allItems()].find(item => item.id === next.id);
                    if (!now || !sameFile(now, next)) continue;
                    state.known.set(next.id, about);
                    sure.add(next.id);
                    await memory.remember(next, about);
                } catch (error) {
                    if (closed) return;
                    if (next.kind === 'auto' && error.status === 404) {
                        // Таверна хранит ограниченное число бэкапов и сама стёрла этот, пока окно было открыто.
                        gone.add(next.id);
                        state.auto = state.auto.filter(item => item.id !== next.id);
                        if (!working && !asking) render();
                        continue;
                    }
                    console.warn('[ChatCleaner] copy was not read', error);
                    state.failed.add(next.id);
                }
            }
        } finally {
            pumping = false;
        }
    }

    const light = infos => infos.map(({ file_name, file_size, chat_items, last_mes }) => ({ file_name, file_size, chat_items, last_mes }));
    const autoToKeep = () => state.auto.map(item => ({ file_name: item.file, file_size: item.size, chat_items: item.messages, last_mes: item.lastDate }));

    async function readAuto() {
        const auto = await read('/api/backups/chat/get', {});
        if (closed) return;
        await setFiles({ auto });
        keep.auto = autoToKeep();
    }

    /** Полный список чатов: вес, число сообщений, последняя дата. */
    async function readChats(expected) {
        const asked = Date.now();
        const fresh = await read('/api/characters/chats', { avatar_url: avatar });
        // Имена пришли, а сведения нет — это сбой, а не пустая папка: иначе окно сказало бы «копий нет».
        if (!Array.isArray(fresh) && expected) throw new Error('список чатов не прочитался');
        const chats = Array.isArray(fresh) ? fresh : [];
        keep.chats = light(chats);
        if (closed) return;
        await setFiles({ chats });
        listedAt = asked;
    }

    /**
     * Перед удалением: не изменились ли чаты, пока окно было открыто. Копия отмечена потому, что её история есть
     * в другом файле, а его могли удалить или переименовать с другого устройства.
     */
    async function isFresh() {
        const names = await read('/api/characters/chats', { avatar_url: avatar, simple: true });
        const now = new Set(Array.isArray(names) ? names.map(info => String(info.file_name)) : []);
        const here = [...state.chats, ...allItems()].filter(item => item.kind !== 'auto');
        return Date.now() - listedAt < FRESH_MS && here.every(item => now.has(item.file));
    }

    async function load() {
        sync();
        const [names, current, last] = await Promise.all([
            read('/api/characters/chats', { avatar_url: avatar, simple: true }), currentChats(), memory.lastList(),
        ]);
        if (closed) return;
        state.current = current;
        // Сначала то, что известно сразу: имена и сведения с прошлого раза.
        const old = new Map((last?.chats ?? []).map(info => [info.file_name, info]));
        const quick = Array.isArray(names) ? names.map(({ file_name }) => old.get(file_name) ?? { file_name }) : [];
        await setFiles({ chats: quick, auto: last?.auto ?? [] });
        const openFolder = state.folders.find(folder => folder.current);
        if (openFolder) opened.add(openFolder.key);
        render();

        Object.assign(keep, { chats: last?.chats ?? [], auto: last?.auto ?? [] });
        const chatsRead = readChats(Array.isArray(names)).then(() => {
            if (closed) return;
            listed = true;
            render();
            void pump();
        });
        const autoRead = readAuto().catch(error => {
            console.error('[ChatCleaner] tavern backups were not read', error);
            if (!closed) toastr.warning('Бэкапы Таверны прочитать не удалось, показываю остальные.', title);
            state.auto = [];
        }).finally(() => {
            autoListed = true;
            if (closed) return;
            render();
            void pump();
        });
        await Promise.all([chatsRead, autoRead]);
        await memory.saveList(keep);
        if (closed) return;
        await memory.forget([...state.chats, ...allItems()].map(item => item.id));
    }

    // ---------- Удаление ----------

    /** Что отмечено и почему: по этой строке видно, изменилось ли что-то важное. */
    const wanted = () => shown().filter(item => item.picked).map(item => `${item.id}|${item.messages}|${item.lastDate}|${item.advised}`).sort().join('\n');

    /** Файлы, которые останутся без этих копий. По id: пока открыт вопрос, список мог собраться заново. */
    function stayingWithout(chosen) {
        const ids = new Set([...chosen].map(item => item.id));
        return [...state.chats, ...allItems()].filter(item => !ids.has(item.id));
    }

    /** Сверяет по отпечатку отмеченные копии и файлы, на которые они опираются: описи из памяти могли устареть. */
    async function makeSure() {
        while (!closed) {
            plan();
            const picked = shown().filter(item => item.picked);
            const rest = stayingWithout(picked);
            const files = new Set(picked.flatMap(item => [item, item.by, coverOf(item, rest, state.known, state.failed)?.by].filter(Boolean)));
            // Бэкапы Таверна после записи не меняет.
            const doubts = [...files].filter(item => item.kind !== 'auto' && state.known.has(item.id) && !sure.has(item.id));
            if (!doubts.length) return;
            say(`Сверяю файлы перед удалением: осталось ${doubts.length}…`);
            const [item] = doubts;
            const about = await reader.read({ ...requestOf(item), etag: state.known.get(item.id).etag });
            if (about) {
                state.known.set(item.id, about);
                await memory.remember(item, about);
            }
            sure.add(item.id);
        }
    }

    /** Сверяется с Таверной. false — удалять сейчас нельзя, и игроку уже сказано почему. */
    async function recheck(before) {
        working = true;
        sync();
        say('Проверяю, не изменились ли чаты…');
        try {
            if (!await isFresh()) {
                state.current = await currentChats();
                // Бэкапы перечитываем, только если удаляем их: сами копии на них не опираются.
                const withAuto = shown().some(item => item.picked && item.kind === 'auto');
                await readChats(true);
                if (withAuto) await readAuto();
                sure.clear();
            }
            await makeSure();
        } catch (error) {
            console.error('[ChatCleaner] copies were not checked before deletion', error);
            toastr.error('Не получилось свериться с Таверной, поэтому ничего не удалено. Попробуйте ещё раз.', title);
            return false;
        } finally {
            working = false;
            if (!closed) render();
            void pump();
        }
        if (closed) return false;
        if (wanted() === before) return true;
        toastr.warning('Чаты изменились, пока окно было открыто. Галочки обновились: проверьте их и нажмите «Удалить» ещё раз.', title, { timeOut: 10000 });
        return false;
    }

    async function removePicked() {
        if (working || finishing || !canRemove(shown().filter(item => item.picked))) return;
        // Пока идёт сверка, галочки ещё меняются. Дожидаемся её, чтобы в вопросе было всё как есть.
        finishing = true;
        sync();
        while (pumping && unsettled && !closed) await sleep(100);
        finishing = false;
        if (closed) return;
        sync();
        if (working || !canRemove(shown().filter(item => item.picked))) return;
        const before = wanted();
        if (!await recheck(before)) return;
        const picked = shown().filter(item => item.picked);
        const alone = chosen => onlyHere(chosen, stayingWithout(chosen), state.known, state.failed);
        const lossOf = (item, chosen) => (state.known.has(item.id) ? lostOf(item, stayingWithout([...chosen, item]), state.known) : null);
        asking = true;
        const { yes, chosen, agreed } = await askRemoval({
            ctx,
            plural,
            picked,
            onlyHere: alone,
            lossOf,
            placeOf,
            coverWords: (item, chosen) => {
                const cover = coverOf(item, stayingWithout(chosen), state.known, state.failed);
                return cover ? `${placeOf(item, cover.by)}${differenceOf({ ...cover, bytes: item.bytes })}` : '';
            },
            sizeOf: item => state.known.get(item.id)?.d.length,
            unreadOf: item => (state.failed.has(item.id) ? 'Файл не прочитался, сверить не получилось' : 'Сверка до этой копии ещё не дошла'),
            broken: () => stayingWithout(picked).filter(item => state.failed.has(item.id)).length,
            whereOf: item => `${countMessages(item.messages)}. ${branchOf(item)[1]}`,
            readTexts: (item, texts) => reader.read({ ...requestOf(item), texts: texts.map(({ i, there }) => ({ i, there })) }),
        }).finally(() => { asking = false; });
        if (closed || working) return;
        // Снятое в вопросе остаётся снятым и в списке, даже если нажали «Отмена»: копию решили не трогать.
        const spared = picked.filter(item => !chosen.has(item));
        if (spared.length) {
            for (const item of spared) setPicked(item, false);
            plan();
            sync();
        }
        if (!yes) return void pump();
        const ids = new Set([...chosen].map(item => item.id));
        // Оставленная копия могла поменять подсказки соседних. То, на что игрок уже согласился, остаётся отмеченным.
        const dropped = allItems().filter(item => ids.has(item.id) && !item.picked);
        if (dropped.length) {
            for (const item of dropped) setPicked(item, true);
            plan();
        }
        // Вопрос мог провисеть на экране долго: сверяемся ещё раз.
        if (!await recheck(wanted())) return;
        // Удаляется ровно то, что было в вопросе. Если за это время у какой-то копии пропала замена, спрашиваем заново.
        const going = allItems().filter(item => ids.has(item.id) && !item.locked);
        // Согласие касается только тех сообщений, про которые было сказано: потерь стало больше — это уже другой вопрос.
        const isNew = item => {
            const lost = agreed.get(item.id);
            return !lost || (lossOf(item, going) ?? []).some(({ i }) => !lost.has(i));
        };
        if (alone(going).some(isNew)) {
            toastr.warning('Пока окно было открыто, другие файлы изменились, и пропало бы больше, чем было сказано. Поэтому ничего не удалено. Нажмите «Удалить» ещё раз.', title, { timeOut: 10000 });
            return;
        }
        if (!await lock(() => removeFiles(going))) toastr.warning('Сейчас идёт очистка чата. Дождитесь её конца.', title);
    }

    async function removeFiles(picked) {
        working = true;
        sync();
        const deleted = new Set();
        const failed = [];
        try {
            for (const [index, item] of picked.entries()) {
                say(`Удаляю ${index + 1} из ${picked.length}…`);
                try {
                    if (item.kind === 'auto') {
                        const response = await postJson(ctx, '/api/backups/chat/delete', { name: item.file });
                        // 404: Таверна сама успела убрать старую автокопию.
                        if (!response.ok && response.status !== 404) throw new Error(String(response.status));
                    } else {
                        // Пока окно открыто, копию могли сделать основным чатом: сверяемся перед каждым удалением.
                        const current = await currentChats();
                        if (current.some(name => fileSafe(name).normalize().toLowerCase() === item.name.normalize().toLowerCase())) {
                            state.current = current;
                            Object.assign(item, { locked: true, picked: false });
                            continue;
                        }
                        const response = await postJson(ctx, '/api/chats/delete', { chatfile: item.file, avatar_url: avatar });
                        if (!response.ok) throw new Error(String(response.status));
                        // Так же сообщает об удалении сама Таверна: расширения убирают свои записи об этом чате.
                        const { eventSource, eventTypes } = ctx;
                        if (eventTypes?.CHAT_DELETED) await eventSource.emit(eventTypes.CHAT_DELETED, item.name);
                    }
                    deleted.add(item);
                    gone.add(item.id);
                } catch (error) {
                    console.error('[ChatCleaner] copy was not deleted', error);
                    failed.push(item);
                }
            }
        } finally {
            working = false;
        }
        if (deleted.size) toastr.success(`Удалено: ${count(deleted.size)}. Освободилось ${weight(total([...deleted]))}.`, title);
        if (failed.length) toastr.error(`Не удалилось: ${count(failed.length)}. Галочка осталась, можно попробовать ещё раз.`, title, { timeOut: 10000 });
        await leaveShelf(deleted);
        // По id, а не по самим объектам: пока шло удаление, список мог обновиться.
        const stuck = new Set(failed.map(item => item.id));
        for (const item of allItems()) if (stuck.has(item.id)) setPicked(item, true);
        for (const folder of state.folders) folder.items = folder.items.filter(item => !gone.has(item.id));
        state.folders = state.folders.filter(folder => folder.items.length);
        for (const kind of ['auto', 'maybe']) state[kind] = state[kind].filter(item => !gone.has(item.id));
        for (const id of gone) state.known.delete(id);
        plan();
        render();
        void pump();
        if (autoListed) {
            keep.auto = autoToKeep();
            await memory.saveList(keep);
        }
    }

    /** Удалённые корешки уходят с полки, и только потом список перерисовывается. */
    async function leaveShelf(deleted) {
        if (!deleted.size || calm()) return;
        for (const item of deleted) item.spine?.classList.add('is-gone');
        await sleep(260);
    }

    const popup = ctx.callGenericPopup(root, ctx.POPUP_TYPE.TEXT, '', { okButton: 'Закрыть', allowVerticalScrolling: true });
    load().catch(error => {
        console.error('[ChatCleaner] copies were not listed', error);
        if (closed) return;
        trouble = 'Не получилось прочитать список копий, поэтому удалить их сейчас нельзя. Закройте окно и попробуйте ещё раз.';
        sync();
    });
    await popup;
    closed = true;
    reader.close();
}
