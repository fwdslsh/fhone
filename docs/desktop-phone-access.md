# Phone access from the desktop

**Advanced · Experimental**

**Dedicated OpenCode** starts the OpenCode 2 binary bundled with fhone, using a private workspace, configuration, and service registration. An OpenCode 1.x or 2.x installation on the same machine can keep running with its own configuration and sessions. The desktop uses its own loopback gateway address, and quitting fhone stops its dedicated service.

**Allow phone access** lets phones pair with that same gateway over a private HTTPS address. The phone browser needs a certificate it trusts to open the microphone. OpenCode’s own API stays on loopback. Keep the desktop app running and use a private or access-controlled proxy.

## Enable and pair

1. Open **Gateway setup** from the tray and select **Set up a new gateway → Dedicated OpenCode**. On the last step, expand **Advanced** and turn on **Allow phone access**.
2. Copy **Local proxy target**. Set up one of the HTTPS options below on the computer running fhone.
3. Enter the resulting **Private HTTPS address**, such as `https://fhone.example.com`. Finish setup or select **Save and open fhone**. Setup checks the certificate and that the proxy reaches this instance.
4. Choose **Pair phone** from the tray, generate a pairing code, and copy the pairing link. Open it on the phone while it can reach your private network. Each link expires after five minutes and works once.

To turn off access, clear **Allow phone access** and save. Fhone closes remote connections. Revoke a paired phone under **Settings → Devices** if you want it to pair again when access is restored.

## HTTPS options

### Tailscale Serve

Connect the desktop and phone to the same tailnet. From the desktop, run Serve in the foreground with the gateway address shown in setup. For example:

```sh
tailscale serve http://127.0.0.1:49152
```

Follow Tailscale’s HTTPS prompt if it appears. Paste the `https://…ts.net` address printed by Serve into fhone. Keep Serve running, or use `--bg` for a persistent route. Use a free HTTPS port with `--https=8443` if the default port already hosts another service. Serve keeps the route inside the tailnet. [Tailscale Serve documentation](https://tailscale.com/docs/reference/tailscale-cli/serve)

### Caddy or an existing reverse proxy

Run the proxy on the fhone desktop and use a hostname that resolves to it on your private network. Forward the whole hostname, including the WebSocket at `/ws`, to the local gateway address. Preserve the incoming `Host` and `Origin` headers and set `X-Forwarded-Proto: https`. Caddy does this for a local HTTP backend. [Caddy reverse proxy documentation](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```caddyfile
fhone.home.arpa {
    tls internal
    reverse_proxy 127.0.0.1:49152
}
```

Replace the example port with the port shown in setup. For `tls internal`, trust Caddy’s root CA on both desktop and phone. If you already have a certificate for a private hostname that both devices trust, configure your proxy to use it. Limit access to your intended network at the proxy or firewall. [Caddy local HTTPS documentation](https://caddyserver.com/docs/automatic-https#local-https)
