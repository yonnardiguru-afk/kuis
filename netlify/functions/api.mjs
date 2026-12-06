import { getStore } from "@netlify/blobs";

const J = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const sha = async (t) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const rnd = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
const num = (v, a, b) => Math.min(b, Math.max(a, Math.round(+v) || 0));
const ID = /^[a-z0-9]{6,16}$/;
const MAKS = 400;            // batas jumlah siswa per ujian
const SIMPAN_HARI = 90;      // data ujian dihapus otomatis setelah 90 hari
const MEDIA_MAKS = 4.5e6;    // batas ukuran satu berkas gambar/audio (byte)
const MEDIA_JUMLAH = 60;     // batas jumlah berkas per ujian
const TIPE = new Set(["image/jpeg", "image/png", "image/webp", "audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/ogg", "audio/wav", "audio/x-wav", "audio/webm"]);

async function hapusUjian(st, id) {
  for (const pre of ["hasil/" + id + "/", "media/" + id + "/"]) {
    const { blobs } = await st.list({ prefix: pre });
    for (const x of blobs) await st.delete(x.key);
  }
  await st.delete("ujian/" + id);
}

async function ambilMedia(req, st, p) {
  const m = /^media\/([a-z0-9]{6,16})\/([a-z0-9]{6,16})$/.exec(p);
  if (!m) return J({ e: "tidak ada" }, 404);
  const r = await st.getWithMetadata("media/" + m[1] + "/" + m[2], { type: "arrayBuffer" });
  if (!r) return J({ e: "tidak ada" }, 404);
  const buf = r.data, n = buf.byteLength;
  const h = {
    "content-type": (r.metadata && r.metadata.type) || "application/octet-stream",
    "accept-ranges": "bytes", "x-content-type-options": "nosniff",
    "cache-control": "public, max-age=31536000, immutable",
  };
  const rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") || "");
  if (rg && (rg[1] !== "" || rg[2] !== "")) { // dukung Range agar audio bisa diputar di Safari/iOS
    let a = rg[1] === "" ? Math.max(0, n - +rg[2]) : +rg[1];
    let b = rg[1] === "" || rg[2] === "" ? n - 1 : Math.min(+rg[2], n - 1);
    if (a > b || a >= n) return new Response(null, { status: 416, headers: { "content-range": "bytes */" + n } });
    return new Response(buf.slice(a, b + 1), { status: 206, headers: { ...h, "content-range": `bytes ${a}-${b}/${n}`, "content-length": String(b - a + 1) } });
  }
  return new Response(buf, { headers: { ...h, "content-length": String(n) } });
}

async function unggahMedia(req, st) {
  const mx = req.headers.get("x-mx") || "", tk = req.headers.get("x-tk") || "";
  const ct = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!ID.test(mx) || !TIPE.has(ct)) return J({ e: "jenis berkas tidak didukung" }, 400);
  const ex = await st.get("ujian/" + mx, { type: "json" });
  if (!ex || (await sha(tk)) !== ex.h) return J({ e: "kunci salah" }, 403);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MEDIA_MAKS) return J({ e: "berkas terlalu besar (maks 4,5 MB)" }, 413);
  if ((await st.list({ prefix: "media/" + mx + "/" })).blobs.length >= MEDIA_JUMLAH) return J({ e: "jumlah media penuh" }, 429);
  const id = rnd(10);
  await st.set("media/" + mx + "/" + id, buf, { metadata: { type: ct } });
  return J({ id });
}

