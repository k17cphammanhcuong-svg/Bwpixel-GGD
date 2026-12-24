import { eventBus } from '../core/eventBus.js';
import { gameState, WORLD_WIDTH, WORLD_HEIGHT } from '../core/gameState.js';

/**
 * World System (Milestone 1 — v0.1-godhand).
 * - Renders a pixel-art island terrain (cached on an offscreen canvas for 60 FPS mobile perf).
 * - Spawns initial resources (oak trees, pine trees, stone boulders) using assets/island/*.png
 *   with crisp pixel-art fallbacks if an asset fails to load.
 * - Simulates 2.5D throw inertia, gravity, ground bounce, friction, resource knockback,
 *   and shoreline splash/wash-back.
 */

const GRAVITY = 1450;
const PIXEL_TILE = 4;

const RESOURCE_DEFS = {
  oak: {
    kind: 'wood',
    spriteKey: 'tree_oak',
    renderW: 76,
    renderH: 74,
    hitRadius: 34,
    mass: 1.0,
    bounce: 0.28,
    friction: 7.5,
  },
  pine: {
    kind: 'wood',
    spriteKey: 'tree_pine',
    renderW: 50,
    renderH: 86,
    hitRadius: 30,
    mass: 0.9,
    bounce: 0.3,
    friction: 7.2,
  },
  stone: {
    kind: 'stone',
    spriteKey: 'ore_crystal',
    renderW: 66,
    renderH: 62,
    hitRadius: 32,
    mass: 1.45,
    bounce: 0.36,
    friction: 8.8,
  },
};

export class WorldSystem {
  constructor() {
    this.terrainCanvas = null;
    this.waveSeeds = [];
    this._nextId = 1;
  }

  init() {
    this._buildTerrainCache();
    this._initWaveSeeds();
    this._spawnInitialResources();

    eventBus.on('godhand:grab', ({ resource }) => {
      if (!resource) return;
      this.spawnDust(resource.x, resource.y, 5, '#e8dfb8');
    });

    eventBus.on('godhand:throw', ({ resource, speed }) => {
      if (!resource) return;
      if (speed > 260) {
        this.spawnDust(resource.x, resource.y, 4, '#ffffff');
      }
    });
  }

  /**
   * Deterministic organic coastline factor using smooth trig harmonics.
   * Returns normalized distance from island center (< 1.0 is land).
   */
  getIslandFactor(x, y) {
    const { cx, cy, rx, ry } = gameState.world.island;
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    const angle = Math.atan2(dy, dx);
    const wobble =
      0.065 * Math.sin(angle * 3 + 0.4) +
      0.04 * Math.cos(angle * 5 - 0.8) +
      0.025 * Math.sin(angle * 7 + 1.5);
    return Math.hypot(dx, dy) - wobble;
  }

  isPointOnIsland(x, y) {
    return this.getIslandFactor(x, y) <= 0.96;
  }

