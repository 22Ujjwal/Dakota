// Anthropic API provider.
const { splitDataUrl, uniqueSources, SEARCH_SYSTEM } = require('./util');

const MODELS = {
  fast: process.env.DAKOTA_FAST_MODEL || 'claude-haiku-5-5',
  smart: process.env.DAKOTA_SMART_MODEL || 'claude-sonnet-5-6',
};
const EFFORT = process.env.DAKOTA_EFFORT || 'low';
const SEARCH_TOOL = process.env.DAKOTA_ANTHROPIC_SEARCH_TOOL || 'web_search_20260318';

function create() {
  const Anthropic = require('@anthropic-ai/sdk').default;
  const client = new Anthropic();

  async function run(params, { signal, stream }) {
    const smart = params.model === MODELS.smart;
    const request = { max_tokens: 64000, output_config: { effort: EFFORT }, ...params };
    // Server-side refusal fallback exists for the smart tier only.
    const s = smart
      ? client.beta.messages.stream({ ...request, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
      : client.messages.stream(request, { signal });
    s.on('text', (t) => stream?.(t));
    const message = await s.finalMessage();
    if (message.stop_reason === 'refusal') {
      const err = new Error('The model declined to answer that.');
      err.public = true;
      throw err;
    }
    return message;
  }

  const textOf = (message) => message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');

  return {
    name: 'anthropic',
    model: MODELS.smart,
    models: MODELS,
    images: true,
    async chat({ system, messages, stream, json, images, signal, tier = 'smart' }) {
      const msgs = messages.map((m) => ({ role: m.role, content: m.content }));
      const parts = (images || []).map(splitDataUrl).filter(Boolean)
        .map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } }));
      if (parts.length) {
        const last = msgs[msgs.length - 1];
        last.content = [...parts, { type: 'text', text: last.content }];
      }
      const message = await run({
        model: MODELS[tier] || MODELS.smart,
        system: json ? `${system}\n\nReply with one valid JSON value only.` : system,
        messages: msgs,
      }, { signal, stream });
      return textOf(message);
    },
    async search(query, { signal, onStep } = {}) {
      onStep?.(`Searching: ${query}`);
      const message = await run({
        model: MODELS.fast,
        system: `${SEARCH_SYSTEM}\nToday is ${new Date().toDateString()}.`,
        messages: [{ role: 'user', content: query }],
        tools: [{ type: SEARCH_TOOL, name: 'web_search', max_uses: 2 }],
      }, { signal });
      const cited = [];
      const found = [];
      for (const block of message.content) {
        if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) found.push(...block.content);
        if (block.type === 'text') cited.push(...(block.citations || []));
      }
      return { text: textOf(message), sources: uniqueSources([...cited, ...found]) };
    },
  };
}

module.exports = { create };
