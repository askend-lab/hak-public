// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 Askend Lab

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { AudioWorkerWarmup } from "./AudioWorkerWarmup";
import { useAuth } from "@/features/auth/services";
import { startAudioWorkerWarmup } from "../utils/warmAudioWorker";

vi.mock("@/features/auth/services", () => ({
  useAuth: vi.fn(),
}));

vi.mock("../utils/warmAudioWorker", () => ({
  startAudioWorkerWarmup: vi.fn(),
}));

describe("AudioWorkerWarmup", () => {
  const refreshSession = vi.fn(() => Promise.resolve());
  const stopMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(startAudioWorkerWarmup).mockReturnValue(stopMock);
  });

  it("does not start warmup when unauthenticated", () => {
    vi.mocked(useAuth).mockReturnValue({
      isAuthenticated: false,
      refreshSession,
    } as unknown as ReturnType<typeof useAuth>);

    render(<AudioWorkerWarmup />);
    expect(startAudioWorkerWarmup).not.toHaveBeenCalled();
  });

  it("starts warmup when authenticated and stops on unmount or logout", () => {
    vi.mocked(useAuth).mockReturnValue({
      isAuthenticated: true,
      refreshSession,
    } as unknown as ReturnType<typeof useAuth>);

    const { rerender, unmount } = render(<AudioWorkerWarmup />);
    expect(startAudioWorkerWarmup).toHaveBeenCalledTimes(1);
    expect(startAudioWorkerWarmup).toHaveBeenCalledWith({ refreshSession });

    vi.mocked(useAuth).mockReturnValue({
      isAuthenticated: false,
      refreshSession,
    } as unknown as ReturnType<typeof useAuth>);
    rerender(<AudioWorkerWarmup />);
    expect(stopMock).toHaveBeenCalledTimes(1);

    unmount();
  });
});