export default async (req) => {
  const p = new URL(req.url).pathname.replace(/^\/api\//, "");
  if (p === "ping") return J({ ok: true });
  const st = getStore({ name: "kuisku", consistency: "strong" });
  if (req.method === "GET" && p.startsWith("media/")) return ambilMedia(req, st, p);
  if (req.method !== "POST") return J({ e: "metode" }, 405);
  if (p === "media") return unggahMedia(req, st);

  const raw = await req.text();
  if (raw.length > (p === "daftar" ? 250000 : 60000)) return J({ e: "terlalu besar" }, 413);
  let b;
  try { b = JSON.parse(raw); } catch { return J({ e: "data" }, 400); }
  if (!b || typeof b.id !== "string" || !ID.test(b.id)) return J({ e: "id" }, 400);

  const mk = "ujian/" + b.id, pre = "hasil/" + b.id + "/";

  if (p === "daftar") {
    if (typeof b.tk !== "string" || b.tk.length < 16 || b.tk.length > 64) return J({ e: "kunci" }, 400);
    const h = await sha(b.tk), lama = await st.get(mk, { type: "json" });
    if (lama && lama.h !== h) return J({ e: "sudah ada" }, 409);
    if (!lama) { // pembersihan data lama (UU PDP: jangan simpan lebih lama dari perlu)
      try {
        const tua = (await st.list({ prefix: "ujian/" })).blobs.slice(0, 40);
        for (const { key } of tua) {
          const e = await st.get(key, { type: "json" });
          if (e && Date.now() - e.t > SIMPAN_HARI * 864e5) await hapusUjian(st, key.slice(6));
        }
      } catch {}
    }
    const d = b.d && typeof b.d === "object" && Array.isArray(b.d.s) && JSON.stringify(b.d).length < 200000 ? b.d : null;
    await st.setJSON(mk, { h, t: Date.now(), d: d || (lama && lama.d) || null });
    if (typeof b.mx === "string" && b.mx !== b.id && ID.test(b.mx)) { // perpanjang umur media ujian asal
      const o = await st.get("ujian/" + b.mx, { type: "json" });
      if (o) { o.t = Date.now(); await st.setJSON("ujian/" + b.mx, o); }
    }
    return J({ ok: 1 });
  }

  const ex = await st.get(mk, { type: "json" });
  if (!ex) return J({ e: "ujian tidak terdaftar" }, 404);
  if (p === "buka") return ex.d ? J({ d: ex.d }) : J({ e: "tidak ada" }, 404);

  if (p === "kirim") {
    const nama = String(b.nama || "").replace(/[|\n\r]/g, " ").trim().slice(0, 60);
    if (!nama) return J({ e: "nama" }, 400);
    const k = pre + (await sha(nama.toLowerCase())).slice(0, 20);
    const nl = b.nl == null ? null : num(b.nl, 0, 100);

    if (b.jenis === "rem") {
      const lama = await st.get(k, { type: "json" });
      if (!lama) return J({ e: "belum ada hasil awal" }, 404);
      lama.rem = nl;
      await st.setJSON(k, lama);
      return J({ ok: 1 });
    }
    if (await st.get(k)) return J({ ok: 1, dup: 1 }); // nama yang sama: kiriman pertama yang dipakai
    if ((await st.list({ prefix: pre })).blobs.length >= MAKS) return J({ e: "penuh" }, 429);

    const es = {};
    for (const [i, v] of Object.entries(b.es && typeof b.es === "object" ? b.es : {}).slice(0, 20))
      if (/^\d{1,3}$/.test(i)) es[i] = String(v).slice(0, 1000);
    await st.setJSON(k, {
      n: nama, nl, m: num(b.m, 0, 999), p: num(b.p, 0, 999),
      j: String(b.j || "").replace(/[^A-E~-]/g, "").slice(0, 200), es, t: Date.now(),
    });
    return J({ ok: 1 });
  }

  if (p === "ambil" || p === "hapus") {
    if ((await sha(String(b.tk || ""))) !== ex.h) return J({ e: "kunci salah" }, 403);
    if (p === "hapus") { await hapusUjian(st, b.id); return J({ ok: 1 }); }
    const { blobs } = await st.list({ prefix: pre });
    const h = [];
    for (let i = 0; i < blobs.length; i += 25)
      h.push(...(await Promise.all(blobs.slice(i, i + 25).map((x) => st.get(x.key, { type: "json" })))).filter(Boolean));
    h.sort((a, c) => a.t - c.t);
    return J({ h });
  }
  return J({ e: "tidak ada" }, 404);
};

export const config = { path: ["/api/ping", "/api/daftar", "/api/kirim", "/api/ambil", "/api/hapus", "/api/buka", "/api/media", "/api/media/*"] };
