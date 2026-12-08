import Papa from 'papaparse'
import { createClient } from '@supabase/supabase-js'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isValidOwnerToken } from './owner-auth.mjs'

const CSV_PATH = 'data/vd-list-2026-12-08.csv'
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

function parseBody(event) {
  const body = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body
  return JSON.parse(body || '{}')
}

function getHeader(headers, name) {
  const target = name.toLowerCase()
  return Object.entries(headers || {}).find(([key]) => key.toLowerCase() === target)?.[1] || ''
}

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) throw new Error('Supabase server configuration is incomplete.')
  return { url, serviceKey }
}

function getAdminClient() {
  const { url, serviceKey } = getSupabaseConfig()
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
}

async function loadSeedRows() {
  let csv
  if (process.env.NODE_ENV === 'development') {
    csv = await readFile(path.resolve(process.cwd(), 'public', CSV_PATH), 'utf8')
  } else {
    const siteUrl = process.env.DEPLOY_PRIME_URL || process.env.URL
    if (!siteUrl) throw new Error('Netlify site URL is not configured for CSV seeding.')
    const csvResponse = await fetch(new URL(CSV_PATH, `${siteUrl.replace(/\/$/, '')}/`))
    if (!csvResponse.ok) throw new Error('Initial CSV could not be loaded.')
    csv = await csvResponse.text()
  }

  const parsed = Papa.parse(csv, { header: true, skipEmptyLines: true })
  if (parsed.errors.length || parsed.data.length !== 343) {
    throw new Error(`Initial CSV must contain exactly 343 valid rows; found ${parsed.data.length}.`)
  }

  return parsed.data.map((row, index) => {
    const clean = (value) => {
      const text = value === null || value === undefined ? '' : String(value).trim()
      return text === '-' ? '' : text
    }
    const usn = clean(row.usn_sc)
    return {
      id: `csv-${index}-${usn.toLowerCase()}`,
      tanggal_wib: clean(row.tanggal_wib),
      jam_wib: clean(row.jam_wib),
      verified: row.verified === true || clean(row.verified) === '✅',
      pengisi_list: clean(row.pengisi_list),
      usn_sc: usn,
      role: clean(row.role) === 'Killer' ? 'Killer' : 'Survi',
      sc_apa: clean(row.sc_apa),
      link_bukti: clean(row.link_bukti),
      status: clean(row.status).toLowerCase() === 'legit' ? 'legit' : 'sus',
    }
  })
}

async function ensureSeeded(admin) {
  const { count, error } = await admin
    .from('watchlist_entries')
    .select('id', { count: 'exact', head: true })
  if (error) throw error
  if (count > 0) return

  const rows = await loadSeedRows()
  const { error: seedError } = await admin.rpc('seed_watchlist_once', { p_rows: rows })
  if (seedError) throw seedError
}

async function loadAllRows(admin, table, orderColumn) {
  const rows = []
  const pageSize = 1000
  for (let offset = 0; ; offset += pageSize) {
    let query = admin
      .from(table)
      .select('*')
      .order(orderColumn, { ascending: false })
    if (table === 'watchlist_entries') query = query.order('jam_wib', { ascending: false })
    const { data, error } = await query
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1)
    if (error) throw error
    rows.push(...data)
    if (data.length < pageSize) return rows
  }
}

async function getActor(event, admin) {
  const ownerToken = getHeader(event.headers, 'x-owner-token')
  if (ownerToken) {
    if (!isValidOwnerToken(ownerToken, process.env.OWNER_SESSION_SECRET)) {
      return { error: response(401, { error: 'Owner session expired. Sign in again.' }) }
    }
    return { type: 'owner', label: 'Aether', userId: null, guestSessionId: null }
  }

  const authorization = getHeader(event.headers, 'authorization')
  const accessToken = authorization.replace(/^Bearer\s+/i, '')
  if (!accessToken) return { error: response(401, { error: 'Sign in is required.' }) }

  const { data, error } = await admin.auth.getUser(accessToken)
  if (error || !data.user) return { error: response(401, { error: 'Sign in session is invalid.' }) }
  const isGuest = data.user.is_anonymous === true
  const displayName = data.user.user_metadata?.display_name
  const label = isGuest
    ? 'Guest'
    : typeof displayName === 'string' && displayName.trim() ? displayName : data.user.email || 'User'
  return {
    type: isGuest ? 'guest' : 'user',
    label,
    userId: data.user.id,
    guestSessionId: isGuest ? data.user.id : null,
  }
}

async function invokeChange(admin, actor, action, record = null, targetId = null, seedRows = null) {
  const { data, error } = await admin.rpc('apply_watchlist_change', {
    p_action: action,
    p_record: record,
    p_target_id: targetId,
    p_actor_type: actor.type,
    p_actor_label: actor.label,
    p_user_id: actor.userId,
    p_guest_session_id: actor.guestSessionId,
    p_seed_rows: seedRows,
  })
  if (error) throw error
  return data
}

function statusForError(error) {
  if (error.code === '42501') return 403
  if (error.code === 'P0002') return 404
  if (error.code === '23505') return 409
  if (['22023', '22P02', '23502', '23514'].includes(error.code)) return 400
  return 500
}

export async function handler(event) {
  if (!['GET', 'POST'].includes(event.httpMethod)) {
    return response(405, { error: 'Method not allowed.' })
  }

  let admin
  try {
    admin = getAdminClient()
  } catch {
    return response(503, { error: 'Cloud database is not configured.' })
  }

  try {
    if (event.httpMethod === 'GET') {
      await ensureSeeded(admin)
      const [entries, logs] = await Promise.all([
        loadAllRows(admin, 'watchlist_entries', 'tanggal_wib'),
        loadAllRows(admin, 'activity_logs', 'at'),
      ])
      return response(200, {
        entries: entries.map((entry) => ({ ...entry, createdBy: entry.author_label })),
        logs,
      })
    }

    let payload
    try {
      payload = parseBody(event)
    } catch {
      return response(400, { error: 'Invalid request body.' })
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return response(400, { error: 'Invalid request body.' })
    }
    const actor = await getActor(event, admin)
    if (actor.error) return actor.error
    if (!['create', 'update', 'delete', 'verify', 'reset'].includes(payload.action)) {
      return response(400, { error: 'Unsupported action.' })
    }
    if (['create', 'update'].includes(payload.action) && (
      !payload.record
      || typeof payload.record !== 'object'
      || Array.isArray(payload.record)
      || typeof payload.record.id !== 'string'
      || !payload.record.id.trim()
    )) {
      return response(400, { error: 'A report record is required.' })
    }
    if (['delete', 'verify'].includes(payload.action) && (typeof payload.id !== 'string' || !payload.id)) {
      return response(400, { error: 'A report id is required.' })
    }
    if (['verify', 'reset'].includes(payload.action) && actor.type !== 'owner') {
      return response(403, { error: 'Only the owner can perform this action.' })
    }

    if (payload.action === 'reset') {
      payload.seedRows = await loadSeedRows()
    }

    const data = await invokeChange(
      admin,
      actor,
      payload.action,
      payload.record,
      payload.id,
      payload.seedRows,
    )
    return response(200, { ok: true, entry: data })
  } catch (error) {
    console.error('Watchlist function failed:', error.message)
    return response(statusForError(error), {
      error: statusForError(error) === 500 ? 'Cloud database request failed.' : error.message,
    })
  }
}
