import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, malaysiaTime } from "./api";
import {
  SyntheticFeedback,
  syntheticErrorMessage,
  type ActionFeedback,
} from "./synthetic-portal-ui";

const kinds = {
  REFUND: "Bayaran balik",
  DISPUTE: "Pertikaian",
  ADJUSTMENT: "Pelarasan",
};
type Kind = keyof typeof kinds;
const statuses = {
  REQUESTED: "Menunggu semakan",
  REVIEWED: "Menunggu keputusan",
  REJECTED: "Ditolak",
  REVERSAL: "Reversal latihan direkodkan",
};
type Status = keyof typeof statuses;
const waiverStatuses = {
  PROPOSED: "Pengecualian dicadangkan",
  REVIEWED: "Disemak Pegawai Kewangan; menunggu kelulusan pegawai kewangan berkuasa",
  APPROVED: "Pengecualian diluluskan",
  REJECTED: "Pengecualian ditolak",
};
type WaiverStatus = keyof typeof waiverStatuses;
const recollectionStatuses = {
  ISSUED: "Obligasi kutipan semula dikeluarkan; menunggu bayaran",
  SETTLED: "Kutipan semula dijelaskan (simulasi)",
  CANCELLED: "Kutipan semula dibatalkan",
};
type RecollectionStatus = keyof typeof recollectionStatuses;
type FinanceRole = "APPLICANT" | "PIC_KAWASAN" | "PPSK" | "KEWANGAN" | "PEGAWAI_KEWANGAN_KANAN" | "PENGARAH_BANGUNAN";
type CaseStatement = {
  balances: {
    stage: number;
    availableSen: number;
    netSettledSen: number;
    reversedSen: number;
    waivedSen?: number;
    waiverPending?: boolean;
    fullyReversed?: boolean;
    recollectedSen?: number;
    outstandingSen?: number;
    recollectionOpen?: { recollectionId: string; amountSen: number } | null;
  }[];
  waiverApproverRole?: string;
  recollections?: {
    recollectionId: string;
    stage: number;
    amountSen: number;
    issuingDistrict: string | null;
    expiresAt: string | null;
    status: RecollectionStatus;
    history: { event: RecollectionStatus; reason: string | null; createdAt: string }[];
  }[];
  waivers?: {
    waiverId: string;
    stage: number;
    amountSen: number;
    status: WaiverStatus;
    history: { event: WaiverStatus; reason: string; createdAt: string }[];
  }[];
  requests: {
    requestId: string;
    stage: number;
    kind: Kind;
    amountSen: number;
    status: Status;
    history: { event: Status; reason: string; createdAt: string }[];
  }[];
};

