import type { Adapter, SiteSelectors } from '../../shared/types';
import { all, text } from './dom';

export const create = (sel: SiteSelectors): Adapter => ({
  findPosts: (root) => all(root, sel.post),
  extract(el) {
    const href = all<HTMLAnchorElement>(el, sel.link)[0]?.getAttribute('href') ?? '';
    const id = href.match(/[?&]v=([\w-]+)/)?.[1] ?? href.match(/\/shorts\/([\w-]+)/)?.[1];
    const titleEl = all(el, sel.title)[0];
    const title = text(titleEl) || titleEl?.getAttribute('title') || '';
    if (!id || !title) return null; // tile not rendered yet; the watcher retries on the next mutation
    return { id, site: 'youtube', author: text(all(el, sel.author)[0]), text: title };
  },
});
