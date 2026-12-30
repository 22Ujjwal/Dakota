// Picks the brain: DAKOTA_PROVIDER, then OPENAI_API_KEY, ANTHROPIC_API_KEY, then the signed-in claude CLI.
const claudeCode = require('./claude-code');

let cached;

function pick() {
  const wanted = (process.env.DAKOTA_PROVIDER || '').trim().toLowerCase();
  const name = wanted
    || (process.env.OPENAI_API_KEY ? 'openai' : process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'claude-code');
  if (name === 'openai') return require('./openai').create();
  if (name === 'anthropic') return require('./anthropic').create();
  if (name === 'claude-code') return claudeCode.available() ? claudeCode.create() : null;
  console.warn(`Unknown DAKOTA_PROVIDER "${name}" (use openai, anthropic or claude-code).`);
  return null;
}

/** The active provider, or null when none is available. */
function getLLM() {
  if (cached === undefined) {
    try {
      cached = pick();
    } catch (error) {
      console.warn('Brain unavailable:', error.message);
      cached = null;
    }
  }
  return cached;
}

module.exports = { getLLM };
