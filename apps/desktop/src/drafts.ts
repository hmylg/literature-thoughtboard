// Live draft ownership is explicit. Navigation and native close must flush every
// owner before unmount; conflicts return false and keep the editor on screen.
export type Draft = {
  flush: () => Promise<boolean>;
  patch?: (fields: Record<string, unknown>) => void;
};
export const drafts = new Map<string, Draft>();
export async function flushDrafts() {
  const results = await Promise.all([...drafts.values()].map((d) => d.flush()));
  return results.every(Boolean);
}
