/**
 * Parse a --since value into a cutoff date.
 *
 * Accepts a relative window (`30d`, `12w`, `6m`) or an ISO date (`2026-08-01`).
 * The `m` unit counts calendar months, clamped to the last day of a shorter month.
 * Returns null when the value is not understood (a zero-length window, a window
 * too large for a Date, an impossible calendar date or a date later than `now`
 * counts), so the caller can complain rather than silently analysing everything.
 */
export function parseSince(value: string, now: Date = new Date()): Date | null {
  const relative = value.trim().match(/^(\d+)\s*([dwm])$/i);
  if (relative) {
    const n = Number(relative[1]);
    if (n === 0) return null;
    const unit = relative[2]!.toLowerCase();
    const cutoff =
      unit === 'm'
        ? monthsBefore(now, n)
        : new Date(now.getTime() - (unit === 'd' ? n : n * 7) * 86_400_000);
    // A window too large for a Date gives an Invalid Date, which callers would accept.
    return Number.isNaN(cutoff.getTime()) ? null : cutoff;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const [year, month, day] = value.trim().split('-').map(Number) as [number, number, number];
    const d = new Date(year, month - 1, day);
    // Engines roll an impossible date (2026-02-31) forward, so check it came back unchanged.
    const unchanged = d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
    // A date after today is most likely a typo, and would only print "No activity since …".
    // Today's date is local midnight, which is never later than now, so it stays valid.
    return unchanged && d.getTime() <= now.getTime() ? d : null;
  }
  return null;
}

/**
 * The same local day and time `months` calendar months before `now`. A day the
 * target month lacks (31 March minus one month) clamps to that month's last day
 * instead of rolling forward into the next month.
 */
function monthsBefore(now: Date, months: number): Date {
  const cutoff = new Date(now);
  cutoff.setDate(1);
  cutoff.setMonth(cutoff.getMonth() - months);
  const lastDay = new Date(cutoff.getFullYear(), cutoff.getMonth() + 1, 0).getDate();
  cutoff.setDate(Math.min(now.getDate(), lastDay));
  return cutoff;
}
