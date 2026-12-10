import * as THREE from 'three';

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/**
 * Energetic red/gold tabletop promo sign for the traditional human live stream.
 */
export function createHumanPromoSignTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 320;
  const ctx = canvas.getContext('2d')!;

  const bg = ctx.createLinearGradient(0, 0, 512, 320);
  bg.addColorStop(0, '#dc2626');
  bg.addColorStop(0.55, '#ea580c');
  bg.addColorStop(1, '#b91c1c');
  ctx.fillStyle = bg;
  roundRect(ctx, 8, 8, 496, 304, 26);
  ctx.fill();

  ctx.strokeStyle = '#fde047';
  ctx.lineWidth = 8;
  roundRect(ctx, 16, 16, 480, 288, 20);
  ctx.stroke();

  ctx.fillStyle = '#fef08a';
  ctx.font = '900 44px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('🔥 全网爆款狂飙', 72, 92);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 76px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('3·2·1 上链接!', 36, 194);

  ctx.fillStyle = '#fef08a';
  roundRect(ctx, 88, 224, 336, 56, 28);
  ctx.fill();
  ctx.fillStyle = '#991b1b';
  ctx.font = '800 30px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('限时秒杀 · 拼手速 ¥9.9', 108, 262);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Cardboard express box label texture for stacked parcels.
 */
export function createParcelBoxTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#a4774c';
  ctx.fillRect(0, 0, 256, 256);

  ctx.fillStyle = '#caa276';
  ctx.fillRect(104, 0, 48, 256);

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(28, 36, 86, 62);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(36, 46, 54, 8);
  ctx.fillRect(36, 62, 68, 5);
  ctx.fillRect(36, 74, 44, 5);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Floating comment bubble texture (supports both chaotic hot human chat & calm AI chat).
 */
export function createChatChipTexture({
  user,
  msg,
  tag,
  variant = 'human',
}: {
  user: string;
  msg: string;
  tag: string;
  variant?: 'human' | 'digital';
}): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  if (variant === 'human') {
    const grad = ctx.createLinearGradient(0, 0, 512, 128);
    grad.addColorStop(0, 'rgba(127, 29, 29, 0.88)');
    grad.addColorStop(1, 'rgba(194, 65, 12, 0.82)');
    ctx.fillStyle = grad;
    roundRect(ctx, 6, 6, 500, 116, 24);
    ctx.fill();

    ctx.strokeStyle = 'rgba(253, 224, 71, 0.65)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#fde047';
    roundRect(ctx, 356, 22, 126, 30, 15);
    ctx.fill();
    ctx.fillStyle = '#7f1d1d';
    ctx.font = '700 17px "PingFang SC", sans-serif';
    ctx.fillText(tag, 376, 43);

    ctx.fillStyle = '#fed7aa';
    ctx.font = '700 20px "PingFang SC", sans-serif';
    ctx.fillText(user, 28, 44);
  } else {
    const grad = ctx.createLinearGradient(0, 0, 512, 128);
    grad.addColorStop(0, 'rgba(10, 26, 54, 0.88)');
    grad.addColorStop(1, 'rgba(14, 50, 88, 0.78)');
    ctx.fillStyle = grad;
    roundRect(ctx, 6, 6, 500, 116, 24);
    ctx.fill();

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.62)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = 'rgba(16, 185, 129, 0.24)';
    roundRect(ctx, 350, 22, 134, 30, 15);
    ctx.fill();
    ctx.fillStyle = '#6ee7b7';
    ctx.font = '600 17px "PingFang SC", sans-serif';
    ctx.fillText(tag, 366, 43);

    ctx.fillStyle = '#7dd3fc';
    ctx.font = '600 20px "PingFang SC", sans-serif';
    ctx.fillText(user, 28, 44);
  }

  ctx.fillStyle = '#ffffff';
  ctx.font = '600 22px "PingFang SC", sans-serif';
  ctx.fillText(msg, 28, 88);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface DualScreenController {
  texture: THREE.CanvasTexture;
  update: (time: number, progress: number) => void;
}

/**
 * Animated dual-mode screen controller for the studio background monitor.
 */
