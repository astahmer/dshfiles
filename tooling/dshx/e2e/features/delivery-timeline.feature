Feature: Delivery timeline
  Read-only GitHub Actions history with explicit DSH attribution and honest coverage.

  @scenario:delivery-timeline.browser-journey
  Scenario: Read a repository with fixture GitHub data and inspect it on a phone
    Given the isolated delivery timeline profile has fixture GitHub data
    When the Delivery timeline page is opened
    And repository "acme/app" is read in Delivery timeline
    Then Delivery timeline shows the fixture PR and failed Actions run
    And Delivery timeline fits a 390 px phone screen
    And the Delivery timeline journey has no browser errors
