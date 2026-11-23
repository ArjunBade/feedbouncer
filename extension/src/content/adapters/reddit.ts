import type { Adapter, SiteSelectors } from '../../shared/types';
import { all, text } from './dom';

export const create = (sel: SiteSelectors): Adapter => ({
  findPosts: (root) => all(root, sel.post),
  extract(el) {
    const id = el.id || el.getAttribute('permalink');
    const title = el.getAttribute(sel.titleAttr) ?? '';
    if (!id || !title) return null;
    const body = text(all(el, sel.body)[0]);
    const subreddit = el.getAttribute(sel.subredditAttr)?.replace(/^r\//i, '').toLowerCase() || undefined;
    return { id, site: 'reddit', author: el.getAttribute(sel.authorAttr) ?? '', text: body ? `${title}\n${body}` : title, subreddit };
  },
});
