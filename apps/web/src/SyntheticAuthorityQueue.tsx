import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { SyntheticFinancialAdjustments } from "./SyntheticFinancialAdjustments";
import { CompletionRecordOverlay } from "./SyntheticCompletionTools";
import { syntheticErrorMessage } from "./synthetic-portal-ui";

type Queue = {
  district: string;
  role: string;
  items: { id: string; kind: "EXCEPTIONAL_REOPEN" | "WAIVER" }[];
};

/**
 * K21/K22: cases awaiting a synthetic authority officer (Director of the
 * Building Department for exceptional reopening; authorised financial officer
 * for waivers). Roles are synthetic, pending formal MBSP delegation.
 */
export function SyntheticAuthorityQueue({ identity, role }: { identity: string; role: "PENGARAH_BANGUNAN" | "PEGAWAI_KEWANGAN_KANAN" }) {
  const query = useQuery<Queue>({
    queryKey: ["synthetic-authority-queue", identity, role],
    queryFn: () => api("/synthetic-portal/completion/authority/queue"),
    retry: false,
  });
  return (
    <section className="panel synthetic-panel">
      <h3>Tugasan pegawai berkuasa latihan</h3>
      <p>
        Peranan latihan sahaja. Kuasa sebenar memerlukan delegasi rasmi MBSP. Setiap keputusan memerlukan
        semakan oleh pegawai lain dahulu, dan anda tidak boleh memutuskan permohonan anda sendiri.
      </p>
      {query.isLoading && <p role="status">Memuatkan tugasan…</p>}
      {query.isError && <p role="alert">{syntheticErrorMessage(query.error)}</p>}
      {query.data && <p>Daerah {query.data.district} · {query.data.items.length} tugasan menunggu keputusan</p>}
      {query.data?.items.length === 0 && <p>Tiada tugasan menunggu keputusan.</p>}
      {query.data?.items.map(({ id, kind }) => (
        <article key={id + kind} className="company-record" aria-label={`Tugasan ${kind} ${id}`}>
          <h4>
            {kind === "EXCEPTIONAL_REOPEN" ? "Buka semula luar biasa" : "Pengecualian kewangan"} · <code>{id}</code>
          </h4>
          {kind === "EXCEPTIONAL_REOPEN" ? (
            <CompletionRecordOverlay path={`/synthetic-portal/completion/${id}`} identity={identity} role={role} letters={[]} />
          ) : (
            <SyntheticFinancialAdjustments
              path={`/synthetic-portal/reviews/${id}/financial-adjustments`}
              identity={identity + role}
              role={role}
            />
          )}
        </article>
      ))}
    </section>
  );
}
