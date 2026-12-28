import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { getProxiedURL, needsProxy } from '@/app/opds/utils/opdsReq';
import { isTauriAppPlatform } from '@/services/environment';
import { parseFeed } from './feedParser';
import { discoverFeedUrls } from './feedDiscovery';
import type { ParsedFeed } from '@/types/rss';

// The place of an open book can wait for this answer.
const TIMEOUT_MS = 30_000;

export async function fetchFeedText(url: string): Promise<string> {
  const doFetch = isTauriAppPlatform() ? tauriFetch : window.fetch;
  const target = !isTauriAppPlatform() && needsProxy(url) ? getProxiedURL(url) : url;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    // A same-origin feed is fetched directly; keep it out of the service worker cache.
    const res = await doFetch(target, {
      method: 'GET',
      signal: ctrl.signal,
      cache: target === url ? 'no-store' : 'default',
    });
    if (!res.ok) throw new Error(`Failed to fetch feed: ${res.status} ${res.statusText}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

const looksLikeHtml = (body: string): boolean => {
  const t = body.replace(/^﻿/, '').trimStart().toLowerCase();
  return t.startsWith('<!doctype html') || t.startsWith('<html');
};

export async function fetchAndParseFeed(url: string): Promise<ParsedFeed> {
  const body = await fetchFeedText(url);
  try {
    return parseFeed(body, url);
  } catch (err) {
    if (looksLikeHtml(body)) {
      const [discovered] = discoverFeedUrls(body, url);
      if (discovered) return parseFeed(await fetchFeedText(discovered), discovered);
    }
    throw err;
  }
}
