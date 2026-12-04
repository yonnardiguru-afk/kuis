import { getStore } from "@netlify/blobs";

const J = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const sha = async (t) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const num = (v, a, b) => Math.min(b, Math.max(a, Math.round(+v) || 0));
const MAKS = 400;          // batas jumlah siswa per ujian
const SIMPAN_HARI = 90;    // data ujian dihapus otomatis setelah 90 hari

async function hapusUjian(st, id) {
  const { blobs } = await st.list({ prefix: "hasil/" + id + "/" });
  for (const x of blobs) await st.delete(x.key);
  await st.delete("ujian/" + id);
}

export default async (req) => {
  const p = new URL(req.url).pathname.replace(/^\/api\//, "");
  if (p === "ping") return J({ ok: true });
  if (req.method !== "POST") return J({ e: "metode" }, 405);

  const raw = await req.text();
  if (raw.length > (p === "daftar" ? 250000 : 60000)) return J({ e: "terlalu besar" }, 413);
  let b;
  try { b = JSON.parse(raw); } catch { return J({ e: "data" }, 400); }
  if (!b || typeof b.id !== "string" || !/^[a-z0-9]{6,16}$/.test(b.id)) return J({ e: "id" }, 400);

  const st = getStore({ name: "kuisku", consistency: "strong" });
  const mk = "ujian/" + b.id, pre = "hasil/" + b.id + "/";

  if (p === "daftar") {
    if (typeof b.tk !== "string" || b.tk.length < 16 || b.tk.length > 64) return J({ e: "kunci" }, 400);
    if (await st.get(mk)) return J({ e: "sudah ada" }, 409);
    // pembersihan data lama (UU PDP: jangan simpan lebih lama dari perlu)
    try {
      const lama = (await st.list({ prefix: "ujian/" })).blobs.slice(0, 40);
      for (const { key } of lama) {
        const e = await st.get(key, { type: "json" });
        if (e && Date.now() - e.t > SIMPAN_HARI * 864e5) await hapusUjian(st, key.slice(6));
      }
    } catch {}
    // soal disimpan agar siswa cukup memakai link pendek (#k=kode)
    const d = b.d && typeof b.d === "object" && Array.isArray(b.d.s) && JSON.stringify(b.d).length < 200000 ? b.d : null;
    await st.setJSON(mk, { h: await sha(b.tk), t: Date.now(), d });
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

export const config = { path: ["/api/ping", "/api/daftar", "/api/kirim", "/api/ambil", "/api/hapus", "/api/buka"] };
