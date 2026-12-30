import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

type Document = {
  id: string;
  draftId: string;
  category: string;
  version: number;
  fileName: string;
  scanStatus: string;
  verificationStatus: string;
  draft: { version: number; premises: { districtId: string } };
};

export function OfficerApplicationDocuments({ userId }: { userId: string }) {
  const query = useQuery<Document[]>({
    queryKey: ["officer-application-documents", userId],
    queryFn: () => api("/officer/application-documents"),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="panel">
      <h2>Pengesahan dokumen permohonan</h2>
      <p>
        Fail mesti lulus imbasan keselamatan. Keputusan pegawai hanya terpakai
        kepada versi fail ini dan bukan kelulusan permohonan.
      </p>
      <button
        className="button secondary"
        onClick={() => void query.refetch()}
        disabled={busy || query.isFetching}
      >
        Muat semula senarai
      </button>
      {query.isPending && <p role="status">Memuatkan dokumen…</p>}
      {query.isError && <p role="alert">{query.error.message}</p>}
      {message && <p role="status">{message}</p>}
      {query.isSuccess &&
        !query.isFetching &&
        query.data.map((doc) => (
          <article key={doc.id}>
            <h3>
              {doc.fileName} — versi {doc.version}
            </h3>
            <p>
              {doc.category} · {doc.draft.premises.districtId} ·{" "}
              {doc.scanStatus} · {doc.verificationStatus}
            </p>
            {doc.scanStatus === "CLEAN" && (
              <a
                href={`/api/officer/application-drafts/${doc.draftId}/documents/${doc.id}/file`}
                download
              >
                Muat turun untuk semakan
              </a>
            )}
            {doc.scanStatus === "CLEAN" &&
              doc.verificationStatus === "UNVERIFIED" && (
                <form
                  onSubmit={async (event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    setBusy(true);
                    setMessage("");
                    try {
                      await api(
                        `/officer/application-drafts/${doc.draftId}/documents/${doc.id}/verify`,
                        "POST",
                        {
                          version: doc.version,
                          draftVersion: doc.draft.version,
                          decision: data.get("decision"),
                          reason: data.get("reason"),
                        },
                      );
                      setMessage("Keputusan pegawai direkodkan dalam audit.");
                      await query.refetch();
                    } catch (error) {
                      setMessage(
                        error instanceof Error
                          ? error.message
                          : "Semakan gagal.",
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <label>
                    Keputusan
                    <select name="decision" required disabled={busy}>
                      <option value="">Pilih keputusan</option>
                      <option value="VERIFIED">Sahkan dokumen</option>
                      <option value="REJECTED">Tolak dokumen</option>
                    </select>
                  </label>
                  <label>
                    Catatan semakan
                    <textarea
                      name="reason"
                      required
                      minLength={10}
                      maxLength={1000}
                      disabled={busy}
                    />
                  </label>
                  <button className="button" type="submit" disabled={busy}>
                    Rekod keputusan
                  </button>
                </form>
              )}
          </article>
        ))}
      {query.isSuccess && query.data.length === 0 && (
        <p>Tiada dokumen dalam skop anda.</p>
      )}
      <p>
        <small>
          Memaparkan sehingga 100 rekod terawal. Gunakan muat semula selepas
          imbasan atau semakan.
        </small>
      </p>
    </section>
  );
}
