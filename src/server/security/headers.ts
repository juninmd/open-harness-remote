/**
 * Response headers for the manager-served SPA and API.
 *
 * The built client has no inline scripts (the theme bootstrap lives in
 * /theme-init.js), so `script-src 'self'` works. Styles stay permissive for
 * xterm, Sonido and inline progress widths; images allow inline raster data
 * URLs and remote https screenshots; framing stays same-origin except for the
 * isolated preview subdomains configured by the deployment.
 */
export function contentSecurityPolicy(previewDomain = ""): string {
  const frameSources = ["'self'"];
  if (previewDomain) frameSources.push(`https://*.${previewDomain}`);
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' ws: wss:",
    `frame-src ${frameSources.join(" ")}`,
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
  ].join("; ");
}

export const CONTENT_SECURITY_POLICY = contentSecurityPolicy();

// Microphone stays available to our own origin because the composer supports voice dictation.
export const PERMISSIONS_POLICY = "camera=(), microphone=(self), geolocation=(), payment=(), usb=()";

/** Adds the production hardening headers without overriding a policy already set by an upstream route. */
export function withSecurityHeaders(response: Response, previewDomain = ""): Response {
  const headers = new Headers(response.headers);
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", contentSecurityPolicy(previewDomain));
  if (!headers.has("Permissions-Policy")) headers.set("Permissions-Policy", PERMISSIONS_POLICY);
  if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
