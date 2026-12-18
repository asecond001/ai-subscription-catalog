import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  assembleCatalogDocument,
  loadProviderFiles,
} from "../src/builder.js";
import {
  applyCollectionResultsToProviders,
  collectAllVendors,
} from "../src/collectors/index.js";
import { createDefaultFetcher, type TextFetcher } from "../src/collectors/http.js";
import * as anthropic from "../src/collectors/vendors/anthropic.js";
import * as cursor from "../src/collectors/vendors/cursor.js";
import * as githubCopilot from "../src/collectors/vendors/github-copilot.js";
import * as google from "../src/collectors/vendors/google.js";
import * as kimi from "../src/collectors/vendors/kimi.js";
import * as minimax from "../src/collectors/vendors/minimax.js";
import * as openai from "../src/collectors/vendors/openai.js";
import * as windsurf from "../src/collectors/vendors/windsurf.js";
import { classifyCatalogDiff } from "../src/validator/diff-guard.js";

const ROOT_DIR = process.cwd();
const FIXTURES_DIR = path.join(ROOT_DIR, "tests", "fixtures", "html");
const JSON_FIXTURES_DIR = path.join(ROOT_DIR, "tests", "fixtures", "json");
const PROVIDERS_DIR = path.join(ROOT_DIR, "data", "providers");
const SCHEMA_PATH = path.join(
  ROOT_DIR,
  "schemas",
  "subscription-plans.schema.json"
);

async function readFixture(name: string): Promise<string> {
  return readFile(path.join(FIXTURES_DIR, name), "utf8");
}

async function readMinimaxFixtures(): Promise<{ monthly: string; annual: string }> {
  const [monthly = "", annual = ""] = await Promise.all(
    ["minimax-monthly.json", "minimax-annual.json"].map((name) =>
      readFile(path.join(JSON_FIXTURES_DIR, name), "utf8")
    )
  );
  return { monthly, annual };
}

