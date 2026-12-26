// A vector study of the articulated arm. The sign-in page never requests a model.
export function ArmGraphic() {
  return (
    <svg
      viewBox="0 0 450 414"
      fill="none"
      aria-hidden="true"
      style={{ width: '100%', maxHeight: 420, display: 'block' }}
    >
      <defs>
        <pattern id="floor" width="74" height="38" patternUnits="userSpaceOnUse">
          <path d="M0 0 74 38M0 38 74 0" stroke="#9179c4" strokeOpacity=".24" />
        </pattern>
        <radialGradient id="fade">
          <stop offset=".25" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </radialGradient>
        <mask id="floorFade">
          <ellipse cx="222" cy="310" rx="232" ry="96" fill="url(#fade)" />
        </mask>
        <linearGradient id="base" gradientUnits="objectBoundingBox">
          <stop stopColor="#9e89cf" />
          <stop offset=".62" stopColor="#7352ad" />
          <stop offset="1" stopColor="#473478" />
        </linearGradient>
        <linearGradient id="arm" x1="0%" x2="94%" y1="0%" y2="100%">
          <stop stopColor="#fffcff" />
          <stop offset="1" stopColor="#d1c2f6" />
        </linearGradient>
        <linearGradient id="cap" x2="50%" y2="100%">
          <stop stopColor="#ad94df" />
          <stop offset="1" stopColor="#7f61b8" />
        </linearGradient>
        <g id="joint">
          <ellipse rx="28" ry="31" fill="#5a408c" />
          <ellipse rx="25" ry="28" fill="url(#cap)" stroke="#cab6ef" strokeWidth="1.4" />
          <ellipse rx="16" ry="18" fill="#47336a" />
          <ellipse cx="-3" cy="1" rx="12" ry="14" fill="#7659aa" />
          <ellipse cx="-4" cy="1" rx="5" ry="6" fill="#d6c9f8" />
          <path d="M-15-15Q-3-27 12-18" stroke="white" strokeWidth="2" strokeLinecap="round" opacity=".8" />
        </g>
        <path id="spark" d="M-5 0H5M0-5V5" stroke="#9576c6" strokeWidth="1.8" strokeLinecap="round" />
      </defs>
      <path fill="url(#floor)" mask="url(#floorFade)" d="M0 208H450V414H0Z" />
      <ellipse cx="174" cy="306" rx="143" ry="61" stroke="#ad94df" strokeDasharray="5 6" />
      <path d="M47 307A134 64 0 0 0 269 355" stroke="#fff" strokeWidth="2" />
      <ellipse cx="179" cy="307" rx="105" ry="42" fill="#a18bcf" opacity=".2" />
      <ellipse cx="168" cy="304" rx="85" ry="31" fill="#8873b7" opacity=".17" />
      <path d="M89 286v15a77 31 0 0 0 154 0v-15" fill="url(#base)" />
      <ellipse cx="166" cy="286" rx="77" ry="31" fill="#faf6ff" />
      <ellipse cx="166" cy="285" rx="64" ry="25" fill="#c8b5ef" />
      <path d="M110 268v15a56 22 0 0 0 112 0v-15" fill="url(#base)" />
      <ellipse cx="166" cy="268" rx="56" ry="22" fill="#a489d8" />
      <path d="M116 272 134 208 163 190 187 207 209 271Q172 294 116 272" fill="#8b72bb" />
      <path d="M131 270 148 214Q151 190 173 190T205 212L215 269Q166 291 131 270" fill="url(#arm)" />
      <path d="M175 278 189 229 206 222 216 269Q204 276 175 278" fill="#b59cdb" />
      <path d="M135 93Q108 75 89 93T85 137L128 238Q145 265 173 245L193 226Z" fill="#644993" />
      <path d="M123 94 84 106 76 126 132 238 164 239Z" fill="#9579ca" />
      <path d="M149 104C134 69 82 91 96 127L144 233Q158 262 183 251T197 205Z" fill="url(#arm)" />
      <path d="M130 145 149 140 175 192 156 199Z" fill="#bfaae9" />
      <path d="M136 149 145 146 165 186 157 190Z" fill="#8366bd" />
      <use href="#joint" transform="translate(171 222) rotate(-16) scale(1.07)" />
      <path d="M107 76 239 43Q275 33 294 54L311 71 127 139 84 112Z" fill="#fefbff" />
      <path d="M98 79 254 43Q280 39 294 56L134 95Z" fill="#f9f6ff" />
      <path d="M127 91 275 53C313 44 332 97 294 110L135 147Z" fill="url(#arm)" />
      <path d="M127 148 287 109Q322 105 314 76Q307 96 282 99L141 134Z" fill="#b59bda" />
      <path d="M163 94 245 74M170 102 231 87" stroke="#c7b4e8" strokeWidth="5" strokeLinecap="round" />
      <path d="M222 112 246 106" stroke="#7960ac" strokeWidth="3.5" strokeLinecap="round" />
      <use href="#joint" transform="translate(124 116) rotate(10) scale(1.15)" />
      <g transform="rotate(-30 292 91)">
        <path d="M262 84 272 166 309 179 323 163 317 81Z" fill="url(#base)" />
        <path d="M277 90 282 171 316 172 322 93Z" fill="url(#arm)" />
        <path d="M284 137H316V150H284Z" fill="#a48ad1" />
        <path
          d="M292 115V127M301 115V127M310 115V127"
          stroke="#7457a3"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <use href="#joint" transform="translate(293 86) scale(.92)" />
      </g>
      <path d="M316 154 351 150 367 165 329 175Z" fill="#faf7ff" />
      <path d="M316 154V172L329 188V175Z" fill="#7457a3" />
      <path d="M329 175 367 165V181L329 189Z" fill="#b39ad9" />
      <path d="M325 182V207L340 221V209L335 203V183M360 181V206L351 213V225L370 211V178" fill="#4c376c" />
      <path d="M343 221V267" stroke="#8364bd" strokeDasharray="4 4" />
      <g stroke="#9176bf">
        <path d="m343 254 24 12-24 12-24-12Z" fill="#fff" fillOpacity=".58" />
        <path d="m319 266 24 12 24-12v26l-24 13-24-13Z" fill="#ba9de6" fillOpacity=".35" />
        <path d="M343 278V305" />
      </g>
      <path d="M57 220C-14 95 139-12 316 22Q419 39 399 162" stroke="#ae98d7" strokeDasharray="5 6" />
      <circle cx="399" cy="162" r="4" fill="#9273c8" />
      <circle cx="57" cy="220" r="4" fill="#9273c8" />
      <use href="#spark" x="79" y="50" />
      <use href="#spark" x="384" y="237" />
      <use href="#spark" x="269" y="195" />
    </svg>
  );
}
