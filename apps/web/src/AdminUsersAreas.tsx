import React from "react";
import { useQuery } from "@tanstack/react-query";
import { api, malaysiaTime } from "./api";
import { roles } from "../../../packages/shared/src/index";
import { Notice } from "./main";
import { Empty, Form, ResourceState, useRefresh, useResource, type Field } from "./DashboardCommon";

// F-18: user administration and area assignment panels, moved unchanged from Dashboard.tsx.
const roleOptions = Object.entries(roles)
  .filter(([id]) => !["PEMOHON", "WAKIL_SYARIKAT"].includes(id))
  .map(([value, label]) => ({ value, label }));
const districtOptions = ["SPU", "SPT", "SPS"].map((value) => ({
  value,
  label: value,
}));
const appointmentFields: Field[] = [
  { name: "roleId", label: "Peranan", options: roleOptions },
  {
    name: "departmentId",
    label: "Jabatan",
    options: [
      { value: "BANGUNAN", label: "Jabatan Bangunan" },
      { value: "PERANCANG", label: "Jabatan Perancang Bandar" },
      { value: "KEJURUTERAAN", label: "Jabatan Kejuruteraan" },
      { value: "ICT", label: "Bahagian ICT" },
    ],
  },
  {
    name: "districtId",
    label: "Skop daerah (kosong: semua)",
    options: districtOptions,
    required: false,
  },
  { name: "reference", label: "Rujukan pelantikan rasmi" },
  { name: "startsAt", label: "Tarikh kuat kuasa", type: "date" },
  {
    name: "endsAt",
    label: "Tarikh tamat (pilihan)",
    type: "date",
    required: false,
  },
];
function appointmentBody(b: any) {
  const result = { ...b };
  for (const k of ["startsAt", "endsAt"])
    if (result[k]) result[k] = new Date(result[k]).toISOString();
    else delete result[k];
  if (!result.districtId) delete result.districtId;
  return result;
}
const trainingAppointmentFields: Field[] = [
  {name:"appointmentKind",label:"Jenis pelantikan latihan",required:false,
    options:[{value:"TEMPORARY",label:"Sementara"},{value:"ACTING",label:"Pemangku"}]},
  {name:"secondDistrict",label:"Daerah tambahan pertama (latihan)",required:false,options:districtOptions},
  {name:"thirdDistrict",label:"Daerah tambahan kedua (latihan)",required:false,options:districtOptions},
];
export function UsersPanel() {
  const trainingStaff = useResource("/admin/staff-training");
  const q = useResource("/admin/users"),
    refresh = useRefresh();
  const [error, setError] = React.useState("");
  const [action, setAction] = React.useState<{
    user: any;
    kind: string;
  } | null>(null);
  return (
    <>
      <section className="panel">
        <h3>Pengguna & pelantikan</h3>
        <Notice>
          Akaun pegawai hanya melalui jemputan. Tiada kata laluan dihantar
          melalui e-mel.
        </Notice>
        {error && <Notice error>{error}</Notice>}
        <ResourceState query={q}>
          {(data) => (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Nama / E-mel</th>
                    <th>Jenis</th>
                    <th>Status</th>
                    <th>Tindakan</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((u: any) => (
                    <tr key={u.id}>
                      <td>
                        <strong>{u.name}</strong>
                        <small>{u.email}</small>
                        <details>
                          <summary>Pelantikan ({u.roles.length})</summary>
                          {u.roles.map((a: any) => (
                            <div className="appointment" key={a.id}>
                              <strong>
                                {roles[a.roleId as keyof typeof roles]}
                              </strong>
                              <small>
                                {a.status} · {a.districtId || "Semua daerah"} ·{" "}
                                {a.reference}
                                {a.appointmentKind === "ACTING" && " · Pemangku latihan"}
                                {a.appointmentKind === "TEMPORARY" && " · Sementara latihan"}
                              </small>
                              <small>
                                {malaysiaTime(a.startsAt)} —{" "}
                                {a.endsAt
                                  ? malaysiaTime(a.endsAt)
                                  : "Tiada tamat"}
                              </small>
                              {a.status === "ACTIVE" && (
                                <button
                                  className="text-button danger"
                                  onClick={() =>
                                    setAction({
                                      user: { ...u, appointmentId: a.id },
                                      kind: "revoke",
                                    })
                                  }
                                >
                                  Tamatkan pelantikan
                                </button>
                              )}
                            </div>
                          ))}
                        </details>
                      </td>
                      <td>{u.kind === "OFFICER" ? "Pegawai" : "Pemohon"}</td>
                      <td>
                        <span className="badge">{u.status}</span>
                      </td>
                      <td>
                        <div className="table-actions">
                          <button
                            onClick={() =>
                              setAction({ user: u, kind: "status" })
                            }
                          >
                            Status
                          </button>
                          {u.kind === "OFFICER" && (
                            <>
                              <button
                                onClick={() =>
                                  setAction({ user: u, kind: "role" })
                                }
                              >
                                Lantik peranan
                              </button>
                              <button
                                onClick={() =>
                                  setAction({ user: u, kind: "mfa" })
                                }
                              >
                                Pulih MFA
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ResourceState>
      </section>
      {action && (
        <section className="panel action-panel">
          <div className="panel-heading">
            <h3>
              {action.kind === "status"
                ? "Ubah status"
                : action.kind === "role"
                  ? "Pelantikan peranan"
                  : action.kind === "revoke"
                    ? "Tamatkan pelantikan"
                    : "Pemulihan MFA"}
              : {action.user.name}
            </h3>
            <button onClick={() => setAction(null)} className="text-button">
              Tutup
            </button>
          </div>
          {action.kind === "role" ? (
            <Form
              fields={trainingStaff.data?.enabled ? [...appointmentFields,...trainingAppointmentFields] : appointmentFields}
              onSubmit={async (b) => {
                const { secondDistrict, thirdDistrict, appointmentKind, ...payload }=appointmentBody(b);
                const requestedDistricts = [payload.districtId,secondDistrict,thirdDistrict].filter(Boolean);
                if (appointmentKind || secondDistrict || thirdDistrict) {
                  if (new Set(requestedDistricts).size !== requestedDistricts.length)
                    throw Error("Pilih daerah berbeza.");
                  delete payload.districtId;
                  payload.appointmentKind=appointmentKind;
                  payload.districtIds=requestedDistricts;
                }
                await api(
                  `/admin/users/${action.user.id}/roles`,
                  "POST",
                  payload,
                );
                refresh();
                setAction(null);
              }}
            />
          ) : action.kind === "revoke" ? (
            <>
              <Notice>
                Pelantikan ditamatkan dan sesi pengguna akan dibatalkan.
              </Notice>
              <button
                className="button"
                onClick={async () => {
                  try {
                    await api(
                      `/admin/appointments/${action.user.appointmentId}`,
                      "DELETE",
                    );
                    refresh();
                    setAction(null);
                  } catch (e: any) {
                    setError(e.message);
                  }
                }}
              >
                Tamatkan pelantikan
              </button>
            </>
          ) : (
            <Form
              fields={[
                ...(action.kind === "status"
                  ? [
                      {
                        name: "status",
                        label: "Status baharu",
                        options: [
                          { value: "ACTIVE", label: "Aktif" },
                          { value: "SUSPENDED", label: "Digantung" },
                        ],
                      },
                    ]
                  : []),
                {
                  name: "reason",
                  label:
                    "Sebab / rujukan pengesahan identiti (minimum 10 aksara)",
                  type: "textarea",
                },
              ]}
              onSubmit={async (b) => {
                await api(
                  `/admin/users/${action.user.id}/${action.kind === "status" ? "status" : "mfa-reset"}`,
                  action.kind === "status" ? "PATCH" : "POST",
                  b,
                );
                refresh();
                setAction(null);
              }}
            />
          )}
        </section>
      )}
      <section className="panel">
        <h3>Jemput pegawai baharu</h3>
        <Form
          fields={[
            { name: "name", label: "Nama pegawai ujian" },
            { name: "email", label: "E-mel rasmi", type: "email" },
            { name: "phone", label: "Telefon", type: "tel" },
            ...appointmentFields,
          ]}
          label="Hantar Jemputan"
          onSubmit={async (b) => {
            await api("/admin/officers", "POST", appointmentBody(b));
            refresh();
          }}
        />
      </section>
    </>
  );
}
export function Areas({ actions }: { actions: string[] }) {
  const q = useResource("/areas"),
    canAssign = actions.includes("areas.assign"),
    canWrite = actions.includes("areas.write"),
    refresh = useRefresh();
  const pics = useQuery({
    queryKey: ["pics"],
    queryFn: () => api("/areas/pics"),
    enabled: canAssign,
  });
  return (
    <>
      <section className="panel">
        <h3>Kawasan seliaan & sejarah penugasan</h3>
        <ResourceState query={q}>
          {(data) =>
            data.length ? (
              data.map((a: any) => (
                <article className="company-record" key={a.id}>
                  <h3>
                    {a.name} <span className="badge">{a.districtId}</span>
                  </h3>
                  {a.assignments.length ? (
                    a.assignments.map((s: any) => (
                      <p key={s.id}>
                        <strong>
                          {pics.data?.find((p: any) => p.id === s.userId)
                            ?.name || s.userId}
                        </strong>
                        <small>
                          {" "}
                          · {malaysiaTime(s.startsAt)} —{" "}
                          {s.endsAt ? malaysiaTime(s.endsAt) : "Aktif"}
                        </small>
                        <br />
                        {s.reason}
                      </p>
                    ))
                  ) : (
                    <Notice>
                      PERLU PENENTUAN PPSK — Tiada PIC ditugaskan.
                    </Notice>
                  )}
                </article>
              ))
            ) : (
              <Empty text="Tiada kawasan dikonfigurasi." />
            )
          }
        </ResourceState>
      </section>
      {canWrite && (
        <section className="panel">
          <h3>Tambah kawasan</h3>
          <Form
            fields={[
              { name: "name", label: "Nama kawasan" },
              { name: "districtId", label: "Daerah", options: districtOptions },
            ]}
            onSubmit={async (b) => {
              await api("/areas", "POST", b);
              refresh();
            }}
          />
        </section>
      )}
      {canAssign && (
        <section className="panel">
          <h3>Penugasan / penugasan semula PIC</h3>
          {pics.isError && <Notice error>{pics.error.message}</Notice>}
          <Form
            fields={[
              {
                name: "areaId",
                label: "Kawasan",
                options: (q.data || []).map((a: any) => ({
                  value: a.id,
                  label: `${a.name} (${a.districtId})`,
                })),
              },
              {
                name: "userId",
                label: "PIC dengan pelantikan aktif",
                options: (pics.data || []).map((p: any) => ({
                  value: p.id,
                  label: p.name,
                })),
              },
              {
                name: "reason",
                label: "Sebab penugasan (minimum 10 aksara)",
                type: "textarea",
              },
            ]}
            onSubmit={async (b) => {
              await api("/areas/assign", "POST", b);
              refresh();
            }}
          />
        </section>
      )}
    </>
  );
}
