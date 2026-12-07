import json
import re
import subprocess
import threading
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

MAX_OCR_BYTES = 4 * 1024 * 1024  # largest PDF the OCR route accepts
MAX_OCR_PAGES = 2                # pages read per request, so a run stays short
PAGE_PIXELS = 1600               # long side of each page image Tesseract reads
LANGUAGE = "eng"
ocr_lock = threading.Lock()      # one OCR run at a time on this small instance


def run(command, timeout):
    return subprocess.run(command, check=True, capture_output=True, text=True, timeout=timeout).stdout


def inspect_pdf(pdf):
    with TemporaryDirectory() as directory:
        path = Path(directory) / "input.pdf"
        path.write_bytes(pdf)
        details = subprocess.check_output(["pdfinfo", str(path)], text=True, timeout=4)
        text = subprocess.check_output(["pdftotext", str(path), "-"], text=True, timeout=4)
    pages = re.search(r"^Pages:\s*(\d+)$", details, re.MULTILINE)
    dispatch = re.search(r"\bDISP-[A-Z]{3}-WT-[0-9A-F]{8}\b", text)
    if not pages or not dispatch:
        raise ValueError("Packing slip is missing the required fields.")
    return {"dispatchId": dispatch.group(0), "pages": int(pages.group(1))}


def page_count(path):
    match = re.search(r"^Pages:\s*(\d+)$", run(["pdfinfo", str(path)], 10), re.MULTILINE)
    if not match:
        raise ValueError("Could not read the page count.")
    return int(match.group(1))


def text_layer_characters(path, last):
    # pdftotext reads the text a PDF stores. A scanned page stores only a picture, so this is 0.
    return len(re.sub(r"\s+", "", run(["pdftotext", "-f", "1", "-l", str(last), str(path), "-"], 20)))


def rasterize(path, folder, last):
    # Turn pages into grayscale pictures. OCR reads pixels, not the PDF's text.
    run(["pdftoppm", "-f", "1", "-l", str(last), "-gray", "-scale-to", str(PAGE_PIXELS), str(path), str(folder / "page")], 60)
    return sorted(folder.glob("page-*.pgm"))


def read_pgm(path):
    raw = path.read_bytes()
    header = re.match(rb"P5\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+(\d+)\s", raw)
    if not header:
        raise ValueError("Unexpected page image.")
    width, height, depth = (int(value) for value in header.groups())
    data = raw[header.end():]
    if depth != 255 or len(data) != width * height:
        raise ValueError("Unexpected page image size.")
    return width, height, data


def image_only_pdf(pages):
    # A PDF whose pages are pictures with no text, like the output of a scanner.
    out = bytearray(b"%PDF-1.4\n")
    offsets = []

    def add(body):
        offsets.append(len(out))
        out.extend(b"%d 0 obj\n" % len(offsets) + body + b"\nendobj\n")

    kids = b" ".join(b"%d 0 R" % (3 + 3 * index) for index in range(len(pages)))
    add(b"<< /Type /Catalog /Pages 2 0 R >>")
    add(b"<< /Type /Pages /Kids [" + kids + b"] /Count %d >>" % len(pages))
    for index, (width, height, data) in enumerate(pages):
        first = 3 + 3 * index
        wide, high = width * 72 / 150, height * 72 / 150
        add(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.2f %.2f] /Resources << /XObject << /Im0 %d 0 R >> >> /Contents %d 0 R >>" % (wide, high, first + 2, first + 1))
        content = b"q %.2f 0 0 %.2f 0 0 cm /Im0 Do Q" % (wide, high)
        add(b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream")
        packed = zlib.compress(data, 6)
        add(b"<< /Type /XObject /Subtype /Image /Width %d /Height %d /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length %d >>\nstream\n" % (width, height, len(packed)) + packed + b"\nendstream")
    table = len(out)
    out.extend(b"xref\n0 %d\n0000000000 65535 f \n" % (len(offsets) + 1))
    for offset in offsets:
        out.extend(b"%010d 00000 n \n" % offset)
    out.extend(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(offsets) + 1, table))
    return bytes(out)


