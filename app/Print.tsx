import { useState } from 'react'
import { imageURL, type Piece } from './music'

export function Cover({ piece, preview = false }: { piece: Piece; preview?: boolean }) {
  const [failed, setFailed] = useState('')
  const custom = piece.customCover
  if (!custom || custom.key === failed) return <Print number={piece.cover} />
  return (
    <span className="print custom-cover">
      <img
        alt={preview ? 'Custom cover preview' : ''}
        src={imageURL(custom.key)}
        loading={preview ? 'eager' : 'lazy'}
        draggable={false}
        style={{ objectPosition: custom.position + '% ' + custom.position + '%' }}
        onError={() => setFailed(custom.key)}
      />
    </span>
  )
}

// Eight modular jazz sleeve designs. Pairs of inks change for later additions.
const ink = '#141619',
  cream = '#fff1cf',
  red = '#f34624',
  gold = '#ffbd29'
const prints = [
  <g key="horn">
    <rect width="400" height="270" fill={gold} />
    <circle cx="315" cy="78" r="114" fill={red} />
    <circle cx="39" cy="222" r="73" fill={cream} />
    <g transform="translate(-20 204) rotate(-20)" fill={ink}>
      <path d="M-10 -11H234Q310 -12 349 -94V93Q310 12 234 10H-10Z" />
      <ellipse cx="349" cy="0" rx="23" ry="94" fill={cream} />
      <path
        d="M107 3Q64 4 64 38Q64 68 101 68H215Q250 68 250 38Q250 6 221 2"
        stroke={ink}
        fill="none"
        strokeWidth="14"
      />
      {[117, 155, 193].map((x) => (
        <g key={x}>
          <rect x={x - 9} y="-36" width="20" height="127" rx="4" />
          <path d={'M' + x + ' -38v-27'} stroke={ink} strokeWidth="8" />
          <rect x={x - 16} y="-68" width="33" height="9" rx="4" />
        </g>
      ))}
    </g>
    <circle cx="63" cy="44" r="14" fill={ink} />
  </g>,
  <g key="rag">
    <rect width="400" height="270" fill="#9375d4" />
    <circle cx="91" cy="70" r="98" fill="#533e9b" />
    <circle cx="308" cy="63" r="53" fill="#ff6739" />
    <g transform="translate(207 299) rotate(-59)">
      <circle r="255" fill={cream} />
      <circle r="113" fill={ink} />
      {Array.from({ length: 19 }, (_, i) => (
        <g key={i} transform={'rotate(' + i * 10.6 + ')'}>
          <path d="M0 -112V-256" stroke={ink} strokeWidth="3" />
          {![1, 4].includes(i % 7) && <path d="M-7 -113L-11 -203H11L7 -113" fill={ink} />}
        </g>
      ))}
    </g>
    <circle cx="205" cy="301" r="80" fill="#ff6739" />
    <circle cx="205" cy="299" r="48" fill="#533e9b" />
  </g>,
  <g key="green">
    <rect width="400" height="270" fill="#f45d39" />
    <circle cx="112" cy="70" r="114" fill="#f8b1a1" />
    <circle cx="312" cy="229" r="103" fill={cream} />
    <g transform="translate(125 306) rotate(28)">
      {[0, 1, 2].map((i) => (
        <g key={i} transform={'translate(0 ' + -i * 110 + ')'}>
          <path d="M0 0Q-145 3 -145 -110Q-5 -110 0 0Z" fill={['#181d25', '#175842', '#123f37'][i]} />
          <path d="M0 0Q145 3 145 -110Q5 -110 0 0Z" fill={['#267656', '#171f20', '#f9eecb'][i]} />
        </g>
      ))}
    </g>
    <circle cx="51" cy="51" r="19" fill={ink} />
  </g>,
  <g key="night">
    <rect width="400" height="270" fill="#9bd9d1" />
    <circle cx="246" cy="84" r="64" fill={cream} />
    <circle cx="73" cy="69" r="19" fill={red} />
    {[0, 1, 2, 3].map((i) => (
      <path
        key={i}
        transform={'translate(' + -i * 47 + ' ' + i * 39 + ')'}
        d="M-50 112 Q10 35 119 120T320 126T508 111T700 130V361H-50Z"
        fill={['#2b837f', '#132232', '#4168b3', '#162330'][i]}
      />
    ))}
    {[0, 1, 2, 3, 4].map((i) => (
      <path
        key={i}
        transform={'translate(0 ' + i * 10 + ')'}
        d="M-10 224C121 221 210 72 420 169"
        stroke={cream}
        strokeWidth="2.7"
        fill="none"
      />
    ))}
  </g>,
  <g key="grace">
    <rect width="400" height="270" fill="#305bbd" />
    <circle cx="205" cy="139" r="114" fill="#20336d" />
    <circle cx="204" cy="142" r="60" fill="#ffbd37" />
    <path d="M0 47A160 160 0 0 0 160 207H0Z M0 88A220 220 0 0 0 220 308H0Z" fill="#9abded" />
    <path d="M390 -30Q405 188 163 270H410V-40Z" fill={cream} />
    <path d="M400 90Q364 184 248 270H400Z" fill={ink} />
    <circle cx="74" cy="64" r="24" fill={cream} />
  </g>,
  <g key="saints">
    <rect width="400" height="270" fill="#f7abbc" />
    <circle cx="340" cy="200" r="143" fill={red} />
    <circle cx="340" cy="200" r="78" fill={gold} />
    <g transform="rotate(27 200 135)">
      {[0, 1, 2, 3, 4].map((i) => (
        <path
          key={i}
          d="M-23 -55Q32 80 -42 184T-8 370"
          fill="none"
          stroke={ink}
          strokeWidth="19"
          transform={'translate(' + (68 + i * 43) + ' 0)'}
        />
      ))}
    </g>
    <circle cx="50" cy="220" r="26" fill={cream} />
  </g>,
  <g key="gifts">
    <rect width="400" height="270" fill="#f3d692" />
    {Array.from({ length: 12 }, (_, i) => (
      <g key={i} transform={'translate(' + (i % 4) * 100 + ' ' + Math.floor(i / 4) * 90 + ')'}>
        <path
          fill={['#22223a', '#f66949', '#684078', '#fef2cc', '#22223a'][i % 5]}
          d={i % 3 === 0 ? 'M0 0A100 90 0 0 0 100 90H0Z' : 'M0 90A100 90 0 0 1 100 0V90Z'}
        />
      </g>
    ))}
    <circle cx="200" cy="135" r="69" fill={ink} />
    <circle cx="200" cy="135" r="27" fill="#ffbe36" />
  </g>,
  <g key="minuet">
    <rect width="400" height="270" fill="#135f55" />
    <circle cx="30" cy="260" r="120" fill="#84cdb0" />
    <circle cx="380" cy="0" r="110" fill="#ee9678" />
    {Array.from({ length: 10 }, (_, i) => (
      <ellipse
        key={i}
        cx="200"
        cy="53"
        rx="28"
        ry="87"
        transform={'rotate(' + (18 + i * 36) + ' 200 135)'}
        fill={[ink, cream, '#e7b1ce', cream, ink][i % 5]}
      />
    ))}
    <circle cx="200" cy="135" r="39" fill="#efa932" />
  </g>,
]
export function Print({ number }: { number: number }) {
  return (
    <span className="print" aria-hidden="true">
      <svg
        viewBox="0 0 400 270"
        preserveAspectRatio="xMidYMid slice"
        style={{ filter: number >= 8 ? 'hue-rotate(' + Math.floor(number / 8) * 59 + 'deg)' : 'none' }}
      >
        {prints[number % 8]}
      </svg>
    </span>
  )
}
