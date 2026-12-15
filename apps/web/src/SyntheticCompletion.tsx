import { SyntheticBktAttachments } from "./SyntheticBktAttachments";
import { CompletionFinancialLedger, CompletionRecordOverlay } from "./SyntheticCompletionTools";
import { useState, type FormEvent } from "react";
import { SyntheticInvoice } from "./SyntheticInvoice";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CompletionCommand,
  CompletionState,
} from "../../../packages/shared/src/synthetic-completion";
import { api, ApiError, malaysiaTime } from "./api";
import {
  SyntheticFeedback,
  SyntheticLoadError,
  syntheticErrorMessage,
  type ActionFeedback,
} from "./synthetic-portal-ui";

import type { technicalConsolidation } from "../../../packages/shared/src/synthetic-technical-consolidation";

type Scope = {
  unitId: string;
  floorId: string;
  unitLabel: string;
  floorLabel: string;
};
type View = Pick<CompletionState, "version" | "closed"> & {
  id?: string;
  scopes: Scope[];
  decisions?: CompletionState["decisions"];
  letters?: number[];
  papers?: CompletionState["papers"];
  returnedPapers?: CompletionState["returnedPapers"];
  bktEnabled?: boolean;
  bkt?: CompletionState["bkt"];
  technicalHistory?: CompletionState["technicalHistory"];
  recordsEnabled?: boolean;
  successorDraftId?: string;
  referral?: null | {
    deadline: number;
    assigned?: boolean;
    acknowledged?: boolean;
    acknowledgementRequired?: boolean;
    paperSubmitted?: boolean;
    comment?: unknown;
    comments?: Partial<Record<string, unknown>>;
    departments?: string[];
  };
  response?: CompletionState["response"];
  responseSubmitted?: boolean;
  decisionSigned?: boolean;
  invoice?: CompletionState["invoice"];
  overdue?: boolean;
  consolidation?: ReturnType<typeof technicalConsolidation>;
  decisionScope?: string[];
  decisionReturn?: CompletionState["decisionReturn"];
  endorsement?: CompletionState["endorsement"];
  decisionAmendments?: CompletionState["decisionAmendments"];
  expiredScopes?: Pick<Scope, "unitId" | "floorId">[];
};
const commentStatusLabels = {
  RECEIVED: "Ulasan diterima",
  RETURNED: "Ulasan dikembalikan untuk pembetulan",
  NOT_RECEIVED: "Tiada ulasan dalam tempoh SLA",
} as const;
const scopeKey = ({ unitId, floorId }: Pick<Scope, "unitId" | "floorId">) => unitId + "/" + floorId;
const terminal = (choice?: string) => choice === "SK" || choice === "TOLAK";
const base = "/synthetic-portal/completion";
const departmentLabels = {
  PERANCANG_BANDAR: "Perancang Bandar",
  KEJURUTERAAN: "Kejuruteraan",
};

export function SyntheticCompletionCase({
  path,
  identity,
  role,
}: {
  path: string;
  identity: string;
  role: string;
}) {
  const query = useQuery<View>({
    queryKey: ["synthetic-completion", identity, role, path],
    queryFn: () => api(path),
    retry: false,
  });
  if (query.error instanceof ApiError && query.error.status === 404)
    return null;
  if (query.isError)
    return (
      <SyntheticLoadError
        title="Keputusan dan penutupan latihan"
        error={query.error}
        retry={() => void query.refetch()}
      />
    );
  if (!query.data) return null;
  return (
    <CompletionForm
      view={query.data}
      path={path}
      role={role}
      identity={identity}
      reload={async () => {
        await query.refetch();
      }}
    />
  );
}

