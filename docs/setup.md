# Set up fhone

## Downloads

Choose an asset from [fhone releases](https://github.com/fwdslsh/fhone/releases).

| Platform or use | Asset |
| --- | --- |
| macOS on Apple silicon / Intel | `fhone-<version>-macos-arm64.dmg` / `fhone-<version>-macos-x64.dmg` |
| Windows on Intel or AMD / Arm | `fhone-<version>-windows-x64-setup.exe` / `fhone-<version>-windows-arm64-setup.exe` |
| Linux on Intel or AMD / Arm | `fhone-<version>-linux-x86_64.AppImage` / `fhone-<version>-linux-arm64.AppImage` |
| KDE Plasma 6 | `fhone-kde-<version>.plasmoid` |
| Terminal setup | `fhone-setup-<version>.zip` |
| Manual OpenCode plugin installation | `fhone-opencode-plugin-<version>.tgz` |
| Prebuilt Docker image | [Docker image archives](deployment.md#load-a-prebuilt-image) |

Each release includes a `SHA256SUMS` file. The macOS and Windows builds may prompt for confirmation because they ship without a Developer ID or Authenticode signature.

## Desktop app

1. Download your platform’s desktop app. On macOS, open the DMG and drag fhone to Applications. On Windows, run the installer. On Linux, make the AppImage executable and open it. For a source build, see [desktop clients](clients.md).
2. Choose **Use something I already run** or **Set up a new gateway**, then select the option that matches your setup.

   | If you have | Choose |
   | --- | --- |
   | A fhone URL or pairing code | **fhone gateway**. Enter the address and, if needed, a code from a paired device or the gateway host. |
   | OpenCode 2 installed here | **OpenCode on this computer**. Fhone can install its plugin and restart the OpenCode background service during setup. |
   | An OpenCode 2 server with the fhone plugin | **OpenCode on another computer**. Enter the OpenCode server’s HTTPS address and password. |
   | A desktop that needs its own OpenCode and gateway | **Dedicated OpenCode**. The app includes both. Use an [OpenCode Console key](https://opencode.ai/console) with pay-as-you-go credits or your own speech services. |
   | Docker Compose and a reachable OpenCode 2 server | **Docker gateway**. Fhone hosts the gateway in Docker and connects to the OpenCode server you enter. |

3. Follow the connection check. For a new voice setup, enter your speech settings, select **Continue**, then **Test and preview**. Select **Finish** when the checks pass. Docker and a fresh local OpenCode plugin installation open the pairing screen with the code filled in.

Voice endpoints can include a prefix such as `/v1`. Use **Find models** and **Find voices** to load provider suggestions. Dedicated OpenCode can run alongside another OpenCode installation. To share it with a phone, use **Advanced** on the last step. [Experimental phone access](desktop-phone-access.md)

If the plugin is installed, ask OpenCode **Set up fhone**. The link opens directly at the connection step. A configured gateway skips voice setup and opens already paired. [OpenCode setup](https://github.com/fwdslsh/fhone/tree/main/packages/opencode-plugin#ask-opencode-to-set-up-fhone)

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

The terminal setup ZIP includes the OpenCode plugin. From a checkout, run `bun install --frozen-lockfile` and `bun run package:opencode` first, or unpack the plugin release and pass `--plugin /path/to/unpacked/package`. On Windows, make the native `opencode.exe` available on PATH.

```sh
./setup.sh opencode --config /path/to/fhone-setup.json
```

Open the printed link on the device and select **Pair device**. Running setup again keeps the existing gateway configuration. For a fresh code, run `./setup.sh pair docker` or `./setup.sh pair opencode`. Add `--json` to get the gateway address, expiry, and pairing link in machine-readable form.

On KDE Plasma 6, run `./setup.sh widget` and add **fhone** from Plasma’s widget picker. Enter the gateway address, then pair using a fresh code.

## Pair another device

1. Serve the gateway at an [HTTPS address](deployment.md) reachable from the device.
2. Open **Settings → Devices** on a paired device, generate a code, and select **Copy pairing link**.
3. Open the link on the new device and select **Pair device**. In the desktop app, choose **fhone gateway** under **Use something I already run** and enter the gateway address and code.

A code works once and expires after five minutes. Use **Settings → Devices** to revoke a device.
