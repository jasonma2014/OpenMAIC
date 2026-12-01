/**
 * Why a classroom could not be loaded.
 *
 * Both cases used to render "this course does not exist". They are not the same
 * fact: with server-backed persistence the server positively said the course is
 * gone (or never existed), while a browser-only build only ever knows that the
 * course is not on THIS device. Local courses open where they were created, so
 * claiming deletion would be a false statement about the user's data.
 */
export type ClassroomMiss = 'not-found' | 'local-only';

/** The copy this miss deserves. */
export function classroomMiss(serverBacked: boolean): ClassroomMiss {
  return serverBacked ? 'not-found' : 'local-only';
}

/**
 * Ownership and publication live in the server sidecar, so a browser-only build
 * has nothing to ask. Asking would 404 and be read as "no owner".
 */
export function asksOwnershipSidecar(serverBacked: boolean): boolean {
  return serverBacked;
}
