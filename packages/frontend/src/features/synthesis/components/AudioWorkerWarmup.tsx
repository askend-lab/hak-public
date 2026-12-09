// SPDX-License-Identifier: MIT
// Copyright (c) 2024-2026 Askend Lab

import { useEffect } from "react";
import { useAuth } from "@/features/auth/services";
import { startAudioWorkerWarmup } from "../utils/warmAudioWorker";

export function AudioWorkerWarmup(): null {
  const { isAuthenticated, refreshSession } = useAuth();

  useEffect(() => {
    if (!isAuthenticated) {return undefined;}
    return startAudioWorkerWarmup({ refreshSession });
  }, [isAuthenticated, refreshSession]);

  return null;
}
