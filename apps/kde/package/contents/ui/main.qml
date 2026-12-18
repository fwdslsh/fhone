import QtQuick
import QtQuick.Layouts
import QtWebEngine
import QtWebChannel
import org.kde.kirigami as Kirigami
import org.kde.notification as Notifications
import org.kde.plasma.components as PlasmaComponents
import org.kde.plasma.core as PlasmaCore
import org.kde.plasma.plasmoid

PlasmoidItem {
    id: root
    property WebEngineView browser: null
    property bool failed: false
    property bool loaded: false
    property bool waitingForActivation: false
    property bool pendingStartOnly: false
    readonly property bool inPanel: Plasmoid.formFactor === PlasmaCore.Types.Horizontal ||
                                    Plasmoid.formFactor === PlasmaCore.Types.Vertical
    readonly property string gateway: originOf(Plasmoid.configuration.gatewayUrl)
    preferredRepresentation: inPanel ? compactRepresentation : fullRepresentation

    Plasmoid.contextualActions: [
        PlasmaCore.Action {
            text: qsTr("Reload Assistant")
            icon.name: "view-refresh"
            enabled: root.gateway !== ""
            onTriggered: root.reloadAssistant()
        }
    ]

    function reloadAssistant() {
        if (!gateway)
            return
        if (!browser) {
            expanded = true
            return
        }
        loaded = false
        browser.reloadAndBypassCache()
    }

    function originOf(url) {
        const match = String(url).match(/^(https?:\/\/[^/?#\s@]+)(?:[/?#]|$)/i)
        if (!match)
            return ""
        return match[1].toLowerCase().replace(/^https:(.*):443$/, "https:$1").replace(/^http:(.*):80$/, "http:$1")
    }

    function safeHttps(url) {
        return /^https:\/\/[^/?#\s@]+(?:[/?#]|$)/i.test(String(url))
    }

    function activateConversation(startOnly) {
        if (!loaded || failed) {
            expanded = true
            waitingForActivation = true
            pendingStartOnly = Boolean(startOnly)
            if (failed && gateway)
                root.reloadAssistant()
            return
        }
        bridge.activate(Boolean(startOnly))
    }

    Connections {
        target: Plasmoid
        function onActivated() { root.activateConversation() }
    }

    compactRepresentation: MouseArea {
        implicitWidth: Kirigami.Units.iconSizes.medium
        implicitHeight: implicitWidth
        hoverEnabled: true
        acceptedButtons: Qt.LeftButton | Qt.MiddleButton
        Accessible.name: qsTr("fhone")
        Accessible.role: Accessible.Button
        Accessible.onPressAction: {
            root.expanded = !root.expanded
            if (root.expanded)
                root.activateConversation(true)
        }
        onClicked: function(mouse) {
            if (mouse.button === Qt.MiddleButton)
                root.activateConversation()
            else {
                root.expanded = !root.expanded
                if (root.expanded)
                    root.activateConversation(true)
            }
        }
        Kirigami.Icon {
            anchors.centerIn: parent
            width: Math.min(parent.width, parent.height)
            height: width
            source: root.failed ? "network-disconnect" : "audio-input-microphone"
            active: parent.containsMouse
        }
    }

    fullRepresentation: Item {
        Layout.minimumWidth: 245
        Layout.minimumHeight: 220
        Layout.preferredWidth: root.inPanel ? 425 : 375
        Layout.preferredHeight: 430
        ColumnLayout {
            anchors.centerIn: parent
            visible: root.failed || !root.gateway
            spacing: Kirigami.Units.smallSpacing

            Kirigami.Icon {
                source: "network-disconnect"
                Layout.alignment: Qt.AlignHCenter
                Layout.preferredWidth: Kirigami.Units.iconSizes.large
                Layout.preferredHeight: Layout.preferredWidth
            }
            PlasmaComponents.Label {
                text: root.gateway ? qsTr("Cannot reach gateway") : qsTr("Set a gateway URL")
                Layout.alignment: Qt.AlignHCenter
            }
            PlasmaComponents.Button {
                text: qsTr("Retry")
                visible: root.gateway !== ""
                Layout.alignment: Qt.AlignHCenter
                onClicked: root.reloadAssistant()
            }
        }

        WebEngineView {
            id: view
            Component.onCompleted: root.browser = view
            Component.onDestruction: {
                if (root.browser === view) {
                    root.browser = null
                    root.loaded = false
                }
            }
            anchors.fill: parent
            visible: !root.failed && root.gateway !== ""
            url: root.gateway ? root.gateway + "/" : "about:blank"
            profile: webProfile
            webChannel: channel
            lifecycleState: WebEngineView.Active
            backgroundColor: Kirigami.Theme.backgroundColor
            settings.playbackRequiresUserGesture: false
            settings.localContentCanAccessFileUrls: false
            settings.localContentCanAccessRemoteUrls: false
            settings.javascriptCanOpenWindows: false
            userScripts.collection: [{
                name: "Assistant WebChannel",
                sourceUrl: "qrc:///qtwebchannel/qwebchannel.js",
                injectionPoint: WebEngineScript.DocumentCreation,
                worldId: WebEngineScript.MainWorld,
                runsOnSubFrames: false
            }]

            onNavigationRequested: function(request) {
                if (String(request.url) !== "about:blank" && root.originOf(request.url) !== root.gateway)
                    request.reject()
            }
            onPermissionRequested: function(permission) {
                if (permission.permissionType === WebEnginePermission.PermissionType.MediaAudioCapture &&
                        root.gateway !== "" && root.originOf(permission.origin) === root.gateway)
                    permission.grant()
                else
                    permission.deny()
            }
            onContextMenuRequested: function(request) { request.accepted = true }
            onRenderProcessTerminated: {
                root.failed = true
                root.loaded = false
            }
            onLoadingChanged: function(info) {
                if (info.status === WebEngineView.LoadSucceededStatus && root.originOf(info.url) === root.gateway) {
                    root.failed = false
                    root.loaded = true
                    if (root.waitingForActivation)
                        activationTimer.restart()
                } else if (info.status === WebEngineView.LoadFailedStatus) {
                    root.failed = true
                    root.loaded = false
                }
            }
        }
    }

    WebEngineProfile {
        id: webProfile
        // Each placement keeps its own pairing and WebSocket connection.
        storageName: "converse-" + Plasmoid.id
        offTheRecord: false
        persistentCookiesPolicy: WebEngineProfile.NoPersistentCookies
        persistentPermissionsPolicy: WebEngineProfile.AskEveryTime
    }

    Timer {
        id: activationTimer
        interval: 750
        onTriggered: {
            root.waitingForActivation = false
            bridge.activate(root.pendingStartOnly)
        }
    }

    WebChannel { id: channel; registeredObjects: [bridge] }
    QtObject {
        id: bridge
        WebChannel.id: "assistant"
        readonly property var theme: ({
            background: String(Kirigami.Theme.backgroundColor),
            foreground: String(Kirigami.Theme.textColor),
            surface: String(Kirigami.Theme.alternateBackgroundColor),
            accent: String(Kirigami.Theme.highlightColor),
            border: String(Kirigami.Theme.disabledTextColor)
        })
        signal activate(bool startOnly)

        function reload(): void {
            if (root.originOf(root.browser?.url) === root.gateway)
                root.reloadAssistant()
        }
        function openUrl(url: string): bool {
            return root.loaded && root.originOf(root.browser?.url) === root.gateway &&
                    root.safeHttps(url) && Qt.openUrlExternally(url)
        }
        function notify(value: var): void {
            if (!root.loaded || root.originOf(root.browser?.url) !== root.gateway || !value)
                return
            const notification = notificationFactory.createObject(root, {
                title: root.plain(String(value.title ?? "")).slice(0, 90),
                text: root.plain(String(value.detail ?? "")).slice(0, 350),
                targetUrl: root.safeHttps(value.url) ? String(value.url) : ""
            })
            notification.sendEvent()
        }
    }
    function plain(text) {
        return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    }

    Component {
        id: notificationFactory
        Notifications.Notification {
            id: taskNotice
            property string targetUrl
            componentName: "plasma_workspace"
            flags: Notifications.Notification.DefaultEvent
            iconName: "audio-input-microphone"
            autoDelete: false
            defaultAction: Notifications.NotificationAction {
                label: qsTr("Show assistant")
                onActivated: root.expanded = true
            }
            actions: [Notifications.NotificationAction {
                label: taskNotice.targetUrl ? qsTr("Open issue") : qsTr("Show tasks")
                onActivated: {
                    if (taskNotice.targetUrl)
                        bridge.openUrl(taskNotice.targetUrl)
                    else
                        root.expanded = true
                }
            }]
            onClosed: destroy()
            onIgnored: destroy()
        }
    }
}
