import { rename, unlink, writeFile } from 'fs/promises'

/** 在目标目录内完成替换。失败时保留原文件，清掉本次临时文件。 */
export async function replaceFile(path: string, body: string): Promise<void> {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`
  try {
    await writeFile(temporary, body)
    await rename(temporary, path)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}
