import { SyntheticFinancialAdjustments } from "./SyntheticFinancialAdjustments";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, malaysiaTime } from "./api";
import {
  SyntheticFeedback,
  SyntheticLoadError,
  syntheticErrorMessage,
  type ActionFeedback,
} from "./synthetic-portal-ui";

type Invoice = {
  id: string;
  unitCount: number;
  amountSen: number;
  currency: "MYR";
  expiresAt: number;
  status: "ISSUED" | "SETTLED" | "EXPIRED" | "VOIDED";
  providerReference: string | null;
};
type HistoryRow = {
  id: string;
  amountSen: number;
  expiresAt: number;
  status: Invoice["status"];
  voidReason: string | null;
};
const titles = {
  ISSUED: "Menunggu rekonsiliasi",
  SETTLED: "Direkonsiliasi dalam simulasi",
  EXPIRED: "Invois latihan tamat tempoh",
  VOIDED: "Invois latihan dibatalkan",
};
const ringgit = new Intl.NumberFormat("ms-MY", {
  style: "currency",
  currency: "MYR",
});

export function SyntheticInvoice({
  path,
  identity,
  manage = false,
  financeRole = "APPLICANT",
}: {
  path: string;
  identity: string;
  manage?: boolean;
  financeRole?: "APPLICANT" | "PIC_KAWASAN" | "PPSK" | "KEWANGAN";
}) {
  const query = useQuery<{
    invoice: Invoice | null;
    history?: HistoryRow[];
    collector?: "PPSK" | "KEWANGAN";
  }>({
    queryKey: ["synthetic-invoice", identity, path],
    queryFn: () => api(path),
    retry: false,
  });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<ActionFeedback | null>(null);
  const [reason, setReason] = useState("");
  if (query.isError)
    return (
      <SyntheticLoadError
        title="Invois tiruan"
        error={query.error}
        retry={() => void query.refetch()}
      />
    );
  if (!query.data) return <p role="status">Memuatkan invois latihan…</p>;
  const invoice = query.data.invoice;
  if (!invoice && !manage) return null;

  const history = query.data.history ?? [];
  // K06: PPSK issues; the collector (Finance where appointed) voids and settles.
  const collect = manage && (query.data.collector ?? "PPSK") === financeRole;

  async function next(action: "ISSUE" | "SIMULATE_SETTLEMENT" | "VOID") {
    setPending(true);
    setMessage(null);
    try {
      await api(
        path,
        "POST",
        action === "VOID" ? { action, reason: reason.trim() } : { action },
      );
      if (action === "VOID") setReason("");
    } catch (error) {
      setMessage({ text: syntheticErrorMessage(error), error: true });
    } finally {
      await query.refetch();
      setPending(false);
    }
  }

  return (
    <section
      aria-label="Invois tiruan"
      className="panel synthetic-panel"
      aria-busy={pending}
    >
      <h4>Invois tiruan</h4>
      {invoice ? (
        <>
          <p>
            {invoice.unitCount} unit fizikal × RM50 ·{" "}
            {ringgit.format(invoice.amountSen / 100)}
          </p>
          <p className="synthetic-status" role="status">
            {titles[invoice.status]}
          </p>
          {invoice.status === "ISSUED" && (
            <p>
              Tamat tempoh{" "}
              {malaysiaTime(new Date(invoice.expiresAt).toISOString())} (MYT)
            </p>
          )}
          {invoice.providerReference && (
            <p>
              Rujukan tiruan <code>{invoice.providerReference}</code>
            </p>
          )}
        </>
      ) : (
        <p>Invois latihan belum dijana.</p>
      )}
      {history.length > 1 && (
        <details>
          <summary>Sejarah invois ({history.length})</summary>
          <ol>
            {history.map((row) => (
              <li key={row.id}>
                <code>{row.id.slice(0, 8)}</code> · {titles[row.status]} ·{" "}
                {ringgit.format(row.amountSen / 100)}
                {row.voidReason && <> · Sebab: {row.voidReason}</>}
              </li>
            ))}
          </ol>
        </details>
      )}
      <p>Simulasi sahaja. Tiada bayaran perlu dibuat.</p>
      {collect && invoice?.status === "EXPIRED" && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void next("VOID");
          }}
        >
          <label>
            Sebab pembatalan invois tamat tempoh
            <input
              value={reason}
              minLength={5}
              maxLength={500}
              required
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="button secondary small"
            disabled={pending || reason.trim().length < 5}
          >
            Batalkan invois tamat tempoh
          </button>
        </form>
      )}
      {manage && financeRole === "PPSK" && (!invoice || invoice.status === "VOIDED") && (
        <button
          type="button"
          className="button secondary small"
          disabled={pending}
          onClick={() => void next("ISSUE")}
        >
          {invoice ? "Jana invois ganti" : "Jana invois tiruan"}
        </button>
      )}
      {collect && invoice?.status === "ISSUED" && (
        <button
          type="button"
          className="button secondary small"
          disabled={pending}
          onClick={() => void next("SIMULATE_SETTLEMENT")}
        >
          Rekonsiliasi tiruan
        </button>
      )}
      {invoice?.status === "SETTLED" && (
        <SyntheticFinancialAdjustments
          path={path.replace(/\/billing$/, "/financial-adjustments")}
          identity={identity}
          role={financeRole}
        />
      )}
      <SyntheticFeedback feedback={message} />
    </section>
  );
}
