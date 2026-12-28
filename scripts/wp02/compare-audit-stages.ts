import { readFile } from "node:fs/promises";
import { reconcileAuditStages, type AuditReconciliationRow } from "./audit-reconciliation.js";

const [packedPath, apiPath, h08Path, finalPath] = process.argv.slice(2);
if (!packedPath || !apiPath || !h08Path || !finalPath)
  throw Error("Pass packed, API, H08 and final private denial snapshot paths.");

async function read(path: string) {
  return JSON.parse(await readFile(path, "utf8")) as AuditReconciliationRow[];
}

const [packed, api, h08, final] = await Promise.all(
  [packedPath, apiPath, h08Path, finalPath].map(read),
);
const reconciliation = reconcileAuditStages(packed, api, h08, final);
console.log(JSON.stringify(reconciliation));
