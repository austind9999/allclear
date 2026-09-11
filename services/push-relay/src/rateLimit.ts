/**
 * Tiny in-memory token bucket, one bucket per key. Used three times:
 *
 * - POST /notify, 60 per minute per presented secret, so a misconfigured Zabbix
 *   action (or a leaked secret) cannot turn the relay into a push firehose;
 * - POST /notify, 20 per minute per source address, charged before the secret
 *   is compared and refunded when it matches, so an attacker cannot hammer the
 *   comparison while a correctly configured Zabbix server is never slowed down;
 * - POST /devices, 10 per minute per source address.
 */
interface Bucket {
  tokens: number;
  updatedAt: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Seconds until at least one token is available again (0 when allowed). */
  retryAfterSeconds: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly refillPerMs: number;

  /**
   * @param capacity   maximum burst (and steady-state per-window count)
   * @param windowMs   time in which `capacity` tokens are refilled
   */
  constructor(
    private readonly capacity = 60,
    windowMs = 60_000,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.refillPerMs = capacity / windowMs;
  }

  take(key: string): RateLimitDecision {
    const t = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, updatedAt: t };
      this.buckets.set(key, bucket);
    } else {
      const refilled = bucket.tokens + (t - bucket.updatedAt) * this.refillPerMs;
      bucket.tokens = Math.min(this.capacity, refilled);
      bucket.updatedAt = t;
    }

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const deficit = 1 - bucket.tokens;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(deficit / this.refillPerMs / 1000)),
    };
  }

  /**
   * Hand a token back. Used where a token is taken before the request is known
   * to be legitimate: the caller charges first (so unauthenticated traffic is
   * capped) and refunds once the credential turns out to be valid.
   */
  refund(key: string): void {
    const bucket = this.buckets.get(key);
    if (!bucket) return;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + 1);
  }

  /** Drop buckets that have been full for a while (called opportunistically). */
  sweep(): void {
    const t = this.now();
    for (const [key, bucket] of this.buckets) {
      const refilled = bucket.tokens + (t - bucket.updatedAt) * this.refillPerMs;
      if (refilled >= this.capacity) this.buckets.delete(key);
    }
  }
}
