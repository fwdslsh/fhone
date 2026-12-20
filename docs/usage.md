# Use fhone

## Continue a conversation

Use the clock button in **Voice** or **Transcript** to browse OpenCode sessions by instance. Opening a session restores its recent transcript and assistant profile. If the session started outside fhone, choose a profile for that instance and fhone remembers it when you continue. Select **New conversation** to start fresh.

Speak or type into the same native OpenCode session. **Enable microphone** keeps the context from your typed messages. Speak over a reply or select **Interrupt playback** to cut in. **End conversation** closes the microphone and ends the local voice session.

If the selected assistant already has an active conversation on another paired device, **Take over** moves microphone and playback to this device while keeping the same session and work in progress. Other profiles can run independently on other devices.

## Choose an assistant and voice

Use the assistant picker in **Voice** or **Transcript** to switch profiles. With separate speech services or built-in local speech, you can also say the assistant’s name while the microphone is on.

In **Settings → OpenCode**, choose an instance and optionally set its working directory, agent, or provider and model. Profiles can share one OpenCode instance. Connection, agent, and model changes apply to the next conversation.

In **Settings → Profile**, edit the **Persona prompt**, language, and **Voice ID**. **Settings → Audio** controls the speech provider and models, microphone, speakers, and listening settings. You can type model IDs even when a provider has no catalog. Voice and persona changes apply on the next turn.

Say “April, check the build” and then “Rhiza, what’s next on the roadmap?” Each request goes to the assistant you address, even if another assistant is still working. “Switch to April” selects April without sending a message. Name one assistant per request. If transcription spells an assistant’s name in different ways, enter the alternate spellings in **Settings → Profile → Spoken names**, separated by commas.

Each assistant keeps its own OpenCode conversation. Switching back resumes the open conversation or the most recent one that device used for that profile. Replies share a queue with about one second between speakers. The assistant picker and transcript follow the reply as it starts playing. Speak during the pause to hold the queue. A follow-up without a name goes to the assistant shown beside the mic, and its reply gets up to three seconds to start before other ready replies play. **End conversation** closes the selected conversation.

With the desktop’s built-in speech provider, use **Settings → Profile → Voice** to choose a voice. **Import voice** accepts a 1–30 second WAV and plays a synthesized preview. Use a clear recording of one speaker. Fhone keeps the recording on the desktop running Pocket TTS. Select **Save profile** to apply the voice to that profile. **Provider default** uses the voice chosen during setup.

On Android, use the speaker and handset icons beside **Settings** to choose speakerphone or earpiece. Adjust **Speaker volume** under **Settings → Audio**. fhone remembers the route and volume on that device.

A profile export references its OpenCode connection by ID. To import a profile into another gateway, register the connection there and use its ID in the exported JSON. Credentials stay in the gateway database.

## Review work

Open **Transcript** to see the conversation, answer OpenCode permission requests, or complete forms. Tool work can get a brief spoken acknowledgment followed by a summary or blocker. Open **Task History** from the transcript to see background work.
