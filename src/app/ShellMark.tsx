/**
 * The product mark, drawn from the same 48-grid geometry as the splash ring: an outer
 * boundary, a centre (you), and three satellites (the employees on the platform).
 *
 * It is deliberately the same drawing at two sizes — the splash is the mark at 48px, the
 * title bar is the mark at 18px — so the boot animation's last frame is already the app.
 */
export function ShellMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth={2.6}
      strokeLinecap="round"
    >
      <circle cx="24" cy="24" r="17" />
      <circle cx="24" cy="24" r="3.4" fill="currentColor" stroke="none" />
      <circle cx="41" cy="24" r="2" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="39.2" r="2" fill="currentColor" stroke="none" />
      <circle cx="15.5" cy="8.8" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}
