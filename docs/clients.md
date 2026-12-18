# Desktop clients and KDE

The desktop app can set up a local gateway or connect to an existing one. For a KDE widget or remote gateway, use [setup and device pairing](setup.md).

## Desktop app from source

Build on the target operating system with Bun and Node.js 22.12 or newer.

```sh
bun install --frozen-lockfile
cd packages/desktop
npm ci
```

Run `npm run dist:mac` to build a macOS disk image, `npm run dist:win` for a Windows installer, or `npm run dist:linux` for a Linux AppImage. Downloads go in `packages/desktop/dist/`. Each build fetches the pinned native OpenCode binary for its target. For development, run `npm run build:plugin` and `npm run prepare:opencode` before `npm start` to test dedicated setup.

On first launch, choose **Start on this computer** for the bundled OpenCode, or **Connect to an existing setup** to reuse a pairing link, fhone address, or OpenCode installation. Reopen the wizard with **Gateway setup** in the tray menu. Use HTTPS for remote gateways. Local gateways can use HTTP. [Wizard paths](setup-workflow.md)

Click the tray or menu-bar icon to show or hide the app. Closing the window hides it so an active conversation can continue. Select **End conversation** to release the microphone. The tray menu can reload the app, change gateways, toggle **Keep on top**, or quit. Pairings are stored separately for each gateway.

See the [desktop testing checklist](desktop-testing.md).

## KDE Plasma widget

Download the `.plasmoid` from [fhone releases](https://github.com/fwdslsh/fhone/releases). In Plasma’s widget picker, choose **Get New Widgets → Install Widget From Local File** and select it. From a checkout or extracted terminal setup bundle, you can also run:

```sh
./setup.sh widget
```

Add **fhone** from **Add Widgets**, set **Gateway URL** to your gateway's HTTPS address, and enter the pairing code. The widget requires Qt WebEngine 6.8 or later, Qt WebChannel, Kirigami, and KNotifications QML. **Reload Assistant** is available under **Settings → Devices** and in the Plasma context menu.
