# Render Hone product clips

Run this from the repository root after `npm ci`. Use Node 24, Playwright Chromium and FFmpeg with libx264. Set `CHROMIUM_PATH` to a local Chromium executable if the Playwright browser is unavailable.

```sh
node scripts/hone-demo/render.mjs ../hone-clips
```

Choose a new directory for every render. The command refuses to overwrite an existing directory. Keep generated media outside Git.

| File | Use |
| --- | --- |
| Hone-demo.mp4 | Show both workflows in sequence |
| Hone-highlights.mp4 | Announce the two interactions in a shorter cut |
| Hone-areas.mp4 | Show how to select several treatment areas and apply one side to both |
| Hone-visits.mp4 | Show how to open a table of monthly visits |
| Hone-areas.png and Hone-visits.png | Illustrate the final state in help articles |

The renderer builds the real area editor and visits chart with Vite and the app's styles. Each scene runs in a fresh offline browser context. It accepts no studio ID, account, app address or imported data. The monthly totals are invented. No session is saved.

Playwright clicks the controls and waits for each expected result. It stops on a missing interaction, page error, network attempt or content taller or wider than the frame. FFmpeg encodes silent 1280 × 720 video at 24 frames per second. The cursor speed and reading pauses are scripted. The clips do not measure app latency.

To update a scene, edit the synthetic examples in `scripts/hone-demo/fixture.tsx` and the matching captions and expected outcomes in `scripts/hone-demo/render.mjs`. Run `npm test -- tests/scripts/hone-demo.test.ts`, render to a fresh directory and check the stills and clips before sharing.
