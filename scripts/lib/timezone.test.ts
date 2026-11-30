/** Reader time zones: Indonesian zones by name, everything else as a UTC offset. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { formatDate, formatDateTime, formatTime } from '../../src/lib/format.ts';
import { DEFAULT_TIME_ZONE, utcOffsetLabel, zoneLabel } from '../../src/lib/timezone.ts';

describe('reader time zones', () => {
  test('the static HTML is rendered in Indonesia time', () => {
    assert.equal(DEFAULT_TIME_ZONE, 'Asia/Jakarta');
  });

  test('offset labels: whole, half-hour, negative, zero, and DST by date', () => {
    const iso = '2026-11-06T03:20:00Z';
    assert.equal(utcOffsetLabel(iso, 'Asia/Jakarta'), 'UTC+7');
    assert.equal(utcOffsetLabel(iso, 'Asia/Kolkata'), 'UTC+5:30');
    assert.equal(utcOffsetLabel(iso, 'Europe/London'), 'UTC');
    assert.equal(utcOffsetLabel(iso, 'America/New_York'), 'UTC-5');
    assert.equal(utcOffsetLabel('2026-07-01T12:00:00Z', 'America/New_York'), 'UTC-4');
  });

  test('Indonesian zones keep their local names', () => {
    const iso = '2026-11-06T03:20:00Z';
    assert.equal(zoneLabel(iso, 'Asia/Jakarta'), 'WIB');
    assert.equal(zoneLabel(iso, 'Asia/Pontianak'), 'WIB');
    assert.equal(zoneLabel(iso, 'Asia/Makassar'), 'WITA');
    assert.equal(zoneLabel(iso, 'Asia/Jayapura'), 'WIT');
    assert.equal(zoneLabel(iso, 'Asia/Bangkok'), 'UTC+7');
  });

  test('formatters default to WIB and show other zones as UTC offsets', () => {
    const iso = '2026-11-05T20:30:00Z';
    assert.equal(formatTime(iso), '03:30 WIB');
    assert.equal(formatDate(iso), 'Nov 6, 2026');
    assert.equal(formatDateTime(iso), 'Nov 6, 2026 · 03:30 WIB');
    assert.equal(formatTime(iso, 'Asia/Makassar'), '04:30 WITA');
    assert.equal(formatTime(iso, 'Asia/Tokyo'), '05:30 UTC+9');
    assert.equal(formatDateTime(iso, 'America/New_York'), 'Nov 5, 2026 · 15:30 UTC-5');
  });
});
