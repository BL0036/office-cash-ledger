// A tiny registry of "this screen has typed-but-not-saved text". The update-ready
// bar (and anything else that could reload the page) asks it before acting, so a
// half-typed entry is never thrown away by a reload.

const dirty = new Set<string>();

export function setUnsaved(key: string, isDirty: boolean): void {
  if (isDirty) dirty.add(key);
  else dirty.delete(key);
}

export function hasUnsavedWork(): boolean {
  return dirty.size > 0;
}

export function clearUnsavedForTesting(): void {
  dirty.clear();
}
