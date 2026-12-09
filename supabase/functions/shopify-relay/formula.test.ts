// Pins the server's formula to the browser's, and both to the prices the owner
// approved in the pricing trainer (fit 1, 3 Nov 2026).
//
// If a parity test fails, the relay would re-price honest orders differently
// from the customer's screen: fix whichever side drifted, never the test.

import { assertEquals } from "jsr:@std/assert@1";
import * as browserFormula from "../../../js/pricing-formula.js";
import * as browserCalc from "../../../js/calculator.js";
import { FORMULA_DEFAULTS, formulaPartPrice, mergeFormula } from "./formula.ts";
import { calcGroupCost, calcItemCost } from "./pricing.ts";
import { DEFAULT_PRICING_CONFIG, mergePricingConfig } from "./pricingConfig.ts";

// Real DM Stash parts and the prices approved for them in the trainer.
const APPROVED = [
  { name: "Alric 75mm body", part: { volumeMl: 49.3, dimensions: { x: 49, y: 63, z: 108 }, presupported: true }, price: 16.5 },
  { name: "Aterian base cut A", part: { volumeMl: 74.7, dimensions: { x: 79, y: 82, z: 82 }, presupported: true }, price: 17 },
  { name: "Aterian 32mm leg", part: { volumeMl: 1.8, dimensions: { x: 19, y: 21, z: 43 }, presupported: true }, price: 3.5 },
  { name: "Brandyn 75mm body", part: { volumeMl: 71.7, dimensions: { x: 117, y: 62.8, z: 144 }, presupported: true }, price: 21 },
];

Deno.test("formula: defaults are identical on both sides", () => {
  assertEquals(FORMULA_DEFAULTS, browserFormula.FORMULA_DEFAULTS);
  assertEquals(mergeFormula(undefined), browserFormula.mergeFormula(undefined));
});

Deno.test("formula: the approved trainer prices", () => {
  for (const a of APPROVED) {
    assertEquals(formulaPartPrice({ ...a.part, method: "resin" }, FORMULA_DEFAULTS)?.price, a.price, a.name);
  }
  // Aterian's Lair Part 0 (602 g estimated) and the dowels (31 g).
  const grams = (g: number) => {
    // Invert the filament estimate's shell term away: feed a solid part whose
    // whole volume is shell, so grams = volume × 1.24.
    const ml = g / 1.24;
    return formulaPartPrice({ volumeMl: ml, dimensions: { x: 1, y: 1, z: 1 }, areaMm2: 1e9, method: "pla" }, FORMULA_DEFAULTS)?.price;
  };
  assertEquals(grams(602), 30);
  assertEquals(grams(31), 7);
});

Deno.test("formula: browser and server agree across a grid of parts and settings", () => {
  const settingsGrid = [
    undefined,
    { roundTo: 0.01 },
    { roundTo: 1, resin: { adjustPct: 12, minPrice: 4 }, fdm: { adjustPct: -20, infillPct: 15 } },
    { resin: { supports: { handlingFee: 2.5, extraVolumePct: 30 }, materials: [{ id: "abs-like", name: "ABS-like resin", modifierPct: 0 }, { id: "tough", name: "Tough", modifierPct: 25 }] } },
  ];
  let checked = 0;
  for (const saved of settingsGrid) {
    const fs = mergeFormula(saved);
    const fb = browserFormula.mergeFormula(saved);
    assertEquals(fs, fb);
    for (const volumeMl of [0.2, 1.8, 6, 31, 72, 250, 1142.87, 4079.43]) {
      for (const longest of [12, 49, 108, 151, 205]) {
        for (const presupported of [true, false]) {
          for (const method of ["resin", "pla"]) {
            for (const materialId of [undefined, "tough"]) {
              const part = {
                volumeMl,
                dimensions: { x: longest * 0.6, y: longest, z: longest * 0.4 },
                areaMm2: Math.pow(volumeMl * 1000, 2 / 3) * 6.5,
                presupported,
                method,
                materialId,
              };
              assertEquals(formulaPartPrice(part, fs), browserFormula.formulaPartPrice(part, fb));
              checked++;
            }
          }
        }
      }
    }
  }
  assertEquals(checked, 4 * 8 * 5 * 2 * 2 * 2);
});

