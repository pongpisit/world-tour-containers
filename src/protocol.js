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

const appCalls = [];

// The /app page calls /app/api/*. These mirror the keyed /ctf/* routes without a key, so the page needs none.
// They only answer the page's own requests, slowly enough to protect your quota, and never return the flag.
function guardAppCall(request) {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== "same-origin" && request.headers.get("Origin") !== new URL(request.url).origin) {
    throw new LabError("Use the buttons on this Worker’s /app page. These routes only answer that page.", 403);
  }
  const now = Date.now();
  while (appCalls.length > 0 && now - appCalls[0] > 60000) appCalls.shift();
  if (appCalls.length >= 30) throw new LabError("Too many requests. Wait a minute and try again.", 429);
  appCalls.push(now);
}

async function withoutFlag(response) {
  if (!(response.headers.get("Content-Type") || "").includes("json")) return response;
  const body = await response.json();
  if (body && typeof body === "object") delete body.flag;
  return json(body, response.status);
}

export function labWorker(check, routes = {}, pageOptions = {}) {
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      const viaApp = url.pathname.startsWith("/app/api/");
      const pathname = viaApp ? "/ctf/" + url.pathname.slice("/app/api/".length) : url.pathname;
      try {
        if (viaApp) guardAppCall(request);
        if (request.method === "GET" && pathname === "/app" && mission.ui) {
          if (mission.missionId === "workers") return new Response(null, { status: 302, headers: { Location: "/", "Cache-Control": "no-store" } });
          return projectPage(pageOptions);
        }
        if (request.method === "GET" && pathname === "/app.js" && mission.ui) {
          return new Response(projectScript(), { headers: { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } });
        }
        if (!viaApp && pathname.startsWith("/ctf/") &&
            request.headers.get("Authorization") !== "Bearer " + mission.labKey) {
          return json({ error: "Use the authenticated command in your lab pack." }, 401);
        }
        if (pathname === "/ctf/check" && request.method === "GET") {
          const output = await check(env, ctx);
          return viaApp ? json({ output }) : json({ flag: await flagFor(output), output });
        }
        const route = routes[request.method + " " + pathname];
        if (route) {
          const response = await route(request, env, ctx);
          return viaApp ? await withoutFlag(response) : response;
        }
        if (request.method === "GET" && pathname === "/" && mission.ui) return projectPage(pageOptions);
        return json({ error: "Route not found." }, 404);
      } catch (error) {
        return json({ error: error instanceof Error ? error.message.slice(0, 260) : "Lab check failed." },
          error instanceof LabError ? error.status : 502);
      }
    },
  };
}

const escapeHTML = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

function projectPage(pageOptions) {
  const ui = mission.ui;
  const input = mission.input;
  const title = escapeHTML(ui.name);
  const nonce = crypto.randomUUID();
  const html = mission.missionId === "workers-ai" ? shopAssistantPage(ui, input, nonce) : Object.hasOwn(desks, mission.missionId) ? fulfillmentPage(ui, input, mission.missionId, nonce, pageOptions) : '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + ' · World Tour</title>' +
    '<style nonce="' + nonce + '">' + projectStyle + '</style></head><body><main><header><p class="eyebrow">DEV SUITE WORLD TOUR / PROJECT DESK</p><h1>' + title + '</h1><p>' + escapeHTML(ui.note ?? 'Try this project using the sample data in your lab pack.') + '</p></header>' +
    (ui.example ? '<p><a href="' + escapeHTML(ui.example[1]) + '">' + escapeHTML(ui.example[0]) + ' →</a></p>' : '') +
    '<section aria-labelledby="run-heading"><h2 id="run-heading">Try the project</h2><form id="project-form" autocomplete="off">' +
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
  if (mission.missionId === "workers-ai") return shopAssistantJS;
  const metadata = JSON.stringify({ labels: mission.ui.labels, pairs: mission.ui.pairs, extra: mission.ui.extra, practice: mission.ui.practice, publicStock: mission.missionId === "d1", invoice: mission.missionId === "r2", id: mission.missionId });
  return "const project = " + metadata + ";\n" + projectJS;
}


