# Dakota

An assistant you can talk to, face to face. Dakota listens, answers out loud, and leads a team of experts who search, build, draw, write and drive a live web browser while you watch.

[![Dakota on stage, with his experts around him](docs/demo.gif)](docs/demo.mp4)

<p align="center"><a href="docs/demo.mp4">Watch the demo</a>. Real run, with the waiting shortened.</p>

## Run it

You need Node 20 or newer and Google Chrome.

```bash
git clone https://github.com/22Ujjwal/Dakota.git
cd Dakota
npm install
npm start
```

Open http://localhost:3000. Dakota uses the first brain he finds:

1. `OPENAI_API_KEY` in `.env`
2. `ANTHROPIC_API_KEY` in `.env`
3. the [Claude Code](https://claude.com/claude-code) CLI, if you are signed in on this computer. No key needed.

Speech runs on your own machine unless an OpenAI key is set. The first start downloads the voice models.

## What he can do

- **Talk hands-free.** Press the waveform button or `⌘⇧Space`. Speak normally, and interrupt him whenever you like.
- **Drive the web.** Say "open nasa.gov", "scroll down" or "open the second one". He asks before he buys, sends or posts anything, and hands you the page for sign-ins.
- **Build things.** Games, tools and pages open beside the chat, ready to use. Ask for changes and he makes a new version.
- **See.** Show him a photo, your camera or your screen. With the camera on he looks back at you. Raise a palm to stop him, or a thumb to answer yes or no.
- **Remember.** Facts you tell him stay on your device. You can view and delete them in Settings.

## The team

Dakota answers simple things himself. For bigger jobs he plans, briefs the experts he needs, and merges what comes back.

| Expert | Work |
| --- | --- |
| Scout | Searches the live web and returns sources |
| Pilot | Drives a real browser |
| Forge | Writes code and builds apps |
| Analyst | Numbers and charts |
| Artist | Pictures |
| Scribe | Long documents |
| Eye | Reads images, camera and screen |
| Critic | Finds real faults, then the maker fixes them |

Every light you see is a real event: a thread glows when Dakota briefs an expert, and again when the result returns.

## How it is built

```
server.js           Express and Socket.io
lib/agents/         The lead, the experts and the task graph
lib/llm/            OpenAI, Anthropic and Claude Code providers
lib/pilot/          Live browser: voice commands, page reading, safety checks
lib/voice/          Speech in and out
public/js/avatar/   Dakota: 47,000 moving vertices drawn as 200,000 points of light
public/js/          Interface, voice, sight and hands-free stage
tools/avatar/       Rebuilds the avatar in Blender from public-domain parts
```

Set `DAKOTA_PASSCODE` in `.env` to lock Dakota behind a password page. A login lasts 12 hours. Without a passcode, Dakota only answers the computer he runs on. `npm test` runs the tests. `.env.example` lists every setting.

## Deploy

```bash
docker build -t dakota .
docker run -p 3000:3000 -e OPENAI_API_KEY=... -e DAKOTA_PASSCODE=... -e TRUST_PROXY=1 dakota
```

A server needs an API key, because the Claude Code option only works on your own computer. Set `DAKOTA_PASSCODE` on anything public, or strangers can spend your credits. Browsers only allow the microphone and camera over HTTPS.

## Limits

- Dakota does not solve CAPTCHAs, and some sites block automated browsers.
- With Claude Code he draws pictures as vector art. Photo-style images need an OpenAI key.
- Local speech wants about 2 GB of free memory. On a busy 8 GB computer his replies start later.
- `VirtualDakota/` and `computer_vision/` are the first version's Unity project and Python service. Nothing uses them now.

## Credits

The avatar is made from [MakeHuman](https://static.makehumancommunity.org/) assets (CC0). Speech uses Kokoro and Moonshine, and face and hand tracking use MediaPipe.
