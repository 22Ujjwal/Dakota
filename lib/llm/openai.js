// OpenAI provider: Responses API for chat and web search, Images API for pictures.
const { uniqueSources, SEARCH_SYSTEM } = require('./util');

const MODELS = {
  fast: process.env.DAKOTA_FAST_MODEL || 'gpt-5.4-mini',
  smart: process.env.DAKOTA_SMART_MODEL || 'gpt-6.3-astra',
};
const IMAGE_MODEL = process.env.DAKOTA_IMAGE_MODEL || 'gpt-image-2.5-flare';

function create() {
  const OpenAI = require('openai').default;
  const client = new OpenAI();

  function toInput(messages, images) {
    return messages.map((m, i) => {
      if (i !== messages.length - 1 || !images?.length) return { role: m.role, content: m.content };
      return {
        role: m.role,
        content: [
          ...images.map((url) => ({ type: 'input_image', image_url: url, detail: 'auto' })),
          { type: 'input_text', text: m.content },
        ],
      };
    });
  }

  async function run(params, { signal, stream }) {
    const events = await client.responses.create({ ...params, stream: true }, { signal });
    let text = '';
    let final = null;
    for await (const ev of events) {
      if (ev.type === 'response.output_text.delta') {
        text += ev.delta;
        stream?.(ev.delta);
      } else if (ev.type === 'response.completed' || ev.type === 'response.incomplete') {
        final = ev.response;
      } else if (ev.type === 'response.failed' || ev.type === 'error') {
        throw new Error(ev.response?.error?.message || ev.message || 'OpenAI request failed');
      }
    }
    signal?.throwIfAborted();
    return { text, final };
  }

  return {
    name: 'openai',
    model: MODELS.smart,
    models: MODELS,
    images: true,
    async chat({ system, messages, stream, json, images, signal, tier = 'smart' }) {
      const instructions = json ? `${system}\n\nReply with one valid JSON value only.` : system;
      const { text } = await run({
        model: MODELS[tier] || MODELS.smart,
        instructions,
        input: toInput(messages, images),
        reasoning: { effort: process.env.DAKOTA_EFFORT || 'low' },
        store: false,
      }, { signal, stream });
      return text;
    },
    async search(query, { signal, onStep } = {}) {
      onStep?.(`Searching: ${query}`);
      const { text, final } = await run({
        model: MODELS.fast,
        instructions: `${SEARCH_SYSTEM}\nToday is ${new Date().toDateString()}.`,
        input: query,
        tools: [{ type: 'web_search' }],
        include: ['web_search_call.action.sources'],
        store: false,
      }, { signal });
      const cited = [];
      const consulted = [];
      for (const item of final?.output || []) {
        if (item.type === 'web_search_call') consulted.push(...(item.action?.sources || []));
        for (const part of item.content || []) {
          for (const a of part.annotations || []) if (a.type === 'url_citation') cited.push(a);
        }
      }
      return { text, sources: uniqueSources([...cited, ...consulted]) };
    },
    async image(prompt, { signal } = {}) {
      const res = await client.images.generate({ model: IMAGE_MODEL, prompt, size: '1536x1024' }, { signal });
      const b64 = res.data?.[0]?.b64_json;
      if (!b64) throw new Error('The image model returned no image.');
      return `data:image/png;base64,${b64}`;
    },
  };
}

module.exports = { create };