test("vendor HTML parsers extract monthly USD prices and ignore annual totals", async () => {
  const anthropicParsed = anthropic.parseHtml(
    await readFixture("anthropic.html")
  );
  assert.equal(
    anthropicParsed.find((p) => p.template_id === "claude_pro")?.monthly_usd,
    20
  );
  assert.equal(
    anthropicParsed.find((p) => p.template_id === "claude_pro")
      ?.annual_monthly_usd,
    17
  );
  assert.equal(
    anthropicParsed.find((p) => p.template_id === "claude_max_20x")
      ?.monthly_usd,
    200
  );

  const anthropicRealHtml = `
    <section>
      <div class="card">
        <h3>Pro</h3>
        <p>$17 Per month with annual subscription discount ($200 billed up front). $20 if billed monthly.</p>
      </div>
      <div class="card">
        <h3>Max 5x</h3>
        <p><span>$100</span><span>Per month</span></p>
      </div>
      <div class="card">
        <h3>Max 20x</h3>
        <p><span>$200</span><span>Per month</span></p>
      </div>
    </section>
  `;
  const anthropicLiveParsed = anthropic.parseHtml(anthropicRealHtml);
  const claudeProLive = anthropicLiveParsed.find(
    (p) => p.template_id === "claude_pro"
  );
  assert.equal(claudeProLive?.monthly_usd, 20);
  assert.equal(claudeProLive?.annual_monthly_usd, 17);
  assert.equal(claudeProLive?.confidence, "high");
  const claudeMax5xLive = anthropicLiveParsed.find(
    (p) => p.template_id === "claude_max_5x"
  );
  assert.equal(claudeMax5xLive?.monthly_usd, 100);
  assert.equal(claudeMax5xLive?.confidence, "high");
  const claudeMax20xLive = anthropicLiveParsed.find(
    (p) => p.template_id === "claude_max_20x"
  );
  assert.equal(claudeMax20xLive?.monthly_usd, 200);
  assert.equal(claudeMax20xLive?.confidence, "high");

  const openaiParsed = openai.parseHtml(await readFixture("openai.html"));
  assert.equal(
    openaiParsed.find((p) => p.template_id === "codex_plus")?.monthly_usd,
    20
  );
  assert.equal(
    openaiParsed.find((p) => p.template_id === "codex_team")?.monthly_usd,
    25
  );
  assert.equal(
    openaiParsed.find((p) => p.template_id === "codex_pro_100")?.monthly_usd,
    100
  );
  assert.equal(
    openaiParsed.find((p) => p.template_id === "codex_pro")?.monthly_usd,
    200
  );
  assert.equal(
    openaiParsed.find((p) => p.template_id === "codex_pro_500")?.monthly_usd,
    500
  );

  const googleParsed = google.parseHtml(await readFixture("google.html"));
  assert.equal(
    googleParsed.find((p) => p.template_id === "google_ai_free")?.monthly_usd,
    0
  );
  assert.equal(
    googleParsed.find((p) => p.template_id === "google_ai_pro")?.monthly_usd,
    19.99
  );
  assert.equal(
    googleParsed.find((p) => p.template_id === "google_ai_ultra")?.monthly_usd,
    199.99
  );

  const kimiParsed = kimi.parseHtml(await readFixture("kimi.html"));
  assert.equal(
    kimiParsed.find((p) => p.template_id === "kimi_code_plus")?.monthly_usd,
    19
  );
  assert.equal(
    kimiParsed.find((p) => p.template_id === "kimi_code_ultra")?.monthly_usd,
    199
  );

  // Cursor fixture intentionally lists $80/yr and $6.67/mo billed annually BEFORE $8/mo
  const cursorParsed = cursor.parseHtml(await readFixture("cursor.html"));
  assert.equal(
    cursorParsed.find((p) => p.template_id === "cursor_free")?.monthly_usd,
    0
  );
  assert.equal(
    cursorParsed.find((p) => p.template_id === "cursor_plus")?.monthly_usd,
    8
  );
  assert.equal(
    cursorParsed.find((p) => p.template_id === "cursor_plus")
      ?.annual_monthly_usd,
    6.67
  );
  assert.equal(
    cursorParsed.find((p) => p.template_id === "cursor_ultra")?.monthly_usd,
    200
  );

  const copilotParsed = githubCopilot.parseHtml(
    await readFixture("github-copilot.html")
  );
  assert.equal(
    copilotParsed.find((p) => p.template_id === "copilot_pro")?.monthly_usd,
    10
  );
  assert.equal(
    copilotParsed.find((p) => p.template_id === "copilot_pro_plus")
      ?.monthly_usd,
    39
  );
  assert.equal(
    copilotParsed.find((p) => p.template_id === "copilot_max")?.monthly_usd,
    100
  );

  const windsurfParsed = windsurf.parseHtml(await readFixture("windsurf.html"));
  assert.equal(
    windsurfParsed.find((p) => p.template_id === "windsurf_pro")?.monthly_usd,
    20
  );
  assert.equal(
    windsurfParsed.find((p) => p.template_id === "windsurf_teams")?.monthly_usd,
    80
  );
});

test("Google, Kimi, and Devin parsers read every listed plan", async () => {
  const summarize = (parsed: ReturnType<typeof google.parseHtml>): unknown[] =>
    parsed.map((p) => [
      p.template_id,
      p.monthly_usd,
      p.annual_monthly_usd ?? null,
      p.confidence,
    ]);
  // Google alternates between a comparison-table page and a cards-only page.
  for (const fixture of ["google.html", "google-cards.html"]) {
    assert.deepEqual(
      summarize(google.parseHtml(await readFixture(fixture))),
      [
        ["google_ai_free", 0, null, "high"],
        ["google_ai_plus", 4.99, null, "high"],
        ["google_ai_pro", 19.99, null, "high"],
        ["google_ai_ultra_5x", 99.99, null, "high"],
        ["google_ai_ultra", 199.99, null, "high"],
      ],
      fixture
    );
  }
  assert.deepEqual(summarize(kimi.parseHtml(await readFixture("kimi.html"))), [
    ["kimi_code_plus", 19, 15, "high"],
    ["kimi_code_allegretto", 39, 31, "high"],
    ["kimi_code_max", 99, 79, "high"],
    ["kimi_code_ultra", 199, 159, "high"],
  ]);
  assert.deepEqual(summarize(windsurf.parseHtml(await readFixture("windsurf.html"))), [
    ["windsurf_free", 0, null, "high"],
    ["windsurf_pro", 20, null, "high"],
    ["windsurf_max", 200, null, "high"],
    ["windsurf_teams", 80, null, "high"],
  ]);
});

