import * as cheerio from "cheerio";
import {
  normalizeWhitespace,
  readExactMonthlyUsd,
  resolvePriceSightings,
  runVendorHtmlCollector,
  type ExtractedPlanPrice,
  type PriceSighting,
  type VendorCollectionResult,
} from "../html-utils.js";
import type { TextFetcher } from "../http.js";

export const VENDOR_ID = "moonshot";
export const PROVIDER_ID = "kimi_code";
// kimi.com/membership is an empty client-rendered shell. The international help center
// lists USD prices; its kimi.com counterpart lists the separate mainland CNY plans.
export const SOURCE_URL =
  "https://www.kimi.ai/help/membership/membership-pricing";

const PLANS: ReadonlyMap<string, string> = new Map([
  ["Plus", "kimi_code_plus"],
  ["Pro", "kimi_code_allegretto"],
  ["Max", "kimi_code_max"],
  ["Ultra", "kimi_code_ultra"],
]);

const COLUMNS = {
  plan: "Plan",
  monthly: "Monthly billing",
  annualTotal: "Annual total",
  annualMonthly: "Monthly equivalent with annual billing",
} as const;

export function parseHtml(html: string): ExtractedPlanPrice[] {
  const $ = cheerio.load(html);
  const sightings: PriceSighting[] = [];
  const annualByPlan = new Map<string, number>();

  for (const table of $("table").toArray()) {
    const [header, ...rows] = $(table)
      .find("tr")
      .toArray()
      .map((row) =>
        $(row)
          .children()
          .toArray()
          .map((cell) => normalizeWhitespace($(cell).text()))
      );
    if (!header || !Object.values(COLUMNS).every((c) => header.includes(c))) {
      continue;
    }
    const cellOf = (row: readonly string[], column: string): string =>
      row[header.indexOf(column)] ?? "";

    for (const row of rows) {
      const templateId = PLANS.get(cellOf(row, COLUMNS.plan));
      if (!templateId) {
        continue;
      }
      const monthly = readExactMonthlyUsd(cellOf(row, COLUMNS.monthly));
      const annualMonthly = readExactMonthlyUsd(cellOf(row, COLUMNS.annualMonthly));
      const annualTotal = /^\$(\d[\d,]*(?:\.\d{1,2})?)\/year$/.exec(
        cellOf(row, COLUMNS.annualTotal)
      )?.[1];
      // The amounts must add up (within rounding), otherwise the columns do not mean what
      // we expect.
      const isCoherent =
        monthly !== null &&
        annualMonthly !== null &&
        annualTotal !== undefined &&
        annualMonthly <= monthly &&
        Math.abs(
          annualMonthly * 12 - Number.parseFloat(annualTotal.replace(/,/g, ""))
        ) < 1;
      sightings.push({
        template_id: templateId,
        monthly_usd: isCoherent ? monthly : null,
        evidence: row.join(" | "),
      });
      if (isCoherent && !annualByPlan.has(templateId)) {
        annualByPlan.set(templateId, annualMonthly);
      }
    }
  }

  // The page lists the current plans, which have no weekly limit, while the catalog
  // entries carry legacy (Moderato to Vivace) names and weekly windows. Until the entries
  // are assigned to one generation, prices are reported for review and never applied.
  return resolvePriceSightings(sightings).map((plan) => ({
    ...plan,
    confidence: "medium" as const,
    annual_monthly_usd: annualByPlan.get(plan.template_id) ?? null,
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
