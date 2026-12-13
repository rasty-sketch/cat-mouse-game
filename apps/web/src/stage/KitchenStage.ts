import type {
  AbilityAction,
  Coord,
  Direction,
  LegalTargets,
  OutfitStyleId,
  ReplayEvent,
  Role,
  RoundState,
  Ruleset,
} from "../engine/types";
import type { AbilityToolMode } from "../engine/abilityCatalog";
import { computeReachablePaths, stepAngleRad, stepDelta } from "../engine/pathfinder";
import { TabletopProjection, type QuadPoints } from "./TabletopProjection";
import { loadTabletopBitmaps, type TabletopBitmaps } from "./artwork";
import {
  REPLAY_EFFECT_REGISTRY,
  type ActorPose,
  type BoardTileItem,
  type DustParticle,
  type FloatingBanner,
  type FlyingProjectile,
  type SpinWheelOverlay,
  type StageEffectContext,
} from "./effects/registry";

export interface StageSceneSnapshot {
  round: RoundState;
  ruleset: Ruleset;
  activeRole: Role;
  toolMode: AbilityToolMode;
  queuedSteps: Direction[];
  queuedAbility: AbilityAction | null;
  legalTargets: LegalTargets | null;
  catOutfit: OutfitStyleId;
  mouseOutfit: OutfitStyleId;
  interactive: boolean;
}

function fillQuad(ctx: CanvasRenderingContext2D, q: QuadPoints): void {
  ctx.beginPath();
  ctx.moveTo(q[0].x, q[0].y);
  ctx.lineTo(q[1].x, q[1].y);
  ctx.lineTo(q[2].x, q[2].y);
  ctx.lineTo(q[3].x, q[3].y);
  ctx.closePath();
}

function coordKey(c: Coord): string {
  return `${c.row}:${c.col}`;
}

export class KitchenStage {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private rafId = 0;
  private destroyed = false;

  private bitmaps: TabletopBitmaps | null = null;
  private projection: TabletopProjection | null = null;
  private snapshot: StageSceneSnapshot | null = null;
  private hoveredCoord: Coord | null = null;
  private isPlayingReplay = false;
  private cssWidth = 800;
  private cssHeight = 520;

  private catPose: ActorPose = {
    x: 0,
    y: 0,
    liftY: 0,
    scale: 1,
    stretchX: 1,
    stretchY: 1,
    rotation: 0,
  };
  private mousePose: ActorPose = {
    x: 0,
    y: 0,
    liftY: 0,
    scale: 1,
    stretchX: 1,
    stretchY: 1,
    rotation: 0,
  };
  private mouseBonusAura = 0;
  private shakeOffset = { x: 0, y: 0 };
  private boardItems = new Map<string, BoardTileItem>();
  private particles: DustParticle[] = [];
  private banners: FloatingBanner[] = [];
  private projectiles: FlyingProjectile[] = [];
  private spinOverlay: SpinWheelOverlay = {
    active: false,
    label: "",
    settled: false,
    scale: 1,
  };

  private onTileClick: (coord: Coord) => void;

  constructor(onTileClick: (coord: Coord) => void) {
    this.onTileClick = onTileClick;
  }

