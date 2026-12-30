'use strict';

/** Spoken commands understood without a model, and fuzzy matching of spoken labels to page elements. */

const SITES = {
    google: 'https://www.google.com', youtube: 'https://www.youtube.com', wikipedia: 'https://en.wikipedia.org',
    'hacker news': 'https://news.ycombinator.com', hackernews: 'https://news.ycombinator.com', github: 'https://github.com',
    reddit: 'https://old.reddit.com', amazon: 'https://www.amazon.com', bing: 'https://www.bing.com',
    duckduckgo: 'https://duckduckgo.com', twitter: 'https://x.com', x: 'https://x.com', 'product hunt': 'https://www.producthunt.com',
    nasa: 'https://www.nasa.gov', spotify: 'https://open.spotify.com', netflix: 'https://www.netflix.com', espn: 'https://www.espn.com', linkedin: 'https://www.linkedin.com', gmail: 'https://mail.google.com',
    maps: 'https://www.google.com/maps', 'google maps': 'https://www.google.com/maps', cnn: 'https://www.cnn.com', 'new york times': 'https://www.nytimes.com', ebay: 'https://www.ebay.com', apple: 'https://www.apple.com',
    'the verge': 'https://www.theverge.com', bbc: 'https://www.bbc.com', 'stack overflow': 'https://stackoverflow.com',
};
const SITE_SEARCH = {
    wikipedia: (q) => `https://en.wikipedia.org/w/index.php?search=${q}`,
    youtube: (q) => `https://www.youtube.com/results?search_query=${q}`,
    github: (q) => `https://github.com/search?type=repositories&q=${q}`,
    amazon: (q) => `https://www.amazon.com/s?k=${q}`,
    'hacker news': (q) => `https://hn.algolia.com/?q=${q}`,
    reddit: (q) => `https://old.reddit.com/search?q=${q}`,
};
const SEARCHABLE = Object.keys(SITE_SEARCH).join('|');
const ORDINALS = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5, top: 1, last: -1 };
const KEYS = { enter: 'Enter', return: 'Enter', escape: 'Escape', tab: 'Tab', space: 'Space', backspace: 'Backspace', 'arrow down': 'ArrowDown', 'arrow up': 'ArrowUp', 'arrow left': 'ArrowLeft', 'arrow right': 'ArrowRight' };
const VERB = /^(?:scroll|click|tap|open|go|visit|search|look|press|hit|type|zoom|reload|refresh)\b/;

