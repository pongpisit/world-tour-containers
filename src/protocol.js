import mission from "../mission.json";

export class LabError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

export async function checksum(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function flagFor(output) {
  const bytes = new TextEncoder().encode(JSON.stringify([
    "world-tour/1", mission.caseId, mission.missionId, ...output.map(String),
  ]));
  return "CFCTF{" + (await checksum(bytes)).slice(0, 32) + "}";
}

export function json(value, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export async function smallJson(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new LabError("Send a JSON request body.", 400);
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) {
        await reader.cancel();
        throw new LabError("Request body is too large.", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof LabError) throw error;
    throw new LabError("Send a valid JSON request body.", 400);
  } finally {
    reader.releaseLock();
  }
}

export function labWorker(check, routes = {}) {
  return {
    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      try {
        if (request.method === "GET" && pathname === "/app" && mission.ui) {
          if (mission.missionId === "workers") return new Response(null, { status: 302, headers: { Location: "/", "Cache-Control": "no-store" } });
          return projectPage();
        }
        if (request.method === "GET" && pathname === "/app.js" && mission.ui) {
          return new Response(projectScript(), { headers: { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } });
        }
        if (pathname.startsWith("/ctf/") &&
            request.headers.get("Authorization") !== "Bearer " + mission.labKey) {
          return json({ error: "Use the authenticated command in your lab pack." }, 401);
        }
        if (pathname === "/ctf/check" && request.method === "GET") {
          const output = await check(env);
          return json({ flag: await flagFor(output), output });
        }
        const route = routes[request.method + " " + pathname];
        if (route) return await route(request, env);
        if (request.method === "GET" && pathname === "/" && mission.ui) return projectPage();
        return json({ error: "Route not found." }, 404);
      } catch (error) {
        return json({ error: error instanceof Error ? error.message.slice(0, 260) : "Lab check failed." },
          error instanceof LabError ? error.status : 502);
      }
    },
  };
}

const escapeHTML = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

function projectPage() {
  const ui = mission.ui;
  const input = mission.input;
  const title = escapeHTML(ui.name);
  const needsKey = mission.missionId !== "d1";
  const nonce = crypto.randomUUID();
  const context = mission.missionId === "d1"
    ? '<dl class="context"><div><dt>Warehouse</dt><dd>' + escapeHTML(input.warehouse) + '</dd></div><div><dt>SKU</dt><dd>' + escapeHTML(input.sku) + '</dd></div></dl>'
    : mission.missionId === "r2" ? '<p>Object key: <code>' + escapeHTML(input.key) + '</code></p>'
    : mission.missionId === "workers-ai" ? '<h2>Sample tickets</h2><ul>' + input.tickets.map(({ id, text }) => '<li><strong>' + escapeHTML(id) + '</strong> · ' + escapeHTML(text) + '</li>').join('') + '</ul>'
    : '';
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + ' · World Tour</title>' +
    '<style nonce="' + nonce + '">' + projectStyle + '</style></head><body><main><header><p class="eyebrow">DEV SUITE WORLD TOUR / PROJECT DESK</p><h1>' + title + '</h1><p>' + escapeHTML(ui.note ?? 'Try this project using the sample data in your lab pack.') + '</p></header>' +
    context + (ui.example ? '<p><a href="' + escapeHTML(ui.example[1]) + '">' + escapeHTML(ui.example[0]) + ' →</a></p>' : '') +
    '<section aria-labelledby="run-heading"><h2 id="run-heading">Try the project</h2><form id="project-form" autocomplete="off">' + (needsKey ? '<label for="lab-key">Lab check key</label>' +
    '<input id="lab-key" type="password" required pattern="[a-f0-9]{64}" maxlength="64" spellcheck="false" aria-describedby="key-help"><p id="key-help">Copy it from <strong>Verify → Open your app</strong> in the workshop. Do not use a Cloudflare API token. The page does not save the key.</p>' : '') +
    '<div class="actions"><button type="submit" value="check">' + escapeHTML(ui.action) + '</button>' +
    (ui.extra ? '<button type="submit" value="' + ui.extra + '">' + (ui.extra === 'send' ? 'Send test receipt' : 'Load sample catalog') + '</button>' : '') +
    '</div></form></section><section aria-labelledby="result-heading"><h2 id="result-heading">Result</h2><p id="status" role="status">Run the project to see the result here.</p><div id="app-detail"></div><dl id="results"></dl><p id="flag"></p></section>' +
    '<footer>Sample data only. Use the workshop’s Verify step to record your result.</footer></main><script nonce="' + nonce + '" src="/app.js"></script></body></html>';
  return new Response(html, { headers: {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  } });
}

