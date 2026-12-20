import { createHash, createHmac, randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface StorageConfig {
  driver: 'local' | 's3'
  s3AccessKey: string
  s3SecretKey: string
  s3Bucket: string
  s3Region: string
  s3Endpoint: string
  s3PublicUrl: string
  s3ForcePathStyle: boolean
  localDir: string
}

export interface AssetItem {
  name: string
  path: string
  isDir: boolean
  size: number
  createdAt: string
  url: string
}

export function parseStorageConfig(config: Record<string, string>): StorageConfig {
  return {
    driver: (config['storage_driver'] as 'local' | 's3') || 'local',
    s3AccessKey: config['storage_s3_access_key'] || '',
    s3SecretKey: config['storage_s3_secret_key'] || '',
    s3Bucket: config['storage_s3_bucket'] || '',
    s3Region: config['storage_s3_region'] || 'auto',
    s3Endpoint: config['storage_s3_endpoint'] || '',
    s3PublicUrl: config['storage_s3_public_url'] || '',
    s3ForcePathStyle: config['storage_s3_force_path_style'] === 'true',
    localDir: process.env.STORAGE_LOCAL_DIR || join(process.cwd(), 'data', 'uploads'),
  }
}

function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

function getSigningKey(secretKey: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmac('AWS4' + secretKey, dateStamp)
  const kRegion = createHmac('sha256', kDate).update(region).digest()
  const kService = createHmac('sha256', kRegion).update(service).digest()
  return createHmac('sha256', kService).update('aws4_request').digest()
}

export const AVATAR_BYTES = 2 * 1024 * 1024
export const ASSET_BYTES = 10 * 1024 * 1024

function rasterExtension(b: Buffer, mime: string) {
  if (b.length < 14) return null
  switch (mime) {
    case 'image/png':
      return b.length >= 57 && b.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452'
        && b.toString('hex', b.length - 12) === '0000000049454e44ae426082' ? 'png' : null
    case 'image/jpeg':
      return b.readUInt16BE() === 0xffd8 && b[2] === 0xff && b.readUInt16BE(b.length - 2) === 0xffd9 ? 'jpg' : null
    case 'image/gif':
      return /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)) && b.at(-1) === 0x3b ? 'gif' : null
    case 'image/webp':
      return b.length >= 26 && b.toString('latin1', 0, 4) === 'RIFF' && b.readUInt32LE(4) === b.length - 8
        && /^WEBPVP8[ LX]$/.test(b.toString('latin1', 8, 16)) && b.readUInt32LE(16) <= b.length - 20 ? 'webp' : null
    default:
      return null
  }
}

export function avatarFilename(userId: string, buffer: Buffer, contentType: string) {
  const ext = buffer.length <= AVATAR_BYTES && rasterExtension(buffer, contentType)
  return ext ? `${userId}.${ext}` : null
}

export function parseDataUrl(dataUrl: string, allowBranding = false) {
  const max = allowBranding ? ASSET_BYTES : AVATAR_BYTES
  if (typeof dataUrl !== 'string' || dataUrl.length > 4 * Math.ceil(max / 3) + 64) return null
  const match = dataUrl.match(/^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/]+={0,2})$/)
  if (!match) return null
  const [, contentType, base64Data] = match
  const buffer = Buffer.from(base64Data, 'base64')
  if (buffer.length > max || buffer.toString('base64') !== base64Data) return null
  const extension = allowBranding && contentType === 'image/svg+xml' ? 'svg' : rasterExtension(buffer, contentType)
  if (!extension) return null
  return { buffer, contentType, extension }
}

function checkPath(key: string, assetsOnly = false) {
  const parts = key.split('/')
  if (key.length > 1024 || parts.length > 32 ||
      !(assetsOnly ? ['assets'] : ['assets', 'avatars', 'publicdata']).includes(parts[0]) ||
      parts.some(part => !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,254}$/.test(part))) {
    throw new Error('Invalid asset path.')
  }
  return key
}

