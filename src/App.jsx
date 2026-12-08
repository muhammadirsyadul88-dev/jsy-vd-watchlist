import { useEffect, useMemo, useRef, useState } from 'react'
import Papa from 'papaparse'
import {
  cloudConfigurationIncomplete, cloudConfigured, fetchCloudState, mutateCloud, supabase,
} from './services/watchlist.js'
import {
  Activity, ArrowDownToLine, ArrowUpRight, BadgeCheck, BookOpenCheck, Check,
  ChevronDown, CircleHelp, Clock3, Crown, Eye, EyeOff, FileJson2, FileSpreadsheet, Filter,
  Gamepad2, History, LogIn, LogOut, Menu, Pencil, Plus, Search, Settings2,
  ShieldAlert, ShieldCheck, Skull, SlidersHorizontal, Sparkles, Trash2, User,
  UserRoundPlus, Users, X,
} from 'lucide-react'

const DATA_KEY = 'jsy-vd-watchlist-data-v1'
const ACCOUNT_KEY = 'jsy-vd-watchlist-accounts-v1'
const LOG_KEY = 'jsy-vd-watchlist-log-v1'
const USER_KEY = 'jsy-vd-watchlist-session-v1'
const GUEST_OWNED_IDS_KEY = 'jsy_guest_owned_ids'
const CSV_URL = '/data/vd-list-2026-12-08.csv'

const clean = (value) => {
  if (value === null || value === undefined) return ''
  const text = String(value).trim()
  return text === '-' ? '' : text
}

function normalizeRecord(row, index) {
  return {
    ...row,
    id: row.id || `csv-${index}-${clean(row.usn_sc).toLowerCase()}`,
    tanggal_wib: clean(row.tanggal_wib),
    jam_wib: clean(row.jam_wib),
    verified: row.verified === true || clean(row.verified) === '✅',
    pengisi_list: clean(row.pengisi_list),
    usn_sc: clean(row.usn_sc),
    role: clean(row.role) === 'Killer' ? 'Killer' : 'Survi',
    sc_apa: clean(row.sc_apa),
    link_bukti: clean(row.link_bukti),
    status: clean(row.status).toLowerCase() === 'legit' ? 'legit' : 'sus',
    createdBy: clean(row.createdBy || row.author_label) || 'CSV Awal',
  }
}

function mapAuthUser(authUser) {
  const isGuest = authUser.is_anonymous === true
  const email = authUser.email || ''
  const displayName = authUser.user_metadata?.display_name
  return {
    id: authUser.id,
    username: isGuest ? 'guest' : email,
    name: isGuest ? 'Guest' : typeof displayName === 'string' && displayName.trim() ? displayName : email || 'User',
    role: isGuest ? 'guest' : 'member',
  }
}

function readStored(key, fallback) {
  try {
    const value = localStorage.getItem(key)
    return value ? JSON.parse(value) : fallback
  } catch {
    return fallback
  }
}

async function digest(text) {
  const bytes = new TextEncoder().encode(text)
  const result = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(result), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function makeId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function formatDate(value) {
  if (!value) return '—'
  const parsed = new Date(`${value}T00:00:00+07:00`)
  return Number.isNaN(parsed.getTime())
    ? value
    : new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' }).format(parsed)
}

function getPageItems(currentPage, totalPages) {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1)
  if (currentPage <= 4) return [1, 2, 3, 4, 5, '…', totalPages]
  if (currentPage >= totalPages - 3) {
    return [1, '…', ...Array.from({ length: 5 }, (_, index) => totalPages - 4 + index)]
  }
  return [1, '…', currentPage - 1, currentPage, currentPage + 1, '…', totalPages]
}

function IconButton({ title, onClick, children, danger = false }) {
  return (
    <button className={`icon-button ${danger ? 'icon-button-danger' : ''}`} title={title} aria-label={title} onClick={onClick}>
      {children}
    </button>
  )
}

