import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim()
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim()

export const cloudConfigured = Boolean(supabaseUrl && supabaseAnonKey)
export const cloudConfigurationIncomplete = Boolean(supabaseUrl || supabaseAnonKey) && !cloudConfigured
export const supabase = cloudConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: true,
        persistSession: true,
      },
    })
  : null

async function requestCloud(path, options = {}) {
  const response = await fetch(`/.netlify/functions/watchlist${path}`, options)
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error('Respons database tidak valid.')
  }
  if (!response.ok) throw new Error(result.error || 'Permintaan database gagal.')
  return result
}

export async function fetchCloudState(ownerToken) {
  return requestCloud('', ownerToken
    ? { headers: { 'x-owner-token': ownerToken } }
    : undefined)
}

export async function mutateCloud(action, payload, ownerToken) {
  const headers = { 'Content-Type': 'application/json' }
  if (ownerToken) {
    headers['x-owner-token'] = ownerToken
  } else {
    const { data, error } = await supabase.auth.getSession()
    if (error) throw error
    if (!data.session?.access_token) throw new Error('Sesi login tidak ditemukan. Silakan masuk kembali.')
    headers.Authorization = `Bearer ${data.session.access_token}`
  }

  return requestCloud('', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, ...payload }),
  })
}
