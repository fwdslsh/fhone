# Start fhone

1. Start Docker with Compose. On a Mac or Windows PC, open Docker Desktop and wait for it to finish starting. [Install Docker Compose](https://docs.docker.com/compose/install/).
2. Extract the setup package. On macOS, double-click **start-fhone.command**. On Windows, double-click **start-fhone.cmd** with Docker Desktop set to use Linux containers. On Linux, open a terminal in the folder and run `./setup.sh`. Wait for the setup page to open in your browser.
3. Select **Pair this browser**. Enter your existing OpenCode server URL and credentials if required, then add the speech-to-text and text-to-speech services for voice. Include any API prefix such as `/v1` in the speech service URLs.
4. Select **Open fhone** to start using the app. Use **Get a pairing code** on the last setup page to pair a phone or widget.

If the browser fails to open, use the address and code shown by the launcher. If a link or code expires, reopen the launcher or run `./setup.sh pair`. **Settings → Devices** can also issue codes from any paired device.

For unattended setup on Windows, use `bash setup.sh --json` from WSL with Docker Desktop integration enabled. From PowerShell, you can also start a prebuilt release and request JSON directly.

```powershell
$env:FHONE_IMAGE = (Get-Content fhone-image -Raw).Trim()
docker compose up --wait --no-build --pull missing
docker compose exec -T fhone bun packages/gateway/src/main.ts pair code --json http://localhost:4174/
```

The default address is `http://localhost:4174/` on the machine running fhone. To pair a phone, serve the same app at a private HTTPS address that reaches that machine.
