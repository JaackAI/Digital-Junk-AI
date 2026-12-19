/**
 * Formatting helpers shared by cards and charts.
 */

import type { ApiTimestamp } from '@/services/api/types';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(bytes: number, fractionDigits = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }

  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    BYTE_UNITS.length - 1
  );
  const value = bytes / Math.pow(1024, exponent);
  const digits = exponent === 0 ? 0 : fractionDigits;

  return `${value.toFixed(digits)} ${BYTE_UNITS[exponent]}`;
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return '0';
  }

  return new Intl.NumberFormat('en-US').format(Math.round(value));
}

export function formatPercentage(value: number, fractionDigits = 0): string {
  return `${value.toFixed(fractionDigits)}%`;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }

  const diffSeconds = Math.round((date.getTime() - Date.now()) / 1000);
  const absolute = Math.abs(diffSeconds);

  if (absolute < 60) {
    return 'just now';
  }

  if (absolute < 3600) {
    const minutes = Math.round(absolute / 60);
    return `${minutes}m ago`;
  }

  if (absolute < 86400) {
    const hours = Math.round(absolute / 3600);
    return `${hours}h ago`;
  }

  const days = Math.round(absolute / 86400);
  return `${days}d ago`;
}

/**
 * Render an `ApiTimestamp` relative to now using its best-effort ISO form.
 * A missing timestamp stays visibly absent rather than being invented.
 */
export function formatApiTimestamp(
  timestamp: ApiTimestamp | null,
  fallback = '—'
): string {
  if (!timestamp) {
    return fallback;
  }

  return formatRelativeTime(timestamp.iso);
}
