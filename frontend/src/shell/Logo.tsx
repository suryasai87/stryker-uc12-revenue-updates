/** App mark: Databricks lava revenue bars under a teal trend line. */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="hsl(var(--db-lava) / 0.12)" />
      <path d="M8 24v-7M13.3 24V12M18.6 24v-5M24 24V10" stroke="hsl(var(--db-lava))" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M7 13.5l6-4.5 5.5 4.5L25 7.5" fill="none" stroke="hsl(var(--db-teal))" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
