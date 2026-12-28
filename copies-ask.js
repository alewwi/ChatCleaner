// Вопрос перед удалением копий. Копии, чьей истории больше нигде нет, видны прямо здесь:
// каждую можно развернуть и прочитать, снять с неё галочку и удалить остальные, не возвращаясь к списку.
import { dayText, whenOf } from './copies.js';
import { button, icon, make, titleOf, total, weight } from './copies-parts.js';

/** Сообщения раскрываются порциями: в копии их бывают сотни. Кнопка говорит, сколько ещё осталось. */
const PORTION = 20;

/**
 * @param {object} tools ctx, plural; picked — отмеченные копии;
 *   onlyHere(chosen) — какие из них останутся без замены, если удалить chosen;
 *   lossOf(item, chosen) — какие её сообщения при этом пропадут, null — ещё не известно;
 *   coverWords(item, chosen) — где останется та же история и чем отличается; placeOf(item, other) — «в чате от 13 декабря»;
 *   sizeOf(item) — сколько в ней сообщений; unreadOf(item) — почему сверить нельзя; broken() — сколько файлов не прочиталось;
 *   whereOf(item) — чья это копия; readTexts(item, lost) — тексты этих сообщений
 * @returns {Promise<{yes: boolean, chosen: Set<object>, agreed: Map<string, Set<number>>}>}
 *   chosen — что осталось отмеченным; agreed — копии без замены: id и номера сообщений, потерю которых игрок видел
 */
