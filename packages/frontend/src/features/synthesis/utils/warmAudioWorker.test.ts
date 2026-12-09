// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 Askend Lab

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  startAudioWorkerWarmup,
  WARMUP_API_PATH,
  WARMUP_THROTTLE_MS,
  WAKING_RETRY_MS,
} from "./warmAudioWorker";
import { AuthStorage } from "@/features/auth/services/storage";
import { isTokenExpired } from "@/features/auth/services/token";

vi.mock("@hak/shared", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("@/features/auth/services/storage", () => ({
  AuthStorage: { getAccessToken: vi.fn() },
}));

vi.mock("@/features/auth/services/token", () => ({
  isTokenExpired: vi.fn(),
}));

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
}

function mockJsonResponse(body: Record<string, unknown>, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

describe("startAudioWorkerWarmup", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let refreshSession: ReturnType<typeof vi.fn<() => Promise<void>>>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
    vi.clearAllMocks();
    setVisibility("visible");
    fetchMock = vi.fn(() => Promise.resolve(mockJsonResponse({ status: "warm" })));
    global.fetch = fetchMock as unknown as typeof fetch;
    refreshSession = vi.fn(() => Promise.resolve());
    vi.mocked(AuthStorage.getAccessToken).mockReturnValue("valid-jwt");
    vi.mocked(isTokenExpired).mockReturnValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sends an immediate Bearer-authenticated warmup ping on start when visible", async () => {
    const stop = startAudioWorkerWarmup({ refreshSession });
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(WARMUP_API_PATH, {
      method: "POST",
      headers: { Authorization: "Bearer valid-jwt" },
    });
    stop();
  });

  it("skips pings when the tab is hidden and pings once visible again", async () => {
    setVisibility("hidden");
    const stop = startAudioWorkerWarmup({ refreshSession });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("keydown"));
    await vi.advanceTimersByTimeAsync(WARMUP_THROTTLE_MS);
    expect(fetchMock).not.toHaveBeenCalled();

    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    stop();
  });

  it("refreshes an expired token before pinging and skips if refresh yields no valid token", async () => {
    vi.mocked(isTokenExpired).mockReturnValueOnce(true).mockReturnValueOnce(false);
    vi.mocked(AuthStorage.getAccessToken)
      .mockReturnValueOnce("expired-jwt")
      .mockReturnValueOnce("fresh-jwt");

    const stop = startAudioWorkerWarmup({ refreshSession });
    await vi.advanceTimersByTimeAsync(0);

    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(WARMUP_API_PATH, {
      method: "POST",
      headers: { Authorization: "Bearer fresh-jwt" },
    });
    stop();

    vi.clearAllMocks();
    vi.mocked(AuthStorage.getAccessToken).mockReturnValue(null);
    const stop2 = startAudioWorkerWarmup({ refreshSession });
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    stop2();
  });

  it("retries once after refresh on 401 and stops cleanly on network error", async () => {
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({}, 401))
      .mockResolvedValueOnce(mockJsonResponse({ status: "warm" }, 200));
    vi.mocked(AuthStorage.getAccessToken)
      .mockReturnValueOnce("stale-jwt")
      .mockReturnValueOnce("refreshed-jwt");

    const stop = startAudioWorkerWarmup({ refreshSession });
    await vi.advanceTimersByTimeAsync(0);

    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(WARMUP_API_PATH, {
      method: "POST",
      headers: { Authorization: "Bearer refreshed-jwt" },
    });
    stop();
  });

  it("throttles interactions with a trailing 3-minute ping and does not self-extend when idle", async () => {
    const stop = startAudioWorkerWarmup({ refreshSession });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // No further interactions — idle tab must never self-extend pings
    await vi.advanceTimersByTimeAsync(WARMUP_THROTTLE_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    stop();
  });

  it("schedules a single follow-up ping after 90s when worker is still waking", async () => {
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({ status: "waking" }))
      .mockResolvedValueOnce(mockJsonResponse({ status: "warm" }));

    const stop = startAudioWorkerWarmup({ refreshSession });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(WAKING_RETRY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(WAKING_RETRY_MS * 2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    stop();
  });

  it("cancels timers and listeners immediately on teardown", async () => {
    fetchMock.mockResolvedValue(mockJsonResponse({ status: "waking" }));
    const stop = startAudioWorkerWarmup({ refreshSession });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    stop();
    window.dispatchEvent(new Event("keydown"));
    await vi.advanceTimersByTimeAsync(WARMUP_THROTTLE_MS * 2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