export function createDualLiveScreenController(): DualScreenController {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 480;
  const ctx = canvas.getContext('2d')!;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  function update(time: number, progress: number) {
    ctx.clearRect(0, 0, 768, 480);

    if (progress < 0.5) {
      const g = ctx.createLinearGradient(0, 0, 768, 480);
      g.addColorStop(0, '#2a0a0e');
      g.addColorStop(1, '#451409');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 768, 480);

      ctx.fillStyle = '#ef4444';
      roundRect(ctx, 26, 22, 198, 36, 18);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 17px "PingFang SC", sans-serif';
      ctx.fillText('● 传统人工热播中', 44, 46);

      ctx.fillStyle = '#fde047';
      ctx.font = '800 32px "PingFang SC", sans-serif';
      ctx.fillText('真人高能喊麦带货现场', 26, 108);

      ctx.fillStyle = '#fed7aa';
      ctx.font = '500 20px "PingFang SC", sans-serif';
      ctx.fillText('高强度人工盯场 · 嗓音持续消耗 · 下播即断流', 26, 148);

      for (let i = 0; i < 24; i++) {
        const h = 30 + Math.abs(Math.sin(time * 8 + i * 0.5)) * 120;
        ctx.fillStyle = i % 2 === 0 ? '#f97316' : '#facc15';
        roundRect(ctx, 28 + i * 30, 340 - h, 18, h, 6);
        ctx.fill();
      }

      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      roundRect(ctx, 26, 376, 716, 76, 14);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.font = '700 22px "PingFang SC", sans-serif';
      ctx.fillText('弹幕刷屏：321上链接！再加500单！家人们手速快！', 48, 422);
    } else {
      const g = ctx.createLinearGradient(0, 0, 768, 480);
      g.addColorStop(0, '#051226');
      g.addColorStop(1, '#0b2244');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 768, 480);

      ctx.fillStyle = 'rgba(16, 185, 129, 0.22)';
      roundRect(ctx, 26, 22, 236, 36, 18);
      ctx.fill();
      ctx.fillStyle = '#34d399';
      ctx.font = '700 17px "PingFang SC", sans-serif';
      ctx.fillText('● AI 无人值守 · 自动带货中', 44, 46);

      ctx.fillStyle = '#e0f2fe';
      ctx.font = '800 32px "PingFang SC", sans-serif';
      ctx.fillText('空席无人直播 · 声控 + 知识库接管', 26, 108);

      ctx.fillStyle = '#7dd3fc';
      ctx.font = '500 20px "PingFang SC", sans-serif';
      ctx.fillText('CosyVoice 音色循环口播 · 实时读评秒答 · 零人力盯场', 26, 148);

      for (let i = 0; i < 36; i++) {
        const h = 24 + Math.abs(Math.sin(time * 4.2 + i * 0.28) * Math.cos(time * 1.9 - i * 0.14)) * 110;
        const barGrad = ctx.createLinearGradient(0, 280 - h / 2, 0, 280 + h / 2);
        barGrad.addColorStop(0, '#38bdf8');
        barGrad.addColorStop(1, '#34d399');
        ctx.fillStyle = barGrad;
        roundRect(ctx, 28 + i * 20, 280 - h / 2, 11, h, 5);
        ctx.fill();
      }

      ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
      roundRect(ctx, 26, 376, 716, 76, 14);
      ctx.fill();
      ctx.fillStyle = '#bae6fd';
      ctx.font = '600 22px "PingFang SC", sans-serif';
      ctx.fillText('已命中知识库片段 → “小鹿宝贝，这款速干中性笔顺滑不断墨~”', 42, 422);
    }

    texture.needsUpdate = true;
  }

  update(0, 0);
  return { texture, update };
}

/**
 * Dual-state floor shader that smoothly morphs from warm studio wood to glowing cyan AI grid.
 */
