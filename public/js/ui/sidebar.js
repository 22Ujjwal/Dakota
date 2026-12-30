/* History list grouped by date, with rename, pin, export and delete. */
import { $, el, icon, iconButton, menu } from './dom.js';

let api = {};
let renaming = null;

export function initSidebar(handlers) { api = handlers; }

export function groupOf(ts) {
  const day = (d) => new Date(d).setHours(0, 0, 0, 0);
  const days = Math.round((day(Date.now()) - day(ts)) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days <= 7) return 'Previous 7 days';
  if (days <= 30) return 'Previous 30 days';
  return new Date(ts).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

export function drawHistory(chats, currentId, busyId) {
  const box = $('#history');
  if (renaming && box.contains(document.activeElement)) return;
  const out = [];
  let group = '';
  const sorted = [...chats].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updated - a.updated);
  for (const chat of sorted) {
    const g = chat.pinned ? 'Pinned' : groupOf(chat.updated);
    if (g !== group) { group = g; out.push(el('h2', {}, g)); }
    const row = el('div', { class: `row${chat.id === currentId ? ' active' : ''}${chat.id === busyId ? ' busy' : ''}` });
    if (renaming === chat.id) {
      const field = el('input', { 'aria-label': 'Chat name', value: chat.title });
      const done = (save) => { if (renaming !== chat.id) return; renaming = null; if (save && field.value.trim()) api.rename(chat, field.value.trim()); else api.redraw(); };
      field.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
      field.onblur = () => done(true);
      row.append(field);
      queueMicrotask(() => { field.focus(); field.select(); });
    } else {
      row.append(
        el('button', { type: 'button', class: 'title', 'aria-current': chat.id === currentId ? 'page' : null, onclick: () => api.open(chat.id), ondblclick: () => { renaming = chat.id; api.redraw(); } }, chat.title),
        iconButton('dots', `Options for ${chat.title}`, (e) => menu(e.currentTarget, [
          { label: 'Rename', icon: 'edit', run: () => { renaming = chat.id; api.redraw(); } },
          { label: chat.pinned ? 'Unpin' : 'Pin', icon: 'pin', run: () => api.pin(chat) },
          { label: 'Export as Markdown', icon: 'download', run: () => api.exportChat(chat) },
          null,
          { label: 'Delete', icon: 'trash', danger: true, run: () => api.remove(chat) },
        ]), 'small more'),
      );
    }
    out.push(row);
  }
  box.replaceChildren(...out);
}
