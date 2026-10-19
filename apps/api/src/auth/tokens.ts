import { jwtVerify, SignJWT } from "jose";

const ISSUER = "marketflow";
const AUDIENCE = "marketflow-api";
const keyOf = (secret: string) => new TextEncoder().encode(secret);

/** Signs an HS256 token carrying only the user id. Roles are read from the database on every request. */
export function signToken(secret: string, userId: string, ttlSeconds: number, nowMs = Date.now()): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ttlSeconds)
    .sign(keyOf(secret));
}

/** Returns the user id, or throws if the token is forged, expired, or meant for someone else. */
export async function verifyToken(secret: string, token: string, now: Date): Promise<string> {
  const { payload } = await jwtVerify(token, keyOf(secret), {
    currentDate: now, // the app's clock, the same one that issued the token
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithms: ["HS256"],
  });
  if (!payload.sub) throw new Error("token has no subject");
  return payload.sub;
}
