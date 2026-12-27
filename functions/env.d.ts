// Minimal Cloudflare Pages Functions ambient types for local typechecking.

interface PagesContext {
  request: Request;
  next(): Promise<Response>;
}
