import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** AAD prevents a valid envelope from being moved to another provider or revision. */
export function sealChannel(value: unknown, key: Buffer, context: string): string {
  if (key.length !== 32) throw new Error('Invalid vault key');
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', nonce.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}
export function openChannel(envelope: string, key: Buffer, context: string): Record<string,string> {
  const [version, nonce, tag, body, extra] = envelope.split('.');
  if (version !== 'v1' || extra || key.length !== 32) throw new Error('Invalid vault envelope');
  const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64'));
  cipher.setAAD(Buffer.from(context)); cipher.setAuthTag(Buffer.from(tag,'base64'));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(body,'base64')), cipher.final()]).toString('utf8'));
}
