// Small copies of product photos (lib/pics.js): cards and product pages get a copy sized for the
// screen, the photo as sent stays for zooming, and browsers may keep a versioned photo for a year.
// `node tests/smallphotos.mjs`
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const sharp = require("sharp");

const PORT = 20000 + Math.floor(Math.random() * 9000), base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(process.env.SCRATCH || os.tmpdir(), "data-"));
fs.mkdirSync(path.join(dir, "uploads"), { recursive: true });
let pass = 0, fail = 0;
const ok = (c, name) => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"} ${name}`); };

// A phone-sized photo (3000 x 4000, noisy so it is big on disk) and a small one.
const noisy = (w, h) => sharp({ create: { width: w, height: h, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 40 } } }).jpeg({ quality: 90 }).toBuffer();
fs.writeFileSync(path.join(dir, "uploads", "big1.jpg"), await noisy(3000, 4000));
fs.writeFileSync(path.join(dir, "uploads", "small1.jpg"), await noisy(600, 800));
const item = (id, image) => ({ id, name: `Coat ${id}`, category: "Jackets", price: 999, status: "available", quantity: 1, image, createdAt: new Date().toISOString() });
fs.writeFileSync(path.join(dir, "products.json"), JSON.stringify([item("big1", "/uploads/big1.jpg"), item("small1", "/uploads/small1.jpg")]));

const server = spawn("node", ["server.js"], { cwd: path.resolve(import.meta.dirname, ".."), env: { ...process.env, PORT, DATA_DIR: dir, OWNER_KEY: "k", WA_TOKEN: "", ANTHROPIC_API_KEY: "" }, stdio: "ignore" });
for (let i = 0; i < 60; i++) { try { await fetch(`${base}/api/products`); break; } catch { await sleep(200); } }
const get = async (u, headers = { Accept: "image/webp,*/*" }) => { const r = await fetch(base + u, { headers }); return { r, buf: Buffer.from(await r.arrayBuffer()) }; };

try {
  const list = await (await fetch(`${base}/api/products`)).json();
  const big = list.find((p) => p.id === "big1");
  ok(big.image === "/uploads/big1.jpg" && /^[a-z0-9]+$/.test(big.pv || ""), "the product keeps its photo's own address and carries a photo version");
  const full = fs.statSync(path.join(dir, "uploads", "big1.jpg")).size;

  const card = await get(`/pic/800/big1.jpg?v=${big.pv}`);
  const cm = await sharp(card.buf).metadata();
  ok(card.r.status === 200 && cm.format === "webp" && cm.width === 800, "card copy is 800 wide");
  ok(card.buf.length < full / 5, `card copy is far smaller than the photo as sent (${Math.round(card.buf.length / 1024)} KB of ${Math.round(full / 1024)} KB)`);
  ok(/max-age=31536000/.test(card.r.headers.get("cache-control")) && /immutable/.test(card.r.headers.get("cache-control")), "a versioned copy may be kept for a year");
  ok((await get("/pic/800/big1.jpg")).r.headers.get("cache-control") === "public, max-age=3600", "without a version it is kept an hour");
  const again = await fetch(`${base}/pic/800/big1.jpg?v=${big.pv}`, { headers: { Accept: "image/webp", "If-None-Match": card.r.headers.get("etag") } });
  ok(again.status === 304, "asking again with the tag gets a short 'unchanged' reply");

  const page = await get(`/pic/1600/big1.jpg?v=${big.pv}`);
  ok((await sharp(page.buf).metadata()).width === 1600, "product page copy is 1600 wide");
  const jpg = await get("/pic/320/big1.jpg", { Accept: "image/jpeg" });
  ok(jpg.r.headers.get("content-type") === "image/jpeg" && (await sharp(jpg.buf).metadata()).width === 320, "a browser that can't show WebP gets a JPEG");
  const small = await get("/pic/1600/small1.jpg");
  ok((await sharp(small.buf).metadata()).width === 600, "a small photo is never blown up");

  const orig = await get(`/uploads/big1.jpg?v=${big.pv}`);
  ok(orig.buf.length === full && /immutable/.test(orig.r.headers.get("cache-control")), "the photo as sent is untouched (for zoom) and kept for a year with its version");

  ok((await get("/pic/999/big1.jpg")).r.status === 404, "an unknown size is refused, not answered with the full photo");
  ok((await get("/pic/800/nope.jpg")).r.status === 404, "a missing photo is a 404");
  ok((await get("/pic/800/..%2Fproducts.json")).r.status === 404, "nothing outside the photos can be asked for");

  // A replaced photo keeps its name: the version changes and the copy is made again.
  await sleep(1100);
  fs.writeFileSync(path.join(dir, "uploads", "big1.jpg"), await noisy(1000, 1000));
  const after = (await (await fetch(`${base}/api/products`)).json()).find((p) => p.id === "big1");
  ok(after.pv !== big.pv, "replacing the photo changes its version");
  const fresh = await get(`/pic/800/big1.jpg?v=${after.pv}`);
  const fm = await sharp(fresh.buf).metadata();
  ok(fm.width === 800 && fm.height === 800, "the copy is made again from the new photo");
  ok(fs.readdirSync(path.join(dir, "pics", "800")).filter((f) => f.startsWith("big1.jpg.") && f.endsWith(".webp")).length === 1, "the old copy is removed");
} finally {
  server.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
