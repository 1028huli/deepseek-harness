import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'

function aad({ id, teamId, ownerId }) {
  return Buffer.from(JSON.stringify([id, teamId, ownerId]))
}
/** Encrypts a credential bound to its record and owner. */
export function seal(key, item, value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(item))
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.')
}
/** Decrypts a credential only for its original record and owner. */
export function open(key, item) {
  const [iv, tag, value] = item.encryptedKey
    .split('.')
    .map((part) => Buffer.from(part, 'base64url'))
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(aad(item))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(value), decipher.final()]).toString('utf8')
}