function Modal({ title, description, onClose, children, wide = false }) {
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className={`modal-card ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-heading">
          <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
          <IconButton title="Tutup" onClick={onClose}><X size={18} /></IconButton>
        </div>
        {children}
      </section>
    </div>
  )
}

function App() {
  const [records, setRecords] = useState([])
  const [dataInitialized, setDataInitialized] = useState(false)
  const [logs, setLogs] = useState(() => cloudConfigured ? [] : readStored(LOG_KEY, []))
  const [accounts, setAccounts] = useState(() => readStored(ACCOUNT_KEY, []))
  const [user, setUser] = useState(() => {
    if (cloudConfigured) return null
    const storedUser = readStored(USER_KEY, null)
    return storedUser?.role === 'owner' ? null : storedUser
  })
  const [guestOwnedIds, setGuestOwnedIds] = useState(() => {
    const storedIds = readStored(GUEST_OWNED_IDS_KEY, [])
    return Array.isArray(storedIds) ? storedIds.filter((id) => typeof id === 'string') : []
  })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [activeTab, setActiveTab] = useState('data')
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('Semua')
  const [statusFilter, setStatusFilter] = useState('Semua')
  const [verifiedFilter, setVerifiedFilter] = useState('Semua')
  const [sort, setSort] = useState('Terbaru')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [modal, setModal] = useState('')
  const [editRecord, setEditRecord] = useState(null)
  const [authMode, setAuthMode] = useState('login')
  const [showPassword, setShowPassword] = useState(false)
  const [authError, setAuthError] = useState('')
  const [ownerToken, setOwnerToken] = useState('')
  const [storageStatus, setStorageStatus] = useState(cloudConfigured ? 'cloud-loading' : 'local')
  const [notice, setNotice] = useState('')
  const [mobileMenu, setMobileMenu] = useState(false)
  const tableRef = useRef(null)
  const isOwner = user?.role === 'owner'
  const canReport = user?.role === 'guest' || user?.role === 'member' || isOwner

  async function refreshCloudData(token = ownerToken) {
    if (!cloudConfigured) return
    const result = await fetchCloudState(token)
    setRecords(result.entries.map(normalizeRecord))
    setLogs(result.logs)
    setDataInitialized(true)
    setStorageStatus('cloud')
    setLoadError('')
  }

  async function changeCloudData(action, payload) {
    try {
      await mutateCloud(action, payload, ownerToken)
      await refreshCloudData(ownerToken)
    } catch (error) {
      if (isOwner && error.message.includes('Owner session expired')) {
        setOwnerToken('')
        setUser(null)
      }
      throw error
    }
  }

  useEffect(() => {
    if (cloudConfigured) {
      let active = true
      const loadCloudData = async () => {
        try {
          await refreshCloudData('')
        } catch (error) {
          if (!active) return
          setLoadError(`Database cloud gagal dimuat: ${error.message}`)
          setStorageStatus('error')
          setLoading(false)
        } finally {
          if (active) setLoading(false)
        }
      }
      loadCloudData()
      const channel = supabase
        .channel('shared-watchlist')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'watchlist_entries' }, loadCloudData)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_logs' }, loadCloudData)
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            setStorageStatus((current) => current === 'cloud-retrying' ? 'cloud' : current)
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            setStorageStatus('cloud-retrying')
            setLoadError('Realtime terputus; data akan diperbarui saat koneksi pulih.')
          }
        })
      const refreshInterval = window.setInterval(loadCloudData, 30000)
      return () => {
        active = false
        window.clearInterval(refreshInterval)
        supabase.removeChannel(channel)
      }
    }

    const cached = readStored(DATA_KEY, null)
    if (Array.isArray(cached)) {
      setRecords(cached.map(normalizeRecord))
      setDataInitialized(true)
      setLoading(false)
      return
    }
    Papa.parse(CSV_URL, {
      download: true,
      header: true,
      skipEmptyLines: true,
      complete: (result) => {
        const rows = result.data.map(normalizeRecord)
        setRecords(rows)
        localStorage.setItem(DATA_KEY, JSON.stringify(rows))
        setDataInitialized(true)
        setLoading(false)
      },
      error: (error) => {
        setLoadError(`Data CSV gagal dimuat: ${error.message}`)
        setLoading(false)
      },
    })
  }, [])

  useEffect(() => {
    if (!cloudConfigured && dataInitialized) localStorage.setItem(DATA_KEY, JSON.stringify(records))
  }, [records, dataInitialized])
  useEffect(() => { if (!cloudConfigured) localStorage.setItem(LOG_KEY, JSON.stringify(logs)) }, [logs])
  useEffect(() => { if (!cloudConfigured) localStorage.setItem(ACCOUNT_KEY, JSON.stringify(accounts)) }, [accounts])
  useEffect(() => { if (!cloudConfigured) localStorage.setItem(GUEST_OWNED_IDS_KEY, JSON.stringify(guestOwnedIds)) }, [guestOwnedIds])
  useEffect(() => {
    if (cloudConfigured) return
    if (!dataInitialized || user?.role !== 'guest') return
    if (accounts.some((account) => account.username.toLowerCase() === user.username.toLowerCase())) return

    const legacyGuestIds = records
      .filter((record) => record.createdBy.toLowerCase() === user.username.toLowerCase())
      .map((record) => record.id)
      .filter((id) => !guestOwnedIds.includes(id))
    if (legacyGuestIds.length) {
      setGuestOwnedIds((current) => [...new Set([...current, ...legacyGuestIds])])
    }
  }, [accounts, dataInitialized, guestOwnedIds, records, user])
  useEffect(() => {
    if (cloudConfigured) return
    if (user?.role === 'owner') localStorage.removeItem(USER_KEY)
    else if (user) localStorage.setItem(USER_KEY, JSON.stringify(user))
    else localStorage.removeItem(USER_KEY)
  }, [user])

  useEffect(() => {
    if (!cloudConfigured) return undefined
    let active = true
    supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return
      if (error) {
        setNotice(`Sesi login gagal dimuat: ${error.message}`)
        return
      }
      setUser(data.session ? mapAuthUser(data.session.user) : null)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setOwnerToken('')
      setUser(session ? mapAuthUser(session.user) : null)
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  const filteredRecords = useMemo(() => {
    const term = search.trim().toLowerCase()
    const result = records.filter((record) => {
      const matchesSearch = !term || [record.usn_sc, record.pengisi_list, record.sc_apa].some((value) => value.toLowerCase().includes(term))
      const matchesRole = roleFilter === 'Semua' || record.role === roleFilter
      const matchesStatus = statusFilter === 'Semua' || record.status === statusFilter
      const matchesVerified = verifiedFilter === 'Semua' || (verifiedFilter === 'Verified' ? record.verified : !record.verified)
      return matchesSearch && matchesRole && matchesStatus && matchesVerified
    })
    if (sort === 'Abjad USN A-Z') result.sort((a, b) => a.usn_sc.localeCompare(b.usn_sc))
    else if (sort === 'Abjad USN Z-A') result.sort((a, b) => b.usn_sc.localeCompare(a.usn_sc))
    else result.sort((a, b) => `${b.tanggal_wib} ${b.jam_wib}`.localeCompare(`${a.tanggal_wib} ${a.jam_wib}`))
    return result
  }, [records, search, roleFilter, statusFilter, verifiedFilter, sort])

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const pageItems = getPageItems(currentPage, totalPages)
  const visibleRecords = filteredRecords.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const firstVisible = filteredRecords.length ? (currentPage - 1) * pageSize + 1 : 0
  const lastVisible = Math.min(currentPage * pageSize, filteredRecords.length)

  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const stats = useMemo(() => ({
    total: records.length,
    killer: records.filter((row) => row.role === 'Killer').length,
    survi: records.filter((row) => row.role === 'Survi').length,
    sus: records.filter((row) => row.status === 'sus').length,
    legit: records.filter((row) => row.status === 'legit').length,
    verified: records.filter((row) => row.verified).length,
  }), [records])

  function pushLog(action, record, detail = '') {
    setLogs((current) => [{
      id: makeId(),
      action,
      usn: record?.usn_sc || '—',
      actor: user?.name || 'Guest',
      detail,
      at: new Date().toISOString(),
    }, ...current])
  }

  function permitted(record) {
    if (cloudConfigured) {
      return isOwner || Boolean(user?.id && record.user_id === user.id)
    }
    return isOwner
      || (user?.role === 'guest' && guestOwnedIds.includes(record.id))
      || (user?.role === 'member' && record.createdBy === user.username)
  }

  function navigateToPage(nextPage) {
    const targetPage = Math.max(1, Math.min(nextPage, totalPages))
    if (targetPage === currentPage) return
    setPage(targetPage)
    tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function openEditor(record = null) {
    if (record && !permitted(record)) {
      setNotice('Akses terbatas: kamu hanya dapat mengubah laporan milikmu sendiri.')
      return
    }
    setEditRecord(record)
    setModal(record ? 'edit' : 'new')
  }

  async function saveRecord(form) {
    if (editRecord && !permitted(editRecord)) {
      setNotice('Akses terbatas: kamu hanya dapat mengubah laporan milikmu sendiri.')
      return
    }

    const normalized = {
      ...form,
      id: editRecord?.id || makeId(),
      createdBy: editRecord?.createdBy || (cloudConfigured ? user?.name : user?.username) || 'guest',
      verified: isOwner && editRecord ? Boolean(form.verified) : Boolean(editRecord?.verified),
    }
    if (cloudConfigured) {
      try {
        await changeCloudData(editRecord ? 'update' : 'create', {
          id: editRecord?.id,
          record: normalized,
        })
        setNotice(editRecord ? 'Perubahan laporan berhasil disimpan.' : 'Laporan berhasil ditambahkan.')
        setModal('')
        setEditRecord(null)
      } catch (error) {
        setNotice(`Penyimpanan gagal: ${error.message}`)
      }
      return
    }

    if (editRecord) {
      setRecords((current) => current.map((row) => row.id === editRecord.id ? normalized : row))
      if (editRecord.usn_sc !== normalized.usn_sc) {
        pushLog('Rename USN', normalized, `Username lama: ${editRecord.usn_sc} → ${normalized.usn_sc}`)
      } else {
        pushLog('Edit laporan', normalized, `Detail laporan ${normalized.usn_sc} diperbarui.`)
      }
      setNotice('Perubahan laporan berhasil disimpan.')
    } else {
      setRecords((current) => [normalized, ...current])
      if (user?.role === 'guest') {
        setGuestOwnedIds((current) => current.includes(normalized.id) ? current : [...current, normalized.id])
      }
      pushLog('Tambah laporan', normalized, 'Laporan baru ditambahkan ke daftar.')
      setNotice('Laporan berhasil ditambahkan.')
    }
    setModal('')
    setEditRecord(null)
  }

  async function deleteRecord(record) {
    if (!permitted(record)) {
      setNotice('Kamu tidak memiliki izin untuk menghapus laporan ini.')
      return
    }
    if (!window.confirm(`Hapus laporan untuk ${record.usn_sc || 'username ini'}? Tindakan ini tidak dapat dibatalkan.`)) return
    if (cloudConfigured) {
      try {
        await changeCloudData('delete', { id: record.id })
        setNotice('Laporan dihapus dan dicatat di Log.')
      } catch (error) {
        setNotice(`Penghapusan gagal: ${error.message}`)
      }
      return
    }
    setRecords((current) => current.filter((row) => row.id !== record.id))
    setGuestOwnedIds((current) => current.filter((id) => id !== record.id))
    pushLog('Hapus laporan', record, `Laporan ${record.usn_sc} dihapus setelah konfirmasi.`)
    setNotice('Laporan dihapus dan dicatat di Log.')
  }

  async function toggleVerified(record) {
    if (!isOwner) return
    if (cloudConfigured) {
      try {
        await changeCloudData('verify', { id: record.id })
      } catch (error) {
        setNotice(`Verifikasi gagal: ${error.message}`)
      }
      return
    }
    const updated = { ...record, verified: !record.verified }
    setRecords((current) => current.map((row) => row.id === record.id ? updated : row))
    pushLog(updated.verified ? 'Verifikasi' : 'Batalkan verifikasi', updated, updated.verified ? 'Status ✅ diaktifkan.' : 'Status ✅ dinonaktifkan.')
  }

  async function resetCsv() {
    if (!isOwner) return
    const resetWarning = cloudConfigured
      ? 'Reset seluruh data bersama ke 343 data CSV awal? Semua laporan dan perubahan bersama akan diganti.'
      : 'Reset seluruh data ke 343 data CSV awal? Semua laporan dan perubahan lokal akan diganti.'
    if (!window.confirm(resetWarning)) return
    if (cloudConfigured) {
      try {
        await changeCloudData('reset', {})
        setNotice('Data berhasil di-reset ke CSV awal (343 baris).')
      } catch (error) {
        setNotice(`Reset gagal: ${error.message}`)
      }
      return
    }
    Papa.parse(CSV_URL, {
      download: true,
      header: true,
      skipEmptyLines: true,
      complete: (result) => {
        const rows = result.data.map(normalizeRecord)
        setRecords(rows)
        setGuestOwnedIds([])
        pushLog('Reset data', null, `Data dipulihkan dari CSV awal (${rows.length} baris).`)
        setNotice(`Data berhasil di-reset ke CSV awal (${rows.length} baris).`)
      },
      error: (error) => setNotice(`Reset gagal: ${error.message}`),
    })
  }

  function downloadFile(type) {
    if (!isOwner) return
    const data = type === 'json'
      ? JSON.stringify(records, null, 2)
      : Papa.unparse(records.map(({ id, createdBy, ...row }) => ({ ...row, verified: row.verified ? '✅' : '' })))
    const blob = new Blob([data], { type: type === 'json' ? 'application/json' : 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `jsy-vd-watchlist-${new Date().toISOString().slice(0, 10)}.${type}`
    anchor.click()
    URL.revokeObjectURL(url)
    if (!cloudConfigured) pushLog('Ekspor data', null, `Data diekspor sebagai ${type.toUpperCase()}.`)
  }

  function closeAuthModal() {
    setShowPassword(false)
    setModal('')
  }

  async function submitAuth(event) {
    event.preventDefault()
    setAuthError('')
    const form = new FormData(event.currentTarget)
    const username = String(form.get('username') || '').trim()
    const password = String(form.get('password') || '')
    const displayName = String(form.get('displayName') || '').trim()
    if (authMode === 'register') {
      if (!displayName || !username || password.length < 6) {
        setAuthError('Lengkapi nama, username/email, dan password minimal 6 karakter.')
        return
      }
      if (username.toLowerCase() === 'aether') {
        setAuthError('Username Aether khusus Owner dan tidak dapat didaftarkan.')
        return
      }
      if (username.toLowerCase() === 'guest') {
        setAuthError('Username Guest dikhususkan untuk sesi Guest.')
        return
      }
      if (cloudConfigured) {
        if (!username.includes('@')) {
          setAuthError('Masukkan alamat email yang valid untuk mendaftar.')
          return
        }
        const { data, error } = await supabase.auth.signUp({
          email: username,
          password,
          options: { data: { display_name: displayName } },
        })
        if (error) {
          setAuthError(error.message)
          return
        }
        closeAuthModal()
        if (data.session && data.user) {
          setUser(mapAuthUser(data.user))
          setNotice(`Selamat datang, ${displayName}!`)
        } else {
          setNotice('Pendaftaran berhasil. Periksa email untuk mengonfirmasi akun sebelum masuk.')
        }
        return
      }
      if (accounts.some((account) => account.username.toLowerCase() === username.toLowerCase())) {
        setAuthError('Username/email tersebut sudah terdaftar.')
        return
      }
      const salt = makeId()
      const account = { username, name: displayName, salt, passwordHash: await digest(`${salt}:${password}`) }
      setAccounts((current) => [...current, account])
      setUser({ username, name: displayName, role: 'member' })
      closeAuthModal()
      setNotice(`Selamat datang, ${displayName}!`)
      return
    }
    if (username.toLowerCase() === 'aether') {
      let response
      try {
        response = await fetch('/.netlify/functions/owner-auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: password }),
        })
      } catch {
        setAuthError('Server verifikasi Owner tidak dapat dihubungi. Coba lagi.')
        return
      }
      if (response.status === 401) {
        setAuthError('Username atau PIN tidak valid.')
        return
      }
      if (!response.ok) {
        setAuthError(response.status === 503
          ? 'Konfigurasi autentikasi Owner di server belum lengkap.'
          : 'Verifikasi Owner gagal. Coba lagi.')
        return
      }
      let result
      try {
        result = await response.json()
      } catch {
        setAuthError('Respons verifikasi Owner tidak valid. Coba lagi.')
        return
      }
      if (result.authenticated !== true) {
        setAuthError('Username atau PIN tidak valid.')
        return
      }
      if (typeof result.token !== 'string') {
        setAuthError('Token sesi Owner tidak tersedia. Coba lagi.')
        return
      }
      if (cloudConfigured) {
        const { error } = await supabase.auth.signOut()
        if (error) {
          setAuthError(`Sesi user sebelumnya gagal ditutup: ${error.message}`)
          return
        }
      }
      setOwnerToken(result.token)
      setUser({ username: 'Aether', name: 'Aether', role: 'owner' })
      closeAuthModal()
      setNotice('Owner Mode aktif. Akses penuh tersedia.')
      return
    }
    if (cloudConfigured) {
      if (!username.includes('@')) {
        setAuthError('Gunakan alamat email untuk masuk dengan Supabase Auth.')
        return
      }
      const { data, error } = await supabase.auth.signInWithPassword({ email: username, password })
      if (error) {
        setAuthError(error.message)
        return
      }
      if (!data.user) {
        setAuthError('Akun tidak ditemukan.')
        return
      }
      setOwnerToken('')
      setUser(mapAuthUser(data.user))
      closeAuthModal()
      setNotice(`Berhasil masuk sebagai ${mapAuthUser(data.user).name}.`)
      return
    }
    const account = accounts.find((item) => item.username.toLowerCase() === username.toLowerCase())
    if (!account || !account.passwordHash || await digest(`${account.salt}:${password}`) !== account.passwordHash) {
      setAuthError('Username atau PIN tidak valid.')
      return
    }
    setUser({ username: account.username, name: account.name, role: 'member' })
    closeAuthModal()
    setNotice(`Berhasil masuk sebagai ${account.name}.`)
  }

  function googleSignIn(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const email = String(form.get('googleEmail') || '').trim()
    if (!email || !email.includes('@')) {
      setAuthError('Masukkan alamat email yang valid untuk simulasi Google.')
      return
    }
    const existing = accounts.find((account) => account.username.toLowerCase() === email.toLowerCase())
    if (existing) {
      setUser({ username: existing.username, name: existing.name, role: 'member' })
    } else {
      const name = email.split('@')[0].replace(/[._-]/g, ' ')
      const account = { username: email, name, google: true }
      setAccounts((current) => [...current, account])
      setUser({ username: email, name, role: 'member' })
    }
    closeAuthModal()
    setNotice(`Berhasil masuk dengan akun Google simulasi: ${email}`)
  }

  async function enterGuest() {
    if (!cloudConfigured) {
      setUser({ username: 'guest', name: 'Guest', role: 'guest' })
      closeAuthModal()
      setNotice('Kamu masuk sebagai Guest.')
      return
    }
    const { data, error } = await supabase.auth.signInAnonymously()
    if (error) {
      setAuthError(`Sesi Guest gagal dibuat: ${error.message}`)
      return
    }
    if (!data.user) {
      setAuthError('Sesi Guest tidak berhasil dibuat. Coba lagi.')
      return
    }
    setUser(mapAuthUser(data.user))
    closeAuthModal()
    setNotice('Kamu masuk sebagai Guest.')
  }

  function signOut() {
    if (isOwner) {
      setOwnerToken('')
      setUser(null)
      setNotice('Kamu telah keluar.')
      return
    }
    if (cloudConfigured) {
      supabase.auth.signOut().then(({ error }) => {
        if (error) {
          setNotice(`Keluar gagal: ${error.message}`)
          return
        }
        setUser(null)
        setNotice('Kamu telah keluar.')
      })
      return
    }
    setUser(null)
    setNotice('Kamu telah keluar.')
  }

  const userLabel = user ? user.name : 'Guest'

  return (
    <div className="app-shell">
      <div className="ambient ambient-one" /><div className="ambient ambient-two" />
      <header className="site-header">
        <div className="header-inner">
          <a className="brand-lockup" href="#" aria-label="JSY Family home">
            <img className="brand-logo" src="/assets/logo-jsy.png" alt="JSY Family In Your Area" />
            <span className="brand-divider" />
            <span className="brand-copy"><strong>JSY FAMILY</strong><small>VIOLENCE DISTRICT</small></span>
          </a>
          <nav className={`header-nav ${mobileMenu ? 'nav-open' : ''}`}>
            <button className={`nav-link ${activeTab === 'data' ? 'nav-active' : ''}`} onClick={() => { setActiveTab('data'); setMobileMenu(false) }}><BookOpenCheck size={16} /> Watchlist</button>
            <button className={`nav-link ${activeTab === 'log' ? 'nav-active' : ''}`} onClick={() => { setActiveTab('log'); setMobileMenu(false) }}><History size={16} /> Activity log</button>
            <a className="tiktok-link" href="https://www.tiktok.com/@jisooyaa_blackpink" target="_blank" rel="noreferrer">
              <img src="/assets/icon logo tiktok.jpg" alt="" /><span>@jisooyaa_blackpink</span><ArrowUpRight size={14} />
            </a>
          </nav>
          <div className="header-actions">
            <div className="user-chip"><span className={`user-avatar ${isOwner ? 'avatar-owner' : ''}`}>{isOwner ? <Crown size={15} /> : <User size={15} />}</span><span>{userLabel}</span>{isOwner && <span className="owner-tag">OWNER</span>}</div>
            {user
              ? <button className="button button-quiet header-login" onClick={signOut}><LogOut size={15} /> Keluar</button>
              : <button className="button button-primary header-login" onClick={() => { setAuthMode('login'); setShowPassword(false); setAuthError(''); setModal('auth') }}><LogIn size={15} /> Masuk</button>}
            <button className="mobile-menu" onClick={() => setMobileMenu((open) => !open)} aria-label="Buka menu"><Menu size={20} /></button>
          </div>
        </div>
      </header>

      <main className="main-content">
        <section className="hero-section">
          <div className="hero-copy">
            <div className="eyebrow"><span className="live-dot" /> COMMUNITY INTELLIGENCE <span className="eyebrow-separator">/</span> RANKED 1V4</div>
            <h1>Violence District<br /><span>Watchlist</span></h1>
            <p className="hero-description">Ruang pencatatan laporan komunitas untuk pertandingan Ranked. Transparan, terstruktur, dan tetap mengutamakan bukti.</p>
            <div className="hero-meta"><span><Gamepad2 size={15} /> 1 Killer vs 4 Survivor</span><span className="meta-divider" /><span><Clock3 size={14} /> Waktu WIB</span><span className="hero-credit">By <b>Aether</b></span></div>
          </div>
          <div className="hero-side">
            <div className="hero-emblem"><div className="emblem-ring"><ShieldAlert size={36} strokeWidth={1.4} /></div><span>JSY<br />FAMILY</span><Sparkles className="emblem-sparkle" size={16} /></div>
            <div className="hero-side-caption">Laporan komunitas<br /><b>ditinjau dengan konteks.</b></div>
          </div>
        </section>

        <section className="stats-grid" aria-label="Ringkasan statistik">
          <StatCard label="Total data" value={stats.total} icon={<Users />} accent="pink" helper="seluruh laporan" />
          <StatCard label="Killer" value={stats.killer} icon={<Skull />} accent="violet" helper="role Killer" />
          <StatCard label="Survi" value={stats.survi} icon={<ShieldCheck />} accent="blue" helper="role Survivor" />
          <StatCard label="Sus" value={stats.sus} icon={<ShieldAlert />} accent="amber" helper="perlu ditinjau" />
          <StatCard label="Legit" value={stats.legit} icon={<BadgeCheck />} accent="green" helper="status legit" />
          <StatCard label="Terverifikasi" value={stats.verified} icon={<Check />} accent="rose" helper="oleh tim" />
        </section>

        <div className="disclaimer"><CircleHelp size={17} /><p>Daftar ini adalah catatan laporan komunitas dan verifikasi tim untuk Ranked Violence District. Periksa <b>bukti</b> dan konteks sebelum mengambil kesimpulan—status laporan bukan vonis akhir.</p></div>

        <section className="content-card">
          <div className="content-heading">
            <div><div className="section-kicker">ARSIP KOMUNITAS <span>•</span> {filteredRecords.length} HASIL</div><h2>{activeTab === 'data' ? 'Laporan watchlist' : 'Riwayat aktivitas'}</h2></div>
            <div className="content-controls">
              {activeTab === 'data' && <button className="button button-primary" onClick={() => canReport ? openEditor() : (setAuthMode('login'), setShowPassword(false), setModal('auth'))}><Plus size={16} /> Tambah laporan</button>}
              {isOwner && activeTab === 'data' && <button className="button button-outline" onClick={() => setModal('settings')}><Settings2 size={16} /> Owner tools</button>}
            </div>
          </div>

          {activeTab === 'data' ? <>
            <div className="filter-toolbar">
              <label className="search-field"><Search size={17} /><input value={search} onChange={(event) => { setPage(1); setSearch(event.target.value) }} placeholder="Cari USN, pengisi list, atau indikasi..." /><kbd>⌕</kbd></label>
              <div className="filter-group">
                <label className="select-wrap"><span>Role</span><select value={roleFilter} onChange={(event) => { setPage(1); setRoleFilter(event.target.value) }}><option>Semua</option><option>Killer</option><option>Survi</option></select><ChevronDown size={14} /></label>
                <label className="select-wrap"><span>Status</span><select value={statusFilter} onChange={(event) => { setPage(1); setStatusFilter(event.target.value) }}><option>Semua</option><option value="sus">sus</option><option value="legit">legit</option></select><ChevronDown size={14} /></label>
                <label className="select-wrap"><span>Verified</span><select value={verifiedFilter} onChange={(event) => { setPage(1); setVerifiedFilter(event.target.value) }}><option>Semua</option><option>Verified</option><option>Belum Verified</option></select><ChevronDown size={14} /></label>
                <label className="select-wrap sort-select"><span>Urutkan</span><select value={sort} onChange={(event) => { setPage(1); setSort(event.target.value) }}><option>Terbaru</option><option>Abjad USN A-Z</option><option>Abjad USN Z-A</option></select><ChevronDown size={14} /></label>
              </div>
            </div>
            <div className="active-filters"><SlidersHorizontal size={13} /><span>Filter aktif</span><span className="filter-pill">{roleFilter}</span><span className="filter-pill">{statusFilter}</span><span className="filter-pill">{verifiedFilter}</span></div>
            {loadError && <div className="error-banner">{loadError}{!cloudConfigured && ' Pastikan server Vite berjalan dan CSV tersedia di folder public/data.'}</div>}
            {loading ? <div className="empty-state"><div className="loading-spinner" /><b>Memuat arsip komunitas...</b></div> : (
              <div className="table-scroll" ref={tableRef}>
                <table className="report-table">
                  <thead><tr><th className="row-number-heading">No.</th><th>Username Roblox</th><th>Role</th><th>Indikasi / catatan</th><th>Pelapor</th><th>Tanggal · WIB</th><th>Status</th><th>Bukti</th><th>Verifikasi</th><th>Aksi</th></tr></thead>
                  <tbody>
                    {visibleRecords.map((record, index) => {
                      const rowNumber = (currentPage - 1) * pageSize + index + 1
                      return <tr key={record.id}>
                      <td className="row-number" aria-label={`Nomor urut ${rowNumber}`}>{rowNumber}</td>
                      <td><div className="username-cell"><span className="username-avatar">{record.usn_sc.slice(0, 1).toUpperCase() || '?'}</span><div><strong>{record.usn_sc || '—'}</strong><small>{record.verified && <span className="verified-inline"><BadgeCheck size={12} /> verified</span>}{!record.verified && record.createdBy !== 'CSV Awal' && <span className="row-owner">by {record.createdBy}</span>}</small></div></div></td>
                      <td><span className={`role-badge ${record.role === 'Killer' ? 'role-killer' : 'role-survi'}`}>{record.role}</span></td>
                      <td className="note-cell" title={record.sc_apa}>{record.sc_apa || <span className="muted">Tidak ada catatan</span>}</td>
                      <td className="reporter-cell">{record.pengisi_list || '—'}</td>
                      <td className="date-cell"><b>{formatDate(record.tanggal_wib)}</b><small>{record.jam_wib || '—'} WIB</small></td>
                      <td><span className={`status-badge ${record.status === 'sus' ? 'status-sus' : 'status-legit'}`}><span />{record.status}</span></td>
                      <td>{record.link_bukti ? <a className="evidence-link" href={record.link_bukti} target="_blank" rel="noreferrer">Lihat <ArrowUpRight size={12} /></a> : <span className="muted">—</span>}</td>
                      <td>{isOwner ? <button className={`verify-toggle ${record.verified ? 'is-verified' : ''}`} title="Ubah verifikasi" onClick={() => toggleVerified(record)}>{record.verified ? <><BadgeCheck size={15} /> ✅</> : <><span className="verify-empty" /> Tandai</>}</button> : record.verified ? <span className="verify-static"><BadgeCheck size={14} /> ✅</span> : <span className="muted">—</span>}</td>
                      <td className="actions-cell"><div className="row-actions">{permitted(record) ? <>
                        <button className="row-action-button row-action-edit" title="Edit detail atau Rename USN" onClick={() => openEditor(record)}><Pencil size={13} /><span>Edit</span></button>
                        <button className="row-action-button row-action-delete" title="Hapus laporan" onClick={() => deleteRecord(record)}><Trash2 size={13} /><span>Hapus</span></button>
                      </> : <span className="muted action-lock">—</span>}</div></td>
                    </tr>
                    })}
                    {!filteredRecords.length && <tr><td colSpan="10"><div className="empty-state"><Filter size={22} /><b>Tidak ada laporan yang cocok</b><span>Coba ubah kata pencarian atau filter.</span></div></td></tr>}
                  </tbody>
                </table>
              </div>
            )}
            <div className="table-footer">
              <div className="table-footer-summary">
                <span>Menampilkan <b>{firstVisible}–{lastVisible}</b> dari {filteredRecords.length} laporan</span>
                <span className={`storage-indicator ${storageStatus === 'error' || storageStatus === 'cloud-retrying' ? 'storage-error' : ''}`}><span className="footer-dot" />{storageStatus === 'cloud'
                  ? 'Database bersama Supabase · realtime aktif'
                  : storageStatus === 'cloud-loading'
                    ? 'Menghubungkan database bersama…'
                    : storageStatus === 'cloud-retrying'
                      ? 'Database bersama · realtime terputus'
                    : storageStatus === 'error'
                      ? 'Database cloud gagal dimuat'
                      : cloudConfigurationIncomplete
                        ? 'Konfigurasi Supabase belum lengkap · mode localStorage'
                        : 'Mode lokal · data tersimpan di browser ini'}</span>
              </div>
              <div className="pagination-panel">
                <label className="page-size-control">Baris
                  <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }} aria-label="Jumlah data per halaman">
                    <option value="10">10</option><option value="20">20</option><option value="50">50</option>
                  </select>
                </label>
                <nav className="pagination-controls" aria-label="Navigasi halaman">
                  <button className="page-button page-arrow" onClick={() => navigateToPage(currentPage - 1)} disabled={currentPage === 1} aria-label="Halaman sebelumnya">&lt;</button>
                  {pageItems.map((item, index) => item === '…'
                    ? <span className="page-ellipsis" key={`ellipsis-${index}`} aria-hidden="true">…</span>
                    : <button className={`page-button ${item === currentPage ? 'page-active' : ''}`} key={item} onClick={() => navigateToPage(item)} aria-label={`Halaman ${item}`} aria-current={item === currentPage ? 'page' : undefined}>{item}</button>)}
                  <button className="page-button page-arrow" onClick={() => navigateToPage(currentPage + 1)} disabled={currentPage === totalPages} aria-label="Halaman berikutnya">&gt;</button>
                </nav>
                <span className="page-indicator">Page <b>{currentPage}</b> of {totalPages}</span>
              </div>
            </div>
          </> : <div className="activity-list">
            {logs.length ? logs.map((log) => <article className="activity-item" key={log.id}><span className="activity-icon"><Activity size={17} /></span><div className="activity-body"><div><b>{log.action}</b><span>•</span><strong>{log.usn}</strong></div><p>{log.detail}</p><small>Oleh {log.actor} · {new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(new Date(log.at))} WIB</small></div></article>) : <div className="empty-state"><History size={22} /><b>Belum ada aktivitas</b><span>Perubahan dan penghapusan akan tercatat di sini.</span></div>}
          </div>}
        </section>

        <footer className="site-footer"><div className="footer-brand"><img src="/assets/logo-jsy.png" alt="" /><span>JSY Family <small>In Your Area</small></span></div><span className="footer-note">Community reports · Ranked Violence District</span><span className="footer-credit">Built with care by <b>Aether</b><span className="footer-divider">/</span> Owner & Admin: <b>Aether</b></span></footer>
      </main>

      {notice && <div className="toast" role="status"><Check size={16} />{notice}<button onClick={() => setNotice('')} aria-label="Tutup"><X size={15} /></button></div>}

      {(modal === 'new' || modal === 'edit') && <RecordModal record={editRecord} owner={isOwner} onClose={() => setModal('')} onSave={saveRecord} />}

      {modal === 'auth' && <Modal title="Masuk ke JSY Family" description="Pilih cara masuk untuk mengelola laporan komunitas." onClose={closeAuthModal}>
        <div className="auth-tabs"><button className={authMode === 'login' ? 'auth-tab-selected' : ''} onClick={() => { setAuthMode('login'); setShowPassword(false); setAuthError('') }}>Masuk</button><button className={authMode === 'register' ? 'auth-tab-selected' : ''} onClick={() => { setAuthMode('register'); setShowPassword(false); setAuthError('') }}>Register</button></div>
        <form className="form-stack" onSubmit={submitAuth}>
          {authMode === 'register' && <label>Nama tampilan<input name="displayName" placeholder="Nama yang ditampilkan" autoComplete="name" required /></label>}
          <label>{cloudConfigured
            ? authMode === 'login' ? 'Email atau Aether (Owner)' : 'Email'
            : 'Username / email'}<input name="username" type={cloudConfigured && authMode === 'register' ? 'email' : 'text'} placeholder={cloudConfigured
              ? authMode === 'login' ? 'email atau Aether' : 'nama@email.com'
              : 'username atau email'} autoComplete={authMode === 'login' ? 'username' : 'email'} required /></label>
          <label className="password-field"><span>Password</span><span className="password-input-wrap"><input id="auth-password" name="password" type={showPassword ? 'text' : 'password'} placeholder={authMode === 'login' ? 'Masukkan password' : 'Minimal 6 karakter'} autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} required minLength={authMode === 'register' ? 6 : undefined} /><button className="password-toggle" type="button" onClick={() => setShowPassword((visible) => !visible)} aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'} title={showPassword ? 'Sembunyikan password' : 'Tampilkan password'} aria-controls="auth-password">{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></span></label>
          {authError && <p className="form-error">{authError}</p>}
          <button className="button button-primary button-full" type="submit">{authMode === 'register' ? <><UserRoundPlus size={16} /> Buat akun</> : <><LogIn size={16} /> Masuk</>}</button>
        </form>
        {!cloudConfigured && <><div className="auth-separator"><span />atau<span /></div>
          <form className="google-form" onSubmit={googleSignIn}><label className="google-mark">G</label><input name="googleEmail" type="email" placeholder="Email akun Google (simulasi)" aria-label="Email akun Google simulasi" required /><button className="button button-outline" type="submit">Masuk dengan Google</button></form></>}
        <div className="guest-entry"><div><b>Lanjut sebagai Guest</b><small>Bisa cari, filter, dan mengirim laporan baru.</small></div><button className="button button-quiet" onClick={enterGuest}>Masuk Guest <ArrowUpRight size={14} /></button></div>
      </Modal>}

      {modal === 'settings' && <Modal title="Owner tools" description="Aksi khusus Owner Mode untuk mengelola arsip bersama." onClose={() => { setModal(''); setAuthError('') }} wide>
        <div className="owner-tools-grid">
          <button className="tool-card" onClick={() => downloadFile('csv')}><span><FileSpreadsheet size={19} /></span><b>Ekspor CSV</b><small>Unduh data untuk spreadsheet</small></button>
          <button className="tool-card" onClick={() => downloadFile('json')}><span><FileJson2 size={19} /></span><b>Ekspor JSON</b><small>Unduh data terstruktur</small></button>
          <button className="tool-card tool-reset" onClick={resetCsv}><span><ArrowDownToLine size={19} /></span><b>Reset ke Data CSV Awal</b><small>Pulihkan isi dari 343 data awal</small></button>
        </div>
        <p className="security-note"><ShieldAlert size={14} /> PIN Owner diverifikasi di server dan perubahan cloud diperiksa sebelum disimpan. Untuk mengganti PIN produksi, ubah OWNER_PIN di Netlify lalu deploy ulang. Mode localStorage hanya simulasi lokal.</p>
      </Modal>}
    </div>
  )
}

function StatCard({ label, value, icon, accent, helper }) {
  return <article className={`stat-card stat-${accent}`}><div className="stat-top"><span>{label}</span><span className="stat-icon">{icon}</span></div><div className="stat-value">{value.toLocaleString('id-ID')}</div><div className="stat-helper">{helper}</div></article>
}

function RecordModal({ record, owner, onClose, onSave }) {
  const [error, setError] = useState('')
  const [linkValue, setLinkValue] = useState(record?.link_bukti || '')
  function submit(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const usn = clean(form.get('usn_sc'))
    if (!usn) {
      setError('Username Roblox wajib diisi.')
      return
    }
    const evidence = clean(form.get('link_bukti'))
    if (evidence && !/^https?:\/\//i.test(evidence)) {
      setError('Link bukti harus diawali http:// atau https://.')
      return
    }
    onSave({
      tanggal_wib: clean(form.get('tanggal_wib')),
      jam_wib: clean(form.get('jam_wib')),
      verified: Boolean(form.get('verified')),
      pengisi_list: clean(form.get('pengisi_list')),
      usn_sc: usn,
      role: form.get('role') === 'Killer' ? 'Killer' : 'Survi',
      sc_apa: clean(form.get('sc_apa')),
      link_bukti: evidence,
      status: form.get('status') === 'legit' ? 'legit' : 'sus',
    })
  }
  const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const nowTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
  return <Modal title={record ? 'Edit / Rename laporan' : 'Tambah laporan'} description={record ? 'Perubahan username dan detail akan dicatat di Activity Log.' : 'Pastikan username, role, dan bukti sudah diperiksa.'} onClose={onClose} wide>
    <form className="form-stack record-form" onSubmit={submit}>
      <div className="form-grid">
        <label>Username Roblox (USN)<input name="usn_sc" defaultValue={record?.usn_sc || ''} placeholder="Contoh: RobloxUser123" required /></label>
        <label>Role<select name="role" defaultValue={record?.role || 'Killer'}><option>Killer</option><option>Survi</option></select></label>
        <label>Tanggal (WIB)<input name="tanggal_wib" type="date" defaultValue={record?.tanggal_wib || now} /></label>
        <label>Jam (WIB)<input name="jam_wib" type="time" defaultValue={record?.jam_wib || nowTime} /></label>
        <label>Status laporan<select name="status" defaultValue={record?.status || 'sus'}><option value="sus">sus — perlu ditinjau</option><option value="legit">legit</option></select></label>
        <label>Pengisi list<input name="pengisi_list" defaultValue={record?.pengisi_list || ''} placeholder="Username pelapor" /></label>
      </div>
      <label>Indikasi / catatan<textarea name="sc_apa" defaultValue={record?.sc_apa || ''} rows="3" placeholder="Jelaskan indikasi secara faktual dan singkat." /></label>
      <label>Link bukti<input name="link_bukti" value={linkValue} onChange={(event) => setLinkValue(event.target.value)} placeholder="https://..." inputMode="url" /></label>
      {record && owner && <label className="check-label"><input name="verified" type="checkbox" defaultChecked={record.verified} /> Tandai sudah diverifikasi ✅</label>}
      {error && <p className="form-error">{error}</p>}
      <div className="form-actions"><button type="button" className="button button-quiet" onClick={onClose}>Batal</button><button type="submit" className="button button-primary"><Check size={15} /> {record ? 'Simpan perubahan' : 'Kirim laporan'}</button></div>
    </form>
  </Modal>
}

export default App
