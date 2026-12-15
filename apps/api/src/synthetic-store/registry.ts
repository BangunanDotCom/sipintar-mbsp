import { postgresCoreStore } from "./postgres.js";
import type { SyntheticStore } from "./types.js";

// The process serves exactly one provider. PostgreSQL is the default; the Oracle
// lab provider installs its store before registering routes.
let current: SyntheticStore = postgresCoreStore;
export function syntheticStore() {
  return current;
}
export function useSyntheticStore(store: SyntheticStore) {
  current = store;
}
