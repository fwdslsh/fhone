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
2. Open fhone and choose a gateway.

   | Choice | What you need |
   | --- | --- |
   | Run on this computer | An [OpenCode Console API key](https://opencode.ai/console) from a workspace with pay-as-you-go credits. The desktop app includes OpenCode and the fhone gateway. |
   | Connect existing | The gateway address and, for a new device, a pairing code from its host or another paired device. |
   | Set up Docker | Docker running with Compose, an OpenCode 2 server the container can reach, and your speech services. |
   | Use local OpenCode | OpenCode 2 installed on this computer and your speech services. Setup installs the plugin and restarts the local OpenCode background service. |


For **Run on this computer**, enter your key, select **Test and preview**, then **Finish**. Fhone pairs the desktop automatically. Select **Use my own speech services** to enter separate endpoints and optionally connect an OpenAI chat model with an API key. Dedicated OpenCode runs while fhone is in the tray and keeps its settings, sessions, and pairing in the desktop app’s data folder. It can run alongside an existing OpenCode 1.x or 2.x installation. To pair a phone with this desktop, see [experimental phone access](desktop-phone-access.md).

For Docker or a local OpenCode installation, follow the host check, then enter your transcription and speech addresses, including any API prefix such as `/v1`. Use **Find models** and **Find voices** for provider suggestions. Select **Test and preview** to hear a sample and verify transcription. Then select **Set up and connect** and follow the pairing prompt.

Docker runs discovery and testing in a temporary container using the gateway image and network. Local OpenCode setup checks its background service and runs speech testing on the same computer before installing the plugin.

If the plugin is already installed, ask OpenCode **Set up fhone** and open the link it provides. Fhone selects your local OpenCode instance, takes you through the voice test, and pairs the desktop when you select **Finish**. [OpenCode setup](https://github.com/fwdslsh/fhone/tree/main/packages/opencode-plugin#ask-opencode-to-set-up-fhone)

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
3. Open the link on the new device and select **Pair device**. In the desktop app, choose **Connect existing** and enter the gateway address and code.

A code works once and expires after five minutes. Use **Settings → Devices** to revoke a device.
