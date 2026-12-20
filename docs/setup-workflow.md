# Desktop setup workflow

A choice opens its next step immediately. **OpenCode included with fhone** and an OpenCode setup link advance after a successful connection check. A gateway with saved voice settings skips voice setup and offers to open fhone.

```mermaid
flowchart TD
    Start["How will you use fhone?"]
    Start -->|Use your OpenCode when detected| Local["Find OpenCode 2 on this computer"]
    Start -->|OpenCode included with fhone| BuiltIn["Start the included OpenCode"]
    Start -->|Connect to an existing setup| Existing["What do you already have?"]
    Start -->|Host fhone with Docker| Docker["Check Docker Compose"]
    Existing -->|Pairing link or fhone address| Link["Paste a link or enter an address and optional separate code"]
    Existing -->|Use an existing fHold Assistant| Fhold["Select a running fHold Assistant on this computer"]
    Fhold -->|Gateway enabled| Open
    Fhold -->|Enable and connect using fHold CLI| Restart["Confirm the Assistant restart"]
    Restart --> Open
    Fhold -->|Pairing link or saved address| Link
    Existing -->|OpenCode on this computer| Local
    Existing -->|OpenCode on another computer| Remote["Enter the OpenCode address and password"]
    Handoff["Open fhone setup from OpenCode"] --> Linked["Find the OpenCode server that sent the setup link"]
    Linked -->|Found and needs voice setup| Voice
    Linked -->|Found and already configured| Open
    Linked -->|Needs the server address and password| Remote
    Link -->|Connect| Enrollment["Open fhone and confirm pairing if required"]
    Docker -->|Docker Compose is ready| DockerServer["Enter the server URL and choose authentication"]
    DockerServer --> Voice
    BuiltIn -->|Started and needs a model and voice| Model["Use a saved API key or enter one"]
    Model -->|OpenCode Console speech| Preview
    Model -->|Use separate speech services| Voice
    BuiltIn -->|Already configured| Open
    Local -->|Set up voice| Voice
    Local -->|Already configured| Open
    Remote -->|Set up voice| Voice
    Remote -->|Already configured| Open
    Voice["Choose voice services"] -->|Continue| Preview["Try speaking on local OpenCode or play the test sample"]
    Preview -->|Correct settings| Voice
    Preview -->|Checks pass| Finish["Finish"]
    Finish --> Finished["Open fhone and pair if required"]
    Open["Open fhone"]
```

| Step | What you can choose or enter |
| --- | --- |
| Connect to fhone | Paste a complete pairing link or enter a fhone address and an optional separate pairing code. |
| Connect to fHold | Select a running local Docker Assistant. With a compatible fHold CLI, you can enable its gateway and confirm the restart. Fhone pairs the desktop automatically. |
| Connect to OpenCode | Local setup checks for OpenCode 2 and can install the plugin when you finish. For an OpenCode server elsewhere, enter its HTTPS address and password and use a server with the fhone plugin already installed. |
| Host fhone with Docker | Once Compose is ready, enter an OpenCode server address reachable from Docker. Choose no authentication, username and password, or an API key. |
| Set up your model and voice | Use a detected OpenCode account or choose a provider key for the bundled OpenCode. With OpenCode on this computer, choose local speech, Console speech where available, or your own service. Use **Play sample** to preview a built-in voice. For custom services, enter the address and key once, or enable **Use a separate playback service**. |
| Test and preview | Select **Try speaking** on the local OpenCode path for a short recorded exchange. **Test and preview** plays a preset sample. Use **Back** to correct fields and try again. The final options include experimental phone access for the included assistant and, on Linux where offered, the Plasma desktop widget. |
| Finish | The included assistant and existing OpenCode connections with the fhone plugin can pair the desktop automatically. Docker and a newly installed local plugin open the pairing confirmation with a code filled in. |

Each connection check shows a retry or the next action when it needs your help. **Back** keeps entries in the current setup window. [Setup guide](setup.md) · [Phone access](desktop-phone-access.md)
