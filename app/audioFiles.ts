const formats: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
}

export const maxAudioBytes = 200 * 1024 * 1024
export const losslessRecording = (filename: string) => /\.(wav|flac)$/i.test(filename)
const extensions = Object.keys(formats)
export const audioAccept = extensions.map((ext) => '.' + ext).join(',')
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
export const validAudio = new RegExp(
  '^audio/[a-z0-9-]{1,60}/' + uuid + '[.](' + extensions.join('|') + ')$',
)

export function audioType(filename: string): string | undefined {
  const ext = filename.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()
  return ext && Object.hasOwn(formats, ext) ? formats[ext] : undefined
}

export const audioUrl = (key: string) => '/api/audio?key=' + encodeURIComponent(key)
