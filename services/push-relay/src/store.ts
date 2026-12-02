/**
 * Device store: a JSON file mirrored in memory.
 *
 * Keyed by sha256(deviceToken). Records hold what the relay needs to route a
 * push and nothing more - never a session id, never a password. The session
 * id is stored only as a sha256 hash so a registration can be recognised
 * again without the relay being able to use it.
 *
 * Writes go to `<path>.tmp` and are renamed into place, so a crash mid-write
 * leaves the previous file intact. Writes are serialised through a promise
 * chain so concurrent registrations never interleave.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DevicePrefs } from './notifyFilter.js';

export type Platform = 'ios' | 'android';

export interface DeviceRecord {
  platform: Platform;
  deviceToken: string;
  /** Normalised `origin + path`, no trailing slash (see normaliseZabbixServer). */
  zabbixServer: string;
  /** Zabbix username as returned by user.checkAuthentication. */
  username: string;
  userid: string;
  /** sha256 hex of the session id used at registration; never the id itself. */
  sessionHash: string;
  /** ISO-8601 */
  registeredAt: string;
  /** ISO-8601; refreshed on every successful re-registration. */
  lastSeenAt: string;
  /**
   * The severity switches this device set in the app. Absent
   * for devices registered before preference sync existed, and for any payload
   * the relay could not parse; the notifier treats absent as "notify for
   * everything", which is what those devices already expect.
   */
  prefs?: DevicePrefs;
}

export type DeviceInput = Omit<DeviceRecord, 'registeredAt' | 'lastSeenAt' | 'sessionHash'> & {
  sessionid: string;
};

interface StoreFile {
  version: 1;
  devices: Record<string, DeviceRecord>;
}

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export const hashToken = sha256;

export class StoreCorruptError extends Error {
  constructor(path: string, detail: string) {
    super(`Device store ${path} is not readable: ${detail}. Fix or move the file and restart.`);
    this.name = 'StoreCorruptError';
  }
}

const PLATFORMS: readonly Platform[] = ['ios', 'android'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDeviceRecord(value: unknown): value is DeviceRecord {
  if (!isRecord(value)) return false;
  const stringFields = [
    'deviceToken',
    'zabbixServer',
    'username',
    'userid',
    'sessionHash',
    'registeredAt',
    'lastSeenAt',
  ];
  return (
    PLATFORMS.includes(value.platform as Platform) &&
    stringFields.every((f) => typeof value[f] === 'string')
  );
}

export class DeviceStore {
  private readonly devices = new Map<string, DeviceRecord>();
  private writeChain: Promise<void> = Promise.resolve();
  private dirty = false;

  private constructor(
    readonly path: string,
    private readonly now: () => Date,
  ) {}

  /**
   * Load the store from disk. A missing file yields an empty store; a file
   * that is present but unreadable throws StoreCorruptError so an operator
   * notices instead of silently losing every registration.
   */
  static async open(path: string, now: () => Date = () => new Date()): Promise<DeviceStore> {
    const store = new DeviceStore(path, now);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return store;
      throw new StoreCorruptError(path, (err as Error).message);
    }
    if (raw.trim() === '') return store;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new StoreCorruptError(path, `invalid JSON (${(err as Error).message})`);
    }
    if (!isRecord(parsed) || !isRecord(parsed.devices)) {
      throw new StoreCorruptError(path, 'expected { version: 1, devices: {...} }');
    }
    for (const [hash, record] of Object.entries(parsed.devices)) {
      if (!isDeviceRecord(record))
        throw new StoreCorruptError(path, `device ${hash} has an unexpected shape`);
      store.devices.set(hash, record);
    }
    return store;
  }

  /** In-memory store for tests; never touches the disk. */
  static inMemory(now: () => Date = () => new Date()): DeviceStore {
    return new DeviceStore('', now);
  }

  get size(): number {
    return this.devices.size;
  }

  all(): DeviceRecord[] {
    return [...this.devices.values()];
  }

  get(deviceToken: string): DeviceRecord | undefined {
    return this.devices.get(hashToken(deviceToken));
  }

  /**
   * Insert or refresh a device. `registeredAt` survives re-registration;
   * everything else is replaced with the freshly verified values.
   */
  async upsert(input: DeviceInput): Promise<DeviceRecord> {
    const key = hashToken(input.deviceToken);
    const nowIso = this.now().toISOString();
    const existing = this.devices.get(key);
    const record: DeviceRecord = {
      platform: input.platform,
      deviceToken: input.deviceToken,
      zabbixServer: input.zabbixServer,
      username: input.username,
      userid: input.userid,
      sessionHash: sha256(input.sessionid),
      registeredAt: existing?.registeredAt ?? nowIso,
      lastSeenAt: nowIso,
      // A re-registration that carries no preferences keeps the ones already
      // stored, so an older build signing in cannot silently unfilter a device.
      ...((input.prefs ?? existing?.prefs) ? { prefs: input.prefs ?? existing?.prefs } : {}),
    };
    this.devices.set(key, record);
    await this.persist();
    return record;
  }

  /** @returns true when a device was removed. */
  async remove(deviceToken: string): Promise<boolean> {
    return this.removeByHash(hashToken(deviceToken));
  }

  async removeByHash(hash: string): Promise<boolean> {
    const existed = this.devices.delete(hash);
    if (existed) await this.persist();
    return existed;
  }

  /**
   * Devices registered by `username`, optionally limited to one Zabbix server.
   * Username comparison is exact: it must match what Zabbix returned at
   * registration, which is what an administrator types into the user's media
   * "Send to" field.
   */
  /**
   * Devices belonging to `username`, narrowed to `scope`.
   *
   * `scope` is one origin, a list of them, or null. **Null matches the username
   * on every origin**, which is only ever right for a relay serving a single
   * Zabbix server: with more than one, the same username on two servers is two
   * different people, and a null scope would page both. Callers that cannot
   * name an origin should pass the configured allowlist rather than null.
   */
  findByRecipient(username: string, scope?: string | readonly string[] | null): DeviceRecord[] {
    const wanted =
      scope == null
        ? null
        : new Set((typeof scope === 'string' ? [scope] : scope).map((s) => new URL(s).origin));
    return this.all().filter((d) => {
      if (d.username !== username) return false;
      if (wanted === null) return true;
      return wanted.has(new URL(d.zabbixServer).origin);
    });
  }

  /** Wait for any pending write to finish (used on shutdown). */
  async flush(): Promise<void> {
    await this.writeChain;
  }

  private persist(): Promise<void> {
    if (this.path === '') return Promise.resolve();
    this.dirty = true;
    this.writeChain = this.writeChain.then(() => this.writeNow()).catch(() => this.writeNow());
    return this.writeChain;
  }

  private async writeNow(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    const file: StoreFile = { version: 1, devices: Object.fromEntries(this.devices) };
    const tmp = `${this.path}.tmp`;
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(tmp, JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, this.path);
  }
}
