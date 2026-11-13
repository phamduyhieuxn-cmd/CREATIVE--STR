import { sendDigest } from "./lib/pb.mjs";
// Hàm nền: soạn và gửi bản tin (part=morning: phân tích 1 video; mặc định/evening: kiến thức giai đoạn của ngày)
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  const dw = Number.isInteger(b.dow) && b.dow >= 0 && b.dow <= 6 ? b.dow : undefined;
  const part = b.part === "morning" ? "morning" : "evening";
  const o = { part };
  if (dw != null) { o.dow = dw; o.dry = true; }
  await sendDigest(o);
  return new Response("ok");
};
