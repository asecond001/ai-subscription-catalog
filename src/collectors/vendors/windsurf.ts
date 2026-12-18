import * as cheerio from "cheerio";
import {
  mentionsOfferTerms,
  normalizeWhitespace,
  readExactMonthlyUsd,
  resolvePriceSightings,
  runVendorHtmlCollector,
  type ExtractedPlanPrice,
  type PriceSighting,
  type VendorCollectionResult,
} from "../html-utils.js";
import type { TextFetcher } from "../http.js";

export const VENDOR_ID = "windsurf";
export const PROVIDER_ID = "windsurf";
// windsurf.com/pricing redirects here since the Devin rebrand.
export const SOURCE_URL = "https://devin.ai/pricing";

// Note: Devin Teams is a flat fee for up to 100 members, not the per-seat plan that
// windsurf_teams describes, so windsurf_teams stays curated.
// The description sits right below the price, so unknown wording there may qualify it
// ("introductory price") and stops the price from being applied until it is reviewed.
const PLANS = [
  {
    key: "free",
    name: "Free",
    template_id: "windsurf_free",
    description: "Light quota to code with agents",
  },
  {
    key: "pro",
    name: "Pro",
    template_id: "windsurf_pro",
    description: "Full model availability and cloud agents",
  },
  {
    key: "max",
    name: "Max",
    template_id: "windsurf_max",
    description: "Significantly higher quotas",
  },
] as const;

const withoutSpaces = (text: string): string => text.replace(/\s+/g, "");

/** Each plan is priced twice: in its card and in the comparison header. Both must agree. */
export function parseHtml(html: string): ExtractedPlanPrice[] {
  const $ = cheerio.load(html);
  const sightings: PriceSighting[] = [];

  for (const plan of PLANS) {
    const add = (price: string | null, evidence: string): void => {
      const text = normalizeWhitespace(price ?? "");
      sightings.push({
        template_id: plan.template_id,
        monthly_usd:
          plan.key === "free" && text === "$0" ? 0 : readExactMonthlyUsd(text),
        evidence: normalizeWhitespace(evidence),
      });
    };

    const compareLinks = $(`[data-analytics-cta="pricing-compare-${plan.key}"]`);
    const headerLinks = $(`[data-analytics-cta="pricing-header-${plan.key}"]`);
    if (compareLinks.length === 0 || headerLinks.length === 0) {
      add(null, `${plan.name}: price location missing`);
    }

    for (const link of compareLinks.toArray()) {
      const box = $(link).parent();
      const [name, price] = box
        .children()
        .toArray()
        .map((el) => normalizeWhitespace($(el).text()));
      const isPlain =
        name === plan.name &&
        !mentionsOfferTerms(box) &&
        withoutSpaces(box.text()) ===
          withoutSpaces(`${name}${price ?? ""}${$(link).text()}`);
      add(isPlain ? (price ?? null) : null, `${name ?? ""} ${price ?? ""}`);
    }

    for (const link of headerLinks.toArray()) {
      const card = $(link).parent();
      const [nameEl, pricingEl, ctaEl, featuresEl] = card.children().toArray();
      const price = normalizeWhitespace($(pricingEl).children().first().text());
      // Everything from the plan name to the button must be the known layout and wording.
      const isPlain =
        ctaEl === link &&
        withoutSpaces(card.text()) ===
          withoutSpaces(
            `${plan.name}${price}${plan.description}${$(link).text()}${$(featuresEl).text()}`
          ) &&
        normalizeWhitespace($(nameEl).text()) === plan.name &&
        !mentionsOfferTerms(card);
      add(
        isPlain ? price : null,
        `${normalizeWhitespace($(nameEl).text())} ${normalizeWhitespace($(pricingEl).text())}`
      );
    }
  }

  return resolvePriceSightings(sightings);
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
