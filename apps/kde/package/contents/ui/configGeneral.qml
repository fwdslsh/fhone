import QtQuick
import QtQuick.Controls as Controls
import org.kde.kirigami as Kirigami

Kirigami.FormLayout {
    property alias cfg_gatewayUrl: gateway.text

    Controls.TextField {
        id: gateway
        Kirigami.FormData.label: qsTr("Gateway URL")
        placeholderText: "https://fhone.example.net/"
        selectByMouse: true
        validator: RegularExpressionValidator {
            regularExpression: /^(https:\/\/[^\/\s@?#]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?)\/?$/
        }
    }
}
