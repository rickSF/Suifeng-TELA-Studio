// Match the native allowlist. Neither the current URL nor any URL returned by
// the service is passed along to Jupyter. Only the explicit user click leaves Studio.
export async function xgcWebCodePage(origin: string, signal: AbortSignal): Promise<string | null> {
  const match = /^https:\/\/([a-z0-9]{8,32})-80\.container\.x-gpu\.com$/.exec(origin)
  if (!match) return null
  try {
    const response = await fetch('/api/compute/info', {
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal
    })
    if (response.status !== 200 || response.headers.get('X-Suifeng-Pair') !== '1') return null
    const info = await response.json()
    if (info?.protocol !== 'suifeng-studio/1' || info.authRequired !== true ||
        info.authenticated !== false) return null
    return `https://${match[1]}-8888.container.x-gpu.com/suifeng-pair/v1/web`
  } catch {
    return null
  }
}

export function isXgcWebCode(raw: string): boolean {
  return /^sfw1\.[a-f0-9]{64}$/.test(raw.trim())
}
