# Set up fhone

1. Start [Docker with Compose](https://docs.docker.com/compose/install/). On Windows, use Linux containers.
2. Open the extracted fhone folder. Double-click `setup.command` on macOS or `setup.cmd` on Windows. On Linux, open a terminal in the folder and run `bash setup.command`.
3. When the wizard opens, select **Pair this browser**. Enter your OpenCode server URL and any required credentials. Add your transcription and speech synthesis services, including any API prefix such as `/v1`.
4. Select **Open fhone**.

The launcher starts the gateway, waits for it to be ready, and opens the setup page with a one-time code. If the browser does not open, use the address and code printed in the terminal. Run the launcher again if the code expires. On macOS and Linux, `bash setup.command pair` can issue a new code without starting Docker.

The gateway defaults to `http://localhost:4174/`. Set `FHONE_PORT` before running the launcher if that port is in use.

## Pair another device

1. Serve the gateway at an HTTPS address reachable from the device. [Remote access](https://github.com/fwdslsh/fhone/blob/main/docs/deployment.md)
2. Open **Settings → Devices** on a paired device, generate a code, and select **Copy pairing link**.
3. Open the link on the new device and select **Pair device**. For a desktop companion or widget, enter the gateway address and the code.

A code works once and expires after five minutes. Use **Settings → Devices** to revoke a device.
