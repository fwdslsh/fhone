# fhone

**Voice and text for your OpenCode agents.** fhone is an open-source client for OpenCode 2.x from [fwdslsh](https://fwdslsh.dev/). Run its gateway once and open the same app in a browser, as an installed PWA, from the macOS menu bar or Windows system tray, or in KDE Plasma. The gateway stores profiles, device pairing, and task state. OpenCode runs the agent.

## Start fhone

Choose one gateway for your devices. Use the [OpenCode server plugin](apps/opencode-plugin/README.md) to host fhone in an existing OpenCode 2 service, the [standalone Bun service](deployment/README.md#run-without-docker) for a local process, or Docker for a container.

Have an OpenCode 2 server address and credentials ready. For voice, supply OpenAI-compatible transcription and speech endpoints. [Deployment](deployment/README.md#service-requirements) lists the required audio formats.

### Docker launcher

Install Docker with Compose and start it. From the downloaded project or setup package, double-click **Start fhone.command** on macOS or **Start fhone.cmd** on Windows. On Linux, run this command.

```sh
./setup.sh
```

The launcher opens a browser wizard when fhone is ready. Choose **Pair this browser**, connect your OpenCode and speech services, and select **Open fhone**. The final step can also generate a pairing code for a phone or widget.

Run `./setup.sh --no-open` for manual setup or `./setup.sh pair` for a fresh code. After pairing your first device, use **Settings → Devices** to add another. The default address is [localhost:4174](http://localhost:4174/). If the port is occupied, run `FHONE_PORT=4175 ./setup.sh`.

See [Start fhone](deployment/getting-started.md) for Windows instructions. [Deployment](deployment/README.md) covers unattended setup, packaging a release, and serving the app to other devices over HTTPS.

## macOS menu bar and Windows system tray

Build the desktop client from this checkout on the target operating system using Node.js 22.12 or newer.

```sh
cd apps/desktop
npm ci
npm run dist:mac  # macOS disk image in dist/
npm run dist:win  # Windows installer in dist/
```

Use the command for your operating system. `npm start` launches a development copy. Distribution builds should use your organization's signing credentials and, on macOS, notarization.

On first launch, enter your hosted fhone gateway address. The client uses HTTPS for remote gateways and also supports HTTP on `localhost` for development. Generate a code from **Settings → Devices** on a paired device and enter it in the desktop client. The desktop client uses that gateway for profiles, audio, and OpenCode sessions.

Click the fhone icon in the menu bar or notification area to show or hide the compact window. The window's close button also hides it. An active conversation can keep using the microphone and playing replies while the window is hidden. Use **End conversation** to release the microphone, or right-click the tray icon and choose **Quit fhone** to exit. The same menu has **Keep on top**, **Change gateway**, and **Reload fhone**. Pairing is saved separately for each gateway address.

Follow the [desktop testing checklist](docs/desktop-testing.md) on macOS and Windows.

## KDE Plasma widget

The fhone widget embeds the gateway's web app in Qt WebEngine. Plasma supplies the desktop or panel placement, shortcuts, and native notifications. The hosted gateway provides pairing and profiles and connects to OpenCode and the voice services.

```sh
kpackagetool6 --type Plasma/Applet --install ./apps/kde/package
```

Add **fhone** under **Add Widgets**, set **Gateway URL** to your hosted HTTPS origin, and pair it. The widget needs Qt WebEngine 6.8 or later and the Qt WebChannel, Kirigami, and KNotifications QML modules. **Reload Assistant** is available under **Settings → Devices** and from the Plasma context menu.

## Use fhone

In Voice, use the chat button to open Transcript or the gear to open Settings. In Transcript, the task list button beside the message field opens Task History. Use the back arrow in Transcript, Task History, and Settings to return.

Use the clock button in **Voice** or **Transcript** to browse sessions by OpenCode instance. Opening a session restores its recent transcript and original assistant profile. For a session created outside fhone, choose a profile for that instance. The gateway remembers the profile when you continue the conversation. Type a message or start the microphone to continue in the same OpenCode session. Choose **New conversation** to start fresh with the selected assistant.

To add a phone or browser, open **Settings → Devices** on a paired device, generate a code, and select **Copy pairing link**. Open the link on the new device and select **Pair device**. The one-time code expires in five minutes and also works with manual entry. Revoke access for individual devices from the same settings page.

A profile export references its OpenCode connection by ID. Credentials stay in the gateway’s private SQLite database. When moving a profile to another gateway, register the connection there and use its ID in the profile JSON before importing.

## OpenCode profiles and audio

In **Settings → OpenCode**, select the OpenCode instance for the current profile. Profiles can share an OpenCode instance and have their own personas and voices. Use the Assistant picker in Voice or Transcript to switch between saved profiles. Switching profiles ends the current conversation, and your next message goes to the selected assistant.

Different assistant profiles can run at the same time on different paired devices. When the selected profile already has an active OpenCode conversation on another device, **Take over** moves its microphone and playback to this device and keeps the session and work in progress. To resume an earlier session, open **Browse OpenCode sessions** and select it. fhone returns to Voice with that session and its profile selected.

Set a working directory, agent, or OpenCode provider/model ID in the same section. Blank fields use the configured project defaults or the selected OpenCode server's defaults. Connection, agent, and model changes apply when you start a new conversation.

Type or speak any request in the conversation. The gateway sends both to the selected native OpenCode session. The profile's **Persona prompt** and language apply to both typed and spoken turns in that session. The gateway shows and reads the text that OpenCode marks as its reply. A model that returns only unmarked text produces a turn error and keeps the conversation open. **Enable microphone** keeps the context from earlier typed messages. For work that uses tools, you get a brief acknowledgment while it runs and the agent's summary or blocker afterward. OpenCode permission requests and forms appear in the transcript. **Tasks** shows existing background work.

In **Settings → Profile**, set **Voice ID** and **Persona prompt**, then select **Save profile**. **Settings → Audio** holds the provider, speech models, microphone, speakers, and listening controls. The model inputs suggest values when the endpoint provides a compatible catalog and accept compatible IDs you type. Saved transcription, speech synthesis, voice ID, and persona changes apply on the next turn in a modular voice conversation. Start speaking or select **Interrupt playback** to stop the audio and interrupt the active OpenCode turn. **End conversation** closes the microphone and ends the local session.

On Android, use the speaker and handset icons beside **Settings** to switch between speakerphone and the earpiece after granting microphone permission. **Settings → Audio** also includes the system default route and **Speaker volume**, which starts at 70%. fhone remembers the route and volume on that device.

## Verify

```sh
bun install --frozen-lockfile
bun run check
bun run build
bun run test
bunx playwright install chromium
bun run test:browser
```

See [testing](docs/testing.md) for the plugin, native clients, and checks that require real audio devices.

fhone is licensed under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) and [security reporting](SECURITY.md).
