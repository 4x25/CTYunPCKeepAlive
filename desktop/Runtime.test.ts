import { expect, test } from 'nsh/test'
import {
  aesCbcDecrypt, aesCbcEncrypt, aesEcbDecrypt, fromBase64Url, generateRsaKeyPair,
  md5, randomDeviceCode, rsaDecryptPkcs1, rsaEncryptPkcs1Hex, sha256,
} from '../upstream/crypto'
import { parseSse } from '../upstream/eaichat-client'

test('云智助手分块响应可跨中文字符、换行和结束标记读取', async () => {
  const bytes = new TextEncoder().encode('data: {"text":"云电脑"}\r\n\r\ndata: [DONE]')
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))
  const events = []
  for await (const event of parseSse(response)) events.push(event)
  expect(events[0].data.text).toBe('云电脑')
  expect(events[1].done).toBe(true)
})

test('NSH 摘要、编码和 AES 与原有协议样本一致', () => {
  const text = '云电脑 🖥 · 123'
  const key = 'abcdefghijklmnop'
  expect(md5(text)).toBe('69c640ed8d292f9a6ef2b1c546861a37')
  expect(sha256(text)).toBe('d399c04a11b13ff589cf8579348568d1af646c432d1d63754da0c7edcfb87a8d')
  const cipher = '72a4JBTqMvBAmJXDmVuwnOclJgvTFSDb0m4pMLw1N78='
  expect(aesCbcEncrypt(text, key)).toBe(cipher)
  expect(aesCbcDecrypt(cipher, key)).toBe(text)
  expect(aesEcbDecrypt('72a4JBTqMvBAmJXDmVuwnBwtYUUMClQpV5XaypRufYc=', key)).toBe(text)
  expect(fromBase64Url('8J-YgA')).toBe('😀')
  expect(/^web_[A-Za-z0-9_-]{32}$/.test(randomDeviceCode('web'))).toBe(true)
})

test('NSH 原生生成的 RSA 密钥可用于上游 SPKI 和 PKCS#1 v1.5 数据交换', async () => {
  const pair = await generateRsaKeyPair()
  const sample = '演示-abcdefghijklmnopqrstuvwxyz'
  const encoded = rsaEncryptPkcs1Hex(pair.spkiBase64, sample)
  expect(encoded.length).toBe(512)
  expect(rsaDecryptPkcs1(pair.privateKey, Buffer.from(encoded, 'hex').toString('base64'))).toBe(sample)
})
