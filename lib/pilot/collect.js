'use strict';

/**
 * Runs inside the page (Playwright serialises it), so everything it needs is declared within it.
 * Lists the controls worth acting on and keeps them in window.__dakota so a ref can be turned back into a node.
 */
module.exports = function collect() {
    const registry = (window.__dakota = new Map());
    const items = [];
    const clean = (s, max = 100) => {
        const t = String(s || '').replace(/\s+/g, ' ').trim();
        return t.length > max ? t.slice(0, max - 1) + '…' : t;
    };
    const SECRET = /passw|card.?(number|no\b)|cc-|cc.?(num|csc|exp)|cvc|cvv|security.?code|one-time-code|verification.?code|(two|2).?factor|(?<![a-z])otp(?![a-z])/i;
    const PERSONAL = /e-?mail|phone|\btel\b|address|first.?name|last.?name|full.?name|birth|\bssn\b|passport|postal|zip.?code/i;
    const ROLES = /^(button|link|textbox|searchbox|combobox|checkbox|radio|switch|tab|menuitem\w*|option|slider|spinbutton)$/;
    const RESULT = '.titleline > a, a.result__a, li.b_algo h2 a, .mw-search-result-heading a, a#video-title, a[data-testid="result-title-a"]';

    const roleOf = (el, style) => {
        const explicit = (el.getAttribute('role') || '').split(' ')[0];
        const tag = el.localName;
        if (ROLES.test(explicit)) return explicit;
        if (tag === 'a') return el.hasAttribute('href') || el.hasAttribute('onclick') ? 'link' : '';
        if (tag === 'button' || tag === 'summary') return 'button';
        if (tag === 'input') {
            const map = { button: 'button', submit: 'button', reset: 'button', image: 'button', file: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider', search: 'searchbox', hidden: '' };
            return el.type in map ? map[el.type] : 'textbox';
        }
        if (tag === 'textarea') return 'textbox';
        if (tag === 'select') return 'combobox';
        if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return 'textbox';
        const clickable = el.hasAttribute('onclick') || (style.cursor === 'pointer' && el.parentElement && getComputedStyle(el.parentElement).cursor !== 'pointer');
        if (clickable && tag !== 'label' && tag !== 'body' && (el.textContent || '').trim().length <= 80 && !el.querySelector('a[href],button,input,select,textarea')) return 'button';
        return '';
    };
    const nameOf = (el) => {
        const aria = clean(el.getAttribute('aria-label'));
        if (aria) return aria;
        const label = el.labels && el.labels[0];
        if (label && clean(label.textContent)) return clean(label.textContent);
        if (el.localName === 'input' && /^(submit|button|reset)$/.test(el.type)) return clean(el.value) || el.type;
        if (/^(input|textarea|select)$/.test(el.localName)) return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name'));
        const img = el.querySelector('img[alt]:not([alt=""])');
        return clean(el.innerText) || clean((img && img.getAttribute('alt')) || el.getAttribute('title') || (el.querySelector('svg title') || {}).textContent);
    };
    const hintsOf = (el, name) => ['type', 'autocomplete', 'name', 'id', 'placeholder'].map((a) => el.getAttribute(a) || '').join(' ') + ' ' + name;

    const walk = (el, region) => {
        if (items.length >= 1200 || /^(script|style|noscript|template|svg|iframe|option)$/i.test(el.localName)) return;
        const style = getComputedStyle(el);
        if (style.display === 'none' || el.getAttribute('aria-hidden') === 'true') return;
        if (/^(nav|header|footer|aside)$/.test(el.localName) || /^(navigation|banner|contentinfo)$/.test(el.getAttribute('role') || '')) region = 'chrome';
        const role = roleOf(el, style);
        if (role) {
            const rect = el.getBoundingClientRect();
            if (rect.width > 1 && rect.height > 1 && rect.right + scrollX > 0 && rect.bottom + scrollY > 0
                && el.checkVisibility({ checkOpacity: !/^(checkbox|radio)$/.test(role), checkVisibilityCSS: true })) {
                const name = nameOf(el);
                if (name || role !== 'link') {
                    const id = items.length + 1;
                    const field = /^(input|textarea|select)$/.test(el.localName);
                    const item = {
                        ref: id, role, name,
                        inView: rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth,
                        region: region || undefined,
                    };
                    if (field && !/^(checkbox|radio|submit|button)$/.test(el.type) && (el.type === 'password' || SECRET.test(hintsOf(el, name)))) item.secret = true;
                    else if (field && el.value) item.value = clean(el.value, 60);
                    if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
                    if (el.checked) item.checked = true;
                    if (field && (el.type === 'search' || /search|\bq\b/i.test(hintsOf(el, name)) || role === 'searchbox' || el.closest('[role=search]'))
                        && /^(textbox|searchbox|combobox)$/.test(role) && el.localName !== 'select') item.search = true;
                    // A form that carries a person's details or changes something on the server.
                    const form = el.form || el.closest('form');
                    if (form && !form.closest('[role=search]')) {
                        const fields = [...form.querySelectorAll('input:not([type=hidden]):not([type=search]),textarea')];
                        const personal = fields.some((f) => f.value && PERSONAL.test(hintsOf(f, '') + ' ' + ((f.labels && f.labels[0] && f.labels[0].textContent) || '')));
                        const submits = el.type === 'submit' || el.type === 'image' || (el.localName === 'button' && (el.getAttribute('type') || 'submit') === 'submit');
                        if (personal) item.personal = true;
                        if (submits && (personal || (form.method === 'post' && fields.length > 0))) item.sends = true;
                    }
                    if (el.localName === 'a') {
                        if (el.matches(RESULT)) item.rank = 3;
                        else if (region !== 'chrome' && (el.closest('h1,h2,h3') || el.querySelector('h1,h2,h3'))) item.rank = 2;
                        else if (region !== 'chrome' && name.length >= 25) item.rank = 1;
                    }
                    registry.set(id, el);
                    items.push(item);
                }
            }
        }
        const children = el.shadowRoot ? el.shadowRoot.children : el.children;
        for (const child of children) walk(child, region);
    };
    if (document.body) walk(document.body, '');

    const main = document.querySelector('main, article, [role=main]') || document.body;
    let text = (main && main.innerText) || '';
    if (text.trim().length < 200) text = (document.body && document.body.innerText) || '';
    return {
        items,
        text: text.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim().slice(0, 6000),
        scroll: { y: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight },
    };
};
