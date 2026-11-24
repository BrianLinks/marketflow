// Vite's browser-like test mode does not know `node:sqlite` is a Node built-in and refuses to load it.
// Fetching it at run time sidesteps that. This is only used by the tests, which run the real API in-process.
const sqlite = (process as unknown as { getBuiltinModule(id: string): typeof import("node:sqlite") }).getBuiltinModule("node:sqlite");

export const DatabaseSync = sqlite.DatabaseSync;
export const StatementSync = sqlite.StatementSync;
export const constants = sqlite.constants;
