import type { Prisma } from "@prisma/client";
import { financeData } from "./synthetic-store/finance.js";
import { asCore } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";

export async function recordSyntheticFinancialEntry(
  tx: SyntheticCoreTx | Prisma.TransactionClient,
  data: {
    submissionId: string;
    invoiceId: string;
    stage: 1 | 2;
    event: "INVOICE" | "RECEIPT";
    amountSen: number;
  },
  /**
   * K05: the stage keeps one immutable INVOICE row (the original). A receipt
   * for a reissued invoice names the original here after the caller has
   * verified the void/reissue chain in the audit log.
   */
  reissueOf?: string,
) {
  if (!Number.isSafeInteger(data.amountSen) || data.amountSen <= 0)
    throw Error("Nilai transaksi latihan dalam sen tidak sah.");
  const entries = financeData(asCore(tx)).entries;
  if (data.event === "RECEIPT") {
    const invoice = await entries.slot(data.submissionId, data.stage, "INVOICE");
    // A legacy invoice may predate the append-only journal. Its caller must
    // validate the receipt against the existing immutable workflow snapshot.
    if (
      invoice &&
      (invoice.amountSen !== data.amountSen ||
        (invoice.invoiceId !== data.invoiceId &&
          invoice.invoiceId !== reissueOf))
    )
      throw Error("Padanan lejar latihan tidak sepadan.");
  }
  await entries.append(data);
}
