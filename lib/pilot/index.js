'use strict';

/** createPilot({ emit, llm }): a live browser that follows speech at once and can also work on its own. */

const { BrowserAgent, Plain, usesBrowserbase } = require('../BrowserAgent');
const { perform, runLoop, prewarm } = require('../EnhancedBrowserAgent');
const { parseCommand } = require('./commands');

const IDLE_MS = 5 * 60 * 1000;
// Whole utterances only, so "ok scroll down" is still a command.
const YES = /^(yes|yeah|yep|sure|ok|okay|go ahead|do it|confirm|allow|continue|done|i'?m done|carry on|ready)( please| go ahead| do it| continue| thanks)?[.!]?$/i;
const NO = /^(no|nope|don'?t|do not|deny|decline|not now)( thanks| don'?t| do it)?[.!]?$/i;

function createPilot({ emit, llm, production } = {}) {
    let step = '';
    let idle = null;
    let talking = null; // the say() in progress
    let nextId = 1;
    const working = new Set(); // abort controllers of everything in progress
    const asks = new Map();

    const engine = new BrowserAgent({
        ...(production !== undefined && { production }),
        hooks: {
            onFrame: (frame) => emit('pilot:frame', frame),
            onCursor: (cursor) => emit('pilot:cursor', cursor),
            onChange: () => state(),
            onDialog: (message) => setStep(`The page said: ${message}`),
            onGone: () => { if (engine.isOpen) close(); },
        },
    });

    const state = () => emit('pilot:state', {
        open: engine.isOpen, url: engine.url, title: engine.title, busy: working.size > 0, step,
    });
    const setStep = (text) => { step = text; state(); };

    function touch() {
        clearTimeout(idle);
        idle = setTimeout(() => (working.size || asks.size ? touch() : close()), IDLE_MS);
        idle.unref?.();
    }

    async function ensure() {
        touch();
        if (engine.isOpen && engine.starting) return engine.starting;
        setStep('Starting the browser');
        await engine.start();
        prewarm(llm);
        setStep('');
    }

    /** Emit pilot:ask and wait for answer(). Unanswered or aborted counts as no. */
    function ask(kind, question, signal) {
        const id = `ask-${nextId++}`;
        return new Promise((resolve) => {
            const finish = (allow) => {
                if (!asks.delete(id)) return;
                clearTimeout(timer);
                signal.removeEventListener('abort', refuse);
                resolve(allow);
            };
            const refuse = () => finish(false);
            const timer = setTimeout(refuse, IDLE_MS);
            timer.unref?.();
            asks.set(id, finish);
            signal.addEventListener('abort', refuse, { once: true });
            setStep(kind === 'takeover' ? 'Your turn' : 'Waiting for your yes');
            emit('pilot:ask', { id, kind, question });
        });
    }

    const envFor = (controller, step) => ({
        engine,
        signal: controller.signal,
        step,
        approve: (question) => ask('approve', question, controller.signal),
        takeover: (question) => ask('takeover', question, controller.signal),
    });

    function stopAll() {
        for (const controller of working) controller.abort(new Plain('Stopped.'));
    }

    async function open(url) {
        try {
            await ensure();
            if (url) await command(url.includes('://') ? [{ type: 'goto', url }] : [{ type: 'goto', url: `https://${url}` }], url);
            else { await engine.still(); state(); }
        } catch (error) {
            setStep(plain(error));
        }
    }

    async function close() {
        clearTimeout(idle);
        stopAll();
        await engine.close();
        step = '';
        state();
    }

    const plain = (error) => (error instanceof Plain ? error.message : 'Something went wrong in the browser.');

    /** Run one spoken request. A newer one takes over from it. */
    async function command(actions, text) {
        talking?.abort(new Plain('Stopped.'));
        const controller = (talking = new AbortController());
        const { signal } = controller;
        working.add(controller);
        let message = '';
        let ok = true;
        try {
            await ensure();
            signal.throwIfAborted();
            const env = envFor(controller, setStep);
            let think = !actions;
            for (const action of actions || []) {
                try {
                    message = await perform(action, env);
                } catch (error) {
                    // The words were not a label on the page after all: let the model read the request.
                    if (!error.notFound || !llm) throw error;
                    think = true;
                    break;
                }
            }
            if (think) {
                setStep('Thinking');
                ({ summary: message, ok } = await runLoop({ llm, task: text, maxSteps: 8, env }));
            }
        } catch (error) {
            ok = false;
            message = signal.aborted ? 'Stopped.' : plain(error);
            if (!(error instanceof Plain) && !signal.aborted) console.error('[pilot]', error.message);
        } finally {
            working.delete(controller);
        }
        // A superseded command stays quiet so it cannot overwrite the newer one.
        if (talking === controller) {
            talking = null;
            if (engine.isOpen) setStep(message);
        }
        touch();
        return { ok, message };
    }

    async function say(text) {
        const words = String(text || '').trim();
        if (!words) return { ok: false, message: '' };
        // A spoken yes, no or "done" answers whatever the pilot is waiting on.
        if (asks.size && (YES.test(words) || NO.test(words))) {
            const [finish] = asks.values();
            finish(YES.test(words));
            return { ok: true, message: '' };
        }
        const actions = parseCommand(words);
        if (actions?.[0].type === 'stop') {
            stopAll();
            setStep('Stopped.');
            return { ok: true, message: 'Stopped.' };
        }
        if (actions?.[0].type === 'close') {
            await close();
            return { ok: true, message: 'Closed the browser.' };
        }
        return command(actions, words);
    }

    async function run(task, { signal, onStep } = {}) {
        const controller = new AbortController();
        const forward = () => controller.abort(signal.reason);
        if (signal?.aborted) forward();
        signal?.addEventListener('abort', forward, { once: true });
        working.add(controller);
        const report = (text) => {
            setStep(text);
            onStep?.(text);
        };
        try {
            await ensure();
            report('Looking at the page');
            const done = await runLoop({ llm, task, maxSteps: 20, env: envFor(controller, report) });
            return { summary: done.summary, sources: done.sources };
        } catch (error) {
            if (signal?.aborted) throw error;
            return { summary: controller.signal.aborted ? 'Stopped before finishing.' : plain(error), sources: [] };
        } finally {
            signal?.removeEventListener('abort', forward);
            working.delete(controller);
            if (engine.isOpen) setStep('');
            touch();
        }
    }

    return {
        open,
        close,
        say,
        run,
        input(event) {
            if (!event || !engine.isOpen) return Promise.resolve();
            touch();
            return engine.input(event);
        },
        answer(id, allow) { asks.get(id)?.(!!allow); },
        get isOpen() { return engine.isOpen; },
    };
}

module.exports = { createPilot, browserKind: () => (usesBrowserbase() ? 'browserbase' : 'local') };
