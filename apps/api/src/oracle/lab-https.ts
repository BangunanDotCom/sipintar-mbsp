export function oracleLabHttpsEnabled(env = process.env) {
  if (
    env.NODE_ENV !== "test" ||
    env.STAYLINK_ORACLE_LAB_HTTP !== "true" ||
    env.STAYLINK_ORACLE_LAB_HTTPS !== "true" ||
    env.STAYLINK_DEMO_HOST === "true"
  )
    return false;

  try {
    const origin = new URL(env.APP_ORIGIN ?? "");
    return (
      origin.protocol === "https:" &&
      (origin.hostname === "localhost" || origin.hostname === "127.0.0.1") &&
      origin.origin === env.APP_ORIGIN
    );
  } catch {
    return false;
  }
}
