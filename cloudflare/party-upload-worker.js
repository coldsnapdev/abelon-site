// Abelon picture uploads: a Cloudflare Worker that saves a portrait or avatar
// into the abelon-site repo. The site itself is static (GitHub Pages), so this
// is the only part that needs a server.
//
// Set two secrets on the Worker (Settings > Variables and Secrets), never in the repo:
//   GITHUB_TOKEN  fine-grained token, Contents: read and write, abelon-site only
//   PARTY_KEYS    JSON of passcodes, e.g. {"jenok":"...","tenok":"...","dm":"..."}
//                 "dm" may upload for any character, and is the only key for the satchel.
const REPO = "coldsnapdev/abelon-site";
const BRANCH = "main";
const KINDS = { portrait: "portrait.jpg", avatar: "avatar.png" };
const MAX_BYTES = 3 * 1024 * 1024;
const ORIGINS = ["https://coldsnapdev.github.io", "https://abelon.netlify.app"];

function cors(req) {
  const o = req.headers.get("origin") || "";
  return {
    "access-control-allow-origin": ORIGINS.includes(o) ? o : ORIGINS[0],
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "vary": "origin",
  };
}

async function ghError(res, doing) {
  let msg = "";
  try { msg = (await res.json()).message || ""; } catch {}
  const hint =
    res.status === 401 ? "the token is wrong or expired" :
    res.status === 403 ? "the token can't write to abelon-site (check its repository access and Contents permission, or approval by the coldsnapdev organisation)" :
    res.status === 404 ? "the token can't see abelon-site (give it access to that repository, with coldsnapdev as resource owner)" :
    "";
  return `GitHub refused ${doing} (${res.status}${msg ? ": " + msg : ""})${hint ? ": " + hint : ""}.`;
}

export default {
  async fetch(req, env) {
    const json = (status, body) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors(req) } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    if (req.method !== "POST") return json(405, { error: "POST only" });

    const token = (env.GITHUB_TOKEN || "").trim().replace(/^Bearer\s+/i, "");
    let keys = {};
    let keysProblem = "";
    if (!env.PARTY_KEYS) keysProblem = "PARTY_KEYS isn't set";
    else {
      try { keys = JSON.parse(env.PARTY_KEYS); } catch { keysProblem = "PARTY_KEYS isn't valid JSON (check for curly quotes)"; }
      if (!keysProblem && (typeof keys !== "object" || !keys || !Object.keys(keys).length)) keysProblem = "PARTY_KEYS is empty";
    }
    const missing = [!token && "GITHUB_TOKEN isn't set", keysProblem].filter(Boolean);
    if (missing.length) return json(500, { error: `Uploads aren't set up yet: ${missing.join("; ")}.` });

    let body;
    try { body = await req.json(); } catch { return json(400, { error: "Bad request" }); }
    const slug = String(body.character || "");
    const kind = String(body.kind || "");
    const pass = String(body.passcode || "");
    const satchel = body.collection === "satchel";
    if (!KINDS[kind]) return json(400, { error: "Unknown image type" });
    if (satchel) {
      if (!/^[a-z0-9-]{1,40}$/.test(slug)) return json(400, { error: "Use letters, numbers and dashes for the name" });
      if (!keys.dm || pass !== keys.dm) return json(403, { error: "Wrong passcode" });
    } else {
      if (!/^[a-z0-9-]{1,32}$/.test(slug) || !(slug in keys) || slug === "dm") return json(400, { error: "Unknown character" });
      if (!((pass && pass === keys[slug]) || (keys.dm && pass === keys.dm))) return json(403, { error: "Wrong passcode" });
    }

    const b64 = String(body.image || "").replace(/^data:[^,]*,/, "");
    let bytes;
    try { bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); } catch { return json(400, { error: "Bad image" }); }
    if (!bytes.length || bytes.length > MAX_BYTES) return json(413, { error: "Image too large" });
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const isPng = PNG.every((v, i) => bytes[i] === v);
    if ((kind === "portrait" && !isJpeg) || (kind === "avatar" && !isPng)) return json(400, { error: "Bad image" });

    const path = `${satchel ? "satchel" : "party"}/${slug}/${KINDS[kind]}`;
    const api = `https://api.github.com/repos/${REPO}/contents/${path}`;
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "abelon-party-upload",
    };
    let sha;
    const cur = await fetch(`${api}?ref=${BRANCH}`, { headers });
    if (cur.ok) sha = (await cur.json()).sha;
    else if (cur.status !== 404) return json(502, { error: await ghError(cur, "reading") });

    const who = !satchel && pass === keys[slug] ? slug : "dm";
    const put = await fetch(api, {
      method: "PUT",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        message: `${satchel ? "Satchel" : "Party"}: ${slug} ${kind} (uploaded by ${who})`,
        content: b64.replace(/\s/g, ""),
        branch: BRANCH,
        ...(sha ? { sha } : {}),
      }),
    });
    if (!put.ok) return json(502, { error: await ghError(put, "saving") });
    const out = await put.json();
    const v = ((out.content && out.content.sha) || "").slice(0, 8);
    const raw = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/${path}`;
    return json(200, { ok: true, url: raw, versioned: `${raw}?v=${v}` });
  },
};
