import gsap from "gsap";
import { CAT_ABILITY_CATALOG } from "../../engine/abilityCatalog";
import type { AbilityKind, Coord, ReplayEvent } from "../../engine/types";
import type { TabletopProjection } from "../TabletopProjection";
import { kitchenAudio } from "../../audio/kitchenAudio";

export interface ActorPose {
  x: number;
  y: number;
  liftY: number;
  scale: number;
  stretchX: number;
  stretchY: number;
  rotation: number;
}

export interface DustParticle {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  color: string;
}

export interface FloatingBanner {
  x: number;
  y: number;
  scale: number;
  alpha: number;
  text: string;
  color: string;
}

export interface FlyingProjectile {
  kind: "slipper" | "rolling_pin";
  groundX: number;
  groundY: number;
  liftY: number;
  rotation: number;
  shadowScale: number;
  alpha: number;
}

export interface BoardTileItem {
  kind: "blocked" | "butter" | "mouse_trap";
  coord: Coord;
  ttl: number;
  dropOffsetY: number;
  alpha: number;
}

export interface SpinWheelOverlay {
  active: boolean;
  label: string;
  settled: boolean;
  scale: number;
}

export interface StageEffectContext {
  projection: TabletopProjection;
  catPose: ActorPose;
  mousePose: ActorPose;
  shakeOffset: { x: number; y: number };
  particles: DustParticle[];
  banners: FloatingBanner[];
  projectiles: FlyingProjectile[];
  boardItems: Map<string, BoardTileItem>;
  spinOverlay: SpinWheelOverlay;
  setMouseBonusAura: (bonus: number) => void;
}

export function spawnDust(
  ctx: StageEffectContext,
  x: number,
  y: number,
  count = 6,
  spread = 28,
  color = "#f6edd9",
): void {
  for (let i = 0; i < count; i++) {
    const p: DustParticle = {
      x: x + (Math.random() - 0.5) * 10,
      y: y + (Math.random() - 0.5) * 6,
      radius: 6 + Math.random() * 7,
      alpha: 0.92,
      color,
    };
    ctx.particles.push(p);

    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
    const dist = spread * (0.55 + Math.random() * 0.65);

    gsap.to(p, {
      x: p.x + Math.cos(angle) * dist,
      y: p.y + Math.sin(angle) * dist * 0.6 - 8,
      radius: p.radius * 1.4,
      alpha: 0,
      duration: 0.42 + Math.random() * 0.14,
      ease: "power2.out",
      onComplete: () => {
        const idx = ctx.particles.indexOf(p);
        if (idx >= 0) ctx.particles.splice(idx, 1);
      },
    });
  }
}

export function spawnBanner(
  ctx: StageEffectContext,
  x: number,
  y: number,
  text: string,
  color = "#d34133",
): void {
  const b: FloatingBanner = {
    x,
    y: y - 38,
    scale: 0.25,
    alpha: 1,
    text,
    color,
  };
  ctx.banners.push(b);

  const tl = gsap.timeline({
    onComplete: () => {
      const idx = ctx.banners.indexOf(b);
      if (idx >= 0) ctx.banners.splice(idx, 1);
    },
  });
  tl.to(b, { scale: 1.08, duration: 0.2, ease: "back.out(2.4)" })
    .to(b, { y: b.y - 26, duration: 0.56, ease: "power1.out" }, 0.1)
    .to(b, { alpha: 0, duration: 0.24 }, 0.5);
}

function shakeStage(ctx: StageEffectContext, intensity = 7, duration = 0.25): void {
  gsap.fromTo(
    ctx.shakeOffset,
    { x: -intensity, y: intensity * 0.45 },
    { x: 0, y: 0, duration, ease: "elastic.out(1.2, 0.28)" },
  );
}

