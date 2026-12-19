# Test the fhone desktop client

## Try the OpenCode setup handoff on Linux

With the Linux x64 AppImage and plugin archive built, run `./tests/test-local-setup.sh` from a desktop terminal. It opens setup from a real OpenCode tool call using an isolated test profile. On **Choose your voice services**, select **Use my own speech services** and enter the fixture values printed in your terminal. Select **Continue → Test and preview → Finish**. Quit fhone or press Ctrl+C to discard the test instance. Add `--check` to run the automated version in a virtual display.

## Test macOS and Windows

Run this checklist on macOS and Windows. Have a hosted fhone gateway, a paired browser or device to issue a code, and a microphone and speakers or headset ready.

1. [ ] **Build and install.** Run `bun install --frozen-lockfile` in the repo, then `npm ci` in `packages/desktop`, then run `npm run dist:mac` on macOS or `npm run dist:win` on Windows. Install from `packages/desktop/dist/` and launch fhone. On macOS, check signing and any Gatekeeper prompt. On Windows, check the installer and any SmartScreen prompt.
2. [ ] **Connect and pair.** Choose **Connect to an existing setup → Pairing link or fhone address**. Copy a link from **Settings → Devices** on a paired device, paste it into setup, and select **Connect**. Confirm the code is filled in and select **Pair device**. Quit from the tray icon and relaunch. Confirm fhone opens the paired view.
3. [ ] **Check the tray controls.** Click the menu-bar or tray icon to show and hide the window. Confirm it opens fully on screen and the window’s close button hides it. Right-click the icon and toggle **Keep on top**. Switch to another app to confirm the pin works.
4. [ ] **Check audio and permissions.** Start a conversation, allow microphone access, and ask for a longer reply. Confirm you can hear it on your speakers or headset. Speak over the reply and confirm playback stops. Disable microphone access in your system privacy settings, confirm fhone reports the problem, then re-enable it and repeat the voice check.
5. [ ] **Hide during a reply.** Hide the window while a reply is playing, then reopen it. Confirm playback continued while hidden and the same conversation is open. Briefly sleep and wake the computer, then verify you can continue the conversation.
6. [ ] **Reopen from history.** Switch assistants, open session history with the clock button, and select the earlier conversation. Confirm fhone returns to Voice with the original assistant. Open Transcript and check that the earlier messages are present.
7. [ ] **End and quit.** Start a conversation, then choose **End conversation** and check that the microphone is released. Right-click the tray icon and choose **Quit fhone**. Confirm the tray icon disappears.

If a step fails, record the step number, OS version, app version, and what happened.

## Test first-run hosting

Use a test OpenCode instance and speech endpoints. Local OpenCode setup restarts its background service.

1. [ ] Open **Gateway setup** from the tray. Choose **Host fhone with Docker** while Docker is stopped. Confirm the app shows what to start before displaying the service fields. Start Docker and select **Check again**.
2. [ ] Enter a reachable OpenCode address and select **Continue**. Enter one speech service or enable **Use a separate playback service**. Try **Find models** and **Find voices**, then select **Continue → Test and preview**. With a bad credential, go **Back** to correct it and verify that the other fields retain their values.
3. [ ] Select **Finish**. Confirm the pairing screen already has the code. Pair and start a conversation to verify a spoken reply.
4. [ ] Repeat with **Connect to an existing setup → OpenCode on this computer**. Restart the selected host and check that fhone reconnects with the same pairing and voice profile.
5. [ ] Choose **OpenCode on another computer** under **Connect to an existing setup**. With a test server that already has the plugin and voice settings, try a wrong password and then the correct one. Confirm the address stays filled in and the wizard offers **Open fhone** after connecting.

## Test dedicated OpenCode

1. [ ] Launch a fresh desktop profile and select **OpenCode included with fhone**. Confirm it starts without Docker or OpenCode on `PATH`.
2. [ ] On **Set up your model and voice**, check that the default model and local speech are selected. Try a saved key or enter one. Select **Continue → Test and preview** and confirm that a rejected key or an exhausted usage limit leaves **Finish** hidden. Retry with a working model and confirm the sample plays. Select **Finish** and confirm that the desktop is already paired.
3. [ ] Quit fhone from the tray and confirm the dedicated OpenCode process exits. Relaunch and open your session from history. Confirm fhone kept the pairing and voice profile.
4. [ ] With a private HTTPS proxy, enable [experimental phone access](desktop-phone-access.md). Pair and speak from the phone. Turn off phone access and confirm the phone disconnects while desktop voice still works.

On Linux, follow [desktop clients](clients.md) to build the plugin and OpenCode runtime, and install Playwright Chromium with `bunx playwright install chromium`. With `openssl` available, run `xvfb-run -a bun tests/managed-desktop-smoke.ts`. Set `FHONE_TEST_ELECTRON` to the absolute path of the built AppImage to test the packaged launcher. On hosts without FUSE, also set `APPIMAGE_EXTRACT_AND_RUN=1`. The test uses an isolated profile and local HTTPS, model, and speech fixtures.

To cover voice import, set `FHONE_TEST_SPEECH_MODELS` to an existing local speech model cache and `FHONE_TEST_VOICE_SAMPLE` to a WAV file. The test imports and previews the WAV, saves it on different profiles, and verifies it after restart.

## Test local speech on first run

1. [ ] With a test OpenCode 2 service already signed in, launch a fresh fhone profile. Select **Use your OpenCode** and keep **On this computer** under **Speech**.
2. [ ] Select **Continue → Try speaking**. After the download, allow microphone access, record a short phrase, and select **Send recording**. Check the transcript and listen for the reply before pairing.
3. [ ] Select **Finish**, pair if prompted, and start a conversation. Quit and reopen fhone. Verify that the same profile still speaks without another model download.
