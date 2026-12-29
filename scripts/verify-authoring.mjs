/**
 * Exercises the authoring routes against a real MongoDB and an S3-compatible
 * store, with authoring switched on: the editor page, the editor's AJAX gate,
 * temporary uploads, save, allocate and delete, all with capability tokens
 * signed here in place of Conductor.
 *
 * A manual gate like verify-content-storage, because it needs local services:
 *
 *   docker run -d --name h5p-mongo -p 47017:27017 mongo:7
 *   docker run -d --name h5p-minio -p 9100:9000 \
 *     -e MINIO_ROOT_USER=minioadmin -e MINIO_ROOT_PASSWORD=minioadmin \
 *     minio/minio server /data
 *   npm run verify:authoring
 *
 * It needs no internet access: the test content type is installed from a
 * temporary directory, not from the H5P hub. Everything it creates lives in a
 * throwaway database and throwaway buckets, removed at the end.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { S3, CreateBucketCommand, DeleteBucketCommand, ListObjectsV2Command, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { MongoClient } from "mongodb";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const MONGO_URL = process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:47017";
const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT || "http://127.0.0.1:9100";
const S3_KEY = process.env.TEST_S3_ACCESS_KEY_ID || "minioadmin";
const S3_SECRET = process.env.TEST_S3_SECRET_ACCESS_KEY || "minioadmin";
const RUN = `verify-authoring-${Date.now()}`;
const CONDUCTOR = "https://conductor.example.test";
// Wildcard first, as production lists it: a pattern ahead of the exact origin
// once made the editor's first postMessage throw and the handshake never start.
const CAMPUSES = "https://*.campus.example.test";

const keys = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
const jwk = { ...(await exportJWK(keys.publicKey)), kid: "verify-1" };

// The service reads configuration once, at import, so set it all first.
Object.assign(process.env, {
  MONGODB_URL: MONGO_URL,
  MONGODB_DB: RUN,
  S3_CONTENT_BUCKET: `${RUN}-content`,
  S3_LIBRARY_BUCKET: `${RUN}-libraries`,
  S3_TEMPORARY_BUCKET: `${RUN}-temp`,
  AWS_S3_ENDPOINT: S3_ENDPOINT,
  AWS_REGION: "us-east-1",
  AWS_ACCESS_KEY_ID: S3_KEY,
  AWS_SECRET_ACCESS_KEY: S3_SECRET,
  BASE_URL: "https://verify.example.test",
  ALLOWED_EMBED_PARENT_ORIGINS: "https://parent.example.test",
  EMBED_FRAME_ANCESTORS: "https://*.example.test",
  EMBED_ADAPT_REFERRERS: "https://adapt.example.test",
  EMBED_TRUSTED_PARENT_HOSTS: "trusted.example.test",
  AUTHORING_ENABLED: "true",
  PRIVATE_CONTENT_ENFORCED: "true",
  CAPABILITY_TOKEN_PUBLIC_KEYS: JSON.stringify({ keys: [jwk] }),
  EDITOR_PARENT_ORIGINS: `${CAMPUSES},${CONDUCTOR}`,
  LOG_LEVEL: process.env.LOG_LEVEL || "silent",
});

const s3 = new S3({ endpoint: S3_ENDPOINT, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: S3_KEY, secretAccessKey: S3_SECRET } });
for (const b of ["content", "libraries", "temp"]) await s3.send(new CreateBucketCommand({ Bucket: `${RUN}-${b}` }));

const { buildH5P } = await import("../dist/h5p.js");
const { createApp } = await import("../dist/app.js");
const stack = await buildH5P();

// A minimal content type, installed the way an admin's install would.
const libDir = fs.mkdtempSync(path.join(os.tmpdir(), "h5p-verify-lib-"));
fs.writeFileSync(path.join(libDir, "library.json"), JSON.stringify({
  title: "Verify Text", machineName: "H5P.VerifyText", majorVersion: 1, minorVersion: 0, patchVersion: 0,
  runnable: 1, embedTypes: ["iframe"], preloadedJs: [{ path: "text.js" }],
}));
fs.writeFileSync(path.join(libDir, "semantics.json"), JSON.stringify([
  { name: "text", type: "text", label: "Text" },
  { name: "image", type: "image", label: "Image", optional: true },
]));
fs.writeFileSync(path.join(libDir, "text.js"), "H5P.VerifyText = function () {};");
await stack.editor.libraryManager.installFromDirectory(libDir, false);
fs.rmSync(libDir, { recursive: true, force: true });

const server = createApp(stack).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? "  (" + detail + ")" : ""}`);
  if (!ok) failures += 1;
}

const now = () => Math.floor(Date.now() / 1000);
function token(act, cid, sub = "11111111-1111-4111-8111-111111111111", extra = {}) {
  const claims = { act, jti: crypto.randomUUID(), ...(cid !== undefined ? { cid: String(cid) } : {}), ...extra };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: jwk.kid })
    .setIssuer("conductor").setAudience("h5p-service").setSubject(sub)
    .setIssuedAt(now()).setExpirationTime(now() + 900)
    .sign(keys.privateKey);
}
const auth = async (act, cid) => ({ authorization: `Bearer ${await token(act, cid)}` });
const service = async (act, cid, extra) => ({ authorization: `Bearer ${await token(act, cid, "conductor-service", extra)}` });
async function call(method, url, { headers = {}, json, body } = {}) {
  const init = { method, headers: { ...headers } };
  if (json !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(json);
  } else if (body !== undefined) init.body = body;
  const res = await fetch(base + url, init);
  const text = await res.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, headers: res.headers, body: parsed };
}
function integrationOf(html, contentId) {
  const marker = "window.H5PIntegration = ";
  const start = html.indexOf(marker) + marker.length;
  return JSON.parse(html.slice(start, html.indexOf(";</script>", start)));
}

// ---------------------------------------------------------- editor page
let r = await call("GET", "/h5p/new/edit");
check("new-activity editor page is served without a token", r.status === 200);
check("only Conductor may frame the editor", r.headers.get("content-security-policy") === `frame-ancestors ${CAMPUSES} ${CONDUCTOR}`, r.headers.get("content-security-policy"));
check("the editor page is never cached", r.headers.get("cache-control") === "no-store");
const pageIntegration = integrationOf(r.body);
check("the token wrapper is the inner iframe's first script", pageIntegration.editor.assets.js[0] === "/h5p/editor-auth.js");
check("the token wrapper also loads in the page itself", r.body.includes('<script src="/h5p/editor-auth.js"></script>'));
check("the page knows Conductor's origin for messages", r.body.includes(`"parentOrigins":["${CAMPUSES}","${CONDUCTOR}"]`));
r = await call("GET", "/h5p/99999/edit");
check("the editor page for unknown content is a 404", r.status === 404);
r = await call("GET", "/h5p/editor-page.js");
check("the editor protocol script is served", r.status === 200 && String(r.body).includes('type: "ready"'));

/**
 * Runs editor-page.js against a stand-in parent that throws on an invalid
 * target origin, as browsers do, and records where each message went.
 */
