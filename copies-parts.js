// Общие мелочи окон с копиями: слова, вес и сборка элементов.
import { dayText, timeOf } from './copies.js';

export const weight = bytes => {
    if (!bytes) return '0 КБ';
    if (bytes < 1048576) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
    return bytes < 1073741824 ? `${(bytes / 1048576).toFixed(1)} МБ` : `${(bytes / 1073741824).toFixed(2)} ГБ`;
};
export const total = items => items.reduce((sum, item) => sum + item.bytes, 0);

/** «от 23 октября (1)» — для названия строки и для ссылок на неё из соседних. */
export function dateOf(item) {
    if (item.kind === 'maybe') return `«${item.name}»`;
    const date = new Date(timeOf(item));
    if (item.kind === 'auto') return `от ${dayText(date)}, ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
    return `от ${dayText(date)}${item.number ? ` (${item.number})` : ''}`;
}
export const titleOf = item => (item.kind === 'maybe' ? item.name : `${item.kind === 'auto' ? 'Бэкап' : 'Копия'} ${dateOf(item)}`);

export const make = (tag, className = '', text = '') => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
};
export const icon = name => {
    const node = make('i', `fa-solid ${name}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
};
export function button(iconName, text, onClick) {
    const node = make('button', 'menu_button cc-btn');
    node.type = 'button';
    node.append(icon(iconName), make('span', '', text));
    node.addEventListener('click', onClick);
    return node;
}
