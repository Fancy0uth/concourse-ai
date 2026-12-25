# Concourse AI

A bilingual airport concierge that connects wayfinding, cited document search, interactive 3D products and a multi-tenant operator console.

**[Open the demo in English](https://fancy0uth.github.io/concourse-ai/#r/b12/00/en)** · [Offline HTML](https://github.com/Fancy0uth/concourse-ai/releases/latest/download/Concourse-AI.html) · [Source and releases](https://github.com/Fancy0uth/concourse-ai/releases) · [中文](../README.md)

[![Interactive concourse map, directions and chat](assets/terminal.png)](https://fancy0uth.github.io/concourse-ai/#r/b12/00/en)

## Try it in one minute

1. Close the main corridor. The path to gate B12 changes from 165 to 174 metres. Route to the lounge upstairs, turn on step-free access and compare the lift with the stairs.
2. Open the 3D guide. Rotate the character, pause the animation or play the directions if a matching local system voice is available. In the hosted version, scan a route QR code with a second device.
3. Ask for “B12 or B13?” to see how ambiguous requests are handled. Ask “What is the umbrella unlock code?” and inspect its page reference.
4. Ask for “PUMA size 42”, choose the first shoe and confirm a sandbox order. Check stock again and reset the experience.

The public app runs in one browser tab. It uses a weighted route graph, rules, lexical search and procedural 3D rendering. The bundled guide is a fictional Chinese PDF. Source excerpts retain the original language. No microphone, server inference, payment or live flight feed is involved. The offline file works without a connection. The hosted QR code carries only routing options. Use made-up inputs.

## Run from source

Use Node.js 24.x and npm. In the repository root run the following commands.

```sh
npm ci
npm run quickstart
```

Open [the kiosk](http://127.0.0.1:3190/?kiosk) or [the local editor](http://127.0.0.1:3190/). The local server seeds an isolated JSON and SQLite profile with the sample PDF. A one-time handoff can be opened in a second browser context on the same machine. The full operator interface is primarily in Chinese.

With the production build already present, run `npm run workspace` and open [the trial console](http://127.0.0.1:3290/). Select **创建试用空间** to create an isolated tenant. Edit the name, preview the result, publish to selected channels and inspect the version history. Windows x64 uses a platform-specific optional PostgreSQL package. Elsewhere set `LIVEX_PG_BIN` to a PostgreSQL 18 bin directory. Stop with `npm run workspace:stop`. Keep both trials on loopback.

## Reproduce the checks

```sh
npm run check
npm run test:web
npm run test:m1
npm run test:workspace
```

Browser checks use Chrome. Build just the offline file with `npm run build:showcase`. The [workflow](../.github/workflows/verify.yml) separates Ubuntu browser tests, a Windows PostgreSQL trial and a static-only Pages deployment.

The [timing rows](../showcase/timings.json) cover 74 paired, warmed-up local WebRTC turns from two development iterations. First audio arrived sooner in 71 pairs. In the LAM group, p95 fell from 1,208 to 952 ms while the p95 absolute gap to first visible motion rose from 49 to 67 ms. These figures describe one test setup. They exclude connection setup and do not measure Pages latency or production traffic. See [methods and limits](VERIFICATION.md).

[Architecture](ARCHITECTURE.md) · [Optional media services](MEDIA_RUNTIME.md) · [Operator console](WORKSPACE.md) · [Integration boundaries](CONNECTORS.md) · [Security](../SECURITY.md) · [Credits and terms](../NOTICE.md)
