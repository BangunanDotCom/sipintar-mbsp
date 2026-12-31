import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, malaysiaTime } from "./api";
import { roles } from "../../../packages/shared/src/index";

type Officer = { id: string; name: string; roles: Array<{ roleId: string; districtId: string | null }> };
type Appointment = { id: string; userId: string; roleId: keyof typeof roles; districtId: string | null;
  startsAt: string; endsAt: string | null; status: string; reference: string; user: { name: string } };
const fields = [
  ["areas", "Kawasan & penugasan"], ["settings", "Tetapan Sistem"],
  ["audit", "Sejarah / audit"], ["users", "Pengguna & pelantikan"],
] as const;

export default function SystemSettings({ actions }: { actions: string[] }) {
  const qc = useQueryClient();
  const canManage = actions.includes("roles.delegate");
  const canViewSettings = actions.includes("view.manage");
  const officers = useQuery<Officer[]>({ queryKey: ["system", "officers"],
    queryFn: () => api("/system/officers"), enabled: canManage || canViewSettings });
  const acting = useQuery<Appointment[]>({ queryKey: ["system", "acting"], queryFn: () => api("/system/acting") });
  const visibility = useQuery<Record<string, Record<string, boolean>>>({
    queryKey: ["system", "visibility"], queryFn: () => api("/system/visibility"), enabled: canViewSettings,
  });
  const [userId, setUserId] = React.useState("");
  const [roleId, setRoleId] = React.useState("PPSK");
  const [districtId, setDistrictId] = React.useState("SPT");
  const [from, setFrom] = React.useState("");
  const [until, setUntil] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [error, setError] = React.useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["system"] });
  const report = async (request: () => Promise<unknown>) => {
    setError(""); setMessage("");
    try { await request(); await refresh(); setMessage("Perubahan disimpan dan direkodkan."); }
    catch (e: any) { setError(e.message || "Permintaan gagal."); }
  };
  return <>
    <section className="panel">
      <h2>Tetapan Sistem · Pemangkuan sementara</h2>
      <p>Pelantikan sedia ada kekal. Kuasa pemangku mengikut jawatan dan daerah yang diluluskan,
        hanya sepanjang tarikh yang ditetapkan. Pengarah hakiki mendaftarkan dan menamatkan pemangkuan.</p>
      <p>Akaun pegawai dan pelantikan hakiki perlu diwujudkan serta disahkan oleh ICT sebelum nama boleh dipilih.</p>
      {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
      {acting.isError && <p role="alert">{(acting.error as Error).message}</p>}
      <div className="table-scroll"><table><thead><tr><th>Nama</th><th>Memangku</th><th>Tempoh</th><th>Status</th><th>Tindakan</th></tr></thead>
        <tbody>{(acting.data || []).map(a => <tr key={a.id}>
          <td>{a.user.name}</td><td>{roles[a.roleId] || a.roleId} · {a.districtId || "Semua daerah"}</td>
          <td>{malaysiaTime(a.startsAt)} — {a.endsAt ? malaysiaTime(a.endsAt) : "—"}<br />{a.reference}</td>
          <td>{a.status === "ACTIVE" && new Date(a.startsAt) <= new Date() && a.endsAt && new Date(a.endsAt) > new Date() ? "Aktif" : a.status === "REVOKED" ? "Ditamatkan" : "Belum bermula / tamat"}</td>
          <td>{canManage && a.status === "ACTIVE" && <button className="text-button danger" onClick={() => {
            const why = window.prompt("Sebab tamatkan pemangkuan (minimum 10 aksara)")?.trim();
            if (!why || why.length < 10) { setError("Sebab sekurang-kurangnya 10 aksara diperlukan."); return; }
            void report(() => api(`/system/acting/${a.id}/end`, "POST", { reason: why }));
          }}>Tamatkan</button>}</td>
        </tr>)}</tbody></table></div>
      {!acting.isPending && !acting.data?.length && <p>Tiada pemangkuan direkodkan.</p>}
    </section>
    {canManage && <section className="panel">
      <h3>Daftar pemangkuan</h3>
      <form className="data-form" onSubmit={e => {
        e.preventDefault();
        void report(() => api("/system/acting", "POST", {
          userId, roleId, ...(roleId === "PENGARAH_OPERASI" ? {} : { districtId }), from, until, reason,
        }));
      }}>
        <label>Pegawai yang memangku<select required value={userId} onChange={e => setUserId(e.target.value)}>
          <option value="">Pilih akaun pegawai</option>
          {(officers.data || []).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select></label>
        <label>Jawatan dipangku<select value={roleId} onChange={e => setRoleId(e.target.value)}>
          {["PIC_KAWASAN", "PPSK", "ARKITEK_KAWASAN", "PENGARAH_OPERASI"].map(id =>
            <option key={id} value={id}>{roles[id as keyof typeof roles]}</option>)}</select></label>
        {roleId !== "PENGARAH_OPERASI" && <label>Daerah<select value={districtId} onChange={e => setDistrictId(e.target.value)}>
          {["SPU", "SPT", "SPS"].map(d => <option key={d}>{d}</option>)}</select></label>}
        <label>Tarikh mula<input type="date" required value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label>Tarikh akhir (termasuk hari tersebut)<input type="date" required value={until} onChange={e => setUntil(e.target.value)} /></label>
        <label>Sebab / rujukan pelantikan<textarea required minLength={10} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></label>
        <button className="button" type="submit">Simpan pemangkuan</button>
      </form>
    </section>}
    {canViewSettings && <section className="panel">
      <h2>Tetapan Paparan mengikut pegawai</h2>
      <p>Tunjuk atau sembunyikan menu pegawai. Tetapan ini tidak menambah kuasa atau membuka data daerah lain;
        setiap tindakan kekal diperiksa oleh pelayan. Paparan Pengarah kekal penuh.</p>
      <label>Pilih pegawai<select value={userId} onChange={e => setUserId(e.target.value)}>
        <option value="">Pilih akaun pegawai</option>
        {(officers.data || []).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select></label>
      {userId && fields.map(([key, label]) => <label key={key} className="role-select">
        <input type="checkbox" checked={visibility.data?.[userId]?.[key] !== false}
          onChange={e => { const why = window.prompt(`Sebab perubahan paparan ${label} (minimum 10 aksara)`)?.trim();
            if (!why || why.length < 10) { setError("Sebab sekurang-kurangnya 10 aksara diperlukan."); return; }
            void report(() => api(`/system/visibility/${userId}`, "POST", { field: key, visible: e.target.checked, reason: why }));
          }} />{label}</label>)}
    </section>}
  </>;
}
