import { PrismaClient, CrawlTier, RenderMode } from '@prisma/client';

const prisma = new PrismaClient();

const CRAWL_SOURCES = [
    {
        name: 'Michigan Business Taxes',
        domain: 'www.michigan.gov',
        seedUrls: [
            // 'https://www.michigan.gov/taxes/business-taxes',
            // 'https://www.michigan.gov/taxes/business-taxes/cit',
            // 'https://www.michigan.gov/taxes/business-taxes/rdcredit',
            'https://www.michigan.gov/taxes/business-taxes/rdcredit/base',
        ],
        deniedPathPatterns: ['/login', '/search', '/calendar'],
        crawlTier: CrawlTier.WEEKLY,
        rateLimitRps: 1.0,
        crawlDelaySeconds: 2,
        maxNewPagesPerCycle: 1,
        defaultRenderMode: RenderMode.HTTP,
        userAgentPool: [],
        feedUrls: [],
        sitemapUrl: null,
        sitemapNotAvailable: true,
    },
] as const satisfies ReadonlyArray<{
    name: string;
    domain: string;
    seedUrls: string[];
    deniedPathPatterns: string[];
    crawlTier: CrawlTier;
    rateLimitRps: number;
    crawlDelaySeconds: number;
    maxNewPagesPerCycle: number;
    defaultRenderMode: RenderMode;
    userAgentPool: string[];
    feedUrls: string[];
    sitemapUrl: string | null;
    sitemapNotAvailable?: boolean;
}>;

async function main() {
    console.log('Seeding CrawlSource entries...');

    for (const source of CRAWL_SOURCES) {
        const result = await prisma.crawlSource.upsert({
            where: { domain: source.domain },
            update: source,
            create: source,
        });
        console.log(`  Upserted: ${result.name} (${result.domain})`);
    }

    console.log(`Done. ${CRAWL_SOURCES.length} source(s) seeded.`);
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());
