# Deploy fhone

Run the [terminal setup launcher](setup.md#terminal) with Docker Compose, or use the [OpenCode server plugin](../packages/opencode-plugin/README.md). The Docker gateway stores pairings, profiles, and service credentials in a persistent volume mounted at `/data`. Keep that volume and its backups private. For the OpenCode included with the desktop app, see [Experimental phone access](desktop-phone-access.md).

To use the browser microphone on another device, serve fhone over a private or access-controlled HTTPS origin. Forward the whole origin, including the WebSocket upgrade at `/ws`. Set `ASSISTANT_ORIGIN` for Docker or `publicOrigin` for the OpenCode plugin to that HTTPS address. The Docker port defaults to 4174 and can be set with `FHONE_PORT`. The plugin installed by desktop or terminal setup listens locally on port 4175.

## Load a prebuilt image

Download the Docker archive for your Docker host architecture and extract the terminal setup ZIP from the same [GitHub release](https://github.com/fwdslsh/fhone/releases). On Intel or AMD, use the `docker-linux-amd64.tar.gz` archive. On Arm, use `docker-linux-arm64.tar.gz`. For example:

```sh
docker load -i /path/to/fhone-0.0.1-alpha.1-docker-linux-amd64.tar.gz
cd /path/to/fhone-setup
FHONE_IMAGE=fhone:0.0.1-alpha.1 ./setup.sh docker --config /path/to/fhone-setup.json
```

On Windows Command Prompt, run `set "FHONE_IMAGE=fhone:0.0.1-alpha.1"` before `setup.cmd docker --config FILE`. Use the downloaded release version in the image tag. The setup ZIP can also build the gateway locally if you leave `FHONE_IMAGE` unset.

## Configure services ahead of time

Save this example as `config.local.yaml` and enter your service URLs and model IDs. Put the referenced credentials in a private `.env.fhone` file. If a service has no authentication, remove its `token` or `password` field.

```yaml
voice:
  default: speech
  providers:
    speech:
      type: modular
      stt:
        url: https://transcription.example.com/v1
        model: whisper-1
        token: '${FHONE_STT_TOKEN}'
      tts:
        url: https://speech.example.com/v1
        model: tts-1
        token: '${FHONE_TTS_TOKEN}'
      voices: [alloy]
agents:
  primary:
    type: opencode
    url: https://opencode.example.com
    username: opencode
    password: '${FHONE_OPENCODE_PASSWORD}'
projects:
  default: { adapter: primary }
```

Save the following as `compose.override.yaml` next to `compose.yaml` and start fhone with the setup launcher. Compose loads the override automatically.

```yaml
services:
  fhone:
    environment:
      ASSISTANT_CONFIG: /config/fhone.yaml
    env_file:
      - path: ./.env.fhone
        required: false
    volumes:
      - type: bind
        source: ./config.local.yaml
        target: /config/fhone.yaml
        read_only: true
        bind:
          create_host_path: false
```

Use service addresses that the container can reach and a config file its unprivileged user can read. YAML supplies the defaults for the first run. To start with this override, run `./setup.sh docker --preconfigured`. Use Settings to update a saved profile.

## Service requirements

- **OpenCode 2.x** accepts the native API base URL. fhone supports Basic auth, bearer auth when the upstream supports it, and unauthenticated private connections.
- **Speech to text** uses `POST /audio/transcriptions` with a WAV file and model ID. The response must contain a JSON `text` string.
- **Text to speech** uses `POST /audio/speech` with input, model, and voice. When requested with `response_format: pcm`, it must return raw 24 kHz mono signed 16-bit little-endian PCM.
- Each speech endpoint can have its own bearer key. `GET /models` supplies suggestions when available. In YAML, use `voices` or `voicesByModel` to set defaults. The first listed voice is the default.

`/healthz` checks the gateway process. `/readyz` also checks that the web build is available.

## Enable built-in speech

On a paired client, open **Settings → Audio → Enable built-in speech**. The gateway downloads about 128 MB for English Moonshine transcription and Pocket TTS into its persistent data directory. The first download needs internet access. Once enabled, **Built-in speech** is available alongside any existing speech providers. Save it on each profile that should use it. Choose and preview Loona, Alba, Javert, or Marius under **Settings → Profile**. Each profile keeps its own voice.

The Docker image includes the runtime on Linux x64 and arm64. A file-installed OpenCode plugin needs its optional speech dependency installed in the plugin directory. [Set up built-in speech for OpenCode](../packages/opencode-plugin/README.md#built-in-speech)

You can also configure multiple providers in YAML under `voice.providers` with different IDs, or add them through **Settings → Audio → Add speech endpoints**. The profile’s voice provider determines which transcription and playback endpoints it uses.

## Use Pocket TTS with a separate transcription service

Run the playback service in the same host or container as the fhone gateway.
It binds to `127.0.0.1`, downloads the Pocket TTS model on first start, and
serves the same Loona, Alba, Javert, and Marius voices as the desktop app.

```sh
bun install --frozen-lockfile
bun packages/gateway/src/speech/pocket-service.mjs /path/to/private/speech-data
```

Use the printed service URL and model `pocket` as the playback endpoint. Read
the bearer token from `connection.json` in the model directory and keep it
private. When adding the speech provider, keep your transcription endpoint and
choose **Use a separate playback service**. Select the new provider for the
profile whose replies should use Pocket TTS.

## Automate setup or package a release

```sh
./setup.sh docker --config /path/to/fhone-setup.json --json
./setup.sh pair docker --json
./setup.sh pair opencode --json
```

Standard output contains `url`, `code`, `pairUrl`, and `expires` in Unix milliseconds. Status messages go to stderr. Pairing links expire in five minutes. Set `ASSISTANT_ORIGIN` to an address reachable from the device opening the link.

From a checkout, package a published image tag or digest, or include the source needed to build it locally. Set `FHONE_IMAGE` when you want the launcher to use a specific image.

```sh
./scripts/package-setup.sh registry.example.com/fhone:0.0.1 fhone-setup.zip
./scripts/package-setup.sh --source fhone-setup.zip
```
