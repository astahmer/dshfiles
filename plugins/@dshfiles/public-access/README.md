# @dshfiles/public-access

![Settings › Public access with a ready Cloudflare quick tunnel](docs/screenshots/public-access-tunnel.png)

Publish the routes other plugins register — such as [MCP events](../mcp-events/README.md) webhooks — to the
internet or your tailnet, through the tunnel you choose. Inspired by opencode (one tunnel, unguessable routes) and
t3code (`tailscale serve --bg`, a supervised `cloudflared`, a probe before advertising a URL).

```
plugin service (mcp-events receiver 127.0.0.1:8795)
        │ expose('/hooks', lease)
        ▼
public router 127.0.0.1:8796 ── only registered prefixes + /.well-known/dsh-public-access, else 404
        ▲
tunnel you pick: Cloudflare quick · Cloudflare named · Tailscale Funnel · Tailscale Serve · manual URL
```

The DSH UI is never published: the router serves nothing but the prefixes Host plugins expose (with a lease they
renew) and its probe path.

## Providers (Settings › Hosts & network › Public access)

| Provider         | What you get                                                                           | Needs                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Cloudflare quick | `https://<random>.trycloudflare.com`, no account; changes on every start               | `cloudflared`                                                                                |
| Cloudflare named | Your stable hostname                                                                   | Tunnel token as `secret:ALIAS`, a public hostname routed to `http://127.0.0.1:<router port>` |
| Tailscale Funnel | `https://<machine>.<tailnet>.ts.net`, reachable from the internet (443, 8443 or 10000) | Funnel allowed for this machine (the status shows the one-click approval link)               |
| Tailscale Serve  | Same hostname, tailnet devices only                                                    | HTTPS enabled for the tailnet                                                                |
| Manual           | Any URL you run (ngrok, reverse proxy)                                                 | It forwards to the router port                                                               |

The Cloudflare token goes to `cloudflared` through `TUNNEL_TOKEN` in its environment, never its arguments.
Tailscale entries are added with `--bg` and removed (`… off`) when you switch provider or DSH stops.

## Status

`off · starting · ready · unverified · failed`. **Ready** means the public URL answered the router's per-process
nonce, so it really reaches this router. Every other state comes with the step that fixes it: install the missing
executable, open the Tailscale approval link, replace a refused Cloudflare token, or check the tunnel target.
Crashed tunnels restart with backoff (at most a minute apart); **Restart** retries now.

## API and tools

`public-access` dshx API: `status`, `expose` / `withdraw` (Host plugins only, owner = package id), `restart`.
Import the contract from `@dshfiles/public-access/api`. Agent tools: `public_access_status` (read-only) and
`public_access_restart` (`confirm: true`).

## Telemetry

`public access route` (server span per request: `dshx.public_access.routed`, `.prefix`), `public access tunnel`
per provider run, `public access probe`.

## Restart

Host plugin: adding it to a profile needs a DSH Host restart.
