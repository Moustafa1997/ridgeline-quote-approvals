import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "csv-parse/sync";
import type { Approver, ContractPrice, Customer, PricingData, Product } from "../domain/types";

/** Read-only access to the nightly reporting export. Never writes. */
export const DEFAULT_REPORTING_DIR = resolve("data/reporting_db");

export interface ReportingDb extends PricingData {
  approvers: Map<string, Approver>;
  exportedAt: Date;
}

function readCsv(dir: string, file: string): Record<string, string>[] {
  return parse(readFileSync(join(dir, file), "utf8"), { columns: true, skip_empty_lines: true, trim: true });
}

const orNull = (s: string | undefined) => (s ? s : null);

function money(raw: string, where: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Bad price "${raw}" in ${where}`);
  return n;
}

export function loadReportingDb(dir = DEFAULT_REPORTING_DIR): ReportingDb {
  const products = new Map<string, Product>();
  for (const r of readCsv(dir, "products.csv")) {
    products.set(r.part_number, {
      part_number: r.part_number,
      description: r.description,
      list_price: money(r.list_price, `products.csv ${r.part_number}`),
      status: r.status,
      replaced_by: orNull(r.replaced_by),
    });
  }

  const customers = new Map<string, Customer>();
  for (const r of readCsv(dir, "customers.csv")) {
    customers.set(r.customer_id, {
      customer_id: r.customer_id,
      name: r.name,
      region: r.region,
      pricing_tier: r.pricing_tier,
    });
  }

  const contractPrices: ContractPrice[] = readCsv(dir, "contract_prices.csv").map((r) => ({
    customer_id: r.customer_id,
    part_number: r.part_number,
    contract_price: money(r.contract_price, `contract_prices.csv ${r.customer_id}/${r.part_number}`),
    valid_from: r.valid_from,
    valid_to: r.valid_to,
  }));

  const approvers = new Map<string, Approver>();
  for (const r of readCsv(dir, "approvers.csv")) {
    approvers.set(r.approver_id, {
      approver_id: r.approver_id,
      name: r.name,
      role: r.role,
      region: r.region,
      backup_approver_id: orNull(r.backup_approver_id),
      out_of_office_from: orNull(r.out_of_office_from),
      out_of_office_to: orNull(r.out_of_office_to),
    });
  }

  const meta = JSON.parse(readFileSync(join(dir, "export_metadata.json"), "utf8")) as { exported_at: string };
  const exportedAt = new Date(meta.exported_at);
  if (Number.isNaN(exportedAt.getTime())) throw new Error(`Bad exported_at: ${meta.exported_at}`);

  return { products, customers, contractPrices, approvers, exportedAt };
}
