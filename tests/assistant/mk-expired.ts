import { conversationToken, sessionId } from "@/lib/assistant/tokens";
import { localSecrets } from "./local-secrets";
const { tokenSecret: S } = localSecrets();
const uid = process.argv[2], now = Date.now();
const idle = { uid, cid: "11111111-1111-4111-8111-111111111111", iat: now - 40 * 60e3, last: now - 31 * 60e3 };
const other = { uid: "00000000-0000-4000-8000-000000000000", cid: "22222222-2222-4222-8222-222222222222", iat: now, last: now };
console.log(JSON.stringify({ idle: conversationToken(S, idle, idle.last), idleSid: sessionId(S, idle), other: conversationToken(S, other, now), otherSid: sessionId(S, other) }));