const desks = {
  d1: ["INVENTORY / STOCK CONTROL", "D1 · SQL database", "Find stock before promising a shipment.", "Stock ledger", "Choose a warehouse and SKU to read its current lots."],
  r2: ["FINANCE / DOCUMENT STORAGE", "R2 · Private object storage", "Check the archived invoice without opening the bucket to the public.", "Invoice preview", "Open the assigned object to see its preview and fingerprint."],
  containers: ["WAREHOUSE / DOCUMENT INTAKE", "Containers · PDF processing", "Turn a packing slip into fields a warehouse system can use, or read any PDF with OCR.", "Extraction report", "Read the packing slip to extract its dispatch ID and page count, or run OCR on a sample or your own PDF."],
  email: ["DISPATCH / NOTIFICATIONS", "Email Sending · Transactional email", "Send a shipping notice and confirm that it reached the workshop inbox.", "Delivery activity", "Send a test receipt, or check the inbox if you already sent one."],
};

function fulfillmentPage(ui, input, id, nonce, { receiptText }) {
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
    source = '<h2>Incoming document</h2><div class="file"><span aria-hidden="true">PDF</span><div><strong>packing-slip.pdf</strong><small>Assigned sample document</small></div></div>' + facts(['Order', input.orderId]) +
      '<fieldset class="ocr"><legend>Read text with OCR</legend>' +
      '<p class="field-help">OCR (optical character recognition) reads the pixels of a page and turns them into text. The Container runs Tesseract, an open-source OCR engine. Pick a source, then select <strong>Run OCR</strong>.</p>' +
      '<label class="choice"><input type="radio" name="ocr-source" value="sample" checked> Sample: your packing slip</label>' +
      '<label class="choice"><input type="radio" name="ocr-source" value="scan"> Sample: a scanned copy, an image with no text layer</label>' +
      '<label class="choice"><input type="radio" name="ocr-source" value="upload"> My own PDF</label>' +
      '<div id="ocr-upload" hidden><label for="ocr-file">PDF file</label><input id="ocr-file" type="file" accept="application/pdf,.pdf">' +
      '<p class="field-help">Up to 4 MB. The first 2 pages are read. The file goes only to your own Worker and Container and is not stored. Don’t upload anything confidential.</p></div></fieldset>';
  } else {
    source = '<h2>Message preview</h2>' + facts(['Workshop copy', mission.receipt ? 'Assigned workshop inbox' : 'No event inbox assigned'], ['Message type', 'Dispatch receipt']) +
      '<p class="message">' + escapeHTML(receiptText) + '</p>' +
      '<div class="copy-field"><label for="copy-to">Your email: receive your flag</label>' +
      '<input id="copy-to" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" maxlength="254" placeholder="you@example.com" value="' + escapeHTML(mission.receipt ? (mission.receipt.copyTo || '') : '') + '" aria-describedby="copy-help">' +
      '<p id="copy-help" class="field-help">We send this message to the workshop inbox, then a copy to this address with a <strong>Verification flag</strong> line. Open it in your own inbox (check spam too), copy the flag, and paste it in the workshop. This page never shows the flag. Leave it blank to send only the workshop copy.</p></div>' +
      '<small>Workshop test only · no customer email</small>';
  }
  const check = '<button type="submit" value="check">' + escapeHTML(ui.action) + '</button>';
  const canSend = id === 'email' && Boolean(mission.receipt);
  const canOcr = id === 'containers';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escapeHTML(ui.name) + ' · Dispatch Operations</title>' +
    '<style nonce="' + nonce + '">' + projectStyle + fulfillmentStyle + '</style></head><body class="fulfillment ' + id + '"><main><header><div class="mast"><strong>DISPATCH OPERATIONS</strong><span>' + product + '</span></div><p class="eyebrow">' + workflow + '</p><h1>' + escapeHTML(ui.name) + '</h1><p>' + intro + '</p></header>' +
    '<div class="workspace"><section aria-label="Workspace"><form id="project-form" autocomplete="off">' + source + '<div class="actions">' + (canSend ? '<button type="submit" value="send">Send test receipt</button>' : '') + check + (canOcr ? '<button type="submit" value="ocr">Run OCR</button>' : '') + '</div></form></section>' +
    '<section aria-labelledby="result-heading"><h2 id="result-heading">' + resultTitle + '</h2><p id="status" role="status">' + ready + '</p><div id="app-detail"></div><dl id="results"></dl></section></div>' +
    '<footer>Sample data only. Return to the workshop’s Verify step to earn your passport stamp.</footer></main><script nonce="' + nonce + '" src="/app.js"></script></body></html>';
}