const projectStyle = "table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}caption{text-align:left;font-weight:700;margin-bottom:.5rem}th,td{text-align:left;padding:.55rem .35rem;border-bottom:1px solid #40516a}td:last-child{color:#7de6bb;font-weight:700}#app-detail pre{background:#101722;padding:1rem;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}#app-detail strong{color:#7de6bb;font-size:1.35rem}*{box-sizing:border-box}body{margin:0;background:#101722;color:#f6f5ef;font:1rem/1.55 system-ui,sans-serif}main{max-width:720px;margin:auto;padding:40px 20px}header{border-bottom:2px solid #ffa45b;padding-bottom:18px;margin-bottom:22px}.eyebrow,dt,code{font:500 .85rem/1.4 ui-monospace,monospace}.eyebrow{color:#ffa45b;letter-spacing:.12em}h1{font-size:clamp(2rem,7vw,3rem);line-height:1;margin:.4em 0}h2{font-size:1.15rem}p,footer{color:#c6ceda}section,.context{border:1px solid #40516a;border-radius:10px;padding:12px 18px;margin:14px 0;background:#172130}.context,.actions{display:flex;flex-wrap:wrap;gap:10px 24px}dd{margin:3px 0 10px;overflow-wrap:anywhere}dt{color:#aab9cb}a{color:#ffa45b}input,button{font:inherit;padding:8px 12px;border-radius:6px}input{display:block;width:100%;color:#f6f5ef;background:#101722;border:1px solid #7185a1;margin-top:5px}button{background:#ffa45b;color:#101722;border:0;font-weight:700;cursor:pointer}button:disabled{opacity:.55;cursor:wait}:focus-visible{outline:2px solid #7de6bb;outline-offset:3px}footer{font-size:.85rem;margin-top:20px}#flag{overflow-wrap:anywhere}";

function projectScript() {
  const metadata = JSON.stringify({ labels: mission.ui.labels, pairs: mission.ui.pairs, extra: mission.ui.extra, publicStock: mission.missionId === "d1", invoice: mission.missionId === "r2" });
  return "const project = " + metadata + ";\n" + projectJS;
}


const projectJS = "\nconst form = document.getElementById(\"project-form\");\nconst status = document.getElementById(\"status\");\nconst results = document.getElementById(\"results\");\nconst flag = document.getElementById(\"flag\");\nconst detail = document.getElementById(\"app-detail\");\n\nfunction element(tag, text) {\n  const node = document.createElement(tag);\n  node.textContent = text;\n  return node;\n}\n\nfunction resultTable(caption, columns, values) {\n  const table = document.createElement(\"table\");\n  table.append(element(\"caption\", caption));\n  const header = table.createTHead().insertRow();\n  for (const label of columns) {\n    const cell = element(\"th\", label);\n    cell.scope = \"col\";\n    header.append(cell);\n  }\n  const rows = table.createTBody();\n  for (const valuesForRow of values) {\n    const row = rows.insertRow();\n    for (const value of valuesForRow) row.insertCell().textContent = value;\n  }\n  return table;\n}\n\nfunction showStock(lots) {\n  const summary = element(\"p\", \"\");\n  summary.append(element(\"strong\", String(lots.reduce((total, row) => total + row.available, 0))), \" units available to ship across the lots below\");\n  detail.append(summary, resultTable(\"Inventory lots from D1\", [\"Lot\", \"On hand\", \"Reserved\", \"Available\"],\n    lots.map(({ lot, on_hand, reserved, available }) => [lot, on_hand, reserved, available])));\n}\n\nform.addEventListener(\"submit\", async (event) => {\n  event.preventDefault();\n  const action = event.submitter?.value ?? \"check\";\n  const routes = { send: \"/ctf/send\", seed: \"/ctf/seed\" };\n  const path = project.publicStock ? \"/app/stock\" : project.invoice ? \"/ctf/invoice\" : action === project.extra ? routes[action] : \"/ctf/check\";\n  if (action === \"send\" && !window.confirm(\"Send one test email to the assigned workshop inbox?\")) return;\n  const buttons = form.querySelectorAll(\"button\");\n  buttons.forEach(button => button.disabled = true);\n  results.replaceChildren();\n  detail.replaceChildren();\n  flag.textContent = \"\";\n  status.textContent = \"Running…\";\n  try {\n    const response = await fetch(path, { method: action === \"send\" || action === \"seed\" ? \"POST\" : \"GET\", headers: project.publicStock ? {} : {\n      Authorization: \"Bearer \" + document.getElementById(\"lab-key\").value,\n    }, redirect: \"error\", cache: \"no-store\", signal: AbortSignal.timeout(45000) });\n    const reply = await response.json();\n    if (!response.ok) throw new Error(response.status === 401 ? \"Check the lab key and make sure this is your assigned Worker.\" : reply.error ?? \"Request failed.\");\n    if (action === \"send\") {\n      status.textContent = reply.delivered ? \"Receipt already arrived.\" : \"Send accepted. Wait for delivery, then check the inbox.\";\n    } else if (action === \"seed\") {\n      status.textContent = \"Catalog upload queued. Wait for indexing before searching.\";\n    } else if (project.publicStock) {\n      status.textContent = \"Loaded the sample stock from D1.\";\n      showStock(reply.lots);\n    } else {\n      if (project.invoice) {\n        status.textContent = \"Read the assigned object from private R2 storage.\";\n        detail.append(element(\"h3\", \"Invoice contents\"), element(\"p\", reply.size + \" bytes\"), element(\"pre\", reply.preview));\n      } else {\n        status.textContent = \"Project returned a result.\";\n      }\n      if (project.pairs) {\n        const rows = [];\n        for (let i = 0; i < reply.output.length; i += 2) rows.push(reply.output.slice(i, i + 2));\n        detail.append(resultTable(\"Ticket routing results\", project.labels, rows));\n      } else {\n        reply.output.forEach((value, i) => results.append(element(\"dt\", project.labels[i] ?? \"Result \" + (i + 1)), element(\"dd\", value)));\n      }\n      if (reply.flag) flag.textContent = \"Verification flag: \" + reply.flag;\n    }\n  } catch (error) {\n    status.textContent = error.message || \"Could not run the project.\";\n  } finally {\n    buttons.forEach(button => button.disabled = false);\n  }\n});\n";
