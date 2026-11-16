import type { Post } from '../shared/types';

export interface Job {
  key: string; // owner + post id; re-pushing the same key just updates priority
  owner: number; // which tab (port) asked
  post: Post;
  priority: number; // px distance to viewport — lowest first
}

/** Priority queue with concurrency 1: the on-device model handles one batch at a time. */
export class BatchQueue {
  private jobs = new Map<string, Job>();
  private running = false;

  constructor(
    private run: (batch: Job[]) => Promise<void>,
    private batchSize: () => number,
  ) {}

  push(job: Job): void {
    this.jobs.set(job.key, job);
    void this.pump();
  }

  dropOwner(owner: number): void {
    for (const [key, job] of this.jobs) if (job.owner === owner) this.jobs.delete(key);
  }

  clear(): void {
    this.jobs.clear();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await Promise.resolve(); // let the rest of this message's posts enqueue first
      while (this.jobs.size) {
        const batch = [...this.jobs.values()].sort((a, b) => a.priority - b.priority).slice(0, this.batchSize());
        for (const job of batch) this.jobs.delete(job.key);
        await this.run(batch).catch(() => {});
      }
    } finally {
      this.running = false;
    }
  }
}
