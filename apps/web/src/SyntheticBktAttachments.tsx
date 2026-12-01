import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "./api";
import { syntheticErrorMessage } from "./synthetic-portal-ui";

type BktAttachment = {
  id: string;
  slot: number;
  version: number;
  fileName: string;
  status: string;
  downloadable: boolean;
  replaced: boolean;
};
type BktList = {
  items: BktAttachment[];
  canUpload: boolean;
  bindings: { paperVersion: number; attachmentId: string }[];
};

function encodePdf(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("Fail PDF tidak dapat dibaca."));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string" || !result.includes(",")) {
        reject(Error("Fail PDF tidak dapat dibaca."));
        return;
      }
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

export function SyntheticBktAttachments({
  path,
  identity,
  role,
}: {
  path: string;
  identity: string;
  role: string;
}) {
  const endpoint = path + "/bkt-attachments";
  const [slot, setSlot] = useState(1);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const query = useQuery<BktList>({
    queryKey: ["synthetic-bkt-attachments", identity, role, path],
    queryFn: () => api(endpoint),
    retry: false,
    refetchOnWindowFocus: true,
  });
  if (query.error instanceof ApiError && query.error.status === 404)
    return null;
  const rows = query.data?.items ?? [];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("pdf");
    if (
      !(file instanceof File) ||
      file.size === 0 ||
      file.size > 2 * 1024 * 1024
    ) {
      setMessage("Pilih satu PDF yang tidak melebihi 2 MiB.");
      return;
    }
    setPending(true);
    try {
      const expectedId =
        rows.find((row) => row.slot === slot && !row.replaced)?.id ?? null;
      await api(endpoint, "POST", {
        slot,
        expectedId,
        fileName: file.name,
        content: await encodePdf(file),
      });
      form.reset();
      setMessage("Lampiran masuk kuarantin dan menunggu imbasan.");
    } catch (error) {
      setMessage(syntheticErrorMessage(error));
    } finally {
      await query.refetch();
      setPending(false);
    }
  }
  return (
    <section aria-label="Lampiran BKT latihan">
      <h4>Lampiran BKT latihan</h4>
      {query.isPending && <p role="status">Memuatkan lampiran…</p>}
      {query.isError && (
        <p role="alert">{syntheticErrorMessage(query.error)}</p>
      )}
      {query.data && rows.length === 0 && <p>Tiada lampiran.</p>}
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            Slot {row.slot} · v{row.version} · {row.fileName} ·{" "}
            {row.replaced ? "Diganti" : row.status}
            {query.data?.bindings
              .filter(({ attachmentId }) => attachmentId === row.id)
              .map(({ paperVersion }) => (
                <span key={paperVersion}> · Snapshot KP v{paperVersion}</span>
              ))}
            {row.downloadable && (
              <>
                {" "}
                · <a href={"/api" + endpoint + "/" + row.id}>Muat turun PDF</a>
              </>
            )}
          </li>
        ))}
      </ul>
      {query.data?.canUpload && (
        <form onSubmit={submit}>
          <label>
            Slot lampiran
            <select
              value={slot}
              onChange={(event) => setSlot(Number(event.target.value))}
            >
              {[1, 2, 3, 4, 5].map((number) => (
                <option key={number}>{number}</option>
              ))}
            </select>
          </label>
          <label>
            Lampiran PDF latihan{" "}
            <input
              required
              name="pdf"
              type="file"
              accept="application/pdf,.pdf"
            />
          </label>
          <button className="button secondary small" disabled={pending}>
            Simpan versi lampiran
          </button>
        </form>
      )}
      {query.data && (
        <button
          className="button secondary small"
          onClick={() => void query.refetch()}
        >
          Semak status imbasan
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