const unquote = (s) => s.trim().replace(/^["“'‘]+|["”'’]+$/g, '').trim();

/** Speech recognition writes "nasa dot gov" as "nasa.governor" and "example.calm". */
const heard = (s) => s.replace(/\s*\bdot\b\s*(?=\w)/gi, '.').replace(/(\w)\s*\.\s*(?=(?:com|calm|come|org|net|gov|governor|government|edu|io|ai|dev|co)\b)/gi, '$1.')
    .replace(/\.(?:governor|government)\b/i, '.gov').replace(/\.(?:calm|come)\b/i, '.com');

/** "example dot com", "youtube", "github.com/x" -> a URL, else null. */
function asUrl(words) {
    const name = unquote(words).toLowerCase().replace(/^(the )?(website |site )?/, '').replace(/ (website|site|home ?page)$/, '');
    if (SITES[name]) return SITES[name];
    const spoken = heard(name).replace(/ slash /g, '/');
    if (/^https?:\/\/\S+$/.test(spoken)) return spoken;
    if (/^(localhost(:\d+)?|[\w-]+(\.[\w-]+)*\.[a-z]{2,})(:\d+)?(\/\S*)?$/.test(spoken)) return `https://${spoken}`;
    return null;
}

/** One command -> one action, or null when a model is needed. */
function parseOne(input) {
    const raw = input.trim().replace(/[.!?]+$/, '')
        .replace(/^(?:(?:hey |ok |okay )?(?:dakota|pilot)[, ]+)?/i, '')
        .replace(/^(?:(?:can|could|would) you |please |now |and |just )+/i, '')
        .replace(/(?:,? please| for me| now)$/i, '');
    const t = raw.toLowerCase();
    let m;

    if (/^(stop|cancel|halt|wait|never ?mind|that's enough|hold on)( that| it| please)?$/.test(t)) return { type: 'stop' };
    if (/^(close|quit|exit|shut)( down)?( the)?( browser| pilot| window)?$/.test(t)) return { type: 'close' };
    if ((m = t.match(/^(?:scroll|go|page|move)?\s*(?:all the way )?(?:to )?(?:the )?(top|bottom)(?: of (?:the )?page)?$/))) return { type: 'scroll', to: m[1] };
    if ((m = t.match(/^(?:scroll|page|move)\s*(?:the page )?(down|up)(?: a (?:bit|little)| more| again| some)?$/))) return { type: 'scroll', to: m[1] };
    if (/^(keep (scrolling|going)|more|scroll( more| again)?)$/.test(t)) return { type: 'scroll', to: 'down' };
    if (/^((go|head|take me) )?back( a page| one page)?$|^previous page$/.test(t)) return { type: 'back' };
    if (/^(go )?forward( a page| one page)?$/.test(t)) return { type: 'forward' };
    if (/^(reload|refresh)( the| this)?( page)?$/.test(t)) return { type: 'reload' };
    if (/^zoom (in|closer)$|^(make it )?bigger$/.test(t)) return { type: 'zoom', dir: 'in' };
    if (/^zoom out$|^(make it )?smaller$/.test(t)) return { type: 'zoom', dir: 'out' };
    if (/^(reset (the )?zoom|zoom (reset|normal)|normal size|actual size)$/.test(t)) return { type: 'zoom', dir: 'reset' };
    if ((m = t.match(/^(?:press|hit|push)(?: the)? (enter|return|escape|tab|space|backspace|arrow (?:up|down|left|right))(?: key)?$/))) return { type: 'press', key: KEYS[m[1]] };
    if ((m = raw.match(/^(?:type|write|enter)(?: in)? (.+?)( and (?:press|hit) (?:enter|return)| and (?:search|submit))?$/i))) {
        if (/\s(in|into) the \S/i.test(m[1])) return null;
        return { type: 'type', text: unquote(m[1]), submit: !!m[2] };
    }

    if ((m = t.match(/^(?:click|tap|open|play|select|show|go to|visit)(?: on)?(?: the)? (first|second|third|fourth|fifth|top|last|1st|2nd|3rd|4th|5th)(?: (?:one|result|link|video|story|article|post|item|headline))?$/))
        || (m = t.match(/^(?:the )?(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th) (?:one|result|link|video|story|article|post)$/))) {
        return { type: 'result', n: ORDINALS[m[1]] };
    }

    let site;
    let query;
    if ((m = raw.match(new RegExp(`^(?:search|look) (?:on )?(${SEARCHABLE}) (?:for )?(.+)$`, 'i')))) [, site, query] = m;
    else if ((m = raw.match(new RegExp(`^(?:search for|search|look up|find) (.+) on (${SEARCHABLE})$`, 'i')))) [, query, site] = m;
    if (site) {
        query = unquote(query);
        return { type: 'goto', url: SITE_SEARCH[site.toLowerCase()](encodeURIComponent(query)), label: `Searching ${site} for ${query}` };
    }
    if ((m = raw.match(/^(?:google|(?:search|look)(?: up)? (?:the )?(?:web|internet|online|google)(?: for)?) (.+)$/i))) return { type: 'search', query: unquote(m[1]), web: true };
    if ((m = raw.match(/^(?:search for|search|look up) (.+)$/i))) return { type: 'search', query: unquote(m[1]) };

    if ((m = raw.match(/^(?:go to|open(?: up)?|visit|navigate to|take me to|head to|load|pull up) (.+)$/i))) {
        const url = asUrl(m[1]);
        if (url) return { type: 'goto', url };
        const label = unquote(m[1]);
        // A single unknown word that is not on the page is most likely a site name.
        return { type: 'click', label, fallbackUrl: /^[a-z0-9-]{3,}$/i.test(label) ? `https://${label.toLowerCase()}.com` : null };
    }
    if ((m = raw.match(/^(?:click|tap|choose|select|press|hit)(?: on)? (.+)$/i))) return { type: 'click', label: unquote(m[1]) };
    if (asUrl(t)) return { type: 'goto', url: asUrl(t) };
    return null;
}

/** A sentence -> a list of actions, or null when any part of it needs a model. */
function parseCommand(text) {
    const whole = String(text || '').trim();
    if (!whole) return null;
    const parts = whole.split(/\s*(?:,\s*)?\b(?:and then|then|and)\b\s+/i);
    // Only split where the next part clearly starts a new command: "rock and roll" stays whole.
    const joined = [];
    for (const part of parts) {
        if (joined.length && !VERB.test(part.toLowerCase())) joined[joined.length - 1] += ` and ${part}`;
        else joined.push(part);
    }
    // "type hello and press enter" is one command.
    const actions = (joined.length > 1 && !/^(?:type|write|enter)\b/i.test(whole) ? joined : [whole]).map(parseOne);
    return actions.every(Boolean) ? actions : null;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The element that best matches a spoken label, or null. Things on screen win ties. */
function bestMatch(label, items) {
    const wanted = norm(label).replace(/^(the|a|an) /, '').replace(/ (button|link|tab|menu|option|field|box|checkbox)$/, '');
    if (!wanted) return null;
    const words = wanted.split(' ');
    let best = null;
    let bestScore = 0;
    for (const item of items) {
        const name = norm(item.name);
        if (!name || item.disabled) continue;
        const have = name.split(' ');
        let score = 0;
        if (name === wanted) score = 100;
        else if (` ${name} `.startsWith(` ${wanted} `)) score = 85 - Math.min(20, have.length);
        else if (` ${name} `.includes(` ${wanted} `)) score = 75 - Math.min(20, have.length);
        else if (wanted.length >= 4 && name.startsWith(wanted)) score = 58;
        else {
            const shared = words.filter((w) => w.length > 2 && have.includes(w)).length;
            if (shared >= Math.ceil(words.length * 0.7)) score = 35 + 25 * (shared / words.length) - Math.min(10, have.length - shared);
        }
        if (!score) continue;
        if (item.inView) score += 6;
        if (score > bestScore) { best = item; bestScore = score; }
    }
    return bestScore >= 40 ? best : null;
}

/** The nth search result, story or headline link on a page (1-based, -1 is the last). */
function nthResult(n, items) {
    const links = items.filter((i) => i.rank);
    const top = Math.max(0, ...links.map((i) => i.rank));
    let list = links.filter((i) => i.rank === top);
    // Too few headlines to count through: fall back to every substantial link.
    if (list.length < Math.abs(n)) list = links;
    return (n < 0 ? list[list.length + n] : list[n - 1]) || null;
}

module.exports = { heard, parseCommand, bestMatch, nthResult };
