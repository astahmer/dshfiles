/**
 * Registering a folder the operator chose in the add-a-project flow's own dialog (⌘K, the thread list's project picker,
 * the onboarding step). The native directory-flow hole adopts a picked path itself; that dialog has no such owner, and
 * closing it used to be the whole of "Add project", so the folder never reached the Host's project list.
 */
export class ProjectAdoption {
  /** The error shown in the setup step when the Host refuses the folder: what failed, and what to try next. */
  static failureMessage(path: string, cause: unknown): string {
    const detail = cause instanceof Error && cause.message.length > 0 ? ` (${cause.message.replace(/\.$/u, '')})` : ''
    return `DSH did not add ${path} to the project list${detail}. Check that the folder still exists and is readable, then choose Add project again.`
  }

  /**
   * Register `path` as a project. The Host returns the existing project for a path it already lists, so a folder that
   * Create project, Clone or Initialize already registered is adopted again without a duplicate.
   * @throws an Error carrying {@link ProjectAdoption.failureMessage} when the Host refuses it.
   */
  static async register(registerWorkspace: (absolutePath: string) => Promise<unknown>, path: string): Promise<void> {
    try {
      await registerWorkspace(path)
    } catch (cause) {
      throw new Error(ProjectAdoption.failureMessage(path, cause), { cause })
    }
  }
}
