import { z } from "zod";

export const DEFAULT_JWT_SECRET = "dev-only-secret-change-me-before-production!!";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default("127.0.0.1"),
  DATABASE_PATH: z.string().min(1).default("./data/marketflow.db"),
  JWT_SECRET: z.string().default(DEFAULT_JWT_SECRET),
  TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
  STORE_CURRENCY: z.string().regex(/^[A-Z]{3}$/, "must be a 3-letter uppercase code").default("USD"),
  ADMIN_EMAIL: z.email().optional(),
  ADMIN_PASSWORD: z.string().min(12).optional(),
  WEB_DIST: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
});

export interface AppConfig {
  readonly env: "development" | "test" | "production";
  readonly port: number;
  readonly host: string;
  readonly databasePath: string;
  readonly jwtSecret: string;
  readonly tokenTtlSeconds: number;
  readonly storeCurrency: string;
  readonly adminEmail: string | undefined;
  readonly adminPassword: string | undefined;
  /** Where the built dashboard lives; unset means the default location next to this app. */
  readonly webDist: string | undefined;
  readonly logLevel: string;
  readonly rateLimitMax: number;
  readonly authRateLimitMax: number;
}

export class ConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`invalid configuration:\n - ${problems.join("\n - ")}`);
  }
}

/** Reads and validates environment variables. Refuses to produce an unsafe production setup. */
export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  // An empty variable (FOO=) counts as unset.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ""));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`));
  }
  const c = parsed.data;

  if (c.NODE_ENV === "production") {
    const problems: string[] = [];
    if (c.JWT_SECRET === DEFAULT_JWT_SECRET) problems.push("JWT_SECRET: the default development secret must not be used in production");
    else if (c.JWT_SECRET.length < 32) problems.push("JWT_SECRET: must be at least 32 characters in production");
    if (c.DATABASE_PATH === ":memory:") problems.push("DATABASE_PATH: an in-memory database would lose all data in production");
    if (problems.length > 0) throw new ConfigError(problems);
  }

  return {
    env: c.NODE_ENV,
    port: c.PORT,
    host: c.HOST,
    databasePath: c.DATABASE_PATH,
    jwtSecret: c.JWT_SECRET,
    tokenTtlSeconds: c.TOKEN_TTL_SECONDS,
    storeCurrency: c.STORE_CURRENCY,
    adminEmail: c.ADMIN_EMAIL,
    adminPassword: c.ADMIN_PASSWORD,
    webDist: c.WEB_DIST,
    logLevel: c.LOG_LEVEL,
    rateLimitMax: c.RATE_LIMIT_MAX,
    authRateLimitMax: c.AUTH_RATE_LIMIT_MAX,
  };
}
