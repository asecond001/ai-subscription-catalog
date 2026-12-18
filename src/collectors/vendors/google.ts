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

export const VENDOR_ID = "google";
export const PROVIDER_ID = "antigravity";
// one.google.com/about/google-ai-plans/ renders plan prices client-side only. The /us/
// path pins USD list prices regardless of where the request comes from.
export const SOURCE_URL = "https://gemini.google/us/subscriptions/?hl=en";

const ULTRA_5X = "google_ai_ultra_5x";
const ULTRA_20X = "google_ai_ultra";

/** Keys are compared without whitespace: the table breaks names with <br>. */
const TABLE_PLANS: ReadonlyMap<string, string> = new Map([
  ["Free", "google_ai_free"],
  ["GoogleAIPlus", "google_ai_plus"],
  ["GoogleAIPro", "google_ai_pro"],
  ["GoogleAIUltra5x", ULTRA_5X],
  ["GoogleAIUltra20x", ULTRA_20X],
]);

const CARD_PLANS: ReadonlyMap<string, string> = new Map([
  ["Free", "google_ai_free"],
  ["Google AI Plus", "google_ai_plus"],
  ["Google AI Pro", "google_ai_pro"],
]);

const withoutSpaces = (text: string): string => text.replace(/\s+/g, "");

function readComparisonTable($: cheerio.CheerioAPI): PriceSighting[] {
  return $('th:has([class*="_planName_"])')
    .toArray()
    .flatMap((el) => {
      const cell = $(el);
      const name = cell.find('[class*="_planName_"]').text();
      const price = cell.find('[class*="_planPrice_"]').text();
      const templateId = TABLE_PLANS.get(withoutSpaces(name));
      if (!templateId) {
        return [];
      }
      const hasOnlyNameAndPrice =
        withoutSpaces(cell.text()) === withoutSpaces(name + price);
      return [
        {
          template_id: templateId,
          monthly_usd: hasOnlyNameAndPrice ? readExactMonthlyUsd(price) : null,
          evidence: normalizeWhitespace(cell.text()),
        },
      ];
    });
}

/**
 * Google intermittently serves a variant without the comparison table, so the plan
 * cards are read as well. Every line of a pricing block must be recognized.
 */
function readPlanCards($: cheerio.CheerioAPI): PriceSighting[] {
  const sightings: PriceSighting[] = [];

  for (const el of $('[class*="_cardLogoText_"]').toArray()) {
    const name = normalizeWhitespace($(el).text());
    const isUltra = name === "Google AI Ultra";
    const templateId = CARD_PLANS.get(name);
    if (!isUltra && !templateId) {
      continue;
    }

    const planIds = templateId ? [templateId] : [ULTRA_5X, ULTRA_20X];
    const add = (id: string, price: string): void => {
      sightings.push({
        template_id: id,
        monthly_usd: readExactMonthlyUsd(price),
        evidence: `${name}: ${normalizeWhitespace(price)}`,
      });
    };
    const addUnreadable = (text: string): void => {
      for (const id of planIds) {
        sightings.push({ template_id: id, monthly_usd: null, evidence: text });
      }
    };

    const card = $(el).closest('[class*="_card_"]');
    const blocks = card.find('[class*="_cardPricing_"]').toArray();
    if (blocks.length === 0 || mentionsOfferTerms(card)) {
      addUnreadable(`${name}: no plain pricing block`);
    }

    for (const block of blocks) {
      const looseText = normalizeWhitespace(
        $(block).clone().children().remove().end().text()
      );
      if (looseText !== "" || $(block).children().length === 0) {
        addUnreadable(`${name}: ${looseText}`);
      }

      let entryPrice: string | null = null;
      let has5xLine = false;

      for (const lineEl of $(block).children().toArray()) {
        const line = $(lineEl);
        const text = normalizeWhitespace(line.text());
        const tier = line.attr("data-tier-price");

        if (templateId) {
          if (line.is('[class*="_cardPricingTitle_"]')) {
            add(
              templateId,
              name === "Free" ? text.replace(/ with a Google Account$/, "") : text
            );
          } else if (
            text !== "" &&
            !/^Get \d+x higher usage access than Free$/.test(text)
          ) {
            addUnreadable(text);
          }
        } else if (tier !== undefined) {
          if (tier === "5x" || tier === "20x") {
            add(tier === "5x" ? ULTRA_5X : ULTRA_20X, text);
          } else {
            addUnreadable(text);
          }
        } else if (line.is('[class*="_cardPricingTitle_"]')) {
          entryPrice = text;
        } else if (line.is('[class*="_cardPricingSubtitle_"]')) {
          line.find("br").replaceWith("\n");
          for (const tierLine of line.text().split("\n").map(normalizeWhitespace)) {
            const match =
              /^(\$[^:]+): (5x|20x) higher usage limits vs\. AI Pro$/.exec(tierLine);
            if (match?.[1]) {
              has5xLine ||= match[2] === "5x";
              add(match[2] === "5x" ? ULTRA_5X : ULTRA_20X, match[1]);
            } else if (tierLine !== "") {
              addUnreadable(tierLine);
            }
          }
        } else if (!["", "Starting at:", "5x20x"].includes(text)) {
          addUnreadable(text);
        }
      }

      // The "Starting at:" headline names no tier. It only corroborates an explicit 5x
      // line and never establishes a tier price by itself.
      if (entryPrice !== null) {
        if (has5xLine) {
          add(ULTRA_5X, entryPrice);
        } else {
          addUnreadable(`${name}: ${entryPrice}`);
        }
      }
    }
  }

  return sightings;
}

export function parseHtml(html: string): ExtractedPlanPrice[] {
  const $ = cheerio.load(html);
  return resolvePriceSightings([...readComparisonTable($), ...readPlanCards($)]);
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
