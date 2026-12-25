"""Run the installed Radicale WSGI application on a kernel-assigned loopback port.
The parent writes one random per-workspace login on a private stdin pipe.
Only calendar collections persist; the disposable bcrypt file is outside them.
"""
import json
import logging
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from wsgiref.simple_server import WSGIRequestHandler, make_server

import bcrypt
import radicale
from radicale import config


class PrivateLog(WSGIRequestHandler):
    timeout = 5

    def log_message(self, *_):
        # Neither collection names nor the HTTP Authorization header are logged.
        pass


def run(root):
    logging.disable(logging.CRITICAL)
    root.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="lx-dav-auth-") as scratch:
        passwd = Path(scratch) / "accounts"
        passwd.touch(mode=0o600)
        settings = config.load([])
        settings.update({
            "auth": {"type": "htpasswd", "htpasswd_filename": str(passwd),
                     "htpasswd_encryption": "bcrypt", "htpasswd_cache": "False",
                     "cache_logins": "True"},
            "rights": {"type": "owner_only"},
            "web": {"type": "none"},
            "storage": {"type": "multifilesystem", "filesystem_folder": str(root)},
        }, "LiveX loopback calendar")
        app = radicale.Application(settings)
        with make_server("127.0.0.1", 0, app, handler_class=PrivateLog) as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": .12}, daemon=True)
            thread.start()
            print(json.dumps({"port": server.server_port}), flush=True)
            try:
                users = {}
                for line in sys.stdin:
                    record = json.loads(line)
                    name, secret = record["account"], record["password"]
                    if not re.fullmatch("[0-9a-f-]{36}", name) or not re.fullmatch("[a-f0-9]{64}", secret):
                        raise ValueError("Invalid internal calendar registration")
                    if name not in users:
                        users[name] = bcrypt.hashpw(secret.encode("ascii"), bcrypt.gensalt(10)).decode("ascii")
                        temp = passwd.with_suffix(".new")
                        temp.write_text("".join(k+":"+v+"\n" for k, v in users.items()), encoding="ascii")
                        os.replace(temp, passwd)
                    print(json.dumps({"account": name}), flush=True)
            finally:
                server.shutdown()
                thread.join(3)


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve())
