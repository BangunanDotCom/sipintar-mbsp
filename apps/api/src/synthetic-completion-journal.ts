import type { Prisma } from "@prisma/client";
import {
  completionEventRole,
  completionStoredMetadata,
} from "../../../packages/shared/src/synthetic-completion-contract.js";
import {
  replayCompletionCommand,
  completionState,
  completionHistoryByteLimit,
  completionHistorySegmentSize,
  assertCompletionHistoryCount,
} from "../../../packages/shared/src/synthetic-completion.js";
import { fail } from "./auth.js";
import { completionData } from "./synthetic-store/completion.js";
import { asCore } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";
type Tx = SyntheticCoreTx | Prisma.TransactionClient;

export async function replayCompletion(
  tx: Tx,
  id: string,
  scopes: { unitId: string; floorId: string }[],
  outboxId?: string,
) {
  const journal = completionData(asCore(tx)).journal;
  const head = await journal.head(id, outboxId);
  try {
    assertCompletionHistoryCount(head.count);
  } catch {
    fail(409, "Sejarah latihan melebihi had persediaan.");
  }
  if (
    head.count !== head.distinctCount ||
    head.count !== head.maximum ||
    head.bytes > BigInt(completionHistoryByteLimit)
  )
    fail(409, "Sejarah latihan tidak konsisten atau melebihi had data.");

  const state = completionState();
  let issuedAt: Date | undefined;
  let settledAt: Date | undefined;
  for (
    let offset = 0;
    offset < head.count;
    offset += completionHistorySegmentSize
  ) {
    const end = Math.min(head.count, offset + completionHistorySegmentSize);
    const events = await journal.segment(id, offset, end, completionHistorySegmentSize + 1, outboxId);
    if (events.length !== end - offset)
      fail(409, "Segmen sejarah latihan tidak konsisten.");
    for (const { actorId, activeRole, metadata } of events) {
      const event = completionStoredMetadata.safeParse(metadata);
      if (
        !event.success ||
        !actorId ||
        event.data.version !== state.version + 1
      )
        fail(409, "Versi sejarah latihan tidak konsisten.");
      const role = completionEventRole(
        actorId,
        activeRole,
        event.data.command.action,
      );
      if (!role) fail(409, "Pelaku sejarah latihan tidak sah.");
      try {
        const applied = replayCompletionCommand(state, event.data.command, {
          ...event.data,
          actorId,
          role,
          now: event.data.timestamp,
          scopes,
        });
        if (!applied.changed) fail(409, "Peralihan sejarah diduplikasi.");
        if (event.data.command.action === "ISSUE_SECOND")
          issuedAt = new Date(event.data.timestamp);
        if (event.data.command.action === "SETTLE_SECOND")
          settledAt = new Date(event.data.timestamp);
      } catch {
        fail(409, "Sejarah peralihan latihan tidak konsisten.");
      }
    }
  }
  return { state, issuedAt, settledAt };
}

export async function assertCompletionAppendBudget(
  tx: Tx,
  id: string,
  metadata: Prisma.InputJsonValue,
) {
  const bytes = await completionData(asCore(tx)).journal.bytesWith(id, metadata);
  if (bytes > BigInt(completionHistoryByteLimit))
    fail(409, "Peralihan latihan melebihi had data sejarah.");
}

export async function stateFor(...args: Parameters<typeof replayCompletion>) {
  return (await replayCompletion(...args)).state;
}
