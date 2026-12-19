import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { Client } from "https://deno.land/x/postgres@v0.19.3/mod.ts";
import {
  decode as base64Decode,
  encode as base64Encode,
} from "https://deno.land/std@0.208.0/encoding/base64.ts";
import {
  changePassword,
  connectAccount,
  createInvite,
  issueResetCode,
  listAccounts,
  previewInvite,
  registerAccount,
  requireAdmin,
  resetAccountPassword,
  revokeInvite,
  setAccountDisabled,
  setAccountLevel,
  signOutAccount,
  whoAmIAccount,
} from "./accounts.ts";
import { dispatchFeedback, FEEDBACK_ACTIONS } from "./feedback.ts";

const SCHEMA = "theConfessional";
const BUCKET = "theConfessional";
const IMAGE_PREFIX = "bills/";

const GEMINI_BILL_DEFAULT_MODEL = "gemini-3-flash-preview";
const GEMINI_BILL_ALLOWED_MODELS: Record<string, boolean> = {
  "gemini-2.5-flash": true,
  "gemini-2.5-flash-lite": true,
  "gemini-3-flash-preview": true,
  "gemini-3.1-flash-lite-preview": true,
  "gemma-3-27b-it": true,
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function responseJson(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const SELECT_PAGE_SIZE = 1000;

/**
 * Read every row of a query in pages. PostgREST caps a select at the
 * project's max-rows (1000 by default) and drops the rest silently, so any
 * whole-table read must page. `build` must return a fresh query with a
 * stable, unique ordering so pages neither skip nor repeat rows.
 */
// deno-lint-ignore no-explicit-any
async function selectAllRows<T = Record<string, unknown>>(build: () => any): Promise<T[]> {
  const out: T[] = [];
  let from = 0;
  while (true) {
    const { data, error } = await build().range(
      from,
      from + SELECT_PAGE_SIZE - 1,
    );
    if (error) throw new Error(error.message);
    const rows = (data || []) as T[];
    if (!rows.length) break;
    out.push(...rows);
    from += rows.length;
  }
  return out;
}

function formatDate(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v instanceof Date ? v : new Date(String(v));
  if (isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const BILL_MONTH_NUMBERS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function expandBillYear(year: number): number {
  return year < 100 ? 2000 + year : year;
}

function calendarIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (year < 1000 || year > 9999) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Ambiguous numeric dates use Irish day/month. A single valid reading is kept as written. */
function preferIrishNumericDate(first: number, second: number, year: number): string | null {
  const dayMonth = calendarIso(year, second, first);
  const monthDay = calendarIso(year, first, second);
  if (dayMonth && monthDay) return dayMonth;
  return dayMonth || monthDay;
}

function interpretDateToken(token: string): string | null {
  const text = token.trim().replace(
    /\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?\s*$/i,
    "",
  ).trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return calendarIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const numeric = text.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/);
  if (numeric) {
    return preferIrishNumericDate(
      Number(numeric[1]),
      Number(numeric[2]),
      expandBillYear(Number(numeric[3])),
    );
  }

  const dayFirst = text.match(
    /^(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?[\s\-\/.]+([A-Za-z]+)\.?[\s\-\/.,]+(\d{2}|\d{4})$/i,
  );
  if (dayFirst) {
    const month = BILL_MONTH_NUMBERS[dayFirst[2].toLowerCase()];
    if (!month) return null;
    return calendarIso(expandBillYear(Number(dayFirst[3])), month, Number(dayFirst[1]));
  }

  const monthFirst = text.match(
    /^([A-Za-z]+)\.?[\s\-\/.]+(\d{1,2})(?:st|nd|rd|th)?,?[\s\-\/.,]+(\d{2}|\d{4})$/i,
  );
  if (monthFirst) {
    const month = BILL_MONTH_NUMBERS[monthFirst[1].toLowerCase()];
    if (!month) return null;
    return calendarIso(expandBillYear(Number(monthFirst[3])), month, Number(monthFirst[2]));
  }

  return null;
}

function interpretPrintedBillDate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;
  const direct = interpretDateToken(text);
  if (direct) return direct;
  const embedded = text.match(
    /\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?(?:\s+of)?[\s\-\/.]+[A-Za-z]{3,}\.?[\s\-\/.,]+\d{2,4}|[A-Za-z]{3,}\.?[\s\-\/.]+\d{1,2}(?:st|nd|rd|th)?,?[\s\-\/.,]+\d{2,4}/i,
  );
  return embedded ? interpretDateToken(embedded[0]) : null;
}

function resolveScannedBillDate(parsed: { date?: unknown; date_printed?: unknown }): string {
  return interpretPrintedBillDate(parsed.date_printed) ||
    interpretPrintedBillDate(parsed.date) ||
    formatDate(parsed.date) ||
    formatDate(new Date()) ||
    "";
}

function normalizeUserName(v: unknown): string {
  return String(v || "").toLowerCase().trim();
}

function normalizeWhitespace(v: unknown): string {
  return String(v || "").replace(/\s+/g, " ").trim();
}

function normalizeItemDescription(raw: unknown): string {
  let original = normalizeWhitespace(raw);
  if (!original) return "";
  let text = original;
  text = text.replace(/^\d+\s*(?:x|×)?\s+/i, "");
  text = text.replace(/\s*\(\d+\)\s*$/, "");
  const atIdx = text.search(/\s+@\s*[€$£]?\s*\d/i);
  if (atIdx >= 0) text = text.substring(0, atIdx);
  const xIdx = text.search(/\s+x\s*\d+\b/i);
  if (xIdx >= 0) text = text.substring(0, xIdx);
  text = text.replace(
    /\s+[€$£]\s*\d+(?:[.,]\d+)?(?:\s+[€$£]\s*\d+(?:[.,]\d+)?)?\s*$/,
    "",
  );
  text = normalizeWhitespace(text.replace(/[-,:;]+$/, ""));
  return text || original;
}

function itemGroupKey(
  description: string,
  unitPrice: number,
  category: string,
): string {
  const descKey = normalizeWhitespace(description).toLowerCase();
  const unitCents = Math.round((Number(unitPrice) || 0) * 100);
  const catKey = normalizeWhitespace(category).toLowerCase();
  return `${descKey}|${catKey}|${unitCents}`;
}

function formatQuantityLabel(portions: number, portionCount: number): string {
  let p = Math.round(Number(portions));
  let d = Math.round(Number(portionCount));
  if (isNaN(p) || p < 0) p = 0;
  if (isNaN(d) || d < 1) d = 1;
  if (d === 1) {
    if (p <= 1) return "";
    return "x" + p;
  }
  return "x" + p + "/" + d;
}

function mapClaimRow(r: Record<string, unknown>, dateFallback?: string) {
  const portionCount = Math.max(
    1,
    parseInt(String(r.portion_count ?? r.portionCount ?? 1), 10) || 1,
  );
  const portionIndex = parseInt(
    String(r.portion_index ?? r.portionIndex ?? 0),
    10,
  );
  return {
    date: formatDate(r.bill_date) || dateFallback || null,
    userName: String(r.user_name || r.userName || ""),
    rowIndex: Number(r.row_index ?? r.rowIndex) || 0,
    unitIndex: Number(r.unit_index ?? r.unitIndex) || 0,
    portionCount,
    portionIndex: isNaN(portionIndex) ? 0 : portionIndex,
  };
}

type ClaimSubmitEntry = {
  rowIndex: number;
  unitIndex: number;
  portionCount?: number;
  portions?: number[];
};

type ClaimRow = {
  date?: string | null;
  userName: string;
  rowIndex: number;
  unitIndex: number;
  portionCount: number;
  portionIndex: number;
};

type ResolvedClaimRow = {
  rowIndex: number;
  unitIndex: number;
  portionCount: number;
  portionIndex: number;
};

async function getDatesWithBills(sb: ReturnType<typeof createClient>) {
  const data = await selectAllRows<{ bill_date: string; open: boolean }>(() =>
    sb.from("bills").select("bill_date, open").not("open", "is", null)
      .order("bill_date", { ascending: true })
  );
  return data.map((r) => ({
    date: formatDate(r.bill_date),
    open: r.open === true,
  })).filter((r: { date: string | null }) => !!r.date);
}

async function getBillMetaForDate(
  sb: ReturnType<typeof createClient>,
  dateStr: string,
) {
  const { data, error } = await sb.from("bills").select(
    "bill_date, open, total_paid, image_path, image_mime",
  ).eq("bill_date", dateStr).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) {
    return {
      billImageId: null,
      open: false,
      totalPaid: null,
      inFlight: false,
      imageMime: null,
    };
  }
  const o = data.open;
  return {
    billImageId: data.image_path || null,
    open: o === true,
    totalPaid: data.total_paid != null ? Number(data.total_paid) : null,
    inFlight: o === null,
    imageMime: data.image_mime || null,
  };
}

async function getBillForDate(sb: ReturnType<typeof createClient>, date: string) {
  const dateStr = formatDate(date);
  if (!dateStr) return { items: [], metadata: { billImageUrl: null, totalPaid: null } };
  const { data, error } = await sb.from("bill_items").select(
    "row_index, category, description, quantity, unit_price, total_price",
  ).eq("bill_date", dateStr).order("row_index", { ascending: true });
  if (error) throw new Error(error.message);
  const meta = await getBillMetaForDate(sb, dateStr);
  return {
    items: (data || []).map((r: Record<string, unknown>) => ({
      rowIndex: Number(r.row_index) || 0,
      category: String(r.category || ""),
      description: String(r.description || ""),
      quantity: Number(r.quantity) || 0,
      unit_price: Number(r.unit_price) || 0,
      total_price: Number(r.total_price) || 0,
    })),
    metadata: {
      billImageUrl: meta.billImageId ? meta.billImageId : null,
      totalPaid: meta.totalPaid,
    },
  };
}

async function getClaimsForDate(sb: ReturnType<typeof createClient>, date: string) {
  const dateStr = formatDate(date);
  if (!dateStr) return [];
  const { data, error } = await sb.from("claims").select(
    "bill_date, user_name, row_index, unit_index, portion_count, portion_index",
  ).eq("bill_date", dateStr).order("id", { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map((r: Record<string, unknown>) => mapClaimRow(r, dateStr));
}

async function getConfigNames(sb: ReturnType<typeof createClient>) {
  const { data, error } = await sb.from("config_names").select("name").order("name");
  if (error) throw new Error(error.message);
  return (data || []).map((r: { name: string }) => r.name).filter(Boolean);
}

async function getProductIcons(sb: ReturnType<typeof createClient>) {
  const { data, error } = await sb.from("product_icons").select("product, image");
  if (error) throw new Error(error.message);
  return (data || []).map((r: { product: string; image: string }) => ({
    product: r.product,
    image: r.image,
  }));
}

async function getBillImage(sb: ReturnType<typeof createClient>, date: string) {
  const dateStr = formatDate(date);
  if (!dateStr) throw new Error("Invalid date");
  const meta = await getBillMetaForDate(sb, dateStr);
  if (!meta.billImageId) throw new Error("No bill image for this date");
  const { data, error } = await sb.storage.from(BUCKET).download(meta.billImageId);
  if (error || !data) throw new Error(error?.message || "Failed to load image");
  const bytes = new Uint8Array(await data.arrayBuffer());
  return {
    mimeType: meta.imageMime || data.type || "image/jpeg",
    base64: base64Encode(bytes),
  };
}

async function getAllBillsFull(sb: ReturnType<typeof createClient>) {
  const [billsData, metaData, claimsData] = await Promise.all([
    selectAllRows(() =>
      sb.from("bill_items").select(
        "bill_date, row_index, category, description, quantity, unit_price, total_price",
      ).order("bill_date", { ascending: true })
        .order("row_index", { ascending: true })
        .order("id", { ascending: true })
    ),
    selectAllRows(() =>
      sb.from("bills").select("bill_date, open")
        .order("bill_date", { ascending: true })
    ),
    selectAllRows(() =>
      sb.from("claims").select(
        "bill_date, user_name, row_index, unit_index, portion_count, portion_index",
      ).order("id", { ascending: true })
    ),
  ]);

  const itemsByDate: Record<string, Array<Record<string, unknown>>> = {};
  for (const row of billsData || []) {
    const d = formatDate((row as Record<string, unknown>).bill_date);
    if (!d) continue;
    if (!itemsByDate[d]) itemsByDate[d] = [];
    itemsByDate[d].push({
      rowIndex: Number((row as Record<string, unknown>).row_index) || 0,
      category: String((row as Record<string, unknown>).category || ""),
      description: String((row as Record<string, unknown>).description || ""),
      quantity: Number((row as Record<string, unknown>).quantity) || 0,
      unit_price: Number((row as Record<string, unknown>).unit_price) || 0,
      total_price: Number((row as Record<string, unknown>).total_price) || 0,
    });
  }

  const openByDate: Record<string, boolean | null> = {};
  for (const row of metaData || []) {
    const d = formatDate((row as Record<string, unknown>).bill_date);
    if (!d) continue;
    openByDate[d] = (row as Record<string, unknown>).open as boolean | null;
  }

  const claimsByDate: Record<string, Array<Record<string, unknown>>> = {};
  for (const row of claimsData || []) {
    const mapped = mapClaimRow(row as Record<string, unknown>);
    const d = mapped.date;
    if (!d) continue;
    if (!claimsByDate[d]) claimsByDate[d] = [];
    claimsByDate[d].push(mapped);
  }

  const dates = Object.keys(itemsByDate).sort();
  return {
    bills: dates.map((d) => ({
      date: d,
      open: openByDate[d] === true,
      inFlight: openByDate[d] === null,
      items: itemsByDate[d] || [],
      claims: claimsByDate[d] || [],
    })),
  };
}

async function getBillsSummary(sb: ReturnType<typeof createClient>) {
  const full = await getAllBillsFull(sb);
  const bills = (full.bills || []).map((b: Record<string, unknown>) => {
    const items = (b.items as Array<Record<string, unknown>>) || [];
    const claims = (b.claims as Array<Record<string, unknown>>) || [];
    const claimsBySlot: Record<string, Array<Record<string, unknown>>> = {};
    for (const c of claims) {
      const key = `${c.rowIndex}_${c.unitIndex}`;
      if (!claimsBySlot[key]) claimsBySlot[key] = [];
      claimsBySlot[key].push(c);
    }
    let allClaimed = items.length > 0;
    for (const it of items) {
      const qty = Number(it.quantity) || 0;
      for (let i = 0; i < qty; i++) {
        const slotClaims = claimsBySlot[`${it.rowIndex}_${i}`] || [];
        if (!slotClaims.length) {
          allClaimed = false;
          break;
        }
        const portionCount = Math.max(
          1,
          Number(slotClaims[0].portionCount) || 1,
        );
        if (slotClaims.length < portionCount) {
          allClaimed = false;
          break;
        }
      }
      if (!allClaimed) break;
    }
    return {
      date: b.date,
      open: b.open === true,
      inFlight: b.inFlight === true,
      hasClaims: claims.length > 0,
      allClaimed,
    };
  });
  return { bills };
}

async function getBillFull(sb: ReturnType<typeof createClient>, date: string) {
  const dateStr = formatDate(date);
  if (!dateStr) throw new Error("Invalid date");
  const billData = await getBillForDate(sb, dateStr);
  const claimsData = await getClaimsForDate(sb, dateStr);
  const meta = await getBillMetaForDate(sb, dateStr);
  return {
    date: dateStr,
    open: meta.open === true,
    inFlight: meta.inFlight === true,
    totalPaid: meta.totalPaid,
    items: billData.items || [],
    claims: claimsData || [],
  };
}

function parseGeminiBillJson(text: string) {
  const cleaned = String(text).replace(/```json\s*/g, "").replace(/```\s*/g, "")
    .trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("Could not parse model response");
  const parsed = JSON.parse(match[0]) as {
    date?: string;
    date_printed?: string;
    items?: Array<Record<string, unknown>>;
  };
  if (!Array.isArray(parsed.items)) parsed.items = [];
  parsed.date = resolveScannedBillDate(parsed);
  return parsed;
}

function sumBillItemsTotals(items: Array<Record<string, unknown>>) {
  return (items || []).reduce((sum, it) => {
    const tp = Number(it.total_price);
    if (!isNaN(tp)) return sum + tp;
    const up = Number(it.unit_price) || 0;
    const q = Number(it.quantity) || 1;
    return sum + (up * q);
  }, 0);
}

async function analyzeBillImage(
  sb: ReturnType<typeof createClient>,
  body: Record<string, unknown>,
) {
  const base64 = String(body.base64 || "").replace(/\s/g, "");
  const mimeType = String(body.mimeType || "image/jpeg");
  if (!base64) throw new Error("Missing image data");
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) throw new Error("GEMINI_API_KEY not set");

  let modelId = GEMINI_BILL_DEFAULT_MODEL;
  const requested = String(body.geminiModel || "");
  if (requested && GEMINI_BILL_ALLOWED_MODELS[requested]) modelId = requested;

  const prompt =
    'Analyze this receipt/bill image and extract all line items. Return ONLY valid JSON (no markdown, no code blocks) with this exact structure: {"date":"YYYY-MM-DD","date_printed":"the date exactly as printed","items":[{"category":"Food" or "Fries" or "Drink","description":"item name","quantity":1,"unit_price":12.00,"total_price":12.00}]}. Use category "Food" for main dishes/sandwiches, "Fries" for fries/sides, "Drink" for beverages. Copy the printed date into date_printed without rearranging day and month. Set date from that printed date: if it names a month (for example 1-Mar-2023), use that month and day; if it is numeric and only one order is a real calendar date (for example 3/13/2023 is 13 March 2023, and 13/03/2023 is 13 March 2023), use that order; if both orders are real dates (for example 2-10-2026 or 02/10/26), prefer Irish day/month/year, so 2-10-2026 is 2 October 2026 and must be returned as 2026-10-02. A two-digit year is 20xx. If you cannot determine the date, use today in YYYY-MM-DD and set date_printed to an empty string.';
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${
      encodeURIComponent(apiKey)
    }`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{
        parts: [
          { inline_data: { mime_type: mimeType, data: base64 } },
          { text: prompt },
        ],
      }],
    }),
  });
  if (!response.ok) throw new Error("Gemini API error: " + response.status);
  const json = await response.json() as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text || "";
  if (!text) throw new Error("No extraction result from Gemini");

  const parsed = parseGeminiBillJson(text);
  const dateStr = String(parsed.date);
  const { data: existing, error: existingErr } = await sb.from("bills").select(
    "bill_date, open",
  ).eq("bill_date", dateStr).maybeSingle();
  if (existingErr) throw new Error(existingErr.message);
  if (existing && existing.open !== null) {
    throw new Error(
      "A bill already exists for " + dateStr +
        ". Delete it first if you want to replace it.",
    );
  }

  await sb.from("upload_jobs").delete().lt(
    "created_at",
    new Date(Date.now() - (24 * 60 * 60 * 1000)).toISOString(),
  );
  const jobId = crypto.randomUUID();
  const { error: insErr } = await sb.from("upload_jobs").insert({
    job_id: jobId,
    analysis: parsed,
  });
  if (insErr) throw new Error(insErr.message);
  return { jobId, date: dateStr, billTotal: sumBillItemsTotals(parsed.items || []) };
}

async function replaceBillItemsForDate(
  sb: ReturnType<typeof createClient>,
  dateStr: string,
  items: Array<Record<string, unknown>>,
) {
  const { error: delErr } = await sb.from("bill_items").delete().eq("bill_date", dateStr);
  if (delErr) throw new Error(delErr.message);
  if (!items.length) return;
  const rows = items.map((it, i) => {
    const quantity = parseInt(String(it.quantity), 10) || 1;
    const unitPrice = Number(it.unit_price) || 0;
    const totalPrice = !isNaN(Number(it.total_price))
      ? Number(it.total_price)
      : (unitPrice * quantity);
    return {
      bill_date: dateStr,
      row_index: i,
      category: String(it.category || "Drink"),
      description: String(it.description || ""),
      quantity,
      unit_price: unitPrice,
      total_price: totalPrice,
    };
  });
  const { error: insErr } = await sb.from("bill_items").insert(rows);
  if (insErr) throw new Error(insErr.message);
}

async function completeBillUpload(
  sb: ReturnType<typeof createClient>,
  body: Record<string, unknown>,
) {
  const jobId = String(body.jobId || "");
  if (!jobId) throw new Error("Missing jobId");
  const hasPaidAmount = body.paidAmount !== undefined && body.paidAmount !== null &&
    String(body.paidAmount).trim() !== "";
  const paidAmount = Number(body.paidAmount);
  if (hasPaidAmount && (isNaN(paidAmount) || paidAmount < 0)) {
    throw new Error("Invalid paidAmount");
  }

  const { data: stored, error: jobErr } = await sb.from("upload_jobs").select(
    "analysis",
  ).eq("job_id", jobId).maybeSingle();
  if (jobErr) throw new Error(jobErr.message);
  if (!stored) throw new Error("Analysis expired or invalid jobId");
  const analysis = stored.analysis as { date: string; items?: Array<Record<string, unknown>> };
  const dateStr = formatDate(analysis.date) || formatDate(new Date()) as string;
  const items = analysis.items || [];

  let imagePath: string | null = null;
  let imageMime: string | null = null;
  const base64 = String(body.base64 || "").replace(/\s/g, "");
  if (base64) {
    imagePath = `${IMAGE_PREFIX}${dateStr}-${Date.now()}.jpg`;
    imageMime = String(body.mimeType || "image/jpeg");
    const bytes = base64Decode(base64);
    const { error: upErr } = await sb.storage.from(BUCKET).upload(imagePath, bytes, {
      contentType: imageMime,
      upsert: true,
    });
    if (upErr) throw new Error(upErr.message);
  }

  const { data: existing, error: existingErr } = await sb.from("bills").select(
    "bill_date, open, image_path",
  ).eq("bill_date", dateStr).maybeSingle();
  if (existingErr) throw new Error(existingErr.message);

  if (!hasPaidAmount) {
    if (existing && existing.open !== null) {
      throw new Error(
        "A bill already exists for " + dateStr +
          ". Delete it first if you want to replace it.",
      );
    }
    if (existing?.image_path) {
      await sb.storage.from(BUCKET).remove([String(existing.image_path)]);
    }
    if (existing) {
      const { error: upMetaErr } = await sb.from("bills").update({
        image_path: imagePath || null,
        image_mime: imageMime || null,
        open: null,
        total_paid: null,
      }).eq("bill_date", dateStr);
      if (upMetaErr) throw new Error(upMetaErr.message);
    } else {
      const { error: insMetaErr } = await sb.from("bills").insert({
        bill_date: dateStr,
        image_path: imagePath || null,
        image_mime: imageMime || null,
        open: null,
        total_paid: null,
      });
      if (insMetaErr) throw new Error(insMetaErr.message);
    }
    await replaceBillItemsForDate(sb, dateStr, items);
  } else {
    if (existing) throw new Error("A bill already exists for " + dateStr + ".");
    const { error: insMetaErr } = await sb.from("bills").insert({
      bill_date: dateStr,
      image_path: imagePath || null,
      image_mime: imageMime || null,
      open: true,
      total_paid: paidAmount,
    });
    if (insMetaErr) throw new Error(insMetaErr.message);
    await replaceBillItemsForDate(sb, dateStr, items);
  }

  await sb.from("upload_jobs").delete().eq("job_id", jobId);
  const billTotal = sumBillItemsTotals(items);
  const tipAmount = hasPaidAmount ? Math.max(0, paidAmount - billTotal) : null;
  return {
    date: dateStr,
    billTotal,
    tipAmount,
    totalPaid: hasPaidAmount ? paidAmount : null,
  };
}

async function updateBillTotalPaid(
  sb: ReturnType<typeof createClient>,
  body: Record<string, unknown>,
) {
  const dateStr = formatDate(body.date);
  const paid = Number(body.totalPaid);
  if (!dateStr) throw new Error("Invalid date");
  if (isNaN(paid) || paid < 0) throw new Error("Invalid totalPaid");
  const bill = await getBillForDate(sb, dateStr);
  const billTotal = sumBillItemsTotals(bill.items || []);
  const tipAmount = Math.max(0, paid - billTotal);
  const { error } = await sb.from("bills").update({ total_paid: paid }).eq(
    "bill_date",
    dateStr,
  );
  if (error) throw new Error(error.message);
  return { date: dateStr, billTotal, tipAmount, totalPaid: paid };
}

async function setBillOpen(sb: ReturnType<typeof createClient>, body: Record<string, unknown>) {
  const dateStr = formatDate(body.date);
  if (!dateStr) throw new Error("Invalid date");
  const open = body.open === true;
  const { error } = await sb.from("bills").update({ open }).eq("bill_date", dateStr);
  if (error) throw new Error(error.message);
  return { ok: true, open };
}

async function deleteBill(sb: ReturnType<typeof createClient>, body: Record<string, unknown>) {
  const dateStr = formatDate(body.date);
  if (!dateStr) throw new Error("Invalid date");
  const claims = await getClaimsForDate(sb, dateStr);
  if (claims.length > 0) {
    throw new Error(
      "Cannot delete bill: some items are still claimed. Remove all claims first.",
    );
  }
  const meta = await getBillMetaForDate(sb, dateStr);
  if (meta.billImageId) {
    await sb.storage.from(BUCKET).remove([meta.billImageId]);
  }
  const { error } = await sb.from("bills").delete().eq("bill_date", dateStr);
  if (error) throw new Error(error.message);
  return { ok: true };
}

function normalizeSubmitEntry(cl: ClaimSubmitEntry): {
  rowIndex: number;
  unitIndex: number;
  portionCount: number;
  portions: number[];
  isShare: boolean;
} {
  const rowIndex = parseInt(String(cl.rowIndex), 10) || 0;
  const unitIndex = parseInt(String(cl.unitIndex), 10) || 0;
  const rawPortions = Array.isArray(cl.portions) ? cl.portions : null;
  const requestedCount = parseInt(String(cl.portionCount ?? 1), 10) || 1;
  if (rawPortions && rawPortions.length > 0) {
    const portionCount = Math.max(2, Math.min(10, requestedCount));
    const seen: Record<number, boolean> = {};
    const portions: number[] = [];
    for (const p of rawPortions) {
      const idx = parseInt(String(p), 10);
      if (isNaN(idx) || idx < 0 || idx >= portionCount) {
        throw new Error("Invalid portion index: " + p);
      }
      if (seen[idx]) continue;
      seen[idx] = true;
      portions.push(idx);
    }
    portions.sort((a, b) => a - b);
    if (!portions.length) {
      throw new Error("Share claim requires at least one portion");
    }
    return {
      rowIndex,
      unitIndex,
      portionCount,
      portions,
      isShare: true,
    };
  }
  return {
    rowIndex,
    unitIndex,
    portionCount: 1,
    portions: [0],
    isShare: false,
  };
}

function resolveClaimsSubmission(
  billItems: Array<{
    rowIndex: number;
    category: string;
    description: string;
    quantity: number;
    unit_price: number;
  }>,
  sheetClaims: ClaimRow[],
  userName: string,
  claims: ClaimSubmitEntry[],
): ResolvedClaimRow[] {
  const validSlots: Record<string, boolean> = {};
  const slotInfo: Record<string, { description: string; groupKey: string }> =
    {};
  const groupSlots: Record<string, string[]> = {};

  for (const bi of billItems) {
    const itemDesc = normalizeItemDescription(bi.description);
    const gk = itemGroupKey(itemDesc || "item", bi.unit_price, bi.category);
    const q = parseInt(String(bi.quantity), 10) || 0;
    for (let u = 0; u < q; u++) {
      const slotId = `${bi.rowIndex}_${u}`;
      validSlots[slotId] = true;
      slotInfo[slotId] = { description: itemDesc || "item", groupKey: gk };
      if (!groupSlots[gk]) groupSlots[gk] = [];
      groupSlots[gk].push(slotId);
    }
  }

  const normalized = claims.map(normalizeSubmitEntry);
  for (const c of normalized) {
    const key = `${c.rowIndex}_${c.unitIndex}`;
    if (!validSlots[key]) throw new Error("Invalid claim slot: " + key);
  }

  const userLower = normalizeUserName(userName);
  const othersBySlot: Record<string, ClaimRow[]> = {};
  const otherTakenFull: Record<string, boolean> = {};
  for (const row of sheetClaims) {
    if (normalizeUserName(row.userName) === userLower) continue;
    const slotId = `${row.rowIndex}_${row.unitIndex}`;
    if (!othersBySlot[slotId]) othersBySlot[slotId] = [];
    othersBySlot[slotId].push(row);
    if ((row.portionCount || 1) === 1) otherTakenFull[slotId] = true;
  }

  const resolvedFullSlots: Record<string, boolean> = {};
  const resolvedPortionKeys: Record<string, boolean> = {};
  const resolvedClaims: ResolvedClaimRow[] = [];

  for (const cl of normalized) {
    const requestedSlot = `${cl.rowIndex}_${cl.unitIndex}`;
    const requestedInfo = slotInfo[requestedSlot];
    const descriptionForError = requestedInfo?.description || "item";

    if (cl.isShare) {
      const others = othersBySlot[requestedSlot] || [];
      if (otherTakenFull[requestedSlot]) {
        throw new Error(
          "Another person has claimed the " + descriptionForError +
            ". Please refresh and try again.",
        );
      }
      if (others.length) {
        const existingCount = others[0].portionCount || 1;
        if (existingCount === 1) {
          throw new Error(
            "Another person has claimed the " + descriptionForError +
              ". Please refresh and try again.",
          );
        }
        if (existingCount !== cl.portionCount) {
          throw new Error(
            "Portion count for " + descriptionForError +
              " is locked at " + existingCount +
              ". Please refresh and try again.",
          );
        }
        for (const o of others) {
          const pk = `${requestedSlot}_${o.portionIndex}`;
          if (cl.portions.indexOf(o.portionIndex) >= 0) {
            throw new Error(
              "Another person has claimed a portion of the " +
                descriptionForError +
                ". Please refresh and try again.",
            );
          }
          resolvedPortionKeys[pk] = true;
        }
      }
      for (const p of cl.portions) {
        const pk = `${requestedSlot}_${p}`;
        if (resolvedPortionKeys[pk] || resolvedFullSlots[requestedSlot]) {
          throw new Error(
            "Another person has claimed a portion of the " +
              descriptionForError +
              ". Please refresh and try again.",
          );
        }
        resolvedPortionKeys[pk] = true;
        resolvedClaims.push({
          rowIndex: cl.rowIndex,
          unitIndex: cl.unitIndex,
          portionCount: cl.portionCount,
          portionIndex: p,
        });
      }
      continue;
    }

    let chosenSlot = requestedSlot;
    const slotBlocked = (slotId: string) => {
      if (resolvedFullSlots[slotId]) return true;
      const others = othersBySlot[slotId] || [];
      if (others.length) return true;
      for (let i = 0; i < 10; i++) {
        if (resolvedPortionKeys[`${slotId}_${i}`]) return true;
      }
      return false;
    };
    if (slotBlocked(chosenSlot)) {
      const candidates = requestedInfo
        ? groupSlots[requestedInfo.groupKey] || []
        : [];
      chosenSlot = "";
      for (const candidate of candidates) {
        if (slotBlocked(candidate)) continue;
        chosenSlot = candidate;
        break;
      }
      if (!chosenSlot) {
        throw new Error(
          "Another person has claimed the " + descriptionForError +
            ". Please refresh and try again.",
        );
      }
    }
    resolvedFullSlots[chosenSlot] = true;
    const split = chosenSlot.split("_");
    resolvedClaims.push({
      rowIndex: parseInt(split[0], 10) || 0,
      unitIndex: parseInt(split[1], 10) || 0,
      portionCount: 1,
      portionIndex: 0,
    });
  }

  return resolvedClaims;
}

async function submitClaims(sb: ReturnType<typeof createClient>, body: Record<string, unknown>) {
  const dateStr = formatDate(body.date);
  const userName = String(body.userName || "");
  const claims = Array.isArray(body.claims)
    ? body.claims as ClaimSubmitEntry[]
    : [];
  if (!dateStr || !userName) throw new Error("Missing date or userName");

  const dbUrl = Deno.env.get("SUPABASE_DB_URL");
  if (!dbUrl) {
    throw new Error(
      "SUPABASE_DB_URL must be set for transactional submitClaims",
    );
  }
  const client = new Client(dbUrl);
  await client.connect();
  let resolvedCount = 0;
  try {
    await client.queryArray`BEGIN`;
    await client.queryArray`SELECT pg_advisory_xact_lock(hashtext(${dateStr}))`;
    const itemsRes = await client.queryObject<{
      row_index: number;
      category: string;
      description: string;
      quantity: number;
      unit_price: number;
    }>`
      SELECT row_index, category, description, quantity, unit_price
      FROM "theConfessional".bill_items
      WHERE bill_date = ${dateStr}::date
      ORDER BY row_index
    `;
    const claimsRes = await client.queryObject<{
      user_name: string;
      row_index: number;
      unit_index: number;
      portion_count: number;
      portion_index: number;
    }>`
      SELECT user_name, row_index, unit_index, portion_count, portion_index
      FROM "theConfessional".claims
      WHERE bill_date = ${dateStr}::date
    `;
    const billItemsForResolve = (itemsRes.rows || []).map((r) => ({
      rowIndex: Number(r.row_index) || 0,
      category: String(r.category || ""),
      description: normalizeItemDescription(String(r.description || "")),
      quantity: Number(r.quantity) || 0,
      unit_price: Number(r.unit_price) || 0,
    }));
    const sheetClaims: ClaimRow[] = (claimsRes.rows || []).map((r) => ({
      date: dateStr,
      userName: String(r.user_name || ""),
      rowIndex: Number(r.row_index) || 0,
      unitIndex: Number(r.unit_index) || 0,
      portionCount: Math.max(1, Number(r.portion_count) || 1),
      portionIndex: Number(r.portion_index) || 0,
    }));
    const resolved = resolveClaimsSubmission(
      billItemsForResolve,
      sheetClaims,
      userName,
      claims,
    );
    resolvedCount = resolved.length;
    const userNorm = normalizeUserName(userName);
    await client.queryObject`
      DELETE FROM "theConfessional".claims
      WHERE bill_date = ${dateStr}::date
      AND lower(trim(user_name)) = ${userNorm}
    `;
    for (const c of resolved) {
      await client.queryObject`
        INSERT INTO "theConfessional".claims (
          bill_date, user_name, row_index, unit_index, portion_count, portion_index
        )
        VALUES (
          ${dateStr}::date, ${userName}, ${c.rowIndex}, ${c.unitIndex},
          ${c.portionCount}, ${c.portionIndex}
        )
      `;
    }
    await client.queryArray`COMMIT`;
  } catch (e) {
    await client.queryArray`ROLLBACK`;
    throw e;
  } finally {
    await client.end();
  }
  const updatedClaims = await getClaimsForDate(sb, dateStr);
  return { ok: true, count: resolvedCount, claims: updatedClaims };
}

type FinBillItem = {
  rowIndex: number;
  category: string;
  description: string;
  quantity: number;
  unit_price: number;
  total_price: number;
};

type FinClaim = {
  userName: string;
  rowIndex: number;
  unitIndex: number;
  portionCount: number;
  portionIndex: number;
};

type FinBill = {
  date: string;
  totalPaid: number | null;
  items: FinBillItem[];
  claims: FinClaim[];
};

type FinPayment = {
  id: number;
  paymentDate: string;
  userName: string;
  amount: number;
};

type CategoryCol = { items: string; amount: number };

type UserBillSnapshot = {
  food: CategoryCol;
  extras: CategoryCol;
  drinks: CategoryCol;
  total: number;
  dueWithTip: number;
  carryForward: number;
  paid: number;
  owed: number;
};

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function exportCategory(cat: string): "food" | "fries" | "drinks" {
  const c = (cat || "").toLowerCase();
  if (c.includes("food")) return "food";
  if (c.includes("fries")) return "fries";
  return "drinks";
}

/** e.g. count=4, "Pt Coors" -> "4 Pt Coors"; fractional -> "1/2 Pt Coors" */
function formatDrinkLabel(count: number, description: string): string {
  const name = String(description || "").trim();
  const rounded = Math.round(count * 1000) / 1000;
  if (Math.abs(rounded - Math.round(rounded)) < 0.001) {
    return Math.round(rounded) + " " + name;
  }
  for (let d = 2; d <= 10; d++) {
    const p = Math.round(rounded * d);
    if (Math.abs(p / d - rounded) < 0.001) {
      return p + "/" + d + " " + name;
    }
  }
  return rounded + " " + name;
}

function resolveCanonicalName(name: string, configNames: string[]): string {
  const trimmed = String(name || "").trim();
  if (!trimmed) return trimmed;
  const norm = normalizeUserName(trimmed);
  for (const n of configNames) {
    if (normalizeUserName(n) === norm) return n;
  }
  return trimmed;
}

function analyzeBillForFinancial(bill: FinBill) {
  const claimsBySlot: Record<string, FinClaim[]> = {};
  for (const c of bill.claims) {
    const key = `${c.rowIndex}_${c.unitIndex}`;
    if (!claimsBySlot[key]) claimsBySlot[key] = [];
    claimsBySlot[key].push(c);
  }
  const byUser: Record<string, {
    food: { descs: string[]; amount: number };
    fries: { descs: string[]; amount: number };
    drinks: Record<string, { count: number; unitPrice: number }>;
    total: number;
  }> = {};

  for (const item of bill.items) {
    const qty = Number(item.quantity) || 0;
    const unitPrice = Number(item.unit_price) || 0;
    const exportCat = exportCategory(item.category);
    for (let u = 0; u < qty; u++) {
      const slotClaims = claimsBySlot[`${item.rowIndex}_${u}`] || [];
      if (!slotClaims.length) continue;
      const portionCount = Math.max(1, slotClaims[0].portionCount || 1);
      const portionsByUser: Record<string, number> = {};
      for (const c of slotClaims) {
        const nm = String(c.userName || "").trim();
        if (!nm) continue;
        portionsByUser[nm] = (portionsByUser[nm] || 0) + 1;
      }
      for (const name of Object.keys(portionsByUser)) {
        const parts = portionsByUser[name];
        const shareAmount = roundMoney((parts / portionCount) * unitPrice);
        if (!byUser[name]) {
          byUser[name] = {
            food: { descs: [], amount: 0 },
            fries: { descs: [], amount: 0 },
            drinks: {},
            total: 0,
          };
        }
        byUser[name].total = roundMoney(byUser[name].total + shareAmount);
        const qtyLabel = formatQuantityLabel(parts, portionCount);
        const labeled = qtyLabel
          ? String(item.description || "").trim() + " " + qtyLabel
          : String(item.description || "").trim();
        if (exportCat === "food") {
          byUser[name].food.descs.push(labeled || item.description);
          byUser[name].food.amount = roundMoney(
            byUser[name].food.amount + shareAmount,
          );
        } else if (exportCat === "fries") {
          byUser[name].fries.descs.push(labeled || item.description);
          byUser[name].fries.amount = roundMoney(
            byUser[name].fries.amount + shareAmount,
          );
        } else {
          const key = item.description;
          if (!byUser[name].drinks[key]) {
            byUser[name].drinks[key] = { count: 0, unitPrice };
          }
          byUser[name].drinks[key].count += parts / portionCount;
        }
      }
    }
  }

  const billTotal = bill.items.reduce(
    (s, it) => s + (Number(it.total_price) || 0),
    0,
  );
  const totalPaid = bill.totalPaid != null ? Number(bill.totalPaid) : null;
  const tipAmount = (totalPaid != null && billTotal > 0 && totalPaid > billTotal)
    ? roundMoney(totalPaid - billTotal)
    : 0;

  const userRows: Record<string, {
    food: CategoryCol;
    extras: CategoryCol;
    drinks: CategoryCol;
    total: number;
    dueWithTip: number;
  }> = {};

  for (const userName of Object.keys(byUser)) {
    const data = byUser[userName];
    const drinkKeys = Object.keys(data.drinks);
    const drinkLabels: string[] = [];
    let drinkAmount = 0;
    for (const dk of drinkKeys) {
      const d = data.drinks[dk];
      drinkLabels.push(formatDrinkLabel(d.count, dk));
      drinkAmount = roundMoney(drinkAmount + d.unitPrice * d.count);
    }
    const userTotal = data.total;
    const share = billTotal > 0 ? userTotal / billTotal : 0;
    userRows[userName] = {
      food: { items: data.food.descs.join(", "), amount: data.food.amount },
      extras: { items: data.fries.descs.join(", "), amount: data.fries.amount },
      drinks: { items: drinkLabels.join(", "), amount: drinkAmount },
      total: userTotal,
      dueWithTip: roundMoney(userTotal + tipAmount * share),
    };
  }

  return { billTotal, tipAmount, totalPaid, userRows };
}

const FINANCIAL_GUEST_JOHN = "John";

function isJohnGuestName(name: string): boolean {
  return normalizeUserName(name) === normalizeUserName(FINANCIAL_GUEST_JOHN);
}

function findBillShareForUser(
  analysis: ReturnType<typeof analyzeBillForFinancial>,
  targetName: string,
) {
  let share = analysis.userRows[targetName];
  if (!share) {
    for (const rawName of Object.keys(analysis.userRows)) {
      if (normalizeUserName(rawName) === normalizeUserName(targetName)) {
        share = analysis.userRows[rawName];
        break;
      }
    }
  }
  if (!share || share.total <= 0) return null;
  return share;
}

function findJohnBillShare(
  analysis: ReturnType<typeof analyzeBillForFinancial>,
) {
  return findBillShareForUser(analysis, FINANCIAL_GUEST_JOHN);
}

function findFinancialBillShare(
  analysis: ReturnType<typeof analyzeBillForFinancial>,
  userName: string,
  financialNames: string[],
) {
  let share = analysis.userRows[userName];
  if (!share) {
    for (const rawName of Object.keys(analysis.userRows)) {
      if (resolveFinancialName(rawName, financialNames) === userName) {
        share = analysis.userRows[rawName];
        break;
      }
    }
  }
  if (!share || share.total <= 0) return null;
  return share;
}

type OpeningBalanceUser = {
  userName: string;
  balance: number;
  displayOrder: number;
};

type OpeningBalancesConfig = {
  asOfDate: string;
  billStartDate: string;
  users: OpeningBalanceUser[];
};

function resolveFinancialName(
  name: string,
  financialNames: string[],
): string | null {
  const trimmed = String(name || "").trim();
  if (!trimmed) return null;
  const norm = normalizeUserName(trimmed);
  for (const n of financialNames) {
    if (normalizeUserName(n) === norm) return n;
  }
  return null;
}

/** Claim/payment names that are not standard ledger accounts (excluding John). */
function collectGuestNames(
  bills: FinBill[],
  payments: FinPayment[],
  financialNames: string[],
): string[] {
  const normToDisplay: Record<string, string> = {};
  const addName = (raw: string) => {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return;
    if (resolveFinancialName(trimmed, financialNames)) return;
    if (isJohnGuestName(trimmed)) return;
    const norm = normalizeUserName(trimmed);
    if (!normToDisplay[norm]) normToDisplay[norm] = trimmed;
  };
  for (const bill of bills) {
    for (const claim of bill.claims) addName(claim.userName);
  }
  for (const payment of payments) addName(payment.userName);
  return Object.values(normToDisplay).sort((a, b) => a.localeCompare(b));
}

function resolveGuestName(
  name: string,
  guestNames: string[],
): string | null {
  const trimmed = String(name || "").trim();
  if (!trimmed) return null;
  const norm = normalizeUserName(trimmed);
  for (const guestName of guestNames) {
    if (normalizeUserName(guestName) === norm) return guestName;
  }
  return null;
}

function resolveLedgerName(
  name: string,
  financialNames: string[],
  guestNames: string[],
): string | null {
  return resolveFinancialName(name, financialNames) ||
    resolveGuestName(name, guestNames);
}

function billStartDateFromAsOf(asOfDate: string): string {
  const d = new Date(asOfDate + "T12:00:00");
  d.setDate(d.getDate() + 1);
  return formatDate(d) as string;
}

/** Normalise to YYYY-MM-DD for reliable lexicographic date ordering. */
function normalizeIsoDate(v: unknown): string {
  return formatDate(v) || String(v || "");
}

function compareStatementEventsDesc(
  a: { date: string; type: string },
  b: { date: string; type: string },
): number {
  const da = normalizeIsoDate(a.date);
  const db = normalizeIsoDate(b.date);
  if (da !== db) return db.localeCompare(da);
  const typeOrder: Record<string, number> = {
    payment: 0,
    bill: 1,
    opening: 2,
  };
  return (typeOrder[a.type] ?? 9) - (typeOrder[b.type] ?? 9);
}

function getOpeningBalanceForUser(
  opening: OpeningBalancesConfig,
  userName: string,
): number {
  const user = opening.users.find((u) => u.userName === userName);
  return user ? roundMoney(user.balance) : 0;
}

function buildClassicOwedByBillDate(
  billDates: string[],
  billSnapshots: Record<string, Record<string, UserBillSnapshot>>,
  opening: OpeningBalancesConfig,
  payments: FinPayment[],
  userName: string,
  financialNames: string[],
  guestNames: string[],
): Record<string, number> {
  const byDate: Record<string, number> = {};
  let prevOwed = getOpeningBalanceForUser(opening, userName);

  for (let i = 0; i < billDates.length; i++) {
    const billDate = billDates[i];
    const nextBillDate = i < billDates.length - 1 ? billDates[i + 1] : null;
    const snap = billSnapshots[billDate]?.[userName];
    if (!snap) continue;
    const paid = sumPaymentsInBillWindow(
      payments,
      userName,
      billDate,
      nextBillDate,
      financialNames,
      guestNames,
    );
    const owed = roundMoney(prevOwed + snap.dueWithTip - paid);
    byDate[billDate] = owed;
    prevOwed = owed;
  }
  return byDate;
}

function getCarryForwardFromPrevBill(
  prevBillDate: string | null,
  classicOwedByDate: Record<string, number>,
  opening: OpeningBalancesConfig,
  userName: string,
): number {
  if (prevBillDate && classicOwedByDate[prevBillDate] != null) {
    return classicOwedByDate[prevBillDate];
  }
  return getOpeningBalanceForUser(opening, userName);
}

function sumPaymentsInBillWindow(
  payments: FinPayment[],
  userName: string,
  billDate: string,
  nextBillDate: string | null,
  financialNames: string[],
  guestNames: string[],
): number {
  let sum = 0;
  for (const p of payments) {
    const canon = resolveLedgerName(p.userName, financialNames, guestNames);
    if (canon !== userName) continue;
    const payDate = normalizeIsoDate(p.paymentDate);
    if (payDate.localeCompare(billDate) < 0) continue;
    if (nextBillDate && payDate.localeCompare(nextBillDate) >= 0) continue;
    sum = roundMoney(sum + p.amount);
  }
  return sum;
}

function buildClassicViewAmounts(
  snap: UserBillSnapshot,
  prevBillDate: string | null,
  billDate: string,
  nextBillDate: string | null,
  classicOwedByDate: Record<string, number>,
  opening: OpeningBalancesConfig,
  payments: FinPayment[],
  userName: string,
  financialNames: string[],
  guestNames: string[],
) {
  const carryForward = getCarryForwardFromPrevBill(
    prevBillDate,
    classicOwedByDate,
    opening,
    userName,
  );
  const paid = sumPaymentsInBillWindow(
    payments,
    userName,
    billDate,
    nextBillDate,
    financialNames,
    guestNames,
  );
  const owed = roundMoney(carryForward + snap.dueWithTip - paid);
  return { carryForward, paid, owed };
}

function buildFinancialLedger(
  bills: FinBill[],
  payments: FinPayment[],
  opening: OpeningBalancesConfig,
) {
  const financialNames = opening.users
    .slice()
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map((u) => u.userName);

  const guestNames = collectGuestNames(bills, payments, financialNames);
  const ledgerNames = [...financialNames, ...guestNames];

  const balances: Record<string, number> = {};
  for (const u of opening.users) {
    balances[u.userName] = roundMoney(u.balance);
  }
  for (const guestName of guestNames) {
    balances[guestName] = 0;
  }

  const settled = bills
    .filter((b) =>
      b.totalPaid != null && b.date.localeCompare(opening.billStartDate) >= 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  const billSnapshots: Record<string, Record<string, UserBillSnapshot>> = {};
  const billsByDate: Record<string, FinBill> = {};
  for (const b of settled) billsByDate[b.date] = b;

  const paymentsByDate: Record<string, FinPayment[]> = {};
  for (const p of payments) {
    const canon = resolveLedgerName(p.userName, financialNames, guestNames);
    if (!canon) continue;
    if (!paymentsByDate[p.paymentDate]) paymentsByDate[p.paymentDate] = [];
    paymentsByDate[p.paymentDate].push({ ...p, userName: canon });
  }

  const dateSet = new Set<string>();
  for (const b of settled) dateSet.add(b.date);
  for (const p of payments) {
    if (resolveLedgerName(p.userName, financialNames, guestNames)) {
      dateSet.add(p.paymentDate);
    }
  }
  const dates = Array.from(dateSet).sort();

  const userLatestBillDue: Record<string, { date: string; due: number }> = {};
  const orderedNames = financialNames;

  for (const date of dates) {
    const bill = billsByDate[date];
    if (bill) {
      const analysis = analyzeBillForFinancial(bill);
      billSnapshots[bill.date] = {};

      for (const userName of ledgerNames) {
        const isGuest = guestNames.includes(userName);
        const share = isGuest
          ? findBillShareForUser(analysis, userName)
          : findFinancialBillShare(analysis, userName, financialNames);
        const cf = roundMoney(balances[userName] || 0);
        const due = share ? share.dueWithTip : 0;
        if (due > 0) {
          userLatestBillDue[userName] = { date: bill.date, due };
        }
        balances[userName] = roundMoney(cf + due);
        billSnapshots[bill.date][userName] = {
          food: share ? share.food : { items: "", amount: 0 },
          extras: share ? share.extras : { items: "", amount: 0 },
          drinks: share ? share.drinks : { items: "", amount: 0 },
          total: share ? share.total : 0,
          dueWithTip: due,
          carryForward: cf,
          paid: 0,
          owed: 0,
        };
      }
    }

    const dayPayments = paymentsByDate[date] || [];
    for (const p of dayPayments) {
      const name = p.userName;
      balances[name] = roundMoney((balances[name] || 0) - p.amount);
    }

    if (bill && billSnapshots[bill.date]) {
      for (const userName of ledgerNames) {
        if (billSnapshots[bill.date][userName]) {
          billSnapshots[bill.date][userName].owed = roundMoney(
            balances[userName] || 0,
          );
        }
      }
    }
  }

  const latestBill = settled.length ? settled[settled.length - 1] : null;
  return {
    balances,
    orderedNames,
    guestNames,
    ledgerNames,
    billSnapshots,
    latestBill,
    userLatestBillDue,
    opening,
  };
}

async function loadFinancialBills(sb: ReturnType<typeof createClient>): Promise<FinBill[]> {
  const [full, metaData] = await Promise.all([
    getAllBillsFull(sb),
    selectAllRows(() =>
      sb.from("bills").select("bill_date, total_paid")
        .order("bill_date", { ascending: true })
    ),
  ]);
  const paidByDate: Record<string, number | null> = {};
  for (const row of metaData || []) {
    const d = formatDate((row as { bill_date: string }).bill_date);
    if (!d) continue;
    const tp = (row as { total_paid: number | null }).total_paid;
    paidByDate[d] = tp != null ? Number(tp) : null;
  }
  return (full.bills || []).map((b: Record<string, unknown>) => ({
    date: String(b.date),
    totalPaid: paidByDate[String(b.date)] ?? null,
    items: (b.items as FinBillItem[]) || [],
    claims: ((b.claims as Array<Record<string, unknown>>) || []).map((c) => ({
      userName: String(c.userName || ""),
      rowIndex: Number(c.rowIndex) || 0,
      unitIndex: Number(c.unitIndex) || 0,
      portionCount: Math.max(1, Number(c.portionCount) || 1),
      portionIndex: Number(c.portionIndex) || 0,
    })),
  }));
}

async function loadOpeningBalances(
  sb: ReturnType<typeof createClient>,
): Promise<OpeningBalancesConfig> {
  const { data, error } = await sb.from("opening_balances").select(
    "user_name, as_of_date, balance, display_order",
  ).order("display_order", { ascending: true });
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) {
    throw new Error("Opening balances not configured");
  }
  const asOfDate = formatDate(
    (data[0] as { as_of_date: string }).as_of_date,
  ) as string;
  return {
    asOfDate,
    billStartDate: billStartDateFromAsOf(asOfDate),
    users: (data as Array<{
      user_name: string;
      balance: number;
      display_order: number;
    }>).map((r) => ({
      userName: String(r.user_name || "").trim(),
      balance: roundMoney(Number(r.balance) || 0),
      displayOrder: Number(r.display_order) || 0,
    })),
  };
}

async function loadPayments(sb: ReturnType<typeof createClient>): Promise<FinPayment[]> {
  const data = await selectAllRows<{ id: number; payment_date: string; user_name: string; amount: number }>(() =>
    sb.from("payments").select("id, payment_date, user_name, amount")
      .order("payment_date", { ascending: true })
      .order("id", { ascending: true })
  );
  return data.map((r: { id: number; payment_date: string; user_name: string; amount: number }) => ({
    id: Number(r.id),
    paymentDate: formatDate(r.payment_date) as string,
    userName: String(r.user_name || "").trim(),
    amount: roundMoney(Number(r.amount) || 0),
  })).filter((p: FinPayment) => !!p.id && !!p.paymentDate && p.userName && p.amount > 0);
}

async function getFinancialOverview(
  sb: ReturnType<typeof createClient>,
  billDateParam?: string | null,
) {
  const [bills, payments, opening] = await Promise.all([
    loadFinancialBills(sb),
    loadPayments(sb),
    loadOpeningBalances(sb),
  ]);
  const ledger = buildFinancialLedger(bills, payments, opening);
  const latestBill = ledger.latestBill;
  if (!latestBill) {
    return {
      billDate: null,
      prevBillDate: null,
      nextBillDate: null,
      isLatest: true,
      openingAsOf: opening.asOfDate,
      rows: opening.users
        .slice()
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .map((u) => ({
          userName: u.userName,
          food: { items: "", amount: 0 },
          extras: { items: "", amount: 0 },
          drinks: { items: "", amount: 0 },
          total: 0,
          dueWithTip: 0,
          carryForward: u.balance,
          paid: 0,
          owed: u.balance,
        })),
      footer: null,
      balances: ledger.orderedNames.map((n) => ({
        userName: n,
        balance: roundMoney(ledger.balances[n] || 0),
      })),
    };
  }

  const billDates = Object.keys(ledger.billSnapshots).sort();
  let targetDate = billDateParam ? formatDate(billDateParam) : latestBill.date;
  if (!targetDate || !ledger.billSnapshots[targetDate]) {
    targetDate = latestBill.date;
  }
  const targetIdx = billDates.indexOf(targetDate);
  const prevBillDate = targetIdx > 0 ? billDates[targetIdx - 1] : null;
  const nextBillDate = targetIdx >= 0 && targetIdx < billDates.length - 1
    ? billDates[targetIdx + 1]
    : null;
  const isLatest = targetDate === billDates[billDates.length - 1];

  const targetBill = bills.find((b) => b.date === targetDate) || latestBill;
  const analysis = analyzeBillForFinancial(targetBill);
  const snapshots = ledger.billSnapshots[targetDate] || {};
  const financialNames = opening.users.map((u) => u.userName);
  const emptySnap: UserBillSnapshot = {
    food: { items: "", amount: 0 },
    extras: { items: "", amount: 0 },
    drinks: { items: "", amount: 0 },
    total: 0,
    dueWithTip: 0,
    carryForward: 0,
    paid: 0,
    owed: 0,
  };

  const classicOwedByUser: Record<string, Record<string, number>> = {};
  const allLedgerNames = [...ledger.orderedNames, ...ledger.guestNames];
  for (let u = 0; u < allLedgerNames.length; u++) {
    const ledgerName = allLedgerNames[u];
    classicOwedByUser[ledgerName] = buildClassicOwedByBillDate(
      billDates,
      ledger.billSnapshots,
      opening,
      payments,
      ledgerName,
      financialNames,
      ledger.guestNames,
    );
  }

  const rows = ledger.orderedNames.map((userName) => {
    const snap = snapshots[userName] || emptySnap;
    const amounts = buildClassicViewAmounts(
      snap,
      prevBillDate,
      targetDate,
      nextBillDate,
      classicOwedByUser[userName] || {},
      opening,
      payments,
      userName,
      financialNames,
      ledger.guestNames,
    );
    return {
      userName,
      food: snap.food,
      extras: snap.extras,
      drinks: snap.drinks,
      total: snap.total,
      dueWithTip: snap.dueWithTip,
      carryForward: amounts.carryForward,
      paid: amounts.paid,
      owed: amounts.owed,
    };
  });

  for (const guestName of ledger.guestNames) {
    const snap = snapshots[guestName];
    if (!snap) continue;
    const amounts = buildClassicViewAmounts(
      snap,
      prevBillDate,
      targetDate,
      nextBillDate,
      classicOwedByUser[guestName] || {},
      opening,
      payments,
      guestName,
      financialNames,
      ledger.guestNames,
    );
    const hasActivity = snap.dueWithTip !== 0 || amounts.carryForward !== 0 ||
      amounts.paid !== 0 || amounts.owed !== 0;
    if (!hasActivity) continue;
    rows.push({
      userName: guestName,
      food: snap.food,
      extras: snap.extras,
      drinks: snap.drinks,
      total: snap.total,
      dueWithTip: snap.dueWithTip,
      carryForward: amounts.carryForward,
      paid: amounts.paid,
      owed: amounts.owed,
    });
  }

  const johnShare = findJohnBillShare(analysis);
  if (johnShare) {
    rows.unshift({
      userName: FINANCIAL_GUEST_JOHN,
      food: johnShare.food,
      extras: johnShare.extras,
      drinks: johnShare.drinks,
      total: johnShare.total,
      dueWithTip: johnShare.dueWithTip,
      carryForward: null,
      paid: null,
      owed: null,
      guestRow: true,
    });
  }

  let footerFood = 0;
  let footerExtras = 0;
  let footerDrinks = 0;
  let footerCf = 0;
  let footerPaid = 0;
  let footerOwed = 0;
  let footerDue = 0;
  for (const row of rows) {
    footerFood = roundMoney(footerFood + row.food.amount);
    footerExtras = roundMoney(footerExtras + row.extras.amount);
    footerDrinks = roundMoney(footerDrinks + row.drinks.amount);
    if (row.carryForward != null) {
      footerCf = roundMoney(footerCf + row.carryForward);
    }
    if (row.paid != null) {
      footerPaid = roundMoney(footerPaid + row.paid);
    }
    if (row.owed != null) {
      footerOwed = roundMoney(footerOwed + row.owed);
    }
    footerDue = roundMoney(footerDue + row.dueWithTip);
  }

  const tipRate = analysis.billTotal > 0
    ? roundMoney((analysis.tipAmount / analysis.billTotal) * 100) / 100
    : 0;

  return {
    billDate: targetDate,
    prevBillDate,
    nextBillDate,
    isLatest,
    rows,
    footer: {
      foodTotal: footerFood,
      extrasTotal: footerExtras,
      drinksTotal: footerDrinks,
      billTotal: analysis.billTotal,
      totalDueWithTip: footerDue,
      carryForwardTotal: footerCf,
      paidTotal: footerPaid,
      owedTotal: footerOwed,
      paidByJP: analysis.totalPaid,
      tipRate,
      tipAmount: analysis.tipAmount,
    },
    balances: ledger.orderedNames.map((n) => ({
      userName: n,
      balance: roundMoney(ledger.balances[n] || 0),
    })),
  };
}

async function getUserBalanceInfo(sb: ReturnType<typeof createClient>) {
  const [bills, payments, opening] = await Promise.all([
    loadFinancialBills(sb),
    loadPayments(sb),
    loadOpeningBalances(sb),
  ]);
  const ledger = buildFinancialLedger(bills, payments, opening);
  const standardUsers = ledger.orderedNames.map((userName) => ({
    userName,
    balance: roundMoney(ledger.balances[userName] || 0),
    latestBillDue: ledger.userLatestBillDue[userName]
      ? ledger.userLatestBillDue[userName].due
      : 0,
    latestBillDate: ledger.userLatestBillDue[userName]
      ? ledger.userLatestBillDue[userName].date
      : null,
    isGuest: false,
  }));
  const guestUsers = ledger.guestNames
    .filter((userName) => roundMoney(ledger.balances[userName] || 0) !== 0)
    .map((userName) => ({
      userName,
      balance: roundMoney(ledger.balances[userName] || 0),
      latestBillDue: ledger.userLatestBillDue[userName]
        ? ledger.userLatestBillDue[userName].due
        : 0,
      latestBillDate: ledger.userLatestBillDue[userName]
        ? ledger.userLatestBillDue[userName].date
        : null,
      isGuest: true,
    }));
  return {
    users: [...standardUsers, ...guestUsers],
  };
}

async function getUserStatement(
  sb: ReturnType<typeof createClient>,
  userName: string,
) {
  const rawName = String(userName || "").trim();
  if (!rawName) throw new Error("Missing userName");
  const [bills, payments, opening] = await Promise.all([
    loadFinancialBills(sb),
    loadPayments(sb),
    loadOpeningBalances(sb),
  ]);
  const financialNames = opening.users.map((u) => u.userName);
  const canon = resolveFinancialName(rawName, financialNames);
  if (!canon) {
    throw new Error("No financial account for this name");
  }
  const ledger = buildFinancialLedger(bills, payments, opening);
  const settled = bills
    .filter((b) =>
      b.totalPaid != null && b.date.localeCompare(opening.billStartDate) >= 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  const openingUser = opening.users.find((u) => u.userName === canon);
  const openingBalance = openingUser ? openingUser.balance : 0;

  const paymentsByDate: Record<string, FinPayment[]> = {};
  for (const p of payments) {
    const pCanon = resolveFinancialName(p.userName, financialNames);
    if (pCanon !== canon) continue;
    if (!paymentsByDate[p.paymentDate]) paymentsByDate[p.paymentDate] = [];
    paymentsByDate[p.paymentDate].push(p);
  }

  const events: Array<{
    date: string;
    type: "opening" | "bill" | "payment";
    description: string;
    amount: number | null;
    billDate: string | null;
    balanceAfter: number;
    foodItems?: string;
  }> = [];

  const dateSet = new Set<string>();
  dateSet.add(opening.asOfDate);
  for (const b of settled) dateSet.add(b.date);
  for (const p of payments) {
    if (resolveFinancialName(p.userName, financialNames) === canon) {
      dateSet.add(p.paymentDate);
    }
  }
  const dates = Array.from(dateSet).sort();

  let balance = roundMoney(openingBalance);

  for (const date of dates) {
    const bill = settled.find((b) => b.date === date);
    if (bill) {
      const analysis = analyzeBillForFinancial(bill);
      const snapshots = ledger.billSnapshots[bill.date] || {};
      const snap = snapshots[canon];
      const share = analysis.userRows[canon] ||
        Object.entries(analysis.userRows).find(([n]) =>
          resolveFinancialName(n, financialNames) === canon
        )?.[1];
      const due = snap ? snap.dueWithTip : (share ? share.dueWithTip : 0);
      if (due > 0) {
        const claimedItems = snap
          ? [snap.food.items, snap.extras.items, snap.drinks.items]
            .filter((s) => String(s || "").trim() !== "")
            .join(", ")
          : "";
        balance = roundMoney(balance + due);
        events.push({
          date: normalizeIsoDate(date),
          type: "bill",
          description: "Bill",
          amount: due,
          billDate: date,
          balanceAfter: balance,
          foodItems: claimedItems,
        });
      }
    }
    const dayPayments = paymentsByDate[date] || [];
    for (const p of dayPayments) {
      balance = roundMoney(balance - p.amount);
      events.push({
        date: normalizeIsoDate(date),
        type: "payment",
        description: "Payment",
        amount: -p.amount,
        billDate: null,
        balanceAfter: balance,
      });
    }
  }

  events.push({
    date: normalizeIsoDate(opening.asOfDate),
    type: "opening",
    description: "Opening balance",
    amount: null,
    billDate: null,
    balanceAfter: roundMoney(openingBalance),
  });

  events.sort(compareStatementEventsDesc);

  return {
    userName: canon,
    currentBalance: roundMoney(ledger.balances[canon] || 0),
    openingAsOf: opening.asOfDate,
    transactions: events,
  };
}

async function getAllTransactions(sb: ReturnType<typeof createClient>) {
  const [bills, payments, opening] = await Promise.all([
    loadFinancialBills(sb),
    loadPayments(sb),
    loadOpeningBalances(sb),
  ]);
  const ledger = buildFinancialLedger(bills, payments, opening);
  const financialNames = opening.users.map((u) => u.userName);

  const orderIndex: Record<string, number> = {};
  for (const u of opening.users) {
    orderIndex[u.userName] = u.displayOrder;
  }
  orderIndex[FINANCIAL_GUEST_JOHN] = -1;
  for (let i = 0; i < ledger.guestNames.length; i++) {
    orderIndex[ledger.guestNames[i]] = 1000 + i;
  }

  const transactions: Array<{
    date: string;
    type: "opening" | "bill" | "payment";
    description: string;
    amount: number;
    billDate: string | null;
    userName: string | null;
    foodItems?: string;
    paymentId?: number;
  }> = [];

  for (const u of opening.users) {
    transactions.push({
      date: opening.asOfDate,
      type: "opening",
      description: u.userName + " - Opening balance",
      amount: roundMoney(u.balance),
      billDate: null,
      userName: u.userName,
    });
  }

  const settled = bills
    .filter((b) =>
      b.totalPaid != null && b.date.localeCompare(opening.billStartDate) >= 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  for (const bill of settled) {
    const analysis = analyzeBillForFinancial(bill);
    const snapshots = ledger.billSnapshots[bill.date] || {};

    for (const userName of ledger.orderedNames) {
      const snap = snapshots[userName];
      const due = snap ? snap.dueWithTip : 0;
      if (due <= 0) continue;
      const claimedItems = snap
        ? [snap.food.items, snap.extras.items, snap.drinks.items]
          .filter((s) => String(s || "").trim() !== "")
          .join(", ")
        : "";
      transactions.push({
        date: bill.date,
        type: "bill",
        description: userName + " - Bill",
        amount: roundMoney(due),
        billDate: bill.date,
        userName,
        foodItems: claimedItems,
      });
    }

    for (const guestName of ledger.guestNames) {
      const snap = snapshots[guestName];
      const due = snap ? snap.dueWithTip : 0;
      if (due <= 0) continue;
      const claimedItems = snap
        ? [snap.food.items, snap.extras.items, snap.drinks.items]
          .filter((s) => String(s || "").trim() !== "")
          .join(", ")
        : "";
      transactions.push({
        date: bill.date,
        type: "bill",
        description: guestName + " - Bill",
        amount: roundMoney(due),
        billDate: bill.date,
        userName: guestName,
        foodItems: claimedItems,
      });
    }

    const johnShare = findJohnBillShare(analysis);
    if (johnShare && johnShare.dueWithTip > 0) {
      const johnItems = [
        johnShare.food.items,
        johnShare.extras.items,
        johnShare.drinks.items,
      ]
        .filter((s) => String(s || "").trim() !== "")
        .join(", ");
      transactions.push({
        date: bill.date,
        type: "bill",
        description: FINANCIAL_GUEST_JOHN + " - Bill",
        amount: roundMoney(johnShare.dueWithTip),
        billDate: bill.date,
        userName: FINANCIAL_GUEST_JOHN,
        foodItems: johnItems,
      });
    }
  }

  for (const p of payments) {
    const canon = resolveLedgerName(p.userName, financialNames, ledger.guestNames);
    if (!canon) continue;
    transactions.push({
      date: p.paymentDate,
      type: "payment",
      description: canon + " - Payment",
      amount: roundMoney(p.amount),
      billDate: null,
      userName: canon,
      paymentId: p.id,
    });
  }

  const typeOrder: Record<string, number> = {
    payment: 0,
    bill: 1,
    opening: 2,
  };

  transactions.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    const ta = typeOrder[a.type] ?? 9;
    const tb = typeOrder[b.type] ?? 9;
    if (ta !== tb) return ta - tb;
    // Same-day payments: most recently recorded first (higher id = newer)
    if (a.type === "payment" && b.type === "payment") {
      return (b.paymentId || 0) - (a.paymentId || 0);
    }
    const ao = orderIndex[a.userName || ""] || 0;
    const bo = orderIndex[b.userName || ""] || 0;
    return ao - bo;
  });

  return { transactions };
}

async function recordPayment(
  sb: ReturnType<typeof createClient>,
  body: Record<string, unknown>,
) {
  const paymentDate = formatDate(body.paymentDate);
  const userName = String(body.userName || "").trim();
  const amount = Number(body.amount);
  if (!paymentDate || !userName) throw new Error("Missing paymentDate or userName");
  if (isNaN(amount) || amount <= 0) throw new Error("Invalid amount");
  if (isJohnGuestName(userName)) {
    throw new Error("Payments cannot be recorded for John");
  }
  const [bills, payments, opening] = await Promise.all([
    loadFinancialBills(sb),
    loadPayments(sb),
    loadOpeningBalances(sb),
  ]);
  const financialNames = opening.users.map((u) => u.userName);
  const guestNames = collectGuestNames(bills, payments, financialNames);
  const canon = resolveLedgerName(userName, financialNames, guestNames);
  if (!canon) throw new Error("No financial account for this name");
  const { error } = await sb.from("payments").insert({
    payment_date: paymentDate,
    user_name: canon,
    amount: roundMoney(amount),
  });
  if (error) throw new Error(error.message);
  return {
    ok: true,
    paymentDate,
    userName: canon,
    amount: roundMoney(amount),
  };
}

async function updatePayment(
  sb: ReturnType<typeof createClient>,
  body: Record<string, unknown>,
) {
  const id = Number(body.id);
  const paymentDate = formatDate(body.paymentDate);
  const amount = Number(body.amount);
  if (!id || !paymentDate) throw new Error("Missing id or paymentDate");
  if (isNaN(amount) || amount <= 0) throw new Error("Invalid amount");
  const { data, error } = await sb.from("payments").update({
    payment_date: paymentDate,
    amount: roundMoney(amount),
  }).eq("id", id).select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Payment not found");
  return {
    ok: true,
    id,
    paymentDate,
    amount: roundMoney(amount),
  };
}

async function deletePayment(
  sb: ReturnType<typeof createClient>,
  body: Record<string, unknown>,
) {
  const id = Number(body.id);
  if (!id) throw new Error("Missing payment id");
  const { data, error } = await sb.from("payments").delete().eq("id", id).select("id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Payment not found");
  return { ok: true, id };
}

// God Mode actions: only an admin account's session may call these.
const ADMIN_GET_ACTIONS = new Set([
  "getAllBillsFull",
  "getBillsSummary",
  "getBillFull",
  "getAllTransactions",
  "getUserBalanceInfo",
]);
const ADMIN_POST_ACTIONS = new Set([
  "analyzeBillImage",
  "completeBillUpload",
  "updateBillTotalPaid",
  "deleteBill",
  "setBillOpen",
  "recordPayment",
  "updatePayment",
  "deletePayment",
  "listAccounts",
  "createInvite",
  "issueResetCode",
  "revokeInvite",
  "setAccountLevel",
  "setAccountDisabled",
]);

async function doGet(sb: ReturnType<typeof createClient>, url: URL) {
  const action = url.searchParams.get("action") || "";
  const out: { error: string | null; data: unknown } = { error: null, data: null };
  try {
    if (ADMIN_GET_ACTIONS.has(action)) await requireAdmin(sb, url.searchParams.get("sessionToken"));
    if (action === "dates") out.data = await getDatesWithBills(sb);
    else if (action === "bill") out.data = await getBillForDate(sb, url.searchParams.get("date") || "");
    else if (action === "claims") out.data = await getClaimsForDate(sb, url.searchParams.get("date") || "");
    else if (action === "config") out.data = await getConfigNames(sb);
    else if (action === "productIcons") out.data = await getProductIcons(sb);
    else if (action === "getBillImage") out.data = await getBillImage(sb, url.searchParams.get("date") || "");
    else if (action === "getAllBillsFull") out.data = await getAllBillsFull(sb);
    else if (action === "getBillsSummary") out.data = await getBillsSummary(sb);
    else if (action === "getBillFull") out.data = await getBillFull(sb, url.searchParams.get("date") || "");
    else if (action === "getFinancialOverview") {
      out.data = await getFinancialOverview(sb, url.searchParams.get("billDate"));
    }
    else if (action === "getUserBalanceInfo") out.data = await getUserBalanceInfo(sb);
    else if (action === "getAllTransactions") out.data = await getAllTransactions(sb);
    else if (action === "getUserStatement") {
      out.data = await getUserStatement(sb, url.searchParams.get("userName") || "");
    } else throw new Error("Unknown or missing action");
  } catch (err) {
    out.error = err instanceof Error ? err.message : String(err);
  }
  return responseJson(out);
}

async function doPost(sb: ReturnType<typeof createClient>, req: Request) {
  let body: Record<string, unknown> = {};
  try {
    const txt = await req.text();
    if (txt) body = JSON.parse(txt);
  } catch {
    body = {};
  }
  const action = String(body.action || "");
  const out: { error: string | null; data: unknown } = { error: null, data: null };
  try {
    const admin = ADMIN_POST_ACTIONS.has(action) ? await requireAdmin(sb, body.sessionToken) : null;
    if (FEEDBACK_ACTIONS.has(action)) out.data = await dispatchFeedback(sb, action, body);
    else if (action === "submitClaims") out.data = await submitClaims(sb, body);
    else if (action === "connect") out.data = await connectAccount(sb, req, body);
    else if (action === "register") out.data = await registerAccount(sb, req, body);
    else if (action === "resetPassword") out.data = await resetAccountPassword(sb, req, body);
    else if (action === "changePassword") out.data = await changePassword(sb, req, body);
    else if (action === "previewInvite") out.data = await previewInvite(sb, req, body);
    else if (action === "whoAmI") out.data = await whoAmIAccount(sb, body.sessionToken);
    else if (action === "signOut") out.data = await signOutAccount(sb, body.sessionToken);
    else if (action === "listAccounts") out.data = await listAccounts(sb);
    else if (action === "createInvite") out.data = await createInvite(sb, body);
    else if (action === "issueResetCode") out.data = await issueResetCode(sb, body);
    else if (action === "revokeInvite") out.data = await revokeInvite(sb, body);
    else if (action === "setAccountLevel") out.data = await setAccountLevel(sb, admin!, body);
    else if (action === "setAccountDisabled") out.data = await setAccountDisabled(sb, admin!, body);
    else if (action === "analyzeBillImage") out.data = await analyzeBillImage(sb, body);
    else if (action === "completeBillUpload") out.data = await completeBillUpload(sb, body);
    else if (action === "updateBillTotalPaid") out.data = await updateBillTotalPaid(sb, body);
    else if (action === "deleteBill") out.data = await deleteBill(sb, body);
    else if (action === "setBillOpen") out.data = await setBillOpen(sb, body);
    else if (action === "recordPayment") out.data = await recordPayment(sb, body);
    else if (action === "updatePayment") out.data = await updatePayment(sb, body);
    else if (action === "deletePayment") out.data = await deletePayment(sb, body);
    else throw new Error("Unknown or missing action");
  } catch (err) {
    out.error = err instanceof Error ? err.message : String(err);
  }
  return responseJson(out);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceKey) {
    return responseJson({ error: "Missing Supabase environment variables", data: null }, 500);
  }
  const sb = createClient(supabaseUrl, serviceKey, { db: { schema: SCHEMA } });
  if (req.method === "GET") return doGet(sb, new URL(req.url));
  if (req.method === "POST") return doPost(sb, req);
  return responseJson({ error: "Method not allowed", data: null }, 405);
});
