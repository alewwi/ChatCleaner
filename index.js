import { cleanChat, DEFAULT_SETTINGS, freeName } from './cleaner.js';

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

function renderRules() {
    const settings = getSettings();
    const list = $('#chat_cleaner_rules').empty();
    settings.rules.forEach((rule, index) => {
        const row = $(`
            <div class="chat-cleaner-rule">
                <input type="checkbox" class="chat-cleaner-enabled" title="Правило включено">
                <input type="text" class="text_pole chat-cleaner-marker" placeholder="<тег>, [МЕТКА], {{макрос}}, ::БЛОК_START::">
                <select class="text_pole chat-cleaner-mode">
                    <option value="whole">Весь блок</option>
                    <option value="code">Только код</option>
                </select>
                <div class="menu_button fa-solid fa-trash-can" title="Удалить правило"></div>
            </div>`);
        row.find('.chat-cleaner-enabled').prop('checked', rule.enabled !== false)
            .on('change', e => { rule.enabled = e.target.checked; save(); });
        row.find('.chat-cleaner-marker').val(rule.marker ?? '')
            .on('input', e => { rule.marker = e.target.value; save(); });
        row.find('.chat-cleaner-mode').val(rule.mode === 'code' ? 'code' : 'whole')
            .on('change', e => { rule.mode = e.target.value; save(); });
        row.find('.fa-trash-can').on('click', () => {
            settings.rules.splice(index, 1);
            save();
            renderRules();
        });
        list.append(row);
    });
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
        })
        .on('change blur', e => { e.target.value = settings[key]; });
}

function bindSettings() {
    const settings = getSettings();
    bindCount('#chat_cleaner_keep_last', settings, 'keepLast');
    bindCount('#chat_cleaner_spaces_keep_last', settings, 'spacesKeepLast');
    $('#chat_cleaner_swipes').prop('checked', settings.cleanSwipes).on('change', e => {
        settings.cleanSwipes = e.target.checked;
        save();
    });
    $('#chat_cleaner_backup_mode').val(settings.backupMode).on('change', e => {
        settings.backupMode = e.target.value;
        save();
    });
    $('#chat_cleaner_backup_target').val(settings.backupTarget).on('change', e => {
        settings.backupTarget = e.target.value;
        save();
    });
    $('#chat_cleaner_strip_html').prop('checked', settings.stripHtml).on('change', e => {
        settings.stripHtml = e.target.checked;
        save();
    });
    $('#chat_cleaner_collapse_spaces').prop('checked', settings.collapseSpaces).on('change', e => {
        settings.collapseSpaces = e.target.checked;
        save();
    });
    $('#chat_cleaner_keep_names').prop('checked', settings.keepNames).on('change', e => {
        settings.keepNames = e.target.checked;
        save();
    });
    $('#chat_cleaner_protected').val(settings.protectedBlocks).on('input', e => {
        settings.protectedBlocks = e.target.value;
        save();
    });
    $('#chat_cleaner_add_rule').on('click', () => {
        getSettings().rules.push({ marker: '', mode: 'whole', enabled: true });
        save();
        renderRules();
        $('#chat_cleaner_rules .chat-cleaner-marker').last().trigger('focus');
    });
    $('#chat_cleaner_analyze').on('click', () => analyze());
    $('#chat_cleaner_run').on('click', () => runCleaning());
    renderRules();
}

// ---------- Отчёт ----------

