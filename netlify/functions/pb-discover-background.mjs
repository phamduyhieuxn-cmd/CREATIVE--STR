import { discoverChannels } from "./lib/pb.mjs";
// Hàm nền: tự tìm kênh YouTube mới có chủ đề giống, Claude chấm điểm, gợi ý về Telegram
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const r = await discoverChannels({}).catch((e) => ({ error: e.message }));
  return new Response(JSON.stringify(r));
};
