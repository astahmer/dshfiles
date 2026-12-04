Feature: Discreet Christmas decorations while the christmas theme is in use

  The seasonal theme decorates DSH only while the Appearance theme in use is the
  saved theme `christmas`: a Santa hat on the sidebar logo, a garland under the
  sidebar header and snow on the composer, all static CSS switched by attributes
  on <html>. Turning one decoration off in its settings removes only that one,
  without a reload, the garland holds still for reduced motion, and the
  decorations fit a phone-width window. The status strip counts the days to
  Christmas in the month before it.

  @scenario:seasonal-theme.decorations @scenario:seasonal-theme.countdown
  Scenario: Decorations appear with the christmas theme, one turns off live, and a phone width fits
    Given the isolated plugin composition of "@dshfiles/seasonal-theme, @dshfiles/thread-sidebar, @dshfiles/session-controller, @dshfiles/rich-composer, @dshfiles/chat, @dshfiles/frame-layout" is booted
    Then no seasonal decoration shows while another theme is in use
    When the Appearance theme "christmas" is chosen
    Then the sidebar logo wears a Santa hat, a garland hangs under the header and snow rests on the composer
    And the garland holds still when the system asks for less motion
    And the status strip counts the days to Christmas in the month before it
    When the seasonal garland is turned off in its settings
    Then the garland is gone while the hat and the snow stay, without a reload
    When the seasonal garland is turned back on
    And the window is phone width
    Then the decorated page fits the phone width