function runEditorPage(script, { ancestor, referrer }) {
  const posted = [];
  const listeners = [];
  const parent = {
    postMessage(message, target) {
      let origin;
      try {
        origin = new URL(target).origin;
        if (origin.includes("*")) throw new Error();
      } catch {
        throw new SyntaxError(`Invalid target origin '${target}'`);
      }
      posted.push({ type: message.type, target: origin });
    },
  };
  const win = {
    __LIBRETEXTS_EDITOR__: { parentOrigins: [CAMPUSES, CONDUCTOR], contentId: "1" },
    __LIBRETEXTS_PARENT__: parent,
    location: { ancestorOrigins: ancestor ? [ancestor] : undefined },
    addEventListener: (type, fn) => type === "message" && listeners.push(fn),
  };
  win.window = win;
  let thrown = null;
  try {
    vm.runInContext(script, vm.createContext({ window: win, document: { referrer: referrer ?? "" }, URL, atob, setTimeout, clearTimeout, setInterval, clearInterval }));
  } catch (err) {
    thrown = err;
  }
  const deliver = (origin, data) => listeners.forEach((fn) => fn({ origin, data }));
  return { posted, thrown, deliver };
}
const editorScript = String(r.body);
let page = runEditorPage(editorScript, { ancestor: CONDUCTOR });
check("a wildcard parent origin does not stop the editor script", page.thrown === null, page.thrown?.message);
check("ready reaches Conductor past a wildcard entry", page.posted.some((m) => m.type === "ready" && m.target === CONDUCTOR), JSON.stringify(page.posted));
check("no message is aimed at a wildcard", page.posted.every((m) => !m.target.includes("*")));
const campus = "https://east.campus.example.test";
page = runEditorPage(editorScript, { ancestor: campus });
check("ready reaches a campus parent named by ancestorOrigins", page.posted.some((m) => m.type === "ready" && m.target === campus));
page = runEditorPage(editorScript, { referrer: `${campus}/h5p/1/edit` });
check("ready reaches a campus parent named by the referrer", page.posted.some((m) => m.type === "ready" && m.target === campus));
page = runEditorPage(editorScript, { ancestor: "https://elsewhere.example.test" });
check("an unlisted framer is not announced to", page.posted.every((m) => m.target !== "https://elsewhere.example.test"));
const before = page.posted.length;
page.deliver("https://campus.example.test.evil.test", { type: "save", requestId: "x" });
page.deliver("https://evilcampus.example.test", { type: "save", requestId: "x" });
check("lookalike origins are ignored", page.posted.length === before);
page.deliver(campus, { type: "save", requestId: "y" });
check("a campus origin matching the pattern is answered", page.posted.some((m) => m.type === "save-failed" && m.target === campus));