export function SyntheticCompletionQueue({
  identity,
  role,
}: {
  identity: string;
  role: string;
}) {
  const [filter, setFilter] = useState("all");
  const manager = ["PIC_KAWASAN", "PPSK"].includes(role);
  const query = useQuery<{
    cases: (View & { id: string })[];
    summary: {
      sampled: number;
      overdue: number;
      closed: number;
      paymentPending: number;
      listed?: number;
      complete?: boolean;
    };
  }>({
    queryKey: ["synthetic-completion-queue", identity, role, filter],
    queryFn: () => api(base + "/queue?view=" + filter),
    retry: false,
  });
  if (query.error instanceof ApiError && query.error.status === 404)
    return null;
  if (query.isError)
    return (
      <SyntheticLoadError
        title="Tugasan keputusan latihan"
        error={query.error}
        retry={() => void query.refetch()}
      />
    );
  return (
    <section className="panel synthetic-panel">
      <h3>Tugasan keputusan latihan</h3>
      <p>Senarai memaparkan sehingga 50 kes terbaru; jumlah ringkasan meliputi semua kes dalam skop daerah.</p>
      <label>
        Status kes latihan
        <select value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="all">Semua</option>
          <option value="open">Dalam proses</option>
          <option value="overdue">Melepasi SLA</option>
          <option value="closed">Ditutup</option>
        </select>
      </label>
      {manager && <p><a href={`/api${base}/queue?format=csv&view=${filter}`}>Muat turun ringkasan daerah CSV</a></p>}
      {!query.data ? <p role="status">Memuatkan ringkasan…</p> : <><ul className="synthetic-meta">
        <li>{query.data.summary.sampled} kes dalam ringkasan</li>
        {query.data.summary.complete === false && (
          <li role="alert">Ringkasan melebihi had kiraan; jumlah tidak lengkap.</li>
        )}
        <li>{query.data.summary.overdue} melepasi SLA ulasan</li>
        <li>{query.data.summary.closed} ditutup</li>
        {["PIC_KAWASAN", "PPSK"].includes(role) && (
          <li>
            {query.data.summary.paymentPending} menunggu rekonsiliasi kedua
          </li>
        )}
      </ul>
      {query.data.cases.map((view) => (
        <CompletionForm
          key={view.id}
          view={view}
          path={base + "/" + view.id}
          role={role}
          identity={identity}
          reload={async () => {
            await query.refetch();
          }}
        />
      ))}</>}
    </section>
  );
}

