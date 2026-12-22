import { existsSync } from "node:fs";
import { join } from "node:path";

const isWindows = process.platform === "win32";
export const PG17_BIN_DIR = process.env.PG17_BIN_DIR || process.env.PG17_BIN ||
  (isWindows ? "C:\\Program Files\\PostgreSQL\\17\\bin" : "/usr/lib/postgresql/17/bin");

export function pg17Binary(name) {
  if (!/^[a-z][a-z0-9_]*$/i.test(name)) throw new TypeError("Invalid PostgreSQL binary name");
  return join(PG17_BIN_DIR, isWindows ? name + ".exe" : name);
}

export function pg17Available(required = ["initdb", "postgres", "pg_isready", "pg_ctl"]) {
  return required.every((name) => existsSync(pg17Binary(name)));
}
