// Build-time guard for Vercel Preview deployments: a Preview may only use the Development
// database. It runs from next.config.ts during "next build" when VERCEL_ENV is "preview", and
// throws (the build fails) unless the database address and both keys belong to the project named
// in PREVIEW_SUPABASE_REF. Production and local builds are never checked.
// Errors name the variable only, never its value.

type Env = Record<string, string | undefined>;
type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number }>;

const REF_PATTERN = /^[a-z0-9]{15,40}$/;

// Reads the project ref and role from a legacy Supabase JWT key; null if it is not a JWT
function jwtClaims(key: string): { ref?: unknown; role?: unknown } | null {
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

// New-style keys (sb_publishable_ / sb_secret_) carry no project ref: ask the project itself
// whether it accepts the key. A key of another project is answered with 401.
async function acceptedBy(url: string, path: string, key: string, fetchImpl: Fetch) {
  try {
    const res = await fetchImpl(`${url}${path}`, { headers: { apikey: key }, signal: AbortSignal.timeout(10_000) });
    return res.status === 200;
  } catch {
    return false;
  }
}

async function checkKey(name: string, key: string | undefined, ref: string, url: string, fetchImpl: Fetch) {
  const role = name === "SUPABASE_SERVICE_ROLE_KEY" ? "service_role" : "anon";
  const prefix = role === "anon" ? "sb_publishable_" : "sb_secret_";
  const path = role === "anon" ? "/auth/v1/settings" : "/rest/v1/";
  const value = key?.trim();
  if (!value) return `${name} is missing`;
  const claims = jwtClaims(value);
  if (claims) {
    return claims.ref === ref && claims.role === role ? null : `${name} does not belong to the Preview database`;
  }
  if (value.startsWith(prefix)) {
    return (await acceptedBy(url, path, value, fetchImpl)) ? null : `${name} is not accepted by the Preview database`;
  }
  return `${name} has an unknown format`;
}

// Returns the list of problems; an empty list means the Preview uses the Development database
export async function previewDatabaseProblems(env: Env, fetchImpl: Fetch = fetch): Promise<string[]> {
  const ref = env.PREVIEW_SUPABASE_REF?.trim() ?? "";
  if (!REF_PATTERN.test(ref)) return ["PREVIEW_SUPABASE_REF is missing or invalid"];
  const url = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  if (url !== `https://${ref}.supabase.co`) return ["NEXT_PUBLIC_SUPABASE_URL is not the Preview database"];
  const problems = await Promise.all([
    checkKey("NEXT_PUBLIC_SUPABASE_ANON_KEY", env.NEXT_PUBLIC_SUPABASE_ANON_KEY, ref, url, fetchImpl),
    checkKey("SUPABASE_SERVICE_ROLE_KEY", env.SUPABASE_SERVICE_ROLE_KEY, ref, url, fetchImpl),
  ]);
  return problems.filter((p): p is string => p !== null);
}

export async function assertPreviewDatabase(env: Env = process.env) {
  if (env.VERCEL_ENV !== "preview") return;
  const problems = await previewDatabaseProblems(env);
  if (problems.length) {
    throw new Error(
      `Preview build blocked: a Preview may only use the Development database (tenders-dev).\n- ${problems.join("\n- ")}\n` +
        "See docs/assistant-preview-setup.md.",
    );
  }
  console.log("Preview database check passed (tenders-dev).");
}
