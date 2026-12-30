'use strict';

/**
 * The browser engine behind the pilot: one private Chromium (local headless, or Browserbase),
 * its live view, and the handful of things that can be done to a page. It never attaches to a
 * person's own Chrome or profile.
 */

const { setTimeout: sleep } = require('node:timers/promises');
const { chromium } = require('playwright-core');
const collect = require('./pilot/collect');
const { blockReason, startGuardProxy } = require('./pilot/guard');

const VIEWPORT = { width: 1280, height: 800 };
const FRAME_MS = 80; // about 12 frames a second
const SHOT = { format: 'jpeg', quality: 72 };
const SCALE = 1.5; // 1920x1200 frames: sharp on a very large screen

const START_PAGE = `<!doctype html><meta charset="utf-8"><title>New tab</title>
<style>html,body{height:100%;margin:0;background:#212121;color:#ececec;font:600 44px/1.3 ui-sans-serif,-apple-system,"Segoe UI",sans-serif}
body{display:grid;place-content:center;text-align:center}p{margin:14px 0 0;color:#afafaf;font:400 24px/1.6 inherit;font-family:inherit}</style>
<div>Where to?<p>Say "go to Wikipedia" or "search for lamps".</p></div>`;

/** A failure whose message is fit to show a person as it is. */
class Plain extends Error {}

const usesBrowserbase = () => !!(process.env.BROWSERBASE_API_KEY && process.env.BROWSERBASE_PROJECT_ID);

async function launchLocal(proxy) {
    const args = ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', `--force-device-scale-factor=${SCALE}`];
    const options = {
        headless: true,
        args,
        chromiumSandbox: process.getuid?.() !== 0,
        ...(proxy && { proxy: { server: proxy.url, bypass: '<-loopback>' } }),
    };
    const choices = [
        ...(process.env.CHROMIUM_PATH ? [{ executablePath: process.env.CHROMIUM_PATH }] : []),
        { channel: 'chrome' },
        {},
    ];
    let failure;
    for (const choice of choices) {
        try {
            return await chromium.launch({ ...options, ...choice });
        } catch (error) {
            failure = error;
        }
    }
    throw new Plain(`No browser could be started: ${String(failure.message).split('\n')[0]}`);
}

const capped = (promise, ms) => Promise.race([promise, sleep(ms, undefined, { ref: false })]);

class BrowserAgent {
    /** hooks: onFrame({data,w,h}), onCursor({x,y,click}), onChange(), onDialog(message) */
    constructor({ production = process.env.NODE_ENV === 'production', hooks = {} } = {}) {
        this.production = production;
        this.hooks = hooks;
        this.browser = null;
        this.page = null;
        this.cdp = null;
        this.title = '';
        this.zoomLevel = 1;
        this.lastFrame = '';
        this.pending = null;
        this.frameTimer = null;
        this.sentAt = 0;
        this.starting = null;
        this.inputs = Promise.resolve();
    }

    get isOpen() { return !!this.page; }
    get url() { return this.page && this.page.url() !== 'about:blank' ? this.page.url() : ''; }

    start() {
        this.starting ||= this.launch().catch(async (error) => {
            await this.close();
            throw error;
        });
        return this.starting;
    }

    async launch() {
        if (usesBrowserbase()) {
            const { Browserbase } = require('@browserbasehq/sdk');
            const client = new Browserbase({ apiKey: process.env.BROWSERBASE_API_KEY });
            const session = await client.sessions.create({
                projectId: process.env.BROWSERBASE_PROJECT_ID,
                browserSettings: { viewport: VIEWPORT },
            });
            this.browser = await chromium.connectOverCDP(session.connectUrl);
        } else {
            if (this.production) this.proxy = await startGuardProxy();
            this.browser = await launchLocal(this.proxy);
        }
        this.context = await this.browser.newContext({
            viewport: VIEWPORT, deviceScaleFactor: SCALE, colorScheme: 'dark', acceptDownloads: false,
        });
        if (this.production) {
            await this.context.route('**/*', async (route) => {
                const url = route.request().url();
                if (/^(data|blob|about):/.test(url) || !(await blockReason(url, true))) await route.fallback().catch(() => {});
                else await route.abort('blockedbyclient').catch(() => {});
            });
        }
        this.context.on('page', (page) => this.use(page));
        this.browser.on('disconnected', () => this.hooks.onGone?.());
        const page = await this.context.newPage();
        await this.use(page);
        await page.setContent(START_PAGE);
        this.title = 'New tab';
        await this.still();
    }

