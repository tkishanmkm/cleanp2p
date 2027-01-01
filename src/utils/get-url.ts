import { getSiteOrigin } from '@/lib/site-origin';

/**
 * Auth provider URLs must use the configured canonical production origin.
 * In local development, preserve the browser's localhost/preview origin.
 * Never reflect an arbitrary production Host header into OAuth redirects.
 */
export const getURL = () => {
  if (typeof window !== 'undefined' && window.location?.origin) {
    const current = new URL(window.location.origin);
    const isLocal = current.hostname === 'localhost' ||
      current.hostname === '127.0.0.1' || current.hostname === '[::1]';
    const isPreview = current.hostname.endsWith('.onrender.com') ||
      current.hostname.endsWith('.vercel.app');
    if (process.env.NODE_ENV !== 'production' && (isLocal || isPreview)) {
      return current.origin;
    }
  }

  return getSiteOrigin();
};
