import { round2 } from "./money";
import type { ContractPrice, DraftQuote, PricingData, ReviewFlag } from "./types";

export type PriceSource = "contract" | "list" | "missing";

export interface PricedLine {
  line: number;
  part_number: string;
  quantity: number;
  list_unit_price: number;
  unit_price: number; // contract or list, before proposed discount
  price_source: PriceSource;
  list_total: number;
  net_total: number;
}

export interface PricedQuote {
  draft_id: string;
  lines: PricedLine[];
  list_total: number;
  net_total: number;
  effective_discount_pct: number;
  flags: ReviewFlag[];
}

type ContractMatch =
  | { kind: "valid"; contract: ContractPrice }
  | { kind: "expired"; contract: ContractPrice }
  | { kind: "none" };

/** Contract price matched on customer AND part. Dates are YYYY-MM-DD, so string compare is safe. */
export function findContract(
  contracts: ContractPrice[],
  customerId: string,
  partNumber: string,
  today: string,
): ContractMatch {
  const matches = contracts.filter((c) => c.customer_id === customerId && c.part_number === partNumber);
  const valid = matches
    .filter((c) => c.valid_from <= today && today <= c.valid_to)
    .sort((a, b) => b.valid_from.localeCompare(a.valid_from));
  if (valid.length > 0) return { kind: "valid", contract: valid[0] };
  const expired = matches.filter((c) => c.valid_to < today).sort((a, b) => b.valid_to.localeCompare(a.valid_to));
  if (expired.length > 0) return { kind: "expired", contract: expired[0] };
  return { kind: "none" };
}

/**
 * Prices a draft. Pure: `today` is the policy date (YYYY-MM-DD) from the clock.
 * Effective discount = 1 - net total / list-price total, as a percentage rounded to 2 decimals.
 */
export function priceDraft(draft: DraftQuote, data: PricingData, today: string): PricedQuote {
  const flags: ReviewFlag[] = [];
  const discount = draft.proposed_discount_pct / 100;

  if (!data.customers.has(draft.customer_id)) {
    flags.push({ line: null, reason: `customer ${draft.customer_id} not found in reporting database` });
  }

  const lines: PricedLine[] = draft.lines.map((l) => {
    const product = data.products.get(l.part_number);
    if (!product) {
      flags.push({ line: l.line, reason: `part ${l.part_number} not found in reporting database, no price` });
      return {
        line: l.line,
        part_number: l.part_number,
        quantity: l.quantity,
        list_unit_price: 0,
        unit_price: 0,
        price_source: "missing",
        list_total: 0,
        net_total: 0,
      };
    }
    if (product.status !== "active") {
      const repl = product.replaced_by ? `, replaced by ${product.replaced_by}` : "";
      flags.push({ line: l.line, reason: `part ${l.part_number} is ${product.status}${repl}` });
    }

    const match = findContract(data.contractPrices, draft.customer_id, l.part_number, today);
    let unitPrice = product.list_price;
    let source: PriceSource = "list";
    if (match.kind === "valid") {
      unitPrice = match.contract.contract_price;
      source = "contract";
    } else if (match.kind === "expired") {
      flags.push({
        line: l.line,
        reason: `contract price expired ${match.contract.valid_to}, list price used`,
      });
    }

    return {
      line: l.line,
      part_number: l.part_number,
      quantity: l.quantity,
      list_unit_price: product.list_price,
      unit_price: unitPrice,
      price_source: source,
      list_total: round2(product.list_price * l.quantity),
      net_total: round2(unitPrice * (1 - discount) * l.quantity),
    };
  });

  const listTotal = round2(lines.reduce((s, l) => s + l.list_total, 0));
  const netTotal = round2(lines.reduce((s, l) => s + l.net_total, 0));
  const effective = listTotal > 0 ? round2((1 - netTotal / listTotal) * 100) : 0;

  return {
    draft_id: draft.draft_id,
    lines,
    list_total: listTotal,
    net_total: netTotal,
    effective_discount_pct: effective,
    flags,
  };
}