export function SyntheticFinancialAdjustments({
  path,
  identity,
  role,
}: {
  path: string;
  identity: string;
  role: FinanceRole;
}) {
  const [stage, setStage] = useState("1");
  const [kind, setKind] = useState<Kind>("REFUND");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [waiverNote, setWaiverNote] = useState("");
  const [recollectionAmount, setRecollectionAmount] = useState<Record<number, string>>({});
  const [recollectionNote, setRecollectionNote] = useState("");
  const [recollectionId, setRecollectionId] = useState(() => crypto.randomUUID());
  const [decisionReasons, setDecisionReasons] = useState<
    Record<string, string>
  >({});
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<ActionFeedback | null>(null);
  const query = useQuery<CaseStatement>({
    queryKey: ["synthetic-financial-adjustments", identity, path],
    queryFn: () => api(path),
    retry: false,
  });
  if (query.error instanceof ApiError && query.error.status === 404)
    return null;
  if (query.isError)
    return <p role="alert">{syntheticErrorMessage(query.error)}</p>;
  if (!query.data?.balances.length) return null;

  const waiverPath = path.replace(
    /financial-adjustments$/,
    "financial-waivers",
  );
  const recollectionPath = path.replace(
    /financial-adjustments$/,
    "financial-recollections",
  );
  const approver = role === query.data.waiverApproverRole;

  async function mutate(
    payload: object,
    reset: () => void,
    target: string = path,
  ) {
    setPending(true);
    setMessage(null);
    try {
      await api(target, "POST", payload);
      reset();
      await query.refetch();
    } catch (error) {
      setMessage({ text: syntheticErrorMessage(error), error: true });
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void mutate(
      {
        stage: Number(stage),
        kind,
        amountSen: Number(amount),
        reason,
        requestId,
      },
      () => {
        setAmount("");
        setReason("");
        setRequestId(crypto.randomUUID());
      },
    );
  }

  return (
    <details>
      <summary>Permintaan dan penyata pelarasan latihan</summary>
      <p>Semua pelarasan direkodkan dalam lejar latihan.</p>
      <ul>
        {query.data.balances.map((balance) => (
          <li key={balance.stage}>
            Peringkat {balance.stage} · Baki boleh dipohon{" "}
            {balance.availableSen} sen · Baki bersih {balance.netSettledSen} sen
            · Reversal {balance.reversedSen} sen
            {balance.waivedSen ? ` · Dikecualikan ${balance.waivedSen} sen` : ""}
            {balance.recollectedSen ? ` · Dikutip semula ${balance.recollectedSen} sen` : ""}
            {balance.fullyReversed ? ` · Tertunggak ${balance.outstandingSen ?? balance.reversedSen} sen` : ""}
            {balance.fullyReversed && !balance.waiverPending && !balance.recollectionOpen && (
              <>
                {" "}
                · Dibalikkan sepenuhnya: penutupan disekat sehingga kutipan
                semula dijelaskan atau pengecualian kewangan diluluskan.
                {role === "PPSK" && (
                  <>
                    {" "}
                    <label>
                      Amaun kutipan semula (sen){" "}
                      <input
                        type="number"
                        min={1}
                        max={balance.outstandingSen}
                        step={1}
                        value={recollectionAmount[balance.stage] ?? String(balance.outstandingSen ?? "")}
                        onChange={(event) => {
                          const { value } = event.currentTarget;
                          setRecollectionAmount((previous) => ({ ...previous, [balance.stage]: value }));
                        }}
                      />
                    </label>{" "}
                    <button
                      type="button"
                      disabled={pending || recollectionNote.trim().length < 5}
                      onClick={() =>
                        void mutate(
                          {
                            action: "ISSUE",
                            recollectionId,
                            stage: balance.stage,
                            amountSen: Number(recollectionAmount[balance.stage] ?? balance.outstandingSen),
                            reason: recollectionNote,
                          },
                          () => {
                            setRecollectionNote("");
                            setRecollectionId(crypto.randomUUID());
                          },
                          recollectionPath,
                        )
                      }
                    >
                      Keluarkan kutipan semula peringkat {balance.stage}
                    </button>
                  </>
                )}
                {role === "PPSK" && (
                  <>
                    {" "}
                    <button
                      type="button"
                      disabled={pending || waiverNote.trim().length < 5}
                      onClick={() =>
                        void mutate(
                          {
                            action: "PROPOSE",
                            stage: balance.stage,
                            reason: waiverNote,
                          },
                          () => setWaiverNote(""),
                          waiverPath,
                        )
                      }
                    >
                      Cadangkan pengecualian peringkat {balance.stage}
                    </button>
                  </>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {role === "PPSK" &&
        query.data.balances.some(
          (balance) => balance.fullyReversed && !balance.waiverPending && !balance.recollectionOpen,
        ) && (
          <label>
            Sebab kutipan semula{" "}
            <textarea
              value={recollectionNote}
              minLength={5}
              maxLength={500}
              onChange={(event) => setRecollectionNote(event.currentTarget.value)}
            />
          </label>
        )}
      {(query.data.recollections ?? []).map((recollection) => {
        const note = decisionReasons[recollection.recollectionId] ?? "";
        const open = role === "KEWANGAN" && recollection.status === "ISSUED";
        return (
          <section key={recollection.recollectionId} aria-label={`Kutipan semula ${recollection.recollectionId}`}>
            <p>
              Kutipan semula · Peringkat {recollection.stage} · {recollection.amountSen} sen ·{" "}
              {recollectionStatuses[recollection.status]}
              {recollection.issuingDistrict ? ` · Daerah pengeluar ${recollection.issuingDistrict}` : ""}
              {recollection.expiresAt && recollection.status === "ISSUED"
                ? ` · Tamat ${malaysiaTime(recollection.expiresAt)}` : ""}
            </p>
            <ul>
              {recollection.history.map((entry) => (
                <li key={entry.event}>
                  {recollectionStatuses[entry.event]} · {malaysiaTime(entry.createdAt)}
                  {entry.reason ? ` · ${entry.reason}` : ""}
                </li>
              ))}
            </ul>
            {open && (
              <>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => void mutate({ action: "SETTLE", recollectionId: recollection.recollectionId },
                    () => undefined, recollectionPath)}
                >
                  Rekod bayaran kutipan semula (simulasi)
                </button>
                <label>
                  Sebab pembatalan{" "}
                  <textarea
                    value={note}
                    minLength={5}
                    maxLength={500}
                    onChange={(event) => {
                      const { value } = event.currentTarget;
                      setDecisionReasons((previous) => ({ ...previous, [recollection.recollectionId]: value }));
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={pending || note.trim().length < 5}
                  onClick={() => void mutate({ action: "CANCEL", recollectionId: recollection.recollectionId, reason: note },
                    () => setDecisionReasons((previous) => ({ ...previous, [recollection.recollectionId]: "" })),
                    recollectionPath)}
                >
                  Batalkan kutipan semula
                </button>
              </>
            )}
          </section>
        );
      })}
      {role === "PPSK" &&
        query.data.balances.some(
          (balance) => balance.fullyReversed && !balance.waiverPending && !balance.recollectionOpen,
        ) && (
          <label>
            Justifikasi pengecualian kewangan{" "}
            <textarea
              value={waiverNote}
              minLength={5}
              maxLength={500}
              onChange={(event) => setWaiverNote(event.currentTarget.value)}
            />
          </label>
        )}
      {(query.data.waivers ?? []).map((waiver) => {
        const note = decisionReasons[waiver.waiverId] ?? "";
        // K21: KEWANGAN reviews (or rejects) a proposal; the configured
        // authorised financial officer decides a reviewed proposal.
        const review = role === "KEWANGAN" && waiver.status === "PROPOSED";
        const decide = review || (approver && waiver.status === "REVIEWED");
        return (
          <section
            key={waiver.waiverId}
            aria-label={`Pengecualian ${waiver.waiverId}`}
          >
            <p>
              Pengecualian kewangan · Peringkat {waiver.stage} ·{" "}
              {waiver.amountSen} sen · {waiverStatuses[waiver.status]}
            </p>
            <ul>
              {waiver.history.map((entry) => (
                <li key={entry.event}>
                  {waiverStatuses[entry.event]} ·{" "}
                  {malaysiaTime(entry.createdAt)} · {entry.reason}
                </li>
              ))}
            </ul>
            {decide && (
              <>
                <label>
                  Alasan keputusan pengecualian{" "}
                  <textarea
                    value={note}
                    minLength={5}
                    maxLength={500}
                    onChange={(event) => {
                      const { value } = event.currentTarget;
                      setDecisionReasons((previous) => ({
                        ...previous,
                        [waiver.waiverId]: value,
                      }));
                    }}
                  />
                </label>
                {(review ? (["REVIEW", "REJECT"] as const) : (["APPROVE", "REJECT"] as const)).map((action) => (
                  <button
                    key={action}
                    type="button"
                    disabled={pending || note.trim().length < 5}
                    onClick={() =>
                      void mutate(
                        { action, waiverId: waiver.waiverId, reason: note },
                        () =>
                          setDecisionReasons((previous) => ({
                            ...previous,
                            [waiver.waiverId]: "",
                          })),
                        waiverPath,
                      )
                    }
                  >
                    {action === "APPROVE"
                      ? "Luluskan pengecualian"
                      : action === "REVIEW"
                        ? "Sahkan semakan pengecualian"
                        : "Tolak pengecualian"}
                  </button>
                ))}
              </>
            )}
          </section>
        );
      })}
      {(role === "PPSK" || role === "KEWANGAN" || approver) && (
        <a href={`/api${path}?format=csv`}>Muat turun penyata CSV pelarasan</a>
      )}
      {role === "APPLICANT" && (
        <form onSubmit={submit}>
          <label>
            Peringkat resit{" "}
            <select
              value={stage}
              onChange={(event) => setStage(event.currentTarget.value)}
            >
              {query.data.balances.map(({ stage }) => (
                <option key={stage} value={stage}>
                  {stage}
                </option>
              ))}
            </select>
          </label>
          <label>
            Jenis permintaan{" "}
            <select
              value={kind}
              onChange={(event) => setKind(event.currentTarget.value as Kind)}
            >
              {Object.entries(kinds).map(([value, title]) => (
                <option key={value} value={value}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Amaun pelarasan (sen){" "}
            <input
              type="number"
              min={1}
              max={2147483647}
              step={1}
              value={amount}
              required
              onChange={(event) => setAmount(event.currentTarget.value)}
            />
          </label>
          <label>
            Alasan permintaan{" "}
            <textarea
              value={reason}
              minLength={5}
              maxLength={500}
              required
              onChange={(event) => setReason(event.currentTarget.value)}
            />
          </label>
          <button type="submit" disabled={pending}>
            Hantar permintaan pelarasan latihan
          </button>
        </form>
      )}
      {query.data.requests.map((request) => {
        const actions =
          request.status === "REQUESTED" && role === "KEWANGAN"
            ? ["REVIEW"]
            : request.status === "REVIEWED" && role === "PPSK"
              ? ["APPROVE", "REJECT"]
              : [];
        const note = decisionReasons[request.requestId] ?? "";
        return (
          <section
            key={request.requestId}
            aria-label={`Permintaan ${request.requestId}`}
          >
            <p>
              {kinds[request.kind]} · Peringkat {request.stage} ·{" "}
              {request.amountSen} sen · {statuses[request.status]}
            </p>
            <ul>
              {request.history.map((entry) => (
                <li key={entry.event}>
                  {statuses[entry.event]} · {malaysiaTime(entry.createdAt)} ·{" "}
                  {entry.reason}
                </li>
              ))}
            </ul>
            {actions.length > 0 && (
              <label>
                Alasan tindakan{" "}
                <textarea
                  value={note}
                  minLength={5}
                  maxLength={500}
                  onChange={(event) => {
                    const { value } = event.currentTarget;
                    setDecisionReasons((previous) => ({
                      ...previous,
                      [request.requestId]: value,
                    }));
                  }}
                />
              </label>
            )}
            {actions.map((action) => (
              <button
                key={action}
                type="button"
                disabled={pending || note.trim().length < 5}
                onClick={() =>
                  void mutate(
                    { requestId: request.requestId, action, reason: note },
                    () =>
                      setDecisionReasons((previous) => ({
                        ...previous,
                        [request.requestId]: "",
                      })),
                  )
                }
              >
                {
                  {
                    REVIEW: "Sahkan semakan",
                    APPROVE: "Lulus dan rekod reversal",
                    REJECT: "Tolak permintaan",
                  }[action]
                }
              </button>
            ))}
          </section>
        );
      })}
      <SyntheticFeedback feedback={message} />
    </details>
  );
}
