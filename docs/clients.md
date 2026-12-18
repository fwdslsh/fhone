# Desktop clients and KDE

The desktop app can set up a local gateway or connect to an existing one. For a KDE widget or remote gateway, use [setup and device pairing](setup.md).

## macOS menu bar and Windows system tray

Build on the target operating system with Bun and Node.js 22.12 or newer.

```sh
bun install --frozen-lockfile
cd packages/desktop
npm ci
```

On macOS, run `npm run dist:mac` to build a disk image. On Windows, run `npm run dist:win` to build an installer. The installer is written to `packages/desktop/dist/`. Use `npm start` to launch a development copy. Distribution builds need signing credentials and macOS notarization where applicable.

On first launch, choose a hosting option or enter the address of an existing gateway. Use HTTPS for remote gateways. Local gateways can use HTTP.

Click the tray or menu-bar icon to show or hide the app. Closing the window hides it so an active conversation can continue. Select **End conversation** to release the microphone. The tray menu can reload the app, change gateways, toggle **Keep on top**, or quit. Pairings are stored separately for each gateway.

See the [desktop testing checklist](desktop-testing.md).

## KDE Plasma widget

Install the Plasma package from the checkout.

```sh
./setup.sh widget
```

Add **fhone** from **Add Widgets**, set **Gateway URL** to your gateway's HTTPS address, and enter the pairing code. The widget requires Qt WebEngine 6.8 or later, Qt WebChannel, Kirigami, and KNotifications QML. **Reload Assistant** is available under **Settings → Devices** and in the Plasma context menu.
