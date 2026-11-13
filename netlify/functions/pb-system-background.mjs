import { rebuildSystem } from "./lib/pb.mjs";
// Hàm nền: đợi 90 giây để gom các lần duyệt liên tiếp, rồi Claude viết lại phần chữ tổng hợp của Bản đồ hệ thống
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  await new Promise((r) => setTimeout(r, 90000));
  const r = await rebuildSystem(Number(b.stamp) || 0).catch((e) => ({ error: e.message }));
  return new Response(JSON.stringify(r));
};