function shopAssistantPage(ui, input, nonce) {
  const shop = input.shop;
  const row = (...cells) => '<tr>' + cells.map(cell => '<td>' + cell + '</td>').join('') + '</tr>';
  const catalog = shop.catalog.map(item => row(escapeHTML(item.name), '$' + item.priceUsd, item.stock > 0 ? item.stock + ' in stock' : 'Out of stock')).join('');
  const orders = shop.orders.map(order => row('<code>' + escapeHTML(order.id) + '</code>', escapeHTML(order.status))).join('');
  const policies = ['delivery', 'returns', 'billing'].map(key => '<li><strong>' + key[0].toUpperCase() + key.slice(1) + ':</strong> ' + escapeHTML(shop.policies[key]) + '</li>').join('');
  const ideas = [
    ['Product', 'Do you have a rain jacket under $120?'],
    ['Order status', 'Where is my order ' + shop.orders[0].id + '?'],
    ['Return or refund', mission.practiceTicket.text],
    ['Billing', 'I was charged twice for the same order.'],
    ['Not in the catalog', 'Do you sell tents?'],
  ];
  const chips = ideas.map(([label, text]) => '<button type="button" class="chip" data-question="' + escapeHTML(text) + '"><span>' + escapeHTML(label) + '</span>' + escapeHTML(text) + '</button>').join('');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escapeHTML(ui.name) + ' · Dispatch Operations</title>' +
    '<style nonce="' + nonce + '">' + projectStyle + fulfillmentStyle + shopAssistantStyle + '</style></head><body class="fulfillment workers-ai"><main>' +
    '<header><div class="mast"><strong>DISPATCH OPERATIONS</strong><span>Workers AI · Chat assistant</span></div><p class="eyebrow">STOREFRONT / CUSTOMER CARE</p><h1>' + escapeHTML(ui.name) + '</h1>' +
    '<p>Shoppers ask about products, orders, returns and payments. The assistant first routes each message to a team, then answers using only that team\u2019s facts. No key is needed on this page.</p></header>' +
    '<div class="workspace"><section class="chat-card" aria-labelledby="chat-heading"><h2 id="chat-heading">Chat with the assistant</h2>' +
    '<div id="chat-log" class="chat-log" role="log" aria-live="polite" aria-label="Conversation"></div>' +
    '<div class="chips" role="group" aria-label="Try asking">' + chips + '</div>' +
    '<form id="project-form" autocomplete="off"><label for="question">Your question</label>' +
    '<input id="question" type="text" maxlength="300" required placeholder="Ask about a product, an order or a return" aria-describedby="chat-help">' +
    '<p id="chat-help" class="field-help">Up to 300 characters. The assistant is a model, so compare its answers with the shop data. The chat clears when you reload.</p>' +
    '<div class="actions"><button type="submit">Send</button><button type="button" id="clear-chat" class="quiet">Clear chat</button></div></form>' +
    '<p id="status" role="status"></p></section>' +
    '<section class="shop-data" aria-labelledby="shop-heading"><h2 id="shop-heading">What the assistant can use</h2>' +
    '<p>This is everything it knows about ' + escapeHTML(shop.name) + '. In a real shop it would come from D1, KV or Vectorize.</p>' +
    '<h3>Catalog</h3><table><thead><tr><th scope="col">Product</th><th scope="col">Price</th><th scope="col">Stock</th></tr></thead><tbody>' + catalog + '</tbody></table>' +
    '<h3>Orders</h3><table><thead><tr><th scope="col">Order</th><th scope="col">Status</th></tr></thead><tbody>' + orders + '</tbody></table>' +
    '<h3>Policies</h3><ul class="policies">' + policies + '</ul></section></div>' +
    '<footer>Sample data only. Return to the workshop\u2019s Verify step to earn your passport stamp.</footer></main><script nonce="' + nonce + '" src="/app.js"></script></body></html>';
}