  public mount(hostElement: HTMLElement): void {
    this.destroyed = false;

    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.touchAction = "none";

    hostElement.innerHTML = "";
    hostElement.appendChild(canvas);

    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");

    this.syncCanvasSize(hostElement);

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed) {
        this.syncCanvasSize(hostElement);
        if (this.snapshot && !this.isPlayingReplay) {
          this.syncStaticPosesFromSnapshot();
        }
      }
    });
    this.resizeObserver.observe(hostElement);

    canvas.addEventListener("pointermove", this.handlePointerMove);
    canvas.addEventListener("pointerleave", this.handlePointerLeave);
    canvas.addEventListener("pointerdown", this.handlePointerDown);

    void loadTabletopBitmaps().then((bmp) => {
      if (!this.destroyed) {
        this.bitmaps = bmp;
      }
    });

    if (this.snapshot) {
      this.syncStaticPosesFromSnapshot();
    }

    const tick = (nowMs: number) => {
      if (this.destroyed) return;
      this.renderFrame(nowMs * 0.001);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
    if (this.canvas) {
      this.canvas.removeEventListener("pointermove", this.handlePointerMove);
      this.canvas.removeEventListener("pointerleave", this.handlePointerLeave);
      this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
      this.canvas.remove();
    }
    this.canvas = null;
    this.ctx = null;
  }

  public updateScene(snapshot: StageSceneSnapshot): void {
    this.snapshot = snapshot;
    if (!this.isPlayingReplay) {
      this.syncStaticPosesFromSnapshot();
    }
  }

  public async playTurnReplay(
    events: ReplayEvent[],
    afterSnapshot: StageSceneSnapshot,
  ): Promise<void> {
    if (!this.projection) {
      this.updateScene(afterSnapshot);
      return;
    }

    this.isPlayingReplay = true;
    this.hoveredCoord = null;

    const effectCtx: StageEffectContext = {
      projection: this.projection,
      catPose: this.catPose,
      mousePose: this.mousePose,
      shakeOffset: this.shakeOffset,
      particles: this.particles,
      banners: this.banners,
      projectiles: this.projectiles,
      boardItems: this.boardItems,
      spinOverlay: this.spinOverlay,
      setMouseBonusAura: (b) => {
        this.mouseBonusAura = b;
      },
    };

    for (const ev of events) {
      if (this.destroyed) break;
      const handler = REPLAY_EFFECT_REGISTRY[ev.event] as (
        e: ReplayEvent,
        c: StageEffectContext,
      ) => Promise<void>;
      await handler(ev, effectCtx);
    }

    this.isPlayingReplay = false;
    this.updateScene(afterSnapshot);
  }

  private syncCanvasSize(host: HTMLElement): void {
    if (!this.canvas) return;
    const rect = host.getBoundingClientRect();
    const w = Math.max(280, Math.floor(rect.width || window.innerWidth));
    const h = Math.max(220, Math.floor(rect.height || window.innerHeight * 0.65));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.cssWidth = w;
    this.cssHeight = h;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    if (this.snapshot) {
      this.projection = new TabletopProjection(
        w,
        h,
        this.snapshot.round.board.width,
        this.snapshot.round.board.height,
      );
    }
  }

  private syncStaticPosesFromSnapshot(): void {
    if (!this.snapshot) return;
    const { round } = this.snapshot;
    this.projection = new TabletopProjection(
      this.cssWidth,
      this.cssHeight,
      round.board.width,
      round.board.height,
    );

    const catPt = this.projection.tileCenter(round.cat_pos);
    this.catPose = {
      x: catPt.x,
      y: catPt.y,
      liftY: 0,
      scale: this.projection.depthScale(round.cat_pos.row),
      stretchX: 1,
      stretchY: 1,
      rotation: 0,
    };

    const mousePt = this.projection.tileCenter(round.mouse_pos);
    this.mousePose = {
      x: mousePt.x,
      y: mousePt.y,
      liftY: 0,
      scale: this.projection.depthScale(round.mouse_pos.row),
      stretchX: 1,
      stretchY: 1,
      rotation: 0,
    };

    this.mouseBonusAura = round.mouse_bonus_moves;
    this.boardItems.clear();
    for (let r = 0; r < round.board.height; r++) {
      for (let c = 0; c < round.board.width; c++) {
        const cell = round.board.cells[r * round.board.width + c];
        if (cell && cell.kind !== "empty") {
          this.boardItems.set(`${r}:${c}`, {
            kind: cell.kind,
            coord: { row: r, col: c },
            ttl: cell.remaining_turns,
            dropOffsetY: 0,
            alpha: 1,
          });
        }
      }
    }
  }

  private localCoords(e: PointerEvent): { x: number; y: number } {
    const rect = this.canvas!.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  private handlePointerMove = (e: PointerEvent): void => {
    if (!this.projection || !this.canvas || this.isPlayingReplay) return;
    const { x, y } = this.localCoords(e);
    const hit = this.projection.screenToGrid(x, y);
    this.hoveredCoord = hit;
    this.canvas.style.cursor = hit && this.snapshot?.interactive ? "pointer" : "default";
  };

  private handlePointerLeave = (): void => {
    this.hoveredCoord = null;
  };

  private handlePointerDown = (e: PointerEvent): void => {
    if (
      !this.projection ||
      !this.canvas ||
      !this.snapshot?.interactive ||
      this.isPlayingReplay
    ) {
      return;
    }
    const { x, y } = this.localCoords(e);
    const hit = this.projection.screenToGrid(x, y);
    if (hit) {
      this.onTileClick(hit);
    }
  };

  private renderFrame(timeSec: number): void {
    const ctx = this.ctx;
    const proj = this.projection;
    const snap = this.snapshot;
    if (!ctx || !proj || !snap) return;

    const cw = this.cssWidth;
    const ch = this.cssHeight;
    ctx.clearRect(0, 0, cw, ch);

    ctx.save();
    ctx.translate(this.shakeOffset.x, this.shakeOffset.y);

    this.drawOakFrameAndLinoleumBoard(ctx, proj);
    this.drawFlatFloorHazards(ctx, proj);
    if (!this.isPlayingReplay) {
      this.drawInteractiveHighlightsAndPath(ctx, proj, snap, timeSec);
    }
    this.drawSortedCratesAndActors(ctx, proj, snap, timeSec);
    this.drawProjectilesParticlesAndBanners(ctx, proj);
    this.drawSpinRouletteBanner(ctx, cw);

    ctx.restore();
  }

  private drawOakFrameAndLinoleumBoard(
    ctx: CanvasRenderingContext2D,
    proj: TabletopProjection,
  ): void {
    const framePad = Math.min(28, Math.max(18, proj.unitTileSize() * 0.34));
    const outer = proj.frameOuterQuad(framePad);
    const lipDepth = Math.min(16, Math.max(10, framePad * 0.52));

    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Soft layered contact shadow grounded cleanly on the oak tabletop
    for (const [expandX, dropY, alpha] of [
      [10, lipDepth + 12, 0.16],
      [4, lipDepth + 6, 0.24],
    ] as const) {
      ctx.fillStyle = `rgba(38, 18, 6, ${alpha})`;
      ctx.beginPath();
      ctx.moveTo(outer[0].x - expandX * 0.5, outer[0].y + 8);
      ctx.lineTo(outer[1].x + expandX * 0.5, outer[1].y + 8);
      ctx.lineTo(outer[2].x + expandX, outer[2].y + dropY);
      ctx.lineTo(outer[3].x - expandX, outer[3].y + dropY);
      ctx.closePath();
      ctx.fill();
    }

    // Top mitred honey-oak board frame
    const oakGrad = ctx.createLinearGradient(outer[0].x, outer[0].y, outer[2].x, outer[2].y);
    oakGrad.addColorStop(0, "#daa05e");
    oakGrad.addColorStop(0.5, "#c58642");
    oakGrad.addColorStop(1, "#ab6d2c");
    fillQuad(ctx, outer);
    ctx.fillStyle = oakGrad;
    ctx.fill();
    ctx.lineWidth = 3.8;
    ctx.strokeStyle = "#381f10";
    ctx.stroke();

    // Solid 3D front bevelled oak apron along the lower edge of the board
    const lipGrad = ctx.createLinearGradient(0, outer[3].y, 0, outer[3].y + lipDepth);
    lipGrad.addColorStop(0, "#9b5d28");
    lipGrad.addColorStop(0.35, "#7e481b");
    lipGrad.addColorStop(1, "#593010");
    ctx.beginPath();
    ctx.moveTo(outer[3].x, outer[3].y);
    ctx.lineTo(outer[2].x, outer[2].y);
    ctx.lineTo(outer[2].x - 2, outer[2].y + lipDepth);
    ctx.lineTo(outer[3].x + 2, outer[3].y + lipDepth);
    ctx.closePath();
    ctx.fillStyle = lipGrad;
    ctx.fill();
    ctx.lineWidth = 3.6;
    ctx.strokeStyle = "#381f10";
    ctx.stroke();

    // Crisp warm chamfer highlight along the front oak ridge
    ctx.beginPath();
    ctx.moveTo(outer[3].x + 3, outer[3].y + 1.5);
    ctx.lineTo(outer[2].x - 3, outer[2].y + 1.5);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "rgba(255, 226, 178, 0.42)";
    ctx.stroke();

    const innerTL = proj.projectNormalized(0, 0);
    const innerTR = proj.projectNormalized(1, 0);
    const innerBR = proj.projectNormalized(1, 1);
    const innerBL = proj.projectNormalized(0, 1);
    ctx.strokeStyle = "rgba(72, 38, 14, 0.65)";
    ctx.lineWidth = 2.4;
    for (const [o, inn] of [
      [outer[0], innerTL],
      [outer[1], innerTR],
      [outer[2], innerBR],
      [outer[3], innerBL],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(o.x, o.y);
      ctx.lineTo(inn.x, inn.y);
      ctx.stroke();
    }

    for (let r = 0; r < proj.rows; r++) {
      for (let c = 0; c < proj.cols; c++) {
        const quad = proj.tileQuad(r, c);
        const isSage = (r + c) % 2 === 1;
        fillQuad(ctx, quad);
        ctx.fillStyle = isSage ? "#9fb79c" : "#f7f0e1";
        ctx.fill();
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = "rgba(116, 106, 88, 0.36)";
        ctx.stroke();
      }
    }

    ctx.fillStyle = "rgba(56, 31, 16, 0.15)";
    ctx.beginPath();
    ctx.moveTo(innerTL.x, innerTL.y);
    ctx.lineTo(innerTR.x, innerTR.y);
    ctx.lineTo(innerTR.x, innerTR.y + 6);
    ctx.lineTo(innerTL.x + 5, innerTL.y + 6);
    ctx.lineTo(innerBL.x + 5, innerBL.y);
    ctx.lineTo(innerBL.x, innerBL.y);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(innerTL.x, innerTL.y);
    ctx.lineTo(innerTR.x, innerTR.y);
    ctx.lineTo(innerBR.x, innerBR.y);
    ctx.lineTo(innerBL.x, innerBL.y);
    ctx.closePath();
    ctx.lineWidth = 3.4;
    ctx.strokeStyle = "#462610";
    ctx.stroke();

    ctx.restore();
  }

  /** Renders floor-level Butter Slick puddles & Snap Mousetraps directly on the tiles. */
  private drawFlatFloorHazards(
    ctx: CanvasRenderingContext2D,
    proj: TabletopProjection,
  ): void {
    if (!this.bitmaps) return;
    const tileUnit = proj.unitTileSize();

    for (const item of this.boardItems.values()) {
      if (item.kind === "blocked") continue;
      const pt = proj.tileCenter(item.coord);
      const scale = proj.depthScale(item.coord.row);
      const bmp =
        item.kind === "butter" ? this.bitmaps.butterSlick : this.bitmaps.mouseTrap;
      const sz = tileUnit * 0.90 * scale;
      const yPos = pt.y + item.dropOffsetY;

      ctx.save();
      ctx.globalAlpha = item.alpha;
      ctx.drawImage(bmp, pt.x - sz * 0.5, yPos - sz * 0.65, sz, sz);

      if (item.ttl > 0) {
        const bx = pt.x + sz * 0.30;
        const by = yPos - sz * 0.36;
        ctx.fillStyle = "#381f10";
        ctx.beginPath();
        ctx.arc(bx, by, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#f7efe0";
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.fillStyle = "#f9edd4";
        ctx.font = "700 11px 'JetBrains Mono', monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(item.ttl), bx, by + 0.5);
      }
      ctx.restore();
    }
  }

  private drawInteractiveHighlightsAndPath(
    ctx: CanvasRenderingContext2D,
    proj: TabletopProjection,
    snap: StageSceneSnapshot,
    timeSec: number,
  ): void {
    const {
      round,
      ruleset,
      activeRole,
      toolMode,
      queuedSteps,
      queuedAbility,
      legalTargets,
      interactive,
    } = snap;
    const tileUnit = proj.unitTileSize();
    const actorOrigin = activeRole === "cat" ? round.cat_pos : round.mouse_pos;
    const espressoExtra =
      activeRole === "cat" && queuedAbility?.kind === "espresso_dash"
        ? ruleset.espresso_bonus_steps
        : 0;
    const budget =
      activeRole === "cat"
        ? round.cat_speed + espressoExtra
        : 1 + round.mouse_bonus_moves;
    const allowDiag = activeRole === "mouse" && ruleset.mouse_diagonal_movement;

    let cursor = { ...actorOrigin };
    for (const s of queuedSteps) {
      if (s === "stay") break;
      const [dr, dc] = stepDelta(s);
      cursor = { row: cursor.row + dr, col: cursor.col + dc };
    }

    const remainingBudget = queuedSteps.includes("stay")
      ? 0
      : Math.max(0, budget - queuedSteps.length);

    const selfPlacedWall =
      queuedAbility?.kind === "place_wall" ? queuedAbility.target : null;
    const reachableFromCursor = computeReachablePaths(
      round.board,
      cursor,
      remainingBudget,
      allowDiag,
      selfPlacedWall,
    );
    const reachableFromOrigin = computeReachablePaths(
      round.board,
      actorOrigin,
      budget,
      allowDiag,
      selfPlacedWall,
    );

    if (interactive && legalTargets) {
      if (toolMode === "move") {
        const shown = new Set<string>();
        for (const [k, path] of reachableFromCursor.pathsByTile.entries()) {
          const [r, c] = k.split(":").map(Number);
          shown.add(k);
          fillQuad(ctx, proj.tileQuad(r, c));
          ctx.fillStyle =
            path.length === 1
              ? "rgba(63, 146, 88, 0.34)"
              : "rgba(63, 146, 88, 0.17)";
          ctx.fill();
          ctx.lineWidth = path.length === 1 ? 2.6 : 1.8;
          ctx.strokeStyle =
            path.length === 1
              ? "rgba(37, 102, 58, 0.82)"
              : "rgba(47, 118, 69, 0.50)";
          ctx.stroke();
        }
        for (const [k] of reachableFromOrigin.pathsByTile.entries()) {
          if (shown.has(k)) continue;
          const [r, c] = k.split(":").map(Number);
          fillQuad(ctx, proj.tileQuad(r, c));
          ctx.fillStyle = "rgba(63, 146, 88, 0.11)";
          ctx.fill();
        }
      } else if (
        toolMode === "cheese_crate" ||
        toolMode === "butter_slick" ||
        toolMode === "mouse_trap"
      ) {
        for (const coord of legalTargets.placeable_tiles) {
          fillQuad(ctx, proj.tileQuad(coord.row, coord.col));
          ctx.fillStyle =
            toolMode === "butter_slick"
              ? "rgba(244, 198, 52, 0.32)"
              : "rgba(217, 143, 50, 0.30)";
          ctx.fill();
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = "rgba(150, 86, 16, 0.85)";
          ctx.stroke();
        }
      } else if (toolMode === "shoe_snipe") {
        for (const coord of legalTargets.snipe_tiles) {
          fillQuad(ctx, proj.tileQuad(coord.row, coord.col));
          ctx.fillStyle = "rgba(211, 65, 51, 0.25)";
          ctx.fill();
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = "rgba(168, 40, 28, 0.85)";
          ctx.stroke();
        }
      } else if (toolMode === "rolling_pin") {
        // Highlight all 4 cardinal bowling lanes from Cat's projected end tile!
        for (const dir of legalTargets.rolling_pin_dirs) {
          const [dr, dc] = stepDelta(dir);
          let r = cursor.row + dr;
          let c = cursor.col + dc;
          while (r >= 0 && r < round.board.height && c >= 0 && c < round.board.width) {
            fillQuad(ctx, proj.tileQuad(r, c));
            ctx.fillStyle = "rgba(207, 62, 50, 0.22)";
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = "rgba(168, 40, 28, 0.72)";
            ctx.stroke();
            const cell = round.board.cells[r * round.board.width + c];
            if (cell && cell.kind === "blocked") break;
            r += dr;
            c += dc;
          }
        }
      }
    }

    let previewStepsToDraw = queuedSteps;
    let isGhostPreview = false;

    if (interactive && this.hoveredCoord) {
      fillQuad(ctx, proj.tileQuad(this.hoveredCoord.row, this.hoveredCoord.col));
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = "#381f10";
      ctx.stroke();

      if (toolMode === "move") {
        const hk = coordKey(this.hoveredCoord);
        const appendPath = reachableFromCursor.pathsByTile.get(hk);
        if (appendPath) {
          previewStepsToDraw = [...queuedSteps, ...appendPath];
          isGhostPreview = true;
        } else {
          const reroutePath = reachableFromOrigin.pathsByTile.get(hk);
          if (reroutePath) {
            previewStepsToDraw = reroutePath;
            isGhostPreview = true;
          }
        }
      }
    }

    let stepCursor = { ...actorOrigin };
    const printBmp =
      activeRole === "cat" ? this.bitmaps?.catPaw : this.bitmaps?.mousePrint;

    previewStepsToDraw.forEach((step, idx) => {
      const isGhostStep = isGhostPreview && idx >= queuedSteps.length;
      if (step === "stay") {
        const pt = proj.tileCenter(stepCursor);
        ctx.save();
        ctx.strokeStyle = "#d9941e";
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.ellipse(
          pt.x,
          pt.y + 4,
          tileUnit * 0.34,
          tileUnit * 0.16,
          0,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
        ctx.restore();
        return;
      }

      const [dr, dc] = stepDelta(step);
      const next = { row: stepCursor.row + dr, col: stepCursor.col + dc };
      const pt = proj.tileCenter(next);
      const sz = tileUnit * 0.38 * proj.depthScale(next.row);

      ctx.save();
      ctx.globalAlpha = isGhostStep ? 0.45 : 0.92;
      ctx.translate(pt.x, pt.y + 2);
      ctx.rotate(stepAngleRad(step));
      if (printBmp) {
        ctx.drawImage(printBmp, -sz * 0.5, -sz * 0.5, sz, sz);
      } else {
        ctx.fillStyle = "#6e4726";
        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.28, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      stepCursor = next;
    });

    // Queued Ability Preview Overlays
    if (queuedAbility && this.bitmaps) {
      if (
        queuedAbility.kind === "place_wall" ||
        queuedAbility.kind === "butter_slick" ||
        queuedAbility.kind === "place_trap"
      ) {
        const pt = proj.tileCenter(queuedAbility.target);
        const sz = tileUnit * 0.88 * proj.depthScale(queuedAbility.target.row);
        const bmp =
          queuedAbility.kind === "place_wall"
            ? this.bitmaps.cheeseCrate
            : queuedAbility.kind === "butter_slick"
              ? this.bitmaps.butterSlick
              : this.bitmaps.mouseTrap;
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.drawImage(bmp, pt.x - sz * 0.5, pt.y - sz * 0.76, sz, sz);
        ctx.restore();
      } else if (queuedAbility.kind === "shoe_snipe") {
        const fromPt = proj.tileCenter(cursor);
        const toPt = proj.tileCenter(queuedAbility.target);
        const targetScale = proj.depthScale(queuedAbility.target.row);
        const pulse = 1 + Math.sin(timeSec * 5) * 0.05;

        const rx = tileUnit * 0.30 * targetScale * pulse;
        const ry = rx * 0.54;
        ctx.save();
        ctx.strokeStyle = "#c94436";
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.ellipse(toPt.x, toPt.y + 2, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#c94436";
        ctx.beginPath();
        ctx.ellipse(toPt.x, toPt.y + 2, rx * 0.42, ry * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();

        const dots = 18;
        const peak = Math.max(76, tileUnit * 1.25);
        ctx.fillStyle = "#4d2a12";
        for (let i = 1; i < dots; i++) {
          const t = i / dots;
          const x = fromPt.x + (toPt.x - fromPt.x) * t;
          const y = fromPt.y - 18 + (toPt.y - fromPt.y) * t - 4 * peak * t * (1 - t);
          ctx.beginPath();
          ctx.arc(x, y, 3.3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else if (queuedAbility.kind === "rolling_pin") {
        const fromPt = proj.tileCenter(cursor);
        const [dr, dc] = stepDelta(queuedAbility.direction);
        let endR = cursor.row;
        let endC = cursor.col;
        while (
          endR + dr >= 0 &&
          endR + dr < round.board.height &&
          endC + dc >= 0 &&
          endC + dc < round.board.width
        ) {
          endR += dr;
          endC += dc;
          const cell = round.board.cells[endR * round.board.width + endC];
          if (cell && cell.kind === "blocked") break;
        }
        const toPt = proj.tileCenter({ row: endR, col: endC });
        ctx.save();
        ctx.strokeStyle = "#cf3e32";
        ctx.lineWidth = 5;
        ctx.setLineDash([9, 7]);
        ctx.beginPath();
        ctx.moveTo(fromPt.x, fromPt.y);
        ctx.lineTo(toPt.x, toPt.y);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  private drawSortedCratesAndActors(
    ctx: CanvasRenderingContext2D,
    proj: TabletopProjection,
    snap: StageSceneSnapshot,
    timeSec: number,
  ): void {
    const tileUnit = proj.unitTileSize();
    const drawables: Array<{ sortY: number; draw: () => void }> = [];

    for (const item of this.boardItems.values()) {
      if (item.kind !== "blocked") continue;
      const pt = proj.tileCenter(item.coord);
      const scale = proj.depthScale(item.coord.row);
      drawables.push({
        sortY: pt.y,
        draw: () => {
          if (!this.bitmaps) return;
          ctx.save();
          ctx.globalAlpha = item.alpha;
          ctx.fillStyle = "rgba(42, 22, 8, 0.30)";
          ctx.beginPath();
          ctx.ellipse(
            pt.x,
            pt.y + 5,
            tileUnit * 0.38 * scale,
            tileUnit * 0.15 * scale,
            0,
            0,
            Math.PI * 2,
          );
          ctx.fill();

          const sz = tileUnit * 0.96 * scale;
          const yPos = pt.y + 4 + item.dropOffsetY;
          ctx.drawImage(this.bitmaps.cheeseCrate, pt.x - sz * 0.5, yPos - sz * 0.88, sz, sz);

          if (item.ttl > 0) {
            const bx = pt.x + sz * 0.31;
            const by = yPos - sz * 0.68;
            ctx.fillStyle = "#381f10";
            ctx.beginPath();
            ctx.arc(bx, by, 11, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = "#f7efe0";
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.fillStyle = "#f9edd4";
            ctx.font = "700 12px 'JetBrains Mono', monospace";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(String(item.ttl), bx, by + 0.5);
          }
          ctx.restore();
        },
      });
    }

    const idleBob = this.isPlayingReplay ? 0 : Math.sin(timeSec * 3.0) * 2.2;

    drawables.push({
      sortY: this.catPose.y,
      draw: () => {
        this.drawCharacter(
          ctx,
          this.catPose,
          this.bitmaps?.cat ?? null,
          snap.catOutfit,
          tileUnit,
          false,
          idleBob,
          0,
          timeSec,
        );
      },
    });

    drawables.push({
      sortY: this.mousePose.y,
      draw: () => {
        this.drawCharacter(
          ctx,
          this.mousePose,
          this.bitmaps?.mouse ?? null,
          snap.mouseOutfit,
          tileUnit,
          true,
          -idleBob * 0.85,
          this.mouseBonusAura,
          timeSec,
        );
      },
    });

    drawables.sort((a, b) => a.sortY - b.sortY);
    for (const item of drawables) {
      item.draw();
    }
  }

  private drawCharacter(
    ctx: CanvasRenderingContext2D,
    pose: ActorPose,
    bitmap: HTMLCanvasElement | null,
    outfit: OutfitStyleId,
    tileUnit: number,
    isMouse: boolean,
    idleBobY: number,
    bonusAura: number,
    timeSec: number,
  ): void {
    ctx.save();
    const gridMax = this.projection
      ? Math.max(this.projection.cols, this.projection.rows)
      : 7;
    const densityBoost = 1 + Math.max(0, gridMax - 6) * 0.10;
    const shadowScale = Math.max(0.55, 1 - pose.liftY / 110);
    ctx.fillStyle = "rgba(42, 24, 10, 0.30)";
    ctx.beginPath();
    ctx.ellipse(
      pose.x,
      pose.y + 6,
      tileUnit * (isMouse ? 0.34 : 0.40) * densityBoost * pose.scale * shadowScale,
      tileUnit * 0.16 * densityBoost * pose.scale * shadowScale,
      0,
      0,
      Math.PI * 2,
    );
    ctx.fill();

    if (isMouse && bonusAura > 0) {
      const rx = tileUnit * 0.45 * densityBoost * pose.scale;
      const ry = rx * 0.45;
      ctx.strokeStyle = "#f2b632";
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.ellipse(pose.x, pose.y + 5, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();

      const starCount = Math.min(8, 2 + bonusAura * 2);
      for (let i = 0; i < starCount; i++) {
        const a = timeSec * 2.6 + (Math.PI * 2 * i) / starCount;
        const sx = pose.x + Math.cos(a) * rx;
        const sy = pose.y + 5 + Math.sin(a) * ry;
        ctx.fillStyle = "#fff4b8";
        ctx.beginPath();
        ctx.arc(sx, sy, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.translate(pose.x, pose.y - pose.liftY + idleBobY);
    ctx.rotate(pose.rotation);
    ctx.scale(pose.scale * pose.stretchX, pose.scale * pose.stretchY);

    const spriteSize = tileUnit * (isMouse ? 1.16 : 1.36) * densityBoost;
    if (bitmap) {
      ctx.drawImage(
        bitmap,
        -spriteSize * 0.5,
        -spriteSize * 0.86,
        spriteSize,
        spriteSize,
      );
      if (outfit !== 0 && this.bitmaps) {
        const hat = this.bitmaps.outfits[outfit];
        const hatW = spriteSize * (isMouse ? 0.56 : 0.62);
        const hatH = hatW * 0.75;
        const hx = isMouse ? -spriteSize * 0.02 : spriteSize * 0.02;
        const hy = -spriteSize * (isMouse ? 0.52 : 0.63);
        ctx.drawImage(hat, hx - hatW * 0.5, hy - hatH * 0.85, hatW, hatH);
      }
    } else {
      ctx.fillStyle = isMouse ? "#9e8a74" : "#d9823b";
      ctx.strokeStyle = "#381f10";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, -spriteSize * 0.35, spriteSize * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawProjectilesParticlesAndBanners(
    ctx: CanvasRenderingContext2D,
    proj: TabletopProjection,
  ): void {
    const tileUnit = proj.unitTileSize();

    for (const p of this.projectiles) {
      ctx.save();
      ctx.globalAlpha = p.alpha * 0.35;
      ctx.fillStyle = "#2b190b";
      ctx.beginPath();
      ctx.ellipse(
        p.groundX,
        p.groundY + 6,
        tileUnit * 0.28 * p.shadowScale,
        tileUnit * 0.13 * p.shadowScale,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.restore();

      if (this.bitmaps) {
        const bmp =
          p.kind === "rolling_pin"
            ? this.bitmaps.rollingPin
            : this.bitmaps.blueSlipper;
        const sz = tileUnit * 0.86;
        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.translate(p.groundX, p.groundY - p.liftY);
        ctx.rotate(p.rotation);
        ctx.drawImage(bmp, -sz * 0.5, -sz * 0.5, sz, sz);
        ctx.restore();
      }
    }

    for (const d of this.particles) {
      ctx.save();
      ctx.globalAlpha = d.alpha;
      ctx.fillStyle = d.color;
      ctx.strokeStyle = "rgba(74, 44, 22, 0.6)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    for (const b of this.banners) {
      ctx.save();
      ctx.globalAlpha = b.alpha;
      ctx.translate(b.x, b.y);
      ctx.scale(b.scale, b.scale);
      ctx.font = "800 25px 'Fredoka', 'Nunito', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.lineWidth = 6;
      ctx.strokeStyle = "#fffaf0";
      ctx.strokeText(b.text, 0, 0);
      ctx.fillStyle = b.color;
      ctx.fillText(b.text, 0, 0);
      ctx.restore();
    }
  }

  /** Renders the animated Kitchen Spin Roulette plaque when the Cat earns a random power! */
  private drawSpinRouletteBanner(ctx: CanvasRenderingContext2D, cw: number): void {
    if (!this.spinOverlay.active) return;

    ctx.save();
    ctx.translate(cw * 0.5, 42);
    ctx.scale(this.spinOverlay.scale, this.spinOverlay.scale);

    const w = 320;
    const h = 50;
    ctx.fillStyle = this.spinOverlay.settled ? "#ffe394" : "#fbf2de";
    ctx.strokeStyle = "#381f10";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-w * 0.5, -h * 0.5, w, h, 14);
    ctx.fill();
    ctx.stroke();

    ctx.font = "800 18px 'Fredoka', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = this.spinOverlay.settled ? "#b92d20" : "#5c3413";
    ctx.fillText(this.spinOverlay.label, 0, 1);
    ctx.restore();
  }
}