export async function askRemoval({ ctx, plural, picked, onlyHere, lossOf, coverWords, placeOf, sizeOf, unreadOf, broken, whereOf, readTexts }) {
    const chosen = new Set(picked);
    const lone = onlyHere(picked);
    const copies = n => `${n} ${plural(n, 'копию', 'копии', 'копий')}`;
    /** Копии бывают по 70 МБ: читаем по одной, чтобы телефону хватало памяти. */
    let queue = Promise.resolve();
    const inTurn = run => (queue = queue.then(run, run));
    const messages = n => `${n} ${plural(n, 'сообщение', 'сообщения', 'сообщений')}`;

    const root = make('div', 'cc-report cc-ask chat-cleaner-settings');
    const heading = make('h3');
    const danger = make('p', 'cc-note cc-tone-danger');
    danger.append(icon('fa-triangle-exclamation'), make('span', '', 'Корзины у Таверны нет: удалённые копии вернуть не получится.'));
    root.append(heading, danger);

    // ---------- Копии без замены ----------

    const box = make('section', 'cc-lone');
    const mark = icon('fa-triangle-exclamation');
    const words = make('span', 'cc-lone-words');
    words.setAttribute('role', 'status');
    const list = make('div', 'cc-lone-list');
    list.id = 'chat_cleaner_lone_list';
    const toggle = folding('Показать', list, () => sync());
    const leave = button('fa-shield-halved', '', () => {
        const back = !lone.some(item => chosen.has(item));
        for (const item of lone) back ? chosen.add(item) : chosen.delete(item);
        sync();
    });
    const head = make('div', 'cc-note cc-tone-warn cc-lone-head');
    const buttons = make('div', 'cc-lone-buttons');
    buttons.append(toggle, leave);
    head.append(mark, words, buttons);
    const rows = lone.map(renderRow);
    list.append(...rows.map(row => row.node));
    box.append(head, list);
    if (lone.length) root.append(box);

    /** Кнопка «Показать» / «Свернуть» для блока, который сначала свёрнут. */
    function folding(text, body, onOpen) {
        const node = button('fa-chevron-down', text, () => {
            body.hidden = !body.hidden;
            describe();
            if (!body.hidden) onOpen();
        });
        const describe = () => {
            node.setAttribute('aria-expanded', String(!body.hidden));
            node.querySelector('span').textContent = body.hidden ? text : 'Свернуть';
        };
        node.classList.add('cc-fold');
        node.setAttribute('aria-controls', body.id);
        body.hidden = true;
        describe();
        return node;
    }

    /** Строка копии: галочка, чья она, чего не останется, и сами эти сообщения по кнопке. */
    function renderRow(item, index) {
        const node = make('div', 'cc-copy');
        const label = make('label', 'cc-copy-main');
        const check = make('input');
        check.type = 'checkbox';
        check.addEventListener('change', () => {
            if (check.checked) chosen.add(item);
            else chosen.delete(item);
            sync();
        });
        const text = make('span', 'cc-copy-words');
        const why = make('small', 'cc-copy-why');
        text.append(make('span', 'cc-copy-date', titleOf(item)), make('small', '', whereOf(item)), why);
        label.append(check, text, make('span', 'cc-weight', weight(item.bytes)));
        const body = make('div', 'cc-lone-texts');
        body.id = `chat_cleaner_lone_${index}`;
        body.tabIndex = 0;
        body.setAttribute('role', 'region');
        body.setAttribute('aria-label', `Что есть только здесь: ${titleOf(item)}`);
        const open = folding('Показать', body, () => void fill());
        open.setAttribute('aria-describedby', `chat_cleaner_lone_name_${index}`);
        text.firstChild.id = `chat_cleaner_lone_name_${index}`;
        node.append(label, open, body);

        let lost = null;
        let shownFor = '';
        const keyOf = () => (lost ? lost.map(({ i, file }) => `${i}:${file?.id ?? ''}`).join() : 'нет');

        /** Другую копию оставили или снова отметили: от этого зависит, чего здесь не останется. */
        function refresh(now, alone) {
            if (list.hidden) return;
            lost = lossOf(item, now);
            const risky = alone.includes(item);
            check.checked = chosen.has(item);
            node.classList.toggle('is-picked', risky);
            const [tone, iconName, about] = !chosen.has(item) ? ['cc-tone-ok', 'fa-shield-halved', 'Останется']
                : !risky ? ['cc-tone-ok', 'fa-check', `Теперь эта история останется ${coverWords(item, now)}`]
                    : ['cc-tone-warn', 'fa-triangle-exclamation', lossWords()];
            why.className = `cc-copy-why ${tone}`;
            why.replaceChildren(icon(iconName), make('span', '', about));
            if (!body.hidden) void fill();
        }

        function lossWords() {
            if (!lost) return unreadOf(item);
            const changed = lost.filter(({ file }) => file).length;
            const alone = lost.length - changed;
            if (!lost.length) return 'Целиком такой истории нет ни в одном другом файле';
            const parts = [];
            if (alone) parts.push(alone === sizeOf(item) ? 'Такой истории больше нигде нет' : `${messages(alone)} есть только здесь`);
            if (changed) parts.push(`в ${changed} ${plural(changed, 'сообщении', 'сообщениях', 'сообщениях')} другой текст`);
            const line = parts.join(', ');
            return line[0].toUpperCase() + line.slice(1);
        }

        /** Подгружает тексты. Второй раз те же не читает. */
        async function fill() {
            const key = keyOf();
            if (shownFor === key) return;
            shownFor = key;
            if (!lost?.length) {
                const last = item.preview.trim();
                body.replaceChildren(make('p', 'cc-lone-hint', lost ? 'По отдельности все её сообщения есть в других файлах.' : `${unreadOf(item)}.`));
                if (last) body.append(make('p', 'cc-lone-hint', 'Последнее сообщение копии:'), make('p', 'cc-lone-text', last));
                return;
            }
            const reading = make('p', 'cc-lone-hint');
            reading.append(icon('fa-hourglass-half'), ' Читаю копию…');
            body.replaceChildren(reading);
            try {
                // Пока очередь дошла, строку могли свернуть или потери стали другими: тогда читать незачем.
                const wanted = lost;
                const texts = await inTurn(() => (shownFor === key && !body.hidden ? readTexts(item, wanted) : null));
                if (shownFor !== key) return;
                if (texts) body.replaceChildren(...renderTexts(item, wanted, texts));
                else shownFor = '';
            } catch (error) {
                if (shownFor !== key) return;
                console.warn('[ChatCleaner] copy texts were not read', error);
                shownFor = '';
                body.replaceChildren(make('p', 'cc-lone-hint', 'Копия не прочиталась. Сверните её и откройте снова.'));
            }
        }

        return { node, refresh };
    }

    function renderTexts(item, lost, texts) {
        const changed = [...new Set(lost.map(({ file }) => file).filter(Boolean))];
        const hint = make('p', 'cc-lone-hint');
        hint.append(make('span', '', 'Текст показан без вёрстки и без блоков из ваших правил.'));
        if (changed.length) hint.append(' ', make('mark', '', 'Выделено'), ` то, чего нет ${changed.length === 1 ? placeOf(item, changed[0]) : 'в других файлах'}.`);
        const unread = broken();
        if (unread) hint.append(` Не прочиталось файлов: ${unread}, с ними не сверено.`);
        const holder = make('div');
        const more = button('fa-chevron-down', '', () => add());
        let at = 0;
        const add = () => {
            const from = at;
            at = Math.min(texts.length, at + PORTION);
            const fresh = texts.slice(from, at).map((message, n) => renderMessage(message, changed.length > 0 && !lost[from + n].file));
            holder.append(...fresh);
            const rest = texts.length - at;
            more.hidden = !rest;
            more.querySelector('span').textContent = `Ещё ${Math.min(rest, PORTION)} из ${rest}`;
            // Кнопка могла исчезнуть вместе с фокусом: отдаём его первому новому сообщению.
            if (from && !rest) {
                fresh[0].tabIndex = -1;
                fresh[0].focus({ preventScroll: true });
            }
        };
        add();
        return [hint, holder, more];
    }

    /** «25 октября, 14:21». Непонятную дату показываем как есть. */
    function sayDate(date) {
        const time = new Date(whenOf(date));
        return Number.isNaN(time.getTime()) ? date : `${dayText(time)}, ${time.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
    }

    /** whole — такого сообщения нет вовсе, а рядом есть переписанные: выделяем его целиком. */
    function renderMessage({ name, date, media, parts }, whole) {
        const node = make('article', 'cc-lone-message');
        const text = make('p', 'cc-lone-text');
        for (const [piece, isLost] of parts) text.append(isLost || whole ? make('mark', '', piece) : piece);
        const about = !parts.length ? `Сообщение без текста${media ? ', в нём картинка или файл' : ''}.` : media ? 'К сообщению приложена картинка или файл.' : '';
        const extra = make('small', '', about);
        node.append(make('small', '', [name, sayDate(date)].filter(Boolean).join(', ')), ...(parts.length ? [text] : []), ...(about ? [extra] : []));
        return node;
    }

    // ---------- Само окно ----------

    const popup = new ctx.Popup(root, ctx.POPUP_TYPE.CONFIRM, '', {
        okButton: 'Удалить',
        cancelButton: 'Отмена',
        allowVerticalScrolling: true,
        // Всё снято: удалять нечего, кнопка не срабатывает и по Enter.
        onClosing: closing => closing.result !== ctx.POPUP_RESULT.AFFIRMATIVE || chosen.size > 0,
    });

    function sync() {
        const now = [...chosen];
        const risky = onlyHere(now);
        heading.textContent = now.length ? `Удалить ${copies(now.length)}, ${weight(total(now))}?` : 'Все копии останутся';
        popup.okButton.textContent = now.length ? `Удалить ${copies(now.length)}` : 'Удалить';
        popup.okButton.classList.toggle('disabled', !now.length);
        popup.okButton.setAttribute('aria-disabled', String(!now.length));
        danger.hidden = !now.length;
        const kept = lone.filter(item => !chosen.has(item)).length;
        head.classList.toggle('cc-tone-warn', risky.length > 0);
        head.classList.toggle('cc-tone-ok', !risky.length);
        mark.className = `fa-solid ${risky.length ? 'fa-triangle-exclamation' : 'fa-shield-halved'}`;
        words.replaceChildren(make('b', '', risky.length ? `Без замены: ${risky.length}` : 'Без замены ничего не удалится'),
            ` ${risky.length ? `${risky.some(item => !lossOf(item, now)) ? 'Такой истории в остальных файлах не нашлось, или сверить не получилось.' : 'Такой истории в остальных файлах не нашлось.'}${kept ? ` Останется: ${kept}.` : ''}` : `Останется: ${kept}.`}`);
        leave.querySelector('span').textContent = kept === lone.length ? 'Вернуть галочки' : lone.length === 1 ? 'Не удалять её' : 'Не удалять их';
        for (const row of rows) row.refresh(now, risky);
    }
    sync();
    const answer = await popup.show();
    const now = [...chosen];
    return {
        yes: answer === ctx.POPUP_RESULT.AFFIRMATIVE,
        chosen,
        agreed: new Map(onlyHere(now).map(item => [item.id, new Set((lossOf(item, now) ?? []).map(({ i }) => i))])),
    };
}
