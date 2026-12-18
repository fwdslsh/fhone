# Test fhone

Run the repository checks from the root of the checkout. Build the web app before running the native smoke tests. The automated smoke tests use temporary state and local services.

```sh
bun install --frozen-lockfile
bun run check
bun run build
bun run test
bunx playwright install chromium
bun run test:browser
```

1. **OpenCode plugin.** Run `bun run package:opencode`, then `bun tests/opencode-plugin-smoke.ts`. Set `FHONE_TEST_OPENCODE` to the OpenCode 2.2.6 executable if it is outside `PATH`. The test installs the archive, pairs once, sends a request, and verifies state after restart.
2. **KDE Plasma.** Run `./tests/kde-smoke.sh` on Linux with the Plasma and Qt WebEngine dependencies installed. In a real Plasma session, check desktop and panel placement, the configured shortcut, and playback with the popup closed.
3. **Desktop companion.** Run `npm --prefix packages/desktop test` for settings validation. For Linux smoke testing, run `npm --prefix packages/desktop ci`, then run `bun tests/desktop-smoke.ts` with an X display. Set `FHONE_TEST_ELECTRON` to use another local Electron binary. Use the [desktop checklist](desktop-testing.md) for macOS and Windows installers.
4. **Physical audio.** Pair a phone or desktop client. Start a conversation, interrupt a reply mid-sentence, and verify playback stops. Let the next reply finish and confirm it doesn't interrupt itself. On Android, try both output routes and adjust **Settings → Audio → Speaker volume**. Open an earlier session and check that Voice shows the original assistant.
5. **Real speech services.** With a test OpenCode server and configured transcription and speech services, run `ASSISTANT_CONFIG=/path/to/config.yaml bun tests/voice-smoke.ts --run`. This sends synthetic audio to the configured services, checks that voice continues the typed session, and reports response timing.
