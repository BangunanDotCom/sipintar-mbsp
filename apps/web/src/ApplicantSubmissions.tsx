import { Link } from "react-router-dom";
import { malaysiaTime } from "./api";

export const demoSubmissionsKey = (userId: string) => ["applicant-demo-submissions", userId];
export type ApplicantSubmission = {
  draftId: string; reference: string; submittedAt: string; current: boolean;
  applicantName: string; premisesAddress: string | null; districtId: string | null;
  documentCount: number; verifiedDocumentCount: number; reviewStatus: string;
};
export type ApplicantSubmissionsResponse = { enabled: boolean; submissions: ApplicantSubmission[] };
const labels: Record<string, string> = {
  MENUNGGU_PENGESAHAN_PEGAWAI: "Menunggu pengesahan pegawai",
  DOKUMEN_DISAHKAN: "Dokumen disahkan pegawai — belum kelulusan MBSP",
  PERLU_PEMBETULAN: "Dokumen memerlukan pembetulan atau semakan keselamatan",
  PERLU_HANTAR_SEMULA: "Maklumat berubah selepas dihantar — perlu hantar semula",
};
export function ApplicantSubmissions({ submissions }: { submissions: ApplicantSubmission[] }) {
  return <section className="panel draft-list" aria-labelledby="submitted-list-title">
    <div className="panel-heading"><h2 id="submitted-list-title">Permohonan dihantar untuk demo</h2>
      <span className="badge">{submissions.length} rekod</span></div>
    <p className="muted">Rujukan penghantaran dan status semakan dokumen. Rekod demo bukan penerimaan rasmi atau kelulusan MBSP.</p>
    {submissions.length ? submissions.map(s => <article className="company-record draft-list-row" key={s.draftId}>
      <div>
        <h3>{s.applicantName}</h3>
        <p>Rujukan: <strong>{s.reference}</strong></p>
        <p>Dihantar {malaysiaTime(s.submittedAt)}</p>
        {s.premisesAddress && <p>Premis: {s.premisesAddress}{s.districtId ? ` · ${s.districtId}` : ""}</p>}
        <p><strong>{labels[s.reviewStatus] || "Status perlu disemak semula"}</strong></p>
        <small>{s.verifiedDocumentCount} daripada {s.documentCount} dokumen aktif disahkan pegawai.</small>
      </div>
      <Link className="button secondary small" to={`/permohonan/draf/${s.draftId}/semakan`}>Lihat penghantaran & dokumen</Link>
    </article>) : <p>Belum ada penghantaran demo direkodkan.</p>}
  </section>;
}