  /**
   * Pre-renders the static pixel-art island onto an offscreen canvas
   * so each frame only needs a single drawImage call for the terrain.
   */
  _buildTerrainCache() {
    const canvas = document.createElement('canvas');
    canvas.width = WORLD_WIDTH;
    canvas.height = WORLD_HEIGHT;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    const hash = (gx, gy) => {
      const n = Math.sin(gx * 127.1 + gy * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };

    for (let y = 0; y < WORLD_HEIGHT; y += PIXEL_TILE) {
      for (let x = 0; x < WORLD_WIDTH; x += PIXEL_TILE) {
        const f = this.getIslandFactor(x + PIXEL_TILE * 0.5, y + PIXEL_TILE * 0.5);
        const noise = hash(x / PIXEL_TILE, y / PIXEL_TILE);

        let color;
        if (f > 1.24) {
          color = noise > 0.92 ? '#1a4970' : '#163b5c'; // Deep ocean
        } else if (f > 1.07) {
          color = noise > 0.88 ? '#23668e' : '#1e587d'; // Mid ocean
        } else if (f > 0.97) {
          color = noise > 0.78 ? '#5cc8cc' : '#3ba6b3'; // Shallow reef / foam edge
        } else if (f > 0.87) {
          color = noise > 0.8 ? '#ebd79e' : '#dec383'; // Sandy beach
        } else if (f > 0.76) {
          color = noise > 0.75 ? '#6ba84e' : '#5c9943'; // Coastal grass
        } else if (f > 0.42) {
          color = noise > 0.78 ? '#7bbd56' : noise < 0.14 ? '#63a347' : '#70b14d'; // Meadow grass
        } else {
          color = noise > 0.75 ? '#88c961' : '#79bc54'; // Sunlit inner clearing
        }

        ctx.fillStyle = color;
        ctx.fillRect(x, y, PIXEL_TILE, PIXEL_TILE);
      }
    }

    // Subtle pixel grass tufts and wildflowers on the grass plateau
    const { cx, cy, rx, ry } = gameState.world.island;
    for (let i = 0; i < 65; i++) {
      const r1 = hash(i * 3.1, 11.7);
      const r2 = hash(i * 7.3, 29.3);
      const angle = r1 * Math.PI * 2;
      const dist = Math.sqrt(r2) * 0.8;
      const gx = Math.round((cx + Math.cos(angle) * rx * dist) / PIXEL_TILE) * PIXEL_TILE;
      const gy = Math.round((cy + Math.sin(angle) * ry * dist) / PIXEL_TILE) * PIXEL_TILE;

      if (this.getIslandFactor(gx, gy) < 0.84) {
        if (i % 6 === 0) {
          // Tiny wildflower
          ctx.fillStyle = i % 12 === 0 ? '#fff2a6' : '#ffd1dc';
          ctx.fillRect(gx, gy, PIXEL_TILE, PIXEL_TILE);
        } else {
          // Small grass blade tuft
          ctx.fillStyle = '#4e8a38';
          ctx.fillRect(gx, gy, PIXEL_TILE, PIXEL_TILE);
          ctx.fillRect(gx + PIXEL_TILE, gy - PIXEL_TILE, PIXEL_TILE, PIXEL_TILE);
        }
      }
    }

    this.terrainCanvas = canvas;
  }

  _initWaveSeeds() {
    this.waveSeeds = [];
    for (let i = 0; i < 28; i++) {
      const x = ((i * 173) % (WORLD_WIDTH - 40)) + 20;
      const y = ((i * 97) % (WORLD_HEIGHT - 40)) + 20;
      if (this.getIslandFactor(x, y) > 1.08) {
        this.waveSeeds.push({
          x,
          y,
          phase: i * 0.75,
          len: 10 + (i % 3) * 6,
        });
      }
    }
  }

  _spawnInitialResources() {
    const { cx, cy } = gameState.world.island;
    const placements = [
      // Oak trees
      { variant: 'oak', x: cx - 195, y: cy - 75 },
      { variant: 'oak', x: cx - 125, y: cy + 55 },
      { variant: 'oak', x: cx + 150, y: cy - 85 },
      { variant: 'oak', x: cx + 215, y: cy + 25 },
      // Pine trees
      { variant: 'pine', x: cx - 230, y: cy + 15 },
      { variant: 'pine', x: cx - 40, y: cy - 125 },
      { variant: 'pine', x: cx + 95, y: cy - 115 },
      // Stone boulders / ore clusters
      { variant: 'stone', x: cx - 45, y: cy + 30 },
      { variant: 'stone', x: cx + 65, y: cy + 65 },
      { variant: 'stone', x: cx + 125, y: cy - 10 },
      { variant: 'stone', x: cx - 115, y: cy - 25 },
    ];

    gameState.world.resources = placements.map((p) => this.createResource(p.variant, p.x, p.y));
  }

  createResource(variant, x, y) {
    const def = RESOURCE_DEFS[variant] || RESOURCE_DEFS.oak;
    return {
      id: `res_${this._nextId++}`,
      variant,
      kind: def.kind,
      spriteKey: def.spriteKey,
      x,
      y,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      angle: 0,
      angularVel: 0,
      scaleX: 1,
      scaleY: 1,
      renderW: def.renderW,
      renderH: def.renderH,
      hitRadius: def.hitRadius,
      mass: def.mass,
      bounce: def.bounce,
      friction: def.friction,
      grabbed: false,
      inWater: false,
      bobPhase: Math.random() * Math.PI * 2,
    };
  }

  spawnDust(x, y, count = 6, color = '#d9cfa3') {
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
      const speed = 28 + Math.random() * 52;
      gameState.world.effects.push({
        type: 'particle',
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.65 - 12,
        size: PIXEL_TILE,
        color,
        life: 0.35 + Math.random() * 0.2,
        maxLife: 0.55,
      });
    }
  }