const { requiredOriginPatternList } = await import("../dist/config/env.js");
const patternFor = (value) => {
  process.env.VERIFY_ORIGIN_PATTERN = value;
  try {
    return requiredOriginPatternList("VERIFY_ORIGIN_PATTERN");
  } catch {
    return null;
  } finally {
    delete process.env.VERIFY_ORIGIN_PATTERN;
  }
};
check("a leading-label wildcard is accepted", JSON.stringify(patternFor(`${CAMPUSES},${CONDUCTOR}`)) === JSON.stringify([CAMPUSES, CONDUCTOR]));
check("a wildcard inside a label is refused", patternFor("https://a*b.example.test") === null);
check("a wildcard past the first label is refused", patternFor("https://east.*.example.test") === null);

// ---------------------------------------------------------- allocate
r = await call("POST", "/h5p/service/allocate");
check("allocate without a token is a 401", r.status === 401);
r = await call("POST", "/h5p/service/allocate", { headers: await auth(["edit"], 5) });
check("allocate with an edit token is a 403", r.status === 403);
r = await call("POST", "/h5p/service/allocate", { headers: await service(["allocate"]) });
const contentId = r.body.contentId;
check("allocate returns a new numeric id", r.status === 201 && /^\d+$/.test(contentId), JSON.stringify(r.body));
const second = (await call("POST", "/h5p/service/allocate", { headers: await service(["allocate"]) })).body.contentId;
check("ids are never handed out twice", Number(second) === Number(contentId) + 1, `${contentId} then ${second}`);

// ---------------------------------------------------------- editor AJAX gate
r = await call("GET", "/h5p/ajax?action=libraries");
check("the editor's AJAX endpoint refuses anonymous calls", r.status === 401);
const big = "x".repeat(3 * 1024 * 1024);
r = await call("POST", "/h5p/ajax?action=libraries", { body: big, headers: { "content-type": "application/json" } });
check("an anonymous large body is refused before it is parsed", r.status === 401, `got ${r.status}`);
r = await call("GET", "/h5p/ajax?action=libraries&machineName=H5P.VerifyText&majorVersion=1&minorVersion=0", { headers: await auth(["edit"], contentId) });
check("the editor can load an installed content type", r.status === 200 && JSON.stringify(r.body).includes("semantics"), `got ${r.status}`);

// ---------------------------------------------------------- temporary upload
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360f8cfc0f01f0005000201" + "a5f3c5d70000000049454e44ae426082", "hex");
const form = () => {
  const f = new FormData();
  f.append("field", JSON.stringify({ name: "image", type: "image" }));
  f.append("contentId", String(contentId));
  f.append("file", new Blob([png], { type: "image/png" }), "pixel.png");
  return f;
};
r = await call("POST", "/h5p/ajax?action=files", { body: form() });
check("an anonymous upload is refused", r.status === 401);
r = await call("POST", "/h5p/ajax?action=files", { body: form(), headers: await auth(["edit"], contentId) });
const tempPath = r.body?.path;
check("an author can upload a temporary file", r.status === 200 && typeof tempPath === "string", JSON.stringify(r.body).slice(0, 120));
r = await call("GET", `/h5p/temp-files/${String(tempPath).replace(/#tmp$/, "")}`);
check("the unsaved upload can be previewed without a token", r.status === 200, `got ${r.status}`);

