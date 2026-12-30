// The reader only needs images. These two browser-only dependencies load on demand
// from public/pdfjs (pdfjs-dist 6.5.438, legacy ESM, and pdf-lib 1.17.1).
const asset = (path: string) => new URL('/pdfjs/' + path, window.location.origin).href
const longEdge = 2560 // close to 230 dpi on US Letter paper
const jpeg = 'image/jpeg'

function check(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Import cancelled', 'AbortError')
}

function paper(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('Your browser ran out of space to draw this page. Try a smaller file.')
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  return ctx
}

async function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  // Leave margin below Vercel's request limit even for dense, noisy camera scans.
  for (const quality of [0.96, 0.9, 0.82, 0.72, 0.58, 0.44]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, jpeg, quality))
    if (!blob?.size) throw new Error('Could not save this page. Try importing fewer pages at once.')
    if (blob.size <= 4 * 1024 * 1024) return blob
  }
  throw new Error('This page is too large to save. Try a smaller scan.')
}

// Loading via <img> honors camera EXIF orientation and allows SVG practice pages.
// Filling the canvas before drawing also makes transparent scans readable.
async function raster(src: string, rotate = false, signal?: AbortSignal) {
  const img = new Image()
  const srcError = () => new Error('Could not read the image. Try a JPEG, PNG or WebP photo.')
  let abort: (() => void) | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(new DOMException('Import cancelled', 'AbortError'))
      signal?.addEventListener('abort', abort, { once: true })
      img.onload = () => resolve()
      img.onerror = () => reject(srcError())
      img.src = src
    })
    const w = img.naturalWidth,
      h = img.naturalHeight
    if (!w || !h) throw srcError()
    const scale = Math.min(1, longEdge / Math.max(w, h))
    const ctx = paper((rotate ? h : w) * scale, (rotate ? w : h) * scale)
    const { width, height } = ctx.canvas
    try {
      ctx.imageSmoothingQuality = 'high'
      if (rotate) {
        ctx.translate(width, 0)
        ctx.rotate(Math.PI / 2)
      }
      ctx.drawImage(img, 0, 0, rotate ? height : width, rotate ? width : height)
      return await encode(ctx.canvas)
    } finally {
      ctx.canvas.width = ctx.canvas.height = 0
    }
  } finally {
    img.onerror = img.onload = null
    if (abort) signal?.removeEventListener('abort', abort)
    img.removeAttribute('src')
  }
}

export function rotatePage(src: string): Promise<Blob> {
  return raster(src, true)
}

async function importPDF(file: File, onPage: (blob: Blob) => void, signal: AbortSignal) {
  const pdf = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ asset('pdf.js'))
  check(signal)
  pdf.GlobalWorkerOptions.workerSrc = asset('pdf.worker.js')
  const data = new Uint8Array(await file.arrayBuffer())
  check(signal)
  const task = pdf.getDocument({
    data,
    cMapUrl: asset('cmaps/'),
    cMapPacked: true,
    iccUrl: asset('iccs/'),
    standardFontDataUrl: asset('standard_fonts/'),
    wasmUrl: asset('wasm/'),
    canvasMaxAreaInBytes: 48 * 1024 * 1024,
  })
  let closing: Promise<void> | undefined
  const stop = () => {
    closing ??= task.destroy().catch(() => {})
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const doc = await task.promise
    if (!doc.numPages) throw new Error('The PDF has no pages.')
    for (let i = 1; i <= doc.numPages; i++) {
      check(signal)
      const page = await doc.getPage(i)
      const bounds = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: longEdge / Math.max(bounds.width, bounds.height) })
      const { canvas } = paper(viewport.width, viewport.height)
      try {
        check(signal)
        await page.render({ canvas, viewport, background: 'white' }).promise
        check(signal)
        const image = await encode(canvas)
        check(signal)
        await onPage(image)
      } finally {
        canvas.width = canvas.height = 0
        page.cleanup()
      }
    }
  } catch (err) {
    check(signal)
    if (err instanceof Error) {
      if (err.name === 'PasswordException')
        throw new Error('This PDF is locked. Choose an unlocked copy.')
      if (err.name === 'InvalidPDFException')
        throw new Error('Could not read this PDF. Try exporting it again.')
    }
    throw err
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    await closing
  }
}

export async function importFile(
  file: File,
  onPage: (blob: Blob) => void,
  signal: AbortSignal,
): Promise<void> {
  check(signal)
  if (!file.size) throw new Error('This file is empty.')
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    return importPDF(file, onPage, signal)
  }
  const src = URL.createObjectURL(file)
  try {
    const image = await raster(src, false, signal)
    check(signal)
    await onPage(image)
  } finally {
    URL.revokeObjectURL(src)
  }
}

export async function downloadPDF(title: string, urls: string[]): Promise<void> {
  if (!urls.length) throw new Error('There are no pages to download.')
  const { PDFDocument } = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ asset('pdf-lib.js'))
  const doc = await PDFDocument.create()
  doc.setTitle(title)
  doc.setCreator('Valve')
  for (const url of urls) {
    const response = await fetch(url)
    if (!response.ok)
      throw new Error('A page could not be downloaded. Check your connection and try again.')
    let blob = await response.blob()
    if (blob.type !== jpeg) {
      const src = URL.createObjectURL(blob)
      try {
        blob = await raster(src)
      } finally {
        URL.revokeObjectURL(src)
      }
    }
    // Embed stored JPEG bytes directly, preserving every detail and orientation.
    const image = await doc.embedJpg(await blob.arrayBuffer())
    const { width, height } = image.scale(792 / Math.max(image.width, image.height))
    doc.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height })
  }
  const bytes = await doc.save()
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  link.download =
    (title
      .replace(/[\\/:*?"<>|]/g, '-')
      .trim()
      .slice(0, 140) || 'Sheet music') + '.pdf'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 60000)
}
