'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createPilot } = require('../lib/pilot');
const { parseCommand, bestMatch, nthResult } = require('../lib/pilot/commands');
const { blockReason, isPrivate, startGuardProxy } = require('../lib/pilot/guard');

const PAGE = `<!doctype html><title>Fixture</title>
<h2><a href="#one">The first headline on this page</a></h2>
<h2><a href="#two">The second headline on this page</a></h2>
<button onclick="document.title='Deleted'">Delete account</button>
<button onclick="document.title='Pricing'">See pricing</button>
<div style="height:3000px"></div>`;

let server;
let base;
test.before(async () => {
    server = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE));
    await new Promise((resolve) => server.listen(4312, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:4312/';
});
test.after(() => {
    server.closeAllConnections();
    server.close();
});

function harness(llm, options = {}) {
    const events = [];
    const waiting = [];
    const pilot = createPilot({
        llm, production: false, ...options,
        emit: (name, payload) => {
            events.push([name, payload]);
            waiting.filter((w) => w.name === name).forEach((w) => w.resolve(payload));
        },
    });
    return {
        pilot,
        events,
        next: (name) => new Promise((resolve) => waiting.push({ name, resolve })),
        state: () => events.filter(([n]) => n === 'pilot:state').at(-1)[1],
    };
}

test('common commands are understood without a model', () => {
    assert.deepStrictEqual(parseCommand('Scroll down.'), [{ type: 'scroll', to: 'down' }]);
    assert.deepStrictEqual(parseCommand('can you go back please'), [{ type: 'back' }]);
    assert.deepStrictEqual(parseCommand('open example dot com'), [{ type: 'goto', url: 'https://example.com' }]);
    assert.deepStrictEqual(parseCommand('open the second one'), [{ type: 'result', n: 2 }]);
    assert.deepStrictEqual(parseCommand('search for rock and roll'), [{ type: 'search', query: 'rock and roll' }]);
    assert.strictEqual(parseCommand('go to hacker news and open the third link').length, 2);
    assert.match(parseCommand('search lamps on amazon')[0].url, /amazon\.com\/s\?k=lamps/);
    assert.deepStrictEqual(parseCommand('type hello there and press enter'), [{ type: 'type', text: 'hello there', submit: true }]);
    assert.strictEqual(parseCommand('which of these is the cheapest'), null);
});

test('spoken labels match elements loosely', () => {
    const items = [
        { name: 'Sign in', role: 'link', inView: true },
        { name: 'See our pricing plans', role: 'link', inView: true },
        { name: 'A long story headline about things', role: 'link', rank: 2 },
    ];
    assert.strictEqual(bestMatch('the pricing link', items).name, 'See our pricing plans');
    assert.strictEqual(bestMatch('sign in button', items).name, 'Sign in');
    assert.strictEqual(bestMatch('delete everything', items), null);
    assert.strictEqual(nthResult(1, items).name, 'A long story headline about things');
});

test('a consequential click waits for a yes', { timeout: 60000 }, async () => {
    const h = harness();
    try {
        await h.pilot.open(base);
        let asked = h.next('pilot:ask');
        let said = h.pilot.say('click delete account');
        const ask = await asked;
        assert.strictEqual(ask.kind, 'approve');
        h.pilot.answer(ask.id, false);
        assert.strictEqual((await said).ok, false);
        assert.strictEqual(h.state().title, 'Fixture');

        assert.strictEqual((await h.pilot.say('click pricing')).ok, true);
        assert.strictEqual(h.state().title, 'Pricing');

        asked = h.next('pilot:ask');
        said = h.pilot.say('click delete account');
        await asked;
        await h.pilot.say('yes');
        assert.strictEqual((await said).ok, true);
        assert.strictEqual(h.state().title, 'Deleted');
        assert.ok(h.events.some(([n, p]) => n === 'pilot:cursor' && p.click));
        assert.ok(h.events.some(([n, p]) => n === 'pilot:frame' && p.data.length > 100));
    } finally {
        await h.pilot.close();
    }
});

test('a new command interrupts one that is still thinking, and run reports its sources', { timeout: 60000 }, async () => {
    let hang = true;
    const llm = { chat: () => (hang ? new Promise(() => {}) : Promise.resolve('{"action":"done","answer":"Two headlines."}')) };
    const h = harness(llm);
    try {
        await h.pilot.open(base);
        const slow = h.pilot.say('work out which headline is better');
        await new Promise((resolve) => setTimeout(resolve, 200));
        const quick = await h.pilot.say('open the second one');
        assert.strictEqual(quick.ok, true);
        assert.match(h.state().url, /#two$/);
        assert.deepStrictEqual(await slow, { ok: false, message: 'Stopped.' });

        hang = false;
        const report = await h.pilot.run('count the headlines', { signal: new AbortController().signal });
        assert.strictEqual(report.summary, 'Two headlines.');
        assert.strictEqual(report.sources[0].title, 'Fixture');
    } finally {
        await h.pilot.close();
    }
});

test('private addresses are refused in production', { timeout: 60000 }, async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
        assert.ok(isPrivate(ip), ip);
    }
    assert.ok(!isPrivate('93.184.216.34'));
    assert.ok(await blockReason('http://localhost:3000/', true));
    assert.ok(await blockReason('file:///etc/passwd', false));

    // Redirects and subresources go through the proxy, which refuses them as well.
    const proxy = await startGuardProxy();
    const status = await new Promise((resolve, reject) => {
        http.get({ port: new URL(proxy.url).port, host: '127.0.0.1', path: base }, (res) => resolve(res.statusCode)).on('error', reject);
    });
    proxy.close();
    assert.strictEqual(status, 403);

    const h = harness(undefined, { production: true });
    try {
        const said = await h.pilot.say('go to 127.0.0.1.nip.io');
        assert.strictEqual(said.ok, false);
        assert.match(said.message, /private|unknown/);
    } finally {
        await h.pilot.close();
    }
});

test('misheard addresses are repaired', () => {
    const { siteIntent } = require('../lib/agents/intent');
    for (const said of ['Open nasa.governor.', 'Open nasa dot gov.', 'open nasa. gov']) assert.equal(siteIntent(said).line, 'Opening nasa.gov');
    assert.equal(siteIntent('Open the government report'), null);
});
