import { sendDigest } from "./lib/pb.mjs";
// Hàm nền: soạn và gửi bản tin hằng ngày (có Claude ra câu hỏi ôn nên cần hơn 30 giây)
export default async (req) => {
  if (req.method !== "POST" || req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const b = await req.json().catch(() => ({}));
  const dw = Number.isInteger(b.dow) && b.dow >= 0 && b.dow <= 6 ? b.dow : undefined;
  await sendDigest(dw != null ? { dow: dw, dry: true } : {});
  return new Response("ok");
};
