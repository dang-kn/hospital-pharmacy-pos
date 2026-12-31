import * as crypto from 'crypto';

/**
 * AES-256-GCM field-level encryption for sensitive patient PII (phone, address, national ID).
 * Supports key rotation via keyId prefix (`v1:<keyId>:<ivHex>:<tagHex>:<cipherHex>`).
 */
export class PatientFieldCrypto {
  private readonly key: Buffer;
  readonly keyId: string;

  constructor(hexKey?: string, keyId = 'k1') {
    this.keyId = keyId;
    const raw =
      hexKey ||
      process.env.PATIENT_ENCRYPTION_KEY ||
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const clean = raw.trim();
    if (/^[0-9a-fA-F]{64}$/.test(clean)) {
      this.key = Buffer.from(clean, 'hex');
    } else {
      this.key = crypto.createHash('sha256').update(clean).digest();
    }
  }

  encrypt(plaintext: string | null | undefined): string {
    const val = (plaintext ?? '').trim();
    if (!val) return '';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(val, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${this.keyId}:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  decrypt(ciphertext: string | null | undefined): string {
    if (!ciphertext) return '';
    if (!ciphertext.startsWith('v1:')) return ciphertext;
    const parts = ciphertext.split(':');
    if (parts.length !== 5) return '';
    const [, , ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(ivHex!, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex!, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex!, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }
}
