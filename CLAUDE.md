# Obsidian Note Transcription

Obsidian desktop plugin (`src/`) plus the small Cloudflare Worker it sends audio to (`service/`).

## Releasing a version
1. Set the same new version in `manifest.json` and `package.json` (`npm version x.y.z --no-git-tag-version` updates only the latter).
2. `npm test && npm run build`
3. Push to `main`. `.github/workflows/release.yml` publishes the release, and installed plugins download it by themselves within 6 hours or at the next start.

A push to `main` therefore reaches people's computers. Don't commit `main.js`; the workflow builds it.

## Rules
- The repository is public: no keys, ever. `SERVICE_URL` in `src/config.ts` is not a secret.
- `src/updater.ts` must keep installing future releases. Breaking it strands every installed copy, so keep its tests passing.
- The service must stay on Cloudflare's free plan and need no key.
