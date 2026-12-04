import { Container } from "@cloudflare/containers";
import { LabError, labWorker } from "./protocol.js";

export class PackingSlip extends Container {
  defaultPort = 8080;
  sleepAfter = "2m";
  enableInternet = false;
}

async function check(env) {
  const instance = env.PACKING_SLIP.getByName("parser");
  const response = await instance.fetch("http://container/inspect");
  if (!response.ok) {
    throw new LabError("The parser did not return a report. Check the Container logs.", 409);
  }
  const { dispatchId, pages } = await response.json();
  if (typeof dispatchId !== "string" || !Number.isInteger(pages)) {
    throw new LabError("The parser must return dispatchId and pages.");
  }
  return [dispatchId, pages];
}

export default labWorker(check);
