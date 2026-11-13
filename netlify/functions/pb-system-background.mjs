import { rebuildSystem, proposeSystem, autoProcess } from "./lib/pb.mjs";
// Hàm nền: đợi 90 giây để gom các lần duyệt liên tiếp, rồi Claude viết lại phần chữ tổng hợp của Bản đồ hệ thống
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  await new Promise((r) => setTimeout(r, 90000));
  const st = Number(b.stamp) || 0;
  const r = await rebuildSystem(st).catch((e) => ({ error: e.message }));
  // sau khi viết lại phần chữ tổng hợp, đề xuất bổ sung phần chi tiết của từng giai đoạn (chờ bạn duyệt)
  const p = await proposeSystem(st).catch((e) => ({ error: e.message }));
  // giai đoạn nào có từ 3 ý đã duyệt mới thì Claude soạn lại quy trình làm (vào hàng chờ duyệt)
  const q = await autoProcess(st).catch((e) => ({ error: e.message }));
  return new Response(JSON.stringify({ r, p, q }));
};
