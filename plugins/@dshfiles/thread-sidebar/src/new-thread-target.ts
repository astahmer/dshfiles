/**
 * Where the sidebar's New thread starts. A list narrowed to one project (the project picker) is the project the person
 * is working in, so New thread starts there. Before this, the target was the workspace of the thread on screen: opening
 * project B's list from a thread in project A started the new thread in A.
 */
export const NewThreadTargetModel = {
  /**
   * The workspace the list's project filter names, among the workspaces the Host knows. None for All projects
   * (`null`), Unassigned (`''`) or a project removed since it was picked: New thread then keeps its previous target.
   */
  scopedWorkspace: <Id extends string>(projectFilter: string | null, known: readonly Id[]): Id | undefined =>
    projectFilter === null || projectFilter.length === 0 ? undefined : known.find(id => id === projectFilter),
}
