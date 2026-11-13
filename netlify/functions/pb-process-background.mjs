import { buildProcess, rereviewItems } from "./lib/pb.mjs";
// Hàm nền: Claude soạn Quy trình làm chi tiết cho một hoặc nhiều giai đoạn (mỗi lần gọi Claude cần vài chục giây)
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  if (b.rereview) { const rr = await rereviewItems().catch((e) => ({ error: e.message })); return new Response(JSON.stringify(rr)); }
  const keys = Array.isArray(b.keys) ? b.keys.map((k) => String(k).slice(0, 20)) : [];
  const r = await buildProcess(keys, { force: !!b.force }).catch((e) => ({ error: e.message }));
  return new Response(JSON.stringify(r));
};
