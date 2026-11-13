import { learnVideos } from "./lib/pb.mjs";
// Hàm nền (tối đa 15 phút): học từng video bằng Gemini rồi gửi kiến thức mới về Telegram
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  await learnVideos(Array.isArray(b.videos) ? b.videos : []);
  return new Response("ok");
};
