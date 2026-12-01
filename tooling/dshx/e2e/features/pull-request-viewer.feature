Feature: Browse pull requests and read one in its thread

  A stub gh on the Host's PATH replays answers captured from public cli/cli
  pull requests (the viewer's own test fixtures), so the page lists, groups and
  opens real GitHub shapes without reaching GitHub. The thread's project is a
  git checkout on a feature branch whose open pull request the stub knows.

  @scenario:pull-request-viewer.inbox-and-detail
  Scenario: Open Pull requests, read one beside the list, and switch its views
    Given the pull-request-viewer composition with a stub gh is booted
    When "Pull requests" is opened from the command palette
    Then the list groups the pull requests under Review requested and Others
    When the pull request "Default to expiring login tokens" is opened
    Then its Summary shows the description, the approving reviewer and the checks
    And its Code view lists the changed files

  @scenario:pull-request-viewer.thread-link
  Scenario: Link a thread to its branch's pull request and read it in the thread
    Given the pull-request-viewer composition with a stub gh is booted
    And a thread is started in the pull-request-viewer project
    When the thread's Pull request view is opened
    Then it offers the open pull request of the thread's branch
    When that pull request is linked to the thread
    Then the thread view shows it in the same detail as the Pull requests page
