import { clientIp, handle } from "../../../api";

// Every /api/* request goes to Yada's framework-free handler (src/api.ts).
// Node.js runtime: the Cardano libraries need it. Never cached: answers are live.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const route = (req: Request) => handle(req, clientIp(req));
export { route as GET, route as POST };
