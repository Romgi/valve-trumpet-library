// Next can resolve req.url to an internal loopback address. The Host header
// identifies the site actually requested by the browser. Vercel always uses TLS.
export function sameOrigin(req: Request) {
  if (req.headers.get('X-Valve') !== 'library') return false
  const site = req.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return false
  const origin = req.headers.get('origin')
  if (!origin) return req.method === 'GET'
  const url = new URL(req.url)
  const host = req.headers.get('host') || url.host
  const protocol = process.env.VERCEL_ENV === 'production' ? 'https:' : url.protocol
  return origin === protocol + '//' + host
}
