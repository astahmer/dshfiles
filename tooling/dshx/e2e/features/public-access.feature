Feature: Public access publishes plugin routes only

  The public router answers the routes Host plugins expose and its probe path,
  and 404 for everything else, so a tunnel never publishes the DSH UI.

  @scenario:public-access.routes-only
  Scenario: MCP events hooks are published and nothing else is
    Given the isolated plugin composition of "@dshfiles/public-access, @dshfiles/mcp-events, @dshfiles/session-controller, @dshfiles/settings-shell" is booted
    Then Public access publishes only the MCP events hooks route
