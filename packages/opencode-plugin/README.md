# fhone for OpenCode 2

This server plugin runs the fhone gateway inside a Bun-based OpenCode 2 server. It serves the fhone web app and uses the existing speech-to-text and text-to-speech endpoints. The packaged install was tested with OpenCode 2.2.6 on Linux.

Choose **OpenCode on this computer** in desktop setup or `./setup.sh opencode --config FILE` to install and configure the plugin. See [setup](https://github.com/fwdslsh/fhone/blob/main/docs/setup.md#terminal) for the config format. Guided setup starts the gateway locally on port 4175.

## Install manually

Extract `fhone-opencode-plugin-<version>.tgz` and move its `package` folder into your global OpenCode `plugins` folder as `fhone`. The default is `~/.config/opencode/plugins/fhone`. Restart the background service with `opencode service restart`. [fhone releases](https://github.com/fwdslsh/fhone/releases) · [OpenCode plugin discovery](https://opencode.ai/docs/plugins/#discover)

## Ask OpenCode to set up fhone

1. Install the fhone desktop app and open an OpenCode session. Say **Set up fhone** and click **Open fhone setup**. If your OpenCode client can’t open app links, launch fhone and choose the OpenCode option under **Connect to an existing setup**.
2. Fhone selects the current local OpenCode service. For a remote service, enter its reachable OpenCode address and password in the setup window. Fhone checks that it’s the instance that opened setup.
3. Enter the speech service details, choose a voice, and select **Test and preview**. When the checks pass, select **Finish**. Fhone saves the default voice profile and opens the paired desktop client. Existing profiles keep their settings.
4. For a phone, choose **Pair phone…** from the fhone tray or menu-bar icon. Use an HTTPS gateway address the phone can reach.

## Pair a device

Run these on the host from a terminal outside the OpenCode chat.

```sh
opencode api GET /api/plugin
opencode api POST /api/rpc/fhone/pair --data '{}'
```

Open the returned `pairUrl` and select **Pair device**, or enter the gateway address and code in the desktop app or KDE widget. Each code works once and expires after five minutes.

The default client address is `http://127.0.0.1:4174`. The plugin uses its registered OpenCode background service when available. For a foreground server or a different instance, add its connection under **Settings → OpenCode**. If you paired a device before configuring speech, you can also add the services under **Settings → Audio**.

## Configure the host

Use the object form in `opencode.json(c)` to set options. All options are optional.

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/package",
      "options": {
        "port": 4174,
        "publicOrigin": "https://fhone.example.com",
        "configPath": "/absolute/path/to/fhone.yaml"
      }
    }
  ]
}
```

- `hostname` and `port` set the listener. The defaults are `127.0.0.1` and `4174`.
- `publicOrigin` is the HTTPS origin used by remote clients. Point the HTTPS proxy at the fhone listener, including its `/ws` WebSocket. Keep the OpenCode admin API private.
- `dataDir` sets the persistent folder for `assistant.sqlite`. It defaults to `$XDG_DATA_HOME/fhone` or `~/.local/share/fhone` on Unix and `%LOCALAPPDATA%\fhone` on Windows. Use a separate database for each running gateway.
- `configPath` loads a fhone YAML file for preconfigured instances and speech services. Omit it to configure the services in the browser.

**Unattended startup.** OpenCode can wait until a workspace is opened to load its plugins. For a host that must be reachable immediately after reboot, have the OpenCode service manager make an authenticated `GET /api/plugin` request after startup, then check the fhone listener at `/readyz`. When starting it manually, the `opencode api GET /api/plugin` command above opens the location. Repeat the pairing command once the plugin reports that it has loaded if the first call returns RPC unavailable.

To build a release from the fhone checkout, run `bun install` and `bun run package:opencode` at the repository root. The folder and npm archive are written to `packages/opencode-plugin/dist/`. The archive can also be published to an npm registry, where users can install its published name through `opencode plugin add`.
