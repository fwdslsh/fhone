# Test the fhone desktop client

## Try the OpenCode setup handoff on Linux

With the Linux x64 AppImage and plugin archive built, run `./tests/test-local-setup.sh` from a desktop terminal. It opens setup from a real OpenCode tool call using an isolated test profile. Use the fixture values printed in your terminal, then select **Test and preview** and **Finish**. Quit fhone or press Ctrl+C to discard the test instance. Add `--check` to run the automated version in a virtual display.

## Test macOS and Windows

Run this checklist on macOS and Windows. Have a hosted fhone gateway, a paired browser or device to issue a code, and a microphone and speakers or headset ready.

1. [ ] **Build and install.** Run `bun install --frozen-lockfile` in the repo, then `npm ci` in `packages/desktop`, then run `npm run dist:mac` on macOS or `npm run dist:win` on Windows. Install from `packages/desktop/dist/` and launch fhone. On macOS, check signing and any Gatekeeper prompt. On Windows, check the installer and any SmartScreen prompt.
2. [ ] **Connect and pair.** Choose **fhone gateway** under **Use something I already run** and enter your gateway address. Get a pairing code from **Settings → Devices** on a paired device, then enter it in fhone. Right-click the tray icon, choose **Quit fhone**, and relaunch. Confirm the app opens without asking for another code.
3. [ ] **Check the tray controls.** Click the menu-bar or tray icon to show and hide the window. Confirm it opens fully on screen and the window’s close button hides it. Right-click the icon and toggle **Keep on top**. Switch to another app to confirm the pin works.
4. [ ] **Check audio and permissions.** Start a conversation, allow microphone access, and ask for a longer reply. Confirm you can hear it on your speakers or headset. Speak over the reply and confirm playback stops. Disable microphone access in your system privacy settings, confirm fhone reports the problem, then re-enable it and repeat the voice check.
5. [ ] **Hide during a reply.** Hide the window while a reply is playing, then reopen it. Confirm playback continued while hidden and the same conversation is open. Briefly sleep and wake the computer, then verify you can continue the conversation.
6. [ ] **Reopen from history.** Switch assistants, open session history with the clock button, and select the earlier conversation. Confirm fhone returns to Voice with the original assistant. Open Transcript and check that the earlier messages are present.
7. [ ] **End and quit.** Start a conversation, then choose **End conversation** and check that the microphone is released. Right-click the tray icon and choose **Quit fhone**. Confirm the tray icon disappears.

If a step fails, record the step number, OS version, app version, and what happened.

## Test first-run hosting

Use a test OpenCode instance and speech endpoints. Local OpenCode setup restarts its background service.

1. [ ] Open **Gateway setup** from the tray. Choose **Docker gateway** under **Set up a new gateway** while Docker is stopped. Confirm the app shows what to start before displaying the service fields. Start Docker and select **Check again**.
2. [ ] Add a reachable OpenCode address and both speech endpoints. Try **Find models** or **Find voices**, then select **Test and preview**. Confirm the sample plays and transcription displays text. Try a bad credential, correct it, and verify the other fields retain their values.
3. [ ] Select **Finish**. Confirm the pairing screen already has the code. Pair and start a conversation to verify a spoken reply.
4. [ ] Repeat with **OpenCode on this computer**. Restart the selected host and check that fhone reconnects with the same pairing and voice profile.

## Test dedicated OpenCode

1. [ ] Launch a fresh desktop profile and select **Dedicated OpenCode** under **Set up a new gateway**. Confirm it starts without Docker or OpenCode on `PATH`.
2. [ ] Enter an OpenCode Console key with pay-as-you-go credits. Select **Test and preview**, then **Finish**. Start a conversation and check that a reply plays without entering a pairing code. For your own speech endpoints, enable **Use my own speech services** first.
3. [ ] Quit fhone from the tray and confirm the dedicated OpenCode process exits. Relaunch and open your session from history. Confirm fhone kept the pairing and voice profile.
4. [ ] With a private HTTPS proxy, enable [experimental phone access](desktop-phone-access.md). Pair and speak from the phone. Turn off phone access and confirm the phone disconnects while desktop voice still works.

On Linux, build the plugin and OpenCode runtime as described in [desktop clients](clients.md), install Playwright Chromium with `bunx playwright install chromium`, then run `xvfb-run -a bun tests/managed-desktop-smoke.ts` with `openssl` available. The test uses an isolated profile and local HTTPS, model, and speech fixtures.
