const badCover = () => new Error('Could not read this cover. Choose a JPEG, PNG or WebP image.')

// Check the bytes too, so renamed PDFs and SVGs never reach the image decoder.
async function rasterType(file: File) {
  const header = String.fromCharCode(...new Uint8Array(await file.slice(0, 32).arrayBuffer()))
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (/^GIF8[79]a/.test(header)) return 'image/gif'
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp'
  if (header.startsWith('BM')) return 'image/bmp'
  if (/^(II\x2a\0|MM\0\x2a)/.test(header)) return 'image/tiff'
  if (header.slice(4, 8) === 'ftyp') {
    if (/avi[fs]/.test(header)) return 'image/avif'
    if (/hei[cx]|hev[cx]|mif1|msf1/.test(header)) return 'image/heic'
  }
  throw badCover()
}

export async function coverPhoto(file: File): Promise<Blob> {
  if (!file.size) throw new Error('This image is empty. Choose another cover.')
  if (/\.(pdf|svgz?)$/i.test(file.name) || /^(application\/pdf|image\/svg\+xml)/i.test(file.type))
    throw new Error('Choose a photo for your cover. JPEG, PNG and WebP work well.')
  const type = await rasterType(file)
  const url = URL.createObjectURL(file.slice(0, file.size, type))
  const image = new Image()
  const canvas = document.createElement('canvas')
  try {
    // Browser decoding applies the camera orientation. Draw only the first frame.
    image.src = url
    await image.decode().catch(() => {
      throw badCover()
    })
    const { naturalWidth: w, naturalHeight: h } = image
    if (!w || !h) throw badCover()
    const scale = Math.min(1, 1400 / Math.max(w, h))
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('Could not prepare this cover. Try a smaller image.')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) =>
          blob?.size && blob.type === 'image/jpeg'
            ? resolve(blob)
            : reject(new Error('Could not save this cover. Try a smaller image.')),
        'image/jpeg',
        0.91,
      )
    })
  } finally {
    image.removeAttribute('src')
    URL.revokeObjectURL(url)
    canvas.width = canvas.height = 0
  }
}
