# Obsidian Note Transcription

Obsidian desktop plugin that transcribes the microphone with a local Whisper server, which it downloads, starts and stops itself (`src/server.ts`).

## Releasing a version
1. Set the same new version in `manifest.json` and `package.json` (`npm version x.y.z --no-git-tag-version` updates only the latter).
2. `npm test && npm run build`
3. Push to `main`. `.github/workflows/release.yml` publishes the release, and installed plugins download it by themselves within 6 hours or at the next start.

A push to `main` therefore reaches people's computers. Don't commit `main.js`; the workflow builds it.

## Rules
- The repository is public: no keys, ever.
- `src/updater.ts` must keep installing future releases. Breaking it strands every installed copy, so keep its tests passing.
- Transcription stays on the user's computer: no cloud service, account or key.
- whisperfile is pinned to 0.9.3 on purpose. From 0.10 on it has no server mode.
- Users' models live in Voice Scribe's old data folder if it exists. Don't move or rename it without migrating them.
