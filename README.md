# fhone

**Talk to your OpenCode agents from your phone or desktop.** Ask for work out loud, move on to the next thing while it runs, and hear the answer when it’s ready. fhone is an open-source, self-hosted voice and text client for OpenCode 2.x from [fwdslsh](https://fwdslsh.dev/).

**See it in action (58 seconds, with sound).** Two assistants share one microphone in the real app, with scripted assistant replies.

https://github.com/user-attachments/assets/7d1c8b57-696a-48ec-a077-279030dd74a3

## What you can do

- **Switch assistants by name.** Say “April, check the build,” then “Rhiza, what’s next on the roadmap?” Each request goes to the assistant you named, even while another is still working.
- **Hear one reply at a time.** Replies wait their turn, and the screen follows whoever is speaking.
- **Talk, type, or cut in.** Speak over a reply to interrupt it, or type into the same conversation.
- **Pick up where you left off.** Continue an existing OpenCode session, or move a live conversation to another paired device.
- **Keep an eye on the work.** Read the transcript, check background tasks, and answer OpenCode permission requests.
- **Make each assistant your own.** Give each one its own OpenCode connection, model, persona, and voice.
- **Keep your voice on your computer.** Built-in English speech needs no speech account or API key. You can also connect your own speech services.

## Get started

1. **Install the app** for macOS, Windows, or Linux. [Download fhone](https://github.com/fwdslsh/fhone/releases)
2. **Pick your OpenCode.** Choose **Use your OpenCode** if it appears. If you don’t have OpenCode, choose **OpenCode included with fhone**.
3. **Choose your voice.** Under **Speech**, select **On this computer**. The one-time download is about 128 MB.
4. **Start talking.** Select **Try speaking**, say a short phrase, and hear OpenCode answer. Then select **Finish**.

fhone is in beta, and the macOS and Windows apps aren’t signed yet, so your computer may ask you to confirm before opening them. Your chat model may need its own account or API key. [Full desktop setup](docs/setup.md#desktop-app)

### Add your phone or a server

- **Phone or another computer:** open a one-time pairing link. Phones need a private HTTPS address to use the microphone. [Pair a device](docs/setup.md#pair-another-device) · [Phone access from the desktop app (experimental)](docs/desktop-phone-access.md)
- **Server:** run fhone with Docker or as an OpenCode plugin. [Terminal setup](docs/setup.md#terminal)
- **KDE Plasma 6:** add the desktop widget. [KDE widget](docs/clients.md#kde-plasma-widget)

## Guides

- [Setup and device pairing](docs/setup.md)
- [Using fhone](docs/usage.md)
- [macOS, Windows, and KDE clients](docs/clients.md)
- [Deployment and preconfiguration](docs/deployment.md)
- [Development and testing](docs/testing.md)

[MIT License](LICENSE) · [Third-party notices](docs/licenses.md) · [Security](SECURITY.md)
