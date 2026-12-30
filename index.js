import { backupName, cleanChat, compileSettings, DEFAULT_SETTINGS, freeName, isEmpty, parseMarker } from './cleaner.js';
import { openCopies } from './copies-window.js';
import { MARK } from './copies-reader.js';
import { hasSpImagen, isSpImagenWorking, spareBytes, trimSpare } from './sp-imagen.js';

const MODULE = 'chatCleaner';
// Папку берём из адреса модуля: расширение работает под любым именем папки и при установке «для всех».
const FOLDER = decodeURIComponent(new URL('.', import.meta.url).pathname)
    .match(/\/scripts\/extensions\/(.+?)\/?$/)?.[1] ?? 'third-party/ChatCleaner';
const TITLE = 'Очистка чата';

let busy = false;

function getSettings() {
    const { extensionSettings } = SillyTavern.getContext();
    if (!extensionSettings[MODULE] || typeof extensionSettings[MODULE] !== 'object') {
        extensionSettings[MODULE] = structuredClone(DEFAULT_SETTINGS);
    }
    const settings = extensionSettings[MODULE];
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (settings[key] === undefined) settings[key] = structuredClone(value);
    }
    if (!Array.isArray(settings.rules)) settings.rules = [];
    if (settings.rules.some(rule => !rule || typeof rule !== 'object')) {
        settings.rules = settings.rules.filter(rule => rule && typeof rule === 'object');
    }
    return settings;
}

function save() {
    SillyTavern.getContext().saveSettingsDebounced();
}

// Для окон. Тосты SillyTavern экранирует сам (escapeHtml: true в настройках toastr).
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mb = bytes => (bytes < 1048576 ? `${Math.max(1, Math.round(bytes / 1024))} КБ` : `${(bytes / 1048576).toFixed(1)} МБ`);

// ---------- Правила ----------

/** Блоки Visualizer, из которых он по всему чату собирает состояние (имена по умолчанию). */
const VISUALIZER_STATE = new Set(['ГАРДЕРОБ', 'ОДЕЖДА', 'ВНЕШНОСТЬ']);

/** Подсказка под правилом: что именно будет искаться. Пользователь видит, что закрывающую метку вписывать не нужно. */
function ruleNote(rule, settings) {
    const marker = parseMarker(rule.marker);
    if (!marker) return { text: 'Впишите метку блока.', tone: '' };
    if (compileSettings({ rules: [{ ...rule, enabled: true }], protectedBlocks: settings.protectedBlocks }).conflicts.length) {
        return { text: 'Этот блок в защищённых, поэтому правило не сработает.', tone: 'cc-tone-warn' };
    }
    const n = marker.name;
    const found = {
        bracket: `[${n}] … [/${n}] и [${n}: …]`,
        tag: `<${n}> … </${n}>`,
        macro: `{{${n} …}} или {{${n}}} … {{/${n}}}`,
        colon: `::${n}_START:: … ::${n}_END::`,
        arrow: `<--- ${n}_START ---> … <--- ${n}_END ---> и <!-- ${n}_START --> … <!-- ${n}_END -->, с пробелами и без`,
        white: n
            ? `блоки ⟦${n}⟧ … ⟦/${n}⟧, а одиночные ⟦${n}⟧ и ⟦${n}: …⟧ вместе с текстом до конца строки`
            : 'все метки ⟦…⟧ с любым именем: блоки ⟦имя⟧ … ⟦/имя⟧ целиком, одиночные метки вместе с текстом до конца строки',
        any: `<${n}> … </${n}> и [${n}] … [/${n}]`,
    }[marker.kind];
    // Visualizer собирает гардероб и внешность НПС по всему чату: без старых блоков он их забудет.
    if (marker.kind === 'white' && rule.mode !== 'code' && (!n || VISUALIZER_STATE.has(n.toUpperCase()))) {
        return { text: `Найдёт ${found}. Visualizer собирает гардероб и внешность по старым сообщениям, и после очистки он их забудет.`, tone: 'cc-tone-warn' };
    }
    return { text: `Найдёт ${found}`, tone: '' };
}

/** Метки в подсказке под правилом: <тег>, <--- X_START --->, [X], {{X}}, ::X_START::, ⟦X⟧. */
const NOTE_MARKER = /<[^<>]*>|\[[^\]]*\]|\{\{[^}]*\}\}|::[^:]+::|⟦[^⟧]*⟧/gu;

