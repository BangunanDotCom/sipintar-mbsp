import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "./api";
import { Link } from "react-router-dom";
import { documentChecklistRows, documentChecklistSummary, documentStatusLabels, documentNextStepLabels, validatedDocumentResponse, filterDocumentChecklistRows, type DocumentStatusFilter, type DocumentScopeFilter } from "../../../packages/shared/src/document-checklist-status";

export function PreliminaryDocumentChecklist({ draftId, capacity, userId }: {
  draftId: string;
  capacity: "INDIVIDUAL" | "COMPANY";
  userId: string;
}) {
  const query = useQuery<unknown>({
    queryKey: ["application-documents", userId, draftId, capacity],
    queryFn: () => api(`/application-drafts/${draftId}/documents`),
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    gcTime: 0,
  });
  // Never show a cached document list after a failed authorization or refresh.
  const validated = query.isSuccess ? validatedDocumentResponse(query.data, draftId, capacity) : null;
  const validDocuments = validated !== null;
  const documents = validated?.documents ?? [];
  const [uploading, setUploading] = useState(false);
  const [uploadMessage, setUploadMessage] = useState("");
  const visible = documentChecklistRows(capacity, documents, validated?.multipleDocuments);
  const [statusFilter, setStatusFilter] = useState<DocumentStatusFilter>("ALL");
  const [documentSearch, setDocumentSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState<DocumentScopeFilter>("ALL");
  // A reused component must not carry filters from a previous draft or account.
  useEffect(() => {
    setStatusFilter("ALL");
    setDocumentSearch("");
    setScopeFilter("ALL");
    setUploadMessage("");
  }, [draftId, capacity, userId]);
  const filteredRows = filterDocumentChecklistRows(visible, statusFilter, documentSearch, scopeFilter);
  // Counts reflect the selected scope and keyword, but not the selected
  // status, so users can compare available statuses without resetting filters.
  const filterCounts = {
    all: filterDocumentChecklistRows(visible, "ALL", documentSearch, scopeFilter).length,
    attention: filterDocumentChecklistRows(visible, "ATTENTION", documentSearch, scopeFilter).length,
    pending: filterDocumentChecklistRows(visible, "PENDING", documentSearch, scopeFilter).length,
    verified: filterDocumentChecklistRows(visible, "VERIFIED", documentSearch, scopeFilter).length,
    missing: filterDocumentChecklistRows(visible, "MISSING", documentSearch, scopeFilter).length,
  };
  const summary = documentChecklistSummary(visible);
  const { total, recorded, verified, unsafe, pendingScan, pendingScanRows, conflicts, pendingReview, rejected, missing, attentionRows, pendingReviewRows, optionalTotal, optionalRecorded, optionalAttention, optionalAttentionRows, optionalPendingReviewRows } = summary;
  // Reject malformed upload guidance from the API.
  const uploadPolicy = validated?.uploadPolicy ?? [];
  const policyByCategory = new Map(uploadPolicy.map((row) => [row.category, row]));
  const mimeLabel = (mime: string) => mime === "application/pdf" ? "PDF" :
    mime === "image/jpeg" ? "JPEG" : mime === "image/png" ? "PNG" : mime;
  return (
    <section className="panel" aria-labelledby="supporting-documents-heading">
      <h2 id="supporting-documents-heading">Dokumen sokongan permohonan</h2>
      <p>Senarai persediaan awal, bukan senarai syarat wajib rasmi MBSP. {validated?.uploadEnabled
        ? "Fail dimuat naik ke kuarantin persendirian untuk imbasan keselamatan sebelum semakan pegawai."
        : "Muat naik dokumen permohonan belum diaktifkan."}</p>
      {uploadMessage && <p role="status">{uploadMessage}</p>}
      {query.isPending && <p role="status">Memuatkan status dokumen...</p>}
      {query.isError && (
        <div role="alert">
          <p>Status dokumen tidak dapat diperoleh. Tiada dokumen dianggap lengkap.</p>
          {query.error instanceof ApiError && query.error.status === 401 && (
            <Link to={`/log-masuk?next=${encodeURIComponent(`/permohonan/draf/${draftId}/semakan`)}`}>
              Log masuk semula
            </Link>
          )}
          {query.error instanceof ApiError && query.error.status === 409 && (
            <p>Maklumat draf perlu disemak semula sebelum status dokumen boleh dipaparkan.</p>
          )}
        </div>
      )}
      {query.isSuccess && !validDocuments && (
        <p role="alert">Respons status dokumen tidak lengkap. Sila semak semula kemudian.</p>
      )}
      {validDocuments && (
        <p role="status">
          <strong>Rekod kategori persediaan utama: {recorded} daripada {total} kategori.</strong>{" "}
          <strong> Disahkan pegawai selepas imbasan bersih: {verified} kategori.</strong>{" "}
          {pendingScan > 0 && <strong> Menunggu imbasan keselamatan: {pendingScan} kategori.</strong>}
          {unsafe > 0 && <strong> Isu keselamatan dokumen: {unsafe} kategori — rujuk pegawai.</strong>}{" "}
          {conflicts > 0 && <strong> Konflik sejarah/versi dokumen: {conflicts} kategori — rujuk pegawai.</strong>}{" "}
          {pendingReview > 0 && <strong> Menunggu pengesahan pegawai: {pendingReview} kategori.</strong>}{" "}
          {rejected > 0 && <strong> Ditolak pegawai: {rejected} kategori — semak maklum balas.</strong>}{" "}
          Dokumen tambahan jika berkaitan: {optionalRecorded} daripada {optionalTotal} kategori mempunyai rekod.{" "}
          {optionalAttention > 0 && <strong> Dokumen tambahan memerlukan perhatian: {optionalAttention} kategori.</strong>}{" "}
          Bilangan rekod bukan pengesahan keselamatan,
          kesahihan dokumen atau kelayakan untuk menghantar permohonan.
        </p>
      )}
      {validDocuments && pendingScanRows.length > 0 && (
        <div role="status">
          <p>Dokumen yang sedang menunggu imbasan keselamatan (belum boleh dianggap selamat atau disahkan):</p>
          <ul>
            {pendingScanRows.map((item) => (
              <li key={item.category}>{item.label}: {documentNextStepLabels[item.state]}</li>
            ))}
          </ul>
        </div>
      )}
      {validDocuments && attentionRows.length > 0 && (
        <div role="status">
          <p>Kategori persediaan utama yang memerlukan tindakan atau pemantauan:</p>
          <ul>
            {attentionRows.map((item) => (
              <li key={item.category}>{item.label}: {documentStatusLabels[item.state]}. {documentNextStepLabels[item.state]}</li>
            ))}
          </ul>
        </div>
      )}
      {validDocuments && (pendingReviewRows.length > 0 || optionalPendingReviewRows.length > 0) && (
        <div role="status">
          <p>Dokumen yang sedang menunggu pengesahan pegawai (tiada tindakan pembetulan diperlukan setakat ini):</p>
          <ul>
            {[...pendingReviewRows, ...optionalPendingReviewRows].map((item) => (
              <li key={item.category}>{item.label}{item.applicability === "IF_AVAILABLE" ? " (jika berkaitan)" : ""}: {documentNextStepLabels[item.state]}</li>
            ))}
          </ul>
        </div>
      )}
      {validDocuments && optionalAttentionRows.length > 0 && (
        <div role="status">
          <p>Dokumen tambahan yang memerlukan perhatian (jika berkaitan):</p>
          <ul>
            {optionalAttentionRows.map((item) => (
              <li key={item.category}>{item.label}: {documentStatusLabels[item.state]}. {documentNextStepLabels[item.state]}</li>
            ))}
          </ul>
        </div>
      )}
      {validDocuments && missing.length > 0 && (
        <div>
          <p>Kategori persediaan utama yang belum mempunyai rekod aktif (belum ditetapkan sebagai syarat wajib rasmi):</p>
          <ul>
            {missing.map((item) => <li key={item.category}>{item.label}</li>)}
          </ul>
        </div>
      )}
      {validDocuments && (
        <div>
          <label htmlFor="document-status-filter">Tapis senarai dokumen mengikut status</label>{" "}
          <select id="document-status-filter" value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as DocumentStatusFilter)}>
            <option value="ALL">Semua dokumen ({filterCounts.all})</option>
            <option value="ATTENTION">Perlu perhatian atau pembetulan ({filterCounts.attention})</option>
            <option value="PENDING">Menunggu imbasan atau pengesahan ({filterCounts.pending})</option>
            <option value="VERIFIED">Telah disahkan pegawai ({filterCounts.verified})</option>
            <option value="MISSING">Tiada rekod aktif ({filterCounts.missing})</option>
          </select>
          <label htmlFor="document-scope-filter">Jenis kategori dokumen</label>{" "}
          <select id="document-scope-filter" value={scopeFilter}
            onChange={(event) => setScopeFilter(event.target.value as DocumentScopeFilter)}>
            <option value="ALL">Semua kategori</option>
            <option value="PRIORITY">Kategori persediaan utama</option>
            <option value="OPTIONAL">Dokumen tambahan jika berkaitan</option>
          </select>
          <label htmlFor="document-keyword-search">Cari kategori dokumen</label>{" "}
          <input id="document-keyword-search" type="search" value={documentSearch}
            onChange={(event) => setDocumentSearch(event.target.value)}
            placeholder="Contoh: pelan, kebakaran, surat kuasa" />
          {(statusFilter !== "ALL" || scopeFilter !== "ALL" || documentSearch.trim() !== "") && (
            <button className="button secondary small" type="button"
              onClick={() => { setStatusFilter("ALL"); setScopeFilter("ALL"); setDocumentSearch(""); }}>
              Kosongkan penapis dan carian
            </button>
          )}
          <p role="status">Memaparkan {filteredRows.length} daripada {visible.length} kategori dokumen.</p>
        </div>
      )}
      {validDocuments && <div style={{ overflowX: "auto" }}>
        <table>
          <thead><tr><th scope="col">Dokumen</th><th scope="col">Pemakaian</th><th scope="col">Catatan</th><th scope="col">Format & saiz fail (panduan)</th><th scope="col">Rekod sistem</th><th scope="col">Tindakan seterusnya</th></tr></thead>
          <tbody>
            {filteredRows.map((item) => {
              const activeFiles = documents.filter(d => d.category === item.category && !d.supersededAt);
              const totalBytes = activeFiles.reduce((sum, d) => sum + d.byteSize, 0);
              return (
                <tr key={item.category}>
                  <th scope="row">{item.label}</th>
                  <td>{item.applicability === "ALL" ? "Semua pemohon" : item.applicability === "COMPANY" ? "Pemohon syarikat" : "Jika berkaitan / tersedia"}</td>
                  <td>{item.note}</td>
                  <td>{policyByCategory.has(item.category) ? (
                    <>
                      {policyByCategory.get(item.category)!.mimeTypes.map(mimeLabel).join(", ")}
                      {" · "}{policyByCategory.get(item.category)!.defaultMaxMiB} MiB (jumlah semua fail aktif)
                      <br />Digunakan: {(totalBytes / 1024 / 1024).toFixed(2)} MiB · {activeFiles.length} fail
                    </>
                  ) : "Panduan belum tersedia"}</td>
                  <td>{documentStatusLabels[item.state]}<ul>{activeFiles.map(file => <li key={file.version}>
                    {file.fileName} · {(file.byteSize / 1024 / 1024).toFixed(2)} MiB · {file.scanStatus} · {file.verificationStatus}
                  </li>)}</ul></td>
                  <td>{documentNextStepLabels[item.state]}
                    {validated?.uploadEnabled && <form onSubmit={async event => {
                      event.preventDefault();
                      const form = event.currentTarget;
                      const data = new FormData(form);
                      const files = data.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
                      const replaceId = String(data.get("replace") || "");
                      if (!files.length) { setUploadMessage("Pilih fail dahulu."); return; }
                      const policy = policyByCategory.get(item.category);
                      const replaced = activeFiles.find(f => f.id === replaceId);
                      const combined = totalBytes - (replaced?.byteSize || 0) + files.reduce((sum, f) => sum + f.size, 0);
                      if (replaceId && files.length !== 1) { setUploadMessage("Pilih satu fail sahaja untuk menggantikan fail sedia ada."); return; }
                      if (!policy || files.some(file => !policy.mimeTypes.includes(file.type)) || combined > policy.defaultMaxMiB * 1024 * 1024) {
                        setUploadMessage("Jenis fail tidak dibenarkan atau jumlah saiz fail melebihi had kategori."); return;
                      }
                      setUploading(true); setUploadMessage("Sedang memuat naik fail…");
                      let completed = 0;
                      try {
                        for (const file of files) {
                          const options = replaceId ? `replace=${encodeURIComponent(replaceId)}` : "append=true";
                          await api(`/application-drafts/${draftId}/documents/${item.category}?${options}`, "POST", file);
                          completed++;
                        }
                        form.reset();
                        setUploadMessage(`${completed} fail diterima dalam kuarantin. Menunggu imbasan keselamatan dan pengesahan pegawai.`);
                      } catch (error) { setUploadMessage(`${completed} fail diterima. ${error instanceof Error ? error.message : "Muat naik gagal."} Semak senarai sebelum mencuba semula.`); }
                      finally { await query.refetch(); setUploading(false); }
                    }}>
                      <label>Tindakan<select name="replace" disabled={uploading}>
                        <option value="">Tambah dokumen</option>
                        {activeFiles.filter(f => f.id).map(file => <option key={file.id} value={file.id}>Ganti {file.fileName}</option>)}
                      </select></label>
                      <label>Fail untuk {item.label}<input type="file" name="file" required multiple
                        accept={policyByCategory.get(item.category)?.mimeTypes.join(",")} disabled={uploading} /></label>
                      <button type="submit" className="button secondary small" disabled={uploading}>
                        {uploading ? "Sedang memuat naik…" : "Muat naik dokumen"}
                      </button>
                    </form>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filteredRows.length === 0 && <p>Tiada kategori dokumen bagi penapis yang dipilih.</p>}
      </div>}
      <p><small>Had saiz tertakluk kepada tetapan pentadbir. Rekod fail bukan bukti penerimaan atau pengesahan. Penghantaran rasmi belum tersedia. Versi baharu memerlukan imbasan dan pengesahan pegawai semula.</small></p>
      <button className="button secondary small" type="button"
        onClick={() => void query.refetch()} disabled={query.isFetching}>
        {query.isFetching ? "Menyemak…" : "Semak semula senarai dokumen"}
      </button>
    </section>
  );
}
