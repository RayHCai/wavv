import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://wavv.app';

    return {
        rules: [
            {
                userAgent: '*',
                allow: '/',
                disallow: [
                    '/api/',
                    '/home/',
                    '/workspaces/',
                    '/onboarding/',
                    '/auth/',
                ],
            },
        ],
        sitemap: `${siteUrl}/sitemap.xml`,
    };
}