test("Google, Kimi, and Devin parsers never trust a changed price they cannot verify", async () => {
  const pages = {
    "google.html": google.parseHtml,
    "google-cards.html": google.parseHtml,
    "kimi.html": kimi.parseHtml,
    "windsurf.html": windsurf.parseHtml,
  };
  // [page, plan, original markup, replacement]
  const changes: readonly (readonly [keyof typeof pages, string, string, string])[] = [
    // Only one of several places changes.
    ["google.html", "google_ai_pro", "$19.99/mo<", "$22/mo<"],
    ["google.html", "google_ai_ultra_5x", "$99.99/mo<", "$89.99/mo<"],
    ["google.html", "google_ai_ultra", '>$199.99</span></span> per', '>$220</span></span> per'],
    ["windsurf.html", "windsurf_pro", "$20/month", "$24/month"],
    // Units, currencies, promotions, and billing terms.
    ["google.html", "google_ai_pro", "$19.99/mo<", "$22/mo per seat<"],
    ["google-cards.html", "google_ai_pro", ">$19.99</span></span>/ month", ">$15.99</span></span>/ month for 90 days"],
    ["google-cards.html", "google_ai_pro", ">$19.99</span></span>/ month", ">CA$22</span></span>/ month"],
    ["google-cards.html", "google_ai_pro", "Get 4x higher usage access than Free", "billed annually"],
    ["google-cards.html", "google_ai_ultra_5x", '418"><span class="price"><span class="price-amount">$99.99', '418"><span class="price"><span class="price-amount">CA$119.99'],
    ["google-cards.html", "google_ai_ultra_5x", "5x higher usage limits vs. AI&nbsp;Pro<br>", "5x higher usage limits vs. AI&nbsp;Pro, billed annually<br>"],
    ["google-cards.html", "google_ai_ultra_5x", '418"><span', '418">From <span'],
    ["windsurf.html", "windsurf_pro", "$20/month", "$20/month per seat"],
    ["google-cards.html", "google_ai_pro", '/ month</div><div class="_cardPricingSubtitle_1stk3_418">Get 4x', '/ month</div> for 90 days<div class="_cardPricingSubtitle_1stk3_418">Get 4x'],
    ["windsurf.html", "windsurf_pro", "Full model availability", "Billed annually. Full model availability"],
    ["windsurf.html", "windsurf_pro", "Full model availability and cloud agents", "Introductory price for new subscribers"],
    ["windsurf.html", "windsurf_pro", '<a href="/signup" data-analytics-cta="pricing-header-pro"', '<p>Billed annually</p><a href="/signup" data-analytics-cta="pricing-header-pro"'],
    ["windsurf.html", "windsurf_pro", '<a href="/signup" data-analytics-cta="pricing-header-pro"', 'Offer ends soon<a href="/signup" data-analytics-cta="pricing-header-pro"'],
    ["windsurf.html", "windsurf_pro", 'pricing-header-pro"><span>Get Pro', 'pricing-header-pro"><span>Get Pro — 20% off'],
    ["windsurf.html", "windsurf_pro", 'pricing-compare-pro"><span>Get Pro', 'pricing-compare-pro"><span>Get Pro — 20% off'],
    ["windsurf.html", "windsurf_pro", '<span>Get Pro</span></a><div><ul><li>Features</li></ul>', '<span>Get Pro</span></a><div><ul><li>Features</li></ul><p>New subscribers only. Then renews at $20/mo.</p>'],
    ["windsurf.html", "windsurf_pro", 'pricing-header-pro"', 'renamed"'],
    // Teams: only the known flat-fee wording and the known per-user feature are accepted.
    ["windsurf.html", "windsurf_teams", "$80/month", "$90/month"],
    ["windsurf.html", "windsurf_teams", "for up to 100 members", "per member"],
    ["windsurf.html", "windsurf_teams", "for up to 100 members", "for up to 5 members"],
    ["windsurf.html", "windsurf_teams", "Recommended", "Limited time"],
    ["windsurf.html", "windsurf_teams", "Centralized billing", "$80 per user"],
    ["windsurf.html", "windsurf_teams", "in Free mode per user", "in Free mode per user, billed annually"],
    ["kimi.html", "kimi_code_allegretto", "$39/month", "$45/month for 3 months"],
    ["kimi.html", "kimi_code_allegretto", "$39/month", "¥199/month"],
  ];
  for (const [page, plan, from, to] of changes) {
    const original = await readFixture(page);
    assert.ok(original.includes(from), `${page} contains ${from}`);
    const parsed = pages[page](original.replace(from, () => to));
    assert.notEqual(
      parsed.find((p) => p.template_id === plan)?.confidence,
      "high",
      `${page}: ${from} -> ${to}`
    );
  }

  // A "Starting at:" price without an explicit 5x line does not identify a tier.
  const cardsHtml = await readFixture("google-cards.html");
  const ultraTiers = /(?<=418">)<span class="price"><span class="price-amount">\$99\.99.*?(?=<\/div>)/;
  for (const withoutTier of [
    cardsHtml.replace(ultraTiers, ""),
    cardsHtml.replace(ultraTiers, (lines) => lines.slice(lines.indexOf("<br>") + 4)),
  ]) {
    assert.notEqual(withoutTier, cardsHtml);
    assert.equal(
      google.parseHtml(withoutTier).find((p) => p.template_id === "google_ai_ultra_5x"),
      undefined
    );
  }

  // Unrelated blocks elsewhere on the page are ignored.
  const otherProduct = "<div><div>Pro</div><div>$24/month</div></div><h1>Other</h1>";
  const devin = windsurf.parseHtml(otherProduct + (await readFixture("windsurf.html")));
  assert.equal(devin.find((p) => p.template_id === "windsurf_pro")?.monthly_usd, 20);
  assert.deepEqual(windsurf.parseHtml(otherProduct), []);

  // Kimi: columns are identified by header, and the amounts must add up.
  const kimiHtml = await readFixture("kimi.html");
  for (const broken of [
    kimiHtml.replace("<th>Monthly billing</th>", "<th>Price</th>"),
    kimiHtml.replaceAll("$", "¥"),
    kimiHtml.replace(/\$(\d+)\/month<\/td><td>(\S+)<\/td><td>\$(\d+)/g, "$$$3/month</td><td>$2</td><td>$$$1"),
  ]) {
    assert.notEqual(broken, kimiHtml);
    assert.deepEqual(kimi.parseHtml(broken), []);
  }
});

const collectMinimax = (
  monthly: string,
  annual: string,
  requested: string[] = []
): ReturnType<typeof minimax.collectLive> =>
  minimax.collectLive(async (url) => {
    requested.push(url);
    const body = url === minimax.SOURCE_URL ? monthly : annual;
    return body === "HTTP 429"
      ? { ok: false, status: "challenged_or_blocked", url, httpStatus: 429, body: null, reason: body }
      : { ok: true, status: "ok", url, httpStatus: 200, body, reason: null };
  });

test("MiniMax product lists yield regular prices and never trust unclear ones", async () => {
  const { monthly, annual } = await readMinimaxFixtures();
  const parse = async (m: string, a: string): Promise<unknown[]> =>
    (await collectMinimax(m, a)).extracted.map((p) => [
      p.template_id,
      p.monthly_usd,
      p.annual_monthly_usd,
      p.confidence,
    ]);
  const others = [
    ["minimax_m_plan_explore", 55, 45.83, "high"],
    ["minimax_m_plan_build", 132, 110, "high"],
    ["minimax_m_plan_scale", 200, 166.67, "high"],
  ];
  // The hidden former "Plus" product in both lists is ignored.
  assert.deepEqual(await parse(monthly, annual), [
    ["minimax_m_plan_go", 22, 18.33, "high"],
    ...others,
  ]);

  // "Go" is the first product in both lists, so these replacements only affect that plan.
  const go = (body: string, ...changes: (readonly [string, string])[]): string =>
    changes.reduce((text, [from, to]) => {
      assert.ok(text.includes(from), from);
      return text.replace(from, () => to);
    }, body);
  const monthlyAt = (usd: string): string =>
    go(
      monthly,
      ['"price_tag": "22"', `"price_tag": "${usd}"`],
      ['"original_price_tag": "22"', `"original_price_tag": "${usd}"`],
      ['"renew_price_tag": "22"', `"renew_price_tag": "${usd}"`]
    );
  const annualAt = (usd: string, list: string): string =>
    go(
      annual,
      ['"price_tag": "220"', `"price_tag": "${usd}"`],
      ['"original_price_tag": "264"', `"original_price_tag": "${list}"`],
      ['"renew_price_tag": "220"', `"renew_price_tag": "${usd}"`]
    );

  // Regular price changes are trusted; 200.22 / 12 = 16.685 rounds up to the next cent.
  for (const [annualUsd, annualMonthly] of [["240", 20], ["200.22", 16.69]] as const) {
    assert.deepEqual(await parse(monthlyAt("24"), annualAt(annualUsd, "288")), [
      ["minimax_m_plan_go", 24, annualMonthly, "high"],
      ...others,
    ]);
  }
  // A first-month offer: the regular price is reported, not the offer.
  assert.deepEqual(
    await parse(go(monthly, ['"price_tag": "22"', '"price_tag": "11"']), annual),
    [["minimax_m_plan_go", 22, 18.33, "medium"], ...others]
  );
  // The annual price is missing, stale, discounted for the first year only, or implausible.
  for (const badAnnual of [
    go(annual, ['"title": "Go"', '"title": "Go Team"']),
    go(annual, ['"visible": true', '"visible": "false"']),
    go(annual, ['"price_tag": "220"', '"price_tag": "110"']),
    annualAt("220", "300"),
    annualAt("300", "264"),
    annualAt("0.01", "264"),
  ]) {
    assert.deepEqual(await parse(monthly, badAnnual), [
      ["minimax_m_plan_go", 22, undefined, "medium"],
      ...others,
    ]);
  }

  // Products that are not clearly the known plan on sale in USD.
  const unclear = [
    ...([
      ['"title": "Go"', '"title": "Go Team"'],
      ['"combo_type": 106001', '"combo_type": 106002'],
      ['"cycle_type": 1', '"cycle_type": 2'],
      ['"currency": ""', '"currency": "CNY"'],
      ['"unit": ""', '"unit": "/seat"'],
      ['"visible": true', '"visible": false'],
      ['"visible": true', '"visible": "false"'],
      ['"visible": true', '"visible": 0'],
      ['"visible": true', '"visible": null'],
      ['"visible": true', '"shown": true'],
      ['"can_purchase": true', '"can_purchase": false'],
      ['"price_tag": "22"', '"price_tag": "0"'],
      ['"price_tag": "22"', '"price_tag": "¥22"'],
      ['"renew_price_tag": "22"', '"renew_price_tag": ""'],
    ] as const).map((change) => go(monthly, change)),
    monthlyAt("9".repeat(400)),
    // A second visible product of the same type (the former "Plus").
    go(monthly, ['"combo_type": 25', '"combo_type": 106001'], ['"visible": false', '"visible": true']),
  ];
  for (const body of unclear) {
    const result = await collectMinimax(body, annual);
    assert.equal(
      result.extracted.find((p) => p.template_id === "minimax_m_plan_go"),
      undefined,
      body.slice(0, 400)
    );
    assert.match(result.note, /not listed as expected: Go/);
  }
  // A hidden product of the same type does not get in the way.
  assert.deepEqual(
    await parse(go(monthly, ['"combo_type": 25', '"combo_type": 106001']), annual),
    [["minimax_m_plan_go", 22, 18.33, "high"], ...others]
  );
});

test("MiniMax collection needs both lists and reports which one failed", async () => {
  const { monthly, annual } = await readMinimaxFixtures();
  const apiError = monthly.replace('"status_code": 0', '"status_code": 1004');
  assert.notEqual(apiError, monthly);
  const failures = [
    ["HTTP 429", "challenged_or_blocked", "HTTP 429"],
    [apiError, "unreachable", "API error status 1004"],
    [monthly.slice(0, 500), "unreachable", "response is not valid JSON"],
    ["[]", "unreachable", "unexpected response format"],
    ['{"base_resp":{"status_code":0}}', "unreachable", "unexpected response format"],
  ] as const;
  for (const [body, status, reason] of failures) {
    for (const cycle of ["Monthly", "Annual"] as const) {
      const requested: string[] = [];
      const result = await (cycle === "Monthly"
        ? collectMinimax(body, annual, requested)
        : collectMinimax(monthly, body, requested));
      const failedUrl = cycle === "Monthly" ? minimax.SOURCE_URL : minimax.ANNUAL_SOURCE_URL;
      assert.equal(result.status, status);
      assert.equal(result.note, `${cycle} price list failed: ${reason}`);
      assert.equal(result.url, failedUrl);
      assert.deepEqual(result.extracted, []);
      assert.deepEqual(
        requested,
        cycle === "Monthly" ? [minimax.SOURCE_URL] : [minimax.SOURCE_URL, minimax.ANNUAL_SOURCE_URL]
      );
    }
  }

  const emptyList = '{"cycle_resource_packages":[],"base_resp":{"status_code":0}}';
  assert.equal((await collectMinimax(emptyList, annual)).status, "no_matches");
});

test("consistent price changes are applied, unverified ones are reported for review", async () => {
  const devinHtml = (await readFixture("windsurf.html"))
    .replace("<span>$20</span>", "<span>$24</span>")
    .replace("$20/month", "$24/month");
  const kimiHtml = (await readFixture("kimi.html")).replace("$39/month", "$45/month");
  // Explore moves to 60 USD, but with a first-month offer.
  const minimaxLists = await readMinimaxFixtures();
  const minimaxMonthly = minimaxLists.monthly
    .replace('"price_tag": "55"', '"price_tag": "30"')
    .replace('"original_price_tag": "55"', '"original_price_tag": "60"')
    .replace('"renew_price_tag": "55"', '"renew_price_tag": "60"');
  const results = await collectAllVendors(async (url) => {
    const body =
      new Map([
        [windsurf.SOURCE_URL, devinHtml],
        [kimi.SOURCE_URL, kimiHtml],
        [minimax.SOURCE_URL, minimaxMonthly],
        [
          minimax.ANNUAL_SOURCE_URL,
          minimaxLists.annual.replace(
            '"original_price_tag": "660"',
            '"original_price_tag": "720"'
          ),
        ],
      ]).get(url) ?? null;
    return body === null
      ? { ok: false, status: "unreachable", url, httpStatus: null, body, reason: "offline" }
      : { ok: true, status: "ok", url, httpStatus: 200, body, reason: null };
  });

  // Fixed baselines keep this test independent of future catalog price updates.
  const baselineUsd = new Map([
    ["windsurf_pro", 20],
    ["kimi_code_allegretto", 39],
    ["minimax_m_plan_explore", 55],
  ]);
  const files = (await loadProviderFiles(PROVIDERS_DIR))
    .map((f) => ({
      ...f,
      plans: f.plans
        .filter((p) => baselineUsd.has(p.template_id))
        .map((p) => {
          const usd = baselineUsd.get(p.template_id) ?? 0;
          return {
            ...p,
            monthly_fee_micro_usd: usd * 1_000_000,
            billing: { ...p.billing, monthly_usd: usd },
          };
        }),
    }));
  const { appliedChanges, dirtyProviderIds, notes } = applyCollectionResultsToProviders(
    files,
    results,
    "2026-12-18T12:00:00.000Z"
  );
  assert.deepEqual(dirtyProviderIds, ["kimi_code", "windsurf"]);
  assert.equal(appliedChanges.length, 2);
  assert.ok(appliedChanges[0]?.startsWith("kimi_code_allegretto: $39 -> $45"));
  assert.ok(appliedChanges[1]?.startsWith("windsurf_pro: $20 -> $24"));
  assert.ok(
    notes.some((n) => n.includes("minimax_m_plan_explore needs a manual check")),
    notes.join("\n")
  );

  // Contradicting prices are reported even if the first one matches the catalog.
  const disputed = applyCollectionResultsToProviders(
    files,
    [
      {
        vendor_id: windsurf.VENDOR_ID,
        provider_id: windsurf.PROVIDER_ID,
        url: windsurf.SOURCE_URL,
        status: "ok",
        httpStatus: 200,
        extracted: windsurf.parseHtml(
          (await readFixture("windsurf.html")).replace("<span>$20</span>", "<span>$24</span>")
        ),
        note: "",
      },
    ],
    "2026-12-18T12:00:00.000Z"
  );
  assert.deepEqual(disputed.appliedChanges, []);
  assert.ok(
    disputed.notes.some((n) => n.includes("windsurf_pro needs a manual check") && n.includes("conflicting prices") && n.includes("$24")),
    disputed.notes.join("\n")
  );
});

test("HTTP fetcher stops immediately on 403 and Cloudflare Turnstile challenge pages", async () => {
  const challengeHtml = await readFixture("cloudflare-challenge.html");

  const fetcher403 = createDefaultFetcher(
    async () => new Response("Forbidden", { status: 403 })
  );
  const res403 = await fetcher403("https://example.com/pricing");
  assert.equal(res403.ok, false);
  assert.equal(res403.status, "challenged_or_blocked");
  assert.equal(res403.httpStatus, 403);

  const fetcherChallenge = createDefaultFetcher(
    async () => new Response(challengeHtml, { status: 200 })
  );
  const resChal = await fetcherChallenge("https://example.com/pricing");
  assert.equal(resChal.ok, false);
  assert.equal(resChal.status, "challenged_or_blocked");
});

test("'From $X' entry prices never overwrite a specific plan tier", async () => {
  // Mirrors the live ChatGPT pricing page: one Pro card covers the Pro 100/200/500 tiers.
  const proCard = (priceHtml: string): string =>
    `<div><h3>Pro</h3><p>Maximize your productivity</p>${priceHtml}<ul><li>Your choice of 3 usage tiers</li><li>Up to $500 in monthly API credits to build your own apps and agents.</li></ul></div>`;

  const entryPrices: readonly (readonly [string, number])[] = [
    ["<div><span>From</span><span><span>$180</span><span>/ month</span></span></div>", 180],
    ["<span>from</span><span>$180/month</span>", 180],
    ["<p>FROM $180/month</p>", 180],
    ["<p>Starting At $180/month</p>", 180],
    ["<p>STARTS AT US$180/month</p>", 180],
    ["<p>As low as</p><p><span>$</span><span>180</span><span>/month</span></p>", 180],
    ["<p>From $1,200.50/month</p>", 1200.5],
  ];

  const providerFiles = await loadProviderFiles(PROVIDERS_DIR);
  for (const [priceHtml, amount] of entryPrices) {
    const pro = openai
      .parseHtml(proCard(priceHtml))
      .find((p) => p.template_id === "codex_pro");
    assert.equal(pro?.monthly_usd, amount, priceHtml);
    assert.equal(pro?.confidence, "medium", priceHtml);

    const { appliedChanges } = applyCollectionResultsToProviders(
      providerFiles,
      [
        {
          vendor_id: openai.VENDOR_ID,
          provider_id: openai.PROVIDER_ID,
          url: openai.SOURCE_URL,
          status: "ok",
          httpStatus: 200,
          extracted: [pro],
          note: "",
        },
      ],
      "2026-12-18T12:00:00.000Z"
    );
    assert.deepEqual(appliedChanges, [], priceHtml);
  }
});

test("entry price detection keeps text length limits and snippet windows intact", () => {
  // "Monthly" starts exactly at the 24-character lookbehind limit before "$100".
  const lookbehind = openai.parseHtml(
    "<div><h3>Pro</h3><p>Monthly price starts at $100</p><p>Up to $180 in monthly API credits</p></div>"
  );
  assert.equal(lookbehind[0]?.monthly_usd, 100);
  assert.equal(lookbehind[0]?.confidence, "medium");
  assert.equal(lookbehind[0]?.evidence, "Monthly price starts at $100");

  // Price elements are scanned up to 160 characters.
  const elementLimit = openai.parseHtml(
    `<div><h3>Pro</h3><p>${"From $100/month ".padEnd(160, "x")}</p><p>Up to $180 in monthly API credits</p></div>`
  );
  assert.equal(elementLimit[0]?.monthly_usd, 100);
  assert.equal(elementLimit[0]?.confidence, "medium");

  // Plan cards are accepted up to 1600 characters.
  const cardText = "Plus$22/monthAdd-ons from $22";
  const cardLimit = openai.parseHtml(
    `<div><h3>Plus</h3><p>$22/month</p><p>Add-ons from $22</p><i>${"x".repeat(1600 - cardText.length)}</i></div>`
  );
  assert.equal(cardLimit[0]?.monthly_usd, 22);
  assert.equal(cardLimit[0]?.confidence, "high");
});

test("plan prices stay high confidence next to an equal 'From $X' add-on", () => {
  const plus = openai
    .parseHtml(
      "<div><h3>Plus</h3><p>$22/month</p><p>Add-ons from $22</p></div>"
    )
    .find((p) => p.template_id === "codex_plus");
  assert.equal(plus?.monthly_usd, 22);
  assert.equal(plus?.confidence, "high");
  assert.equal(plus?.evidence, "$22/month");
});

test("mixed live collection handles blocked vendors gracefully and gates broken $0 scrapes to requires_review", async () => {
  const brokenZeroHtml = await readFixture("broken-zero.html");
  const cursorHtml = await readFixture("cursor.html");

  const mockFetcher: TextFetcher = async (url: string) => {
    if (url.includes("claude.com")) {
      return {
        ok: true,
        status: "ok",
        url,
        httpStatus: 200,
        body: brokenZeroHtml,
        reason: null,
      };
    }
    if (url.includes("cursor.com")) {
      return {
        ok: true,
        status: "ok",
        url,
        httpStatus: 200,
        body: cursorHtml,
        reason: null,
      };
    }
    return {
      ok: false,
      status: "challenged_or_blocked",
      url,
      httpStatus: 403,
      body: null,
      reason: "HTTP 403 blocked or rate-limited",
    };
  };

  const results = await collectAllVendors(mockFetcher);
  assert.equal(results.length, 8);
  assert.equal(
    results.filter((r) => r.status === "challenged_or_blocked").length,
    6
  );

  const originalFiles = await loadProviderFiles(PROVIDERS_DIR);
  const prev = assembleCatalogDocument(originalFiles, {
    generatedAt: "2026-11-16T00:00:00.000Z",
  });

  const { nextProviderFiles } = applyCollectionResultsToProviders(
    originalFiles,
    results,
    "2026-11-16T12:00:00.000Z"
  );
  const next = assembleCatalogDocument(nextProviderFiles, {
    previousCatalog: prev.catalog,
    generatedAt: "2026-11-16T12:00:00.000Z",
  });

  const diff = await classifyCatalogDiff(prev.catalog, next.catalog, {
    schemaPath: SCHEMA_PATH,
    templates: next.templates,
  });
  assert.equal(diff.classification, "requires_review");
  assert.ok(diff.reasons.some((r) => r.includes("dropped to $0")));
});