Deno.test("formula: the full item cost agrees between js/calculator.js and pricing.ts", () => {
  const saved = { formula: { resin: { adjustPct: 5 } } };
  const serverConfig = mergePricingConfig(saved);
  const browserConfig = browserFormula.applyFormula({ ...DEFAULT_PRICING_CONFIG, ...saved }, saved.formula);
  for (const printMethod of ["resin", "pla"]) {
    for (const presupported of [true, false]) {
      for (const scale of [1, 1.5]) {
        for (const plaColor of ["black", "gold"]) {
          const stl = { volumeMl: 49.3, dimensions: { x: 49, y: 63, z: 108 }, areaMm2: 9100 };
          const settings = { scale, quantity: 2, materialId: "abs-like", presupported, plaColor };
          const s = calcItemCost(stl, settings, serverConfig, printMethod);
          const b = browserCalc.calcItemCost(stl, settings, browserConfig, printMethod);
          assertEquals(s.unitCost, b.unitCost, `${printMethod} ${presupported} ${scale} ${plaColor}`);
          assertEquals(s.priceable, b.priceable);
          assertEquals(s.formula, b.formula);
        }
      }
    }
  }
});

Deno.test("formula: an FDM part with no surface area is unpriceable, never cheap", () => {
  const config = mergePricingConfig(null);
  const cost = calcItemCost({ volumeMl: 50, dimensions: { x: 40, y: 40, z: 40 } }, { presupported: false }, config, "pla");
  assertEquals(cost.priceable, false);
  assertEquals(cost.unreadable, true);
});

Deno.test("formula: folding in replaces materials, colours, primer, assembly, plates and order rules", () => {
  const c = mergePricingConfig({
    formula: {
      finishes: { assemblyFirst: 6, primer: { tiers: [{ maxMl: 10, price: 2 }], maxPrice: 9 } },
      fdm: { colours: [{ id: "neon", name: "Neon", hex: "#0f0", surchargePct: 15 }] },
      resin: { buildPlate: { x: 300, y: 200, z: 250, marginPct: 10 } },
      order: { customQuoteThreshold: 200 },
    },
  });
  assertEquals(c.materials, [{ id: "abs-like", name: "ABS-like resin" }]);
  assertEquals(c.assemblyBase, 6);
  assertEquals(c.primerTiers, [{ maxVolumeMl: 10, price: 2 }]);
  assertEquals(c.primerMaxPrice, 9);
  assertEquals(c.plaColorSurchargePct, { neon: 15 });
  assertEquals(c.buildPlate, { x: 300, y: 200, z: 250, supportMarginPct: 10 });
  assertEquals(c.customQuoteOrderThreshold, 200);
});

Deno.test("formula: v1 trainer settings migrate to the same prices", () => {
  const v1 = {
    version: 1, roundTo: 0.5,
    resin: { perSqrtMl: 1.486, perLongestMm: 0.069 },
    fdm: { perSqrtGram: 1.216 },
  };
  const a = mergeFormula(v1), b = mergeFormula(undefined);
  for (const p of APPROVED) assertEquals(formulaPartPrice({ ...p.part }, a)?.price, formulaPartPrice({ ...p.part }, b)?.price);
});

