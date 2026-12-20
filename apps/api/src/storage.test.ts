import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, after } from 'node:test'
import * as storage from './storage.ts'
import { createApp } from './app.ts'
const { parseDataUrl, parseStorageConfig, readLocalAsset, uploadAsset } = storage
const webp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='
const testLocalDir = await mkdtemp(join(tmpdir(), 'storage-'))

describe('storage module', () => {
  it('limits streamed and declared upload bodies before parsing', async () => {
    const app = createApp()
    for (const path of ['/api/upload', '/api/admin/assets/upload']) {
      for (const headers of [undefined, { 'content-length': '20000000' }]) {
        const res = await app.request(path, { method: 'POST', headers, body: new Uint8Array(20_000_000) })
        assert.equal(res.status, 413)
      }
    }
  })

  it('sandboxes admin SVG and downloads untrusted legacy SVG', async () => {
    const old = process.env.STORAGE_LOCAL_DIR
    process.env.STORAGE_LOCAL_DIR = testLocalDir
    try {
      const app = createApp()
      for (const folder of ['assets', 'avatars']) {
        await mkdir(join(testLocalDir, folder), { recursive: true })
        await writeFile(join(testLocalDir, folder, 'logo.svg'), '<svg/>')
        const res = await app.request(`/api/uploads/${folder}/logo.svg`)
        assert.equal(res.status, 200)
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
        assert.match(res.headers.get('content-security-policy') || '', /sandbox/)
        if (folder === 'assets') assert.equal(res.headers.get('content-type'), 'image/svg+xml')
        else assert.equal(res.headers.get('content-disposition'), 'attachment')
      }
    } finally {
      if (old === undefined) delete process.env.STORAGE_LOCAL_DIR
      else process.env.STORAGE_LOCAL_DIR = old
    }
  })

  it('rejects fake, mislabeled, malformed and oversized avatars while allowing admin SVG', () => {
    const svg = 'data:image/svg+xml;base64,PHN2Zy8+'
    assert.equal(parseDataUrl(svg), null)
    assert.equal(parseDataUrl(svg.replace('svg+xml', 'png')), null)
    assert.equal(parseDataUrl(webp.replace('webp', 'jpeg')), null)
    assert.equal(parseDataUrl(webp + '!'), null)
    assert.equal(parseDataUrl('data:image/png;base64,' + 'A'.repeat(3_000_000)), null)
    assert.equal(parseDataUrl(svg, true)?.extension, 'svg')
  })

  it('uses one avatar key per user and format, including multipart uploads', () => {
    const image = parseDataUrl(webp)!
    assert.equal(storage.avatarFilename('user1', image.buffer, image.contentType), 'user1.webp')
    assert.equal(storage.avatarFilename('user1', image.buffer, 'image/png'), null)
    assert.equal(storage.avatarFilename('user1', Buffer.from('<svg/>'), 'image/svg+xml'), null)
  })

  it('checks avatar content and filename before writing to either driver', async () => {
    const image = parseDataUrl(webp)!
    for (const driver of ['local', 's3'] as const) {
      const config = { ...parseStorageConfig({}), localDir: testLocalDir, driver }
      const options = { ...image, folder: 'avatars', config, publicOrigin: 'https://solstice.test' }
      await assert.rejects(uploadAsset({ ...options, filename: 'a.svg' }), /Invalid avatar/)
      await assert.rejects(uploadAsset({ ...options, filename: 'a.webp', buffer: Buffer.from('fake') }), /Invalid avatar/)
    }
  })

  it('rejects unsafe keys before local or S3 deletion and refuses symlink traversal', async () => {
    const config = { ...parseStorageConfig({}), localDir: testLocalDir }
    for (const driver of ['local', 's3'] as const) {
      for (const path of ['assets/', 'assets/..', 'assets/a/..', 'avatars/a.png', 'assets/../outside', 'assets/a\\b']) {
        await assert.rejects(storage.deleteAsset({ path, config: { ...config, driver } }), /Invalid asset path/)
      }
    }
    await mkdir(join(testLocalDir, 'assets'), { recursive: true })
    await writeFile(join(testLocalDir, 'outside'), 'safe')
    await symlink(testLocalDir, join(testLocalDir, 'assets/link'))
    const path = 'assets/link/outside'
    await assert.rejects(storage.deleteAsset({ path, config }), /Invalid asset path/)
    assert.equal(await readLocalAsset(testLocalDir, path), null)
    assert.equal(await readFile(join(testLocalDir, 'outside'), 'utf8'), 'safe')
    await storage.createAssetDirectory({ path: 'assets', name: 'nested', config })
    await storage.deleteAsset({ path: 'assets/nested', config })
  })

  after(async () => {
    await rm(testLocalDir, { recursive: true, force: true }).catch(() => {})
  })

  it('parses base64 data URLs correctly', () => {
    const parsed = parseDataUrl(webp)
    assert.ok(parsed)
    assert.equal(parsed.contentType, 'image/webp')
    assert.equal(parsed.extension, 'webp')
    assert.ok(parsed.buffer.length > 0)
  })

  it('uploads to local filesystem and reads it back', async () => {
    const config = parseStorageConfig({
      storage_driver: 'local',
    })
    config.localDir = testLocalDir

    const image = parseDataUrl(webp)!
    const result = await uploadAsset({
      folder: 'avatars',
      filename: 'test-user.webp',
      buffer: image.buffer,
      contentType: image.contentType,
      config,
      publicOrigin: 'https://solstice.test',
    })

    assert.equal(result.url, 'https://solstice.test/api/uploads/avatars/test-user.webp')
    assert.equal(result.key, 'avatars/test-user.webp')

    const read = await readLocalAsset(testLocalDir, 'avatars/test-user.webp')
    assert.ok(read)
    assert.equal(read.contentType, 'image/webp')
    assert.deepEqual(read.buffer, image.buffer)
  })

  it('fails gracefully when S3 credentials missing', async () => {
    const config = parseStorageConfig({
      storage_driver: 's3',
      storage_s3_bucket: 'my-bucket',
    })

    const image = parseDataUrl(webp)!
    await assert.rejects(
      async () => {
        await uploadAsset({
          folder: 'avatars',
          buffer: image.buffer,
          contentType: image.contentType,
          config,
          publicOrigin: 'https://solstice.test',
        })
      },
      { message: /S3 access credentials are not configured/ },
    )
  })

  it('uploads to S3 compatible endpoint with SigV4 authorization', async () => {
    let receivedAuth = ''
    let receivedSha = ''
    let receivedPath = ''
    let receivedBody = ''

    const server = createServer((req, res) => {
      receivedAuth = req.headers['authorization'] || ''
      receivedSha = (req.headers['x-amz-content-sha256'] as string) || ''
      receivedPath = req.url || ''
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        receivedBody = Buffer.concat(chunks).toString()
        res.writeHead(200)
        res.end()
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Server listen failed')

    try {
      const config = parseStorageConfig({
        storage_driver: 's3',
        storage_s3_access_key: 'test-access-key',
        storage_s3_secret_key: 'test-secret-key',
        storage_s3_bucket: 'my-test-bucket',
        storage_s3_region: 'us-east-1',
        storage_s3_endpoint: `http://127.0.0.1:${address.port}`,
        storage_s3_public_url: 'https://cdn.example.com',
        storage_s3_force_path_style: 'true',
      })

      const payload = Buffer.from('s3-image-bytes')
      const result = await uploadAsset({
        folder: 'assets',
        filename: 'avatar.png',
        buffer: payload,
        contentType: 'image/png',
        config,
        publicOrigin: 'https://solstice.test',
      })

      assert.equal(result.url, 'https://cdn.example.com/assets/avatar.png')
      assert.equal(result.key, 'assets/avatar.png')
      assert.equal(receivedPath, '/my-test-bucket/assets/avatar.png')
      assert.equal(receivedBody, 's3-image-bytes')
      assert.ok(receivedAuth.startsWith('AWS4-HMAC-SHA256 Credential=test-access-key/'))
      assert.ok(receivedAuth.includes('Signature='))
      assert.ok(receivedSha.length === 64) // SHA-256 hex string
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
