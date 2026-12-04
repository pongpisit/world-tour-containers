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
  const html = Object.hasOwn(desks, mission.missionId) ? fulfillmentPage(ui, input, mission.missionId, nonce) : '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + ' · World Tour</title>' +
    '<style nonce="' + nonce + '">' + projectStyle + '</style></head><body><main><header><p class="eyebrow">DEV SUITE WORLD TOUR / PROJECT DESK</p><h1>' + title + '</h1><p>' + escapeHTML(ui.note ?? 'Try this project using the sample data in your lab pack.') + '</p></header>' +
    (ui.example ? '<p><a href="' + escapeHTML(ui.example[1]) + '">' + escapeHTML(ui.example[0]) + ' →</a></p>' : '') +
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
  const metadata = JSON.stringify({ labels: mission.ui.labels, pairs: mission.ui.pairs, extra: mission.ui.extra, publicStock: mission.missionId === "d1", invoice: mission.missionId === "r2", id: mission.missionId });
  return "const project = " + metadata + ";\n" + projectJS;
}


const desks = {
  d1: ["INVENTORY / STOCK CONTROL", "D1 · SQL database", "Find stock before promising a shipment.", "Stock ledger", "Choose a warehouse and SKU to read its current lots."],
  r2: ["FINANCE / DOCUMENT STORAGE", "R2 · Private object storage", "Retrieve the archived copy without opening the bucket to the public.", "Invoice preview", "Open the assigned object to view the original invoice."],
  containers: ["WAREHOUSE / DOCUMENT INTAKE", "Containers · PDF processing", "Turn a packing slip into fields a warehouse system can use.", "Extraction report", "Read the packing slip to extract its dispatch ID and page count."],
  "workers-ai": ["SUPPORT / TRIAGE", "Workers AI · Inference", "Send customer requests to the right support queue.", "Routing decisions", "Classify the sample inbox to assign each ticket a queue."],
  email: ["DISPATCH / NOTIFICATIONS", "Email Sending · Transactional email", "Send a shipping notice and confirm that it reached the workshop inbox.", "Delivery activity", "Send a test receipt, or check the inbox if you already sent one."],
};

function fulfillmentPage(ui, input, id, nonce) {
  const [workflow, product, intro, resultTitle, ready] = desks[id];
  const field = (label, value) => '<div><dt>' + label + '</dt><dd>' + escapeHTML(value) + '</dd></div>';
  const facts = (...items) => '<dl class="facts">' + items.map(([label, value]) => field(label, value)).join('') + '</dl>';
  const stock = id === "d1";
  let source = '';
  if (stock) {
    const warehouses = [input.warehouse, input.otherWarehouse].filter(Boolean);
    source = '<h2>Find inventory</h2><p>Read-only view of <code>inventory_lots</code>.</p>';
    source += '<div class="fields"><div><label for="warehouse">Warehouse</label><select id="warehouse">' + warehouses.map(value => '<option>' + escapeHTML(value) + '</option>').join('') + '</select></div>' +
      '<div><label for="sku">SKU</label><input id="sku" maxlength="32" pattern="[A-Za-z0-9\\x2d]+" list="sample-skus" value="' + escapeHTML(input.sku) + '" required><datalist id="sample-skus"><option value="' + escapeHTML(input.sku) + '"><option value="OTHER"></datalist></div></div>';
  } else if (id === 'r2') {
    source = '<h2>Archive record</h2>' + facts(['Object key', input.key], ['Access', 'Private · authenticated read']);
  } else if (id === 'containers') {
    source = '<h2>Incoming document</h2><div class="file"><span aria-hidden="true">PDF</span><div><strong>packing-slip.pdf</strong><small>Assigned sample document</small></div></div>' + facts(['Order', input.orderId]);
  } else if (id === 'workers-ai') {
    source = '<h2>Unassigned inbox <small>· ' + input.tickets.length + ' tickets</small></h2><ul class="inbox">' + input.tickets.map(ticket => '<li><code>' + escapeHTML(ticket.id) + '</code><p>' + escapeHTML(ticket.text) + '</p></li>').join('') + '</ul>';
  } else {
    source = '<h2>Message preview</h2>' + facts(['To', mission.receipt ? 'Assigned workshop inbox' : 'No event inbox assigned'], ['Message type', 'Dispatch receipt']) +
      '<p class="message">Order <strong>' + escapeHTML(input.orderId) + '</strong> is ready to ship.</p><small>Workshop test only · no customer email</small>';
  }
  const key = stock ? '' : '<label for="lab-key">Lab check key</label><input id="lab-key" type="password" required pattern="[a-f0-9]{64}" maxlength="64" spellcheck="false" aria-describedby="key-help"><p id="key-help">Copy from <strong>Verify → Open your app</strong>. This is not an API token.</p>';
  const check = '<button type="submit" value="check">' + escapeHTML(ui.action) + '</button>';
  const canSend = id === 'email' && Boolean(mission.receipt);
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escapeHTML(ui.name) + ' · Dispatch Operations</title>' +
    '<style nonce="' + nonce + '">' + projectStyle + fulfillmentStyle + '</style></head><body class="fulfillment ' + id + '"><main><header><div class="mast"><strong>DISPATCH OPERATIONS</strong><span>' + product + '</span></div><p class="eyebrow">' + workflow + '</p><h1>' + escapeHTML(ui.name) + '</h1><p>' + intro + '</p></header>' +
    '<div class="workspace"><section aria-label="Workspace"><form id="project-form" autocomplete="off">' + source + key + '<div class="actions">' + (canSend ? '<button type="submit" value="send">Send test receipt</button>' : '') + check + '</div></form></section>' +
    '<section aria-labelledby="result-heading"><h2 id="result-heading">' + resultTitle + '</h2><p id="status" role="status">' + ready + '</p><div id="app-detail"></div><dl id="results"></dl></section></div>' +
    '<footer>Sample data only. Return to the workshop’s Verify step to earn your passport stamp.</footer></main><script nonce="' + nonce + '" src="/app.js"></script></body></html>';
}

