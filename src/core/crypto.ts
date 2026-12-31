/** AES-256-GCM + SHA-256 via WebCrypto. A fresh key and IV per file. */

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface EncryptionResult {
  ciphertext: Uint8Array;
  /** Raw AES key, base64. Keep separate from the manifest. */
  keyBase64: string;
  ivBase64: string;
}

export async function encryptBytes(plaintext: Uint8Array): Promise<EncryptionResult> {
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12)); // fresh IV per file
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      plaintext as BufferSource,
    ),
  );
  const rawKey = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  return { ciphertext, keyBase64: toBase64(rawKey), ivBase64: toBase64(iv) };
}

export async function decryptBytes(
  ciphertext: Uint8Array,
  keyBase64: string,
  ivBase64: string,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    fromBase64(keyBase64) as BufferSource,
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(ivBase64) as BufferSource },
      key,
      ciphertext as BufferSource,
    ),
  );
}
