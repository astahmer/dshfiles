# @dshfiles/web-search-autom

An [Autom](https://docs.autom.dev/search) `/v1/search` backend for `ctx.web`. One
call walks engines in order (by default Google, then Brave, Bing, DuckDuckGo,
Yahoo and Baidu) and returns the first organic results. It sits beside
[`web-search-brave`](../web-search-brave/README.md): both register a provider,
and the profile's `web` row picks one (`searchProvider: autom` or
`searchProvider: brave`). Credentials are not stored in shared source: the
setting holds an optional Secret Catalog reference, resolved by the Host per
search, or uses `AUTOM_API_KEY` from the Host environment.

## Set it up

1. Create an API key in your Autom account.
2. Choose your own alias in the Secret Catalog and store the value in an
   appropriate global scope (`secret set ALIAS --global`). No alias is
   preselected by the shared default. Settings resolve global aliases only
   (`cwd: null`), so the alias must exist in `secret print global`
   ([where a global alias lives](../../../docs/secret-references.md#where-a-global-alias-lives)).
3. In **Settings → Tools → Autom search**, select that alias in the **API key
   reference** field (`secret:ALIAS` or `secret:ALIAS@env`). Alternatively,
   leave the field empty and configure `AUTOM_API_KEY` in the Host environment.
   Never commit a resolved value or personal alias mapping.
4. Install the bundle into the intended profile, preserving unrelated bundle
   selection:

   ```sh
   pnpm profile:sync --profile <name> --bundle @dshfiles/web-search-autom
   ```

5. Select Autom as the search provider: **Settings → Tools → Providers → Search
   provider → autom**, or set `searchProvider: autom` on the profile's `web`
   row. The bundle is opt-in: the shared `web` profile seed neither installs it
   nor changes its Brave selection.
6. Let the user choose any required Host restart.

## Settings

| Field      | Default | Meaning                                                                                |
| ---------- | ------- | -------------------------------------------------------------------------------------- |
| `apiKey`   | empty   | Optional user-selected secret reference; empty uses `AUTOM_API_KEY`                    |
| `engines`  | `auto`  | `auto`, or a comma-separated order such as `brave,bing` (`ddg`/`duck` mean DuckDuckGo) |
| `country`  | empty   | `gl` country code such as `us`, `fr`; empty lets Autom use `us`                        |
| `language` | empty   | `hl` language code such as `en`, `fr`; empty lets Autom use `en`                       |

Autom's `/v1/search` has no page or count parameter: it always returns page 1,
and the web search tool bounds how many results reach the agent.

## Behaviour

- One `GET https://api.autom.dev/v1/search?query=…&engines=…[&gl=…][&hl=…]` per
  search with the key in the `x-api-key` header, 30 s timeout (it may walk several
  engines), caller cancellation honoured. 1 Autom credit per successful call; a
  404 (every engine missed) is billed too.
- `organic_results[].link/title/snippet` become sources; markup and HTML entities
  are stripped and results are deduplicated by URL.
- Failures are `WebError`s the seam already knows: `WEB_PROVIDER_CREDENTIAL_MISSING`
  (no resolvable key), `WEB_PROVIDER_ERROR` (HTTP status, invalid JSON,
  unexpected shape, no results) and `WEB_ABORTED` (caller cancelled). Each HTTP
  failure carries a hint: 401 rejected key or rate limit, 402 out of credits,
  403 refused key or IP, 404 no engine found anything, 500/503 retry later.
- The `autom search` span records the engine order, the engine that answered and
  the result count, never the query or the key.

## Verification

`node --run test` covers mapping, markup stripping, dedupe, the request URL, an
unexpected payload, a rejected key, exhausted credits, no results and caller
abort with an injected `fetch`, plus Host registration. Live search needs an
explicitly configured credential and an activated bundle; verify with an
authorized real query through `web_search` and inspect its sources.
