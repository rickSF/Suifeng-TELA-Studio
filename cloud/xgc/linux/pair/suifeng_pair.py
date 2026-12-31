"""Jupyter Server 2 extension. Opt-in only. Never reads Jupyter configuration files."""
import html
import inspect

from pair_core import (CODE_PATH, WEB_PATH, Refused, active_instance,
                       desktop_request, host, require, web_request)
from pair_ipc import issue


def _jupyter_server_extension_points():
    return [{"module": "suifeng_pair"}]


def check_server(app):
    require(app.base_url == "/" and app.port == 8888 and
            getattr(app, "disable_check_xsrf", True) is False and
            getattr(app, "allow_origin", None) == "" and
            not getattr(app, "allow_origin_pat", None) and
            app.identity_provider.auth_enabled is True and
            not app.web_app.settings.get("debug") and
            not app.web_app.settings.get("disable_check_xsrf") and
            not app.web_app.settings.get("allow_origin") and
            not app.web_app.settings.get("allow_origin_pat"), 503)


def check_identity(handler, app, iid):
    check_server(app)
    require(handler.current_user is not None and handler.current_user is not False)
    require(handler.request.host in (host(iid, 8888), host(iid, 8888) + ":443"))
    require(handler.identity_provider is app.identity_provider)
    for name in ("Host", "Authorization", "Origin", "Cookie", "Referer", "Content-Type"):
        require(len(handler.request.headers.get_list(name)) <= 1)


def page(iid, form=None, code=None):
    require((form is None) != (code is None), 500)
    base = ('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
            '<meta name="referrer" content="no-referrer"><title>随风 TELA Studio 登录</title>'
            '<h1>登录此实例的随风 TELA Studio</h1>')
    if form is not None:
        return (base + '<p>网页码仅供本人使用，90 秒内有效。重新领取会使上一个网页码失效。</p>'
                + '<form method="post" action="' + WEB_PATH + '">' + form +
                '<button type="submit">领取一次性网页码</button></form></html>')
    return (base + '<p>在下方打开的 Studio 密码框中输入此码，只能使用一次。请勿保存密码或分享此页。</p>'
            + '<p><code>' + html.escape(code) + '</code></p><p><a target="_blank" '
            + 'rel="noreferrer noopener" href="https://' + host(iid, 80)
            + '/">打开本实例 Studio</a></p><p>90 秒内有效，用后请关闭本页。</p></html>')


def _load_jupyter_server_extension(server_app):
    from tornado import web
    from jupyter_server.base.handlers import APIHandler, JupyterHandler
    from jupyter_server import __version__
    require(__version__.split(".")[0] == "2", 503)
    iid = active_instance()
    check_server(server_app)

    class Secure:
        def set_default_headers(self):
            super().set_default_headers()
            self.secure_headers()

        def secure_headers(self):
            for name in ("Access-Control-Allow-Origin", "Access-Control-Allow-Credentials"):
                self.clear_header(name)
            self.set_header("Cache-Control", "private, no-store")
            self.set_header("Pragma", "no-cache")
            self.set_header("Referrer-Policy", "no-referrer")
            self.set_header("X-Content-Type-Options", "nosniff")
            self.set_header("X-Frame-Options", "DENY")
            self.set_header("Content-Security-Policy",
                            "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")

        def write_error(self, status_code, **kwargs):
            self.secure_headers()
            self.finish({"error": "PAIR_UNAVAILABLE"})

        async def guard(self):
            check_identity(self, server_app, iid)
            # Respect the server authorizer too. No kernel is created or consulted.
            result = self.authorizer.is_authorized(self, self.current_user, "execute", "kernels")
            if inspect.isawaitable(result):
                result = await result
            require(result is True)
            self.secure_headers()

        def fail(self, exc):
            self.send_error(exc.status if isinstance(exc, Refused) else 503)

    class Desktop(Secure, APIHandler):
        @web.authenticated
        async def post(self):
            try:
                await self.guard()
                req = self.request
                headers = req.headers
                verified = self.identity_provider.is_token_authenticated(self)
                desktop_request(iid, req.uri, headers.get("Content-Type", ""),
                                headers.get("Authorization", ""), headers.get("Origin", ""),
                                headers.get("Cookie", ""), headers.get("Referer", ""),
                                verified, req.body)
                self.finish(await issue(iid, "desktop"))
            except Exception as exc:
                self.fail(exc)

    class Browser(Secure, JupyterHandler):
        @web.authenticated
        async def get(self):
            try:
                await self.guard()
                req = self.request
                web_request(iid, req.uri, "GET", "", req.headers.get("Authorization", ""), False)
                self.set_header("Content-Type", "text/html; charset=utf-8")
                self.finish(page(iid, form=self.xsrf_form_html()))
            except Exception as exc:
                self.fail(exc)

        @web.authenticated
        async def post(self):
            try:
                await self.guard()
                req = self.request
                require(req.headers.get("Content-Type") == "application/x-www-form-urlencoded"
                        and len(req.body) <= 1024 and set(req.body_arguments) == {"_xsrf"}
                        and len(req.body_arguments["_xsrf"]) == 1, 400)
                # Use Tornado's explicit cookie verification even if token auth would bypass it.
                try:
                    web.RequestHandler.check_xsrf_cookie(self)
                except web.HTTPError:
                    raise Refused() from None
                web_request(iid, req.uri, "POST", req.headers.get("Origin", ""),
                            req.headers.get("Authorization", ""), True)
                result = await issue(iid, "web")
                self.set_header("Content-Type", "text/html; charset=utf-8")
                self.finish(page(iid, code=result["code"]))
            except Exception as exc:
                self.fail(exc)

    from portal_frame import build_handler
    portal = build_handler(Secure,JupyterHandler,server_app,iid)
    server_app.web_app.add_handlers(r".*$", [(CODE_PATH, Desktop), (WEB_PATH, Browser), portal])