function renderRules() {
    const settings = getSettings();
    const list = $('#chat_cleaner_rules').empty();
    settings.rules.forEach((rule, index) => {
        const group = `chat_cleaner_mode_${index}`;
        const row = $(`
            <div class="cc-rule">
                <input type="checkbox" class="cc-rule-on" aria-label="Правило включено" title="Правило включено">
                <input type="text" class="text_pole cc-rule-marker" placeholder="[МЕТКА] или <тег>" aria-label="Метка блока" autocomplete="off">
                <button type="button" class="menu_button cc-btn cc-btn-quiet cc-btn-icon cc-rule-del" aria-label="Удалить блок" title="Удалить блок">
                    <i class="fa-solid fa-trash-can" aria-hidden="true"></i>
                </button>
                <div class="cc-seg cc-seg-sm" role="radiogroup" aria-label="Что делать с блоком">
                    <label class="cc-seg-opt cc-tone-danger"><input type="radio" name="${group}" value="whole"><span><i class="fa-solid fa-scissors" aria-hidden="true"></i>Весь блок</span></label>
                    <label class="cc-seg-opt cc-tone-warn"><input type="radio" name="${group}" value="code"><span><i class="fa-solid fa-code" aria-hidden="true"></i>Только код</span></label>
                </div>
                <small class="cc-rule-note"></small>
            </div>`);
        const noteEl = row.find('.cc-rule-note');
        const refresh = () => {
            const { text, tone } = ruleNote(rule, settings);
            // Предупреждение отличается не только цветом, но и значком.
            noteEl.empty().attr('class', `cc-rule-note ${tone}`);
            if (tone) noteEl.append('<i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>');
            // Каждая метка целиком на одной строке: иначе на телефоне «--->» рвётся на «---» и «>».
            let last = 0;
            for (const m of text.matchAll(NOTE_MARKER)) {
                noteEl.append(document.createTextNode(text.slice(last, m.index)));
                noteEl.append($('<span class="cc-nowrap"></span>').text(m[0]));
                last = m.index + m[0].length;
            }
            noteEl.append(document.createTextNode(text.slice(last)));
            row.toggleClass('is-off', rule.enabled === false);
        };
        row.find('.cc-rule-on').prop('checked', rule.enabled !== false)
            .on('change', e => { rule.enabled = e.target.checked; save(); refresh(); renderSummary(); });
        row.find('.cc-rule-marker').val(rule.marker ?? '')
            .on('input', e => { rule.marker = e.target.value; save(); refresh(); renderSummary(); });
        row.find(`input[value="${rule.mode === 'code' ? 'code' : 'whole'}"]`).prop('checked', true);
        row.find('input[type="radio"]').on('change', e => { rule.mode = e.target.value; save(); refresh(); });
        row.find('.cc-rule-del').on('click', () => {
            settings.rules.splice(index, 1);
            save();
            renderRules();
            renderSummary();
        });
        refresh();
        list.append(row);
    });
}

// ---------- Защищённые блоки ----------

/** Метки из строки настроек: через запятую или с новой строки, как их понимает cleaner.js. */
const splitMarkers = text => String(text ?? '').split(/[,\n]+/).map(s => s.trim()).filter(Boolean);

function renderProtected() {
    const settings = getSettings();
    const box = $('#chat_cleaner_protected_chips').empty();
    const markers = splitMarkers(settings.protectedBlocks);
    box.toggleClass('is-empty', !markers.length);
    if (!markers.length) {
        box.append('<span class="cc-empty">Пока ничего не защищено.</span>');
        return;
    }
    markers.forEach((marker, index) => {
        const chip = $(`<span class="cc-pill cc-tone-ok cc-chip"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i><span class="cc-chip-text"></span>
            <button type="button" class="cc-chip-x" title="Убрать из защищённых"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`);
        chip.find('.cc-chip-text').text(marker);
        chip.find('.cc-chip-x').attr('aria-label', `Убрать ${marker} из защищённых`).on('click', () => {
            markers.splice(index, 1);
            settings.protectedBlocks = markers.join(', ');
            save();
            renderProtected();
            renderRules();
            renderSummary();
        });
        box.append(chip);
    });
}

function addProtected() {
    const input = $('#chat_cleaner_protected_input');
    const added = splitMarkers(input.val());
    if (!added.length) return;
    const settings = getSettings();
    const markers = splitMarkers(settings.protectedBlocks);
    for (const marker of added) {
        if (!markers.some(m => m.toLowerCase() === marker.toLowerCase())) markers.push(marker);
    }
    settings.protectedBlocks = markers.join(', ');
    save();
    input.val('');
    renderProtected();
    renderRules();
    renderSummary();
}

// ---------- Сводка ----------

/** Пилюли под кнопками: что сейчас включено. Видно, не разворачивая настройки. */
function renderSummary() {
    const s = getSettings();
    const pills = [];
    const pill = (icon, text, tone = '', title = '') => pills.push(
        `<span class="cc-pill ${tone}"${title ? ` title="${escapeHtml(title)}"` : ''}><i class="fa-solid ${icon}" aria-hidden="true"></i>${escapeHtml(text)}</span>`);

    const backup = {
        auto: ['fa-floppy-disk', 'Бэкап перед очисткой', 'cc-tone-ok'],
        ask: ['fa-floppy-disk', 'Бэкап по запросу', 'cc-tone-warn'],
        off: ['fa-triangle-exclamation', 'Без бэкапа', 'cc-tone-danger'],
    }[s.backupMode] ?? ['fa-floppy-disk', 'Бэкап перед очисткой', 'cc-tone-ok'];
    pill(...backup);

    const what = [];
    if (s.cleanSwipes) what.push('свайпы');
    if (s.dropSwipeCopies) what.push('копии свайпов');
    if (s.stripHtml) what.push('HTML');
    const rules = s.rules.filter(r => r.enabled !== false && parseMarker(r.marker)).length;
    if (rules) what.push(`${rules} ${plural(rules, 'блок', 'блока', 'блоков')}`);
    if (s.collapseSpaces) what.push('пробелы');
    if (cleansSpImagen(s)) what.push('данные SP Imagen');
    if (what.length) pill('fa-broom', `Чищу: ${what.join(', ')}`);
    else pill('fa-circle-pause', 'Чистить нечего: всё выключено', 'cc-tone-warn');

    pill('fa-clock-rotate-left', s.keepLast ? `Последние ${s.keepLast} не трогаю` : 'Чищу все, даже последнее');

    const shielded = splitMarkers(s.protectedBlocks);
    if (shielded.length) {
        const shown = shielded.slice(0, 3).join(', ') + (shielded.length > 3 ? ` и ещё ${shielded.length - 3}` : '');
        pill('fa-shield-halved', `Защищено: ${shown}`, 'cc-tone-ok', shielded.join(', '));
    }
    $('#chat_cleaner_summary').html(pills.join(''));
}

function plural(n, one, few, many) {
    const d = n % 10, h = n % 100;
    if (d === 1 && h !== 11) return one;
    if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return few;
    return many;
}

// ---------- Данные SP Imagen ----------

