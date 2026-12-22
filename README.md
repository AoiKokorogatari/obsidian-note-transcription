# Obsidian Note Transcription

Talk into your microphone, or record a lecture, and the words are typed into your note inside a foldable callout. There is no key, no account and nothing else to install.

Your speech is transcribed by Whisper Large v3 Turbo on Cloudflare's servers.

## Install

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/AoiKokorogatari/obsidian-note-transcription/releases/latest).
2. Put them in `.obsidian/plugins/obsidian-note-transcription/` inside your vault (on macOS, Cmd+Shift+. shows hidden folders).
3. In Obsidian, open Settings → Community plugins, reload the list and enable **Obsidian Note Transcription**.

If you used **Voice Scribe** before, your settings are copied the first time this plugin starts. Then disable and delete Voice Scribe, otherwise you'll have two microphones in the status bar. Its Whisper download can be deleted too: `~/Library/Application Support/Voice Scribe/` on macOS, `%APPDATA%\Voice Scribe\` on Windows, `~/.local/share/voice-scribe/` on Linux.

## Updates

The plugin checks this repository when Obsidian starts and every 6 hours. A new version is downloaded, verified against GitHub's checksum and loaded without a restart, but never while you're recording. You can turn this off, or check immediately, under Settings → Obsidian Note Transcription → Updates.

## Dictating

1. Put the cursor where you want the text.
2. Click the microphone in the status bar, or run **Start/stop dictation** (you can assign a hotkey).
3. Each time you pause, what you just said is added:
   ```
   > [!quote]+ Transcript 2026-12-22 11:28
   > what you said appears here…
   ```
4. Click again to stop. If nothing was said, the callout is removed.

If the connection drops, the plugin keeps your words and retries for up to 10 minutes.

## Recording a lecture

Run **Start/stop lecture recording**, or set **Microphone button starts → Lecture**. Compared with dictation, it:

- picks up a quieter speaker across the room and allows longer pauses
- starts new paragraphs after long pauses, each with the time into the lecture
- saves the audio (about 15 MB per hour) in `Recordings/` and embeds it above the transcript
- keeps the screen awake

If transcription stops for any reason, the audio is still recorded. Ask the lecturer before recording; some universities require permission.

## Better accuracy

- Set **Language** to the language being spoken.
- Add names and technical terms to **Vocabulary**.
- Keep the microphone close, and speak in full sentences.

## The free daily limit

Cloudflare gives each account 10,000 free "neurons" a day. At [46.63 per minute of audio](https://developers.cloudflare.com/workers-ai/platform/pricing/) that is about **3.5 hours of speech a day**, shared by everyone who uses this plugin. Silence isn't sent, so it doesn't count. When the limit is reached, the plugin says so and transcription resumes at midnight UTC. On Cloudflare's free plan, going over it stops the service rather than costing money.

## Privacy

While you record, the audio of your speech goes to the transcription service and on to Cloudflare's Whisper. The service stores nothing, and Cloudflare states that it [doesn't keep or train on it](https://developers.cloudflare.com/workers-ai/platform/data-usage/). Lecture recordings stay in your vault.

## Setting up the transcription service (maintainer, once)

People who install the plugin don't do this.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/AoiKokorogatari/obsidian-note-transcription/tree/main/service)

1. Click the button, sign in to Cloudflare or create a free account, and accept the suggested settings. Stay on the free plan.
2. Copy the address it gives you, like `https://note-transcription.your-name.workers.dev`.
3. Put it in `SERVICE_URL` in `src/config.ts` and release a new version.

## Development

```
npm install
npm test
npm run build   # produces main.js
```

To release, raise the version in `manifest.json` and `package.json` and push to `main`. GitHub Actions tests, builds and publishes it, and installed copies update themselves.

Self-updating plugins aren't accepted in Obsidian's community plugin directory, so this one is installed from GitHub.
