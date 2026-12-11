import { createServer } from 'node:http'

const port = Number(process.env.ARCHNOVA_API_PORT || 8787)
const upstreamRoot = 'https://api.cloudflare.com/client/v4/accounts'
const endpoint = '/api/assistant-proxy/ai/v1/chat/completions'
const maxBodyBytes = 1024 * 1024

const server = createServer(async (request, response) => {
  if (request.method !== 'POST' || request.url?.split('?')[0] !== endpoint) {
    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'Not found.' } }))
    return
  }

  const accountId = request.headers['x-cloudflare-account-id']
  const authorization = request.headers.authorization
  if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(accountId)) {
    response.writeHead(400, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'A valid 32-character Cloudflare Account ID is required.' } }))
    return
  }
  if (typeof authorization !== 'string' || !/^Bearer\s+\S+$/i.test(authorization)) {
    response.writeHead(401, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'A Cloudflare API token is required.' } }))
    return
  }

  let rawBody = ''
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > maxBodyBytes) {
      response.writeHead(413, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'The assistant request is too large.' } }))
      return
    }
    rawBody += chunk.toString('utf8')
  }

  let body
  try { body = JSON.parse(rawBody) } catch {
    response.writeHead(400, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'Request body must be valid JSON.' } }))
    return
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.model !== 'string' || !body.model.startsWith('@cf/') || !Array.isArray(body.messages)) {
    response.writeHead(400, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'Only Workers AI @cf models and chat-completions messages are accepted.' } }))
    return
  }

  try {
    const upstream = await fetch(`${upstreamRoot}/${encodeURIComponent(accountId)}/ai/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
      body: JSON.stringify(body),
    })
    const headers = { 'Content-Type': upstream.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' }
    const retryAfter = upstream.headers.get('retry-after')
    if (retryAfter) headers['Retry-After'] = retryAfter
    response.writeHead(upstream.status, headers)
    if (upstream.body) {
      for await (const chunk of upstream.body) response.write(chunk)
    }
    response.end()
  } catch {
    response.writeHead(502, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: { message: 'Could not reach Cloudflare Workers AI from the ArchNova proxy.' } }))
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`ArchNova Cloudflare AI proxy listening on 127.0.0.1:${port}`)
})
