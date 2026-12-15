import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { syntheticErrorMessage } from "./synthetic-portal-ui";

type Transfer = {
  id: string;
  phase?: "PRE_REGISTRATION" | "REGISTERED";
  submission_id: string;
  version: number;
  source_district: string;
  target_district: string;
  target_officer_id: string;
  status: "PENDING" | "ACCEPTED" | "REJECTED";
  overdue: boolean;
  current_owner: boolean;
  stale: boolean;
  reason: string;
  decision_reason: string | null;
};
const districts = ["SPU", "SPT", "SPS"];
const root = "/synthetic-portal/case-transfers";
const labels = {
  PENDING: "Menunggu tindakan",
  ACCEPTED: "Diterima",
  REJECTED: "Ditolak atau dibatalkan",
};

export function SyntheticCaseTransfers({
  userId,
  role,
}: {
  userId: string;
  role: string;
}) {
  const [area, setArea] = useState("");
  const [destination, setDestination] = useState("");
  // K10: a registered case is handed to a PPSK of the destination district.
  const [registered, setRegistered] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState(false);
  const [overdueOnly, setOverdueOnly] = useState(false);
  const queryClient = useQueryClient();
  const work = useQuery<{ rows: Transfer[] }>({
    queryKey: [root, userId, role, area],
    queryFn: () => api(root + "?area=" + area),
    enabled: Boolean(area),
    retry: false,
  });
  const recipients = useQuery<{ id: string; name: string }[]>({
    queryKey: [root, "officers", userId, area, destination, registered],
    queryFn: () =>
      api(
        root +
          "/officers?source=" +
          area +
          "&target=" +
          destination +
          (registered ? "&role=PPSK" : ""),
      ),
    enabled: role === "PPSK" && Boolean(area && destination),
    retry: false,
  });

  async function submit(path: string, data: object, form: HTMLFormElement) {
    setPending(true);
    setFeedback("");
    try {
      await api(path, "POST", data);
      form.reset();
      setFeedback("Serah tugas latihan telah direkodkan.");
      await Promise.all([
        work.refetch(),
        queryClient.invalidateQueries({ queryKey: ["synthetic-review", userId, role] }),
        queryClient.invalidateQueries({ queryKey: ["synthetic-application-report", userId, role] }),
      ]);
    } catch (error) {
      setFeedback(syntheticErrorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      className="panel synthetic-panel"
      aria-label="Serah tugas kes latihan"
    >
      <h3>Serah tugas kes latihan</h3>
      <p>
        Serahan yang diterima muncul dalam tugasan semakan PIC penerima.
        Kes berdaftar diserahkan oleh PPSK daerah asal kepada PPSK daerah
        sasaran; nombor rujukan, sejarah, tempoh SLA dan daerah pengeluar
        invois kekal. Kes yang ditutup menggunakan proses buka semula.
        Lokasi premis dalam snapshot serahan asal kekal sebagai rekod.
      </p>
      <label>
        Daerah serah tugas
        <select value={area} onChange={(event) => setArea(event.target.value)}>
          <option value="">Pilih daerah</option>
          {districts.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      {work.isFetching && <p role="status">Memuatkan daftar serah tugas…</p>}
      {work.isError && <p role="alert">{syntheticErrorMessage(work.error)}</p>}
      {role === "PPSK" && work.isSuccess && (
        <form
          className="synthetic-controls"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const fields = new FormData(form);
            void submit(
              root,
              {
                submissionId: fields.get("submission"),
                expectedVersion: Number(fields.get("version")),
                sourceDistrict: area,
                targetDistrict: destination,
                targetOfficerId: fields.get("recipient"),
                reason: fields.get("reason"),
              },
              form,
            );
          }}
        >
          <label>
            <input
              type="checkbox"
              checked={registered}
              onChange={(event) => setRegistered(event.target.checked)}
            />{" "}
            Kes berdaftar (penerima ialah PPSK daerah sasaran)
          </label>
          <label>
            ID serahan
            <input name="submission" required />
          </label>
          <label>
            Versi serah tugas semasa
            <input
              name="version"
              type="number"
              min={0}
              max={99}
              defaultValue={0}
              required
            />
          </label>
          <label>
            Daerah sasaran
            <select
              value={destination}
              onChange={(event) => setDestination(event.target.value)}
              required
            >
              <option value="">Pilih daerah</option>
              {districts.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            Pegawai penerima
            <select name="recipient" required key={area + "-" + destination}>
              <option value="">Pilih pegawai</option>
              {recipients.data?.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Sebab pemindahan
            <textarea name="reason" minLength={5} maxLength={400} required />
          </label>
          <button className="button small" disabled={pending}>
            Tawar serah tugas
          </button>
          {recipients.isError && (
            <p role="alert">{syntheticErrorMessage(recipients.error)}</p>
          )}
        </form>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {work.isSuccess && (
        <>
          <label>
            <input
              type="checkbox"
              checked={overdueOnly}
              onChange={(event) => setOverdueOnly(event.target.checked)}
            />
            Tugasan tertunggak sahaja
          </label>
          {work.data.rows.filter((row) => !overdueOnly || row.overdue)
            .length === 0 && <p>Tiada serah tugas dalam skop ini.</p>}
          {work.data.rows
            .filter((row) => !overdueOnly || row.overdue)
            .map((row) => (
              <article key={row.id} className="company-record">
                <h4>
                  {row.source_district} → {row.target_district} · Versi{" "}
                  {row.version}
                  {row.phase === "REGISTERED" && " · Kes berdaftar"}
                </h4>
                <p>
                  <code>{row.submission_id}</code> · {labels[row.status]}
                  {row.overdue && " · Tertunggak"}
                  {row.stale && " · Serahan ini sudah berubah"}
                  {row.current_owner &&
                    " · Pemilik semasa dalam daftar latihan"}
                </p>
                <p>{row.reason}</p>
                {row.decision_reason && <p>Keputusan {row.decision_reason}</p>}
                {row.status === "PENDING" &&
                  ((role ===
                    (row.phase === "REGISTERED" ? "PPSK" : "PIC_KAWASAN") &&
                    row.target_officer_id === userId &&
                    row.target_district === area) ||
                    (role === "PPSK" && row.source_district === area)) && (
                    <form
                      className="synthetic-controls"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const form = event.currentTarget;
                        const fields = new FormData(form);
                        const button = (event.nativeEvent as SubmitEvent)
                          .submitter as HTMLButtonElement | null;
                        if (!button) return;
                        void submit(
                          root + "/" + row.id + "/decision",
                          {
                            version: row.version,
                            action: button.value,
                            reason: fields.get("decisionReason"),
                          },
                          form,
                        );
                      }}
                    >
                      <label>
                        Sebab keputusan
                        <textarea
                          name="decisionReason"
                          minLength={5}
                          maxLength={400}
                          required
                        />
                      </label>
                      {row.target_officer_id === userId &&
                      row.target_district === area ? (
                        <>
                          <button value="ACCEPT" disabled={pending || row.stale}>
                            Terima serah tugas
                          </button>
                          <button value="REJECT" disabled={pending}>
                            Tolak
                          </button>
                        </>
                      ) : (
                        <button value="CANCEL" disabled={pending}>
                          Batal tawaran
                        </button>
                      )}
                    </form>
                  )}
              </article>
            ))}
        </>
      )}
    </section>
  );
}
