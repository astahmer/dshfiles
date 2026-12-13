Feature: Chat browser journeys

  @scenario:chat.windowed-transcript
  Scenario: A long persisted transcript mounts older rows as the reader scrolls
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller" is booted
    When a real thread with one hundred eighty transcript turns is opened
    Then the latest transcript rows are visible and older rows appear when scrolling up

  @scenario:chat.unread-final-answer
  Scenario: An unread thread opens at its final answer, and at its end once read
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller" is booted
    When a thread with a long unread final answer is opened
    Then the thread opens at the start of its final answer under a New divider
    When the reader reaches its end and opens the thread again
    Then the thread opens at its end without a divider

  @scenario:chat.windowed-transcript-steady-scroll
  Scenario: Scrolling up a long transcript never jumps while older rows mount
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller" is booted
    When a real thread with one hundred eighty transcript turns is opened
    Then each upward wheel step moves the rows under the reader by the wheel distance

  @scenario:chat.windowed-transcript-touch
  Scenario: On a phone, dragging a long transcript down pages its older rows
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller" is booted
    When a real thread with one hundred eighty transcript turns is opened on a phone
    Then dragging the transcript down with a finger reaches its first turn

  @scenario:chat.find-in-thread
  Scenario: Find in thread reaches a turn the window never mounted and steps through every match
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller, @dshfiles/session-search, @dshfiles/shortcuts" is booted with a one hundred eighty turn transcript
    When the seeded transcript thread is opened
    Then find in thread jumps to an unmounted turn and steps through every match

  @scenario:chat.route-change-markers
  Scenario: The transcript marks where the reasoning effort changed between requests
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/ai-accounts, @dshfiles/session-controller, @dshfiles/workspace-folder-picker" is booted
    When a Command Code account backed by a local fake provider is added
    And the fake model answers, then answers again at High effort in a fresh workspace
    Then the transcript marks the effort change once

  @scenario:chat.turn-end-holds-reader
  Scenario: A reader scrolled up keeps their place when the turn ends
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/ai-accounts, @dshfiles/session-controller, @dshfiles/workspace-folder-picker" is booted
    When a Command Code account backed by a local fake provider is added
    And the fake model streams a long answer in a fresh workspace while the reader scrolls up 400 px
    Then the paragraph the reader is on stays where it is when the turn ends

  @scenario:chat.answer-follows-reply
  Scenario: On a phone, answering a question brings its reply into view
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/ai-accounts, @dshfiles/session-controller, @dshfiles/workspace-folder-picker" is booted
    When a Command Code account backed by a local fake provider is added
    And a phone-width thread with history asks a question in a fresh workspace
    And the question is answered with a tap on its first option
    Then the reply to the answer ends on screen with no "Back to bottom"

  @scenario:session-controller.lean-session-follow
  Scenario: A real Host follow renders history without provider replay blocks in browser frames
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller" is booted
    When a real Host session with provider replay data is opened
    Then the browser renders the response without receiving provider replay blocks


  @scenario:chat.resume-interrupted
  Scenario: Only the latest idle interrupted task can be resumed
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/ai-accounts, @dshfiles/session-controller" is booted
    When a Command Code account backed by a local fake provider is added
    And a thread with two interrupted tasks is opened
    Then only the latest stopped notice offers Resume
    When the latest stopped task is resumed inline
    Then the stopped notices remain but Resume disappears

  @scenario:chat.retry-failed-turn
  Scenario: A turn that failed before any reply is retried without a continue prompt
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/ai-accounts, @dshfiles/session-controller" is booted
    When a Command Code account backed by a local fake provider is added
    And a thread whose first request failed is opened
    Then the failed turn offers Retry instead of Resume
    When the failed turn is retried inline
    Then the request runs again without a continue prompt

  @scenario:chat.image-links
  Scenario: A local image link opens in the gallery, not a side panel
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller" is booted
    When a chat thread with a local image link is opened
    Then the image link opens in the gallery rather than a side panel

    @scenario:chat.read-image-gallery
  Scenario: A read image tool summary opens a navigable turn gallery
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller" is booted
    When a read image tool summary path is opened
    Then the read image tool path opens in a navigable gallery rather than a side panel

  @scenario:chat.gallery-desktop-actions
  Scenario: The selected gallery image opens or reveals its original on the Host desktop
    Given a scratch Chat with verified original images and an inert desktop is booted
    When the user opens the image actions with the keyboard
    Then the gallery hands the selected original to the inert app and file manager on desktop and phone

  @scenario:chat.image-gallery-thread-scope
  Scenario: The thread gallery includes images from other turns
    Given the isolated plugin composition of "@dshfiles/chat, @dshfiles/session-controller" is booted
    When thread gallery scope is selected and a read image path is opened
    Then the thread gallery includes images from other turns