async function localPath(root: string, key: string) {
  let path = root
  for (const part of checkPath(key).split('/')) {
    path = join(path, part)
    try {
      if ((await lstat(path)).isSymbolicLink()) throw new Error('Invalid asset path.')
    } catch (err: any) {
      if (err.code !== 'ENOENT') throw err
    }
  }
  return path
}

async function s3Request(options: {
  method: string
  key?: string
  query?: Record<string, string>
  headers?: Record<string, string>
  body?: Buffer
  contentType?: string
  config: StorageConfig
}): Promise<{ res: Response; targetUrl: URL; host: string }> {
  const { method, key, query, config } = options
  if (!config.s3Bucket) throw new Error('S3 bucket is not configured.')
  if (!config.s3AccessKey || !config.s3SecretKey) {
    throw new Error('S3 access credentials are not configured.')
  }

  const endpointStr = config.s3Endpoint || 'https://s3.amazonaws.com'
  const baseEndpoint = new URL(endpointStr.startsWith('http') ? endpointStr : `https://${endpointStr}`)

  let targetUrl: URL
  let host: string

  const cleanKey = (key || '').replace(/^\/+/, '')
  const encodedKey = cleanKey ? cleanKey.split('/').map(encodeURIComponent).join('/') : ''

  if (config.s3ForcePathStyle || baseEndpoint.hostname.includes('r2.cloudflarestorage.com')) {
    const pathname = `/${encodeURIComponent(config.s3Bucket)}${encodedKey ? '/' + encodedKey : ''}`
    targetUrl = new URL(pathname, baseEndpoint)
    host = baseEndpoint.host
  } else {
    const pathname = encodedKey ? `/${encodedKey}` : '/'
    host = `${config.s3Bucket}.${baseEndpoint.host}`
    targetUrl = new URL(pathname, `${baseEndpoint.protocol}//${host}`)
  }

  const queryEntries = Object.entries(query || {}).sort(([a], [b]) => a.localeCompare(b))
  const canonicalQueryString = queryEntries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&')
  if (canonicalQueryString) {
    targetUrl.search = canonicalQueryString
  }

  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const body = options.body || Buffer.alloc(0)
  const payloadHash = sha256(body)

  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date'

  const canonicalRequest = [
    method,
    targetUrl.pathname,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const region = config.s3Region || 'auto'
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256(canonicalRequest),
  ].join('\n')

  const signingKey = getSigningKey(config.s3SecretKey, dateStamp, region, 's3')
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex')
  const authorization = `AWS4-HMAC-SHA256 Credential=${config.s3AccessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  const reqHeaders: Record<string, string> = {
    Host: host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: authorization,
    ...(options.headers || {}),
  }

  if (options.contentType) {
    reqHeaders['Content-Type'] = options.contentType
  }
  if (method === 'PUT' || method === 'POST') {
    reqHeaders['Content-Length'] = String(body.byteLength)
  }

  const res = await fetch(targetUrl.toString(), {
    method,
    headers: reqHeaders,
    body: method === 'GET' || method === 'HEAD' || method === 'DELETE' ? undefined : body,
  })

  return { res, targetUrl, host }
}

export async function uploadAsset(options: {
  folder: 'avatars' | 'assets' | 'publicdata' | string
  filename?: string
  buffer: Buffer
  contentType: string
  config: StorageConfig
  publicOrigin: string
}): Promise<{ url: string; key: string }> {
  const { folder, buffer, contentType, config, publicOrigin } = options
  const avatarExt = folder === 'avatars' && buffer.length <= AVATAR_BYTES
    ? rasterExtension(buffer, contentType)
    : null
  if (folder === 'avatars') {
    const filenameExt = options.filename?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]
    const allowed = avatarExt === 'jpg' ? ['jpg', 'jpeg'] : avatarExt ? [avatarExt] : []
    if (!avatarExt || (options.filename !== undefined && !allowed.includes(filenameExt || ''))) {
      throw new Error('Invalid avatar.')
    }
  }
  const ext = options.filename?.split('.').pop() || avatarExt || 'bin'
  const safeFilename = options.filename
    ? options.filename.replace(/[^a-zA-Z0-9._-]/g, '_')
    : `${randomBytes(16).toString('hex')}.${ext}`
  const key = checkPath(`${folder}/${safeFilename}`)
  if (buffer.length > ASSET_BYTES) throw new Error('File too large.')

  if (config.driver === 's3') {
    const { res, targetUrl } = await s3Request({
      method: 'PUT',
      key,
      body: buffer,
      contentType,
      config,
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`S3 upload failed (${res.status}): ${errText || res.statusText}`)
    }

    const publicBase = config.s3PublicUrl ? config.s3PublicUrl.replace(/\/+$/, '') : ''
    const url = publicBase ? `${publicBase}/${key}` : targetUrl.origin + targetUrl.pathname

    return { url, key }
  }

  // Local filesystem driver
  const filePath = await localPath(config.localDir, key)
  await mkdir(dirname(filePath), { recursive: true })
  const tmp = join(dirname(filePath), `.${randomBytes(16).toString('hex')}`)
  try {
    await writeFile(tmp, buffer, { flag: 'wx' })
    await rename(tmp, filePath)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }

  const base = publicOrigin.replace(/\/+$/, '')
  const url = `${base}/api/uploads/${key}`

  return { url, key }
}

export async function listAssets(options: {
  prefix?: string
  config: StorageConfig
  publicOrigin: string
}): Promise<{ items: AssetItem[]; currentPath: string }> {
  const { config, publicOrigin } = options
  const currentPath = checkPath(options.prefix || 'assets', true)

  if (config.driver === 's3') {
    const s3Prefix = currentPath ? `${currentPath}/` : ''
    const { res, targetUrl } = await s3Request({
      method: 'GET',
      query: {
        'list-type': '2',
        delimiter: '/',
        prefix: s3Prefix,
      },
      config,
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw new Error(`S3 list failed (${res.status}): ${errText || res.statusText}`)
    }

    const xml = await res.text()
    const items: AssetItem[] = []
    const publicBase = config.s3PublicUrl ? config.s3PublicUrl.replace(/\/+$/, '') : ''

    // Match <CommonPrefixes><Prefix>...</Prefix></CommonPrefixes>
    const prefixRegex = /<CommonPrefixes>\s*<Prefix>(.*?)<\/Prefix>\s*<\/CommonPrefixes>/g
    let match: RegExpExecArray | null
    while ((match = prefixRegex.exec(xml)) !== null) {
      const dirPath = match[1].replace(/\/+$/, '')
      const dirName = dirPath.split('/').pop() || dirPath
      items.push({
        name: dirName,
        path: dirPath,
        isDir: true,
        size: 0,
        createdAt: new Date().toISOString(),
        url: '',
      })
    }

    // Match <Contents>...</Contents>
    const contentRegex = /<Contents>([\s\S]*?)<\/Contents>/g
    while ((match = contentRegex.exec(xml)) !== null) {
      const block = match[1]
      const keyMatch = /<Key>(.*?)<\/Key>/.exec(block)
      const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block)
      const modMatch = /<LastModified>(.*?)<\/LastModified>/.exec(block)

      if (keyMatch) {
        const itemKey = keyMatch[1]
        // Skip directory marker itself or empty key
        if (itemKey === s3Prefix || itemKey.endsWith('/')) continue

        const fileName = itemKey.split('/').pop() || itemKey
        const size = sizeMatch ? parseInt(sizeMatch[1], 10) : 0
        const createdAt = modMatch ? new Date(modMatch[1]).toISOString() : new Date().toISOString()
        const url = publicBase
          ? `${publicBase}/${itemKey}`
          : `${targetUrl.origin}/${encodeURIComponent(config.s3Bucket)}/${itemKey.split('/').map(encodeURIComponent).join('/')}`

        items.push({
          name: fileName,
          path: itemKey,
          isDir: false,
          size,
          createdAt,
          url,
        })
      }
    }

    // Sort: directories first, then alphabetical by name
    items.sort((a, b) => {
      if (a.isDir && !b.isDir) return -1
      if (!a.isDir && b.isDir) return 1
      return a.name.localeCompare(b.name)
    })

    return { items, currentPath }
  }

  // Local driver
  const fullDirPath = await localPath(config.localDir, currentPath)

  await mkdir(fullDirPath, { recursive: true })

  const entries = await readdir(fullDirPath, { withFileTypes: true })
  const items: AssetItem[] = []
  const base = publicOrigin.replace(/\/+$/, '')

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
    const itemRelPath = join(currentPath, entry.name).replace(/\\/g, '/')
    const itemFullPath = join(fullDirPath, entry.name)

    try {
      const stats = await stat(itemFullPath)
      const isDir = entry.isDirectory()
      items.push({
        name: entry.name,
        path: itemRelPath,
        isDir,
        size: isDir ? 0 : stats.size,
        createdAt: (stats.birthtime || stats.mtime).toISOString(),
        url: isDir ? '' : `${base}/api/uploads/${itemRelPath}`,
      })
    } catch {
      // Ignore stat error for inaccessible file
    }
  }

  items.sort((a, b) => {
    if (a.isDir && !b.isDir) return -1
    if (!a.isDir && b.isDir) return 1
    return a.name.localeCompare(b.name)
  })

  return { items, currentPath }
}

export async function createAssetDirectory(options: {
  path: string
  name: string
  config: StorageConfig
}): Promise<{ ok: true; path: string }> {
  const { path: parentPath, name, config } = options
  const safeName = name.trim().replace(/[^a-zA-Z0-9._-]/g, '_')
  if (!safeName) throw new Error('Invalid directory name.')

  const rawPath = checkPath(`${parentPath}/${safeName}`, true)

  if (config.driver === 's3') {
    const key = `${rawPath}/`
    const { res } = await s3Request({
      method: 'PUT',
      key,
      body: Buffer.alloc(0),
      contentType: 'application/x-directory',
      config,
    })
    if (!res.ok) {
      const err = await res.text().catch(() => '')
      throw new Error(`Failed to create directory in S3 (${res.status}): ${err || res.statusText}`)
    }
    return { ok: true, path: rawPath }
  }

  const fullPath = await localPath(config.localDir, rawPath)
  await mkdir(fullPath, { recursive: true })

  return { ok: true, path: rawPath }
}

export async function deleteAsset(options: {
  path: string
  config: StorageConfig
}): Promise<{ ok: true }> {
  const { path: rawPath, config } = options
  const cleanPath = checkPath(rawPath, true)
  if (cleanPath === 'assets') throw new Error('Cannot delete root assets directory.')

  if (config.driver === 's3') {
    const { res } = await s3Request({
      method: 'DELETE',
      key: cleanPath,
      config,
    })
    if (!res.ok && res.status !== 404) {
      const err = await res.text().catch(() => '')
      throw new Error(`Failed to delete asset in S3 (${res.status}): ${err || res.statusText}`)
    }
    return { ok: true }
  }

  const fullPath = await localPath(config.localDir, cleanPath)
  await rm(fullPath, { recursive: true, force: true })

  return { ok: true }
}

export async function readLocalAsset(
  localDir: string,
  key: string,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  try {
    const filePath = await localPath(localDir, key)
    const info = await lstat(filePath)
    if (!info.isFile() || info.size > ASSET_BYTES) return null
    const buffer = await readFile(filePath)
    let contentType = 'application/octet-stream'
    const lower = key.toLowerCase()
    if (lower.endsWith('.webp')) contentType = 'image/webp'
    else if (lower.endsWith('.png')) contentType = 'image/png'
    else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) contentType = 'image/jpeg'
    else if (key.startsWith('assets/') && lower.endsWith('.svg')) contentType = 'image/svg+xml'
    else if (lower.endsWith('.gif')) contentType = 'image/gif'

    return { buffer, contentType }
  } catch {
    return null
  }
}
