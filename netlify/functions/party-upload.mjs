// Saves a party member's portrait or avatar into the abelon-site repo.
// Needs two Netlify environment variables (never in the repo):
//   GITHUB_TOKEN  fine-grained token, Contents: read and write, abelon-site only
//   PARTY_KEYS    JSON of passcodes, e.g. {"jenok":"...","tenok":"...","dm":"..."}
//                 "dm" may upload for any character.
const REPO = "coldsnapdev/abelon-site";
const BRANCH = "main";
const KINDS = { portrait: "portrait.jpg", avatar: "avatar.png" };
const MAX_BYTES = 3 * 1024 * 1024;

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const token = process.env.GITHUB_TOKEN;
  const rawKeys = process.env.PARTY_KEYS;
  let keys = {};
  let keysProblem = "";
  if (!rawKeys) keysProblem = "PARTY_KEYS isn't set";
  else {
    try { keys = JSON.parse(rawKeys); } catch { keysProblem = "PARTY_KEYS isn't valid JSON (check for curly quotes)"; }
    if (!keysProblem && (typeof keys !== "object" || !keys || !Object.keys(keys).length)) keysProblem = "PARTY_KEYS is empty";
  }
  const missing = [!token && "GITHUB_TOKEN isn't set", keysProblem].filter(Boolean);
  if (missing.length) return json(500, { error: `Uploads aren't set up yet: ${missing.join("; ")}.` });

  let body;
  try { body = await req.json(); } catch { return json(400, { error: "Bad request" }); }
  const slug = String(body.character || "");
  const kind = String(body.kind || "");
  const pass = String(body.passcode || "");
  // "satchel": Simon's own characters from other games. Any name, DM passcode only.
  const satchel = body.collection === "satchel";
  if (!KINDS[kind]) return json(400, { error: "Unknown image type" });
  if (satchel) {
    if (!/^[a-z0-9-]{1,40}$/.test(slug)) return json(400, { error: "Use letters, numbers and dashes for the name" });
    if (!keys.dm || pass !== keys.dm) return json(403, { error: "Wrong passcode" });
  } else {
    if (!/^[a-z0-9-]{1,32}$/.test(slug) || !(slug in keys) || slug === "dm") return json(400, { error: "Unknown character" });
    const okPass = (pass && pass === keys[slug]) || (keys.dm && pass === keys.dm);
    if (!okPass) return json(403, { error: "Wrong passcode" });
  }

  const b64 = String(body.image || "").replace(/^data:[^,]*,/, "");
  let bytes;
  try { bytes = Buffer.from(b64, "base64"); } catch { return json(400, { error: "Bad image" }); }
  if (!bytes.length || bytes.length > MAX_BYTES) return json(413, { error: "Image too large" });
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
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
  else if (cur.status !== 404) return json(502, { error: "Couldn't reach GitHub" });

  const who = !satchel && pass === keys[slug] ? slug : "dm";
  const put = await fetch(api, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      message: `${satchel ? "Satchel" : "Party"}: ${slug} ${kind} (uploaded by ${who})`,
      content: bytes.toString("base64"),
      branch: BRANCH,
      ...(sha ? { sha } : {}),
    }),
  });
  if (!put.ok) return json(502, { error: "Couldn't save to GitHub" });
  const out = await put.json();
  const v = (out.content && out.content.sha || "").slice(0, 8);
  const raw = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/${path}`;
  return json(200, { ok: true, url: raw, versioned: `${raw}?v=${v}` });
};

export const config = { path: "/api/party-upload" };
