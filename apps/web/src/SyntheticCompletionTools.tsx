import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, malaysiaTime } from "./api";
import { syntheticErrorMessage } from "./synthetic-portal-ui";

export function CompletionFinancialLedger({ path, identity }: { path: string; identity: string }) {
  const [open, setOpen] = useState(false);
  const ledger = useQuery<{
    entries: {
      stage: number;
      event: string;
      invoiceId: string;
      amountSen: number;
      createdAt: string;
    }[];
  }>({
    queryKey: ["completion-financial-ledger", identity, path],
    queryFn: () => api(path + "/financial-ledger"),
    enabled: open,
    retry: false,
  });
  const reconciliation = useQuery<{
    source: { invoicedSen: number; settledSen: number; outstandingSen: number };
    missing: { stage: number; event: string }[];
    conflicts: { stage: number; event: string; reason: string }[];
  }>({
    queryKey: ["completion-financial-reconciliation", identity, path],
    queryFn: () => api(path + "/financial-ledger/reconciliation"),
    enabled: open,
    retry: false,
  });
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Lejar kewangan latihan</summary>
      {ledger.isLoading && <p role="status">Memuatkan lejar…</p>}
      {ledger.isError && (
        <p role="alert">{syntheticErrorMessage(ledger.error)}</p>
      )}
      {reconciliation.isLoading && <p role="status">Memadankan jurnal asal…</p>}
      {reconciliation.isError && <p role="alert">{syntheticErrorMessage(reconciliation.error)}</p>}
      {reconciliation.data && (
        <>
          <p>
            Jurnal asal · Invois {reconciliation.data.source.invoicedSen} sen ·
            Resit {reconciliation.data.source.settledSen} sen ·
            Baki {reconciliation.data.source.outstandingSen} sen
          </p>
          <p>Catatan belum dipindah: {reconciliation.data.missing.length}. Percanggahan: {reconciliation.data.conflicts.length}.</p>
        </>
      )}
      {ledger.data && (
        <>
          {ledger.data.entries.length === 0 && (
            <p>Tiada catatan dalam jurnal baharu.</p>
          )}
          <ul>
            {ledger.data.entries.map((entry) => (
              <li key={entry.invoiceId + entry.event}>
                Peringkat {entry.stage} ·{" "}
                {entry.event === "INVOICE" ? "Invois" : "Resit"} ·{" "}
                {entry.amountSen} sen · {malaysiaTime(entry.createdAt)}
              </li>
            ))}
          </ul>
          <a href={`/api${path}/financial-ledger?format=csv`}>
            Eksport CSV lejar latihan
          </a>
        </>
      )}
    </details>
  );
}

type Overlay = {
  version: number;
  legalHold: boolean;
  reopenRequested: boolean;
  reopenStatus: "NONE" | "PENDING" | "APPROVED" | "REJECTED";
  reopenEnabled: boolean;
  reopenKind?: "ORDINARY" | "EXCEPTIONAL" | null;
  reopenRequests?: number;
  reopenRequestsExhausted?: boolean;
  exceptionApproverRole?: string;
  exceptionalReviewed?: boolean;
  exceptionalRecommendation?: "SUPPORT" | "OPPOSE" | null;
  allowedActions: string[];
  history: {
    version: number;
    action: string;
    reason: string;
    recommendation?: "SUPPORT" | "OPPOSE";
    role?: string | null;
    createdAt: string;
  }[];
};
const descriptions: Record<string, string> = {
  PLACE_HOLD: "Letak tahanan rekod latihan",
  RELEASE_HOLD: "Lepas tahanan rekod latihan",
  REQUEST_REOPEN: "Rekod permohonan buka semula",
  APPROVE_REOPEN: "Lulus permohonan buka semula",
  REJECT_REOPEN: "Tolak permohonan buka semula",
  REQUEST_EXCEPTIONAL_REOPEN: "Rekod permohonan buka semula luar biasa",
  REVIEW_EXCEPTIONAL_REOPEN: "Semakan Rekod bagi permohonan luar biasa",
  APPROVE_EXCEPTIONAL_REOPEN: "Lulus permohonan buka semula luar biasa",
  REJECT_EXCEPTIONAL_REOPEN: "Tolak permohonan buka semula luar biasa",
};
const recommendations = { SUPPORT: "disokong", OPPOSE: "tidak disokong" } as const;
const approverLabels: Record<string, string> = {
  PENGARAH_BANGUNAN: "Pengarah Jabatan Bangunan",
  PEGAWAI_PENANDATANGAN: "pegawai yang diwakilkan secara rasmi",
};
// K13: an exceptional request needs a written justification of at least 30 characters.
const minimumReason = (action: string) => action === "REQUEST_EXCEPTIONAL_REOPEN" ? 30 : 5;

