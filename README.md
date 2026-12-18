# fhone

**Talk to your OpenCode agents from your phone or desktop.** fhone is a self-hosted voice and text client for OpenCode 2.x from [fwdslsh](https://fwdslsh.dev/).

- Pick up an existing OpenCode session or hand a live conversation over to another device.
- Speak, type, or interrupt a reply. Review the transcript and answer OpenCode approvals as you go.
- Switch between assistants with their own OpenCode connection, persona, and voice.

## Try it

1. Start Docker with Compose. Have your OpenCode 2 server URL and speech service details handy. [Service requirements](docs/deployment.md#service-requirements)
2. [Download and extract fhone](https://github.com/fwdslsh/fhone/archive/refs/heads/main.zip). Double-click `setup.command` on macOS or `setup.cmd` on Windows. On Linux, run `bash setup.command` from the extracted folder.
3. In the browser, select **Pair this browser**, connect OpenCode and your speech services, then select **Open fhone**.

Once it works, use **Settings → Devices** to pair a phone or another browser. For setup without Docker, install the [OpenCode server plugin](packages/opencode-plugin/README.md).

## Guides

- [Setup and device pairing](docs/setup.md)
- [Using fhone](docs/usage.md)
- [macOS, Windows, and KDE clients](docs/clients.md)
- [Deployment and preconfiguration](docs/deployment.md)
- [Development and testing](docs/testing.md)

[MIT License](LICENSE) · [Third-party notices](docs/licenses.md) · [Security](SECURITY.md)
