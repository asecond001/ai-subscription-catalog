import type { ExtractedPlanPrice, VendorCollectionResult } from "../html-utils.js";
import type { TextFetcher } from "../http.js";

export const VENDOR_ID = "minimax";
export const PROVIDER_ID = "minimax_code";

// https://www.minimax.io/m-plan renders its prices client-side from this public product
// list, which it requests for every visitor without signing in (one list per cycle).
const PRODUCTS_URL =
  "https://www.minimax.io/public/api/openplatform/charge/combo/products?biz_line=2&resource_package_type=7";
const MONTHLY_CYCLE = 1;
const ANNUAL_CYCLE = 3;
export const SOURCE_URL = `${PRODUCTS_URL}&cycle_type=${MONTHLY_CYCLE}`;
export const ANNUAL_SOURCE_URL = `${PRODUCTS_URL}&cycle_type=${ANNUAL_CYCLE}`;

const PLANS = [
  { template_id: "minimax_m_plan_go", combo_type: 106001, title: "Go" },
  { template_id: "minimax_m_plan_explore", combo_type: 106002, title: "Explore" },
  { template_id: "minimax_m_plan_build", combo_type: 106003, title: "Build" },
  { template_id: "minimax_m_plan_scale", combo_type: 106004, title: "Scale" },
] as const;

type Plan = (typeof PLANS)[number];
type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Returns the products, or the reason why the response is not a usable product list. */
function readProducts(body: string): JsonObject[] | string {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return "response is not valid JSON";
  }
  if (!isObject(data) || !isObject(data.base_resp)) {
    return "unexpected response format";
  }
  if (data.base_resp.status_code !== 0) {
    return `API error status ${String(data.base_resp.status_code)}`;
  }
  return Array.isArray(data.cycle_resource_packages)
    ? data.cycle_resource_packages.filter(isObject)
    : "unexpected response format";
}

/** Amounts are compared in cents to avoid floating-point rounding errors. */
function readCents(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,6}(?:\.\d{1,2})?$/.test(value)) {
    return null;
  }
  const cents = Math.round(Number.parseFloat(value) * 100);
  return cents > 0 ? cents : null;
}

const toUsd = (cents: number): number => cents / 100;

/** Prices in cents. */
interface ProductPrice {
  current: number;
  list: number;
  renewal: number;
}

/** Reads the one product on sale for a plan and cycle; anything ambiguous yields null. */
function readPrice(
  products: readonly JsonObject[],
  plan: Plan,
  cycle: number
): ProductPrice | null {
  // The list also carries hidden products that the page does not show.
  const matches = products.filter(
    (p) => p.combo_type === plan.combo_type && p.visible !== false
  );
  const product = matches[0];
  if (
    matches.length !== 1 ||
    !product ||
    product.visible !== true ||
    product.title !== plan.title ||
    product.cycle_type !== cycle ||
    product.can_purchase !== true ||
    // The page always shows "$" and the currency is normally empty.
    (product.currency !== "" && product.currency !== "USD") ||
    !isObject(product.price_data) ||
    product.price_data.unit !== ""
  ) {
    return null;
  }
  const current = readCents(product.price_data.price_tag);
  const list = readCents(product.price_data.original_price_tag);
  const renewal = readCents(product.price_data.renew_price_tag);
  return current === null || list === null || renewal === null
    ? null
    : { current, list, renewal };
}

function extractPrices(
  monthlyProducts: readonly JsonObject[],
  annualProducts: readonly JsonObject[]
): ExtractedPlanPrice[] {
  return PLANS.flatMap((plan): ExtractedPlanPrice[] => {
    const monthly = readPrice(monthlyProducts, plan, MONTHLY_CYCLE);
    if (!monthly) {
      return [];
    }
    const annual = readPrice(annualProducts, plan, ANNUAL_CYCLE);
    // A first-month offer lowers only the current price, so the renewal price is the
    // regular one. Offers, and lists that contradict each other, are never applied.
    const isRegularPrice =
      monthly.current === monthly.renewal && monthly.current === monthly.list;
    const annualMonthlyCents = annual ? Math.round(annual.current / 12) : 0;
    const isAnnualCoherent =
      annual !== null &&
      annualMonthlyCents > 0 &&
      annual.current === annual.renewal &&
      annual.list === monthly.renewal * 12 &&
      annual.current <= annual.list;
    const describe = (price: ProductPrice): string =>
      `$${toUsd(price.current)}, list $${toUsd(price.list)}, renews at $${toUsd(price.renewal)}`;
    return [
      {
        template_id: plan.template_id,
        monthly_usd: toUsd(monthly.renewal),
        ...(isAnnualCoherent ? { annual_monthly_usd: toUsd(annualMonthlyCents) } : {}),
        confidence: isRegularPrice && isAnnualCoherent ? "high" : "medium",
        evidence: `${plan.title}: monthly ${describe(monthly)}; annual ${annual ? describe(annual) : "price not readable"}`,
      },
    ];
  });
}

export async function collectLive(
  fetcher: TextFetcher
): Promise<VendorCollectionResult> {
  const base = { vendor_id: VENDOR_ID, provider_id: PROVIDER_ID };
  const lists: JsonObject[][] = [];
  let httpStatus: number | null = null;

  // Both lists are required, so collection stops at the first one that fails.
  for (const [cycle, url] of [
    ["Monthly", SOURCE_URL],
    ["Annual", ANNUAL_SOURCE_URL],
  ] as const) {
    const outcome = await fetcher(url);
    httpStatus = outcome.httpStatus;
    const products =
      outcome.ok && outcome.body !== null
        ? readProducts(outcome.body)
        : (outcome.reason ?? "fetch failed");
    if (typeof products === "string") {
      return {
        ...base,
        url,
        status:
          outcome.status === "challenged_or_blocked"
            ? "challenged_or_blocked"
            : "unreachable",
        httpStatus,
        extracted: [],
        note: `${cycle} price list failed: ${products}`,
      };
    }
    lists.push(products);
  }

  const extracted = extractPrices(lists[0] ?? [], lists[1] ?? []);
  const missing = PLANS.filter(
    (plan) => !extracted.some((p) => p.template_id === plan.template_id)
  ).map((plan) => plan.title);
  return {
    ...base,
    url: SOURCE_URL,
    status: extracted.length > 0 ? "ok" : "no_matches",
    httpStatus,
    extracted,
    note:
      `Extracted ${extracted.length} plan price(s)` +
      (missing.length > 0 ? `; not listed as expected: ${missing.join(", ")}` : ""),
  };
}
