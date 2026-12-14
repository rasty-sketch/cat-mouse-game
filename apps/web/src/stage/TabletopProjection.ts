import type { Coord } from "../engine/types";

export interface Point2D {
  x: number;
  y: number;
}

export type QuadPoints = [Point2D, Point2D, Point2D, Point2D];

/**
 * Perspective 2.5D tabletop homography sized dynamically to fit ANY container width/height
 * (from a compact 580px split window up to 4K fullscreen) and ANY board dimensions (`6x6`..`9x9`).
 */
export class TabletopProjection {
  public readonly cols: number;
  public readonly rows: number;
  public readonly centerX: number;
  public readonly topY: number;
  public readonly bottomY: number;
  public readonly topWidth: number;
  public readonly bottomWidth: number;
  private readonly perspectiveK = 0.20;

  constructor(
    arenaWidth: number,
    arenaHeight: number,
    cols: number,
    rows: number,
  ) {
    this.cols = Math.max(1, cols);
    this.rows = Math.max(1, rows);
    this.centerX = arenaWidth * 0.5;

    // Explicit margins so top row hats AND bottom 3D oak lip + shadow NEVER clip,
    // while giving narrow mobile phones a larger, easier-to-tap board!
    const isNarrow = arenaWidth < 600;
    const topMargin = isNarrow ? 50 : 54;
    const bottomMargin = isNarrow ? 26 : 52;
    const sideMargin = isNarrow ? Math.max(24, Math.round(arenaWidth * 0.08)) : 92;

    const availW = Math.max(200, arenaWidth - sideMargin);
    const availH = Math.max(150, arenaHeight - topMargin - bottomMargin);
    const aspect = this.cols / this.rows;
    const targetRatio = 1.20 * Math.min(1.22, Math.max(0.85, aspect));

    let boardH = availH;
    let bottomW = boardH * targetRatio;
    if (bottomW > availW) {
      bottomW = availW;
      boardH = bottomW / targetRatio;
    }

    this.bottomWidth = bottomW;
    this.topWidth = bottomW * 0.83;
    this.topY = topMargin + (availH - boardH) * 0.46;
    this.bottomY = this.topY + boardH;
  }

  private warpV(v: number): number {
    const k = this.perspectiveK;
    return ((1 + k) * v) / (1 + k * v);
  }

  private unwarpT(t: number): number {
    const k = this.perspectiveK;
    const denom = 1 + k - k * t;
    return denom <= 1e-5 ? 0 : t / denom;
  }

  public projectNormalized(u: number, v: number): Point2D {
    const t = this.warpV(v);
    const y = this.topY + (this.bottomY - this.topY) * t;
    const rowWidth = this.topWidth + (this.bottomWidth - this.topWidth) * t;
    const leftX = this.centerX - rowWidth * 0.5;
    return {
      x: leftX + rowWidth * u,
      y,
    };
  }

  public tileQuad(row: number, col: number): QuadPoints {
    const u0 = col / this.cols;
    const u1 = (col + 1) / this.cols;
    const v0 = row / this.rows;
    const v1 = (row + 1) / this.rows;
    return [
      this.projectNormalized(u0, v0),
      this.projectNormalized(u1, v0),
      this.projectNormalized(u1, v1),
      this.projectNormalized(u0, v1),
    ];
  }

  public tileCenter(coord: Coord): Point2D {
    return this.projectNormalized(
      (coord.col + 0.5) / this.cols,
      (coord.row + 0.58) / this.rows,
    );
  }

  public depthScale(row: number): number {
    const t = this.warpV((row + 0.5) / this.rows);
    return 0.88 + 0.20 * t;
  }

  public unitTileSize(): number {
    return ((this.topWidth + this.bottomWidth) * 0.5) / this.cols;
  }

  public frameOuterQuad(framePadPx: number): QuadPoints {
    const tl = this.projectNormalized(0, 0);
    const tr = this.projectNormalized(1, 0);
    const br = this.projectNormalized(1, 1);
    const bl = this.projectNormalized(0, 1);
    return [
      { x: tl.x - framePadPx * 0.86, y: tl.y - framePadPx * 0.74 },
      { x: tr.x + framePadPx * 0.86, y: tr.y - framePadPx * 0.74 },
      { x: br.x + framePadPx * 1.02, y: br.y + framePadPx * 0.78 },
      { x: bl.x - framePadPx * 1.02, y: bl.y + framePadPx * 0.78 },
    ];
  }

  public screenToGrid(x: number, y: number): Coord | null {
    if (y < this.topY || y > this.bottomY) return null;
    const t = (y - this.topY) / (this.bottomY - this.topY);
    const rowWidth = this.topWidth + (this.bottomWidth - this.topWidth) * t;
    const leftX = this.centerX - rowWidth * 0.5;
    const u = (x - leftX) / rowWidth;
    if (u < 0 || u >= 1) return null;
    const v = this.unwarpT(t);
    if (v < 0 || v >= 1) return null;

    const col = Math.floor(u * this.cols);
    const row = Math.floor(v * this.rows);
    if (row < 0 || row >= this.rows || col < 0 || col >= this.cols) return null;
    return { row, col };
  }
}