function CompletionForm({
  view,
  path,
  role,
  identity,
  reload,
}: {
  view: View;
  path: string;
  role: string;
  identity: string;
  reload: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [comment, setComment] = useState("");
  const [details, setDetails] = useState<Record<string, string>>({});
  const [choice, setChoice] = useState<
    Record<
      string,
      {
        outcome: "SK" | "SKB" | "TANGGUH" | "TOLAK";
        reason: string;
        date: string;
      }
    >
  >({});
  const [selected, setSelected] = useState<(keyof typeof departmentLabels)[]>(
    [],
  );
  const applicant = role === "PEMOHON" || role === "WAKIL_SYARIKAT";
  const tech = role === "PERANCANG_BANDAR" || role === "KEJURUTERAAN";
  const decisions = new Map(
    (view.decisions ?? []).map((item) => [
      item.unitId + "/" + item.floorId,
      item,
    ]),
  );
  const decisionScopes = view.scopes.filter(
    (scope) => !terminal(decisions.get(scopeKey(scope))?.outcome),
  );
  const letters = view.letters ?? [];
  const papers = view.papers?.length ?? 0;

  async function send(command: CompletionCommand) {
    setPending(true);
    setFeedback(null);
    try {
      await api(path, "POST", { version: view.version, command });
      setFeedback({ text: "Tindakan latihan direkodkan." });
      void queryClient.invalidateQueries({
        queryKey: ["synthetic-completion-queue"],
      });
      setComment("");
      setChoice({});
      setDetails({});
      setSelected([]);
    } catch (error) {
      setFeedback({ text: syntheticErrorMessage(error), error: true });
    } finally {
      await reload();
      setPending(false);
    }
  }
  function action(text: string, command: CompletionCommand) {
    return (
      <button
        className="button secondary small"
        type="button"
        disabled={pending}
        onClick={() => void send(command)}
      >
        {text}
      </button>
    );
  }
  function noteForm(
    label: string,
    submit: (event: FormEvent) => void,
    children?: React.ReactNode,
  ) {
    return (
      <form className="synthetic-controls" aria-label={label} onSubmit={submit}>
        <label>
          {label}
          <textarea
            required
            minLength={3}
            maxLength={1000}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        {children}
        <button className="button small" disabled={pending}>
          Rekod tindakan latihan
        </button>
      </form>
    );
  }

  // One form serves the committee decision and the correction of a returned
  // or unsigned decision; amendments start from the recorded values.
  function prefill(id: string) {
    const recorded = decisions.get(id);
    return {
      outcome: recorded?.outcome ?? ("SK" as const),
      reason: recorded?.reason ?? "",
      date: recorded?.conditionUntil ?? recorded?.followUpBy ?? "",
    };
  }
  function decisionForm(targets: Scope[], amend: boolean) {
    return (
      <form
        className="synthetic-controls"
        onSubmit={(e) => {
          e.preventDefault();
          const decided = targets.map(({ unitId, floorId }) => {
              const item = choice[unitId + "/" + floorId] ?? prefill(unitId + "/" + floorId);
              return {
                unitId,
                floorId,
                outcome: item?.outcome ?? "SK",
                reason: item?.reason ?? "",
                ...(item?.outcome === "SKB" && {
                  conditionUntil: item.date,
                }),
                ...(item?.outcome === "TANGGUH" &&
                  item.date && { followUpBy: item.date }),
              };
            });
          void send(amend
            ? { action: "AMEND_DECISION", reason: comment, decisions: decided }
            : { action: "DECIDE", decisions: decided });
        }}
      >
        {amend && (
          <label>
            Sebab pindaan keputusan
            <textarea required minLength={3} maxLength={1000} value={comment}
              onChange={(e) => setComment(e.target.value)} />
          </label>
        )}
        {targets.map((scope) => {
          const id = scopeKey(scope);
          const item = choice[id] ?? prefill(id);
          return (
            <fieldset key={id}>
              <legend>
                {scope.unitLabel} · {scope.floorLabel}
              </legend>
              <label>
                Keputusan{" "}
                <select
                  value={item.outcome}
                  onChange={(e) =>
                    setChoice({
                      ...choice,
                      [id]: {
                        ...item,
                        outcome: e.target.value as typeof item.outcome,
                      },
                    })
                  }
                >
                  {["SK", "SKB", "TANGGUH", "TOLAK"].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label>
                Alasan{" "}
                <input
                  required
                  minLength={3}
                  maxLength={1000}
                  value={item.reason}
                  onChange={(e) =>
                    setChoice({
                      ...choice,
                      [id]: { ...item, reason: e.target.value },
                    })
                  }
                />
              </label>
              {(item.outcome === "SKB" ||
                item.outcome === "TANGGUH") && (
                <label>
                  {item.outcome === "SKB"
                    ? "Tarikh tamat syarat"
                    : "Tempoh Tangguh ditetapkan JK (tarikh akhir)"}{" "}
                  <input
                    type="date"
                    required
                    value={item.date}
                    onChange={(e) =>
                      setChoice({
                        ...choice,
                        [id]: { ...item, date: e.target.value },
                      })
                    }
                  />
                </label>
              )}
            </fieldset>
          );
        })}
        <button className="button small" disabled={pending}>
          {amend ? "Rekod pindaan keputusan latihan" : "Rekod keputusan mesyuarat latihan"}
        </button>
      </form>
    );
  }

  return (
    <section className="company-record synthetic-panel" aria-busy={pending}>
      <h4>
        Keputusan dan penutupan{" "}
        <span className="synthetic-status">LATIHAN</span>
      </h4>
      {view.id && (
        <p>
          ID serahan <code>{view.id}</code>
        </p>
      )}
      <p>
        {view.closed
          ? "Ditutup dalam simulasi"
          : "Versi latihan " + view.version}
      </p>
      {view.referral && (
        <p>
          Tarikh akhir ulasan{" "}
          {malaysiaTime(new Date(view.referral.deadline).toISOString())}
          {view.overdue ? " · Lewat" : ""}
        </p>
      )}
      {view.returnedPapers?.map(({paper, reason, returnedVersion}) => (
        <details key={returnedVersion}>
          <summary>Kertas Pertimbangan dipulangkan · v{paper.submittedVersion}</summary>
          <p>Sebab pemulangan: {reason}</p>
          <p>{paper.summary}</p>
        </details>
      ))}
      {!applicant && (view.bkt || tech) && <SyntheticBktAttachments path={path} identity={identity} role={role} />}
      {view.bkt && <p>BKT latihan diterima · {malaysiaTime(new Date(view.bkt.receivedAt).toISOString())}</p>}
      {view.technicalHistory && view.technicalHistory.length > 0 && (
        <details>
          <summary>Sejarah versi ulasan teknikal</summary>
          {view.technicalHistory.map(({department,version,action,reason,comment})=>(
            <p key={version}>{department} · v{version} · {action === "RETURNED" ? "Dipulangkan" : "Diserah"} · {reason ?? comment?.general}</p>
          ))}
        </details>
      )}
      {view.papers?.map((paper, index) => (
        <details key={index}>
          <summary>Kertas Pertimbangan v{index + 1}</summary>
          <p>{paper.summary}</p>
          <ul>
            {paper.comments.map((row) => (
              <li key={row.department}>
                <strong>{departmentLabels[row.department]}</strong>
                {row.status && <span className="synthetic-status">{commentStatusLabels[row.status]}</span>}{" "}
                {row.text}
                <ul>
                  {row.details.map((detail) => {
                    const scope = view.scopes.find(
                      (item) =>
                        scopeKey(item) === detail.unitId + "/" + detail.floorId,
                    );
                    return (
                      <li key={detail.unitId + "/" + detail.floorId}>
                        {scope?.unitLabel} · {scope?.floorLabel} —{" "}
                        {detail.comment}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      ))}
      {view.consolidation && (
        <details>
          <summary>Jadual konsolidasi teknikal latihan</summary>
          <ul>
            {view.consolidation.departments.map((row) => (
              <li key={row.department}>
                <strong>{departmentLabels[row.department]}</strong>
                {" · "}{{
                  RECEIVED: "Ulasan diterima",
                  PENDING: "Menunggu ulasan",
                  OVERDUE: "Ulasan melepasi SLA",
                }[row.status]}
                {row.current && <p>Ulasan semasa{row.currentVersion && " v" + row.currentVersion} · {row.current.general}</p>}
                {row.previous && <p>Ulasan terdahulu v{row.previous.version} · {row.previous.comment.general}</p>}
                {row.returnReason && <p>Sebab pemulangan · {row.returnReason}</p>}
                {[row.current, row.previous?.comment].map((comment, index) =>
                  comment && comment.details.length > 0 && (
                    <ul key={index}>
                      {comment.details.map((detail) => {
                        const scope = view.scopes.find((item) => scopeKey(item) === scopeKey(detail));
                        return <li key={scopeKey(detail)}>
                          {index === 0 ? "Semasa" : "Terdahulu"} · {scope?.unitLabel} · {scope?.floorLabel} · {detail.comment}
                        </li>;
                      })}
                    </ul>
                  ),
                )}
              </li>
            ))}
          </ul>
          {view.consolidation.submittedPaperVersion && (
            <p>Snapshot Kertas Pertimbangan v{view.consolidation.submittedPaperVersion}</p>
          )}
        </details>
      )}
      {decisions.size > 0 && (
        <ul>
          {view.scopes.map((scope) => {
            const decision = decisions.get(scopeKey(scope));
            return (
              decision && (
                <li key={scopeKey(scope)}>
                  {scope.unitLabel} · {scope.floorLabel} — {decision.outcome}
                  {decision.conditionUntil &&
                    " hingga " + decision.conditionUntil}
                  {decision.followUpBy &&
                    " · Susulan sebelum " + decision.followUpBy}
                </li>
              )
            );
          })}
        </ul>
      )}
      {applicant &&
        letters.map((number) => (
          <p key={number}>
            <a href={"/api" + path + "/letters/" + number}>
              Muat turun {number === 1 ? "surat induk" : "surat susulan"}{" "}
              LATIHAN v{number}
            </a>
            {" · "}
            <a href={"/api" + path + "/letters/" + number + "?format=pdf"}>
              PDF {number === 1 ? "induk" : "susulan"} LATIHAN v{number}
            </a>
          </p>
        ))}
      {role === "PPSK" && <CompletionFinancialLedger path={path} identity={identity} />}
      {role === "KEWANGAN" && (
        <SyntheticInvoice
          path={path.replace(/^\/synthetic-portal\/completion\//, "/synthetic-portal/reviews/") + "/billing"}
          identity={identity + role}
          manage
          financeRole="KEWANGAN"
        />
      )}
      {applicant && view.successorDraftId && (
        <p><a href={`/permohonan/draf/${view.successorDraftId}`}>Buka draf susulan latihan</a></p>
      )}
      {view.recordsEnabled && view.closed && <CompletionRecordOverlay path={path} identity={identity} role={role} letters={letters} />}
      {view.invoice && (
        <p>
          Invois kedua tiruan ·{" "}
          {(view.invoice.amountSen / 100).toLocaleString("ms-MY", {
            style: "currency",
            currency: "MYR",
          })}
          {" · "}
          {view.invoice.settled ? "Direkonsiliasi" : "Menunggu bayaran"}.
        </p>
      )}
      {view.decisionReturn && (
        <p role="status">
          Keputusan dikembalikan oleh Pegawai Penandatangan untuk pembetulan · {view.decisionReturn.reason}
        </p>
      )}
      {view.endorsement?.required && (
        <p role="status">
          {view.endorsement.minute
            ? "Pindaan substantif disahkan semula oleh Jawatankuasa · " + view.endorsement.minute
            : "Pindaan substantif menunggu pengesahan semula Jawatankuasa sebelum tandatangan."}
        </p>
      )}
      {view.decisionAmendments && view.decisionAmendments.length > 0 && (
        <details>
          <summary>Sejarah pindaan keputusan sebelum tandatangan</summary>
          {view.decisionAmendments.map((item) => (
            <p key={item.version}>
              v{item.version} · {item.substantive ? "Substantif" : "Bukan substantif"} · {item.reason}
              {item.returnReason && " · Dikembalikan: " + item.returnReason}
            </p>
          ))}
        </details>
      )}
      {!applicant && view.expiredScopes && view.expiredScopes.length > 0 && !view.response && (
        <p role="status">
          {view.expiredScopes.length} skop SKB atau Tangguh telah tamat tempoh dan menunggu rujukan pegawai.
          Permohonan tidak ditutup secara automatik.
        </p>
      )}
      {view.response && (
        <p>
          {view.response.origin === "EXPIRY" ? "Rujukan tamat tempoh oleh pegawai" : "Jawapan susulan"}: {view.response.note}
          {view.response.lateScopes.length > 0 &&
            ` · ${view.response.lateScopes.length} skop lewat untuk semakan pegawai.`}
        </p>
      )}
      {!view.closed && (
        <>
          {role === "URUS_SETIA_JK" && view.bktEnabled && !view.bkt && !view.referral &&
            noteForm("Catatan penerimaan BKT latihan",(event)=>{
              event.preventDefault();
              void send({action:"RECEIVE_BKT",note:comment});
            })}
          {tech && view.referral?.assigned && view.referral.acknowledgementRequired && !view.referral.acknowledged &&
            action("Sahkan penerimaan tugas latihan",{action:"ACK_REFERRAL"})}
          {role === "PIC_KAWASAN" && view.bktEnabled && view.bkt && view.referral?.comments && !view.referral.paperSubmitted &&
            (["PERANCANG_BANDAR","KEJURUTERAAN"] as const).filter((department)=>view.referral?.comments?.[department]).map((department)=>(
              <div key={department}>
                {noteForm("Sebab pulang ulasan " + departmentLabels[department],(event)=>{
                  event.preventDefault();
                  void send({action:"RETURN_COMMENT",department,reason:comment});
                })}
              </div>
            ))}
          {role === "PIC_KAWASAN" &&
            !view.referral && (!view.bktEnabled || view.bkt) &&
            action("Rujuk Perancang dan Kejuruteraan", { action: "REFER" })}
          {role === "PIC_KAWASAN" &&
            view.referral &&
            papers === letters.length &&
            (letters.length === 0 || view.response?.allowed) &&
            noteForm("Ringkasan Kertas Pertimbangan", (e) => {
              e.preventDefault();
              void send({ action: "SUBMIT_PAPER", summary: comment });
            })}
          {role === "PIC_KAWASAN" &&
            view.response?.allowed &&
            !view.response.referred &&
            papers === letters.length && (
              <div className="synthetic-controls">
                {Object.entries(departmentLabels).map(([key, label]) => {
                  const department = key as keyof typeof departmentLabels;
                  return (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={selected.includes(department)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, department]
                              : selected.filter((item) => item !== department),
                          )
                        }
                      />
                      {label}
                    </label>
                  );
                })}
                {selected.length > 0 &&
                  action("Rujuk semula jabatan dipilih", {
                    action: "REREFER",
                    departments: selected,
                  })}
              </div>
            )}
          {tech &&
            view.referral?.assigned &&
            !view.referral.comment &&
            (!view.referral.acknowledgementRequired || view.referral.acknowledged) &&
            noteForm(
              "Ulasan umum jabatan",
              (e) => {
                e.preventDefault();
                void send({
                  action: "COMMENT",
                  general: comment,
                  details: view.scopes.flatMap(({ unitId, floorId }) => {
                    const value = details[unitId + "/" + floorId]?.trim();
                    return value ? [{ unitId, floorId, comment: value }] : [];
                  }),
                });
              },
              <fieldset>
                <legend>Ulasan khusus unit dan tingkat</legend>
                {view.scopes.map((scope) => (
                  <label key={scopeKey(scope)}>
                    {scope.unitLabel} · {scope.floorLabel}
                    <input
                      maxLength={1000}
                      value={details[scopeKey(scope)] ?? ""}
                      onChange={(e) =>
                        setDetails({
                          ...details,
                          [scopeKey(scope)]: e.target.value,
                        })
                      }
                    />
                  </label>
                ))}
              </fieldset>,
            )}
          {role === "URUS_SETIA_JK" &&
            papers === letters.length + 1 &&
            (decisions.size === 0 || view.decisionSigned) &&
            noteForm("Sebab pemulangan Kertas Pertimbangan", (event) => {
              event.preventDefault();
              void send({ action:"RETURN_PAPER", reason:comment });
            })}
          {role === "URUS_SETIA_JK" &&
            papers === letters.length + 1 &&
            (decisions.size === 0 || view.decisionSigned) &&
            decisionForm(decisionScopes, false)}
          {role === "URUS_SETIA_JK" &&
            decisions.size > 0 &&
            !view.decisionSigned &&
            decisionForm(view.scopes.filter((scope) => view.decisionScope?.includes(scopeKey(scope))), true)}
          {role === "URUS_SETIA_JK" &&
            view.endorsement?.required &&
            !view.endorsement.minute &&
            !view.decisionReturn &&
            noteForm("Rujukan minit pengesahan semula Jawatankuasa", (event) => {
              event.preventDefault();
              void send({ action: "ENDORSE_DECISION", minute: comment });
            })}
          {role === "PEGAWAI_PENANDATANGAN" &&
            decisions.size > 0 &&
            !view.decisionSigned &&
            !view.decisionReturn &&
            (!view.endorsement?.required || view.endorsement.minute) && (
              <>
                {action("Tandatangan secara simulasi", { action: "SIGN" })}
                {noteForm("Sebab keputusan dikembalikan kepada Urus Setia JK", (event) => {
                  event.preventDefault();
                  void send({ action: "RETURN_DECISION", reason: comment });
                })}
              </>
            )}
          {role === "PIC_KAWASAN" &&
            !view.response &&
            (view.expiredScopes?.length ?? 0) > 0 &&
            noteForm("Catatan rujukan SKB atau Tangguh tamat tempoh", (event) => {
              event.preventDefault();
              void send({ action: "REFER_EXPIRED", note: comment });
            })}
          {applicant &&
            letters.length > 0 &&
            decisionScopes.length > 0 &&
            !view.responseSubmitted &&
            noteForm("Jawapan susulan latihan", (e) => {
              e.preventDefault();
              void send({ action: "RESPOND", note: comment });
            })}
          {role === "PIC_KAWASAN" &&
            view.response &&
            !view.response.checkedBy &&
            action("Sahkan semakan jawapan", { action: "CHECK_RESPONSE" })}
          {role === "PPSK" &&
            view.response?.checkedBy &&
            !view.response.allowed &&
            action("Benarkan pertimbangan susulan", {
              action: "ALLOW_RECONSIDERATION",
            })}
          {["PPSK", "KEWANGAN", "REKOD"].includes(role) &&
            view.decisionSigned &&
            decisionScopes.length === 0 && (
              <div className="synthetic-controls">
                {role === "PPSK" && !view.invoice &&
                  [...decisions.values()].some(
                    (item) => item.outcome === "SK",
                  ) &&
                  action("Jana invois kedua tiruan", {
                    action: "ISSUE_SECOND",
                  })}
                {role === "KEWANGAN" && view.invoice &&
                  !view.invoice.settled &&
                  action("Simulasi rekonsiliasi kedua", {
                    action: "SETTLE_SECOND",
                  })}
                {role === "REKOD" && (view.invoice?.settled ||
                  ![...decisions.values()].some(
                    (item) => item.outcome === "SK",
                  )) &&
                  action("Tutup permohonan latihan", { action: "CLOSE" })}
              </div>
            )}
        </>
      )}
      {feedback && <SyntheticFeedback feedback={feedback} />}
    </section>
  );
}
