import type { Prisma } from "@prisma/client";
import {
  completionEventRole,
  completionStoredMetadata,
} from "../../../../packages/shared/src/synthetic-completion-contract.js";
import {
  completionHistoryByteLimit,
  completionHistorySegmentSize,
  completionState,
  assertCompletionHistoryCount,
  replayCompletionCommand,
} from "../../../../packages/shared/src/synthetic-completion.js";
import { fail } from "../auth.js";

export type CompletionEvent = {
  actorId: string | null;
  activeRole: string | null;
  metadata: Prisma.JsonValue;
};

export interface CompletionHistory {
  history(id: string): AsyncIterable<CompletionEvent[]>;
}

// Match the UTF-8 JSONB text budget in PR #85 on both providers. JSONB adds one
// space after structural commas and colons. Key order does not affect length.
export function completionMetadataBytes(value: unknown): number {
  function spaces(node: unknown): number {
    if (node === null || typeof node !== "object") return 0;
    const items = Array.isArray(node) ? node : Object.values(node);
    return (
      Math.max(0, items.length - 1) +
      (Array.isArray(node) ? 0 : items.length) +
      items.reduce<number>((sum, item) => sum + spaces(item), 0)
    );
  }
  return Buffer.byteLength(JSON.stringify(value)) + spaces(value);
}

export function assertCompletionJournalHead(
  count: number,
  distinctCount: number,
  maximum: number,
  bytes: number | bigint,
) {
  try {
    assertCompletionHistoryCount(count);
  } catch {
    fail(409, "Sejarah latihan melebihi had persediaan.");
  }
  if (
    distinctCount !== count ||
    maximum !== count ||
    bytes > completionHistoryByteLimit
  )
    fail(409, "Sejarah latihan tidak konsisten atau melebihi had data.");
}

export function assertCompletionAppendBudget(bytes: number, metadata: unknown) {
  if (bytes + completionMetadataBytes(metadata) > completionHistoryByteLimit)
    fail(409, "Peralihan latihan melebihi had data sejarah.");
}

export async function replayCompletion(
  tx: CompletionHistory,
  id: string,
  scopes: { unitId: string; floorId: string }[],
) {
  const state = completionState();
  let bytes = 0;
  let issuedAt: Date | undefined;
  let settledAt: Date | undefined;
  for await (const segment of tx.history(id)) {
    if (segment.length > completionHistorySegmentSize)
      fail(409, "Segmen sejarah latihan tidak konsisten.");
    for (const { actorId, activeRole, metadata } of segment) {
      const event = completionStoredMetadata.safeParse(metadata);
      if (
        !event.success ||
        !actorId ||
        event.data.version !== state.version + 1
      )
        fail(409, "Versi sejarah latihan tidak konsisten.");
      const value = event.data;
      const role = completionEventRole(
        actorId,
        activeRole,
        value.command.action,
      );
      if (!role) fail(409, "Pelaku sejarah latihan tidak sah.");
      bytes += completionMetadataBytes(metadata);
      if (bytes > completionHistoryByteLimit)
        fail(409, "Sejarah latihan tidak konsisten atau melebihi had data.");
      try {
        const applied = replayCompletionCommand(state, value.command, {
          ...value,
          actorId,
          role,
          now: value.timestamp,
          scopes,
        });
        if (!applied.changed) fail(409, "Peralihan sejarah diduplikasi.");
        if (value.command.action === "ISSUE_SECOND")
          issuedAt = new Date(value.timestamp);
        if (value.command.action === "SETTLE_SECOND")
          settledAt = new Date(value.timestamp);
      } catch {
        fail(409, "Sejarah peralihan latihan tidak konsisten.");
      }
    }
  }
  return { state, issuedAt, settledAt, bytes };
}

export async function stateFor(...args: Parameters<typeof replayCompletion>) {
  return (await replayCompletion(...args)).state;
}
