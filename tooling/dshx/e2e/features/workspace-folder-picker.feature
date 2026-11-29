Feature: Workspace folder picker

  Adding a workspace starts in the Host-backed folder explorer, not the project chooser. A unique typed folder match opens reactively, while ambiguous matches remain selectable.

  @scenario:workspace-folder-picker.header-folder-mode
  Scenario: Open the header Add workspace flow in folder mode
    Given the isolated plugin profile "@dshfiles/workspace-folder-picker" is booted
    When the header workspace Add workspace action is opened
    Then the picker starts in folder browsing mode without project actions
    And a unique typed folder path opens without pressing Enter
    And a typed absolute folder path can be registered without browsing
    And a new folder can be created and registered as a workspace

  @scenario:workspace-folder-picker.sidebar-folder-mode
  Scenario: Open the sidebar Add workspace flow in folder mode
    Given the isolated plugin profile "@dshfiles/workspace-folder-picker" is booted
    When the sidebar Add workspace action is opened
    Then the picker starts in folder browsing mode without project actions

  @scenario:workspace-folder-picker.native-selection
  Scenario: Recover from native folder selection cancellation and failure
    Given the isolated plugin profile "@dshfiles/workspace-folder-picker" is booted
    Then native folder selection supports cancellation, recovery and registration

  @scenario:workspace-folder-picker.folder-setup
  @scenario:workspace-folder-picker.setup-panel
  Scenario: Inspect an existing Git checkout before adding it
    Given the isolated plugin composition of "@dshfiles/jujutsu, @dshfiles/workspace-folder-picker" is booted
    When the header workspace Add workspace action is opened
    Then an existing Git checkout reports its repository and offers Jujutsu before it is added

  @scenario:workspace-folder-picker.palette-add-folder
  Scenario: Add an existing folder from the command palette
    Given the isolated plugin composition of "@dshfiles/command-palette, @dshfiles/jujutsu, @dshfiles/workspace-folder-picker" is booted
    When the command palette Add project action is opened
    Then an existing Git checkout chosen there is registered as a project

  @scenario:workspace-folder-picker.publish-entry
  Scenario: A local checkout without an origin offers to publish it
    Given the isolated plugin composition of "@dshfiles/jujutsu, @dshfiles/workspace-folder-picker" is booted
    When the header workspace Add workspace action is opened
    Then a Git checkout without an origin offers to publish it

  @scenario:workspace-folder-picker.clone-repository
  Scenario: Clone a local repository as a project
    Given the isolated plugin profile "@dshfiles/workspace-folder-picker" is booted
    When the header workspace Add workspace action is opened
    Then a local repository can be cloned and registered as a workspace

  @scenario:workspace-folder-picker.new-project
  Scenario: Create a new jj project
    Given the isolated plugin profile "@dshfiles/workspace-folder-picker" is booted
    When the header workspace Add workspace action is opened
    Then a new project can be created and registered as a workspace

  @scenario:workspace-folder-picker.remove-known-project
  Scenario: Remove a project from the New thread picker without deleting its folder
    Given the isolated plugin composition of "@dshfiles/jj-integration, @dshfiles/workspace-folder-picker, @dshfiles/multi-host" is booted
    When a disposable jj repository is chosen as the New thread project
    And the project is removed from the New thread picker
    Then the project is no longer listed and its files remain on disk
