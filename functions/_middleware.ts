// Canonicalizes www -> apex and /index.html -> /, returns 404 on unknown paths,
// and keeps preview hosts out of search indexes.
const STATIC_PREFIXES = ['/assets/', '/data/'];
const ROOT_STATIC_FILES = new Set([
  '/robots.txt',
  '/sitemap.xml',
  '/notices.txt',
  '/og.png',
  '/favicon.svg',
  '/favicon.ico',
  '/favicon-48.png',
  '/apple-touch-icon.png',
]);

function withSecurityHeaders(res: Response, noindex: boolean): Response {
  const out = new Response(res.body, res);
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('X-Frame-Options', 'DENY');
  out.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  out.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  out.headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (noindex) out.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return out;
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return context.next();
  }
  const url = new URL(request.url);
  const isPreview = url.hostname.endsWith('.pages.dev');
  const cleanPath = url.pathname === '/index.html' ? '/' : url.pathname;
  if (url.hostname === 'www.roughlyhere.com') {
    return withSecurityHeaders(Response.redirect(`https://roughlyhere.com${cleanPath}${url.search}`, 301), false);
  }
  if (url.pathname === '/index.html') {
    return withSecurityHeaders(Response.redirect(`${url.origin}/${url.search}`, 301), isPreview);
  }

  const isRoot = url.pathname === '/';
  const isStatic =
    ROOT_STATIC_FILES.has(url.pathname) || STATIC_PREFIXES.some((p) => url.pathname.startsWith(p));
  if (!isRoot && !isStatic) {
    return withSecurityHeaders(
      new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      }),
      true,
    );
  }

  const res = await context.next();
  return isPreview ? withSecurityHeaders(res, true) : res;
}