export function createMorphFloorMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uProgress: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uProgress;
      varying vec3 vWorldPos;

      void main() {
        vec3 warmFloor = vec3(0.09, 0.045, 0.035);
        float woodPlank = sin(vWorldPos.x * 16.0) * 0.015;
        warmFloor += woodPlank;

        vec3 techFloor = vec3(0.015, 0.04, 0.095);
        vec2 gridUv = vWorldPos.xz * 2.2;
        vec2 grid = abs(fract(gridUv - 0.5) - 0.5) / fwidth(gridUv);
        float line = 1.0 - min(min(grid.x, grid.y), 1.0);
        float distFade = exp(-length(vWorldPos.xz - vec2(0.8, 0.0)) * 0.24);
        techFloor += vec3(0.15, 0.65, 0.95) * line * 0.38 * distFade;

        float scanX = mix(-0.8, 2.6, uProgress);
        float beam = exp(-abs(vWorldPos.x - scanX) * 8.0) * sin(uProgress * 3.14159);

        vec3 col = mix(warmFloor, techFloor, smoothstep(0.15, 0.85, uProgress));
        col += vec3(0.22, 0.85, 1.0) * beam * 0.75;

        col *= smoothstep(8.0, 1.4, length(vWorldPos.xz - vec2(0.6, 0.0)));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

export function createSoftParticleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(125,211,252,0.75)');
  g.addColorStop(1, 'rgba(56,189,248,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createKnowledgeCardTexture(title = '商品知识库.pdf', badge = 'BM25 已索引'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 320;
  const ctx = canvas.getContext('2d')!;

  const g = ctx.createLinearGradient(0, 0, 256, 320);
  g.addColorStop(0, 'rgba(12, 34, 68, 0.9)');
  g.addColorStop(1, 'rgba(8, 22, 46, 0.85)');
  ctx.fillStyle = g;
  roundRect(ctx, 6, 6, 244, 308, 20);
  ctx.fill();

  ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = 'rgba(16, 185, 129, 0.25)';
  roundRect(ctx, 22, 22, 132, 32, 16);
  ctx.fill();
  ctx.fillStyle = '#6ee7b7';
  ctx.font = '600 16px "PingFang SC", sans-serif';
  ctx.fillText(badge, 36, 44);

  ctx.fillStyle = '#e0f2fe';
  ctx.font = '700 22px "PingFang SC", sans-serif';
  ctx.fillText(title, 22, 92);

  for (let i = 0; i < 6; i++) {
    const w = i === 2 ? 150 : i === 5 ? 120 : 196;
    ctx.fillStyle = i === 1 ? 'rgba(56, 189, 248, 0.55)' : 'rgba(148, 163, 184, 0.35)';
    roundRect(ctx, 22, 124 + i * 28, w, 12, 6);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createProductTagTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 104;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = 'rgba(8, 24, 48, 0.88)';
  roundRect(ctx, 4, 4, 352, 96, 18);
  ctx.fill();
  ctx.strokeStyle = 'rgba(52, 211, 153, 0.68)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.fillStyle = '#34d399';
  ctx.font = '700 26px "JetBrains Mono", "PingFang SC", sans-serif';
  ctx.fillText('¥ 89', 22, 46);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '600 21px "PingFang SC", sans-serif';
  ctx.fillText('精选文具礼盒 · 自动讲解中', 98, 44);

  ctx.fillStyle = '#7dd3fc';
  ctx.font = '500 17px "PingFang SC", sans-serif';
  ctx.fillText('0.5mm 速干 · 已绑定知识库规格', 22, 78);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createFabricWeaveTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#b9312a';
  ctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y += 3) {
    for (let x = 0; x < 256; x += 3) {
      const n = ((x * 13 + y * 29) % 19) - 9;
      const r = Math.min(255, Math.max(0, 186 + n));
      const g = Math.min(255, Math.max(0, 50 + Math.floor(n * 0.45)));
      const b = Math.min(255, Math.max(0, 44 + Math.floor(n * 0.45)));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  return tex;
}

export function createHeldProductTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 256, 256);
  g.addColorStop(0, '#f59e0b');
  g.addColorStop(1, '#d97706');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  ctx.fillStyle = '#ffffff';
  roundRect(ctx, 20, 24, 216, 124, 16);
  ctx.fill();

  ctx.fillStyle = '#b91c1c';
  ctx.font = '800 30px "PingFang SC", sans-serif';
  ctx.fillText('超值爆款礼盒', 36, 76);

  ctx.fillStyle = '#1e293b';
  ctx.font = '700 22px "PingFang SC", sans-serif';
  ctx.fillText('买一送一 · 限时抢', 34, 120);

  ctx.fillStyle = '#78350f';
  ctx.font = '800 36px "JetBrains Mono", sans-serif';
  ctx.fillText('¥ 9.9', 74, 212);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
