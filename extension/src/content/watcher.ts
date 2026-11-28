import type { ContentMsg, FeedConfig } from '../shared/messages';
import type { Adapter, Post, SiteSelectors, Verdict } from '../shared/types';
import { onReveal, paint } from './overlay';

/** Finds posts, asks the engine about the ones near the viewport, and paints verdicts. */
export class Watcher {
  private config: FeedConfig | null = null;
  private adapter: Adapter | null = null;
  private io: IntersectionObserver | null = null;
  private tracked = new Map<Element, Post>(); // element → post it currently shows (X recycles nodes)
  private near = new Set<Element>(); // inside the prefetch margin
  private verdicts = new Map<string, Verdict>(); // by Post.id
  private revealed = new Set<string>(); // "Show anyway" clicked
  private revealedPages = new Set<string>(); // subreddit pages revealed
  private counted = new Set<string>();
  private scanTimer: ReturnType<typeof setTimeout> | undefined;
  private scrollTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private makeAdapter: (selectors: SiteSelectors) => Adapter,
    private send: (msg: ContentMsg) => void,
    private onHide: (ruleId: string) => void,
  ) {
    new MutationObserver(() => this.scheduleScan()).observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.send({ type: 'pause' });
      else this.request(this.near);
    });
    // Scrolling changes what is closest to the viewport: re-send pending posts with fresh priorities.
    addEventListener(
      'scroll',
      () => {
        this.scrollTimer ??= setTimeout(() => {
          this.scrollTimer = undefined;
          this.request(this.near);
        }, 400);
      },
      { passive: true, capture: true },
    );
    onReveal((el) => {
      if (el === document.body) {
        this.revealedPages.add(this.blockedSubreddit() ?? '');
        this.paintPage();
        return;
      }
      const post = this.tracked.get(el);
      if (post) this.revealed.add(post.id);
      this.repaint(el);
    });
  }

  /** New rules/selectors/tuning from the engine (or null when the engine is unreachable). */
  setConfig(config: FeedConfig | null): void {
    const prev = this.config;
    this.config = config;
    const samePage =
      this.io &&
      prev?.enabled &&
      config?.enabled &&
      prev.prefetchMarginPx === config.prefetchMarginPx &&
      JSON.stringify(prev.selectors) === JSON.stringify(config.selectors);
    if (samePage) {
      // Rules/settings changed but the page setup didn't: keep covers in place while posts are
      // re-decided (repaint() leaves a stale cover until the new verdict), so nothing flashes.
      if (prev.ruleVersions !== config.ruleVersions) this.verdicts.clear();
      for (const el of this.tracked.keys()) this.repaint(el);
      this.paintPage();
      this.request(this.near); // the engine dropped its queue: re-send what is still undecided
      return;
    }
    this.verdicts.clear();
    this.io?.disconnect();
    this.io = null;
    this.near.clear();
    for (const el of this.tracked.keys()) paint(el, { kind: 'none' });
    this.tracked.clear();
    this.adapter = null;
    this.paintPage();
    if (!config?.enabled) return;
    this.adapter = this.makeAdapter(config.selectors);
    this.io = new IntersectionObserver((entries) => this.onIntersect(entries), {
      rootMargin: `${config.prefetchMarginPx}px 0px`,
    });
    this.scan();
  }

  onVerdicts(verdicts: Verdict[]): void {
    const ids = new Set<string>();
    for (const v of verdicts) {
      if (v.ruleVersions !== this.config?.ruleVersions) continue; // answer to an older rule set
      if (this.verdicts.size > 5000) this.verdicts.clear();
      this.verdicts.set(v.postId, v);
      ids.add(v.postId);
      if (v.hide && v.ruleId && v.source !== 'cache' && !this.counted.has(v.postId)) {
        this.counted.add(v.postId);
        this.onHide(v.ruleId);
      }
    }
    for (const [el, post] of this.tracked) if (ids.has(post.id)) this.repaint(el);
  }

  private scheduleScan(): void {
    this.scanTimer ??= setTimeout(() => {
      this.scanTimer = undefined;
      this.scan();
    }, 150);
  }

  private scan(): void {
    if (!this.adapter || !this.io) return;
    this.paintPage(); // SPA navigation changes the path without a reload
    for (const el of this.tracked.keys()) {
      if (!el.isConnected) this.untrack(el);
    }
    const fresh: Element[] = [];
    for (const el of this.adapter.findPosts(document)) {
      // Selectors can match nested wrappers (YouTube lockups inside grid items): cover the outer one only.
      if (this.hasTrackedAncestor(el)) continue;
      const post = this.adapter.extract(el);
      const prev = this.tracked.get(el);
      if (!post) {
        if (prev) this.untrack(el);
        continue;
      }
      if (prev?.id === post.id) continue;
      // New element, or a recycled element now showing a different post: always key by Post.id.
      this.tracked.set(el, post);
      if (!prev) this.io.observe(el);
      this.repaint(el);
      if (this.near.has(el)) fresh.push(el);
    }
    this.request(fresh);
  }

  /** Name of the blocked subreddit if the current page is /r/<name>..., else null. */
  private blockedSubreddit(): string | null {
    const name = location.pathname.match(/^\/r\/([^/]+)/i)?.[1]?.toLowerCase();
    return name && this.config?.enabled && this.config.blockedSubreddits?.includes(name) ? name : null;
  }

  private paintPage(): void {
    const name = this.blockedSubreddit();
    const cover = name && !this.revealedPages.has(name) ? { kind: 'hidden' as const, reason: `r/${name}` } : { kind: 'none' as const };
    paint(document.body, cover);
    document.body.classList.toggle('fb-page', cover.kind === 'hidden');
  }

  private hasTrackedAncestor(el: Element): boolean {
    for (let p = el.parentElement; p; p = p.parentElement) if (this.tracked.has(p)) return true;
    return false;
  }

  private untrack(el: Element): void {
    paint(el, { kind: 'none' });
    this.tracked.delete(el);
    this.near.delete(el);
    this.io?.unobserve(el);
  }

  private onIntersect(entries: IntersectionObserverEntry[]): void {
    const entered: Element[] = [];
    for (const entry of entries) {
      if (entry.isIntersecting) {
        this.near.add(entry.target);
        entered.push(entry.target);
      } else {
        this.near.delete(entry.target);
      }
    }
    this.request(entered);
  }

  /** Ask the engine about posts that have no verdict yet. Paused while the tab is hidden. */
  private request(els: Iterable<Element>): void {
    if (document.visibilityState === 'hidden') return;
    const items: { post: Post; priority: number }[] = [];
    for (const el of els) {
      const post = this.tracked.get(el);
      if (!post || this.verdicts.has(post.id)) continue;
      const r = el.getBoundingClientRect();
      // priority = px distance to the viewport (0 = on screen); the engine serves lowest first
      const priority = r.bottom < 0 ? -r.bottom : r.top > innerHeight ? r.top - innerHeight : 0;
      items.push({ post, priority });
    }
    if (items.length) this.send({ type: 'posts', items });
  }

  private repaint(el: Element): void {
    const post = this.tracked.get(el);
    const verdict = post && this.verdicts.get(post.id);
    if (post && verdict?.hide && !this.revealed.has(post.id)) {
      paint(el, { kind: 'hidden', reason: verdict.reason ?? 'Matches a rule' });
    } else if (post && !verdict && el.classList.contains('fb-hidden')) {
      // Being re-decided (rules changed, or X recycled the node): keep the cover until the verdict.
    } else if (post && !verdict && this.config?.failClosed) {
      paint(el, { kind: 'pending' }); // spoiler rules fail closed while the model decides
    } else {
      paint(el, { kind: 'none' }); // mood-only rules fail open
    }
  }
}
