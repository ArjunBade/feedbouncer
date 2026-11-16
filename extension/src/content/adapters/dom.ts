// Selectors arrive from Remote Config, so a bad one must fail soft (find nothing), not throw.
export function all<T extends Element = Element>(root: ParentNode, selector: string | undefined): T[] {
  if (!selector) return [];
  try {
    return [...root.querySelectorAll<T>(selector)];
  } catch {
    return [];
  }
}

export const text = (el: Element | undefined | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
