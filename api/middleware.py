"""
FileShare Middleware & Security Headers
Primary Responsibility: Request path rewriting for hosting environments and HTTP security headers.
"""

import os
from urllib.parse import urlparse
from api.config import CORS_ORIGINS, CSP_CONNECT_ORIGINS, IS_VERCEL, is_vercel


def _build_connect_src() -> str:
    sources = ["'self'", "wss:", "ws:", "https://vitals.vercel-insights.com"]
    extra = list(CSP_CONNECT_ORIGINS)
    if isinstance(CORS_ORIGINS, list):
        extra.extend(CORS_ORIGINS)
    for env_key in ("SIGNALING_URL", "VITE_SIGNALING_URL", "VITE_API_URL"):
        val = os.environ.get(env_key, "").strip()
        if val:
            extra.append(val)
    for item in extra:
        parsed = urlparse(item)
        if parsed.scheme in ("http", "https", "ws", "wss") and parsed.netloc:
            origin = f"{parsed.scheme}://{parsed.netloc}"
            if origin not in sources:
                sources.append(origin)
    return " ".join(sources)


class WerkzeugWebSocketCleanupMiddleware:
    """Prevent Werkzeug 3.x from writing HTTP 500 down closed SocketIO WebSockets."""

    def __init__(self, wsgi_app):
        self.wsgi_app = wsgi_app

    def __call__(self, environ, start_response):
        started = False

        def _tracked_start_response(status, headers, exc_info=None):
            nonlocal started
            started = True
            return start_response(status, headers, exc_info)

        result = self.wsgi_app(environ, _tracked_start_response)
        if not started and "werkzeug.socket" in environ and environ.get("HTTP_UPGRADE", "").lower() == "websocket":
            raise ConnectionResetError("WebSocket session ended cleanly")
        return result


class VercelPathMiddleware:
    """WSGI middleware to resolve original request paths rewritten by Vercel."""

    def __init__(self, wsgi_app):
        self.wsgi_app = wsgi_app

    def __call__(self, environ, start_response):
        matched = environ.get("HTTP_X_MATCHED_PATH") or environ.get("HTTP_X_VERCEL_PATH")
        if matched and environ.get("PATH_INFO") in (
            "/api/index.py",
            "/api/index",
            "/index.py",
            "/api",
            "/api/",
        ):
            if "?" in matched:
                matched = matched.split("?")[0]
            environ["PATH_INFO"] = matched
        return self.wsgi_app(environ, start_response)


def apply_security_headers(response):
    """Attach standard web application security headers to an outgoing response."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = (
        "camera=(self), microphone=(), geolocation=(), payment=()"
    )
    # CSP: allow the SPA to load its own scripts/styles/images, Vercel insights, and connect to the API/WS
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline' https://va.vercel-scripts.com; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data: blob:; "
        f"connect-src {_build_connect_src()}; "
        "frame-ancestors 'none'; "
        "base-uri 'none'"
    )
    # HSTS: enforce HTTPS
    from api.config import IS_PRODUCTION
    if IS_PRODUCTION:
        response.headers["Strict-Transport-Security"] = (
            "max-age=63072000; includeSubDomains; preload"
        )
    return response
