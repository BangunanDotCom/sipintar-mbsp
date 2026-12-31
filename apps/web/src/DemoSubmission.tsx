import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { demoSubmissionsKey } from "./ApplicantSubmissions";
import { api, malaysiaTime } from "./api";

export function DemoSubmission({ draftId, userId }: { draftId: string; userId: string }) {
  const [declaration, setDeclaration] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["demo-submission", userId, draftId],
    queryFn: () => api(`/application-drafts/${draftId}/demo-submission`),
    staleTime: 0, gcTime: 0, retry: false,
  });
  if (!q.isSuccess || q.data.enabled !== true) return q.isError
    ? <p role="alert">Status penghantaran demo tidak dapat diperoleh.</p> : null;
  return <section className="panel" aria-label="Penghantaran demo">
    <h2>Hantar Permohonan — DEMO TEMPATAN</h2>
    <p>Ini latihan penghantaran, bukan penerimaan rasmi atau kelulusan MBSP. Pengesahan pegawai kekal wajib. Tiada transaksi bayaran dibuat.</p>
    {q.data.receipt ? <div role="status">
      <h3>Permohonan diterima untuk demo</h3>
      <p>Rujukan: <strong>{q.data.receipt.reference}</strong></p>
      <p>Masa penghantaran: {malaysiaTime(q.data.receipt.submittedAt)}</p>
      <p>Menunggu proses semakan pegawai. Resit ini merekodkan versi maklumat dan dokumen ketika dihantar; perubahan memerlukan penghantaran demo semula.</p>
    </div> : <form onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError("");
      try {
        await api(`/application-drafts/${draftId}/demo-submission`, "POST", { declaration });
        await q.refetch();
        await qc.invalidateQueries({ queryKey: demoSubmissionsKey(userId) });
        await qc.invalidateQueries({ queryKey: ["application-drafts", userId] });
      } catch (e) { setError(e instanceof Error ? e.message : "Penghantaran gagal."); await q.refetch(); }
      finally { setBusy(false); }
    }}>
      {!q.data.ready && <ul>{q.data.issues.map((issue: string) => <li key={issue}>{issue}</li>)}</ul>}
      <label><input type="checkbox" checked={declaration} disabled={busy}
        onChange={e => setDeclaration(e.target.checked)} /> Saya mengesahkan maklumat untuk tujuan demo dan memahami semakan pegawai masih diperlukan.</label>
      <button className="button" disabled={busy || !declaration || !q.data.ready}>
        {busy ? "Menghantar…" : "Hantar Permohonan (DEMO)"}
      </button>
    </form>}
    {error && <p role="alert">{error}</p>}
    <button type="button" className="button secondary small" disabled={busy || q.isFetching}
      onClick={() => void q.refetch()}>Semak kelayakan penghantaran demo</button>
  </section>;
}