Deno.test("formula: discounts — quantity copies and multi-part tiers agree on both sides", () => {
  const saved = { formula: { discounts: { quantityPct: 20, multiPart: [{ minParts: 3, pct: 5 }, { minParts: 6, pct: 12 }] } } };
  const serverConfig = mergePricingConfig(saved);
  const browserConfig = browserFormula.applyFormula({ ...DEFAULT_PRICING_CONFIG, ...saved }, saved.formula);
  const stl = { volumeMl: 6, dimensions: { x: 28, y: 33, z: 49 }, areaMm2: 2000 };
  for (const quantity of [1, 2, 5]) {
    const s = calcItemCost(stl, { quantity, presupported: true }, serverConfig, "resin");
    const b = browserCalc.calcItemCost(stl, { quantity, presupported: true }, browserConfig, "resin");
    assertEquals(s.totalCost, b.totalCost);
  }
  // £5.50 part: one copy 5.50; three copies 5.50 + 2 × 4.40 = 14.30.
  assertEquals(calcItemCost(stl, { quantity: 3, presupported: true }, serverConfig, "resin").totalCost, 14.3);
  for (const parts of [1, 3, 6]) {
    const items = Array.from({ length: parts }, () => ({
      status: "ready",
      settings: { quantity: 1, presupported: true },
      cost: calcItemCost(stl, { quantity: 1, presupported: true }, serverConfig, "resin"),
    }));
    const bItems = Array.from({ length: parts }, () => ({
      status: "ready",
      settings: { quantity: 1, presupported: true },
      cost: browserCalc.calcItemCost(stl, { quantity: 1, presupported: true }, browserConfig, "resin"),
    }));
    const s = calcGroupCost(items, { assembly: true, primer: "black" }, serverConfig);
    const b = browserCalc.calcGroupCost(bItems, { assembly: true, primer: "black" }, browserConfig);
    assertEquals(s.groupTotal, b.groupTotal);
    assertEquals(s.multiPartPct, parts >= 6 ? 12 : parts >= 3 ? 5 : 0);
  }
});

Deno.test("formula: a new filament prices on its own density and modifier", () => {
  const f = mergeFormula({ fdm: { materials: [
    { id: "matte-pla", name: "Matte PLA", modifierPct: 0, gPerMl: 1.24 },
    { id: "petg", name: "PETG", modifierPct: 10, gPerMl: 1.27 },
  ] } });
  const part = { volumeMl: 500, dimensions: { x: 100, y: 100, z: 100 }, areaMm2: 60000, method: "pla" };
  const pla = formulaPartPrice({ ...part, materialId: "matte-pla" }, f)!;
  const petg = formulaPartPrice({ ...part, materialId: "petg" }, f)!;
  assertEquals(Math.round(petg.grams! / pla.grams! * 1000) / 1000, Math.round(1.27 / 1.24 * 1000) / 1000);
  assertEquals(petg.materialName, "PETG");
  assertEquals(petg.price > pla.price, true);
});

Deno.test("formula: labour — 100 tiny parts can't ride a big multi-part discount", () => {
  const saved = { formula: {
    resin: { labour: { perPart: 0.5, smallPartFee: 0.75, smallPartMaxMl: 2 } },
    discounts: { quantityPct: 20, multiPart: [{ minParts: 10, pct: 15 }], minPartMl: 1, maxMultiPartDiscount: 8 },
  } };
  const serverConfig = mergePricingConfig(saved);
  const browserConfig = browserFormula.applyFormula({ ...DEFAULT_PRICING_CONFIG, ...saved }, saved.formula);
  const tiny = { volumeMl: 0.4, dimensions: { x: 8, y: 10, z: 15 }, areaMm2: 400 };   // under both thresholds
  const mid = { volumeMl: 6, dimensions: { x: 28, y: 33, z: 49 }, areaMm2: 2000 };

  // One tiny part: £3.00 minimum + £0.50 handling + £0.75 small-part fee.
  const one = calcItemCost(tiny, { quantity: 1, presupported: true }, serverConfig, "resin");
  assertEquals(one.unitCost, 4.25);
  assertEquals(one.discountEligible, false);
  // 100 copies: no quantity discount (too small), labour on every copy.
  const hundred = calcItemCost(tiny, { quantity: 100, presupported: true }, serverConfig, "resin");
  assertEquals(hundred.totalCost, 425);
  assertEquals(hundred.quantityDiscount, 0);
  // Tiny parts neither count towards nor receive the multi-part discount.
  const tinyItems = Array.from({ length: 12 }, () => ({ status: "ready", settings: { quantity: 1 }, cost: calcItemCost(tiny, { quantity: 1, presupported: true }, serverConfig, "resin") }));
  assertEquals(calcGroupCost(tinyItems, {}, serverConfig).multiPartDiscount, 0);
  // Twelve mid parts do get it — on their print price only, capped at £8.
  const midItems = Array.from({ length: 12 }, () => ({ status: "ready", settings: { quantity: 1 }, cost: calcItemCost(mid, { quantity: 1, presupported: true }, serverConfig, "resin") }));
  const g = calcGroupCost(midItems, {}, serverConfig);
  assertEquals(g.multiPartPct, 15);
  assertEquals(g.multiPartDiscount, 8);          // 15% of 12 × £5.50 = £9.90, capped
  // Browser and server agree on all of it.
  for (const [stl, q] of [[tiny, 1], [tiny, 100], [mid, 3]] as const) {
    const s = calcItemCost(stl, { quantity: q, presupported: true }, serverConfig, "resin");
    const b = browserCalc.calcItemCost(stl, { quantity: q, presupported: true }, browserConfig, "resin");
    assertEquals([s.unitCost, s.totalCost, s.discountableTotal], [b.unitCost, b.totalCost, b.discountableTotal]);
  }
  const bMid = Array.from({ length: 12 }, () => ({ status: "ready", settings: { quantity: 1 }, cost: browserCalc.calcItemCost(mid, { quantity: 1, presupported: true }, browserConfig, "resin") }));
  assertEquals(browserCalc.calcGroupCost(bMid, {}, browserConfig).groupTotal, g.groupTotal);
});

