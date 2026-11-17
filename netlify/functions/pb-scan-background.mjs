import { scanSources } from "./lib/pb.mjs";
// Hàm nền quét các kênh đã thêm (tối đa 15 phút): đủ thời gian thử lại khi YouTube lỗi và đọc trang kênh dự phòng.
// Gọi từ pb-weekly (thứ Hai) và pb-daily (quét bù khi lần thứ Hai hỏng). Body: { sched, retry }.
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  const r = await scanSources({ sched: !!b.sched, retry: Number(b.retry) || 0 }).catch((e) => ({ error: e.message }));
  return new Response(JSON.stringify(r));
};
