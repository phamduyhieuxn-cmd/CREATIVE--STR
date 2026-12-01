import { makeArticle } from "./lib/article.mjs";
// Hàm nền (tối đa 15 phút): soạn bài đọc chi tiết cho 1 video từ phụ đề gốc
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  await makeArticle(b);
  return new Response("ok");
};
