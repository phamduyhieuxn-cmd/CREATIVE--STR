import { getStore } from "@netlify/blobs";
// API cho tab "Nghiên cứu thị trường & hiểu khách hàng" (quet.html).
// action: create {keyword, days} | get {id} | list | del {id} | balance. Header x-team-pass bắt buộc.
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });

export default async (req) => {
  if (!process.env.TEAM_PASSWORD) return json({ error: "Chưa cài biến TEAM_PASSWORD trên Netlify" }, 500);
  if (req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return json({ error: "Sai mật khẩu" }, 401);
  const b = await req.json().catch(() => ({}));
  const store = getStore({ name: "hieukhach", consistency: "strong" });

  if (b.action === "create") {
    if (!process.env.SCRAPECREATORS_API_KEY) return json({ error: "Chưa cài biến SCRAPECREATORS_API_KEY trên Netlify" }, 500);
    const keyword = String(b.keyword || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (!keyword) return json({ error: "Chưa nhập từ khóa" }, 400);
    const days = [30, 90, 180, 0].includes(Number(b.days)) ? Number(b.days) : 90;
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const job = { id, keyword, days, status: "queued", created: Date.now(), by: String(b.by || "").slice(0, 40) };
    await store.setJSON("job/" + id, job);
    const list = (await store.get("index", { type: "json" })) || [];
    await store.setJSON("index", [{ id, keyword, days, created: job.created, status: "queued" }, ...list].slice(0, 60));
    const r = await fetch((process.env.URL || "https://creativestr.netlify.app") + "/.netlify/functions/hieu-khach-background", {
      method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD }, body: JSON.stringify({ id }),
    }).catch((e) => ({ ok: false, status: String(e) }));
    if (!r.ok && r.status !== 202) return json({ id, warn: "Không gọi được hàm chạy nền (" + r.status + ")" });
    return json({ id });
  }
  if (b.action === "get") return json((await store.get("job/" + String(b.id || ""), { type: "json" })) || { error: "Không thấy lượt quét" });
  if (b.action === "list") return json({ items: (await store.get("index", { type: "json" })) || [] });
  if (b.action === "del") {
    const id = String(b.id || "");
    await store.delete("job/" + id);
    const list = (await store.get("index", { type: "json" })) || [];
    await store.setJSON("index", list.filter((r) => r.id !== id));
    return json({ ok: true });
  }
  if (b.action === "balance") {
    if (!process.env.SCRAPECREATORS_API_KEY) return json({ error: "Chưa cài SCRAPECREATORS_API_KEY" });
    const r = await fetch("https://api.scrapecreators.com/v1/account/credit-balance", { headers: { "x-api-key": process.env.SCRAPECREATORS_API_KEY } }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    return json({ credits: j.creditCount ?? null });
  }
  return json({ error: "action không hợp lệ" }, 400);
};
