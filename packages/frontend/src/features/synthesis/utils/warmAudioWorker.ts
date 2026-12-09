// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 Askend Lab

import { logger } from "@hak/shared";
import { AuthStorage } from "@/features/auth/services/storage";
import { isTokenExpired } from "@/features/auth/services/token";

export const WARMUP_API_PATH = "/api/warmup";
export const WARMUP_THROTTLE_MS = 180_000;
export const WAKING_RETRY_MS = 90_000;

const ACTIVITY_EVENTS = ["pointerdown", "keydown", "touchstart", "mousemove"] as const;

type WarmupOutcome = "warm" | "waking" | "skipped" | "failed";

interface WarmupOptions {
  refreshSession: () => Promise<void>;
  now?: () => number;
}

function isTabVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function getFreshStoredToken(): string | null {
  const token = AuthStorage.getAccessToken();
  return token && !isTokenExpired(token) ? token : null;
}

async function resolveValidToken(refreshSession: () => Promise<void>): Promise<string | null> {
  const current = getFreshStoredToken();
  if (current) {return current;}
  try {
    await refreshSession();
  } catch (err) {
    logger.warn("[Audio] Session refresh before warmup failed:", err);
    return null;
  }
  return getFreshStoredToken();
}

function postWarmup(token: string): Promise<Response> {
  return fetch(WARMUP_API_PATH, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
}

async function parseWarmupStatus(response: Response): Promise<WarmupOutcome> {
  if (!response.ok) {return "failed";}
  try {
    const data = await response.json() as { status?: string };
    return data?.status === "waking" ? "waking" : "warm";
  } catch {
    return "warm";
  }
}

async function fetchWithAuthRetry(token: string, refreshSession: () => Promise<void>): Promise<Response | null> {
  const first = await postWarmup(token);
  if (first.status !== 401) {return first;}
  await refreshSession();
  const refreshed = getFreshStoredToken();
  return refreshed ? postWarmup(refreshed) : null;
}

async function sendWarmupPing(refreshSession: () => Promise<void>): Promise<WarmupOutcome> {
  const token = await resolveValidToken(refreshSession);
  if (!token) {return "skipped";}
  try {
    const response = await fetchWithAuthRetry(token, refreshSession);
    return response ? parseWarmupStatus(response) : "skipped";
  } catch (err) {
    logger.warn("[Audio] Warmup ping failed:", err);
    return "failed";
  }
}

class WarmupController {
  private lastPingAt = 0;
  private lastInteractionAt = 0;
  private trailingTimer: ReturnType<typeof setTimeout> | null = null;
  private wakingTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private stopped = false;

  constructor(
    private readonly refreshSession: () => Promise<void>,
    private readonly now: () => number,
  ) {}

  private readonly onActivity = (): void => {
    if (this.stopped || !isTabVisible()) {return;}
    this.lastInteractionAt = this.now();
    if (this.lastInteractionAt - this.lastPingAt >= WARMUP_THROTTLE_MS) {this.trigger();}
    else {this.scheduleTrailing();}
  };

  private readonly onVisibility = (): void => {
    if (!this.stopped && isTabVisible() && this.now() - this.lastPingAt >= WARMUP_THROTTLE_MS) {this.trigger();}
  };

  start(): () => void {
    ACTIVITY_EVENTS.forEach((event) => window.addEventListener(event, this.onActivity, { passive: true }));
    document.addEventListener("visibilitychange", this.onVisibility);
    this.trigger();
    return () => this.stop();
  }

  private stop(): void {
    this.stopped = true;
    if (this.trailingTimer !== null) {clearTimeout(this.trailingTimer); this.trailingTimer = null;}
    if (this.wakingTimer !== null) {clearTimeout(this.wakingTimer); this.wakingTimer = null;}
    ACTIVITY_EVENTS.forEach((event) => window.removeEventListener(event, this.onActivity));
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  private trigger(): void {
    if (this.stopped || this.inFlight || !isTabVisible()) {return;}
    void this.runPing();
  }

  private async runPing(): Promise<void> {
    this.inFlight = true;
    this.lastPingAt = this.now();
    const outcome = await sendWarmupPing(this.refreshSession);
    this.inFlight = false;
    if (this.stopped || outcome !== "waking" || this.wakingTimer !== null) {return;}
    this.wakingTimer = setTimeout(() => {
      this.wakingTimer = null;
      if (!this.stopped && isTabVisible()) {this.trigger();}
    }, WAKING_RETRY_MS);
  }

  private scheduleTrailing(): void {
    if (this.stopped || this.trailingTimer !== null) {return;}
    const delay = Math.max(0, this.lastPingAt + WARMUP_THROTTLE_MS - this.now());
    this.trailingTimer = setTimeout(() => {
      this.trailingTimer = null;
      if (!this.stopped && isTabVisible() && this.lastInteractionAt > this.lastPingAt) {this.trigger();}
    }, delay);
  }
}

export function startAudioWorkerWarmup({ refreshSession, now = Date.now }: WarmupOptions): () => void {
  if (typeof window === "undefined") {return () => {};}
  return new WarmupController(refreshSession, now).start();
}
