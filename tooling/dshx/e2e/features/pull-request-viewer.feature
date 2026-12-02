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

  @scenario:pull-request-viewer.start-thread
  Scenario: Start a thread on a pull request's branch in a new jj workspace
    Given the pull-request-viewer composition with a jj clone of the pull request's repository is booted
    When "Pull requests" is opened from the command palette
    And the pull request "Default to expiring login tokens" is opened
    And Start thread is chosen for the project "prv-clone"
    Then a new jj workspace of prv-clone is checked out at the pull request's branch
    And the new thread opens in that workspace, ready for its first message
    When the first message is sent in the new thread
    Then the thread stays in that workspace and shows the linked pull request
