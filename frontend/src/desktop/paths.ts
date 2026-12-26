// The hosted gateway uses only this rule. Importing it must not construct
// or enable a local companion connection.
export function isSimulationPath(path: string) {
  return /^(?:scene\/|status$|operations\/|projects\/[^/]+\/load$|(?:project|projects\/[^/]+)\/scenes\/[^/]+\/load$)/.test(path) ||
    (path.startsWith('robots/') && path.split('/').length >= 3 && !path.endsWith('/usage'));
}
