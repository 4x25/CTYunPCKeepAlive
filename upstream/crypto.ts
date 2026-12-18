/** NSH 提供随机源、摘要和密钥生成。AES 与 RSA 使用纯 JS 模块。 */
import { cbc, ecb } from '@noble/ciphers/aes.js'
import { NodeRSA } from 'node-rsa'

export const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex')
export const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex')

export function fromBase64Url(text: string): string {
  const base64 = text.replaceAll('-', '+').replaceAll('_', '/')
  return Buffer.from(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='), 'base64').toString('utf8')
}

const utf8 = (s: string) => new TextEncoder().encode(s)

export function aesCbcEncrypt(plain: string, key: string): string {
  const encrypted = cbc(utf8(key), new Uint8Array(16)).encrypt(utf8(plain))
  return Buffer.from(encrypted).toString('base64')
}

export function aesCbcDecrypt(cipher: string, key: string): string {
  return new TextDecoder().decode(cbc(utf8(key), new Uint8Array(16)).decrypt(Buffer.from(cipher, 'base64')))
}

export function aesEcbDecrypt(cipher: string, key: string): string {
  return new TextDecoder().decode(ecb(utf8(key)).decrypt(Buffer.from(cipher, 'base64')))
}

const rsaOptions = { encryptionScheme: 'pkcs1', bigIntImpl: 'native' } as const

export async function generateRsaKeyPair() {
  // WebCrypto 只生成密钥材料。上游传输公钥使用 SPKI，协商数据使用 PKCS#1 v1.5。
  const pair = await crypto.subtle.generateKey({
    name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
  }, true, ['encrypt', 'decrypt'])
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey)
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey)
  try {
    return {
      spkiBase64: Buffer.from(spki).toString('base64'),
      privateKey: new NodeRSA(new Uint8Array(pkcs8), 'pkcs8-private-der', rsaOptions),
    }
  } finally {
    new Uint8Array(pkcs8).fill(0)
  }
}

export function rsaDecryptPkcs1(privateKey: NodeRSA, cipherBase64: string): string {
  return privateKey.decrypt(Buffer.from(cipherBase64, 'base64'), 'utf8')
}

export function rsaEncryptPkcs1Hex(spkiBase64: string, plain: string): string {
  const key = new NodeRSA(Buffer.from(spkiBase64, 'base64'), 'pkcs8-public-der', rsaOptions)
  return key.encrypt(utf8(plain), 'hex')
}

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function randomAlphaNum(length: number): string {
  return Array.from({ length }, () => ALNUM[crypto.randomInt(ALNUM.length)]).join('')
}

export function randomPrintable(length: number): string {
  return Array.from({ length }, () => String.fromCharCode(32 + crypto.randomInt(95))).join('')
}

export function randomDeviceCode(prefix: string): string {
  const base64 = crypto.randomBytes(24).toString('base64')
  return `${prefix}_${base64.replaceAll('+', '-').replaceAll('/', '_')}`
}
