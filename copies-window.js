// Окно «Копии чатов»: показывает копии выбранного персонажа и удаляет отмеченные.
import { fileSafe } from './cleaner.js';
import { findCopies, originalsOf, planAuto, planCopies } from './copies.js';

const GROUPS = {
    copy: {
        title: 'Копии в списке чатов',
        hint: 'Их делают Chat Cleaner и SP Imagen перед очисткой. Последняя копия каждого чата остаётся без галочки.',
    },
    auto: {
        title: 'Автокопии Таверны',
        hint: 'Таверна делает их сама, когда сохраняет чат. В списке чатов их не видно. Две последние и самая длинная остаются без галочки. Если недавно удалили чат и хотите его вернуть, автокопии пока не трогайте.',
    },
    maybe: {
        title: 'Похожи на копии',
        hint: 'В имени есть «backup» или «копия», но сделали их не Chat Cleaner и не SP Imagen. Решайте сами: по умолчанию ничего не отмечено.',
    },
};

const REASONS = {
    main: ['fa-lock', 'cc-tone-ok', 'Это основной чат, он не удаляется'],
    latest: ['fa-shield-halved', 'cc-tone-ok', 'Одна из последних, оставляю'],
    longest: ['fa-shield-halved', 'cc-tone-ok', 'В ней больше всего сообщений, оставляю'],
    played: ['fa-triangle-exclamation', 'cc-tone-warn', 'Отличается от чата: возможно, в ней играли дальше'],
    orphan: ['fa-triangle-exclamation', 'cc-tone-warn', 'Исходного чата уже нет, это может быть единственная копия'],
    unread: ['fa-triangle-exclamation', 'cc-tone-warn', 'Исходный чат не удалось прочитать'],
    shared: ['fa-triangle-exclamation', 'cc-tone-warn', 'Возможно, это копия другого персонажа с похожим именем'],
};

const nameOf = file => String(file).replace(/\.jsonl$/i, '');

const weight = bytes => {
    if (!bytes) return '0 КБ';
    if (bytes < 1048576) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
    return bytes < 1073741824 ? `${(bytes / 1048576).toFixed(1)} МБ` : `${(bytes / 1073741824).toFixed(2)} ГБ`;
};
const total = items => items.reduce((sum, item) => sum + item.bytes, 0);

function dateOf(item) {
    const day = { day: 'numeric', month: 'long', year: 'numeric' };
    if (item.kind === 'auto') return new Date(item.time).toLocaleString('ru-RU', { ...day, hour: '2-digit', minute: '2-digit' });
    if (item.kind === 'maybe') return item.name;
    const [y, m, d] = item.day.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('ru-RU', day) + (item.number ? ` (${item.number})` : '');
}

