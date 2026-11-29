Feature: Open in IDE

  Each thread's header carries an Open in button that opens the thread's folder
  in the configured macOS IDE (Rider by default). The journey never presses it:
  a scratch Host would launch the real application.

  @scenario:open-in-ide.header-journey
  Scenario: A thread's header offers Open in Rider, aimed at the thread's folder
    Given the isolated plugin profile "@dshfiles/open-in-ide" is booted
    When a thread runs a turn that fails for want of credentials
    Then the thread header shows an Open in Rider button
    And the Host aims Open in at the thread's working directory
    And the Open in button fits a 390 px phone screen
