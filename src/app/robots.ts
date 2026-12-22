import { MetadataRoute } from 'next';
import { getSiteOrigin } from '@/lib/site-origin';

const WAYONES_ORIGIN = getSiteOrigin();

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/admin/', '/adminnarayan', '/api/admin/', '/support-admin/'],
    },
    sitemap: `${WAYONES_ORIGIN}/sitemap.xml`,
    host: WAYONES_ORIGIN,
  };
}
