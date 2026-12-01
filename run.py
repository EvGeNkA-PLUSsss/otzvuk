#!/usr/bin/env python3
"""Локальный запуск «ОТЗВУКА».

Приложение — статический сайт, но браузеру нужен http://localhost ради доступа
к микрофону (getUserMedia не работает на file://). Скрипт поднимает локальный
сервер и открывает страницу в браузере по умолчанию.
"""

from __future__ import annotations

import argparse
import http.server
import os
import socket
import sys
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DEFAULT_PORT = 5199

# Windows-консоль по умолчанию не в UTF-8 — иначе русский текст в подсказках
# превращается в кракозябры.
if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass


class Handler(http.server.SimpleHTTPRequestHandler):
    # Явная карта MIME: на Windows реестр иногда отдаёт .js как text/plain,
    # и браузер отказывается загружать ES-модули и AudioWorklet.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".ico": "image/x-icon",
        ".woff2": "font/woff2",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        # Локальная разработка: всегда отдаём свежие файлы.
        self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def log_message(self, fmt, *args):  # тише в консоли
        if not args:
            return
        line = str(args[0])
        if " 404 " in line or " 500 " in line:
            sys.stderr.write("  ! %s\n" % line)


def free_port(start: int, attempts: int = 40) -> int:
    for port in range(start, start + attempts):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    raise SystemExit("Не удалось найти свободный порт в диапазоне %d–%d" % (start, start + attempts))


def main() -> int:
    parser = argparse.ArgumentParser(description="Запуск локального приложения «ОТЗВУК»")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="порт (по умолчанию %d)" % DEFAULT_PORT)
    parser.add_argument("--no-browser", action="store_true", help="не открывать браузер автоматически")
    args = parser.parse_args()

    if not (ROOT / "index.html").is_file():
        print("Не найден index.html рядом с run.py", file=sys.stderr)
        return 1

    port = free_port(args.port)
    url = "http://127.0.0.1:%d/" % port
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)

    print()
    print("  ОТЗВУК — акустический анализатор клавиатуры")
    print("  ------------------------------------------")
    print("  Адрес:  %s" % url)
    print("  Стоп:   Ctrl+C")
    print()

    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n  Остановлено.")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
