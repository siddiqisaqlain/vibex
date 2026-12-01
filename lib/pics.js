// Small copies of product photos. The owner's photo is kept exactly as sent (zoom still shows it);
// cards and product pages get a copy sized for the screen, made once and kept on disk.
// A 2 MB phone photo becomes about 60 KB on a card, so the shop loads faster and uses far less data.
// If the resizing library is missing or a photo can't be read, make() gives null and the caller
// sends the original instead: the shop never loses a picture because of this file.
const fs = require("fs");
const path = require("path");

let sharp = null;
try {
  sharp = require("sharp");
  sharp.cache(false);      // the copies are on disk; no need to hold pixels in memory
  sharp.concurrency(1);    // small server: one photo at a time
} catch { /* not installed: originals are served */ }

const WIDTHS = [320, 800, 1600];   // small thumbnails, cards, product page
const FORMATS = { webp: "image/webp", jpg: "image/jpeg" };
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(jpe?g|png|webp)$/i;

function create(uploads, cacheDir) {
  const busy = new Map();          // copy being made right now -> its promise, so two visitors share one job
  let line = Promise.resolve();    // jobs run one after another

  const version = (name) => {
    try { const st = fs.statSync(path.join(uploads, name)); return st.isFile() ? Math.round(st.mtimeMs).toString(36) : ""; } catch { return ""; }
  };
  // Version of a photo given its address ("/uploads/abc.jpg"). Changes when the photo is replaced.
  const versionOf = (url) => { const name = path.basename(String(url || "").split("?")[0]); return SAFE_NAME.test(name) ? version(name) : ""; };

  const copyPath = (name, w, fmt, v) => path.join(cacheDir, String(w), `${name}.${v}.${fmt}`);

  function dropOld(name, w, keep) {
    let files; try { files = fs.readdirSync(path.join(cacheDir, String(w))); } catch { return; }
    for (const f of files) if (f.startsWith(`${name}.`) && path.join(cacheDir, String(w), f) !== keep && /\.[a-z0-9]+\.(webp|jpg)$/.test(f.slice(name.length))) {
      const fmtKeep = path.extname(keep), fmtF = path.extname(f);
      if (fmtKeep === fmtF) try { fs.unlinkSync(path.join(cacheDir, String(w), f)); } catch { /* gone */ }
    }
  }

  // Path of the ready copy, or null when the original should be sent instead.
  function make(name, w, fmt = "webp") {
    if (!sharp || !SAFE_NAME.test(name) || !WIDTHS.includes(w) || !FORMATS[fmt]) return Promise.resolve(null);
    const v = version(name);
    if (!v) return Promise.resolve(null);
    const out = copyPath(name, w, fmt, v);
    if (fs.existsSync(out)) return Promise.resolve(out);
    if (busy.has(out)) return busy.get(out);
    const job = line.then(async () => {
      if (fs.existsSync(out)) return out;
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const tmp = `${out}.${process.pid}.tmp`;
      let img = sharp(path.join(uploads, name), { failOn: "none" }).rotate() // turn it the way the phone held it
        .resize({ width: w, height: w * 2, fit: "inside", withoutEnlargement: true });
      img = fmt === "webp" ? img.webp({ quality: 80 }) : img.flatten({ background: "#ffffff" }).jpeg({ quality: 80, mozjpeg: true });
      await img.toFile(tmp);
      fs.renameSync(tmp, out);
      dropOld(name, w, out);
      return out;
    }).catch(() => null).finally(() => busy.delete(out));
    busy.set(out, job);
    line = job;
    return job;
  }

  // Makes the copies ahead of time, so the first visitor doesn't wait for them. Cards and thumbnails
  // for every photo come first (the home page needs them), then the large product-page copies.
  async function warm(urls) {
    if (!sharp) return 0;
    const names = urls.map((u) => path.basename(String(u || "").split("?")[0]));
    let made = 0;
    for (const sizes of [[800, 320], [1600]])
      for (const name of names) for (const w of sizes) if (await make(name, w, "webp")) made++;
    return made;
  }

  // Copies of photos that no longer exist are removed.
  function sweep() {
    for (const w of WIDTHS) {
      let files; try { files = fs.readdirSync(path.join(cacheDir, String(w))); } catch { continue; }
      for (const f of files) {
        const m = /^(.+)\.([a-z0-9]+)\.(webp|jpg)$/.exec(f);
        if (!m || version(m[1]) !== m[2]) try { fs.unlinkSync(path.join(cacheDir, String(w), f)); } catch { /* gone */ }
      }
    }
  }

  return { make, warm, sweep, versionOf, ready: !!sharp };
}

module.exports = { create, WIDTHS, FORMATS };