function hopPoseTo(
  pose: ActorPose,
  projection: TabletopProjection,
  dest: Coord,
  duration = 0.27,
): Promise<void> {
  const pt = projection.tileCenter(dest);
  const endScale = projection.depthScale(dest.row);
  const startX = pose.x;
  const startY = pose.y;
  const startScale = pose.scale;
  const moved = Math.hypot(pt.x - startX, pt.y - startY) > 3;

  return new Promise((resolve) => {
    const proxy = { t: 0 };
    gsap.to(proxy, {
      t: 1,
      duration,
      ease: "power1.inOut",
      onUpdate: () => {
        const t = proxy.t;
        pose.x = startX + (pt.x - startX) * t;
        pose.y = startY + (pt.y - startY) * t;
        pose.liftY = moved ? Math.sin(Math.PI * t) * 28 : 0;
        pose.scale = startScale + (endScale - startScale) * t;
        const stretch = moved ? 1 + Math.sin(Math.PI * t) * 0.13 : 1;
        pose.stretchX = 2 - stretch;
        pose.stretchY = stretch;
      },
      onComplete: () => {
        pose.x = pt.x;
        pose.y = pt.y;
        pose.liftY = 0;
        pose.scale = endScale;
        pose.stretchX = 1;
        pose.stretchY = 1;
        resolve();
      },
    });
  });
}

async function placeItemDrop(
  ctx: StageEffectContext,
  kind: BoardTileItem["kind"],
  target: Coord,
  ttl: number,
  dustColor = "#f6edd9",
): Promise<void> {
  kitchenAudio.playCrateDrop();
  const key = `${target.row}:${target.col}`;
  const item: BoardTileItem = {
    kind,
    coord: target,
    ttl,
    dropOffsetY: -85,
    alpha: 0,
  };
  ctx.boardItems.set(key, item);
  const pt = ctx.projection.tileCenter(target);

  await new Promise<void>((resolve) => {
    gsap.to(item, {
      dropOffsetY: 0,
      alpha: 1,
      duration: 0.26,
      ease: "bounce.out",
      onComplete: () => {
        spawnDust(ctx, pt.x, pt.y + 6, 6, 28, dustColor);
        resolve();
      },
    });
  });
}

function spinLabelFor(kind: AbilityKind): string {
  return CAT_ABILITY_CATALOG.find((c) => c.kind === kind)?.spinTitle ?? kind.toUpperCase();
}

export type ReplayEffectHandler<E extends ReplayEvent = ReplayEvent> = (
  event: E,
  ctx: StageEffectContext,
) => Promise<void>;

