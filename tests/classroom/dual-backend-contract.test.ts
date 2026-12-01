import { describe, expect, it } from 'vitest';

import { asksOwnershipSidecar, classroomMiss } from '@/lib/classroom/miss-reason';
import { fetchStageMeta } from '@/lib/classroom/stage-meta-client';
import arSA from '@/lib/i18n/locales/ar-SA.json';
import deDE from '@/lib/i18n/locales/de-DE.json';
import enUS from '@/lib/i18n/locales/en-US.json';
import esMX from '@/lib/i18n/locales/es-MX.json';
import frFR from '@/lib/i18n/locales/fr-FR.json';
import jaJP from '@/lib/i18n/locales/ja-JP.json';
import koKR from '@/lib/i18n/locales/ko-KR.json';
import ptBR from '@/lib/i18n/locales/pt-BR.json';
import ruRU from '@/lib/i18n/locales/ru-RU.json';
import viVN from '@/lib/i18n/locales/vi-VN.json';
import zhCN from '@/lib/i18n/locales/zh-CN.json';
import zhTW from '@/lib/i18n/locales/zh-TW.json';

/**
 * Dual-backend contract: which facts exist where.
 *
 * The document store is deliberately tenant-agnostic and identical on both
 * backends. Ownership, publication, tombstones and generation completion live
 * in the server-only `stage_meta` sidecar, and asset lifecycle differs too. So
 * the two backends are NOT interchangeable — this file pins down exactly where
 * they diverge, so a change that pretends otherwise fails here first.
 */
const BACKENDS = [
  { name: 'server-backed', serverBacked: true },
  { name: 'browser-only', serverBacked: false },
] as const;

describe('classroom facts per persistence backend', () => {
  it('only a server-backed build can positively say the course is gone', () => {
    for (const backend of BACKENDS) {
      expect(classroomMiss(backend.serverBacked), backend.name).toBe(
        backend.serverBacked ? 'not-found' : 'local-only',
      );
    }
  });

  it('asks the ownership/publication sidecar only where it exists', () => {
    for (const backend of BACKENDS) {
      expect(asksOwnershipSidecar(backend.serverBacked), backend.name).toBe(
        backend.serverBacked,
      );
    }
  });
});

describe('the two misses never share copy', () => {
  const locales = {
    'ar-SA': arSA,
    'de-DE': deDE,
    'en-US': enUS,
    'es-MX': esMX,
    'fr-FR': frFR,
    'ja-JP': jaJP,
    'ko-KR': koKR,
    'pt-BR': ptBR,
    'ru-RU': ruRU,
    'vi-VN': viVN,
    'zh-CN': zhCN,
    'zh-TW': zhTW,
  };

  it.each(Object.entries(locales))('%s explains the local-only miss separately', (name, bundle) => {
    const classroom = (bundle as { classroom: Record<string, string> }).classroom;
    for (const key of ['localOnly', 'localOnlyDesc', 'notFound', 'notFoundDesc']) {
      expect(classroom[key], `${name}.${key}`).toBeTruthy();
    }
    // The local-only copy must not claim the course was deleted: that is the
    // whole reason this second state exists.
    expect(classroom.localOnly, name).not.toBe(classroom.notFound);
    expect(classroom.localOnlyDesc, name).not.toBe(classroom.notFoundDesc);
  });
});

describe('a bare 404 is not evidence that the course is gone', () => {
  const respond = (body: string) => new Response(body, { status: 404 });

  it('reads the route\u0027s positive absence as absent', async () => {
    const result = await fetchStageMeta('stage-1', async () => respond('{"error":"not_found"}'));
    expect(result.outcome).toBe('absent');
  });

  it('reads an unconfigured persistence route as no answer', async () => {
    const result = await fetchStageMeta('stage-1', async () => respond('Not found'));
    expect(result.outcome).toBe('unavailable');
  });
});
