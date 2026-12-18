# fhone for OpenCode 2

This server plugin runs the fhone gateway inside a Bun-based OpenCode 2 server. It serves the fhone web app and uses the existing speech-to-text and text-to-speech endpoints. The packaged install was tested with OpenCode 2.2.6 on Linux.

Use **Use local OpenCode** in desktop setup or `./setup.sh opencode --config FILE` to install and configure the plugin. See [setup](https://github.com/fwdslsh/fhone/blob/main/docs/setup.md#terminal) for the config format. Guided setup starts the gateway locally on port 4175.

## Install and pair manually

1. Extract the `fhone-opencode-plugin-<version>.tgz` from [fhone releases](https://github.com/fwdslsh/fhone/releases) to a folder you can keep. Add the absolute path to its extracted `package` directory to the `plugins` array in your global `opencode.json(c)`. Preserve the other plugins in that array. On Windows, use forward slashes in the path.
2. Restart the OpenCode background service. Run these commands where the plugin is configured.

   ```sh
   opencode service restart
   opencode api GET /api/plugin
   opencode api POST /api/rpc/fhone/pair --data '{}'
   ```

3. Open the returned `pairUrl` and select **Pair device**. For the desktop app or KDE widget, enter `url` as its gateway and use `code`. Set your speech services in **Settings → Audio** if you did not supply a config file. Each code works once and expires after five minutes.

The default client address is `http://127.0.0.1:4174`. The plugin detects its own registered OpenCode background service when available. If you use a foreground OpenCode server or another instance, add its connection in **Settings → OpenCode**.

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
