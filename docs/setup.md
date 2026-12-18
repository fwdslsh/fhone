# Set up fhone

## Desktop app

1. Install the macOS or Windows app from [fhone releases](https://github.com/fwdslsh/fhone/releases). For a source build, see [desktop clients](clients.md).
2. Open fhone and choose a gateway.

   | Choice | What you need |
   | --- | --- |
   | Connect existing | The gateway address and, for a new device, a pairing code from its host or another paired device. |
   | Set up Docker | Docker running with Compose, an OpenCode 2 server the container can reach, and your speech services. |
   | Use local OpenCode | OpenCode 2 installed on this computer and your speech services. Setup installs the plugin and restarts the local OpenCode background service. |

3. For a new gateway, enter the transcription and speech service URLs, model IDs, and voice ID. Include the API prefix, such as `/v1`. Select **Set up and connect**.
4. Select **Pair device** in fhone. Setup carries the one-time code into this screen.

The macOS menu-bar and Windows tray clients are part of the app. KDE users can install the widget with the CLI below or from desktop setup when running it on Plasma.

## Terminal

Run these commands from a checkout or extracted setup bundle with [Node.js](https://nodejs.org/) 22 or newer, or [Bun](https://bun.sh/). On Windows, use `setup.cmd` with the same arguments. Docker and OpenCode commands use tools installed on the host where you run setup.

Save a private JSON file with your connection details. Supply an optional `token` for each speech service that needs an API key.

```json
{
  "opencode": {
    "url": "https://opencode.example.com",
    "auth": "basic",
    "username": "opencode",
    "password": "your-opencode-password"
  },
  "stt": {"url": "https://transcription.example.com/v1", "model": "whisper-1"},
  "tts": {"url": "https://speech.example.com/v1", "model": "tts-1"},
  "voice": "alloy"
}
```

For Docker, use `"auth": "none"` for a private unauthenticated server or `"auth": "bearer"` with `token`. Keep this file outside a public checkout and accessible only to your account. For a local OpenCode plugin, omit the `opencode` object.

```sh
./setup.sh docker --config /path/to/fhone-setup.json
```

For OpenCode, first unpack the plugin release or build it using `bun install --frozen-lockfile` and `bun run package:opencode`. Pass `--plugin /path/to/unpacked/package` if the built plugin lives outside the checkout or setup bundle. On Windows, make the native `opencode.exe` available on PATH.

```sh
./setup.sh opencode --config /path/to/fhone-setup.json
```

Open the printed link on the device and select **Pair device**. Running setup again keeps the existing gateway configuration. For a fresh code, run `./setup.sh pair docker` or `./setup.sh pair opencode`. Add `--json` to get the gateway address, expiry, and pairing link in machine-readable form.

On KDE Plasma 6, run `./setup.sh widget` and add **fhone** from Plasma’s widget picker. Enter the gateway address, then pair using a fresh code.

## Pair another device

1. Serve the gateway at an [HTTPS address](deployment.md) reachable from the device.
2. Open **Settings → Devices** on a paired device, generate a code, and select **Copy pairing link**.
3. Open the link on the new device and select **Pair device**. In the desktop app, choose **Connect existing** and enter the gateway address and code.

A code works once and expires after five minutes. Use **Settings → Devices** to revoke a device.
