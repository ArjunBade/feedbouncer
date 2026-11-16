import type { Adapter, SiteSelectors } from '../../shared/types';
import { all, text } from './dom';

export const create = (sel: SiteSelectors): Adapter => ({
  findPosts: (root) => all(root, sel.post),
  extract(el) {
    // The permalink is the status link wrapping the timestamp; quoted posts' links come later.
    const links = all<HTMLAnchorElement>(el, sel.idLink);
    const link = links.find((a) => a.querySelector('time')) ?? links[0];
    const id = link?.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1];
    if (!id) return null;
    const body = all(el, sel.text).map(text).join('\n');
    const alt = all<HTMLImageElement>(el, sel.image)
      .map((img) => img.alt)
      .filter((a) => a && a !== 'Image')
      .join(' ');
    const linkTitle = text(all(el, sel.card)[0]);
    if (!body && !alt && !linkTitle) return null; // nothing to classify
    return { id, site: 'x', author: text(all(el, sel.author)[0]), text: body, linkTitle: linkTitle || undefined, alt: alt || undefined };
  },
});