def read_page(image):
    # Tesseract's TSV output lists every word with its position and a 0-100 confidence.
    rows = run(["tesseract", str(image), "stdout", "-l", LANGUAGE, "--psm", "3", "tsv"], 90).splitlines()[1:]
    lines, confidences, key, words = [], [], None, []
    for row in rows:
        cells = row.split("\t")
        if len(cells) < 12 or cells[0] != "5" or not cells[11].strip() or float(cells[10]) < 0:
            continue
        if cells[2:5] != key:
            if words:
                lines.append((key, " ".join(words)))
            key, words = cells[2:5], []
        words.append(cells[11].strip())
        confidences.append(float(cells[10]))
    if words:
        lines.append((key, " ".join(words)))
    text, previous = [], None
    for key, line in lines:
        if previous is not None and key[:2] != previous[:2]:
            text.append("")
        text.append(line)
        previous = key
    average = round(sum(confidences) / len(confidences), 1) if confidences else None
    return {"text": "\n".join(text)[:20000], "words": len(confidences), "confidence": average}


def ocr_pdf(pdf, wanted, scan):
    started = time.monotonic()
    with TemporaryDirectory() as directory:
        folder = Path(directory)
        source = folder / "input.pdf"
        source.write_bytes(pdf)
        total = page_count(source)
        last = max(1, min(wanted, total, MAX_OCR_PAGES))
        if scan:
            flat = folder / "flat"
            flat.mkdir()
            source = folder / "scan.pdf"
            source.write_bytes(image_only_pdf([read_pgm(image) for image in rasterize(folder / "input.pdf", flat, last)]))
        layer = text_layer_characters(source, last)
        pages = [{"page": number, **read_page(image)} for number, image in enumerate(rasterize(source, folder, last), start=1)]
        found = re.search(r"\bDISP-[A-Z]{3}-WT-[0-9A-F]{8}\b", "\n".join(page["text"] for page in pages))
        version = (run(["tesseract", "--version"], 5) or "tesseract").splitlines()[0].strip()
    return {
        "engine": version, "language": LANGUAGE, "totalPages": total, "processedPages": len(pages),
        "textLayerChars": layer, "flattened": scan, "seconds": round(time.monotonic() - started, 1),
        "pages": pages, "dispatchId": found.group(0) if found else None,
    }


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"ready": True})
        else:
            self.reply(404, {"error": "Route not found."})

    def do_POST(self):
        route = urlsplit(self.path)
        if route.path == "/ocr":
            return self.ocr(parse_qs(route.query))
        if route.path != "/inspect":
            return self.reply(404, {"error": "Route not found."})
        length = self.headers.get("Content-Length", "")
        if not length.isascii() or not length.isdecimal() or len(length) > 4 or not 5 <= int(length) <= 6144:
            return self.reply(400, {"error": "Expected a small packing slip PDF."})
        self.connection.settimeout(5)
        try:
            pdf = self.rfile.read(int(length))
            if len(pdf) != int(length) or not pdf.startswith(b"%PDF-"):
                raise ValueError("Invalid packing slip PDF.")
            self.reply(200, inspect_pdf(pdf))
        except (ValueError, OSError, subprocess.SubprocessError):
            self.reply(422, {"error": "Could not read the packing slip PDF."})

    def ocr(self, query):
        length = self.headers.get("Content-Length", "")
        if not length.isascii() or not length.isdecimal() or len(length) > 8 or not 5 <= int(length) <= MAX_OCR_BYTES:
            return self.reply(413, {"error": "Upload a PDF of at most 4 MB."})
        pages = query.get("pages", [str(MAX_OCR_PAGES)])[0]
        if not pages.isdecimal() or not 1 <= int(pages) <= MAX_OCR_PAGES:
            return self.reply(400, {"error": "Choose 1 or " + str(MAX_OCR_PAGES) + " pages."})
        if not ocr_lock.acquire(blocking=False):
            return self.reply(429, {"error": "Another OCR run is in progress. Try again in a moment."})
        try:
            self.connection.settimeout(30)
            pdf = self.rfile.read(int(length))
            if len(pdf) != int(length) or not pdf.startswith(b"%PDF-"):
                return self.reply(415, {"error": "That file is not a PDF."})
            self.reply(200, ocr_pdf(pdf, int(pages), query.get("scan", ["0"])[0] == "1"))
        except subprocess.TimeoutExpired:
            self.reply(504, {"error": "OCR took too long. Try a smaller PDF or fewer pages."})
        except (ValueError, OSError, subprocess.SubprocessError):
            self.reply(422, {"error": "Could not read that PDF. It may be damaged or password protected."})
        finally:
            ocr_lock.release()

    def reply(self, status, data):
        payload = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
