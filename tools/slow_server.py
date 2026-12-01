# -*- coding: utf-8 -*-
"""
测试用静态服务器：
  /__slow    挂起 180 秒，用来让浏览器的 load 事件不结束（headless 才能等我们的异步任务跑完）
  /__report  打印页面回传的进度并返回 204
其余请求按静态文件返回。
"""
import http.server
import socketserver
import sys
import time
import urllib.parse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8124
ROOT = __file__.rsplit("\\tools\\", 1)[0]


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s\n" % (fmt % args))
        sys.stderr.flush()

    def do_GET(self):
        if self.path.startswith("/__slow"):
            time.sleep(22)
            self.send_response(204)
            self.end_headers()
            return
        if self.path.startswith("/__report"):
            q = urllib.parse.urlparse(self.path).query
            d = urllib.parse.parse_qs(q).get("d", [""])[0]
            print("REPORT " + d, flush=True)
            self.send_response(204)
            self.end_headers()
            return
        super().do_GET()


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


with Server(("127.0.0.1", PORT), Handler) as httpd:
    print("serving %s on %d" % (ROOT, PORT), flush=True)
    httpd.serve_forever()

