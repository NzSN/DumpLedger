import { readFileSync } from "node:fs";

/**
 * Reads a secret directly from the environment or from a mounted secret file.
 * File values are trimmed so secret-generator output can be redirected safely.
 */
export function configuredSecret(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const direct = env[name];
  const file = env[`${name}_FILE`];
  if (direct !== undefined && direct.length > 0 && file !== undefined && file.length > 0) {
    throw new Error(`${name} and ${name}_FILE are mutually exclusive`);
  }
  if (file !== undefined && file.length > 0) {
    const value = readFileSync(file, "utf8").trim();
    if (value.length === 0) throw new Error(`${name}_FILE must contain a nonempty secret`);
    return value;
  }
  return direct === undefined || direct.length === 0 ? undefined : direct;
}

export function requiredConfiguredSecret(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = configuredSecret(name, env);
  if (value === undefined) throw new Error(`${name} is required (set ${name} or ${name}_FILE)`);
  return value;
}