export const REPLAY_EFFECT_REGISTRY: {
  [K in ReplayEvent["event"]]: ReplayEffectHandler<Extract<ReplayEvent, { event: K }>>;
} = {
  espresso_activated: async (_ev, ctx) => {
    kitchenAudio.playStaminaChime();
    spawnDust(ctx, ctx.catPose.x, ctx.catPose.y, 8, 34, "#ffe29a");
    spawnBanner(ctx, ctx.catPose.x, ctx.catPose.y - 10, "ZOOMIES! +2 STEPS", "#b3541e");
    await new Promise((r) => setTimeout(r, 220));
  },

  wall_placed: async (ev, ctx) => {
    await placeItemDrop(ctx, "blocked", ev.target, ev.ttl_turns);
  },

  butter_slick_placed: async (ev, ctx) => {
    await placeItemDrop(ctx, "butter", ev.target, ev.ttl_turns, "#fff09c");
  },

  mouse_trap_placed: async (ev, ctx) => {
    await placeItemDrop(ctx, "mouse_trap", ev.target, ev.ttl_turns, "#e5c391");
  },

  bonked_wall: async (ev, ctx) => {
    kitchenAudio.playCrateDrop();
    const pose = ev.role === "cat" ? ctx.catPose : ctx.mousePose;
    const wallPt = ctx.projection.tileCenter(ev.blocked_tile);
    const origX = pose.x;
    const origY = pose.y;
    const midX = origX + (wallPt.x - origX) * 0.42;
    const midY = origY + (wallPt.y - origY) * 0.42;

    await new Promise<void>((resolve) => {
      const tl = gsap.timeline({ onComplete: resolve });
      tl.to(pose, { x: midX, y: midY, duration: 0.11, ease: "power2.in" })
        .call(() => {
          spawnDust(ctx, midX, midY, 5, 22);
          spawnBanner(ctx, midX, midY, "BONK!", "#c9822b");
        })
        .to(pose, { x: origX, y: origY, duration: 0.18, ease: "back.out(2.5)" });
    });
  },

  step_moved: async (ev, ctx) => {
    kitchenAudio.playStepTap("cat");
    spawnDust(ctx, ctx.catPose.x, ctx.catPose.y + 6, 3, 15);
    spawnDust(ctx, ctx.mousePose.x, ctx.mousePose.y + 6, 3, 13);

    await Promise.all([
      hopPoseTo(ctx.catPose, ctx.projection, ev.cat, 0.26),
      hopPoseTo(ctx.mousePose, ctx.projection, ev.mouse, 0.26),
    ]);
  },

  slipped_on_butter: async (ev, ctx) => {
    kitchenAudio.playSlipperWhoosh();
    const toPt = ctx.projection.tileCenter(ev.to);
    const endScale = ctx.projection.depthScale(ev.to.row);
    spawnBanner(ctx, ctx.mousePose.x, ctx.mousePose.y - 6, "SLIP!", "#d4941e");

    await new Promise<void>((resolve) => {
      gsap.to(ctx.mousePose, {
        x: toPt.x,
        y: toPt.y,
        scale: endScale,
        rotation: 0.35,
        duration: 0.22,
        ease: "power2.out",
        onComplete: () => {
          ctx.mousePose.rotation = 0;
          spawnDust(ctx, toPt.x, toPt.y + 6, 5, 20, "#fff09c");
          resolve();
        },
      });
    });
  },

  trap_snapped: async (ev, ctx) => {
    kitchenAudio.playCrateDrop();
    ctx.boardItems.delete(`${ev.at.row}:${ev.at.col}`);
    const pt = ctx.projection.tileCenter(ev.at);
    shakeStage(ctx, 9, 0.26);
    spawnDust(ctx, pt.x, pt.y, 10, 36, "#f7d58b");
    spawnBanner(ctx, pt.x, pt.y - 12, "SNAP!", "#b92d20");
    await new Promise((r) => setTimeout(r, 180));
  },

  projectile_thrown: async (ev, ctx) => {
    kitchenAudio.playSlipperWhoosh();
    const fromPt = ctx.projection.tileCenter(ev.from);
    const toPt = ctx.projection.tileCenter(ev.target);
    const tileUnit = ctx.projection.unitTileSize();

    spawnDust(ctx, fromPt.x, fromPt.y + 8, 6, 26);
    gsap.fromTo(
      ctx.catPose,
      { rotation: -0.26 },
      { rotation: 0, duration: 0.36, ease: "elastic.out(1, 0.4)" },
    );

    const proj: FlyingProjectile = {
      kind: "slipper",
      groundX: fromPt.x,
      groundY: fromPt.y,
      liftY: 22,
      rotation: 0,
      shadowScale: 1,
      alpha: 1,
    };
    ctx.projectiles.push(proj);
    const peakArc = Math.max(90, tileUnit * 1.42);

    await new Promise<void>((resolve) => {
      const proxy = { t: 0 };
      gsap.to(proxy, {
        t: 1,
        duration: 0.54,
        ease: "none",
        onUpdate: () => {
          const t = proxy.t;
          proj.groundX = fromPt.x + (toPt.x - fromPt.x) * t;
          proj.groundY = fromPt.y + (toPt.y - fromPt.y) * t;
          proj.liftY = 18 + 4 * peakArc * t * (1 - t);
          proj.rotation = t * Math.PI * 3.2;
          proj.shadowScale = 1 - 0.36 * (4 * t * (1 - t));
        },
        onComplete: () => {
          shakeStage(ctx, ev.hit ? 9 : 5, 0.25);
          spawnDust(ctx, toPt.x, toPt.y, 9, 36);
          if (!ev.hit) {
            spawnBanner(ctx, toPt.x, toPt.y, "WHIFF!", "#3f78b8");
          }
          gsap.to(proj, {
            liftY: proj.liftY + 18,
            groundX: proj.groundX + 14,
            rotation: proj.rotation + 1.0,
            alpha: 0,
            duration: 0.22,
            onComplete: () => {
              const idx = ctx.projectiles.indexOf(proj);
              if (idx >= 0) ctx.projectiles.splice(idx, 1);
              resolve();
            },
          });
        },
      });
    });
  },

  rolling_pin_bowled: async (ev, ctx) => {
    kitchenAudio.playSlipperWhoosh();
    const fromPt = ctx.projection.tileCenter(ev.from);
    const toPt = ctx.projection.tileCenter(ev.to);

    const proj: FlyingProjectile = {
      kind: "rolling_pin",
      groundX: fromPt.x,
      groundY: fromPt.y,
      liftY: 14,
      rotation: 0,
      shadowScale: 1.05,
      alpha: 1,
    };
    ctx.projectiles.push(proj);

    await new Promise<void>((resolve) => {
      const proxy = { t: 0 };
      gsap.to(proxy, {
        t: 1,
        duration: 0.42,
        ease: "power1.in",
        onUpdate: () => {
          const t = proxy.t;
          proj.groundX = fromPt.x + (toPt.x - fromPt.x) * t;
          proj.groundY = fromPt.y + (toPt.y - fromPt.y) * t;
          proj.rotation = t * Math.PI * 5;
        },
        onComplete: () => {
          const idx = ctx.projectiles.indexOf(proj);
          if (idx >= 0) ctx.projectiles.splice(idx, 1);

          shakeStage(ctx, 8, 0.26);
          spawnDust(ctx, toPt.x, toPt.y, 10, 38, "#e6c58e");
          if (ev.smashed_crate) {
            kitchenAudio.playCrateDrop();
            ctx.boardItems.delete(`${ev.smashed_crate.row}:${ev.smashed_crate.col}`);
            spawnBanner(ctx, toPt.x, toPt.y, "CRATE SMASHED!", "#b86b25");
          } else if (!ev.hit) {
            spawnBanner(ctx, toPt.x, toPt.y, "GUTTER BALL!", "#6e4726");
          }
          resolve();
        },
      });
    });
  },

  caught: async (ev, ctx) => {
    kitchenAudio.playCatchFanfare();
    const pt = ctx.projection.tileCenter(ev.at);
    shakeStage(ctx, 10, 0.34);
    spawnDust(ctx, pt.x, pt.y, 12, 48, "#ffe29a");
    const label =
      ev.reason === "shoe_snipe"
        ? "SLIPPER SNIPE!"
        : ev.reason === "rolling_pin"
          ? "STRIKE!"
          : ev.reason === "mouse_trap"
            ? "TRAPPED!"
            : ev.reason === "crossed_paths"
              ? "INTERCEPTED!"
              : "GOTCHA!";
    spawnBanner(ctx, pt.x, pt.y - 8, label, "#c83e37");
    await new Promise((r) => setTimeout(r, 380));
  },

  tile_hazard_expired: async (ev, ctx) => {
    const key = `${ev.target.row}:${ev.target.col}`;
    ctx.boardItems.delete(key);
    const pt = ctx.projection.tileCenter(ev.target);
    spawnDust(ctx, pt.x, pt.y, 5, 22, "#dfba84");
  },

  stamina_banked: async (ev, ctx) => {
    kitchenAudio.playStaminaChime();
    ctx.setMouseBonusAura(ev.bonus_moves);
    spawnBanner(
      ctx,
      ctx.mousePose.x,
      ctx.mousePose.y - 8,
      `BANKED: +${ev.bonus_moves}!`,
      "#d4941e",
    );
    await new Promise((r) => setTimeout(r, 200));
  },

  kitchen_spin_awarded: async (ev, ctx) => {
    // Exciting cartoon roulette reel cycling through all 6 Kitchen Powers before landing!
    ctx.spinOverlay.active = true;
    ctx.spinOverlay.settled = false;
    ctx.spinOverlay.scale = 0.85;

    const totalTicks = 11;
    for (let i = 0; i < totalTicks; i++) {
      const entry = CAT_ABILITY_CATALOG[i % CAT_ABILITY_CATALOG.length];
      ctx.spinOverlay.label = `SPINNING... ${entry.spinTitle}`;
      kitchenAudio.playStepTap("mouse");
      await new Promise((r) => setTimeout(r, 48 + i * 10));
    }

    ctx.spinOverlay.settled = true;
    ctx.spinOverlay.label = `CAT SPUN: ${spinLabelFor(ev.power)}`;
    ctx.spinOverlay.scale = 1.12;
    kitchenAudio.playStaminaChime();
    gsap.to(ctx.spinOverlay, { scale: 1.0, duration: 0.25, ease: "back.out(2)" });
    await new Promise((r) => setTimeout(r, 680));
    ctx.spinOverlay.active = false;
  },

  mouse_escaped: async (_ev, ctx) => {
    kitchenAudio.playStaminaChime();
    spawnBanner(ctx, ctx.mousePose.x, ctx.mousePose.y - 8, "MOUSE ESCAPED!", "#2f7d4f");
    await new Promise((r) => setTimeout(r, 340));
  },
};
