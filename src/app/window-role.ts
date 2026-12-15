/**
 * Which window form this renderer instance is.
 *
 * The windows are separate `BrowserWindow`s but they share one origin and one
 * localStorage profile. That is why the first real-machine run failed in a way no
 * unit test could catch: the mini window booted, re-read the *persisted* window state
 * (`capsuleShown`) and painted the wrong form.
 *
 * The fix is to stop letting shared state decide what a window *is*. The shell
 * loads each window with a role in the URL hash (`#main` / `#mini`); the role decides
 * what that window renders, and the shared state only decides what the windows *do*.
 * In the browser preview there is no hash, so the preview keeps the single-page
 * simulation it has always had.
 */
export type WindowRole = 'main' | 'mini' | 'preview';

export function readWindowRole(hash: string = typeof window === 'undefined' ? '' : window.location.hash): WindowRole {
  const value = hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (value === 'main' || value === 'mini') return value;
  return 'preview';
}

/** True when this window renders exactly one form and owns the whole viewport. */
export const isDedicatedWindow = (role: WindowRole): boolean => role === 'mini';
