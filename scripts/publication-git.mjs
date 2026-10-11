// Publication always targets the explicit checkout, never an inherited Git
// directory, worktree, alternate index, object store, or injected Git config.
export function publicationEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !name.startsWith("GIT_")));
}