const fulfillmentStyle = "\n.fulfillment{--paper:#f2f5f7;--ink:#152d3b;--muted:#466170;--line:#c1d0d7;--accent:#005c62;--panel:#fff;background:var(--paper);color:var(--ink)}\n.fulfillment.r2{--accent:#715017}.fulfillment.containers{--accent:#813925}.fulfillment.workers-ai{--accent:#504081}.fulfillment.email{--accent:#164b86}\n.fulfillment main{max-width:1080px;padding:24px clamp(16px,4vw,45px) 36px}.fulfillment header{border-bottom:2px solid var(--accent);margin-bottom:18px}.fulfillment h1{font:700 clamp(2.3rem,7vw,4rem)/1 Georgia,serif;margin:.16em 0}.fulfillment h2{margin:0 0 .7rem;font-size:1.15rem}.fulfillment p,.fulfillment footer,.fulfillment dt,.fulfillment small{color:var(--muted)}.fulfillment .eyebrow,.fulfillment #app-detail strong{color:var(--accent)}\n.mast{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;border-bottom:1px solid var(--line);padding:0 0 14px;margin-bottom:28px;font:700 .75rem/1.4 ui-monospace,monospace;letter-spacing:.08em}.mast span{padding:.25rem .55rem;border:1px solid var(--line);color:var(--accent);letter-spacing:0}.workspace{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:16px}.workspace section{margin:0;padding:clamp(16px,3vw,26px);background:var(--panel);border-color:var(--line);min-width:0}\n.fulfillment input,.fulfillment select{border:1px solid #8197a4;border-radius:5px;background:var(--panel);color:var(--ink);width:100%;padding:.55rem .65rem;font:inherit;margin:.25rem 0 0}.fulfillment label{font-weight:650}.fields{display:grid;grid-template-columns:1fr 1fr;gap:12px}.fulfillment button{background:var(--accent);color:white}.fulfillment :focus-visible{outline-color:var(--accent)}.fulfillment .actions{margin-top:1.2rem;gap:.65rem}#key-help{font-size:.85rem;margin:.35rem 0}.fulfillment #status{padding:.75rem;border-inline-start:3px solid var(--accent);background:var(--paper);overflow-wrap:anywhere}\n.facts{margin:0 0 1.15rem}.facts div{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;padding:.55rem 0;border-bottom:1px solid var(--line)}.facts dd{margin:0;text-align:right;min-width:0}.file{display:flex;align-items:center;gap:.85rem;padding:1rem;background:var(--paper);margin-bottom:1rem}.file span{border:1px solid var(--accent);color:var(--accent);padding:.55rem;font:700 .85rem ui-monospace,monospace}.file small{display:block}.inbox{list-style:none;padding:0;margin:0 0 1.2rem}.inbox li{border-bottom:1px solid var(--line);padding:.6rem 0}.inbox p{margin:.15rem 0}.message{padding:1rem;background:var(--paper)}\n.fulfillment #app-detail pre{background:var(--paper);border:1px solid var(--line);color:var(--ink)}.fulfillment th,.fulfillment td{border-color:var(--line);overflow-wrap:anywhere}.fulfillment td:last-child{color:var(--accent)}.fulfillment #results:empty{display:none}.fulfillment #results dd{font-family:ui-monospace,monospace}.metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.5rem;margin:0 0 1rem}.metrics div{background:var(--paper);padding:.55rem}.metrics dd{margin:0}.fulfillment #app-detail{overflow-x:auto}\n.invoice-sheet{padding:1rem;border:1px solid var(--line);border-top:4px solid var(--accent);margin:0 0 .8rem}.invoice-sheet h3{margin:0;font-family:Georgia,serif}.fulfillment details summary{cursor:pointer;color:var(--accent)}\n@media(max-width:740px){.workspace{grid-template-columns:1fr}}@media(max-width:380px){.fields,.metrics{grid-template-columns:1fr}.fulfillment td,.fulfillment th{font-size:.8rem}}\n.fulfillment .message{white-space:pre-wrap;overflow-wrap:anywhere}\n.copy-field{margin:1.1rem 0 .4rem}.copy-field label{display:block}.field-help{font-size:.85rem;margin:.4rem 0 0}\n.ocr{margin:1.1rem 0 .4rem;padding:.8rem 1rem;border:1px solid var(--line);border-radius:8px}.ocr legend{padding:0 .4rem;font-weight:650}.fulfillment .ocr .choice{display:flex;align-items:flex-start;gap:.5rem;margin:.45rem 0;font-weight:500}.fulfillment .ocr .choice input{width:auto;margin:.3rem 0 0;flex:none}.ocr #ocr-upload{margin-top:.6rem}.ocr input[type=file]{padding:.45rem}\n.fulfillment #app-detail details{margin:.5rem 0}.fulfillment #app-detail details pre{max-height:18rem;overflow:auto;margin:.4rem 0 0}\n";
const shopAssistantStyle = "\n.chat-card{display:flex;flex-direction:column;gap:.85rem}.chat-card h2,.shop-data h2{margin:0}\n.chat-log{min-height:15rem;max-height:26rem;overflow-y:auto;display:flex;flex-direction:column;gap:.6rem;padding:.8rem;background:var(--paper);border:1px solid var(--line);border-radius:8px}\n.bubble{max-width:92%;padding:.6rem .8rem;border-radius:10px;overflow-wrap:anywhere}.bubble p{margin:0}.bubble details{margin-top:.35rem}.bubble ul{margin:.35rem 0 0;padding-inline-start:1.1rem}\n.bubble.user{align-self:flex-end;background:var(--accent)}.fulfillment .bubble.user p{color:#fff}\n.bubble.assistant{align-self:flex-start;background:var(--panel);border:1px solid var(--line)}.bubble.assistant p{color:var(--ink)}.bubble.pending{opacity:.65}\n.fulfillment .bubble .meta{margin:.45rem 0 0;font:600 .74rem/1.4 ui-monospace,monospace;color:var(--accent)}\n.chips{display:flex;flex-wrap:wrap;gap:.5rem}\n.fulfillment .chip{display:block;max-width:100%;text-align:left;background:var(--panel);color:var(--ink);border:1px solid var(--line);padding:.45rem .65rem;border-radius:8px;font-weight:500;min-height:0}\n.fulfillment .chip:hover:not(:disabled){border-color:var(--accent)}.chip span{display:block;font:700 .66rem/1.4 ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase;color:var(--accent)}\n.fulfillment button.quiet{background:transparent;color:var(--accent);border:1px solid var(--line)}\n.shop-data h3{margin:1rem 0 .3rem;font-size:.95rem}.shop-data table{width:100%;font-size:.88rem}.shop-data .policies{padding-inline-start:1.1rem;font-size:.88rem;color:var(--muted)}.shop-data .policies li{margin:.3rem 0}\n.shop-data td:last-child{color:var(--ink);font-weight:500}\n";
const shopAssistantJS = "\nconst form = document.getElementById(\"project-form\");\nconst question = document.getElementById(\"question\");\nconst log = document.getElementById(\"chat-log\");\nconst status = document.getElementById(\"status\");\nconst history = [];\nconst teams = { billing: \"Billing\", delivery: \"Delivery\", returns: \"Returns\", product: \"Product questions\" };\nconst greeting = \"Hi, I am the shopping assistant. Ask about our products, where an order is, returns or payments.\";\n\nfunction addBubble(role, text) {\n  const bubble = document.createElement(\"div\");\n  bubble.className = \"bubble \" + role;\n  const paragraph = document.createElement(\"p\");\n  paragraph.textContent = text;\n  bubble.append(paragraph);\n  log.append(bubble);\n  log.scrollTop = log.scrollHeight;\n  return bubble;\n}\n\nfunction addRoute(bubble, reply) {\n  const meta = document.createElement(\"p\");\n  meta.className = \"meta\";\n  meta.textContent = \"Routed to \" + (teams[reply.category] ?? reply.category) + \" · \" + reply.facts.length + (reply.facts.length === 1 ? \" fact\" : \" facts\") + \" used\";\n  const details = document.createElement(\"details\");\n  const summary = document.createElement(\"summary\");\n  summary.textContent = \"What the model was given\";\n  const list = document.createElement(\"ul\");\n  for (const fact of reply.facts) {\n    const item = document.createElement(\"li\");\n    item.textContent = fact;\n    list.append(item);\n  }\n  details.append(summary, list);\n  bubble.append(meta, details);\n}\n\nfunction reset() {\n  history.length = 0;\n  log.replaceChildren();\n  addBubble(\"assistant\", greeting);\n  status.textContent = \"\";\n}\n\nasync function ask(text) {\n  const message = text.trim();\n  if (!message) return;\n  addBubble(\"user\", message);\n  history.push({ role: \"user\", content: message });\n  const pending = addBubble(\"assistant pending\", \"Thinking…\");\n  const controls = [...form.querySelectorAll(\"button, input\"), ...document.querySelectorAll(\".chip\")];\n  controls.forEach((control) => { control.disabled = true; });\n  status.textContent = \"\";\n  try {\n    const response = await fetch(\"/api/chat\", {\n      method: \"POST\",\n      headers: { \"Content-Type\": \"application/json\" },\n      body: JSON.stringify({ messages: history.slice(-4) }),\n      redirect: \"error\", cache: \"no-store\", signal: AbortSignal.timeout(45000),\n    });\n    const reply = await response.json();\n    if (!response.ok) throw new Error(reply.error ?? \"The assistant could not answer.\");\n    pending.classList.remove(\"pending\");\n    pending.firstChild.textContent = reply.reply;\n    history.push({ role: \"assistant\", content: reply.reply });\n    addRoute(pending, reply);\n    question.value = \"\";\n  } catch (error) {\n    pending.remove();\n    history.pop();\n    status.textContent = error.message || \"The assistant could not answer. Try again.\";\n  } finally {\n    controls.forEach((control) => { control.disabled = false; });\n    question.focus();\n  }\n}\n\nform.addEventListener(\"submit\", (event) => {\n  event.preventDefault();\n  void ask(question.value);\n});\ndocument.querySelectorAll(\".chip\").forEach((chip) => chip.addEventListener(\"click\", () => {\n  question.value = chip.dataset.question;\n  void ask(chip.dataset.question);\n}));\ndocument.getElementById(\"clear-chat\").addEventListener(\"click\", reset);\nreset();\n";
const projectJS = "\nconst form = document.getElementById(\"project-form\");\nconst status = document.getElementById(\"status\");\nconst results = document.getElementById(\"results\");\nconst flag = document.getElementById(\"flag\");\nconst detail = document.getElementById(\"app-detail\");\n\nfunction element(tag, text) {\n  const node = document.createElement(tag);\n  node.textContent = text;\n  return node;\n}\n\nfunction resultTable(caption, columns, values) {\n  const table = document.createElement(\"table\");\n  table.append(element(\"caption\", caption));\n  const header = table.createTHead().insertRow();\n  for (const label of columns) {\n    const cell = element(\"th\", label);\n    cell.scope = \"col\";\n    header.append(cell);\n  }\n  const rows = table.createTBody();\n  for (const valuesForRow of values) {\n    const row = rows.insertRow();\n    for (const value of valuesForRow) row.insertCell().textContent = value;\n  }\n  return table;\n}\n\nfunction showInvoice(reply) {\n  const sheet = element(\"article\", \"\");\n  sheet.className = \"invoice-sheet\";\n  const match = /^INVOICE (WT-[0-9A-F]{8})\\nWarehouse: ([A-Z]+)\\nSKU: ([A-Z0-9-]+)\\nUnits: (\\d+)\\nTotal cents: (\\d+)\\n?$/.exec(reply.preview);\n  if (match) {\n    const [, order, warehouse, sku, units, cents] = match;\n    sheet.append(element(\"h3\", \"Invoice \" + order), element(\"p\", \"Dispatch warehouse · \" + warehouse),\n      resultTable(\"Billed items\", [\"SKU\", \"Units\", \"Amount (cents)\"], [[sku, units, cents]]));\n  } else {\n    sheet.append(element(\"h3\", \"Archived invoice\"));\n  }\n  const original = element(\"details\", \"\");\n  const label = reply.truncated ? \"View shortened preview\" : \"View original object\";\n  original.append(element(\"summary\", label + \" · \" + reply.size + \" bytes stored\"), element(\"pre\", reply.preview));\n  detail.append(sheet, original);\n}\n\nfunction showStock(lots) {\n  const metrics = element(\"dl\", \"\");\n  metrics.className = \"metrics\";\n  for (const [label, field] of [[\"On hand\", \"on_hand\"], [\"Reserved\", \"reserved\"], [\"Available to ship\", \"available\"]]) {\n    const item = element(\"div\", \"\");\n    item.append(element(\"dt\", label), element(\"dd\", String(lots.reduce((total, row) => total + row[field], 0))));\n    metrics.append(item);\n  }\n  detail.append(metrics, resultTable(\"Inventory lots from D1\", [\"Lot\", \"On hand\", \"Reserved\", \"Available\"],\n    lots.map(({ lot, on_hand, reserved, available }) => [lot, on_hand, reserved, available])));\n}\n\nconst ocrChoices = form.querySelectorAll('input[name=\"ocr-source\"]');\nconst ocrUpload = document.getElementById(\"ocr-upload\");\nif (ocrUpload) {\n  ocrChoices.forEach((choice) => choice.addEventListener(\"change\", () => {\n    ocrUpload.hidden = form.querySelector('input[name=\"ocr-source\"]:checked').value !== \"upload\";\n  }));\n}\n\nfunction showOcr(reply, source) {\n  const scores = reply.pages.map((page) => page.confidence).filter((score) => score !== null);\n  const average = scores.length ? (scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(1) + \"%\" : \"n/a\";\n  status.textContent = \"OCR finished in \" + reply.seconds + \" seconds.\";\n  detail.append(resultTable(\"What OCR read\", [\"Measure\", \"Value\"], [\n    [\"Engine\", reply.engine + \" · language \" + reply.language],\n    [\"Pages read\", reply.processedPages + \" of \" + reply.totalPages],\n    [\"Text layer found\", reply.textLayerChars === 0 ? \"None: the pages are pictures\" : reply.textLayerChars + \" characters\"],\n    [\"Average confidence\", average],\n  ]));\n  detail.append(element(\"p\", reply.textLayerChars === 0\n    ? \"These pages store only pictures, so a text extractor such as pdftotext finds nothing. OCR still read the pixels.\" + (source === \"scan\" ? \" The Container made this copy by printing your slip to images, the way a scanner does.\" : \"\")\n    : \"This PDF already stores its text, so you could read it directly with pdftotext. OCR read the page pixels instead, which is what a scanned copy would need.\"));\n  if (reply.dispatchId) detail.append(element(\"p\", \"Dispatch ID found by OCR: \" + reply.dispatchId));\n  reply.pages.forEach((page, index) => {\n    const block = element(\"details\", \"\");\n    block.open = index === 0;\n    block.append(element(\"summary\", \"Page \" + page.page + \" · \" + page.words + \" words · \" + (page.confidence === null ? \"n/a\" : page.confidence + \"% confidence\")),\n      element(\"pre\", page.text || \"No text was found on this page.\"));\n    detail.append(block);\n  });\n}\n\nasync function runOcr() {\n  const source = form.querySelector('input[name=\"ocr-source\"]:checked')?.value ?? \"sample\";\n  const file = document.getElementById(\"ocr-file\")?.files?.[0];\n  if (source === \"upload\") {\n    if (!file) { status.textContent = \"Choose a PDF to upload first.\"; return; }\n    if (file.size > 4 * 1024 * 1024) { status.textContent = \"That file is larger than 4 MB. Choose a smaller PDF.\"; return; }\n  }\n  const buttons = form.querySelectorAll(\"button\");\n  buttons.forEach((button) => button.disabled = true);\n  results.replaceChildren();\n  detail.replaceChildren();\n  if (flag) flag.textContent = \"\";\n  status.textContent = source === \"upload\" ? \"Reading your PDF with OCR. This can take up to a minute…\" : \"Running OCR in the Container. The first run can take longer…\";\n  try {\n    const request = source === \"upload\"\n      ? { method: \"POST\", headers: { \"Content-Type\": \"application/pdf\" }, body: file }\n      : { method: \"GET\" };\n    const response = await fetch(source === \"scan\" ? \"/app/api/ocr?scan=1\" : \"/app/api/ocr\", { ...request, redirect: \"error\", cache: \"no-store\", signal: AbortSignal.timeout(120000) });\n    const reply = await response.json();\n    if (!response.ok) throw new Error(reply.error ?? \"OCR failed.\");\n    showOcr(reply, source);\n  } catch (error) {\n    status.textContent = error.message || \"OCR failed.\";\n  } finally {\n    buttons.forEach((button) => button.disabled = false);\n  }\n}\n\nform.addEventListener(\"submit\", async (event) => {\n  event.preventDefault();\n  const action = event.submitter?.value ?? \"check\";\n  if (action === \"ocr\") { await runOcr(); return; }\n  const routes = { send: \"/app/api/send\", seed: \"/app/api/seed\" };\n  const stockQuery = project.publicStock ? new URLSearchParams({\n    warehouse: document.getElementById(\"warehouse\").value,\n    sku: document.getElementById(\"sku\").value.trim().toUpperCase(),\n  }) : null;\n  const checkPath = project.invoice ? \"/app/api/invoice\" : project.practice ? \"/app/api/practice\" : \"/app/api/check\";\n  const path = stockQuery ? \"/app/stock?\" + stockQuery : action === project.extra ? routes[action] : checkPath;\n  const copyField = action === \"send\" ? document.getElementById(\"copy-to\") : null;\n  const copyTo = copyField ? copyField.value.trim() : \"\";\n  if (copyField && copyTo && !copyField.checkValidity()) {\n    status.textContent = \"Enter a valid email address for your copy, or clear the field.\";\n    copyField.focus();\n    return;\n  }\n  if (action === \"send\" && !window.confirm(copyTo\n    ? \"Send one test receipt to the workshop inbox, and a copy with your flag to \" + copyTo + \"?\"\n    : \"Send one test receipt to the workshop inbox only? Without your email address you will not receive a flag by email.\")) return;\n  const buttons = form.querySelectorAll(\"button\");\n  buttons.forEach(button => button.disabled = true);\n  results.replaceChildren();\n  detail.replaceChildren();\n  if (flag) flag.textContent = \"\";\n  status.textContent = \"Running…\";\n  try {\n    const headers = {};\n    if (copyTo) headers[\"Content-Type\"] = \"application/json\";\n    const response = await fetch(path, { method: action === \"send\" || action === \"seed\" ? \"POST\" : \"GET\", headers,\n      body: copyTo ? JSON.stringify({ copyTo }) : undefined, redirect: \"error\", cache: \"no-store\", signal: AbortSignal.timeout(45000) });\n    const reply = await response.json();\n    if (!response.ok) throw new Error(reply.error ?? \"Request failed.\");\n    if (action === \"send\") {\n      status.textContent = reply.delivered ? \"The workshop inbox already received this receipt.\" : \"Accepted by Email Sending. Check inbox delivery to confirm receipt.\";\n      if (reply.messageId) detail.append(resultTable(\"Sending service response\", [\"Message ID\", \"Status\"], [[reply.messageId, \"Accepted\"]]));\n      if (reply.copy) {\n        detail.append(element(\"p\", reply.copy.sent\n          ? \"A copy was sent to \" + reply.copy.to + \". Open it in your own inbox (check spam too), copy the Verification flag line, and paste it on Verify.\"\n          : \"The copy to \" + reply.copy.to + \" was not sent. \" + reply.copy.error));\n      }\n    } else if (action === \"seed\") {\n      status.textContent = \"Catalog upload queued. Wait for indexing before searching.\";\n    } else if (project.publicStock) {\n      status.textContent = reply.lots.length ? \"Loaded inventory from D1.\" : \"No lots match those filters. Try the sample SKU or another warehouse.\";\n      if (reply.lots.length) showStock(reply.lots);\n    } else {\n      if (project.invoice) {\n        status.textContent = \"Read the assigned object from private R2 storage.\";\n        showInvoice(reply);\n      } else {\n        status.textContent = ({ containers: \"The Container parsed the assigned PDF.\", email: \"The matching receipt reached the workshop inbox.\" })[project.id] ?? \"Project returned a result.\";\n      }\n      if (project.pairs) {\n        const rows = [];\n        for (let i = 0; i < reply.output.length; i += 2) rows.push(reply.output.slice(i, i + 2));\n        detail.append(resultTable(\"Ticket routing results\", project.labels, rows.map(([ticket, category]) => [ticket, ({ billing: \"Billing\", delivery: \"Delivery\", returns: \"Returns\" })[category] ?? category])));\n      } else {\n        reply.output.forEach((value, i) => results.append(element(\"dt\", project.labels[i] ?? \"Result \" + (i + 1)), element(\"dd\", value)));\n      }\n      if (flag && reply.flag) flag.textContent = \"Verification flag: \" + reply.flag;\n    }\n  } catch (error) {\n    status.textContent = error.message || \"Could not run the project.\";\n  } finally {\n    buttons.forEach(button => button.disabled = false);\n  }\n});\n\nif (project.publicStock) form.requestSubmit();\n";