// ---------------------------------------------------------- save
const saveBody = (text, extra = {}) => ({
  library: "H5P.VerifyText 1.0",
  params: {
    params: { text, image: { path: tempPath, mime: "image/png" } },
    metadata: { title: "Verify activity", license: "CC BY", licenseVersion: "4.0", defaultLanguage: "en" },
  },
  ...extra,
});
r = await call("POST", `/h5p/${contentId}/save`, { json: saveBody("hello") });
check("save without a token is a 401", r.status === 401);
r = await call("POST", `/h5p/${contentId}/save`, { json: saveBody("hello"), headers: await auth(["edit"], Number(contentId) + 50) });
check("save with a token for another activity is a 403", r.status === 403);
r = await call("POST", `/h5p/${contentId}/save`, { json: saveBody("hello"), headers: await auth(["create"]) });
check("save with a create token is a 403", r.status === 403);
r = await call("POST", `/h5p/${contentId}/save`, { json: saveBody("hello", { displayOptions: { frame: true } }), headers: await auth(["edit"], contentId) });
check("incomplete display options are a 400", r.status === 400);
r = await call("POST", `/h5p/${contentId}/save`, {
  json: saveBody(big, { displayOptions: { frame: true, download: false, embed: true, copyright: true } }),
  headers: await auth(["edit"], contentId),
});
check("a first save into an allocated id succeeds, above the 2 MB global limit", r.status === 200 && r.body.contentId === contentId, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
check("save returns the metadata Conductor needs", r.body.title === "Verify activity" && r.body.license === "CC BY" && r.body.library === "H5P.VerifyText 1.0" && r.body.libraryTitle === "Verify Text");
check("save returns the stored display options", JSON.stringify(r.body.displayOptions) === JSON.stringify({ frame: true, download: false, embed: true, copyright: true }));

const files = await s3.send(new ListObjectsV2Command({ Bucket: `${RUN}-content`, Prefix: `${contentId}/` }));
check("the uploaded image moved into the activity's own folder", (files.Contents ?? []).some((o) => o.Key.startsWith(`${contentId}/images/`)), (files.Contents ?? []).map((o) => o.Key).join(", "));

// ---------------------------------------------------------- private content
// A first save leaves the content private until Conductor says otherwise.
check("a first save leaves the content private", await stack.contentStorage.isPrivate(contentId));
const unknownEmbed = await call("GET", "/h5p/99999/embed");
r = await call("GET", `/h5p/${contentId}/embed`);
check("anonymous cannot embed private content", r.status === 404 && r.body === unknownEmbed.body);
r = await call("GET", `/h5p/${contentId}/embed?token=${await token(["view"], contentId)}`);
check("a view token in the URL opens the embed", r.status === 200 && r.body.includes("H5PIntegration"), `got ${r.status}`);
check("an embed opened by token is never cached", r.headers.get("cache-control") === "no-store");
check("an embed opened by token sends no referrer", r.headers.get("referrer-policy") === "no-referrer");
r = await call("GET", `/h5p/${contentId}/embed?token=${await token(["view"], Number(contentId) + 50)}`);
check("a view token for another id does not open the embed", r.status === 404);
r = await call("GET", `/h5p/${contentId}/embed?token=${await token(["delete"], contentId)}`);
check("a delete token does not open the embed", r.status === 404);
r = await call("GET", `/h5p/params/${contentId}`);
check("anonymous cannot read private parameters", r.status === 404, `got ${r.status}`);
r = await call("GET", `/h5p/params/${contentId}`, { headers: await auth(["view"], contentId) });
check("a view token reads private parameters", r.status === 200 && r.body?.params?.params?.text !== undefined, `got ${r.status}`);
r = await call("GET", `/h5p/params/${contentId}?token=${await token(["view"], contentId)}`);
check("parameters ignore a token in the URL", r.status === 404, `got ${r.status}`);
r = await call("GET", `/h5p/download/${contentId}`);
check("anonymous cannot download private content", r.status === 404, `got ${r.status}`);
r = await call("GET", `/h5p/download/${contentId}`, { headers: await auth(["view"], contentId) });
check("a view token downloads private content", r.status === 200, `got ${r.status}`);
const imageKey = (files.Contents ?? []).find((o) => o.Key.startsWith(`${contentId}/images/`))?.Key;
r = await call("GET", `/h5p/content/${imageKey}`);
check("content files stay public by design", r.status === 200, `got ${r.status}`);

r = await call("PUT", `/h5p/service/content/${contentId}/visibility`, { json: { private: false } });
check("setting visibility without a token is a 401", r.status === 401);
r = await call("PUT", `/h5p/service/content/${contentId}/visibility`, { json: { private: false }, headers: await auth(["edit"], contentId) });
check("setting visibility with an edit token is a 403", r.status === 403);
r = await call("PUT", `/h5p/service/content/${contentId}/visibility`, { json: { private: false }, headers: await service(["visibility"], Number(contentId) + 50) });
check("setting visibility with a token for another id is a 403", r.status === 403);
r = await call("PUT", `/h5p/service/content/${contentId}/visibility`, { json: { private: "no" }, headers: await service(["visibility"], contentId) });
check("a non-boolean visibility is a 400", r.status === 400);
r = await call("PUT", "/h5p/service/content/99999/visibility", { json: { private: true }, headers: await service(["visibility"], 99999) });
check("setting visibility on unknown content is a 404", r.status === 404);
r = await call("PUT", `/h5p/service/content/${contentId}/visibility`, { json: { private: false }, headers: await service(["visibility"], contentId) });
check("a visibility token makes the content public", r.status === 204 && !(await stack.contentStorage.isPrivate(contentId)));

r = await call("GET", `/h5p/${contentId}/embed`);
const embedOptions = integrationOf(r.body).contents[`cid-${contentId}`].displayOptions;
check("the embed shows the saved activity", r.status === 200);
check("a public embed sets no cache or referrer headers", r.headers.get("cache-control") === null && r.headers.get("referrer-policy") === null);
check("the embed applies the author's display options", embedOptions.export === false && embedOptions.embed === true && embedOptions.copyright === true, JSON.stringify(embedOptions));

r = await call("POST", `/h5p/${contentId}/save`, { json: saveBody("edited"), headers: await auth(["edit"], contentId) });
check("a later save without display options keeps them", r.status === 200 && r.body.displayOptions.download === false);
check("a later save keeps the content public", !(await stack.contentStorage.isPrivate(contentId)));

// ---------------------------------------------------------- reconcile
r = await call("GET", "/h5p/service/private-content", { headers: await service(["visibility"], contentId) });
check("a version read with a token for one id is a 403", r.status === 403);
r = await call("GET", "/h5p/service/private-content", { headers: await service(["visibility"]) });
check("the visibility version is readable", r.status === 200 && Number.isSafeInteger(r.body.version), JSON.stringify(r.body));
let version = r.body.version;
r = await call("PUT", "/h5p/service/private-content", { json: { contentIds: [contentId], version }, headers: await service(["visibility"], contentId) });
check("a reconcile with a token for one id is a 403", r.status === 403);
r = await call("PUT", "/h5p/service/private-content", { json: { contentIds: ["12 "], version }, headers: await service(["visibility"]) });
check("a reconcile with a malformed id is a 400", r.status === 400);
r = await call("PUT", "/h5p/service/private-content", { json: { contentIds: [] }, headers: await service(["visibility"]) });
check("a reconcile without a version is a 400", r.status === 400);
await stack.contentStorage.setPrivate(contentId, false); // a push landing mid-reconcile
r = await call("PUT", "/h5p/service/private-content", { json: { contentIds: [Number(contentId), 99999], version }, headers: await service(["visibility"]) });
check("a reconcile skips content pushed after its version", r.status === 200 && r.body.marked === 0 && !(await stack.contentStorage.isPrivate(contentId)), JSON.stringify(r.body));
version = (await call("GET", "/h5p/service/private-content", { headers: await service(["visibility"]) })).body.version;
r = await call("PUT", "/h5p/service/private-content", { json: { contentIds: [Number(contentId), 99999], version }, headers: await service(["visibility"]) });
check(
  "a reconcile marks listed content and reports unknown ids",
  r.status === 200 && r.body.marked === 1 && JSON.stringify(r.body.unknown) === '["99999"]' && (await stack.contentStorage.isPrivate(contentId)),
  JSON.stringify(r.body)
);
r = await call("PUT", "/h5p/service/private-content", { json: { contentIds: [], version }, headers: await service(["visibility"]) });
check("a reconcile clears content no longer listed", r.status === 200 && r.body.cleared === 1 && !(await stack.contentStorage.isPrivate(contentId)), JSON.stringify(r.body));
r = await call("GET", `/h5p/${contentId}/edit`);
check("the editor page for saved content is served", r.status === 200);
check("the editor page carries the stored display options", r.body.includes('"displayOptions":{"frame":true,"download":false,"embed":true,"copyright":true}'));
check("the editor opens its filtered parameters route", r.body.includes(`"paramsUrl":"/h5p/${contentId}/edit/params"`));

// ---------------------------------------------------------- editor parameters
// Migrated content as Studio stored it: a path naming another activity's
// folder, an unsaved-upload suffix, and an empty library slot.
const raw = new MongoClient(MONGO_URL);
await raw.connect();
await raw.db(RUN).collection("h5p_content").updateOne(
  { _id: String(contentId) },
  { $set: { parameters: { text: "migrated", image: { path: "../content/21078/images/a.png#tmp", mime: "image/png" }, media: { type: { params: {} } } } } }
);
await raw.close();
r = await call("GET", `/h5p/${contentId}/edit/params`);
check("editor parameters without a token are a 401", r.status === 401);
r = await call("GET", `/h5p/${contentId}/edit/params`, { headers: await auth(["edit"], Number(contentId) + 50) });
check("editor parameters with a token for another activity are a 403", r.status === 403);
r = await call("GET", `/h5p/${contentId}/edit/params`, { headers: await auth(["edit"], contentId) });
const opened = r.body?.params?.params;
check("the editor gets parameters with a library", r.status === 200 && r.body.library === "H5P.VerifyText 1.0", `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
check("the editor sees the activity's own copy of a file", opened?.image?.path === "images/a.png", opened?.image?.path);
check("the editor never sees an empty library slot", opened && opened.media?.type === undefined, JSON.stringify(opened?.media));
check("the editor parameters are never cached", r.headers.get("cache-control") === "no-store");
r = await call("GET", `/h5p/params/${contentId}`);
check("Lumi's own parameters route stays unfiltered", r.body?.params?.params?.image?.path === "../content/21078/images/a.png#tmp", JSON.stringify(r.body).slice(0, 160));

const failedId = (await call("POST", "/h5p/service/allocate", { headers: await service(["allocate"]) })).body.contentId;
r = await call("POST", `/h5p/${failedId}/save`, {
  json: { ...saveBody("x"), library: "H5P.NotInstalled 1.0" },
  headers: await auth(["edit"], failedId),
});
check("a first save that fails is an error", r.status >= 400, `got ${r.status}`);
check("a failed first save leaves no placeholder behind", !(await stack.contentStorage.contentExists(failedId)));

// ---------------------------------------------------------- libraries
r = await call("POST", "/h5p/ajax?action=library-install&id=H5P.Accordion", { headers: await auth(["edit"], contentId) });
const installed = await stack.editor.libraryManager.listInstalledLibraries();
check("an author cannot install a library", r.status >= 400 && !installed["H5P.Accordion"], `got ${r.status}`);

// ---------------------------------------------------------- clone
const cloneId = (await call("POST", "/h5p/service/allocate", { headers: await service(["allocate"]) })).body.contentId;
r = await call("POST", `/h5p/service/content/${cloneId}/clone`, { headers: await auth(["edit"], cloneId) });
check("clone with an edit token is a 403", r.status === 403);
r = await call("POST", `/h5p/service/content/${cloneId}/clone`, { headers: await service(["clone"], Number(cloneId) + 1, { src: contentId }) });
check("clone with a token for another id is a 403", r.status === 403);
r = await call("POST", `/h5p/service/content/${cloneId}/clone`, { headers: await service(["clone"], cloneId, { src: 99999 }) });
check("cloning unknown content is a 404 and leaves nothing", r.status === 404 && !(await stack.contentStorage.contentExists(cloneId)));
r = await call("POST", `/h5p/service/content/${cloneId}/clone`, { json: { title: "" }, headers: await service(["clone"], cloneId, { src: contentId }) });
check("an empty clone title is a 400", r.status === 400);
r = await call("POST", `/h5p/service/content/${cloneId}/clone`, { json: { title: "Verify activity (CLONE)" }, headers: await service(["clone"], cloneId, { src: contentId }) });
check("a clone token copies content into the allocated id", r.status === 201 && r.body.contentId === cloneId, `${r.status} ${JSON.stringify(r.body)}`);
check("the clone takes the new title", (await stack.contentStorage.getMetadata(cloneId)).title === "Verify activity (CLONE)");
check("the clone starts private", await stack.contentStorage.isPrivate(cloneId));
check("the clone keeps the raw parameters", (await stack.contentStorage.getParameters(cloneId))?.image?.path === "../content/21078/images/a.png#tmp");
check("the clone keeps the display options", (await stack.contentStorage.getDisabledFeatures(cloneId)) === (await stack.contentStorage.getDisabledFeatures(contentId)));
const keysUnder = async (id) => ((await s3.send(new ListObjectsV2Command({ Bucket: `${RUN}-content`, Prefix: `${id}/` }))).Contents ?? []).map((o) => o.Key.slice(`${id}/`.length)).sort();
const srcFiles = await keysUnder(contentId);
check("the clone has a copy of every file", srcFiles.length > 0 && JSON.stringify(await keysUnder(cloneId)) === JSON.stringify(srcFiles), (await keysUnder(cloneId)).join(", "));
r = await call("POST", `/h5p/service/content/${cloneId}/clone`, { headers: await service(["clone"], cloneId, { src: contentId }) });
check("cloning into an id that holds content is a 409", r.status === 409);
r = await call("DELETE", `/h5p/service/content/${cloneId}`, { headers: await service(["delete"], cloneId) });
check("deleting the clone leaves the source's files", r.status === 204 && JSON.stringify(await keysUnder(contentId)) === JSON.stringify(srcFiles));

// ---------------------------------------------------------- delete
r = await call("DELETE", `/h5p/service/content/${contentId}`, { headers: await service(["delete"], Number(contentId) + 1) });
check("delete with a token for another id is a 403", r.status === 403);
r = await call("DELETE", `/h5p/service/content/${contentId}`, { headers: await auth(["edit"], contentId) });
check("delete with an edit token is a 403", r.status === 403);
r = await call("DELETE", `/h5p/service/content/${contentId}`, { headers: await service(["delete"], contentId) });
check("delete with a delete token for that id succeeds", r.status === 204);
r = await call("GET", `/h5p/${contentId}/embed`);
check("the deleted activity no longer embeds", r.status === 404);
const after = await s3.send(new ListObjectsV2Command({ Bucket: `${RUN}-content`, Prefix: `${contentId}/` }));
check("its files are gone from S3", (after.Contents ?? []).length === 0);
r = await call("DELETE", `/h5p/service/content/${contentId}`, { headers: await service(["delete"], contentId) });
check("deleting it again is a 404", r.status === 404);

// ---------------------------------------------------------- cleanup
server.close();
const mongo = new MongoClient(MONGO_URL);
await mongo.connect();
await mongo.db(RUN).dropDatabase();
await mongo.close();
for (const b of ["content", "libraries", "temp"]) {
  const Bucket = `${RUN}-${b}`;
  for (;;) {
    const list = await s3.send(new ListObjectsV2Command({ Bucket }));
    if (!list.Contents?.length) break;
    await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: list.Contents.map((o) => ({ Key: o.Key })) } }));
  }
  await s3.send(new DeleteBucketCommand({ Bucket }));
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;
// The H5P stack keeps its Mongo connection open; exit once output is flushed.
setTimeout(() => process.exit(process.exitCode), 200).unref();
