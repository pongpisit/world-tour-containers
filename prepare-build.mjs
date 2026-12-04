import { mkdir, readFile, writeFile } from "node:fs/promises";

const raw = process.env.LAB_PROJECT;
if (!raw) throw new Error("Add LAB_PROJECT as a private Workers Builds secret. Copy it from Singapore → Deploy in the workshop.");
let project;
try { project = JSON.parse(raw); } catch { throw new Error("Copy the full LAB_PROJECT value from Singapore → Deploy."); }
const { manifest, accountId, pdf } = project ?? {};
if (manifest?.missionId !== "containers" || !/^[a-f0-9]{32}$/.test(manifest.caseId ?? "") ||
    !/^[a-f0-9]{64}$/.test(manifest.labKey ?? "") || !/^[a-f0-9]{32}$/.test(accountId ?? "") ||
    typeof pdf !== "string" || pdf.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(pdf)) {
  throw new Error("LAB_PROJECT must come from your assigned Singapore lab.");
}
const bytes = Buffer.from(pdf, "base64");
if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("LAB_PROJECT is missing the sample PDF.");
const assigned = "wt-containers-" + manifest.caseId.slice(0, 12);
const configFile = new URL("./wrangler.jsonc", import.meta.url);
const config = JSON.parse(await readFile(configFile, "utf8"));
if ((process.env.WRANGLER_CI_OVERRIDE_NAME || config.name) !== assigned) throw new Error("Set the Worker name to " + assigned + " in the Cloudflare setup form. Do not deploy a differently named Worker.");
if ((config.account_id && config.account_id !== accountId) || (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_ACCOUNT_ID !== accountId)) {
  throw new Error("Select the Cloudflare lab account assigned in your workshop profile.");
}
config.name = assigned;
config.account_id = accountId;
await mkdir(new URL("./fixtures/", import.meta.url), { recursive: true });
await writeFile(new URL("./fixtures/packing-slip.pdf", import.meta.url), bytes);
await writeFile(new URL("./mission.json", import.meta.url), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
await writeFile(configFile, JSON.stringify(config, null, 2) + "\n");