const make = (tag, className = '', text = '') => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
};
const icon = name => {
    const node = make('i', `fa-solid ${name}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
};

/**
 * @param {object} tools из index.js: title, plural, postJson, lock(run) — не даёт чистить чат и копии одновременно
 */
export async function openCopies({ title, plural, postJson, lock }) {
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
    let items = [];
    let working = false;

    const root = make('div', 'cc-report chat-cleaner-settings cc-copies');
    const primaryMix = document.querySelector('#extensions_settings2 .chat-cleaner-settings')?.style.getPropertyValue('--cc-primary-mix');
    if (primaryMix) root.style.setProperty('--cc-primary-mix', primaryMix);
    const shelf = make('div', 'cc-shelf');
    shelf.setAttribute('aria-hidden', 'true');
    const sum = make('p', 'cc-copies-sum');
    sum.setAttribute('role', 'status');
    const list = make('div', 'cc-copies-list');
    const bar = make('div', 'cc-copies-bar');
    const none = button('fa-xmark', 'Снять все', () => pick(() => false));
    const reset = button('fa-rotate-left', 'Как было', () => pick(item => item.advised));
    const remove = button('fa-trash-can', 'Удалить', () => void removePicked());
    remove.classList.add('cc-btn-danger');
    bar.append(none, reset, remove);
    root.append(make('h3', '', `Копии чатов: ${character.name}`), shelf, sum, list, bar);

    function button(iconName, text, onClick) {
        const node = make('button', 'menu_button cc-btn');
        node.type = 'button';
        node.append(icon(iconName), make('span', '', text));
        node.addEventListener('click', onClick);
        return node;
    }

    function pick(rule) {
        for (const item of items) item.picked = !item.locked && Boolean(rule(item));
        sync();
    }

    /** Строка копии: галочка, дата, пояснение, вес и последнее сообщение по кнопке. */
    function renderRow(item, index) {
        const row = make('div', 'cc-copy');
        const label = make('label', 'cc-copy-main');
        const box = make('input');
        box.type = 'checkbox';
        box.disabled = item.locked;
        box.addEventListener('change', () => { item.picked = box.checked; sync(); });
        const words = make('span', 'cc-copy-words');
        words.append(make('span', 'cc-copy-date', dateOf(item)));
        const messages = `${item.messages} ${plural(item.messages, 'сообщение', 'сообщения', 'сообщений')}`;
        words.append(make('small', '', item.kind === 'copy' ? `${messages}, чат «${item.base}»` : messages));
        const reason = REASONS[item.reason];
        if (reason) {
            const why = make('small', `cc-copy-why ${reason[1]}`);
            why.append(icon(reason[0]), make('span', '', reason[2]));
            words.append(why);
        }
        label.append(box, words, make('span', 'cc-weight', weight(item.bytes)));

        const more = make('button', 'menu_button cc-btn cc-btn-icon cc-copy-more');
        more.type = 'button';
        more.title = 'Последнее сообщение';
        more.setAttribute('aria-label', 'Показать последнее сообщение');
        more.setAttribute('aria-expanded', 'false');
        more.append(icon('fa-comment-dots'));
        const preview = make('p', 'cc-copy-preview', item.preview || 'Сообщений нет.');
        preview.hidden = true;
        preview.id = `chat_cleaner_copy_${index}`;
        more.setAttribute('aria-controls', preview.id);
        more.addEventListener('click', () => {
            preview.hidden = !preview.hidden;
            more.setAttribute('aria-expanded', String(!preview.hidden));
        });
        row.append(label, more, preview);
        Object.assign(item, { row, box });
        return row;
    }

    /** Полка: каждая копия — корешок высотой по весу, от старых к новым. */
    function renderShelf() {
        const heaviest = Math.max(1, ...items.map(item => item.bytes));
        const spines = [];
        for (const kind of Object.keys(GROUPS)) {
            for (const item of items.filter(item => item.kind === kind).reverse()) {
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
        item.row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        item.box.focus({ preventScroll: true });
        item.row.classList.remove('is-found');
        void item.row.offsetWidth;
        item.row.classList.add('is-found');
    }

    function sync() {
        const picked = items.filter(item => item.picked);
        for (const item of items) {
            item.box.checked = item.picked;
            item.row.classList.toggle('is-picked', item.picked);
            item.spine.classList.toggle('is-picked', item.picked);
            item.spine.classList.toggle('is-locked', item.locked);
        }
        const free = total(picked);
        sum.replaceChildren(make('b', picked.length ? 'cc-key is-picked' : '', picked.length ? `Освободится ${weight(free)}` : 'Ничего не отмечено'),
            make('span', 'cc-key', `Останется ${count(items.length - picked.length)}, ${weight(total(items) - free)}`));
        remove.querySelector('span').textContent = picked.length ? `Удалить ${count(picked.length)}` : 'Удалить';
        for (const node of [none, reset]) node.disabled = working;
        remove.disabled = working || !picked.length;
        list.inert = working;
    }

    function render() {
        const sections = [];
        let index = 0;
        for (const [kind, { title: heading, hint }] of Object.entries(GROUPS)) {
            const own = items.filter(item => item.kind === kind);
            if (!own.length) continue;
            const section = make('section', 'cc-copies-group');
            const head = make('div', 'cc-copies-head');
            head.append(make('h4', 'cc-h', heading), make('span', 'cc-weight', `${own.length}, ${weight(total(own))}`));
            section.append(head, make('small', 'cc-hint', hint), ...own.map(item => renderRow(item, index++)));
            sections.push(section);
        }
        shelf.hidden = bar.hidden = !items.length;
        if (!items.length) {
            sum.replaceChildren(make('span', '', 'Копий у этого персонажа нет.'));
            list.replaceChildren();
            return;
        }
        list.replaceChildren(...sections);
        renderShelf();
        sync();
    }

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

    /** Даты и число сообщений исходного чата: по ним видно, не играли ли в копии дальше. */
    async function readOriginal(name) {
        try {
            const rows = await read('/api/chats/get', { ch_name: character.name, file_name: name, avatar_url: avatar });
            if (!Array.isArray(rows) || !rows.length) return null;
            return { dates: new Set(rows.slice(1).map(message => message?.send_date)), count: rows.length - 1 };
        } catch (error) {
            console.warn('[ChatCleaner] original chat was not read', error);
            return null;
        }
    }

    async function load() {
        shelf.hidden = bar.hidden = true;
        say('Ищу копии в списке чатов…');
        const listed = await read('/api/characters/chats', { avatar_url: avatar });
        const chats = Array.isArray(listed) ? listed : [];
        const copies = findCopies(chats);
        const names = [...new Set(copies.filter(item => item.kind === 'copy').flatMap(item => originalsOf(item, chats)))];
        const originals = new Map();
        for (const name of names) {
            say(`Сверяю копии с чатом «${name}»…`);
            originals.set(name, await readOriginal(name));
        }
        planCopies(copies, chats, await currentChats(), originals);
        copies.sort((a, b) => (b.day ?? '').localeCompare(a.day ?? '') || (b.number ?? 0) - (a.number ?? 0));

        say('Читаю автокопии Таверны. Если их много, это займёт до минуты…');
        let auto = [];
        try {
            const cards = ctx.characters.map(other => other?.avatar).filter(other => other && other !== avatar);
            const card = file => String(file).replace('.png', '');
            auto = planAuto(await read('/api/backups/chat/get', {}), card(avatar), cards.map(card));
        } catch (error) {
            console.error('[ChatCleaner] tavern backups were not read', error);
            toastr.warning('Автокопии Таверны прочитать не удалось, показываю остальные.', title);
        }
        items = [...copies, ...auto];
        for (const item of items) item.advised = item.picked;
        render();
    }

    // ---------- Удаление ----------

    async function removePicked() {
        const picked = items.filter(item => item.picked);
        if (working || !picked.length) return;
        const risky = picked.filter(item => ['played', 'orphan', 'unread', 'shared'].includes(item.reason) || item.kind === 'maybe').length;
        const ask = make('div', 'cc-report cc-ask');
        ask.append(make('h3', '', `Удалить ${count(picked.length)}, ${weight(total(picked))}?`));
        const note = (tone, iconName, text) => {
            const node = make('p', `cc-note ${tone}`);
            node.append(icon(iconName), make('span', '', text));
            return node;
        };
        ask.append(note('cc-tone-danger', 'fa-triangle-exclamation', 'Корзины у Таверны нет: удалённые копии вернуть не получится.'));
        if (risky) ask.append(note('cc-tone-warn', 'fa-circle-info', `Среди них ${count(risky)}, где может быть своя история. Проверьте, точно ли они не нужны.`));
        const answer = await ctx.callGenericPopup(ask, ctx.POPUP_TYPE.CONFIRM, '', { okButton: 'Удалить', cancelButton: 'Отмена' });
        if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return;
        if (!await lock(() => removeFiles(picked))) toastr.warning('Сейчас идёт очистка чата. Дождитесь её конца.', title);
    }

    async function removeFiles(picked) {
        working = true;
        sync();
        const gone = new Set();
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
                        const main = (await currentChats()).map(name => fileSafe(name).normalize().toLowerCase());
                        if (main.includes(item.name.normalize().toLowerCase())) {
                            Object.assign(item, { locked: true, picked: false, advised: false, reason: 'main' });
                            continue;
                        }
                        const response = await postJson(ctx, '/api/chats/delete', { chatfile: item.file, avatar_url: avatar });
                        if (!response.ok) throw new Error(String(response.status));
                        // Так же сообщает об удалении сама Таверна: расширения убирают свои записи об этом чате.
                        const { eventSource, eventTypes } = ctx;
                        if (eventTypes?.CHAT_DELETED) await eventSource.emit(eventTypes.CHAT_DELETED, nameOf(item.file));
                    }
                    gone.add(item);
                } catch (error) {
                    console.error('[ChatCleaner] copy was not deleted', error);
                    failed.push(item);
                }
            }
        } finally {
            working = false;
        }
        if (gone.size) toastr.success(`Удалено: ${count(gone.size)}. Освободилось ${weight(total([...gone]))}.`, title);
        if (failed.length) toastr.error(`Не удалилось: ${count(failed.length)}. Галочка осталась, можно попробовать ещё раз.`, title, { timeOut: 10000 });
        await leaveShelf(gone);
        items = items.filter(item => !gone.has(item));
        render();
    }

    /** Удалённые корешки уходят с полки, и только потом список перерисовывается. */
    async function leaveShelf(gone) {
        if (!gone.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        for (const item of gone) item.spine.classList.add('is-gone');
        await new Promise(resolve => setTimeout(resolve, 260));
    }

    const popup = ctx.callGenericPopup(root, ctx.POPUP_TYPE.TEXT, '', { okButton: 'Закрыть', allowVerticalScrolling: true });
    load().catch(error => {
        console.error('[ChatCleaner] copies were not listed', error);
        say('Не получилось прочитать список копий. Закройте окно и попробуйте ещё раз.');
    });
    await popup;
}
