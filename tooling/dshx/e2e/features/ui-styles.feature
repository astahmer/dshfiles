Feature: One shared plugin stylesheet

  The union Tailwind sheet is compiled once, by @dshfiles/ui-styles. Every other
  plugin ships no stylesheet of its own, so an isolated plugin boot must compose
  the owner or the plugin mounts with no utilities at all.

  @scenario:ui-styles.isolated-boot-sheet
  Scenario: An isolated plugin boot injects the shared stylesheet
    Given the isolated plugin composition of "@dshfiles/thread-sidebar, @dshfiles/session-controller, @dshfiles/rich-composer, @dshfiles/chat" is booted
    Then exactly one shared plugin stylesheet is injected

  @scenario:ui-styles.appearance-preset
  Scenario: An Appearance preset repaints plugin and native surfaces, survives a reload and resets to the static default
    Given the isolated plugin composition of "@dshfiles/ui-styles, @dshfiles/settings-shell" is booted
    When the Appearance preset "Slate blue" is chosen in Settings
    Then the page and a native Host surface follow the hue 250
    When the Web UI is reloaded with the theme saved
    Then the theme with the hue 250 is still applied
    When the Appearance preset "Warm stone" is chosen in Settings
    Then the static default theme is the whole theme

  @scenario:ui-styles.theme-agent-tools
  Scenario: The agent reads, changes and resets the theme with theme_get and theme_set
    Given the isolated plugin composition of "@dshfiles/ui-styles,@dshfiles/ai-accounts,@dshfiles/settings-shell" is booted
    When a Command Code account backed by a local fake provider is added
    And a new thread on the fake model calls theme_set with the preset "moss"
    Then theme_set answered with the preset "moss" and the hue 135
    And the page and a native Host surface follow the hue 135
    When the thread calls theme_get
    Then theme_get reports the preset "moss"
    When the thread calls theme_set with reset
    Then theme_set answered with the default theme
    And the static default theme is the whole theme

  @scenario:ui-styles.saved-theme-agent
  Scenario: The agent saves a requested theme with theme_define, it applies live, and theme_remove restores the default
    Given the isolated plugin composition of "@dshfiles/ui-styles,@dshfiles/ai-accounts,@dshfiles/settings-shell" is booted
    When a Command Code account backed by a local fake provider is added
    And a new thread on the fake model calls theme_define with a light theme "nord" on the background "#eceff4"
    Then theme_define answered with the saved theme "nord"
    And the page background token is "#eceff4"
    When the thread calls theme_remove for "nord"
    Then theme_set answered with the default theme
    And the static default theme is the whole theme

  @scenario:ui-styles.gallery-theme-agent
  Scenario: The agent switches to a built-in gallery theme and its animated scene is painted
    Given the isolated plugin composition of "@dshfiles/ui-styles,@dshfiles/frame-layout,@dshfiles/sidebar-right,@dshfiles/workbench,@dshfiles/ai-accounts,@dshfiles/settings-shell" is booted
    When a Command Code account backed by a local fake provider is added
    And a new thread on the fake model calls theme_set with the gallery theme "halftone"
    Then theme_set answered with the saved theme "halftone"
    And the runtime theme draws its scene on a canvas, moving only in the focused tab
    When the thread calls theme_set with reset
    Then theme_set answered with the default theme
    And the static default theme is the whole theme

  @scenario:ui-styles.koi-pond
  Scenario: Koi Pond is a passive backdrop with reduced-motion and still options
    Given the isolated plugin composition of "@dshfiles/ui-styles,@dshfiles/frame-layout,@dshfiles/sidebar-right,@dshfiles/workbench,@dshfiles/settings-shell" is booted
    When reduced motion is requested in the browser
    And the Custom theme in Appearance is set to "koi-pond"
    Then Koi Pond shows its still image without intercepting input for "reduced-motion"
    When the browser permits animation
    Then Koi Pond moves only while focused if the browser has accelerated WebGL2
    When the Scene frame rate in Appearance is set to 0
    Then Koi Pond shows its still image without intercepting input for "zero-rate"
    When the Web UI is reloaded with the theme saved
    Then Koi Pond shows its still image without intercepting input for "reload"
    When the Custom theme in Appearance is set to ""
    Then the Koi Pond stage is removed
    When the Scene frame rate in Appearance is set to 60
    Then the static default theme is the whole theme

  @scenario:ui-styles.touch-baseline
  Scenario: The touch baseline leaves dshx utilities in charge of touch-action
    Given the isolated plugin composition of "@dshfiles/thread-sidebar, @dshfiles/session-controller, @dshfiles/rich-composer, @dshfiles/chat" is booted
    Then a dshx touch-none control keeps touch-action none and a plain button keeps touch-action manipulation
