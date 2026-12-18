# Deploy fhone

Run the [setup launcher](https://github.com/fwdslsh/fhone/blob/main/docs/setup.md) with Docker Compose, or use the [OpenCode server plugin](https://github.com/fwdslsh/fhone/tree/main/packages/opencode-plugin). The Docker gateway stores pairings, profiles, and service credentials in a persistent volume mounted at `/data`. Keep that volume and its backups private.

To use the browser microphone on another device, serve fhone over a private or access-controlled HTTPS origin. Forward the whole origin, including the WebSocket upgrade at `/ws`, and set `ASSISTANT_ORIGIN` to that HTTPS address. The local port defaults to 4174 and can be set with `FHONE_PORT`.

## Configure services ahead of time

Copy [config.standalone.example.yaml](../config.standalone.example.yaml) to `config.local.yaml` and enter your services. Put the environment variables referenced in that YAML in a private `.env.fhone` file. Save this example as `compose.override.yaml` next to `compose.yaml`, then start fhone with the usual launcher. Compose loads the override automatically.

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

Use service addresses that the container can reach and a config file its unprivileged user can read. YAML supplies the defaults for the first run. Use Settings to update a saved profile.

## Service requirements

- **OpenCode 2.x** accepts the native API base URL. fhone supports Basic auth, bearer auth when the upstream supports it, and unauthenticated private connections.
- **Speech to text** uses `POST /audio/transcriptions` with a WAV file and model ID. The response must contain a JSON `text` string.
- **Text to speech** uses `POST /audio/speech` with input, model, and voice. When requested with `response_format: pcm`, it must return raw 24 kHz mono signed 16-bit little-endian PCM.
- Each speech endpoint can have its own bearer key. `GET /models` supplies suggestions when available. In YAML, use `voices` or `voicesByModel` to set defaults. The first listed voice is the default.

`/healthz` checks the gateway process. `/readyz` also checks that the web build is available.

## Automate setup or package a release

```sh
./setup.sh --json
./setup.sh pair --json
```

Standard output contains `url`, `code`, `pairUrl`, and `expires` in Unix milliseconds. Status messages go to stderr. Pairing links expire in five minutes. Set `ASSISTANT_ORIGIN` to an address reachable from the device opening the link.

From a checkout, package a published image tag or digest, or include the source needed to build it locally. Set `FHONE_IMAGE` when you want the launcher to use a specific image.

```sh
./scripts/package-setup.sh registry.example.com/fhone:0.0.1 fhone-setup.zip
./scripts/package-setup.sh --source fhone-setup.zip
```