export function CompletionRecordOverlay({ path, identity, role, letters }: { path: string; identity: string; role: string; letters: number[] }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const query = useQuery<Overlay>({
    queryKey: ["completion-record-overlay", identity, role, path],
    queryFn: () => api(path + "/records"),
    enabled: open,
    retry: false,
  });
  async function record(action: string, recommendation?: "SUPPORT" | "OPPOSE") {
    if (!query.data) return;
    setBusy(true);
    setFeedback("");
    try {
      await api(path + "/records", "POST", {
        version: query.data.version,
        action,
        reason,
        ...(recommendation && { recommendation }),
      });
      setReason("");
      await query.refetch();
    } catch (error) {
      setFeedback(syntheticErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Daftar kawalan rekod latihan</summary>
      {query.isLoading && <p role="status">Memuatkan rekod…</p>}
      {query.isError && (
        <p role="alert">{syntheticErrorMessage(query.error)}</p>
      )}
      {feedback && <p role="alert">{feedback}</p>}
      {query.data && (
        <>
          <p>
            {query.data.legalHold ? "Rekod ditahan" : "Tiada tahanan rekod"}
          </p>
          {query.data.reopenRequested && query.data.reopenStatus === "PENDING" && (
            <p>{query.data.reopenKind === "EXCEPTIONAL"
              ? query.data.exceptionalReviewed
                ? `Permohonan buka semula luar biasa telah disemak oleh Pegawai Rekod (${recommendations[query.data.exceptionalRecommendation ?? "SUPPORT"]}) dan menunggu keputusan ${approverLabels[query.data.exceptionApproverRole ?? ""] ?? "pegawai kanan"}. Kes kekal ditutup.`
                : "Permohonan buka semula luar biasa menunggu semakan Pegawai Rekod sebelum keputusan pegawai kanan. Kes kekal ditutup."
              : "Permohonan buka semula direkodkan dan menunggu keputusan Pegawai Rekod. Kes kekal ditutup."}</p>
          )}
          {query.data.reopenRequestsExhausted && !query.data.reopenRequested && (
            <p>Had tiga permohonan biasa telah digunakan. Permohonan seterusnya memerlukan justifikasi bertulis dan kelulusan luar biasa.</p>
          )}
          {query.data.reopenStatus === "APPROVED" && <p>Draf susulan tersedia kepada pemohon. Rekod asal kekal ditutup.</p>}
          {query.data.reopenStatus === "REJECTED" && <p>Permohonan buka semula ditolak.</p>}
          {query.data.reopenEnabled && letters.map((number) => (
            <p key={number}><a href={`/api${path}/records/letters/${number}`}>Muat turun surat arkib v{number}</a></p>
          ))}
          {query.data.allowedActions.length > 0 && (
          <label>
            Sebab tindakan rekod
            <textarea
              value={reason}
              maxLength={1000}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          )}
          {query.data.allowedActions.flatMap((action) =>
            action === "REVIEW_EXCEPTIONAL_REOPEN"
              ? (["SUPPORT", "OPPOSE"] as const).map((recommendation) => (
                <button
                  key={action + recommendation}
                  type="button"
                  className="button small secondary"
                  disabled={busy || reason.trim().length < minimumReason(action)}
                  onClick={() => void record(action, recommendation)}
                >
                  {recommendation === "SUPPORT" ? "Semak dan sokong permohonan luar biasa" : "Semak dan tidak sokong permohonan luar biasa"}
                </button>
              ))
              : [
                <button
                  key={action}
                  type="button"
                  className="button small secondary"
                  disabled={busy || reason.trim().length < minimumReason(action)}
                  onClick={() => void record(action)}
                >
                  {descriptions[action]}
                </button>,
              ])}
          <ul>
            {query.data.history.map((item) => (
              <li key={item.version}>
                {descriptions[item.action]}
                {item.recommendation ? ` (${recommendations[item.recommendation]})` : ""} · {item.reason} ·{" "}
                {malaysiaTime(item.createdAt)}
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
