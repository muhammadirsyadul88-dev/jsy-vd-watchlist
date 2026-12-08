import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const responseHeaders = {
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
}

function response(statusCode, body) {
  return {
    statusCode,
    headers: responseHeaders,
    body: JSON.stringify(body),
  }
}

export function createOwnerToken(sessionSecret, lifetimeSeconds = 3600) {
  const payload = {
    role: 'owner',
    sub: 'Aether',
    exp: Math.floor(Date.now() / 1000) + lifetimeSeconds,
  }
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = createHmac('sha256', sessionSecret).update(encodedPayload).digest('base64url')
  return `${encodedPayload}.${signature}`
}

export function isValidOwnerToken(token, sessionSecret) {
  if (!token || !sessionSecret) return false
  const [encodedPayload, submittedSignature, extra] = token.split('.')
  if (!encodedPayload || !submittedSignature || extra) return false

  const expectedSignature = createHmac('sha256', sessionSecret).update(encodedPayload).digest()
  let actualSignature
  try {
    actualSignature = Buffer.from(submittedSignature, 'base64url')
  } catch {
    return false
  }
  if (actualSignature.length !== expectedSignature.length || !timingSafeEqual(actualSignature, expectedSignature)) {
    return false
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'))
    return payload.role === 'owner' && payload.sub === 'Aether' && payload.exp > Math.floor(Date.now() / 1000)
  } catch {
    return false
  }
}

export function ownerAuthResponse(method, body, ownerPin, sessionSecret, isBase64Encoded = false) {
  if (method !== 'POST') {
    return response(405, { authenticated: false, error: 'Method not allowed.' })
  }
  if (!ownerPin || !sessionSecret) {
    return response(503, { authenticated: false, error: 'Owner authentication is not configured.' })
  }

  let payload
  try {
    const requestBody = isBase64Encoded ? Buffer.from(body || '', 'base64').toString('utf8') : body
    payload = JSON.parse(requestBody || '')
  } catch {
    return response(400, { authenticated: false, error: 'Invalid request body.' })
  }

  if (!payload || typeof payload !== 'object' || typeof payload.pin !== 'string' || payload.pin.length > 256) {
    return response(400, { authenticated: false, error: 'Invalid request body.' })
  }

  const submittedHash = createHash('sha256').update(payload.pin).digest()
  const expectedHash = createHash('sha256').update(ownerPin).digest()
  const authenticated = timingSafeEqual(submittedHash, expectedHash)
  return authenticated
    ? response(200, { authenticated, token: createOwnerToken(sessionSecret) })
    : response(401, { authenticated })
}

export async function handler(event) {
  return ownerAuthResponse(
    event.httpMethod,
    event.body,
    process.env.OWNER_PIN,
    process.env.OWNER_SESSION_SECRET,
    event.isBase64Encoded,
  )
}
