import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Check, FileText } from "lucide-react";
import { api } from "./api";
import { Notice, Loading } from "./main";

// F-18: form and resource helpers shared by the dashboard panels.
export type Field = {
  name: string;
  label: string;
  type?: string;
  options?: { value: string; label: string }[];
  required?: boolean;
  value?: string;
};
// F-11: on a training host these modules work inside each draft or case panel,

export function Form({
  fields,
  onSubmit,
  label = "Simpan",
  children,
}: {
  fields: Field[];
  onSubmit: (b: any) => Promise<any>;
  label?: string;
  children?: React.ReactNode;
}) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { isSubmitting },
  } = useForm<any>();
  const [message, setMessage] = React.useState(""),
    [error, setError] = React.useState("");
  return (
    <form
      className="data-form"
      onSubmit={handleSubmit(async (b) => {
        setMessage("");
        setError("");
        try {
          await onSubmit(b);
          setMessage("Maklumat berjaya disimpan.");
          reset();
        } catch (e: any) {
          setError(e.message);
        }
      })}
    >
      {fields.map((f) => (
        <label key={f.name}>
          {f.label}
          {f.type === "textarea" ? (
            <textarea
              {...register(f.name)}
              defaultValue={f.value}
              required={f.required !== false}
              rows={4}
            />
          ) : f.options ? (
            <select
              {...register(f.name)}
              required={f.required !== false}
              defaultValue={f.value || ""}
            >
              {f.required === false && (
                <option value="">Tiada / semua daerah</option>
              )}
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              {...register(f.name)}
              defaultValue={f.value}
              type={f.type || "text"}
              required={f.required !== false}
              maxLength={f.type === "password" ? 128 : 500}
            />
          )}
        </label>
      ))}
      {children}
      {error && <Notice error>{error}</Notice>}
      {message && <Notice>{message}</Notice>}
      <button className="button" disabled={isSubmitting}>
        {isSubmitting ? "Memproses…" : label}
        <Check size={16} />
      </button>
    </form>
  );
}
export function Empty({ text = "Tiada rekod untuk dipaparkan." }: { text?: string }) {
  return (
    <div className="empty-state compact">
      <FileText size={31} />
      <h3>{text}</h3>
      <p>Maklumat baharu akan dipaparkan apabila tersedia.</p>
    </div>
  );
}

export function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
}
export function useResource(path: string) {
  return useQuery({ queryKey: [path], queryFn: () => api(path) });
}
export function ResourceState({
  query,
  children,
}: {
  query: any;
  children: (data: any) => React.ReactNode;
}) {
  if (query.isPending) return <Loading />;
  if (query.isError) return <Notice error>{query.error.message}</Notice>;
  return <>{children(query.data)}</>;
}
