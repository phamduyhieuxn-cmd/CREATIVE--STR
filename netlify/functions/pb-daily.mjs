import { sendDigest } from "./lib/pb.mjs";
// Mỗi ngày 08:30 giờ Việt Nam (01:30 UTC)
export default async () => { await sendDigest({}); };
export const config = { schedule: "30 1 * * *" };
