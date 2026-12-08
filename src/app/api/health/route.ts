import { NextResponse } from "next/server";
import { checkOllamaStatus } from "@/lib/ollama";
import {
  fetchOpenRouterFreeVisionModels,
  getOpenRouterConfig,
} from "@/lib/openrouter";

export const dynamic = "force-dynamic";

export async function GET() {
  const [ollama, openrouterModels] = await Promise.all([
    checkOllamaStatus(),
    fetchOpenRouterFreeVisionModels(),
  ]);
  const openrouterConfig = getOpenRouterConfig();

  return NextResponse.json({
    // Backwards-compatible top-level Ollama fields
    ...ollama,
    ollama,
    openrouter: {
      envKeyConfigured: openrouterConfig.envKeyConfigured,
      configuredModel: openrouterConfig.configuredModel,
      freeVisionModels: openrouterModels,
    },
  });
}
