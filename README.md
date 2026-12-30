# OrbitBox Fast — your multi-provider Nuvio addon

A fork-and-extend of the MovieBox Fast architecture ([Boss17536/moviebox-nuvio-plugin](https://github.com/Boss17536/moviebox-nuvio-plugin)),
covering **movies, series and anime** with more sources than the original.

**Dual format** — the same addon works both ways:
- **Stremio addon** (what Nuvio's Add-ons section expects): `serve.js` answers
  `/manifest.json` and `/stream/{movie|series}/{id}.json` (accepts `tt...`, `tmdb:...`
  or bare numeric ids; IMDb ids are converted to TMDB via Wikidata SPARQL, keyless).
- **Nuvio plugin/scraper**: the `scrapers` array in the manifest runs
  `providers/orbitbox-fast.js` inside Nuvio's QuickJS runtime (no server needed).

## What's inside

```
orbitbox-addon/
├── manifest.json            ← Nuvio plugin manifest (single "OrbitBox Fast" section)
├── providers/
│   └── orbitbox-fast.js     ← the resolver (ES5, QuickJS-safe, zero dependencies)
├── test.js                  ← local test: node test.js
└── scripts/
    └── probe*.js            ← the endpoint-research scripts used while building this
```

## Provider waterfall

Each step runs only while fewer than `MIN_STOP` (2) streams have been collected;
results are **merged**, deduped and capped at `MAX_RESULTS` (8) — so a thin first
provider no longer hides the others.

| Step | Provider | Calls | Notes |
|------|----------|-------|-------|
| 1 | **VidRock** | 1–2 | Uses **all 15 providers** the API returns (original used 2): Astra/Nova/Lyra as verified primary + backups, Elara/Vega/Aether/Solara/… as labeled regional options. AES-256-CTR decryption is precomputed-key, loop-free. |
| 2 | **Vidora Prism** | 1–2 | `stream.hls.lol/mbox` JSON; prefers direct MP4, verifies at most 1 HLS. |
| 3 | **MovySX** | 2–3 | `/seed` + `mvm1` cipher; miami shard, seattle only if empty. |
| 4 | **VidSrc** | 2–4 | `vidsrc.to` embed → player iframe → `vs_src.php` JSON → media-URL scan. |
| 5 | **Superembed** | 1–5 | JSON API at `api.superembed.xyz`. **Optional**: set `SUPEREMBED_API_KEY` in the provider file (free key from superembed.xyz). Skipped when empty. |

### Anime handling

The original plugin hard-banned non-English audio (including Japanese). OrbitBox uses
**soft ranking** instead: English → Original/OST/Japanese/Korean/… → regional dubs,
nothing is dropped. `PREFER_ENGLISH_AUDIO = false` disables ranking entirely.
Anime series/movies resolve through the same TMDB-id pipeline (`supportedTypes: movie, tv`).

## Test locally

```bash
cd ~/projects/chunks/orbitbox-addon
node test.js
```

Runs unit tests (AES decryption, HLS master parsing, media-URL extraction, audio
ranking) plus live `getStreams` calls for a movie, a series and an anime series.

## Install into Nuvio (creator-style, one command)

Same flow as the MovieBox creator: run one command in the terminal, then copy the
printed JSON link into **Nuvio → Settings → Plugins**:

```bash
bash ~/projects/chunks/orbitbox-addon/scripts/install.sh
```

The installer:
- starts a persistent addon server on `http://127.0.0.1:8080` (survives after the
  terminal closes; `nohup` + PID file),
- starts a Cloudflare quick tunnel for an HTTPS alternative URL (skip with
  `DISABLE_TUNNEL=1 bash .../install.sh`),
- installs an `orbitbox` command (`start|stop|restart|status|url|logs`),
- adds auto-start to `~/.zshrc` + `~/.bashrc` (disable:
  `touch ~/projects/chunks/orbitbox-addon/.no-autostart`).

Then paste into Nuvio:

```
http://127.0.0.1:8080/manifest.json
```

(If the tunnel URL is printed, `https://<name>.trycloudflare.com/manifest.json`
also works — and from other devices on your network.)

**GitHub option (identical to the creator's distribution):** this repo is live at
[github.com/timeparad0x/orbitbox-addon](https://github.com/timeparad0x/orbitbox-addon),
so the one-liner install is:

```bash
curl -fsSL https://raw.githubusercontent.com/timeparad0x/orbitbox-addon/main/scripts/install.sh | bash
```

The installer clones the repo if the addon folder is missing, so it works on any
fresh Termux/AntiGem setup.

## Tuning knobs (top of `providers/orbitbox-fast.js`)

- `MAX_RESULTS`, `MIN_STOP` — how many streams, when to stop the waterfall
- `PREFER_ENGLISH_AUDIO` — soft audio ranking on/off
- `SUPEREMBED_API_KEY` — enable step 5
- `VIDROCK_PRIMARY_ORDER` / `VIDROCK_EXTRA_ORDER` — which VidRock providers to use
- `*_MS` timeouts per hop

## Adding another provider

1. Write `tryYourProvider(idStr, isTv, se, ep)` returning a Promise of stream items
   shaped like `makeStreamItem(...)` (see `tryVidsrc` for the simplest example).
2. Append it to the `steps` array in `getStreams`.
3. Re-run `node test.js`.

## Disclaimer

For educational and personal use only. Users are responsible for how they configure
and use third-party sources in their jurisdiction.