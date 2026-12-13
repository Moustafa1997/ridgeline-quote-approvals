export interface DraftLine {
  line: number;
  part_number: string;
  description: string;
  quantity: number;
  unit: string;
  extraction_confidence: number;
}

export interface DraftQuote {
  draft_id: string;
  rfq_id: string;
  customer_id: string;
  created_at: string;
  prepared_by: string;
  proposed_discount_pct: number;
  lines: DraftLine[];
  note?: string;
}

export interface Product {
  part_number: string;
  description: string;
  list_price: number;
  status: string;
  replaced_by: string | null;
}

export interface Customer {
  customer_id: string;
  name: string;
  region: string;
  pricing_tier: string;
}

export interface ContractPrice {
  customer_id: string;
  part_number: string;
  contract_price: number;
  valid_from: string; // YYYY-MM-DD
  valid_to: string; // YYYY-MM-DD
}

export interface Approver {
  approver_id: string;
  name: string;
  role: string;
  region: string;
  backup_approver_id: string | null;
  out_of_office_from: string | null;
  out_of_office_to: string | null;
}

/** line = null means the flag is about the whole quote. */
export interface ReviewFlag {
  line: number | null;
  reason: string;
}

export interface PricingData {
  products: Map<string, Product>;
  customers: Map<string, Customer>;
  contractPrices: ContractPrice[];
}