function renderReport(stats, title) {
    const rows = [];
    const row = (label, value) => rows.push(`<tr><td>${label}</td><td>${value}</td></tr>`);
    row('Сообщений в чате', stats.messages);
    row('Нетронутые последние (блоки)', stats.messages - stats.keepFrom);
    row('Нетронутые последние (пробелы)', stats.messages - stats.spacesKeepFrom);
    row('Сообщений изменится', stats.touched);
    row('Свайпов удалится', stats.swipes);
    if (stats.swipeFixes) row('Сбитых указателей свайпа починится', stats.swipeFixes);
    for (const [label, count] of Object.entries(stats.blocks)) row(`Блоков ${escapeHtml(label)} изменится`, count);
    row('HTML-тегов снимется', stats.htmlTags);
    row('Лишних пробелов уберётся', stats.spaces);
    row('Размер', `${mb(stats.bytesBefore)} → ${mb(stats.bytesAfter)}`);

    const warnings = [];
    if (stats.swipeSkipped) {
        warnings.push(`В ${stats.swipeSkipped} сообщ. не нашёлся свайп, совпадающий с текстом. Их свайпы оставлены как есть.`);
    }
    if (stats.conflicts.length) {
        warnings.push(`Правила ${stats.conflicts.map(escapeHtml).join(', ')} пропущены: эти блоки в списке защищённых.`);
    }
    if (stats.protectedSkipped) {
        warnings.push(`В ${stats.protectedSkipped} сообщ. очистка задела бы защищённый блок. Эти сообщения оставлены как есть.`);
    }
    return `
        <div class="chat-cleaner-report">
            <h3>${title}</h3>
            <table>${rows.join('')}</table>
            ${warnings.map(w => `<p class="chat-cleaner-warn">${w}</p>`).join('')}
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
    const response = character
        ? await postJson(ctx, '/api/chats/get', { ch_name: character.name, file_name: chatId, avatar_url: character.avatar })
        : await postJson(ctx, '/api/chats/group/get', { id: chatId });
    if (!response.ok) return null;
    const data = await response.json();
    return Array.isArray(data) ? data.slice(1) : null;
}

/** Имена чатов персонажа без .jsonl, или null, если список получить не удалось. */
async function characterChatNames(ctx, character) {
    try {
        const response = await postJson(ctx, '/api/characters/chats', { avatar_url: character.avatar });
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
    const header = { chat_metadata: { ...(ctx.chatMetadata ?? {}) }, user_name: 'unused', character_name: 'unused' };
    return [header, ...ctx.chat].map(item => JSON.stringify(item));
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
    const base = `${chatId} - backup ${today()}`;
    if (isGroup || settings.backupTarget === 'download') {
        // Одинаковые имена при скачивании браузер нумерует сам.
        downloadJsonl(base, lines);
        return { where: `файл «${base}.jsonl»`, downloaded: true };
    }

    const name = await freeBackupName(ctx, character, base);
    // Тело собираем из готовых строк: повторный разбор 50 МБ JSON только тратил бы время.
    const body = `{"ch_name":${JSON.stringify(character.name)},"file_name":${JSON.stringify(name)},`
        + `"avatar_url":${JSON.stringify(character.avatar)},"force":true,"chat":[${lines.join(',')}]}`;
    const saved = await postJson(ctx, '/api/chats/save', body);
    if (!saved.ok) throw new Error(`не удалось сохранить бэкап (${saved.status})`);
    return { where: `чат «${name}» в списке чатов персонажа`, downloaded: false };
}

/**
 * Сохраняет открытый чат и проверяет, что на диске он совпадает с памятью.
 * SillyTavern ждёт уже идущее сохранение всего секунду, а потом молча выходит, ничего не записав.
 * Большой чат пишется дольше секунды, поэтому повторяем, пока запись не подтвердится.
 */
async function saveAndVerify(ctx, chatId) {
    const character = ctx.groupId ? null : ctx.characters[ctx.characterId];
    for (let attempt = 0; attempt < 6; attempt++) {
        if (ctx.getCurrentChatId() !== chatId) return false;
        // Отпечаток берём перед сохранением: расширения могут законно поменять сообщение и после очистки.
        const expected = SillyTavern.getContext().chat.map(fingerprint);
        await ctx.saveChat();
        const onDisk = await readChatFromDisk(ctx, chatId, character);
        if (onDisk && onDisk.length === expected.length && onDisk.every((msg, i) => fingerprint(msg) === expected[i])) {
            return true;
        }
        await sleep(1500);
    }
    return false;
}

// ---------- Запуск ----------

/** Причина, по которой сейчас чистить нельзя, или null. */
function blockedReason(ctx) {
    if (!ctx.getCurrentChatId() || !Array.isArray(ctx.chat) || !ctx.chat.length) return 'Сначала откройте чат.';
    if ($('#mes_stop').is(':visible')) return 'Дождитесь окончания генерации.';
    const swipeState = ctx.swipe?.state?.();
    if (swipeState && swipeState !== 'none') return 'Дождитесь окончания свайпа.';
    if (document.querySelector('#chat .edit_textarea')) return 'Сначала закончите редактирование сообщения.';
    return null;
}

function checkReady(ctx) {
    const reason = blockedReason(ctx);
    if (reason) toastr.warning(reason, TITLE);
    return !reason;
}

async function analyze() {
    if (busy) return;
    const ctx = SillyTavern.getContext();
    if (!checkReady(ctx)) return;
    const stats = cleanChat(ctx.chat, withNames(getSettings(), ctx), { apply: false });
    const title = stats.touched ? 'Что будет удалено' : 'Чистить нечего';
    await ctx.callGenericPopup(renderReport(stats, title), ctx.POPUP_TYPE.TEXT, '', { wide: false });
}

/**
 * Настройки плюс имена персонажей и персоны, если включено «Не трогать двойные пробелы в именах».
 * В имени бывает настоящий двойной пробел, а некоторые расширения ищут персонажа по точному имени.
 */
function withNames(settings, ctx) {
    if (!settings.keepNames) return settings;
    const names = [ctx.name1, ctx.name2, ...(ctx.characters ?? []).map(character => character?.name)];
    return { ...settings, keepPhrases: names.filter(name => typeof name === 'string') };
}

/**
 * Пересчитывает счётчик токенов у изменённых сообщений. SillyTavern хранит число в extra.token_count
 * и сам пересчитывает его только при генерации и правке, так что после очистки висела бы старая цифра.
 * Считает так же, как SillyTavern: размышления плюс текст сообщения.
 */
async function recountTokens(ctx, indexes) {
    if (!indexes?.length || typeof ctx.getTokenCountAsync !== 'function') return;
    const targets = indexes.filter(i => ctx.chat[i]?.extra && ctx.chat[i].extra.token_count !== undefined);
    if (!targets.length) return;
    const notice = targets.length > 20 ? toastr.info(`Пересчитываю токены: ${targets.length} сообщ.`, TITLE, { timeOut: 0 }) : null;
    try {
        for (const i of targets) {
            const message = ctx.chat[i];
            try {
                message.extra.token_count = await ctx.getTokenCountAsync((message.extra.reasoning || '') + (message.mes || ''), 0);
            } catch (error) {
                // Без числа SillyTavern просто не покажет счётчик — это лучше, чем старая цифра.
                console.warn('[ChatCleaner] token recount failed', i, error);
                delete message.extra.token_count;
            }
        }
    } finally {
        if (notice) toastr.clear(notice);
    }
}

/** Отмена очистки с сообщением пользователю. */
class Abort extends Error {}

/**
 * То, что меняет очистка: текст, число свайпов и копия текста для показа.
 * swipe_info не берём: SillyTavern сам достраивает его при загрузке.
 */
const fingerprint = msg => JSON.stringify([msg?.mes, msg?.swipes?.length ?? 0, msg?.extra?.display_text ?? '']);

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
    try {
        const preview = cleanChat(ctx.chat, withNames(settings, ctx), { apply: false });
        if (!preview.touched) {
            toastr.info('В этом чате чистить нечего.', TITLE);
            return;
        }

        const backupNote = {
            auto: '<p>Перед очисткой будет сделан бэкап.</p>',
            ask: '',
            off: '<p class="chat-cleaner-warn">Бэкапы отключены: удалённое вернуть не получится.</p>',
        }[settings.backupMode] ?? '';
        const popup = new ctx.Popup(renderReport(preview, 'Очистить чат?') + backupNote, ctx.POPUP_TYPE.CONFIRM, '', {
            okButton: 'Очистить',
            cancelButton: 'Отмена',
            customInputs: settings.backupMode === 'ask'
                ? [{ id: 'chat_cleaner_do_backup', label: 'Сделать бэкап перед очисткой', type: 'checkbox', defaultState: true }]
                : null,
        });
        if (await popup.show() !== ctx.POPUP_RESULT.AFFIRMATIVE) return;
        assertSameChat();

        const doBackup = settings.backupMode === 'auto'
            || (settings.backupMode === 'ask' && Boolean(popup.inputResults?.get('chat_cleaner_do_backup')));

        if (doBackup) {
            let backup;
            try {
                backup = await makeBackup(ctx);
            } catch (error) {
                console.error('[ChatCleaner] backup failed', error);
                throw new Abort(`Бэкап не удался: ${error.message}. Чат не тронут.`);
            }
            if (backup.downloaded) {
                // Скачивание может заблокировать браузер, а узнать об этом из страницы нельзя.
                const confirmed = await ctx.callGenericPopup(
                    `<p>Бэкап скачивается как ${escapeHtml(backup.where)}.</p><p>Убедитесь, что файл сохранился, и только потом продолжайте.</p>`,
                    ctx.POPUP_TYPE.CONFIRM, '', { okButton: 'Файл сохранён, очистить', cancelButton: 'Отмена' });
                if (confirmed !== ctx.POPUP_RESULT.AFFIRMATIVE) throw new Abort('Очистка отменена. Чат не тронут.');
            } else {
                toastr.success(`Бэкап: ${backup.where}`, TITLE);
            }
            assertSameChat();
        }

        const stats = cleanChat(ctx.chat, withNames(settings, ctx), { apply: true });
        applied = true;
        await recountTokens(ctx, stats.changed);
        assertSameChat();
        const persisted = await saveAndVerify(ctx, chatId);
        if (!persisted) {
            // Очищенный чат остался только в памяти. Возвращаем то, что на диске, чтобы не смешать версии.
            if (ctx.getCurrentChatId() === chatId) await ctx.reloadCurrentChat();
            applied = false;
            toastr.error('Очистка не сохранилась: SillyTavern не записал чат на диск. Открыт прежний чат, попробуйте ещё раз.', TITLE, { timeOut: 15000 });
            return;
        }
        applied = false;
        await ctx.reloadCurrentChat();
        toastr.success(`Готово: ${mb(stats.bytesBefore)} → ${mb(stats.bytesAfter)}`, TITLE);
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
        busy = false;
    }
}

jQuery(async () => {
    try {
        const { renderExtensionTemplateAsync } = SillyTavern.getContext();
        const html = await renderExtensionTemplateAsync(FOLDER, 'settings');
        $('#extensions_settings2').append(html);
        bindSettings();
    } catch (error) {
        console.error(`[ChatCleaner] не удалось загрузить панель из ${FOLDER}`, error);
    }
});