// ---- Volume fine-tuning bands -----------------------------------------
//
// The owner's problem these solve: every other knob is global, so making
// small parts cheaper drags big ones down with them. These let one volume
// move without the rest following.

import { TUNE_BAND_ML, tunePctAt, tuneMultiplier } from "./formula.ts";

const resinPart = (volumeMl: number) => ({
  volumeMl,
  dimensions: { x: 25, y: 25, z: 38 },
  presupported: true,
  method: "resin" as const,
});

/** Bands where `pct` is decided per band volume. */
const bandsBy = (fn: (ml: number) => number) => TUNE_BAND_ML.map((ml) => ({ ml, pct: fn(ml) }));

Deno.test("tune: flat bands are an exact no-op", () => {
  const flat = mergeFormula({ version: 2, resin: { tune: { enabled: true, bands: bandsBy(() => 0) } } });
  for (const ml of [0.05, 0.5, 2, 7.5, 30, 120, 500]) {
    assertEquals(
      formulaPartPrice(resinPart(ml), flat)?.price,
      formulaPartPrice(resinPart(ml), FORMULA_DEFAULTS)?.price,
      `${ml} mL`,
    );
  }
});

Deno.test("tune: settings saved before bands existed keep their prices", () => {
  // The whole point of defaulting to flat: an owner who never opens the new
  // screen must not wake up to different prices.
  const old = mergeFormula({ version: 2, resin: { startingCharge: -1.69 } });
  for (const ml of [0.5, 5, 50]) {
    assertEquals(
      formulaPartPrice(resinPart(ml), old)?.price,
      formulaPartPrice(resinPart(ml), FORMULA_DEFAULTS)?.price,
      `${ml} mL`,
    );
  }
});

Deno.test("tune: cutting small parts leaves big parts exactly where they were", () => {
  // This is the complaint, as a test. Everything at or below 2.5 mL drops
  // 30%; from 6 mL up nothing moves at all.
  const f = mergeFormula({
    version: 2,
    resin: { tune: { enabled: true, bands: bandsBy((ml) => (ml <= 2.5 ? -30 : ml <= 4 ? -15 : 0)) } },
  });
  const base = (ml: number) => formulaPartPrice(resinPart(ml), FORMULA_DEFAULTS)!.price;
  const tuned = (ml: number) => formulaPartPrice(resinPart(ml), f)!.price;

  // Only above the minimum price — see the next test for below it.
  for (const ml of [2, 2.5, 3]) {
    assertEquals(tuned(ml) < base(ml), true, `${ml} mL should have dropped`);
  }
  for (const ml of [6, 25, 100]) {
    assertEquals(tuned(ml), base(ml), `${ml} mL must not move`);
  }
});

