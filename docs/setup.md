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
2. Choose the path that fits.

   | Choose | What you need |
   | --- | --- |
   | **OpenCode included with fhone** | Fhone runs a dedicated OpenCode in a private workspace. Choose a detected API key or enter one. An OpenCode Console key covers chat and voice. [OpenCode Console](https://opencode.ai/console) |
   | **Connect to an existing setup → Pairing link or fhone address** | Paste the complete pairing link, or enter the fhone address and a separate code if you have one. Select **Connect**, then **Pair device** if prompted. |
   | **Connect to an existing setup → OpenCode on this computer** | OpenCode 2 installed here. If needed, fhone installs the plugin and restarts the OpenCode service when you finish. |
   | **Connect to an existing setup → OpenCode on another computer** | An OpenCode 2 server with the fhone plugin. Enter the OpenCode server’s HTTPS address and password. |
   | **Host fhone with Docker** | Docker Compose and an OpenCode 2 server the container can reach. |

3. If the wizard asks for voice settings, enter them and select **Continue → Test and preview → Finish**. Docker and a newly installed local OpenCode plugin open the pairing screen with the code filled in. A configured gateway offers **Open fhone** or **Save and open fhone**.

See the [setup workflow diagram](setup-workflow.md) for the steps and options on each path.

Dedicated setup can detect saved provider API keys from OpenCode 1 or a running local OpenCode 2 service. If it finds one Console key, it selects it. Testing copies the selected key into fhone’s dedicated OpenCode. A Console key covers chat and speech. For an account you signed into through your browser, connect to the existing OpenCode instance to use that account. [OpenCode provider accounts](https://opencode.ai/docs/cli/providers/#accounts)

When you bring your own speech service, enter its address and key once. Turn on **Use a separate playback service** if a different service reads replies aloud. Addresses can include a prefix such as `/v1`. **Find models** and **Find voices** load provider suggestions and fill a blank field when the service returns a single confirmed match.

To share dedicated OpenCode with a phone, turn on **Allow phone access** on the last step. [Experimental phone access](desktop-phone-access.md)

If the plugin is installed, ask OpenCode **Set up fhone**. The link opens the wizard and checks for the OpenCode instance that sent it. Enter its address and password if prompted. Fhone skips voice setup when the gateway is already configured and pairs the desktop when you open it. [OpenCode setup](../packages/opencode-plugin/README.md#ask-opencode-to-set-up-fhone)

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
3. On a phone or browser, open the link. In the desktop app, choose **Connect to an existing setup → Pairing link or fhone address**, paste the link, and select **Connect**. Select **Pair device** to confirm pairing.

A code works once and expires after five minutes. Use **Settings → Devices** to revoke a device.
