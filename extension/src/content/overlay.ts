// The cover is a ::after pseudo-element (see content.css) driven by a class + data attribute.
// No nodes are inserted, so it survives X's DOM recycling and works on shadow-DOM hosts (Reddit).

export type Cover = { kind: 'none' } | { kind: 'pending' } | { kind: 'hidden'; reason: string };

export function paint(el: Element, cover: Cover): void {
  el.classList.toggle('fb-hidden', cover.kind === 'hidden');
  el.classList.toggle('fb-pending', cover.kind === 'pending');
  if (cover.kind === 'none') el.removeAttribute('data-fb-label');
  else if (cover.kind === 'pending') el.setAttribute('data-fb-label', 'Checking on this device…');
  // Decided on this device (keyword match or Gemini Nano); the post never left the browser.
  // The coral "Show anyway" pill is drawn by content.css (::before).
  else el.setAttribute('data-fb-label', `Hidden on this device\n${cover.reason}`);
}

/** "Show anyway": a click on a covered post reveals it instead of opening it. */
export function onReveal(reveal: (el: Element) => void): void {
  document.addEventListener(
    'click',
    (e) => {
      const el = (e.target as Element | null)?.closest?.('.fb-hidden');
      if (!el) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      reveal(el);
    },
    true,
  );
}