Deno.test("tune: interpolates on the log midpoint between two bands", () => {
  // Bands sit about a doubling apart, so the midpoint between 1 and 4 is 2,
  // not 2.5 — that is what the sliders look like on screen. Deliberately not
  // tied to TUNE_BAND_ML: this tests the interpolation, not the band choice.
  const twoPoint = [{ ml: 1, pct: 0 }, { ml: 4, pct: 40 }];
  assertEquals(Math.round(tunePctAt(2, twoPoint)), 20);
  assertEquals(tunePctAt(1, twoPoint), 0);
  assertEquals(tunePctAt(4, twoPoint), 40);
});
Deno.test("tune: the end bands hold rather than extrapolating off the scale", () => {
  const bands = bandsBy((ml) => (ml <= 0.1 ? -20 : ml >= 200 ? 25 : 0));
  // A speck far below the first band, and a monster far above the last.
  assertEquals(tunePctAt(0.0001, bands), -20);
  assertEquals(tunePctAt(100000, bands), 25);
});

Deno.test("tune: a wild saved value cannot zero or explode a price", () => {
  const silly = [{ ml: 1, pct: -9999 }, { ml: 100, pct: 1e9 }];
  assertEquals(tunePctAt(1, silly), -90);
  assertEquals(tunePctAt(100, silly), 500);
  // And nothing non-finite leaks through.
  assertEquals(Number.isFinite(tuneMultiplier(5, { enabled: true, bands: silly })), true);
});

Deno.test("tune: disabling the bands bypasses them, like an EQ bypass", () => {
  const bands = bandsBy(() => -50);
  const on = mergeFormula({ version: 2, resin: { tune: { enabled: true, bands } } });
  const off = mergeFormula({ version: 2, resin: { tune: { enabled: false, bands } } });
  assertEquals(formulaPartPrice(resinPart(5), off)?.price, formulaPartPrice(resinPart(5), FORMULA_DEFAULTS)?.price);
  assertEquals(formulaPartPrice(resinPart(5), on)!.price < formulaPartPrice(resinPart(5), FORMULA_DEFAULTS)!.price, true);
});

Deno.test("tune: resin and FDM bands are independent", () => {
  const f = mergeFormula({ version: 2, resin: { tune: { enabled: true, bands: bandsBy(() => -40) } } });
  // FDM was not touched, so its bands must still be flat.
  assertEquals(f.fdm.tune.bands.every((b) => b.pct === 0), true);
  const pla = { volumeMl: 20, dimensions: { x: 40, y: 40, z: 40 }, areaMm2: 9000, method: "pla" as const };
  assertEquals(formulaPartPrice(pla, f)?.price, formulaPartPrice(pla, FORMULA_DEFAULTS)?.price);
});

Deno.test("tune: browser and server agree on tuned prices", () => {
  // The parity that matters: a tuned curve must price the same on the
  // customer's screen and in the relay that re-prices the order.
  const shapes = [
    bandsBy(() => 0),
    bandsBy((ml) => (ml <= 2.5 ? -30 : 0)),
    bandsBy((ml) => (ml >= 25 ? 35 : 0)),
    bandsBy((ml) => (ml >= 1 && ml <= 15 ? 12.5 : -5)),
    bandsBy((ml) => Math.round(Math.sin(Math.log(ml)) * 25)),
  ];
  for (const bands of shapes) {
    for (const enabled of [true, false]) {
      const saved = {
        version: 2,
        resin: { tune: { enabled, bands } },
        fdm: { tune: { enabled, bands } },
      };
      const mine = mergeFormula(saved);
      const theirs = browserFormula.mergeFormula(saved);
      assertEquals(mine, theirs);
      for (const ml of [0.05, 0.3, 1, 2.5, 9, 30, 90, 400]) {
        assertEquals(
          formulaPartPrice(resinPart(ml), mine)?.price,
          browserFormula.formulaPartPrice(resinPart(ml), theirs)?.price,
          `resin ${ml} mL`,
        );
        const pla = { volumeMl: ml, dimensions: { x: 30, y: 30, z: 30 }, areaMm2: 5400, method: "pla" as const };
        assertEquals(
          formulaPartPrice(pla, mine)?.price,
          browserFormula.formulaPartPrice(pla, theirs)?.price,
          `pla ${ml} mL`,
        );
      }
    }
  }
});

