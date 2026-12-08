import { DurableObject } from "cloudflare:workers";
import { LabError, json, labWorker } from "./protocol.js";
import packingSlip from "../fixtures/packing-slip.pdf";

const PARSER_PORT = 8080;

// The Durable Object Container API: this Durable Object owns the parser container.
// It starts the container on the first request, forwards HTTP to the parser, and
// lets Cloudflare stop the container after a quiet spell.
export class PackingSlip extends DurableObject {
  // How long the parser keeps running after the last request; then Cloudflare stops it.
  inactivityTimeoutMs = 2 * 60 * 1000;
  starting;

  constructor(ctx, env) {
    super(ctx, env);
    // A Durable Object that restarts, for example after a deploy, loses its timeout: set it again.
    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(this.inactivityTimeoutMs));
    }
  }

  async fetch(request) {
    // Concurrent requests share one startup and readiness check.
    this.starting ??= this.startAndWait().finally(() => { this.starting = undefined; });
    await this.starting;
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.ctx.container.getTcpPort(PARSER_PORT).fetch(forwarded);
  }

  // start() returns before the container accepts requests, so wait for the parser to answer.
  async startAndWait() {
    const container = this.ctx.container;
    // With the default scheduling policy, the image and instance size come from wrangler.jsonc.
    if (!container.running) container.start();
    await container.setInactivityTimeout(this.inactivityTimeoutMs);
    const port = container.getTcpPort(PARSER_PORT);
    for (let attempt = 0; attempt < 150; attempt++) {
      try {
        const response = await port.fetch("http://container/", { signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        return; // Any HTTP answer means the parser is listening.
      } catch {
        await scheduler.wait(200);
      }
    }
    throw new Error("The parser container did not start in time. Wait a few minutes and retry.");
  }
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
  // A PDF the learner uploads. It is not stored, and /app/api/ocr only answers the app page.
  "POST /ctf/ocr": async (request, env) => json(await ocr(env, await uploadedPdf(request), false)),
});