/** Галочка действует, только пока SP Imagen установлен: без него сохранённое значение ни на что не влияет. */
const cleansSpImagen = settings => Boolean(settings.spImagenData) && hasSpImagen();

/** Показывает галочку, если SP Imagen на месте, и пишет рядом, сколько его лишних данных в открытом чате. */
function renderSpImagen() {
    const installed = hasSpImagen();
    const box = $('#chat_cleaner_sp_box').prop('hidden', !installed);
    // Взвешивание читает весь чат, поэтому считаем, только когда цифру видно.
    if (!installed || !box.is(':visible')) return;
    const { chat } = SillyTavern.getContext();
    const bytes = chat?.length ? spareBytes(chat) : null;
    $('#chat_cleaner_sp_weight').text(bytes === null ? '' : bytes ? mb(bytes) : 'в этом чате нет');
}

/** SP Imagen может загрузиться позже нас, поэтому проверяем его при каждом показе панели, а не один раз. */
function watchSpImagen() {
    const { eventSource, eventTypes } = SillyTavern.getContext();
    const refresh = () => { renderSummary(); renderSpImagen(); };
    // Раздел раскрывается анимацией: к следующему такту он уже видим.
    $(document).on('click', '.chat-cleaner-settings .inline-drawer-toggle', () => setTimeout(refresh, 50));
    for (const type of [eventTypes?.APP_READY, eventTypes?.CHAT_CHANGED]) {
        if (type) eventSource.on(type, refresh);
    }
    refresh();
}

/** Поле «не трогать последних сообщений», привязанное к settings[key]. */
function bindCount(selector, settings, key) {
    $(selector).val(settings[key])
        .on('input', e => {
            // Пустое поле — это «ещё печатаю», а не ноль: иначе очистка задела бы свежие сообщения.
            const value = String(e.target.value).trim();
            const number = Math.floor(Number(value));
            if (value === '' || !Number.isFinite(number) || number < 0) return;
            settings[key] = number;
            save();
            renderSummary();
        })
        .on('change blur', e => { e.target.value = settings[key]; });
}