  spawnSplash(x, y) {
    gameState.world.effects.push({
      type: 'ring',
      x,
      y,
      radius: 8,
      maxRadius: 42,
      color: '#a8f0f0',
      life: 0.5,
      maxLife: 0.5,
    });
    this.spawnDust(x, y, 8, '#c9f7f7');
  }

  /**
   * Finds the topmost grabbable resource at world coordinates (x, y).
   */
  findResourceAt(x, y) {
    const resources = gameState.world.resources;
    let best = null;
    let bestScore = Infinity;

    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      // Visual center is slightly above ground anchor (y - z - renderH * 0.42)
      const centerX = r.x;
      const centerY = r.y - r.z - r.renderH * 0.36;
      const dist = Math.hypot(x - centerX, y - centerY);
      const pickRadius = r.hitRadius * 1.2;

      if (dist <= pickRadius) {
        // Favor closer match, with slight preference for foreground (higher y)
        const score = dist - r.y * 0.01;
        if (score < bestScore) {
          bestScore = score;
          best = r;
        }
      }
    }

    return best;
  }

  update(dt) {
    const resources = gameState.world.resources;

    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];

      // Recover squash-and-stretch smoothly
      r.scaleX += (1 - r.scaleX) * Math.min(1, dt * 12);
      r.scaleY += (1 - r.scaleY) * Math.min(1, dt * 12);

      if (r.grabbed) {
        r.inWater = false;
        continue;
      }

      // Integrate 2.5D kinematics
      if (r.z > 0 || r.vz > 0) {
        r.vz -= GRAVITY * dt;
        r.z += r.vz * dt;
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        r.angle += r.angularVel * dt;

        // Air drag
        const airDrag = Math.exp(-0.55 * dt);
        r.vx *= airDrag;
        r.vy *= airDrag;

        // Ground impact
        if (r.z <= 0) {
          r.z = 0;
          const impactSpeed = Math.abs(r.vz);

          if (!this.isPointOnIsland(r.x, r.y)) {
            r.inWater = true;
            r.vz = 0;
            r.vx *= 0.25;
            r.vy *= 0.25;
            r.angularVel = 0;
            r.angle = 0;
            this.spawnSplash(r.x, r.y);
            eventBus.emit('world:resourceSplash', { resource: r });
          } else {
            r.inWater = false;
            if (impactSpeed > 155) {
              r.vz = impactSpeed * r.bounce;
              r.vx *= 0.72;
              r.vy *= 0.72;
              r.angularVel *= 0.5;
              r.scaleX = 1.18;
              r.scaleY = 0.84;
              this.spawnDust(r.x, r.y, 6, '#e2d8aa');
              eventBus.emit('world:resourceBounce', { resource: r, impactSpeed });
            } else {
              r.vz = 0;
              r.angularVel = 0;
              if (impactSpeed > 50) {
                r.scaleX = 1.1;
                r.scaleY = 0.92;
                this.spawnDust(r.x, r.y, 4, '#d9cfa3');
              }
              eventBus.emit('world:resourceLanded', { resource: r });
            }
          }
        }
      } else {
        // Resting or sliding on ground / floating in water
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        r.angle += (0 - r.angle) * Math.min(1, dt * 14);

        const damp = Math.exp(-r.friction * dt);
        r.vx *= damp;
        r.vy *= damp;

        if (Math.abs(r.vx) < 3) r.vx = 0;
        if (Math.abs(r.vy) < 3) r.vy = 0;

        // Check if slid off island into water
        const onIsland = this.isPointOnIsland(r.x, r.y);
        if (!onIsland) {
          if (!r.inWater) {
            r.inWater = true;
            this.spawnSplash(r.x, r.y);
          }
          // Gently wash back onto the sandy shore so resources stay playable
          const { cx, cy } = gameState.world.island;
          const toCenterX = cx - r.x;
          const toCenterY = cy - r.y;
          const len = Math.hypot(toCenterX, toCenterY) || 1;
          r.x += (toCenterX / len) * 58 * dt;
          r.y += (toCenterY / len) * 58 * dt;
        } else {
          r.inWater = false;
        }
      }

      // Clamp softly inside world bounds
      const pad = 28;
      if (r.x < pad) {
        r.x = pad;
        r.vx = Math.abs(r.vx) * 0.5;
      } else if (r.x > WORLD_WIDTH - pad) {
        r.x = WORLD_WIDTH - pad;
        r.vx = -Math.abs(r.vx) * 0.5;
      }
      if (r.y < pad + 20) {
        r.y = pad + 20;
        r.vy = Math.abs(r.vy) * 0.5;
      } else if (r.y > WORLD_HEIGHT - pad) {
        r.y = WORLD_HEIGHT - pad;
        r.vy = -Math.abs(r.vy) * 0.5;
      }
    }

    this._resolveResourceCollisions();
    this._updateEffects(dt);
  }

  /**
   * Soft separation + knock impulse when a fast-moving resource hits another resource on the ground.
   */
  _resolveResourceCollisions() {
    const resources = gameState.world.resources;
    for (let i = 0; i < resources.length; i++) {
      const a = resources[i];
      if (a.grabbed || a.z > 24) continue;

      for (let j = i + 1; j < resources.length; j++) {
        const b = resources[j];
        if (b.grabbed || b.z > 24) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const minDist = (a.hitRadius + b.hitRadius) * 0.62;
        const dist = Math.hypot(dx, dy);

        if (dist > 0.001 && dist < minDist) {
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = minDist - dist;
          const totalMass = a.mass + b.mass;

          a.x -= nx * overlap * (b.mass / totalMass);
          a.y -= ny * overlap * (b.mass / totalMass);
          b.x += nx * overlap * (a.mass / totalMass);
          b.y += ny * overlap * (a.mass / totalMass);

          // Transfer momentum if one is sliding/bouncing into the other
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const relNormal = rvx * nx + rvy * ny;
          if (relNormal < 0) {
            const impulse = -(1 + 0.35) * relNormal / (1 / a.mass + 1 / b.mass);
            a.vx -= (impulse / a.mass) * nx;
            a.vy -= (impulse / a.mass) * ny;
            b.vx += (impulse / b.mass) * nx;
            b.vy += (impulse / b.mass) * ny;

            if (Math.abs(relNormal) > 90) {
              this.spawnDust((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, 4, '#e8dfb8');
            }
          }
        }
      }
    }
  }

  _updateEffects(dt) {
    const effects = gameState.world.effects;
    for (let i = effects.length - 1; i >= 0; i--) {
      const fx = effects[i];
      fx.life -= dt;
      if (fx.life <= 0) {
        effects.splice(i, 1);
        continue;
      }
      if (fx.type === 'particle') {
        fx.x += fx.vx * dt;
        fx.y += fx.vy * dt;
        fx.vx *= Math.exp(-4 * dt);
        fx.vy *= Math.exp(-4 * dt);
      } else if (fx.type === 'ring') {
        const progress = 1 - fx.life / fx.maxLife;
        fx.radius = 8 + (fx.maxRadius - 8) * progress;
      }
    }
  }

  render(ctx) {
    // 1. Static cached pixel-art island terrain
    if (this.terrainCanvas) {
      ctx.drawImage(this.terrainCanvas, 0, 0);
    }

    // 2. Animated pixel ocean glints
    this._renderWaves(ctx);

    // 3. Water splash rings (underneath objects)
    this._renderRings(ctx);

    // 4. Depth-sorted resources (y ascending; grabbed resource renders on top)
    const sorted = [...gameState.world.resources].sort((a, b) => {
      if (a.grabbed !== b.grabbed) return a.grabbed ? 1 : -1;
      return a.y - b.y;
    });

    for (let i = 0; i < sorted.length; i++) {
      this._renderResource(ctx, sorted[i]);
    }

    // 5. Dust & splash particles
    this._renderParticles(ctx);
  }

  _renderWaves(ctx) {
    const t = gameState.time;
    ctx.fillStyle = 'rgba(182, 238, 245, 0.35)';
    for (let i = 0; i < this.waveSeeds.length; i++) {
      const w = this.waveSeeds[i];
      const offset = Math.round(Math.sin(t * 1.4 + w.phase) * 6);
      const alpha = 0.2 + 0.25 * (0.5 + 0.5 * Math.sin(t * 1.9 + w.phase));
      ctx.fillStyle = `rgba(182, 238, 245, ${alpha.toFixed(2)})`;
      ctx.fillRect(Math.round(w.x + offset), Math.round(w.y), w.len, 3);
    }
  }

  _renderRings(ctx) {
    const effects = gameState.world.effects;
    for (let i = 0; i < effects.length; i++) {
      const fx = effects[i];
      if (fx.type !== 'ring') continue;
      const alpha = Math.max(0, fx.life / fx.maxLife);
      ctx.save();
      ctx.strokeStyle = `rgba(190, 248, 248, ${(alpha * 0.85).toFixed(2)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(fx.x, fx.y, fx.radius, fx.radius * 0.55, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  _renderParticles(ctx) {
    const effects = gameState.world.effects;
    for (let i = 0; i < effects.length; i++) {
      const fx = effects[i];
      if (fx.type !== 'particle') continue;
      const alpha = Math.max(0, fx.life / fx.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fx.color;
      ctx.fillRect(Math.round(fx.x), Math.round(fx.y), fx.size, fx.size);
      ctx.restore();
    }
  }

  _renderResource(ctx, r) {
    const isHovered = gameState.godHand.hoveredId === r.id && !r.grabbed;
    const heightScale = Math.max(0.45, 1 - r.z / 280);
    const shadowAlpha = Math.max(0.12, 0.34 * heightScale);
    const waterBob = r.inWater ? Math.sin(gameState.time * 4.5 + r.bobPhase) * 3 : 0;

    // Ground shadow directly beneath (x, y)
    ctx.save();
    ctx.fillStyle = `rgba(12, 28, 18, ${shadowAlpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(
      r.x,
      r.y + 2,
      r.hitRadius * 0.78 * heightScale,
      r.hitRadius * 0.34 * heightScale,
      0,
      0,
      Math.PI * 2
    );
    ctx.fill();

    // Hover ring feedback so player knows the object is grabbable
    if (isHovered) {
      ctx.strokeStyle = 'rgba(255, 244, 179, 0.85)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(r.x, r.y + 2, r.hitRadius * 0.92, r.hitRadius * 0.44, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Sprite anchored at bottom-center (x, y - z)
    const drawX = r.x;
    const drawY = r.y - r.z + waterBob;
    const img = gameState.assets.images[r.spriteKey];

    ctx.save();
    ctx.translate(drawX, drawY);
    if (r.angle !== 0) {
      ctx.rotate(r.angle);
    }
    ctx.scale(r.scaleX, r.scaleY);

    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, -r.renderW * 0.5, -r.renderH + 6, r.renderW, r.renderH);
    } else {
      this._renderFallbackSprite(ctx, r);
    }
    ctx.restore();
  }

  /**
   * Pixel-art fallback if an asset PNG is missing or still loading.
   */
  _renderFallbackSprite(ctx, r) {
    if (r.kind === 'stone') {
      ctx.fillStyle = '#5a6b78';
      ctx.fillRect(-20, -28, 40, 26);
      ctx.fillStyle = '#7c92a1';
      ctx.fillRect(-16, -34, 28, 16);
      ctx.fillStyle = '#59e0ec';
      ctx.fillRect(-4, -30, 8, 12);
    } else {
      // Trunk
      ctx.fillStyle = '#6b4226';
      ctx.fillRect(-6, -24, 12, 24);
      // Canopy
      ctx.fillStyle = '#2e7d32';
      ctx.fillRect(-22, -56, 44, 34);
      ctx.fillStyle = '#4caf50';
      ctx.fillRect(-16, -62, 32, 20);
    }
  }
}
