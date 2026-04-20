import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';

// 1. Define your public routes here
const isPublicRoute = createRouteMatcher([
    '/',
    '/sign-in(.*)',
    '/invite/accept(.*)',
    '/contact',
    '/privacy',
    '/terms',
    '/admin(.*)', // Admin dashboard has its own password-based auth
    '/api/webhooks(.*)',
    '/api/v1(.*)', // Allow backend API routes to be proxied without Clerk auth
]);

export default clerkMiddleware(async (auth, request) => {
    // 2. If it's NOT a public route, protect it
    if (!isPublicRoute(request)) {
        await auth.protect();
    }
});

export const config = {
    matcher: [
        '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
        '/(api|trpc)(.*)',
    ],
};
