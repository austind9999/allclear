import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeviceStore, StoreCorruptError, hashToken, sha256 } from '../src/store.js';

const IOS_TOKEN = 'd'.repeat(64);
const ANDROID_TOKEN = 'fcm:ada-android';

const ada = {
  platform: 'ios' as const,
  deviceToken: IOS_TOKEN,
  zabbixServer: 'https://zabbix.example.com',
  username: 'ada.dawson',
  userid: '11',
  sessionid: 'session-secret-value',
};

describe('DeviceStore (in memory)', () => {
  it('upserts, reads back and removes by token', async () => {
    const store = DeviceStore.inMemory(() => new Date('2026-09-05T08:00:00Z'));
    const record = await store.upsert(ada);
    expect(store.size).toBe(1);
    expect(store.get(IOS_TOKEN)).toEqual(record);
    expect(record).toEqual({
      platform: 'ios',
      deviceToken: IOS_TOKEN,
      zabbixServer: 'https://zabbix.example.com',
      username: 'ada.dawson',
      userid: '11',
      sessionHash: sha256('session-secret-value'),
      registeredAt: '2026-09-05T08:00:00.000Z',
      lastSeenAt: '2026-09-05T08:00:00.000Z',
    });
    expect(await store.remove(IOS_TOKEN)).toBe(true);
    expect(await store.remove(IOS_TOKEN)).toBe(false);
    expect(store.size).toBe(0);
  });

  it('keeps registeredAt across re-registration and replaces the rest', async () => {
    let now = new Date('2026-09-05T08:00:00Z');
    const store = DeviceStore.inMemory(() => now);
    await store.upsert(ada);
    now = new Date('2026-09-06T08:00:00Z');
    await store.upsert({
      ...ada,
      username: 'ben.ortiz',
      userid: '12',
      sessionid: 'another-session',
    });
    expect(store.size).toBe(1);
    expect(store.get(IOS_TOKEN)).toMatchObject({
      username: 'ben.ortiz',
      sessionHash: sha256('another-session'),
      registeredAt: '2026-09-05T08:00:00.000Z',
      lastSeenAt: '2026-09-06T08:00:00.000Z',
    });
  });

  it('removes by token hash', async () => {
    const store = DeviceStore.inMemory();
    await store.upsert(ada);
    expect(await store.removeByHash(hashToken(IOS_TOKEN))).toBe(true);
    expect(store.size).toBe(0);
  });

  describe('findByRecipient', () => {
    it('matches the username exactly and optionally the server origin', async () => {
      const store = DeviceStore.inMemory();
      await store.upsert(ada);
      await store.upsert({
        ...ada,
        deviceToken: ANDROID_TOKEN,
        platform: 'android',
        zabbixServer: 'https://monitor.example.net/zabbix',
      });
      await store.upsert({ ...ada, deviceToken: 'e'.repeat(64), username: 'Ada.Dawson' });

      expect(
        store
          .findByRecipient('ada.dawson')
          .map((d) => d.deviceToken)
          .sort(),
      ).toEqual([IOS_TOKEN, ANDROID_TOKEN].sort());
      expect(
        store
          .findByRecipient('ada.dawson', 'https://monitor.example.net')
          .map((d) => d.deviceToken),
      ).toEqual([ANDROID_TOKEN]);
      expect(
        store
          .findByRecipient('ada.dawson', 'https://zabbix.example.com/other-path')
          .map((d) => d.deviceToken),
      ).toEqual([IOS_TOKEN]);
      expect(store.findByRecipient('chidi.okoro')).toEqual([]);
    });
  });
});

describe('DeviceStore (on disk)', () => {
  let dir: string;
  let path: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'allclear-store-'));
    path = join(dir, 'nested', 'devices.json');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('starts empty when the file does not exist and creates parent folders on write', async () => {
    const store = await DeviceStore.open(path);
    expect(store.size).toBe(0);
    await store.upsert(ada);
    await store.flush();

    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw) as { version: number; devices: Record<string, unknown> };
    expect(parsed.version).toBe(1);
    expect(Object.keys(parsed.devices)).toEqual([hashToken(IOS_TOKEN)]);
    // No temp file left behind after the atomic rename.
    expect(await readdir(join(dir, 'nested'))).toEqual(['devices.json']);
  });

  it('never writes the session id to disk', async () => {
    const store = await DeviceStore.open(path);
    await store.upsert(ada);
    await store.flush();
    const raw = await readFile(path, 'utf8');
    expect(raw).not.toContain('session-secret-value');
    expect(raw).toContain(sha256('session-secret-value'));
  });

  it('reloads what it wrote', async () => {
    const store = await DeviceStore.open(path);
    await store.upsert(ada);
    await store.upsert({ ...ada, deviceToken: ANDROID_TOKEN, platform: 'android' });
    await store.remove(IOS_TOKEN);
    await store.flush();

    const reopened = await DeviceStore.open(path);
    expect(reopened.size).toBe(1);
    expect(reopened.get(ANDROID_TOKEN)).toEqual(store.get(ANDROID_TOKEN));
  });

  it('serialises concurrent writes without losing any', async () => {
    const store = await DeviceStore.open(path);
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        store.upsert({ ...ada, deviceToken: `token-${i}-${'f'.repeat(56)}` }),
      ),
    );
    await store.flush();
    const reopened = await DeviceStore.open(path);
    expect(reopened.size).toBe(12);
  });

  it('treats an empty file as an empty store', async () => {
    const flat = join(dir, 'devices.json');
    await writeFile(flat, '', 'utf8');
    const store = await DeviceStore.open(flat);
    expect(store.size).toBe(0);
  });

  it('refuses to start on a corrupt file instead of silently dropping registrations', async () => {
    const flat = join(dir, 'devices.json');
    await writeFile(flat, '{ not json', 'utf8');
    await expect(DeviceStore.open(flat)).rejects.toBeInstanceOf(StoreCorruptError);

    await writeFile(
      flat,
      JSON.stringify({ version: 1, devices: { abc: { platform: 'ios' } } }),
      'utf8',
    );
    await expect(DeviceStore.open(flat)).rejects.toThrow(/unexpected shape/);

    await writeFile(flat, JSON.stringify([]), 'utf8');
    await expect(DeviceStore.open(flat)).rejects.toThrow(/expected \{ version: 1/);
  });
});
