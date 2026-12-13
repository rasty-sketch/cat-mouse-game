import type { OutfitStyleId } from "../engine/types";

export interface TabletopBitmaps {
  cat: HTMLCanvasElement;
  mouse: HTMLCanvasElement;
  cheeseCrate: HTMLCanvasElement;
  butterSlick: HTMLCanvasElement;
  mouseTrap: HTMLCanvasElement;
  blueSlipper: HTMLCanvasElement;
  rollingPin: HTMLCanvasElement;
  catPaw: HTMLCanvasElement;
  mousePrint: HTMLCanvasElement;
  outfits: Record<1 | 2 | 3, HTMLCanvasElement>;
}

function svgToCanvas(svgMarkup: string, size = 256): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    const blob = new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);

    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error("2D canvas context unavailable"));
        return;
      }
      ctx.drawImage(img, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(canvas);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

const CAT_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">
  <defs>
    <linearGradient id="catFur" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#EB964C"/>
      <stop offset="65%" stop-color="#CC7129"/>
      <stop offset="100%" stop-color="#A65318"/>
    </linearGradient>
    <linearGradient id="catBelly" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FCE8C8"/>
      <stop offset="100%" stop-color="#DFBE8F"/>
    </linearGradient>
  </defs>
  <path d="M58 175 C20 165, 16 105, 42 94 C54 89, 60 103, 49 112 C37 121, 42 152, 68 158 Z"
        fill="url(#catFur)" stroke="#381F10" stroke-width="7" stroke-linejoin="round"/>
  <path d="M29 124 L44 128 M31 143 L48 143" stroke="#5A2E12" stroke-width="6" stroke-linecap="round"/>
  <ellipse cx="116" cy="166" rx="46" ry="42" fill="url(#catFur)" stroke="#381F10" stroke-width="7"/>
  <ellipse cx="122" cy="171" rx="26" ry="28" fill="url(#catBelly)"/>
  <path d="M84 146 Q96 150 92 162 M80 164 Q94 167 90 178" fill="none" stroke="#5A2E12" stroke-width="6" stroke-linecap="round"/>
  <ellipse cx="94" cy="204" rx="18" ry="11" fill="#FCE8C8" stroke="#381F10" stroke-width="6.5"/>
  <ellipse cx="138" cy="204" rx="18" ry="11" fill="#FCE8C8" stroke="#381F10" stroke-width="6.5"/>
  <path d="M142 146 C168 136, 186 142, 188 154 C189 164, 171 168, 146 164 Z"
        fill="url(#catFur)" stroke="#381F10" stroke-width="6.5" stroke-linejoin="round"/>
  <circle cx="184" cy="153" r="9" fill="#FCE8C8" stroke="#381F10" stroke-width="5.5"/>
  <path d="M74 88 L64 42 L104 64 Q120 58 136 64 L174 40 L166 88 C180 106, 176 138, 120 140 C66 138, 60 108, 74 88 Z"
        fill="url(#catFur)" stroke="#381F10" stroke-width="7" stroke-linejoin="round"/>
  <polygon points="73,56 78,80 96,68" fill="#EAA099"/>
  <polygon points="164,54 144,68 160,80" fill="#EAA099"/>
  <path d="M108 72 L114 86 L120 75 L126 86 L132 72" fill="none" stroke="#5A2E12" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  <ellipse cx="123" cy="117" rx="28" ry="17" fill="#FCE8C8"/>
  <ellipse cx="102" cy="101" rx="12" ry="13" fill="#FFFDF7" stroke="#381F10" stroke-width="5.5"/>
  <ellipse cx="144" cy="101" rx="12" ry="13" fill="#FFFDF7" stroke="#381F10" stroke-width="5.5"/>
  <ellipse cx="105" cy="102" rx="6.5" ry="8" fill="#381F10"/>
  <ellipse cx="146" cy="102" rx="6.5" ry="8" fill="#381F10"/>
  <circle cx="102" cy="98" r="3" fill="#FFFFFF"/>
  <circle cx="143" cy="98" r="3" fill="#FFFFFF"/>
  <path d="M88 86 Q104 82 114 91" fill="none" stroke="#381F10" stroke-width="6" stroke-linecap="round"/>
  <path d="M156 85 Q142 82 132 91" fill="none" stroke="#381F10" stroke-width="6" stroke-linecap="round"/>
  <polygon points="118,110 128,110 123,117" fill="#D96B68" stroke="#381F10" stroke-width="3.5" stroke-linejoin="round"/>
  <path d="M112 122 Q123 130 136 120" fill="none" stroke="#381F10" stroke-width="5" stroke-linecap="round"/>
  <path d="M74 109 L52 104 M74 118 L50 120 M170 109 L192 104 M170 118 L194 120" stroke="#381F10" stroke-width="4" stroke-linecap="round"/>
</svg>`;

const MOUSE_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">
  <defs>
    <linearGradient id="mouseFur" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#B9A690"/>
      <stop offset="70%" stop-color="#96826C"/>
      <stop offset="100%" stop-color="#786551"/>
    </linearGradient>
  </defs>
  <path d="M156 186 C204 190, 214 140, 186 126 C170 118, 166 136, 180 142"
        fill="none" stroke="#381F10" stroke-width="12" stroke-linecap="round"/>
  <path d="M156 186 C204 190, 214 140, 186 126 C170 118, 166 136, 180 142"
        fill="none" stroke="#D9948E" stroke-width="5.5" stroke-linecap="round"/>
  <circle cx="88" cy="84" r="28" fill="url(#mouseFur)" stroke="#381F10" stroke-width="7"/>
  <circle cx="88" cy="86" r="16" fill="#E8A29A"/>
  <ellipse cx="124" cy="164" rx="40" ry="34" fill="url(#mouseFur)" stroke="#381F10" stroke-width="7"/>
  <ellipse cx="114" cy="168" rx="22" ry="22" fill="#F3E5CF"/>
  <ellipse cx="102" cy="197" rx="16" ry="9" fill="#E8A29A" stroke="#381F10" stroke-width="6"/>
  <ellipse cx="138" cy="197" rx="16" ry="9" fill="#E8A29A" stroke="#381F10" stroke-width="6"/>
  <path d="M64 130 C64 98, 102 88, 134 98 C158 106, 162 138, 136 150 C106 158, 64 148, 64 130 Z"
        fill="url(#mouseFur)" stroke="#381F10" stroke-width="7" stroke-linejoin="round"/>
  <circle cx="138" cy="86" r="29" fill="url(#mouseFur)" stroke="#381F10" stroke-width="7"/>
  <circle cx="136" cy="88" r="17" fill="#E8A29A"/>
  <ellipse cx="98" cy="120" rx="10" ry="11.5" fill="#2A170B"/>
  <circle cx="95" cy="116" r="3.8" fill="#FFFFFF"/>
  <circle cx="64" cy="128" r="8.5" fill="#E06D6A" stroke="#381F10" stroke-width="5.5"/>
  <ellipse cx="96" cy="158" rx="9" ry="7" fill="#E8A29A" stroke="#381F10" stroke-width="5"/>
  <path d="M76 134 L50 142 M80 128 L52 122" stroke="#381F10" stroke-width="3.8" stroke-linecap="round"/>
</svg>`;

const CHEESE_CRATE_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">
  <defs>
    <linearGradient id="woodTop" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#E7B36C"/>
      <stop offset="100%" stop-color="#C98E43"/>
    </linearGradient>
    <linearGradient id="woodFront" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#C4853B"/>
      <stop offset="100%" stop-color="#8F591E"/>
    </linearGradient>
  </defs>
  <polygon points="36,78 204,78 218,108 22,108" fill="url(#woodTop)" stroke="#3B210E" stroke-width="7" stroke-linejoin="round"/>
  <line x1="30" y1="93" x2="210" y2="93" stroke="#7A4918" stroke-width="3.5"/>
  <rect x="26" y="108" width="188" height="104" rx="5" fill="url(#woodFront)" stroke="#3B210E" stroke-width="7"/>
  <rect x="44" y="122" width="152" height="76" fill="#A56928" stroke="#3B210E" stroke-width="5"/>
  <polygon points="48,194 176,124 192,124 64,194" fill="#BA7B34" stroke="#3B210E" stroke-width="4.5" stroke-linejoin="round"/>
  <line x1="44" y1="160" x2="196" y2="160" stroke="#5E3610" stroke-width="3.5"/>
  <g transform="translate(120 160) rotate(-7)">
    <rect x="-56" y="-19" width="112" height="38" rx="4" fill="#DFAA62" stroke="#3B210E" stroke-width="4.5"/>
    <text x="0" y="7" text-anchor="middle" font-family="Fredoka, Nunito, sans-serif" font-weight="800" font-size="22" letter-spacing="1.5" fill="#3B210E">CHEESE</text>
  </g>
</svg>`;

const BUTTER_SLICK_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">
  <!-- Melted Glossy Butter Puddle -->
  <path d="M40 150 C24 126, 62 104, 112 108 C154 96, 208 114, 202 146 C198 176, 152 192, 110 184 C72 194, 48 172, 40 150 Z"
        fill="#F8D24A" stroke="#593814" stroke-width="6.5" stroke-linejoin="round"/>
  <ellipse cx="90" cy="134" rx="22" ry="8" fill="#FFF4B2" opacity="0.85"/>
  <!-- Square Pat of Butter on Top -->
  <g transform="translate(124 142) rotate(-12)">
    <polygon points="-26,-16 26,-16 32,6 -20,6" fill="#FFF099" stroke="#593814" stroke-width="5.5" stroke-linejoin="round"/>
    <polygon points="-20,6 32,6 32,20 -20,20" fill="#E6B62E" stroke="#593814" stroke-width="5.5" stroke-linejoin="round"/>
  </g>
</svg>`;

const MOUSE_TRAP_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">
  <!-- Wooden Trap Base -->
  <polygon points="44,132 184,116 204,168 58,188" fill="#CE914B" stroke="#3B210E" stroke-width="6.5" stroke-linejoin="round"/>
  <polygon points="58,188 204,168 204,182 58,202" fill="#8C561E" stroke="#3B210E" stroke-width="6.5" stroke-linejoin="round"/>
  <!-- Steel Snap Bail Wire -->
  <path d="M116 128 L178 122 L192 158 L128 168" fill="none" stroke="#5A626A" stroke-width="6.5" stroke-linejoin="round"/>
  <!-- Copper Spring Coil -->
  <rect x="108" y="124" width="18" height="46" rx="5" transform="rotate(-14 117 147)" fill="#B86B35" stroke="#3B210E" stroke-width="5"/>
  <!-- Swiss Cheese Wedge Bait -->
  <polygon points="68,148 106,134 102,164" fill="#F6C93B" stroke="#3B210E" stroke-width="5" stroke-linejoin="round"/>
  <circle cx="88" cy="150" r="4" fill="#C99218"/>
</svg>`;

const BLUE_SLIPPER_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">
  <g transform="translate(120 120) rotate(-24) translate(-120 -120)">
    <path d="M34 134 C28 104, 88 78, 166 84 C206 88, 214 126, 192 148 C154 178, 42 168, 34 134 Z"
          fill="#C9965B" stroke="#2D1B0E" stroke-width="7"/>
    <path d="M38 126 C36 98, 92 74, 166 80 C202 84, 206 118, 186 138 C150 164, 44 156, 38 126 Z"
          fill="#5B9BE3" stroke="#223A5E" stroke-width="6.5"/>
    <path d="M116 82 L156 144 M140 80 L178 138 M164 84 L192 126 M124 148 L184 92 M104 144 L162 82"
          stroke="#A8D0FA" stroke-width="5" stroke-linecap="round" opacity="0.88"/>
    <ellipse cx="92" cy="120" rx="38" ry="22" fill="#233B5D" stroke="#18273F" stroke-width="6"/>
    <path d="M52 120 C52 96, 132 96, 132 120" fill="none" stroke="#F8F1E1" stroke-width="8" stroke-linecap="round"/>
  </g>
</svg>`;

const ROLLING_PIN_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240">
  <g transform="translate(120 120) rotate(-18) translate(-120 -120)">
    <!-- Red Wooden Handles -->
    <rect x="18" y="108" width="38" height="24" rx="11" fill="#CF3E32" stroke="#3B210E" stroke-width="6"/>
    <rect x="184" y="108" width="38" height="24" rx="11" fill="#CF3E32" stroke="#3B210E" stroke-width="6"/>
    <!-- Maple Barrel -->
    <rect x="52" y="92" width="136" height="56" rx="14" fill="#E6B875" stroke="#3B210E" stroke-width="7"/>
    <line x1="66" y1="106" x2="174" y2="106" stroke="#FFF0CF" stroke-width="5" stroke-linecap="round"/>
  </g>
</svg>`;

const CAT_PAW_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <g fill="#6E4726" opacity="0.88">
    <ellipse cx="60" cy="74" rx="22" ry="18"/>
    <ellipse cx="34" cy="48" rx="9" ry="12" transform="rotate(-18 34 48)"/>
    <ellipse cx="51" cy="38" rx="9" ry="13" transform="rotate(-5 51 38)"/>
    <ellipse cx="70" cy="38" rx="9" ry="13" transform="rotate(6 70 38)"/>
    <ellipse cx="87" cy="48" rx="9" ry="12" transform="rotate(18 87 48)"/>
  </g>
</svg>`;

const MOUSE_PRINT_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <g fill="#7C6348" opacity="0.88">
    <ellipse cx="44" cy="76" rx="10" ry="14" transform="rotate(-12 44 76)"/>
    <ellipse cx="76" cy="52" rx="10" ry="14" transform="rotate(12 76 52)"/>
    <circle cx="38" cy="56" r="4.5"/>
    <circle cx="48" cy="55" r="4.5"/>
    <circle cx="70" cy="32" r="4.5"/>
    <circle cx="81" cy="33" r="4.5"/>
  </g>
</svg>`;

const OUTFIT_CHEF_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120">
  <path d="M42 84 L38 56 C20 48, 28 20, 52 24 C62 8, 98 8, 108 24 C132 20, 140 48, 122 56 L118 84 Z"
        fill="#FFFDF8" stroke="#381F10" stroke-width="6.5" stroke-linejoin="round"/>
  <path d="M62 52 L60 78 M80 48 L80 78 M98 52 L100 78" stroke="#D9CEBC" stroke-width="4" stroke-linecap="round"/>
  <rect x="40" y="76" width="80" height="16" rx="4" fill="#C9463D" stroke="#381F10" stroke-width="5.5"/>
</svg>`;

const OUTFIT_BANDANA_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120">
  <path d="M118 68 L148 54 L138 74 L152 88 L118 80 Z" fill="#C83E37" stroke="#381F10" stroke-width="5.5" stroke-linejoin="round"/>
  <path d="M28 74 Q80 54 126 74 L122 92 Q80 74 32 92 Z" fill="#D94840" stroke="#381F10" stroke-width="6" stroke-linejoin="round"/>
  <circle cx="56" cy="78" r="4" fill="#FFF6E5"/>
  <circle cx="80" cy="73" r="4" fill="#FFF6E5"/>
  <circle cx="104" cy="78" r="4" fill="#FFF6E5"/>
</svg>`;

const OUTFIT_NIGHTCAP_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120">
  <path d="M36 84 C44 30, 96 18, 134 56 C116 58, 102 68, 118 84 Z"
        fill="#3F568B" stroke="#281A10" stroke-width="6" stroke-linejoin="round"/>
  <rect x="32" y="76" width="88" height="16" rx="8" fill="#FAF2E1" stroke="#281A10" stroke-width="5.5"/>
  <circle cx="136" cy="58" r="12" fill="#F5C558" stroke="#281A10" stroke-width="5.5"/>
  <circle cx="76" cy="52" r="4.5" fill="#F5C558"/>
  <circle cx="96" cy="44" r="3.5" fill="#F5C558"/>
</svg>`;

let cachedBitmapsPromise: Promise<TabletopBitmaps> | null = null;

export function loadTabletopBitmaps(): Promise<TabletopBitmaps> {
  if (!cachedBitmapsPromise) {
    cachedBitmapsPromise = Promise.all([
      svgToCanvas(CAT_SVG, 256),
      svgToCanvas(MOUSE_SVG, 256),
      svgToCanvas(CHEESE_CRATE_SVG, 256),
      svgToCanvas(BUTTER_SLICK_SVG, 220),
      svgToCanvas(MOUSE_TRAP_SVG, 220),
      svgToCanvas(BLUE_SLIPPER_SVG, 220),
      svgToCanvas(ROLLING_PIN_SVG, 220),
      svgToCanvas(CAT_PAW_SVG, 128),
      svgToCanvas(MOUSE_PRINT_SVG, 128),
      svgToCanvas(OUTFIT_CHEF_SVG, 160),
      svgToCanvas(OUTFIT_BANDANA_SVG, 160),
      svgToCanvas(OUTFIT_NIGHTCAP_SVG, 160),
    ]).then(
      ([
        cat,
        mouse,
        cheeseCrate,
        butterSlick,
        mouseTrap,
        blueSlipper,
        rollingPin,
        catPaw,
        mousePrint,
        chef,
        bandana,
        nightcap,
      ]) => ({
        cat,
        mouse,
        cheeseCrate,
        butterSlick,
        mouseTrap,
        blueSlipper,
        rollingPin,
        catPaw,
        mousePrint,
        outfits: {
          1: chef,
          2: bandana,
          3: nightcap,
        },
      }),
    );
  }
  return cachedBitmapsPromise;
}

export function getOutfitDataUri(styleId: OutfitStyleId): string | null {
  const map: Record<number, string> = {
    1: OUTFIT_CHEF_SVG,
    2: OUTFIT_BANDANA_SVG,
    3: OUTFIT_NIGHTCAP_SVG,
  };
  const svg = map[styleId];
  return svg ? `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` : null;
}