const fulfillmentStyle = "\n.fulfillment{--paper:#f2f5f7;--ink:#152d3b;--muted:#466170;--line:#c1d0d7;--accent:#005c62;--panel:#fff;background:var(--paper);color:var(--ink)}\n.fulfillment.r2{--accent:#715017}.fulfillment.containers{--accent:#813925}.fulfillment.workers-ai{--accent:#504081}.fulfillment.email{--accent:#164b86}\n.fulfillment main{max-width:1080px;padding:24px clamp(16px,4vw,45px) 36px}.fulfillment header{border-bottom:2px solid var(--accent);margin-bottom:18px}.fulfillment h1{font:700 clamp(2.3rem,7vw,4rem)/1 Georgia,serif;margin:.16em 0}.fulfillment h2{margin:0 0 .7rem;font-size:1.15rem}.fulfillment p,.fulfillment footer,.fulfillment dt,.fulfillment small{color:var(--muted)}.fulfillment .eyebrow,.fulfillment #app-detail strong{color:var(--accent)}\n.mast{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;border-bottom:1px solid var(--line);padding:0 0 14px;margin-bottom:28px;font:700 .75rem/1.4 ui-monospace,monospace;letter-spacing:.08em}.mast span{padding:.25rem .55rem;border:1px solid var(--line);color:var(--accent);letter-spacing:0}.workspace{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:16px}.workspace section{margin:0;padding:clamp(16px,3vw,26px);background:var(--panel);border-color:var(--line);min-width:0}\n.fulfillment input,.fulfillment select{border:1px solid #8197a4;border-radius:5px;background:var(--panel);color:var(--ink);width:100%;padding:.55rem .65rem;font:inherit;margin:.25rem 0 0}.fulfillment label{font-weight:650}.fields{display:grid;grid-template-columns:1fr 1fr;gap:12px}.fulfillment button{background:var(--accent);color:white}.fulfillment :focus-visible{outline-color:var(--accent)}.fulfillment .actions{margin-top:1.2rem;gap:.65rem}#key-help{font-size:.85rem;margin:.35rem 0}.fulfillment #status{padding:.75rem;border-inline-start:3px solid var(--accent);background:var(--paper);overflow-wrap:anywhere}\n.facts{margin:0 0 1.15rem}.facts div{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;padding:.55rem 0;border-bottom:1px solid var(--line)}.facts dd{margin:0;text-align:right;min-width:0}.file{display:flex;align-items:center;gap:.85rem;padding:1rem;background:var(--paper);margin-bottom:1rem}.file span{border:1px solid var(--accent);color:var(--accent);padding:.55rem;font:700 .85rem ui-monospace,monospace}.file small{display:block}.inbox{list-style:none;padding:0;margin:0 0 1.2rem}.inbox li{border-bottom:1px solid var(--line);padding:.6rem 0}.inbox p{margin:.15rem 0}.message{padding:1rem;background:var(--paper)}\n.fulfillment #app-detail pre{background:var(--paper);border:1px solid var(--line);color:var(--ink)}.fulfillment th,.fulfillment td{border-color:var(--line);overflow-wrap:anywhere}.fulfillment td:last-child{color:var(--accent)}.fulfillment #results:empty{display:none}.fulfillment #results dd{font-family:ui-monospace,monospace}.metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.5rem;margin:0 0 1rem}.metrics div{background:var(--paper);padding:.55rem}.metrics dd{margin:0}.fulfillment #app-detail{overflow-x:auto}\n.invoice-sheet{padding:1rem;border:1px solid var(--line);border-top:4px solid var(--accent);margin:0 0 .8rem}.invoice-sheet h3{margin:0;font-family:Georgia,serif}.fulfillment details summary{cursor:pointer;color:var(--accent)}\n@media(max-width:740px){.workspace{grid-template-columns:1fr}}@media(max-width:380px){.fields{grid-template-columns:1fr}.fulfillment td,.fulfillment th{font-size:.8rem}}\n";
const projectJS = "\nconst form = document.getElementById(\"project-form\");\nconst status = document.getElementById(\"status\");\nconst results = document.getElementById(\"results\");\nconst flag = document.getElementById(\"flag\");\nconst detail = document.getElementById(\"app-detail\");\n\nfunction element(tag, text) {\n  const node = document.createElement(tag);\n  node.textContent = text;\n  return node;\n}\n\nfunction resultTable(caption, columns, values) {\n  const table = document.createElement(\"table\");\n  table.append(element(\"caption\", caption));\n  const header = table.createTHead().insertRow();\n  for (const label of columns) {\n    const cell = element(\"th\", label);\n    cell.scope = \"col\";\n    header.append(cell);\n  }\n  const rows = table.createTBody();\n  for (const valuesForRow of values) {\n    const row = rows.insertRow();\n    for (const value of valuesForRow) row.insertCell().textContent = value;\n  }\n  return table;\n}\n\nfunction showInvoice(reply) {\n  const sheet = element(\"article\", \"\");\n  sheet.className = \"invoice-sheet\";\n  const match = /^INVOICE (WT-[0-9A-F]{8})\\nWarehouse: ([A-Z]+)\\nSKU: ([A-Z0-9-]+)\\nUnits: (\\d+)\\nTotal cents: (\\d+)\\n?$/.exec(reply.preview);\n  if (match) {\n    const [, order, warehouse, sku, units, cents] = match;\n    sheet.append(element(\"h3\", \"Invoice \" + order), element(\"p\", \"Dispatch warehouse · \" + warehouse),\n      resultTable(\"Billed items\", [\"SKU\", \"Units\", \"Amount (cents)\"], [[sku, units, cents]]));\n  } else {\n    sheet.append(element(\"h3\", \"Archived invoice\"));\n  }\n  const original = element(\"details\", \"\");\n  original.append(element(\"summary\", \"View original object · \" + reply.size + \" bytes\"), element(\"pre\", reply.preview));\n  detail.append(sheet, original);\n}\n\nfunction showStock(lots) {\n  const metrics = element(\"dl\", \"\");\n  metrics.className = \"metrics\";\n  for (const [label, field] of [[\"On hand\", \"on_hand\"], [\"Reserved\", \"reserved\"], [\"Available to ship\", \"available\"]]) {\n    const item = element(\"div\", \"\");\n    item.append(element(\"dt\", label), element(\"dd\", String(lots.reduce((total, row) => total + row[field], 0))));\n    metrics.append(item);\n  }\n  detail.append(metrics, resultTable(\"Inventory lots from D1\", [\"Lot\", \"On hand\", \"Reserved\", \"Available\"],\n    lots.map(({ lot, on_hand, reserved, available }) => [lot, on_hand, reserved, available])));\n}\n\nform.addEventListener(\"submit\", async (event) => {\n  event.preventDefault();\n  const action = event.submitter?.value ?? \"check\";\n  const routes = { send: \"/ctf/send\", seed: \"/ctf/seed\" };\n  const stockQuery = project.publicStock ? new URLSearchParams({\n    warehouse: document.getElementById(\"warehouse\").value,\n    sku: document.getElementById(\"sku\").value.trim().toUpperCase(),\n  }) : null;\n  const path = stockQuery ? \"/app/stock?\" + stockQuery : project.invoice ? \"/ctf/invoice\" : action === project.extra ? routes[action] : \"/ctf/check\";\n  if (action === \"send\" && !window.confirm(\"Send one test email to the assigned workshop inbox?\")) return;\n  const buttons = form.querySelectorAll(\"button\");\n  buttons.forEach(button => button.disabled = true);\n  results.replaceChildren();\n  detail.replaceChildren();\n  if (flag) flag.textContent = \"\";\n  status.textContent = \"Running…\";\n  try {\n    const response = await fetch(path, { method: action === \"send\" || action === \"seed\" ? \"POST\" : \"GET\", headers: project.publicStock ? {} : {\n      Authorization: \"Bearer \" + document.getElementById(\"lab-key\").value,\n    }, redirect: \"error\", cache: \"no-store\", signal: AbortSignal.timeout(45000) });\n    const reply = await response.json();\n    if (!response.ok) throw new Error(response.status === 401 ? \"Check the lab key and make sure this is your assigned Worker.\" : reply.error ?? \"Request failed.\");\n    if (action === \"send\") {\n      status.textContent = reply.delivered ? \"The workshop inbox already received this receipt.\" : \"Accepted by Email Sending. Check inbox delivery to confirm receipt.\";\n      if (reply.messageId) detail.append(resultTable(\"Sending service response\", [\"Message ID\", \"Status\"], [[reply.messageId, \"Accepted\"]]));\n    } else if (action === \"seed\") {\n      status.textContent = \"Catalog upload queued. Wait for indexing before searching.\";\n    } else if (project.publicStock) {\n      status.textContent = reply.lots.length ? \"Loaded inventory from D1.\" : \"No lots match those filters. Try the sample SKU or another warehouse.\";\n      if (reply.lots.length) showStock(reply.lots);\n    } else {\n      if (project.invoice) {\n        status.textContent = \"Read the assigned object from private R2 storage.\";\n        showInvoice(reply);\n      } else {\n        status.textContent = ({ containers: \"The Container parsed the assigned PDF.\", \"workers-ai\": \"Workers AI assigned a queue to each ticket.\", email: \"The matching receipt reached the workshop inbox.\" })[project.id] ?? \"Project returned a result.\";\n      }\n      if (project.pairs) {\n        const rows = [];\n        for (let i = 0; i < reply.output.length; i += 2) rows.push(reply.output.slice(i, i + 2));\n        detail.append(resultTable(\"Ticket routing results\", project.labels, rows.map(([ticket, category]) => [ticket, ({ billing: \"Billing\", delivery: \"Delivery\", returns: \"Returns\" })[category] ?? category])));\n      } else {\n        reply.output.forEach((value, i) => results.append(element(\"dt\", project.labels[i] ?? \"Result \" + (i + 1)), element(\"dd\", value)));\n      }\n      if (flag && reply.flag) flag.textContent = \"Verification flag: \" + reply.flag;\n    }\n  } catch (error) {\n    status.textContent = error.message || \"Could not run the project.\";\n  } finally {\n    buttons.forEach(button => button.disabled = false);\n  }\n});\n\nif (project.publicStock) form.requestSubmit();\n";
