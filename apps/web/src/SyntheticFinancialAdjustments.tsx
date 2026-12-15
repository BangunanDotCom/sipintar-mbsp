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
  APPROVED: "Pengecualian diluluskan",
  REJECTED: "Pengecualian ditolak",
};
type WaiverStatus = keyof typeof waiverStatuses;
type CaseStatement = {
  balances: {
    stage: number;
    availableSen: number;
    netSettledSen: number;
    reversedSen: number;
    waivedSen?: number;
    waiverPending?: boolean;
    fullyReversed?: boolean;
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
  role: "APPLICANT" | "PIC_KAWASAN" | "PPSK" | "KEWANGAN";
}) {
  const [stage, setStage] = useState("1");
  const [kind, setKind] = useState<Kind>("REFUND");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [waiverNote, setWaiverNote] = useState("");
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
            {balance.fullyReversed && !balance.waiverPending && (
              <>
                {" "}
                · Dibalikkan sepenuhnya: penutupan disekat sehingga kutipan
                semula atau pengecualian kewangan diluluskan.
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
          (balance) => balance.fullyReversed && !balance.waiverPending,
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
        const decide = role === "KEWANGAN" && waiver.status === "PROPOSED";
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
                {(["APPROVE", "REJECT"] as const).map((action) => (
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
                      : "Tolak pengecualian"}
                  </button>
                ))}
              </>
            )}
          </section>
        );
      })}
      {(role === "PPSK" || role === "KEWANGAN") && (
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
