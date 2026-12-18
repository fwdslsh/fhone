# Standalone deployment

fhone serves the web app, HTTP API, and audio WebSocket from one Bun process. The image needs a persistent `/data` volume. Each pair of speech endpoints and each OpenCode connection added in Settings is saved to SQLite in that volume. Treat the volume and its backups like credentials. A paired device can configure connections for this installation.

For a Docker-free install, use the [OpenCode server plugin](../apps/opencode-plugin/README.md) or [run the gateway with Bun](#run-without-docker).

## Setup for scripts and agents

Run the launcher from the project or the release package. It waits for the app to be ready before generating the code. Install progress goes to stderr and stdout contains one JSON object with `url`, `code`, `expires` as Unix time in milliseconds, and `pairUrl` for a phone or browser. To share a link with another device, set `ASSISTANT_ORIGIN` to a gateway address that device can reach. Treat the code and pairing link as credentials during their five-minute lifetime.

```sh
./setup.sh --json
./setup.sh pair --json
```

To start with an existing OpenCode server and speech endpoints, fill in [the standalone configuration](../config.standalone.example.yaml). Put referenced secrets in `.env.converse` in the setup folder, or set `FHONE_SECRETS` to an absolute path. Keep the secrets file private and let the image's unprivileged user read the mounted YAML. Set `FHONE_PORT` to change the local port and `ASSISTANT_ORIGIN` to set the HTTPS address announced by setup.

```sh
./setup.sh --config /path/to/fhone.yaml --json
```

The first run creates a default profile from that configuration. To change a previously saved profile, use Settings. The launcher keeps the existing data volume when run again.

## Package a release

Build and publish this repo's single Docker image to a registry accessible to your users. Package its versioned tag or digest into a small download. The archive contains the launcher, Compose configuration, an editable configuration example, and **Start Here.md**. It downloads the image when needed.

```sh
./scripts/package-setup.sh registry.example.com/fhone:1.0.0 fhone-setup.zip
```

When a registry is unavailable, make a ZIP containing the build inputs from the current Git commit. The first launch builds the image inside Docker. The launcher in a source checkout works the same way. To use an existing image, set `FHONE_IMAGE` to its versioned tag or digest.

```sh
./scripts/package-setup.sh --source fhone-setup.zip
```

## Docker without Compose

```sh
docker build -t fhone:local .
docker run -d --name fhone --init -p 127.0.0.1:4174:4174 \
  -v fhone-data:/data fhone:local
docker exec fhone bun apps/gateway/src/main.ts pair code
```

For remote devices, use an HTTPS reverse proxy that forwards the entire origin, including the `/ws` upgrade. Pass `ASSISTANT_ORIGIN=https://fhone.example.com` to the container. Remote browser microphone access needs HTTPS. Use a private or otherwise access-controlled origin for this shared installation.

## Preconfigured startup

Copy [the standalone example](../config.standalone.example.yaml) to `config.local.yaml` and replace the example URLs and model IDs. Remove a token or password entry when the service does not require one. A project can specify a native OpenCode agent, model, and working directory. Omitted choices use the instance defaults. Put the values referenced by the YAML in a private `.env.converse` file, adding `ASSISTANT_ORIGIN` there if using a reverse proxy.

```sh
docker run -d --name fhone --init -p 127.0.0.1:4174:4174 \
  --env-file .env.converse -e ASSISTANT_CONFIG=/config/converse.yaml \
  --mount "type=bind,src=$PWD/config.local.yaml,dst=/config/converse.yaml,readonly" \
  -v fhone-data:/data fhone:local
docker exec fhone bun apps/gateway/src/main.ts pair code
```

Use a config file the image's unprivileged user can read. A native OpenCode `passwordFile` may also reference a separately mounted file. YAML supplies the initial defaults. Settings can add connections alongside them and updates to saved profiles survive a restart.

## Service requirements

- **OpenCode 2.x** accepts the native API base URL and supports Basic authentication, bearer authentication when the upstream server supports it, or an unauthenticated private connection.
- **Speech to text** uses the OpenAI-compatible `POST /audio/transcriptions` format, with a WAV file and a model ID. The response must contain a JSON `text` string.
- **Text to speech** uses `POST /audio/speech` with an input, model, and voice ID. The response must be raw 24 kHz mono signed 16-bit little-endian PCM when requested with `response_format: pcm`.
- Each speech endpoint can use its own bearer key. Model suggestions use `GET /models` when available. A manually entered model works independently of that catalog.
- In YAML, specify `voices` for the provider or optional `voicesByModel` to list voices for individual speech models. The first listed voice is the default for that model.
- Use addresses reachable **from the container**. On a bridge network, `localhost` refers to the fhone container. Give host services a reachable address or use the appropriate host gateway for your Docker installation.

`/healthz` reports that the gateway is running. `/readyz` also verifies that the web build is present. These checks are available before pairing or adding upstream services.

## Run without Docker

Install [Bun](https://bun.com/) and run these commands from the checkout.

```sh
bun install --frozen-lockfile
bun run build
bun run start
```

Generate a setup link from a second terminal in the same checkout and open it in your browser.

```sh
bun apps/gateway/src/main.ts pair code --setup-url http://localhost:4174/
```

Set `ASSISTANT_CONFIG` for preconfiguration, `ASSISTANT_DB` for a different SQLite path, and `ASSISTANT_ORIGIN` for an HTTPS proxy. Use the same database path for the server and the pairing command. For systemd, copy the [example user unit](converse.service) to your user units directory, adjust the checkout and Bun paths, and start it after building the web app.

The [OpenCode server plugin](../apps/opencode-plugin/README.md) runs the gateway in an existing OpenCode 2 server and issues pairing codes through its authenticated API.
