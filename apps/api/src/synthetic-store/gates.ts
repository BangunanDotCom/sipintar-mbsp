import { oracleCompletionEnabled } from "../oracle/completion-gate.js";
import { completionSandbox } from "../synthetic-completion-gate.js";
import { syntheticStore } from "./registry.js";

/** K03/K04 completion sandbox for the provider serving this process. */
export function syntheticCompletionOpen(env = process.env) {
  return syntheticStore().provider === "oracle"
    ? oracleCompletionEnabled(env)
    : completionSandbox(env);
}
