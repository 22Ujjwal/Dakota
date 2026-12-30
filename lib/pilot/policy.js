'use strict';

/** When to stop and ask a person, and how to tell that a site is asking for one. */

const COMMITS = /\b(buy|purchase|pay|checkout|check out|place (the |your )?order|order now|subscribe|donate|transfer|send|post|publish|tweet|reply|comment|delete|remove|deactivate|unsubscribe|submit|confirm|book now|reserve|apply now|sign up|register|create account)\b/i;

/** Why clicking this needs a yes first, or null. */
function riskOf(item) {
    if (!item || /^(textbox|searchbox|combobox)$/.test(item.role)) return null;
    // A long link is a headline that merely contains the word.
    if (COMMITS.test(item.name) && !(item.role === 'link' && item.name.split(' ').length > 4)) return `This will "${item.name}".`;
    if (item.sends) return `This sends a form${item.personal ? ' with your personal details' : ''}.`;
    return null;
}

const CHECK_URL = /\/sorry\/|captcha|\/challenge|\/418\.html|anomaly/i;
const CHECK_TEXT = /not a (robot|bot)|automated queries|you are (a )?(real|human)|human or a bot|bot or not|verify(ing)? (that )?you('| a)re (a )?human|unusual traffic|just a moment|press (and|&) hold|access denied|bots use duckduckgo|solve the (challenge|puzzle)/i;

const isHumanCheck = (s) => CHECK_URL.test(s.url.split('?')[0])
    || (s.items.length < 30 && CHECK_TEXT.test(`${s.title} ${s.text.slice(0, 1500)}`));

module.exports = { riskOf, isHumanCheck };
