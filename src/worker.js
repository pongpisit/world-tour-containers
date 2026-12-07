import { Container } from "@cloudflare/containers";
import { LabError, json, labWorker } from "./protocol.js";
import packingSlip from "../fixtures/packing-slip.pdf";

export class PackingSlip extends Container {
  defaultPort = 8080;
  sleepAfter = "2m";
  enableInternet = false;
}

async function check(env) {
  const instance = env.PACKING_SLIP.getByName("parser");
  const response = await instance.fetch("http://container/inspect", {
    method: "POST",
    headers: { "content-type": "application/pdf" },
    body: packingSlip,
  });
  if (!response.ok) {
    throw new LabError("The parser did not return a report. Check the Container logs.", 409);
  }
  const { dispatchId, pages } = await response.json();
  if (typeof dispatchId !== "string" || !Number.isInteger(pages)) {
    throw new LabError("The parser must return dispatchId and pages.");
  }
  return [dispatchId, pages];
}

const ocrLimit = 4 * 1024 * 1024;

// OCR: the container turns pages into pictures with Poppler and reads the pixels with Tesseract.
async function ocr(env, pdf, scan) {
  const instance = env.PACKING_SLIP.getByName("parser");
  const response = await instance.fetch("http://container/ocr?pages=2" + (scan ? "&scan=1" : ""), {
    method: "POST",
    headers: { "content-type": "application/pdf" },
    body: pdf,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const status = [413, 415, 429, 504].includes(response.status) ? response.status : 422;
    throw new LabError(result.error ?? "The OCR service could not read that PDF.", status);
  }
  return result;
}

async function uploadedPdf(request) {
  const length = Number(request.headers.get("Content-Length"));
  if (!Number.isInteger(length) || length < 5 || length > ocrLimit) {
    throw new LabError("Upload a PDF of at most 4 MB.", 413);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length !== length || new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
    throw new LabError("That file is not a PDF.", 415);
  }
  return bytes;
}

export default labWorker(check, {
  // The sample slip, or a scanned copy of it with no text layer.
  "GET /ctf/ocr": async (request, env) => json(await ocr(env, packingSlip, new URL(request.url).searchParams.get("scan") === "1")),
  // A PDF the learner uploads. The route is behind the lab key and the PDF is not stored.
  "POST /ctf/ocr": async (request, env) => json(await ocr(env, await uploadedPdf(request), false)),
});
