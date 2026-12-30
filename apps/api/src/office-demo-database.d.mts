import type { Client } from "pg";

export function officeConnection(env?: NodeJS.ProcessEnv, maintenance?: boolean):
  { url: URL; database: string; systemId: string } | null;
export function verifyOfficeDatabase(env?: NodeJS.ProcessEnv, existingClient?: Client): Promise<void>;
export function createOfficeDemoDatabase(env?: NodeJS.ProcessEnv): Promise<void>;
