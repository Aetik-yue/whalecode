/**
 * Minimal static file server for the electron-updater generic feed.
 * Serves desktop/dist over HTTP so installed apps can auto-update.
 *
 * Usage:  node update-server.js [port]        (default port 8765)
 * Feed:   http://127.0.0.1:8765/              -> point DSH_UPDATE_URL at it
 * Publish flow: bump version in package.json, run `npm run dist`, restart.
 */
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const PORT = Number(process.argv[2] ?? process.env.UPDATE_PORT ?? 8765)
const ROOT = path.resolve(__dirname, 'dist')

const TYPES = {
  '.yml': 'text/yaml',
  '.yaml': 'text/yaml',
  '.json': 'application/json',
  '.exe': 'application/octet-stream',
  '.blockmap': 'application/octet-stream',
}

http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
  const file = path.join(ROOT, urlPath)
  if (!file.startsWith(ROOT)) {
    res.writeHead(403)
    return res.end('forbidden')
  }
  fs.stat(file, (statErr, stat) => {
    if (statErr) {
      res.writeHead(404)
      return res.end('not found')
    }
    const range = req.headers.range
    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range)
      const start = match && match[1] ? Number(match[1]) : 0
      const end = match && match[2] ? Number(match[2]) : stat.size - 1
      if (start >= stat.size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` })
        return res.end()
      }
      const stream = fs.createReadStream(file, { start, end })
      res.writeHead(206, {
        'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': end - start + 1,
      })
      return stream.pipe(res)
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Length': stat.size,
    })
    fs.createReadStream(file).pipe(res)
  })
}).listen(PORT, '127.0.0.1', () => {
  console.log(`update feed: http://127.0.0.1:${PORT}/`)
})
