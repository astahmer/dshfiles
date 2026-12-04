Feature: Open in IDE

  Each thread's header carries an Open in button that opens the thread's folder
  in the configured IDE (Rider by default): with open -a on a macOS Host, or
  through a JetBrains Gateway link on any other Host. The journey presses the real
  button but redirects its open request to the read-only target method of the
  same API, so the Host resolves exactly that request and no IDE starts.

  @scenario:open-in-ide.header-journey
  Scenario: The header button sends its own thread, and the Host opens that thread's folder
    Given the isolated plugin composition of "@dshfiles/open-in-ide, @dshfiles/workspace-folder-picker, @dshfiles/dialogs" is booted
    When a thread runs a turn in a fresh project folder
    Then the thread header shows an Open in Rider button
    And pressing it asks the Host to open that thread, which aims at the thread's project folder
    And the Open in button is a touch target that works from the keyboard on a 390 px phone screen