Deno.test("tune: the band list is the same on both sides", () => {
  // The sliders mean nothing if the two engines disagree about where they sit.
  assertEquals([...TUNE_BAND_ML], [...browserFormula.TUNE_BAND_ML]);
});

Deno.test("tune: the minimum price still wins over a cut", () => {
  // Worth knowing before reaching for the sliders: with minPrice £3 and the
  // default curve, everything under about 2 mL already sits on the floor, so
  // a cut there changes nothing. Small parts get cheaper by moving the
  // minimum, not by moving a band.
  const f = mergeFormula({ version: 2, resin: { tune: { enabled: true, bands: bandsBy(() => -50) } } });
  for (const ml of [0.5, 1, 1.5]) {
    assertEquals(formulaPartPrice(resinPart(ml), FORMULA_DEFAULTS)?.minApplied, true, `${ml} mL baseline`);
    assertEquals(formulaPartPrice(resinPart(ml), f)?.price, FORMULA_DEFAULTS.resin.minPrice, `${ml} mL`);
  }
  // A boost is free to lift a part off the floor, though.
  const up = mergeFormula({ version: 2, resin: { tune: { enabled: true, bands: bandsBy(() => 200) } } });
  assertEquals(formulaPartPrice(resinPart(1), up)!.price > FORMULA_DEFAULTS.resin.minPrice, true);
});

Deno.test("tune: resamples a curve saved against an older band list", () => {
  // The real case: a curve was saved on 2026-12-08 against the 18 bands that
  // topped out at 200 ml, then the list was widened to 16 reaching 800. The
  // owner's shape must survive, not be dropped or stranded.
  const oldBands = [
    { ml: 0.1, pct: -60 }, { ml: 0.15, pct: -47 }, { ml: 0.25, pct: -38 },
    { ml: 0.4, pct: -35 }, { ml: 0.6, pct: -28 }, { ml: 1, pct: -26 },
    { ml: 1.5, pct: -20 }, { ml: 2.5, pct: -20 }, { ml: 4, pct: -21 },
    { ml: 6, pct: -15 }, { ml: 10, pct: -15 }, { ml: 15, pct: -7 },
    { ml: 25, pct: -3 }, { ml: 40, pct: -4 }, { ml: 60, pct: 2 },
    { ml: 100, pct: 9 }, { ml: 150, pct: 16 }, { ml: 200, pct: 30 },
  ];
  const f = mergeFormula({ version: 2, resin: { tune: { enabled: true, bands: oldBands } } });

  // Rebanded onto the current list, not left on the old one.
  assertEquals(f.resin.tune.bands.length, TUNE_BAND_ML.length);
  assertEquals(f.resin.tune.bands.map((b) => b.ml), [...TUNE_BAND_ML]);

  // The shape is preserved: reading the remapped curve agrees with reading the
  // original, closely everywhere and exactly where the two lists share a point.
  for (const ml of [0.1, 0.4, 2.5, 25, 100]) {
    assertEquals(
      Math.round(tunePctAt(ml, f.resin.tune.bands)),
      Math.round(tunePctAt(ml, oldBands)),
      `${ml} ml is a shared band volume`,
    );
  }
  for (const ml of [0.5, 1, 5, 10, 60, 150]) {
    const drift = Math.abs(tunePctAt(ml, f.resin.tune.bands) - tunePctAt(ml, oldBands));
    assertEquals(drift < 5, true, `${ml} ml drifted ${drift.toFixed(1)} points`);
  }

  // And it is idempotent — merging the migrated settings again changes nothing.
  const again = mergeFormula({ version: 2, resin: { tune: f.resin.tune } });
  assertEquals(again.resin.tune.bands, f.resin.tune.bands);
});

Deno.test("tune: the widened list reaches the sizes actually printed", () => {
  // The owner prints past 300 ml; the old list stopped at 200.
  assertEquals(TUNE_BAND_ML.includes(300), true);
  assertEquals(Math.max(...TUNE_BAND_ML) >= 800, true);
  assertEquals(Math.min(...TUNE_BAND_ML) <= 0.05, true);
});
