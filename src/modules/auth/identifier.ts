import { normalizeUsername } from '../../common/validators/username.validator';

/** Bentuk kanonik email: trim + lowercase (CHECK `CHK_users_email_lowercase`). */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export type LoginLookup = { email: string } | { username: string };

/** Login D-25: `identifier` berisi `@` → dicari sebagai email, selain itu → username. */
export function resolveIdentifier(identifier: string): LoginLookup {
  return identifier.includes('@')
    ? { email: normalizeEmail(identifier) }
    : { username: normalizeUsername(identifier) };
}
