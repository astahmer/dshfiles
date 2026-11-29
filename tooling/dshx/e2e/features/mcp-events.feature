Feature: Threads wake on MCP events

  A thread subscribes to an event of a configured MCP Events server. A server
  that offers push delivery needs no public URL: DSH holds the stream, and each
  event reaches the thread as a message.

  @scenario:mcp-events.push-to-thread
  Scenario: A pushed MCP event reaches the subscribed thread
    Given the isolated plugin composition of "@dshfiles/mcp-events, @dshfiles/public-access, @dshfiles/session-controller, @dshfiles/settings-shell" is booted
    When a local MCP Events server with a push event is configured in MCP events settings
    And a new thread subscribes to that push event
    And the MCP server pushes a ticket event
    Then the event reaches that thread as a message

  @scenario:mcp-events.settings-route
  Scenario: Settings list a push subscription with its thread
    Given the isolated plugin composition of "@dshfiles/mcp-events, @dshfiles/public-access, @dshfiles/session-controller, @dshfiles/settings-shell" is booted
    When a local MCP Events server with a push event is configured in MCP events settings
    And a new thread subscribes to that push event
    Then Settings › MCP events lists the push subscription for that thread

  @scenario:mcp-events.agent-inbox
  Scenario: An agent's standing subscription opens its inbox thread as that agent
    Given the isolated plugin composition of "@dshfiles/mcp-events, @dshfiles/agents, @dshfiles/session-controller, @dshfiles/settings-shell" is booted
    When a local MCP Events server with a push event is configured in MCP events settings
    And an agent @support exists
    And @support subscribes its inbox to that push event
    And the MCP server pushes a ticket event
    Then the event opens @support's inbox thread with the agent's instructions
