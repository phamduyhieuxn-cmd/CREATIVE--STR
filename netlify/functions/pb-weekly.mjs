import { scanSources } from "./lib/pb.mjs";
// Mỗi thứ Hai 08:00 giờ Việt Nam (01:00 UTC)
export default async () => { await scanSources({}); };
export const config = { schedule: "0 1 * * 1" };
