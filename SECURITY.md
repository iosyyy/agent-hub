# Security

Agent Hub runs on one machine for one person and reads that person's agent sessions, so its rules are about not
leaking local data and not letting a web page drive it.

- **Local ports only.** Everything binds to `127.0.0.1`: app 18800, content 18801 (read-only progress pages and
  docs, no API, no board data), live-preview proxies 18810–18889, dev instances 18900+. Requests with any other `Host`
  are refused (403). No CORS headers are sent.
- **Writes need proof they come from the board.** Every write is `POST` / `PATCH` / `DELETE` with a JSON body, the
  header `X-Agent-Hub: 1`, and, when the browser sends one, an `Origin` equal to the app port's origin. Anything else
  gets 403. The front end's API client (`packages/web/src/lib/api.ts`) is the only place that sends writes.
- **No CDN.** Material Web, Material Symbols and every other asset are npm packages bundled into the static export;
  `design/board-m3.html` uses the vendored copy in `web/vendor/`. Nothing is fetched from the internet at runtime.
- **No telemetry.** `NEXT_TELEMETRY_DISABLED=1` in every Next.js script; create-next-app ran with
  `--no-agent-feedback`; no analytics in the app.
- **Data stays where the CLIs keep it.** Session transcripts are read from the Claude / Codex stores and never copied
  into the export; docs are served from the separate content port.
- **Agents never merge.** Dispatch opens draft PRs only and refuses `bypassPermissions`.

Report a problem to the repository owner directly (not in a public issue).
