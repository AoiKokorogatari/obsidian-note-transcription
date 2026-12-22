# Obsidian Note Transcription

Talk into your microphone, or record a lecture, and the words are typed into your note inside a foldable callout.

Whisper runs **on your own computer**: no key, no account, no cloud. The plugin downloads Whisper and the model for you, then starts and stops them by itself.

## Install

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/AoiKokorogatari/obsidian-note-transcription/releases/latest).
2. Put them in `.obsidian/plugins/obsidian-note-transcription/` inside your vault (on macOS, Cmd+Shift+. shows hidden folders).
3. In Obsidian, open Settings → Community plugins, reload the list and enable **Obsidian Note Transcription**.

The first time you click the microphone, the plugin downloads what is missing and shows the progress in the status bar:

- **The Whisper program.** On a Mac with Homebrew's `whisper-cpp` installed, that one is used and nothing is downloaded. This is the fastest option on Apple Silicon. Otherwise it's Mozilla's whisperfile on macOS and Linux (about 300 MB) or whisper.cpp on Windows (about 10 MB).
- **The model** you chose in settings (see below).

### Coming from Voice Scribe

Your settings are copied the first time this plugin starts, and the Whisper files Voice Scribe downloaded are used where they are. So disable and delete the **Voice Scribe plugin**, otherwise you'll have two microphones in the status bar, but **keep its folder of downloads**:

- macOS: `~/Library/Application Support/Voice Scribe/`
- Windows: `%APPDATA%\Voice Scribe\`
- Linux: `~/.local/share/voice-scribe/`

New installs use a folder named after this plugin in the same place.

## Updates

The plugin checks this repository when Obsidian starts and every 6 hours. A new version is downloaded, verified against GitHub's checksum and loaded without a restart, but never while you're recording or while Whisper is downloading. You can turn this off, or check immediately, under Settings → Obsidian Note Transcription → Updates.

## Dictating

1. Put the cursor where you want the text.
2. Click the microphone in the status bar, or run **Start/stop dictation** (you can assign a hotkey).
3. Each time you pause, what you just said is added:
   ```
   > [!quote]+ Transcript 2026-12-22 11:28
   > what you said appears here…
   ```
4. Click again to stop. If nothing was said, the callout is removed.

Whisper starts when you click, which takes a few seconds for Base and up to half a minute for Large. What you say meanwhile is kept and transcribed. It shuts down after 15 idle minutes and when Obsidian closes.

## Recording a lecture

Run **Start/stop lecture recording**, or set **Microphone button starts → Lecture**. Compared with dictation, it:

- picks up a quieter speaker across the room and allows longer pauses
- starts new paragraphs after long pauses, each with the time into the lecture
- saves the audio (about 15 MB per hour) in `Recordings/` and embeds it above the transcript
- keeps the screen awake

Plug in the charger, and don't close the laptop lid. Ask the lecturer before recording; some universities require permission.

## Choosing a model

| Model | Download | Memory | Good for |
|---|---|---|---|
| Base | 148 MB | about 400 MB | Clear speech on any computer |
| Large v3 Turbo | 1.6 GB | about 2 GB | Best accuracy, especially for Romanian. Best on Apple Silicon or a recent PC |

Switch under Settings → Obsidian Note Transcription → Model.

## Better accuracy

- Choose **Large v3 Turbo**.
- Set **Language** to the language being spoken.
- Add names and technical terms to **Vocabulary**.
- Keep the microphone close, and speak in full sentences.

## Privacy

Audio and text never leave your computer, unless you turn off **Run Whisper for me** and enter the address of a server elsewhere. The plugin only goes online to download Whisper, the model and its own updates.

## Troubleshooting

- **Whisper won't start on a Mac:** run `brew install whisper-cpp` in Terminal, and the plugin uses it automatically. The downloaded whisperfile needs Apple's command line tools the first time it runs on Apple Silicon.
- **Windows asks about `whisper-server.exe`:** it's the official whisper.cpp build from GitHub.
- **The microphone does nothing on macOS:** allow Obsidian in System Settings → Privacy & Security → Microphone.
- Error messages include Whisper's own output, which helps to find the cause.

## Development

```
npm install
npm test
npm run build   # produces main.js
```

To release, raise the version in `manifest.json` and `package.json` and push to `main`. GitHub Actions tests, builds and publishes it, and installed copies update themselves.

Self-updating plugins aren't accepted in Obsidian's community plugin directory, so this one is installed from GitHub.
