/** Format an uptime in whole seconds as `<1m`, `Mm`, `Hh Mm`, or `Dd Hh Mm`. */
export function formatUptime(uptimeSeconds: number): string {
  const totalMinutes = Math.floor(Math.max(0, uptimeSeconds) / 60);
  if (totalMinutes < 1) return '<1m';
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