function bindSettings() {
    const settings = getSettings();
    bindCount('#chat_cleaner_keep_last', settings, 'keepLast');
    bindCount('#chat_cleaner_spaces_keep_last', settings, 'spacesKeepLast');
    const bindCheck = (selector, key) => $(selector).prop('checked', Boolean(settings[key])).on('change', e => {
        settings[key] = e.target.checked;
        save();
        renderSummary();
    });
    bindCheck('#chat_cleaner_swipes', 'cleanSwipes');
    bindCheck('#chat_cleaner_swipe_copies', 'dropSwipeCopies');
    bindCheck('#chat_cleaner_strip_html', 'stripHtml');
    bindCheck('#chat_cleaner_collapse_spaces', 'collapseSpaces');
    bindCheck('#chat_cleaner_keep_names', 'keepNames');
    bindCheck('#chat_cleaner_sp_imagen', 'spImagenData');
    const bindRadios = (name, key, fallback) => {
        const current = $(`input[name="${name}"][value="${settings[key]}"]`);
        (current.length ? current : $(`input[name="${name}"][value="${fallback}"]`)).prop('checked', true);
        $(`input[name="${name}"]`).on('change', e => {
            settings[key] = e.target.value;
            save();
            renderSummary();
        });
    };
    bindRadios('chat_cleaner_backup_mode', 'backupMode', 'auto');
    bindRadios('chat_cleaner_backup_target', 'backupTarget', 'chat');
    $('#chat_cleaner_protected_add').on('click', addProtected);
    $('#chat_cleaner_protected_input')
        .on('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addProtected(); } })
        // Ушли из поля, не нажав Enter: вписанное не теряем.
        .on('change', addProtected);
    $('#chat_cleaner_add_rule').on('click', () => {
        getSettings().rules.push({ marker: '', mode: 'whole', enabled: true });
        save();
        renderRules();
        $('#chat_cleaner_rules .cc-rule-marker').last().trigger('focus');
    });
    $('#chat_cleaner_analyze').on('click', () => analyze());
    $('#chat_cleaner_run').on('click', () => runCleaning());
    $('#chat_cleaner_copies').on('click', () => openCopies({ title: 'Очистка Таверны', plural, postJson, lock: lockBusy, settings: getSettings() }));
    renderRules();
    renderProtected();
    renderSummary();
}

// ---------- Отчёт ----------

const num = n => Number(n).toLocaleString('ru-RU');

/** Заметка в окне: предупреждение, риск или хорошая новость. Текст уже экранирован. */
const note = (tone, icon, html) => `<p class="cc-note ${tone}"><i class="fa-solid ${icon}" aria-hidden="true"></i><span>${html}</span></p>`;

function renderReport(stats, title, extraHtml = '', className = '') {
    const rows = [];
    const row = (icon, label, value) => rows.push(
        `<li><i class="fa-solid ${icon}" aria-hidden="true"></i><span>${label}</span><b>${value}</b></li>`);
    const any = stats.touched || stats.spare;
    // Какие сообщения заденет SP Imagen, знает только он, поэтому в этой цифре их нет.
    if (stats.touched) row('fa-message', stats.spare ? 'Изменится сообщений без учёта SP Imagen' : 'Изменится сообщений', `${num(stats.touched)} из ${num(stats.messages)}`);
    if (stats.swipes) row('fa-clone', 'Уйдёт лишних свайпов', num(stats.swipes));
    if (stats.swipeFixes) row('fa-wrench', 'Починится сбитых свайпов', num(stats.swipeFixes));
    if (stats.swipeCopies) row('fa-copy', 'Уберётся копий свайпов', `у ${num(stats.swipeCopies)} сообщ.`);
    for (const [label, count] of Object.entries(stats.blocks)) row('fa-cube', `Блоков ${escapeHtml(label)}`, num(count));
    if (stats.htmlTags) row('fa-code', 'Снимется HTML-тегов', num(stats.htmlTags));
    if (stats.spaces) row('fa-text-width', 'Уберётся лишних пробелов', num(stats.spaces));
    if (stats.spare) row('fa-image', 'Уйдёт данных SP Imagen', mb(stats.spare));
    const keepBlocks = stats.messages - stats.keepFrom;
    const keepSpaces = stats.messages - stats.spacesKeepFrom;
    if (keepBlocks === keepSpaces) {
        if (keepBlocks) row('fa-clock-rotate-left', 'Последние не трогаются', `${num(keepBlocks)} сообщ.`);
    } else {
        row('fa-clock-rotate-left', 'Последние без чистки блоков', `${num(keepBlocks)} сообщ.`);
        row('fa-clock-rotate-left', 'Последние без чистки пробелов', `${num(keepSpaces)} сообщ.`);
    }

    const saved = stats.bytesBefore - stats.bytesAfter;
    const percent = stats.bytesBefore ? Math.round((saved / stats.bytesBefore) * 100) : 0;
    const size = `
        <div class="cc-size">
            <span class="cc-size-before">${mb(stats.bytesBefore)}</span>
            <i class="fa-solid fa-arrow-right" aria-label="станет"></i>
            <span class="cc-size-after">${mb(stats.bytesAfter)}</span>
            ${percent > 0 ? `<span class="cc-pill cc-tone-ok">−${percent}%</span>` : ''}
        </div>`;

    const notes = [];
    if (stats.swipeSkipped) {
        notes.push(note('cc-tone-warn', 'fa-circle-info', `В ${num(stats.swipeSkipped)} сообщ. на экране текст, которого нет среди свайпов. Их свайпы оставлены как есть.`));
    }
    if (stats.conflicts.length) {
        notes.push(note('cc-tone-warn', 'fa-shield-halved', `Правила ${stats.conflicts.map(escapeHtml).join(', ')} не сработают: эти блоки в защищённых.`));
    }
    if (stats.spareFailed) {
        notes.push(note('cc-tone-warn', 'fa-circle-info', 'SP Imagen не смог взвесить свои данные, поэтому они останутся как есть.'));
    }
    // Мелочь не стоит внимания: предупреждаем от мегабайта.
    if (any && stats.bytesReturn >= 1048576) {
        notes.push(note('cc-tone-warn', 'fa-circle-info', `Старые ответы здесь уже чистила прежняя версия. Если пролистать чат до начала, Таверна один раз допишет им данные, и он будет весить до ${mb(stats.bytesAfter + stats.bytesReturn)}. Тогда почистите ещё раз, и дальше вес будет держаться.`));
    }
    if (stats.protectedSkipped) {
        notes.push(note('cc-tone-warn', 'fa-shield-halved', `В ${num(stats.protectedSkipped)} сообщ. очистка задела бы защищённый блок, поэтому они оставлены как есть.`));
    }
    return `
        <div class="cc-report ${className}">
            <h3>${title}</h3>
            ${any ? size : '<p class="cc-report-empty">Всё уже чисто: ни свайпов, ни кода, ни лишних пробелов.</p>'}
            ${any ? `<ul class="cc-stats">${rows.join('')}</ul>` : ''}
            ${notes.join('')}
            ${extraHtml}
        </div>`;
}

// ---------- Бэкап ----------

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function downloadJsonl(name, lines) {
    const blob = new Blob([lines.join('\n')], { type: 'application/jsonl' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${name}.jsonl`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Сегодняшняя дата по местному времени: 2026-09-27. */
function today() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function postJson(ctx, url, body) {
    return fetch(url, { method: 'POST', headers: ctx.getRequestHeaders(), body: typeof body === 'string' ? body : JSON.stringify(body) });
}

/** Чат с диска без строки-заголовка, или null, если прочитать не удалось. */
async function readChatFromDisk(ctx, chatId, character) {
    return (await readRowsFromDisk(ctx, chatId, character))?.slice(1) ?? null;
}

/** Все строки файла чата вместе с заголовком, или null, если прочитать не удалось. */
async function readRowsFromDisk(ctx, chatId, character) {
    const response = await requestChat(ctx, chatId, character);
    if (!response.ok) return null;
    const data = await response.json();
    return Array.isArray(data) ? data : null;
}

/** Range просит сервер не сжимать ответ: на сжатие большого чата уходит больше времени, чем на саму передачу. */
function requestChat(ctx, chatId, character) {
    const [url, body] = character
        ? ['/api/chats/get', { ch_name: character.name, file_name: chatId, avatar_url: character.avatar }]
        : ['/api/chats/group/get', { id: chatId }];
    return fetch(url, { method: 'POST', headers: { ...ctx.getRequestHeaders(), Range: 'bytes=0-' }, body: JSON.stringify(body) });
}

/** Имена чатов персонажа без .jsonl, или null, если список получить не удалось. simple: без чтения самих чатов. */
async function characterChatNames(ctx, character) {
    try {
        const response = await postJson(ctx, '/api/characters/chats', { avatar_url: character.avatar, simple: true });
        if (!response.ok) return null;
        const list = await response.json();
        if (!list || typeof list !== 'object' || list.error) return null;
        return Object.values(list)
            .map(chat => String(chat?.file_name ?? ''))
            .filter(Boolean)
            .map(fileName => fileName.replace(/\.jsonl$/i, ''));
    } catch {
        return null;
    }
}

/** Имя бэкапа, которое не перезапишет существующий чат. */
async function freeBackupName(ctx, character, base) {
    const names = await characterChatNames(ctx, character);
    if (names) return freeName(base, names);
    // Список не пришёл: проверяем имена по одному. Несуществующий чат сервер отдаёт пустым.
    for (let n = 0; n < 100; n++) {
        const candidate = n ? `${base} (${n})` : base;
        const existing = await readChatFromDisk(ctx, candidate, character);
        if (existing === null) throw new Error('не удалось проверить, свободно ли имя бэкапа');
        if (!existing.length) return candidate;
    }
    throw new Error('не нашлось свободного имени для бэкапа');
}

/**
 * Снимок открытого чата в формате файла .jsonl: строка-заголовок и по строке на сообщение.
 * Берётся из памяти, а не с диска: SillyTavern пропускает сохранение, если в этот момент
 * уже идёт другое, и файл на диске может отставать от открытого чата.
 */
function takeSnapshot() {
    const ctx = SillyTavern.getContext();
    return [snapshotHeader(ctx), ...ctx.chat].map(item => JSON.stringify(item));
}

const snapshotHeader = ctx => ({ chat_metadata: { ...(ctx.chatMetadata ?? {}) }, user_name: 'unused', character_name: 'unused' });

/** Тот же чат, но записанный чуть иначе (например, с пробелами): сверяем построчно. */
function sameRows(text, lines) {
    try {
        const rows = JSON.parse(text);
        return Array.isArray(rows) && rows.length === lines.length && rows.every((row, i) => JSON.stringify(row) === lines[i]);
    } catch {
        return false;
    }
}

/** @returns {Promise<{where: string, downloaded: boolean}>} */
async function makeBackup(ctx) {
    const settings = getSettings();
    const chatId = ctx.getCurrentChatId();
    const isGroup = Boolean(ctx.groupId);
    const character = isGroup ? null : ctx.characters[ctx.characterId];
    if (!isGroup && !character) throw new Error('не найден персонаж открытого чата');

    // Снимок до любых пауз: пока ждём сеть, другие расширения могут менять сообщения.
    const lines = takeSnapshot();
    // Подпись внутри копии: кто её сделал, с какого чата и сколько в ней было сообщений.
    const header = snapshotHeader(ctx);
    header.chat_metadata[MARK] = { by: 'Chat Cleaner', chat: chatId, date: new Date().toISOString(), messages: lines.length - 1 };
    lines[0] = JSON.stringify(header);
    const base = backupName(chatId, today());
    if (isGroup || settings.backupTarget === 'download') {
        // Одинаковые имена при скачивании браузер нумерует сам.
        downloadJsonl(base, lines);
        return { where: `файл «${base}.jsonl»`, downloaded: true };
    }

    const name = await freeBackupName(ctx, character, base);
    // Тело собираем из готовых строк: повторный разбор 50 МБ JSON только тратил бы время.
    const chat = `[${lines.join(',')}]`;
    const body = `{"ch_name":${JSON.stringify(character.name)},"file_name":${JSON.stringify(name)},`
        + `"avatar_url":${JSON.stringify(character.avatar)},"force":true,"chat":${chat}}`;
    const saved = await postJson(ctx, '/api/chats/save', body);
    if (!saved.ok) throw new Error(`не удалось сохранить бэкап (${saved.status})`);
    // Ответу сервера не верим на слово: перечитываем копию и сверяем с чатом до последней буквы.
    const response = await requestChat(ctx, name, character);
    if (!response.ok) throw new Error(`копию «${name}» не получилось перечитать для проверки`);
    const written = await response.text();
    if (written !== chat && !sameRows(written, lines)) throw new Error(`копия «${name}» записалась с ошибкой, её можно удалить`);
    // Копия, которой нет в списке чатов, бесполезна: её не открыть.
    const names = await characterChatNames(ctx, character);
    if (names && !names.some(other => other.normalize() === name.normalize())) throw new Error(`копии «${name}» нет в списке чатов`);
    return { where: `чат «${name}» в списке чатов персонажа`, downloaded: false };
}

/**
 * Сохраняет открытый чат и проверяет, что на диске он совпадает с памятью.
 * SillyTavern ждёт уже идущее сохранение всего секунду, а потом молча выходит, ничего не записав.
 * Большой чат пишется дольше секунды, поэтому повторяем, пока запись не подтвердится.
 */
async function saveAndVerify(ctx, chatId, cleaned, withSpare = false) {
    const character = ctx.groupId ? null : ctx.characters[ctx.characterId];
    for (let attempt = 0; attempt < 6; attempt++) {
        if (ctx.getCurrentChatId() !== chatId) return false;
        // При перезагрузке чата SillyTavern сначала опустошает его, а потом читает с диска. Сохранить в этот миг —
        // записать пустой чат вместо истории. Поэтому сохраняем, только пока на месте те же очищенные сообщения.
        if (!cleaned.length || cleaned.some((msg, i) => ctx.chat[i] !== msg)) return false;
        // Отпечаток берём перед сохранением: расширения могут законно поменять сообщение и после очистки.
        const { chat } = SillyTavern.getContext();
        const expected = chat.map(fingerprint);
        // Данные SP Imagen в отпечаток не входят: их вес на диске сверяем отдельно.
        const expectedSpare = withSpare ? spareBytes(chat) : 0;
        await ctx.saveChat();
        const onDisk = await readChatFromDisk(ctx, chatId, character);
        if (onDisk && onDisk.length === expected.length && onDisk.every((msg, i) => fingerprint(msg) === expected[i])
            && (!withSpare || spareBytes(onDisk) === expectedSpare)) {
            return true;
        }
        await sleep(1500);
    }
    return false;
}

// ---------- Запуск ----------

/** Чистка чата и удаление копий не идут одновременно. Возвращает false, если занято. */
async function lockBusy(run) {
    if (busy) return false;
    busy = true;
    try {
        await run();
    } finally {
        busy = false;
    }
    return true;
}

/** Причина, по которой сейчас чистить нельзя, или null. */
function blockedReason(ctx) {
    if (!ctx.getCurrentChatId() || !Array.isArray(ctx.chat) || !ctx.chat.length) return 'Сначала откройте чат.';
    if ($('#mes_stop').is(':visible')) return 'Дождитесь окончания генерации.';
    const swipeState = ctx.swipe?.state?.();
    if (swipeState && swipeState !== 'none') return 'Дождитесь окончания свайпа.';
    if (document.querySelector('#chat .edit_textarea')) return 'Сначала закончите редактирование сообщения.';
    if (isSpImagenWorking(ctx.chat)) return 'SP Imagen сейчас рисует. Дождитесь картинки.';
    return null;
}

function checkReady(ctx) {
    const reason = blockedReason(ctx);
    if (reason) toastr.warning(reason, TITLE);
    return !reason;
}

/**
 * Что изменит очистка вместе с данными SP Imagen. Открытый чат не меняется: cleanChat кладёт новые сообщения
 * в копию списка, а сами сообщения не правит. Вес в байтах — как у файла чата: со строкой-заголовком и переносами.
 */
function previewCleaning(ctx, settings, work = withNames(settings, ctx), remember = null) {
    const cleaned = [...ctx.chat];
    const stats = cleanChat(cleaned, work, { apply: true, remember });
    stats.cleaned = cleaned;
    const rest = new Blob([JSON.stringify(snapshotHeader(ctx))]).size + ctx.chat.length;
    stats.bytesBefore += rest;
    stats.bytesAfter += rest;
    stats.spare = 0;
    if (cleansSpImagen(settings)) {
        const spare = spareBytes(ctx.chat);
        // Часть этих данных лежит в свайпах, которые уйдут и так. Второй раз её не вычитаем.
        const left = spareBytes(cleaned);
        stats.spareFailed = spare === null || left === null;
        if (!stats.spareFailed) {
            stats.spare = spare;
            stats.bytesAfter -= left;
        }
    }
    return stats;
}

async function analyze() {
    if (busy) return;
    const ctx = SillyTavern.getContext();
    if (!checkReady(ctx)) return;
    const stats = previewCleaning(ctx, getSettings());
    const title = stats.touched || stats.spare ? 'Вот что уйдёт' : 'Чистить нечего';
    await ctx.callGenericPopup(renderReport(stats, title), ctx.POPUP_TYPE.TEXT, '', { wide: false });
}

/**
 * Настройки плюс имена персонажей и персоны, если включено «Не трогать двойные пробелы в именах».
 * В имени бывает настоящий двойной пробел, а некоторые расширения ищут персонажа по точному имени.
 */
function withNames(settings, ctx) {
    if (!settings.keepNames) return { ...settings };
    const names = [ctx.name1, ctx.name2, ...(ctx.characters ?? []).map(character => character?.name)];
    return { ...settings, keepPhrases: names.filter(name => typeof name === 'string') };
}

/**
 * Пересчитывает счётчик токенов у изменённых сообщений. SillyTavern хранит число в extra.token_count
 * и сам пересчитывает его только при генерации и правке, так что после очистки висела бы старая цифра.
 * Считает так же, как SillyTavern: размышления плюс текст сообщения.
 */
const TOKEN_BATCH = 8;

const countedText = message => (message.extra.reasoning || '') + (message.mes || '');

/**
 * Считает токены заранее, пока игрок читает отчёт и пишется копия: на длинном чате это самая долгая часть очистки.
 * Возвращает готовые числа по тексту и stop() — на случай отмены. Не посчиталось — потом посчитает recountTokens.
 */
function countTokensAhead(ctx, cleaned, indexes) {
    const ready = new Map();
    let stopped = false;
    if (typeof ctx.getTokenCountAsync === 'function') {
        const texts = [...new Set(indexes.map(i => cleaned[i])
            .filter(message => message?.extra && message.extra.token_count !== undefined).map(countedText))];
        void (async () => {
            for (let start = 0; start < texts.length && !stopped; start += TOKEN_BATCH) {
                await Promise.all(texts.slice(start, start + TOKEN_BATCH).map(async text => {
                    try {
                        ready.set(text, await ctx.getTokenCountAsync(text, 0));
                    } catch (error) {
                        console.warn('[ChatCleaner] token count ahead failed', error);
                    }
                }));
            }
        })();
    }
    return { ready, stop: () => { stopped = true; } };
}

async function recountTokens(ctx, indexes, ready = new Map()) {
    if (!indexes?.length || typeof ctx.getTokenCountAsync !== 'function') return;
    const targets = indexes.filter(i => {
        const extra = ctx.chat[i]?.extra;
        if (!extra || extra.token_count === undefined) return false;
        const count = ready.get(countedText(ctx.chat[i]));
        if (count === undefined) return true;
        extra.token_count = count;
        return false;
    });
    if (!targets.length) return;
    const notice = targets.length > 20 ? toastr.info(`Пересчитываю токены: ${targets.length} сообщ.`, TITLE, { timeOut: 0 }) : null;
    const recount = async i => {
        const message = ctx.chat[i];
        try {
            message.extra.token_count = await ctx.getTokenCountAsync(countedText(message), 0);
        } catch (error) {
            // Без числа SillyTavern просто не покажет счётчик — это лучше, чем старая цифра.
            console.warn('[ChatCleaner] token recount failed', i, error);
            delete message.extra.token_count;
        }
    };
    try {
        // Пачками, а не по одному: пока токенизатор занят одним текстом, следующие уже в очереди.
        // Размер пачки ограничен, чтобы токенизатор через сервер не получил сотни запросов разом.
        for (let start = 0; start < targets.length; start += TOKEN_BATCH) {
            await Promise.all(targets.slice(start, start + TOKEN_BATCH).map(recount));
        }
    } finally {
        if (notice) toastr.clear(notice);
    }
}

/** Отмена очистки с сообщением пользователю. */
class Abort extends Error {}

/**
 * То, что меняет очистка: текст, число свайпов, копия текста для показа и то, какие снимки в swipe_info пустые.
 * Без последнего не заметить, что запись не прошла: у многих сообщений очистка опустошает только снимок.
 */
const fingerprint = msg => JSON.stringify([msg?.mes, msg?.swipes?.length ?? 0, msg?.extra?.display_text ?? '',
    Array.isArray(msg?.swipe_info) ? Array.from(msg.swipe_info, info => isEmpty(info?.extra)) : 0]);

async function runCleaning() {
    if (busy) return;
    const ctx = SillyTavern.getContext();
    if (!checkReady(ctx)) return;
    const settings = getSettings();
    const chatId = ctx.getCurrentChatId();
    // Пока идёт бэкап, пользователь мог открыть другой чат: SillyTavern подменяет содержимое того же массива chat.
    const assertSameChat = () => {
        if (ctx.getCurrentChatId() !== chatId) throw new Abort('Чат сменился, очистка отменена.');
        const reason = blockedReason(ctx);
        if (reason) throw new Abort(`${reason} Очистка отменена.`);
    };

    busy = true;
    let applied = false;
    let loaderShown = false;
    let tokens = null;
    try {
        // Настройки для отчёта и для самой очистки одни и те же, поэтому вычищенные тексты берём готовыми.
        const work = JSON.parse(JSON.stringify(withNames(settings, ctx)));
        const memory = {};
        const preview = previewCleaning(ctx, settings, work, memory);
        if (!preview.touched && !preview.spare) {
            toastr.info(preview.spareFailed
                ? 'Чистить нечего, а свои данные SP Imagen взвесить не смог.'
                : 'В этом чате чистить нечего.', TITLE);
            return;
        }

        const where = ctx.groupId || settings.backupTarget === 'download' ? 'скачается файлом' : 'появится в списке чатов персонажа';
        const copyNote = note('cc-tone-ok', 'fa-floppy-disk', `<b>Вес копии: ${mb(preview.bytesBefore)}</b><br>`
            + `Перед очисткой копия чата ${where}. Она дополнительно займёт столько места в памяти устройства, пока вы её не удалите.`);
        const backupNote = {
            auto: copyNote,
            ask: `<div id="chat_cleaner_copy_note">${copyNote}</div>`,
            off: note('cc-tone-danger', 'fa-triangle-exclamation', 'Бэкап выключен: удалённое вернуть не получится.'),
        }[settings.backupMode] ?? '';
        const popup = new ctx.Popup(renderReport(preview, 'Очистить чат?', backupNote, 'cc-ask'), ctx.POPUP_TYPE.CONFIRM, '', {
            okButton: 'Очистить',
            cancelButton: 'Отмена',
            customInputs: settings.backupMode === 'ask'
                ? [{ id: 'chat_cleaner_do_backup', label: 'Сделать бэкап перед очисткой', type: 'checkbox', defaultState: true }]
                : null,
        });
        tokens = countTokensAhead(ctx, preview.cleaned, preview.changed);
        // Галочку сняли — копии не будет, и её вес больше ни к чему.
        $(popup.dlg).find('#chat_cleaner_do_backup').on('change', e => {
            $(popup.dlg).find('#chat_cleaner_copy_note').prop('hidden', !e.target.checked);
        });
        if (await popup.show() !== ctx.POPUP_RESULT.AFFIRMATIVE) return;
        assertSameChat();

        const doBackup = settings.backupMode === 'auto'
            || (settings.backupMode === 'ask' && Boolean(popup.inputResults?.get('chat_cleaner_do_backup')));

        if (doBackup) {
            let backup;
            const textAtCopy = ctx.chat.map(msg => msg?.mes);
            const notice = toastr.info('Делаю копию чата и проверяю её…', TITLE, { timeOut: 0, extendedTimeOut: 0 });
            try {
                backup = await makeBackup(ctx);
            } catch (error) {
                console.error('[ChatCleaner] backup failed', error);
                throw new Abort(`Бэкап не удался: ${error.message}. Чат не тронут.`);
            } finally {
                toastr.clear(notice);
            }
            if (backup.downloaded) {
                // Скачивание может заблокировать браузер, а узнать об этом из страницы нельзя.
                const confirmed = await ctx.callGenericPopup(
                    `<div class="cc-report cc-ask"><h3>Бэкап скачивается</h3>`
                    + note('cc-tone-ok', 'fa-download', `Это ${escapeHtml(backup.where)}.`)
                    + note('cc-tone-warn', 'fa-circle-info', 'Браузер иногда молча блокирует скачивание. Проверьте, что файл появился, и только потом продолжайте.')
                    + '</div>',
                    ctx.POPUP_TYPE.CONFIRM, '', { okButton: 'Файл сохранён, очистить', cancelButton: 'Отмена' });
                if (confirmed !== ctx.POPUP_RESULT.AFFIRMATIVE) throw new Abort('Очистка отменена. Чат не тронут.');
            } else {
                toastr.success(`Копия проверена: ${backup.where}`, TITLE);
            }
            assertSameChat();
            // Пришло или изменилось сообщение, которого нет в копии: чистить по старой копии нельзя.
            if (ctx.chat.length !== textAtCopy.length || ctx.chat.some((msg, i) => msg?.mes !== textAtCopy[i])) {
                throw new Abort('Пока делалась копия, чат изменился. Чат не тронут, нажмите «Очистить чат» ещё раз.');
            }
        }

        // Дальше чат меняется в памяти, а сохранение и пересчёт токенов могут идти долго.
        // Закрываем интерфейс, чтобы генерация, свайп или правка не вклинились до перезагрузки чата.
        document.activeElement?.blur?.();
        if (typeof ctx.showLoader === 'function') {
            ctx.showLoader();
            loaderShown = true;
        }
        // Мегабайты уже посчитаны для окна подтверждения: второй подсчёт только задержал бы очистку.
        const stats = cleanChat(ctx.chat, work, { apply: true, measure: false, recall: memory });
        applied = true;
        // После чистки свайпов, как в предпросмотре. Копия к этому моменту уже записана.
        const withSpare = preview.spare > 0;
        if (withSpare) trimSpare(ctx.chat);
        const cleaned = [...ctx.chat];
        // Дальше считаем только то, что не успели: два счёта сразу мешали бы друг другу.
        tokens.stop();
        await recountTokens(ctx, stats.changed, tokens.ready);
        assertSameChat();
        const persisted = await saveAndVerify(ctx, chatId, cleaned, withSpare);
        if (!persisted) {
            // Очищенный чат остался только в памяти. Возвращаем то, что на диске, чтобы не смешать версии.
            if (ctx.getCurrentChatId() === chatId) await ctx.reloadCurrentChat();
            applied = false;
            toastr.error('Очистка не сохранилась: SillyTavern не записал чат на диск. Открыт прежний чат, попробуйте ещё раз.', TITLE, { timeOut: 15000 });
            return;
        }
        applied = false;
        await ctx.reloadCurrentChat();
        toastr.success(`Готово: ${mb(preview.bytesBefore)} → ${mb(preview.bytesAfter)}`, TITLE);
    } catch (error) {
        if (error instanceof Abort) {
            toastr.warning(error.message, TITLE, { timeOut: 10000 });
        } else {
            console.error('[ChatCleaner] cleaning failed', error);
            toastr.error(`Очистка прервана: ${error?.message ?? error}`, TITLE, { timeOut: 10000 });
        }
        if (applied) {
            // Очищенный чат остался только в памяти. Возвращаем то, что на диске, чтобы автосохранение его не записало.
            await ctx.reloadCurrentChat().catch(e => console.error('[ChatCleaner] reload failed', e));
        }
    } finally {
        tokens?.stop();
        if (loaderShown) {
            try {
                await ctx.hideLoader();
            } catch (error) {
                console.error('[ChatCleaner] hide loader failed', error);
            }
        }
        busy = false;
    }
}

// ---------- Подкраска главной кнопки под тему ----------

/**
 * Главная кнопка подкрашивается акцентным цветом темы настолько сильно, насколько позволяет контраст подписи.
 * Одной доли на все темы нет: в тёмных темах можно 22%, а в светлой теме с серым текстом и тёмным акцентом
 * любая подкраска опускает подпись ниже 4.5:1. Цвета считает сам браузер, здесь только выбор доли.
 */
const PRIMARY_MIX_STEPS = [22, 18, 14, 10, 6, 0];
const MIN_TEXT_CONTRAST = 4.6; // норма 4.5 плюс запас на округление

let colorProbe = null;
let colorCanvas = null;

/** Любой цвет CSS (oklab, color-mix, переменные) → [r, g, b] в sRGB, как его нарисует браузер. */
function resolveColor(css) {
    colorProbe ??= Object.assign(document.createElement('div'), { hidden: true });
    if (!colorProbe.isConnected) document.body.append(colorProbe);
    colorProbe.style.backgroundColor = '';
    colorProbe.style.backgroundColor = css;
    const computed = getComputedStyle(colorProbe).backgroundColor;
    colorCanvas ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    colorCanvas.clearRect(0, 0, 1, 1);
    colorCanvas.fillStyle = computed;
    colorCanvas.fillRect(0, 0, 1, 1);
    const [r, g, b] = colorCanvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
}

function contrastRatio(a, b) {
    const lum = ([r, g, b]) => {
        const lin = v => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

function tunePrimaryFill() {
    const root = document.querySelector('.chat-cleaner-settings');
    if (!root || !CSS.supports('color', 'rgb(from red r g b / 1)')) return;
    try {
        const text = resolveColor('var(--SmartThemeBodyColor)');
        const pick = PRIMARY_MIX_STEPS.find(step => contrastRatio(text, resolveColor(
            `color-mix(in oklab, var(--SmartThemeQuoteColor) ${step}%, rgb(from var(--SmartThemeBlurTintColor) r g b / 1))`,
        )) >= MIN_TEXT_CONTRAST) ?? 0;
        root.style.setProperty('--cc-primary-mix', `${pick}%`);
    } catch (error) {
        console.warn('[ChatCleaner] primary fill tuning failed', error);
    }
}

/** Тема меняет переменные цвета на <html>: пересчитываем подкраску после каждой смены. */
function watchTheme() {
    let timer = null;
    const retune = () => { clearTimeout(timer); timer = setTimeout(tunePrimaryFill, 150); };
    new MutationObserver(retune).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    // Тема может задать цвета и своим CSS, без смены атрибутов: пересчитываем и при открытии панели.
    $(document).on('click', '.chat-cleaner-settings .inline-drawer-toggle', retune);
    tunePrimaryFill();
}

jQuery(async () => {
    try {
        const { renderExtensionTemplateAsync } = SillyTavern.getContext();
        const html = await renderExtensionTemplateAsync(FOLDER, 'settings');
        $('#extensions_settings2').append(html);
        bindSettings();
        watchSpImagen();
        watchTheme();
    } catch (error) {
        console.error(`[ChatCleaner] не удалось загрузить панель из ${FOLDER}`, error);
    }
});
