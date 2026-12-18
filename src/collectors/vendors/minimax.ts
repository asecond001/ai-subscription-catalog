import {
  extractPlansFromHtmlCards,
  runVendorHtmlCollector,
  type ExtractedPlanPrice,
  type PlanCardSpec,
  type VendorCollectionResult,
} from "../html-utils.js";
import type { TextFetcher } from "../http.js";

export const VENDOR_ID = "minimax";
export const PROVIDER_ID = "minimax_code";
// The page renders prices client-side only, so it normally yields `no_matches`.
export const SOURCE_URL = "https://www.minimax.io/m-plan";

// The former Coding/Token Plans are legacy and no longer listed.
const SPECS: readonly PlanCardSpec[] = [
  { template_id: "minimax_m_plan_go", headingAliases: ["Go", "M Plan Go"] },
  {
    template_id: "minimax_m_plan_explore",
    headingAliases: ["Explore", "M Plan Explore"],
  },
  { template_id: "minimax_m_plan_build", headingAliases: ["Build", "M Plan Build"] },
  { template_id: "minimax_m_plan_scale", headingAliases: ["Scale", "M Plan Scale"] },
];

export function parseHtml(html: string): ExtractedPlanPrice[] {
  // No server-rendered price layout has been seen yet, so any price found is reported for
  // review and never applied.
  return extractPlansFromHtmlCards(html, SPECS).map((plan) => ({
    ...plan,
    confidence: "medium" as const,
  }));
}

export async function collectLive(
  fetcher: TextFetcher
): Promise<VendorCollectionResult> {
  return runVendorHtmlCollector({
    vendor_id: VENDOR_ID,
    provider_id: PROVIDER_ID,
    url: SOURCE_URL,
    fetcher,
    parseHtml,
  });
}
