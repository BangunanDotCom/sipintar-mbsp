/** Calendar days in Malaysia; the stored end is exclusive. */
export function appointmentWindow(from: string, until: string) {
  const valid = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
  };
  if (!valid(from) || !valid(until) || from > until)
    throw new Error("Julat tarikh pemangkuan tidak sah.");
  const startsAt = new Date(`${from}T00:00:00+08:00`);
  const endsAt = new Date(new Date(`${until}T00:00:00+08:00`).getTime() + 86_400_000);
  return { startsAt, endsAt };
}

export function mayManageActing(assignments: Array<{roleId: string; reference: string; status: string; startsAt: Date; endsAt: Date | null}>, now = new Date()) {
  return assignments.some(a => a.roleId === "PENGARAH_OPERASI" &&
    a.status === "ACTIVE" && a.startsAt <= now && (!a.endsAt || a.endsAt > now) &&
    !a.reference.startsWith("PEMANGKUAN:"));
}
