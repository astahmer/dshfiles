/**
 * The facts the Hosts header carries as muted chips, in plain words, so neither needs a card above the list. A chip
 * that would only restate a default or an empty page ("none", "Linking off", "Auto destination unavailable" with no
 * host at all) is not drawn: the header actions (Add host, Link this machine) are how to change those.
 */
export class HostsHeader {
  /** How many hosts are registered and hidden; nothing while there are none (the empty list says so). */
  static readonly countChip = (input: { readonly total: number; readonly hidden: number }): string | null => {
    if (input.total === 0) return null
    const registered = input.total === 1 ? '1 host' : `${input.total} hosts`
    return input.hidden > 0 ? `${registered} · ${input.hidden} hidden` : registered
  }

  /** How linking stands; nothing until the status is read, and nothing while it is off (the default). */
  static readonly linkChip = (status: { readonly enabled: boolean; readonly listening: boolean } | undefined): string | null => {
    if (status === undefined || !status.enabled) return null
    return status.listening ? 'Open to linking' : 'Linking on, not reachable'
  }

  /** Where "Auto" sends a new thread; nothing until read or while no host is registered. */
  static readonly autoChip = (selected: { readonly hostName: string } | null | undefined, hostCount: number): string | null => {
    if (selected === undefined || hostCount === 0) return null
    return selected === null ? 'Auto has no free host' : `Auto sends threads to ${selected.hostName}`
  }

  /** Update hosts acts on registered hosts: with none it is not offered, rather than shown disabled with no reason. */
  static readonly offersUpdate = (hostCount: number): boolean => hostCount > 0
}
