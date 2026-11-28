import { getStore } from "@netlify/blobs";
import { runScan } from "./lib/hieukhach.mjs";
// Chạy nền một lượt "Nghiên cứu thị trường & hiểu khách hàng" (Threads, TikTok, Instagram, thị trường VN).
// Gọi bằng POST { id } kèm header x-team-pass, sau khi hieu-khach.mjs đã tạo job/<id>. Kết quả và chi phí ghi lại vào job.
export default async (req) => {
  if (!process.env.TEAM_PASSWORD || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("Sai mật khẩu", { status: 401 });
  const { id } = await req.json().catch(() => ({}));
  const store = getStore({ name: "hieukhach", consistency: "strong" });
  const job = id && (await store.get("job/" + id, { type: "json" }));
  if (!job || job.status === "done") return new Response("ok");
  const save = async (patch) => { Object.assign(job, patch, { updated: Date.now() }); await store.setJSON("job/" + id, job); };
  const index = async () => {
    const list = (await store.get("index", { type: "json" })) || [];
    const row = { id, keyword: job.keyword, days: job.days, created: job.created, status: job.status, credits: job.cost ? job.cost.credits : null,
      counts: job.threads ? [job.threads.length, job.tiktok.length, job.instagram.length] : null };
    await store.setJSON("index", [row, ...list.filter((r) => r.id !== id)].slice(0, 60));
  };
  try {
    await save({ status: "running", progress: "Bắt đầu quét..." });
    const res = await runScan({ key: process.env.SCRAPECREATORS_API_KEY, keyword: job.keyword, days: job.days, onProgress: (m) => save({ progress: m }) });
    await save({ ...res, status: "done", progress: "", finished: Date.now() });
  } catch (e) {
    await save({ status: "error", error: String((e && e.message) || e).slice(0, 300) });
  }
  await index();
  return new Response("ok");
};
