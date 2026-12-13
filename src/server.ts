import { createApp } from "./api/app";
import { loadRules } from "./config/rules";
import { loadReportingDb } from "./data/reportingDb";
import { DEFAULT_DB_PATH, QuoteStore } from "./store/quoteStore";

/** npm start: review and approval API on PORT (default 3000). Run `npm run process` first to load quotes. */
const port = Number(process.env.PORT || 3000);
const dbPath = process.env.DB_PATH || DEFAULT_DB_PATH;

const rules = loadRules();
const { approvers } = loadReportingDb();
const store = new QuoteStore(dbPath);
const app = createApp({ store, approvers, rules });

const server = app.listen(port, () => {
  const count = store.list().length;
  console.log(`Ridgeline Quote Approvals API on http://localhost:${port} (${count} quotes in ${dbPath})`);
});

const shutdown = () => server.close(() => (store.close(), process.exit(0)));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
