import json
import re
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def inspect_pdf():
    details = subprocess.check_output(["pdfinfo", "input.pdf"], text=True, timeout=4)
    text = subprocess.check_output(["pdftotext", "input.pdf", "-"], text=True, timeout=4)
    pages = re.search(r"^Pages:\s*(\d+)$", details, re.MULTILINE)
    dispatch = re.search(r"\bDISP-[A-Z]{3}-WT-[0-9A-F]{8}\b", text)
    if not pages or not dispatch:
        raise ValueError("Packing slip is missing the required fields.")
    return {"dispatchId": dispatch.group(0), "pages": int(pages.group(1))}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"ready": True})
        elif self.path == "/inspect":
            try:
                self.reply(200, inspect_pdf())
            except (ValueError, subprocess.SubprocessError) as error:
                self.reply(422, {"error": str(error)})
        else:
            self.reply(404, {"error": "Route not found."})

    def reply(self, status, data):
        payload = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
