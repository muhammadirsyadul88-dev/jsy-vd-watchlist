import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { ownerAuthResponse } from './netlify/functions/owner-auth.mjs'
import { handler as watchlistHandler } from './netlify/functions/watchlist.mjs'

const LOCAL_FALLBACK_PIN = 'AetherVD2026!'

function registerFunctionRoute(server, route, handler) {
  server.middlewares.use(route, (request, response, next) => {
    let body = ''
    let bodyTooLarge = false
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      if (Buffer.byteLength(body) + Buffer.byteLength(chunk) > 1024 * 1024) {
        bodyTooLarge = true
        body = ''
      } else if (!bodyTooLarge) {
        body += chunk
      }
    })
    request.on('end', async () => {
      if (bodyTooLarge) {
        response.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ error: 'Request body too large.' }))
        return
      }
      try {
        const result = await handler({
          httpMethod: request.method,
          headers: request.headers,
          body,
          isBase64Encoded: false,
        })
        response.writeHead(result.statusCode, result.headers)
        response.end(result.body)
      } catch (error) {
        next(error)
      }
    })
    request.on('error', next)
  })
}

function ownerAuthDevPlugin() {
  let ownerPin
  let ownerSessionSecret

  return {
    name: 'owner-auth-dev',
    config(_, { mode }) {
      const env = loadEnv(mode, process.cwd(), '')
      ownerPin = env.OWNER_PIN?.trim() || LOCAL_FALLBACK_PIN
      ownerSessionSecret = env.OWNER_SESSION_SECRET?.trim() || `${ownerPin}:development-session`
      process.env.OWNER_PIN = ownerPin
      process.env.OWNER_SESSION_SECRET = ownerSessionSecret
      process.env.SUPABASE_URL = env.SUPABASE_URL || env.VITE_SUPABASE_URL || ''
      process.env.SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY || ''
      if (mode === 'development' && !process.env.NODE_ENV) process.env.NODE_ENV = 'development'
    },
    configureServer(server) {
      registerFunctionRoute(server, '/.netlify/functions/owner-auth', (event) => (
        ownerAuthResponse(event.httpMethod, event.body, ownerPin, ownerSessionSecret)
      ))
      registerFunctionRoute(server, '/.netlify/functions/watchlist', watchlistHandler)
    },
  }
}

export default defineConfig({
  plugins: [react(), ownerAuthDevPlugin()],
})
