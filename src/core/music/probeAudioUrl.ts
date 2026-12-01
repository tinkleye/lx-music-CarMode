import { httpFetch } from '@/utils/request'

/**
 * 【v73 C1】音频 URL 探活：
 * 用带 Range 的 GET 请求验证 URL 可用性（只拉 64 字节），同时拒绝 HTML 响应
 * （部分失效源会 200 返回错误页而非音频流）。
 * 返回 true = 可用；false = 不可用（含超时）。
 */
const PROBE_TIMEOUT_MS = 6000

export const probeAudioUrl = async(url: string, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<boolean> => {
  if (!url) return false
  try {
    const request = httpFetch(url, {
      method: 'get',
      headers: { Range: 'bytes=0-64' },
      timeout: timeoutMs,
    })
    const resp = await request.promise
    const code = resp.statusCode
    if (code != 200 && code != 206) return false
    // 拒绝 HTML（错误页/验证页），音频流不会是 text/html
    const headers = JSON.stringify(resp.headers ?? {}).toLowerCase()
    if (headers.includes('text/html')) return false
    return true
  } catch {
    return false
  }
}
