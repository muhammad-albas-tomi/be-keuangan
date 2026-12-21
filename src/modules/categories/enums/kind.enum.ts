/** `CategoryKind` kontrak §2.2 (F06-2). */
export enum CategoryKind {
  FLEXIBLE = 'flexible',
  FIXED = 'fixed',
}

/** Filter `status` di `GET /categories` (§2.3 #11): berdasarkan `archivedAt`. */
export enum CategoryStatusFilter {
  ACTIVE = 'active',
  ARCHIVED = 'archived',
  ALL = 'all',
}
