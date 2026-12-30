export const $ = (sel, root = document) => root.querySelector(sel);
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}

const PATHS = {
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
  compose: '<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M18.4 3.6a2 2 0 0 1 2.8 2.8L12.5 15 9 16l1-3.5z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  micOff: '<path d="M9 9v2a3 3 0 0 0 5 2.2M15 9.5V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.4 2.3M12 18v3M4 4l16 16"/>',
  wave: '<path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="3"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  edit: '<path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4z"/>',
  retry: '<path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/>',
  speaker: '<path d="M4 9.5v5h4l5 4.5v-14L8 9.5z"/><path d="M16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/>',
  up: '<path d="M7 11v9H4v-9zM7 11l4-8a2.5 2.5 0 0 1 2.5 2.8L13 9h5.5a2 2 0 0 1 2 2.4l-1.4 7a2 2 0 0 1-2 1.6H7"/>',
  down: '<path d="M17 13V4h3v9zM17 13l-4 8a2.5 2.5 0 0 1-2.5-2.8L11 15H5.500a2 2 0 0 1-2-2.400l1.4-7a2 2 0 0 1 2-1.600H17"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  left: '<path d="m14 7-5 5 5 5"/>',
  right: '<path d="m10 7 5 5-5 5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  dots: '<circle cx="5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="19" cy="12" r="1.2" fill="currentColor"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  expand: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
  camera: '<path d="M4 8h3l2-2.500h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.500"/>',
  screen: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
  clip: '<path d="m19 11-7.500 7.500a4.500 4.500 0 0 1-6.400-6.400l8-8a3 3 0 0 1 4.300 4.300l-8 8a1.500 1.500 0 0 1-2.200-2.200L14.500 7"/>',
  globe: '<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c5 5 5 12 0 17-5-5-5-12 0-17"/>',
  cursor: '<path d="m5 4 14 7-6 1.500L10.500 19z"/>',
  gear: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  file: '<path d="M7 3h7l5 5v13H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM14 3v5h5"/>',
  share: '<path d="M12 15V4M8 8l4-4 4 4M5 13v6h14v-6"/>',
  ghost: '<path d="M6 20V10a6 6 0 0 1 12 0v10l-3-2-3 2-3-2z"/><path d="M10 10.500h.01M14 10.500h.01"/>',
  play: '<path d="M8 5.500v13l11-6.500z"/>',
  quote: '<path d="M9 14 4 9l5-5M4 9h9a7 7 0 0 1 7 7v4"/>',
};

export const icon = (name, size = 20) =>
  `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;

export function iconButton(name, label, onClick, cls = '') {
  return el('button', { type: 'button', class: `ib ${cls}`, 'aria-label': label, title: label, html: icon(name), onclick: onClick });
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = el('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text; document.body.append(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  }
}

export function download(name, data, type = 'text/plain') {
  const url = data.startsWith?.('data:') ? data : URL.createObjectURL(new Blob([data], { type }));
  el('a', { href: url, download: name }).click();
  if (!data.startsWith?.('data:')) setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const host = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return String(url); } };

let toastTimer;
let toastDone;
export function toast(message, { action, onAction, onExpire, ms = 4000 } = {}) {
  const box = $('#toast');
  clearTimeout(toastTimer);
  toastDone?.();
  toastDone = onExpire;
  box.replaceChildren(el('span', {}, message));
  if (action) box.append(el('button', { type: 'button', onclick: () => { toastDone = null; box.hidden = true; onAction?.(); } }, action));
  box.hidden = false;
  toastTimer = setTimeout(() => { box.hidden = true; toastDone?.(); toastDone = null; }, ms);
}

let openMenu;
export function closeMenu() { openMenu?.remove(); openMenu = null; }
/* items: {label, icon, run, hint, checked} | null (divider) */
export function menu(anchor, items) {
  const was = openMenu?.anchor === anchor;
  closeMenu();
  if (was) return;
  const box = el('div', { class: 'menu', role: 'menu' });
  for (const item of items) {
    if (!item) { box.append(el('hr')); continue; }
    box.append(el('button', {
      type: 'button', role: 'menuitem', class: item.danger ? 'danger' : '',
      onclick: (e) => { e.stopPropagation(); closeMenu(); item.run(); },
      html: `${item.icon ? icon(item.icon, 18) : ''}<span>${item.label}</span>${item.checked ? icon('check', 16) : item.hint ? `<kbd>${item.hint}</kbd>` : ''}`,
    }));
  }
  document.body.append(box);
  const a = anchor.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const x = Math.min(Math.max(8, a.left), innerWidth - b.width - 8);
  const y = a.bottom + b.height + 8 > innerHeight ? a.top - b.height - 6 : a.bottom + 6;
  Object.assign(box.style, { left: `${x}px`, top: `${Math.max(8, y)}px` });
  box.anchor = anchor;
  openMenu = box;
  box.querySelector('button')?.focus({ preventScroll: true });
}
document.addEventListener('pointerdown', (e) => {
  if (openMenu && !openMenu.contains(e.target) && !openMenu.anchor.contains(e.target)) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (!openMenu) return;
  if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const list = [...openMenu.querySelectorAll('button')];
    list[(list.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
  }
}, true);
