# @dshfiles/seasonal-theme

![The sidebar logo in a Santa hat, a garland under the header and snow on the composer](docs/screenshots/christmas-decorations.png)

<img src="docs/screenshots/christmas-decorations-phone.png" alt="At 390 px, snow on the composer and no horizontal overflow; the phone thread list shows no sidebar header, so no hat or garland" width="260">

Small, discreet Christmas decorations for the saved Appearance theme `christmas` (built on the Snow Pines scene),
drawn so DSH does no script work for them while it sits idle:

- a **Santa hat** on the brand logo in the sidebar header;
- a **garland** under the sidebar header, two of its bulbs glowing softly;
- a thin cap of **snow** on the composer's top edge;
- the working **spinner** turns as a **snowflake**;
- a **countdown** in the status strip from November 24 ("12 days to Christmas", "Merry Christmas" on the day), hidden
  the rest of the year;
- an optional light **snowfall** over the window, under menus and dialogs, off by default because Snow Pines already
  snows.

The decorations show only while the Appearance theme in use is the saved theme `christmas` and the plugin is enabled.
The theme must exist as a saved theme with the id `christmas`; an id that names no saved theme falls back to the preset
and decorates nothing. There is no date window for the decorations: pick another theme or preset and they are gone. To
turn them on, choose `christmas` in **Settings › Appearance**, or ask the agent to call `theme_set` with
`customTheme: "christmas"`.

## Settings

**Settings › dshfiles-seasonal-theme**, applied live (no reload):

| Setting            | Default | Effect                                                                          |
| ------------------ | ------- | ------------------------------------------------------------------------------- |
| `enabled`          | `true`  | Off removes every decoration whatever the theme.                                |
| `santaHat`         | `true`  | Santa hat on the brand logo.                                                    |
| `composerSnow`     | `true`  | Snow on the composer's top edge.                                                |
| `garland`          | `true`  | Garland under the sidebar header.                                               |
| `snowflakeSpinner` | `true`  | The working spinner turns as a snowflake.                                       |
| `countdown`        | `true`  | Days left until Christmas in the status strip, from November 24 to December 25. |
| `snowfall`         | `false` | Light snow over the whole window (one layer under menus, popovers and dialogs, never takes clicks). |

The agent changes them through the generic settings tools like any other namespace; the theme itself through
`theme_set`.

## What it costs

- **One controller, no loop.** The Client reads this plugin's settings and the Appearance `customTheme` and writes
  `data-seasonal-theme="christmas"` plus one `data-seasonal-<decoration>` flag per enabled decoration on `<html>`. It
  runs on a settings or theme change only, and rewrites an attribute only when its value changes: one style
  recalculation per change, nothing in between. It never listens to session events and makes no request.
- **Static CSS.** Every decoration is a pseudo-element with a data-URI SVG background (`src/seasonal.css`), scoped to the
  attributes: without `data-seasonal-theme` no rule matches. Pseudo-elements have empty `content`, so assistive
  technology reads nothing, and `pointer-events: none`, so they never take a click.
- **Compositor-only motion, not zero motion.** The garland glow is an infinite `opacity` animation, and the optional
  snowfall an infinite `transform` one: while the tab is focused the compositor runs them every frame, with no layout,
  paint or script. Both pause in an unfocused or hidden tab (`body[data-dshx-backdrop-paused]`) and stop under
  `prefers-reduced-motion`. The snowflake reuses the spinner's own rotation (with its offscreen pause).
- **One timer a day.** While the countdown shows, it arms one timeout to the next local midnight and one
  `visibilitychange` listener (a tab back from a sleep across midnight reads the new day). Hidden, it arms nothing.

## Anchors it decorates

It owns no DOM; it styles neutral hooks other plugins publish:

| Hook                                                                     | Owner                      |
| ------------------------------------------------------------------------ | -------------------------- |
| `[data-sidebar-brand-mark]` (positioned box around the logo)             | `@dshfiles/thread-sidebar` |
| `[data-sidebar-brand-row]` (the header row)                              | `@dshfiles/thread-sidebar` |
| `[data-composer-card]`                                                   | `@dshfiles/rich-composer`  |
| `[data-slot="status-glyph"][data-status="working"] [data-glyph-spinner]` | `@dshfiles/plugin-ui`      |

A hook that disappears only removes its decoration; the others keep working. The countdown needs
`@dshfiles/frame-layout`'s status strip.

The Santa hat used to be a `thread-sidebar` preference (`brandSantaHat`); it moved here, and a stored value of that
retired key is dropped when the sidebar reads its preferences.

## Verify

```sh
pnpm --dir plugins/@dshfiles/seasonal-theme typecheck
pnpm --dir plugins/@dshfiles/seasonal-theme test       # activation, attributes, countdown and its midnight timer
pnpm --dir plugins/@dshfiles/seasonal-theme build      # catalog and telemetry checks
DSHX_E2E_SCENARIO_CACHE=0 pnpm --dir plugins/@dshfiles/seasonal-theme test:e2e   # tooling/dshx/e2e/features/seasonal-theme.feature
```

Client and CSS changes hot-reload; the settings namespace is registered by the Host half, so a first install needs a
DSH restart (until then the decorations follow the schema defaults).
