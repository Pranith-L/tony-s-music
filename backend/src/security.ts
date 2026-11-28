import 'dotenv/config';
import { randomBytes } from 'node:crypto';

const developmentSecrets = new Map<string, string>();

export function signingSecret(name: string): string {
  const configured = process.env[name];
  if (configured) {
    if (Buffer.byteLength(configured) < 32) throw new Error(`${name} must contain at least 32 bytes.`);
    return configured;
  }
  if (process.env.NODE_ENV === 'production') throw new Error(`${name} is required in production.`);
  if (!developmentSecrets.has(name)) developmentSecrets.set(name, randomBytes(48).toString('base64url'));
  return developmentSecrets.get(name)!;
}
