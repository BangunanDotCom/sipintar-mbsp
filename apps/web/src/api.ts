export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
let csrf = "";
let sessionRequests: Promise<void> = Promise.resolve();

export function api(path: string, method = "GET", body?: unknown) {
  const refreshesSession = method === "GET" && path === "/auth/me";
  if (method === "GET" && !refreshesSession) return request(path, method, body);

  // A session refresh rotates the server's CSRF token. Finish it before
  // sending the next mutation, and let in-flight mutations finish first.
  const result = sessionRequests.then(async () => {
    const data = await request(path, method, body);
    if (refreshesSession || (method === "POST" && path === "/auth/login")) {
      csrf = data.csrf;
    } else if (method === "POST" && path === "/auth/logout") {
      csrf = "";
    }
    return data;
  });
  sessionRequests = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function request(path: string, method: string, body?: unknown) {
  const file = typeof File !== "undefined" && body instanceof File ? body : null;
  const r = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: {
      ...(file ? { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name), "X-File-Type": file.type }
        : body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(method !== "GET" ? { "X-CSRF-Token": csrf } : {}),
    },
    ...(body !== undefined ? { body: file ?? JSON.stringify(body) } : {}),
  });
  const data = await r.json();
  if (!r.ok)
    throw new ApiError(
      data.message || "Perkhidmatan tidak tersedia.",
      r.status,
    );
  return data;
}
export const malaysiaTime = (date: string) =>
  new Intl.DateTimeFormat("ms-MY", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kuala_Lumpur",
  }).format(new Date(date));