    /** Make a tab the one that is watched and driven. */
    async use(page) {
        if (this.page === page) return;
        this.page = page;
        page.on('dialog', (dialog) => {
            this.hooks.onDialog?.(dialog.message().slice(0, 200));
            (dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss()).catch(() => {});
        });
        page.on('framenavigated', (frame) => {
            if (frame === page.mainFrame() && page === this.page) this.changed();
        });
        page.on('load', () => {
            if (page !== this.page) return;
            if (this.zoomLevel !== 1) this.applyZoom().catch(() => {});
            this.changed();
            this.still();
        });
        page.on('close', () => {
            const last = this.context?.pages().at(-1);
            if (this.page === page && last) this.use(last);
        });
        const cdp = await this.context.newCDPSession(page).catch(() => null);
        if (!cdp || this.page !== page) return;
        await this.cdp?.send('Page.stopScreencast').catch(() => {});
        this.cdp = cdp;
        cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
            cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
            if (this.cdp === cdp) this.frame(data);
        });
        await cdp.send('Page.startScreencast', { ...SHOT, maxWidth: 1920, maxHeight: 1200 }).catch(() => {});
        this.changed();
    }

    async changed() {
        const page = this.page;
        const title = await page?.title().catch(() => null);
        if (page !== this.page) return;
        if (title !== null) this.title = title;
        this.hooks.onChange?.();
    }

    /** Send frames only when they differ, at most one per FRAME_MS, and never drop the last one. */
    frame(data) {
        this.pending = data;
        if (this.frameTimer) return;
        const wait = Math.max(0, FRAME_MS - (Date.now() - this.sentAt));
        this.frameTimer = setTimeout(() => {
            this.frameTimer = null;
            if (this.pending && this.pending !== this.lastFrame) {
                this.lastFrame = this.pending;
                this.sentAt = Date.now();
                this.hooks.onFrame?.({ data: this.pending, w: VIEWPORT.width, h: VIEWPORT.height });
            }
            this.pending = null;
        }, wait);
    }

    /** A page that is not moving produces no screencast frames, so take one by hand. */
    async still() {
        const shot = await this.cdp?.send('Page.captureScreenshot', SHOT).catch(() => null);
        if (shot) this.frame(shot.data);
    }

    async goto(url, signal) {
        const reason = await blockReason(url, this.production);
        if (reason) throw new Plain(reason);
        signal?.throwIfAborted();
        // Drop whatever is still loading, so it cannot land on top of the new page.
        await capped(this.cdp?.send('Page.stopLoading').catch(() => {}), 300);
        const visit = () => this.page.goto(url, { waitUntil: 'commit', timeout: 20000 });
        try {
            await visit().catch((error) => {
                signal?.throwIfAborted();
                if (!/interrupted by another navigation/.test(error.message)) throw error;
                return visit();
            });
        } catch (error) {
            signal?.throwIfAborted();
            const text = String(error.message);
            if (/ERR_ABORTED|interrupted by another navigation|Download is starting/.test(text)) return;
            if (/ERR_NAME_NOT_RESOLVED/.test(text)) throw new Plain('That web address does not exist.');
            if (/ERR_BLOCKED|ERR_TUNNEL|ERR_PROXY/.test(text)) throw new Plain('That page is blocked.');
            throw new Plain(/Timeout/.test(text) ? 'That page took too long to respond.' : 'That page could not be loaded.');
        }
        await this.settle(signal);
    }

    /** Wait until the page has loaded and gone quiet, for a couple of seconds at most. */
    async settle(signal) {
        const work = async () => {
            await sleep(120);
            await this.page?.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
            await this.page?.evaluate(() => new Promise((done) => {
                let timer = setTimeout(finish, 250);
                const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(finish, 250); });
                observer.observe(document, { subtree: true, childList: true });
                const limit = setTimeout(finish, 1200);
                function finish() { clearTimeout(limit); clearTimeout(timer); observer.disconnect(); done(); }
            })).catch(() => {});
        };
        // A slow site keeps loading on screen; the next command should not wait for it.
        await capped(work(), 3500);
        signal?.throwIfAborted();
        await capped(this.changed(), 500);
        await capped(this.still(), 800);
    }

    /** What is on the page now. */
    async snapshot() {
        for (let attempt = 0; ; attempt++) {
            try {
                const found = await this.page.evaluate(collect);
                return { url: this.page.url(), title: await this.page.title(), ...found };
            } catch (error) {
                if (attempt >= 2 || !this.page || this.page.isClosed()) throw new Plain('I could not read this page.');
                await this.page.waitForLoadState('domcontentloaded', { timeout: 4000 }).catch(() => {});
                await sleep(200);
            }
        }
    }

    async element(ref) {
        const handle = await this.page.evaluateHandle((id) => window.__dakota?.get(id) ?? null, Number(ref)).catch(() => null);
        const element = handle?.asElement();
        if (!element || !(await element.evaluate((el) => el.isConnected).catch(() => false))) {
            throw new Plain('That is no longer on the page.');
        }
        return element;
    }

    /** Show the watcher where the next click lands, and give the cursor time to glide there. */
    async point(element, signal) {
        await element.evaluate((el) => {
            const r = el.getBoundingClientRect();
            if (r.top < 60 || r.bottom > innerHeight - 20) el.scrollIntoView({ block: 'center', behavior: 'instant' });
        }).catch(() => {});
        const box = await element.boundingBox();
        if (!box) return;
        const at = (v, size) => Math.min(1, Math.max(0, v / size));
        const spot = { x: at(box.x + box.width / 2, VIEWPORT.width), y: at(box.y + box.height / 2, VIEWPORT.height) };
        this.hooks.onCursor?.({ ...spot, click: false });
        await sleep(220, undefined, { signal });
        this.hooks.onCursor?.({ ...spot, click: true });
    }

    async click(ref, signal) {
        const element = await this.element(ref);
        // Links stay in this tab, so the view follows and "go back" works.
        const leaving = await element.evaluate((el) => {
            const link = el.closest('a[href]');
            link?.removeAttribute('target');
            return !!link && /^https?:/.test(link.href) && link.href.split('#')[0] !== location.href.split('#')[0];
        });
        const page = this.page;
        const before = page.url();
        await this.point(element, signal);
        signal?.throwIfAborted();
        try {
            await element.click({ timeout: 2500, noWaitAfter: true });
        } catch (error) {
            // A slow page can time out after the click has landed: never press twice.
            if (!/click action done|scheduled navigations/.test(error.message) && page.url() === before) {
                // Covered by a banner or still animating.
                await element.evaluate((el) => el.click()).catch(() => {
                    if (page.url() === before) throw new Plain('I could not click that.');
                });
            }
        }
        if (leaving) await page.waitForURL((url) => url.href !== before, { timeout: 4000, waitUntil: 'commit' }).catch(() => {});
        await this.settle(signal);
    }

    async fill(ref, text, submit, signal) {
        const element = await this.element(ref);
        await this.point(element, signal);
        signal?.throwIfAborted();
        try {
            if (await element.evaluate((el) => el.localName === 'select')) await element.selectOption({ label: text }, { timeout: 3000 });
            else {
                await element.fill('', { timeout: 3000 });
                await element.focus();
                // Some search boxes swap themselves for a new one on focus, so type at the cursor.
                await sleep(120);
                if (await this.secretFocused()) throw new Plain('private');
                // Letter by letter so the room can watch it happen.
                if (text.length <= 60) await this.page.keyboard.type(text, { delay: 22 });
                else await this.page.keyboard.insertText(text);
            }
            if (submit) await this.page.keyboard.press('Enter');
        } catch {
            throw new Plain('I could not type there.');
        }
        await this.settle(signal);
    }

    /** True when the cursor sits in a password, card or one-time-code field. */
    async secretFocused() {
        const answers = await Promise.all(this.page.frames().map((frame) => frame.evaluate(() => {
            let el = document.activeElement;
            while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
            if (!el || el === document.body) return false;
            const hints = ['autocomplete', 'name', 'id', 'aria-label', 'placeholder'].map((a) => el.getAttribute(a) || '').join(' ');
            return el.type === 'password' || /cc-|one-time-code|passw|card.?number|cvc|cvv|security.?code|verification.?code/i.test(hints);
        }).catch(() => false)));
        return answers.includes(true);
    }

    async press(key, signal) {
        await this.page.keyboard.press(key);
        await this.settle(signal);
    }

    async type(text, signal) {
        await this.page.keyboard.type(text, { delay: text.length <= 60 ? 22 : 0 });
        await this.settle(signal);
    }

    async scroll(to, signal) {
        if (to === 'top' || to === 'bottom') {
            await this.page.evaluate((end) => scrollTo({ top: end ? document.documentElement.scrollHeight : 0, behavior: 'smooth' }), to === 'bottom');
        } else {
            await this.page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
            // Eased steps, so it glides rather than jumps.
            const total = (to === 'up' ? -1 : 1) * VIEWPORT.height * 0.75;
            const steps = [0.07, 0.13, 0.18, 0.2, 0.17, 0.12, 0.08, 0.05];
            for (const share of steps) {
                signal?.throwIfAborted();
                await this.page.mouse.wheel(0, total * share);
                await sleep(30);
            }
        }
    }

    async history(direction, signal) {
        const page = this.page;
        const before = page.url();
        const options = { waitUntil: 'commit', timeout: 10000 };
        const response = await (direction === 'back' ? this.page.goBack(options) : this.page.goForward(options)).catch(() => null);
        if (!response && this.page.url() === before) {
            // A tab that a site opened has nothing behind it: close it to return.
            if (direction !== 'back' || this.context.pages().length < 2) throw new Plain(`There is no page to go ${direction} to.`);
            await page.close();
        }
        await this.settle(signal);
    }

    async reload(signal) {
        await this.page.reload({ waitUntil: 'commit', timeout: 20000 }).catch(() => { throw new Plain('The page would not reload.'); });
        await this.settle(signal);
    }

    applyZoom() {
        return this.page.evaluate((z) => { document.documentElement.style.zoom = z; }, this.zoomLevel);
    }

    async zoom(dir) {
        this.zoomLevel = dir === 'reset' ? 1 : Math.min(2.5, Math.max(0.6, this.zoomLevel * (dir === 'in' ? 1.25 : 0.8)));
        await this.applyZoom();
        await this.still();
    }

    /** The person's own clicks and keys on the live view, one at a time and in order. */
    input(event) {
        this.inputs = this.inputs.then(async () => {
            if (!this.page) return;
            const { mouse, keyboard } = this.page;
            const clamp = (v) => Math.min(1, Math.max(0, Number(v) || 0));
            if (event.type === 'click') await mouse.click(clamp(event.x) * VIEWPORT.width, clamp(event.y) * VIEWPORT.height);
            else if (event.type === 'scroll') await mouse.wheel(0, Number(event.dy) || 0);
            else if (event.type === 'type') await keyboard.type(String(event.text || '').slice(0, 2000));
            else if (event.type === 'key') await keyboard.press(String(event.key));
        }).catch(() => {});
        return this.inputs;
    }

    async close() {
        const { browser, proxy } = this;
        this.browser = this.context = this.page = this.cdp = this.proxy = null;
        this.starting = null;
        this.lastFrame = '';
        this.zoomLevel = 1;
        clearTimeout(this.frameTimer);
        this.frameTimer = this.pending = null;
        await browser?.close().catch(() => {});
        proxy?.close();
    }
}

module.exports = { BrowserAgent, Plain, VIEWPORT, usesBrowserbase };
