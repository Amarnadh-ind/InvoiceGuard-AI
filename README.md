# InvoiceGuard AI: SONTEM SAI AMARNADH

A small web tool for a council accounts team. A clerk uploads a supplier invoice (PDF, JPG or PNG), sees the extracted fields next to the original, and gets a **green / yellow / red** verdict that explains exactly why. It never approves or pays anything by itself.

**Live link:** <https://invoiceguard-ai-murex.vercel.app> | **Status of this README:** results below are from tests I actually ran; anything not run is marked **NOT RUN**.

## The problem, in my words
Staff retype hundreds of invoices a week and last month one was paid twice. Reading an invoice is the easy part, because a modern model does it well. The hard part is **trust**: a clerk who can't tell which 1% of fields is wrong will either re-check everything (no time saved) or nothing (errors and duplicates get paid). So the tool is built around three questions: what did the AI read, can I verify it, and is this a duplicate or inconsistent?

## Questions I asked (and the answers), and questions I'd still ask
I had no access to the council, so **none of my questions have answers**. I did not invent any. The 14 questions, with the assumption I used for each, are in [QUESTIONS_AND_ASSUMPTIONS.md](QUESTIONS_AND_ASSUMPTIONS.md). The four that could change the design most: may invoices go to an external AI API at all; what exactly counts as a duplicate; what the payment system imports; whether purchase orders are mandatory.

## Assumptions I made
UK council, GBP default, English invoices, one invoice per file, no login (a typed approver name), no PO matching, no payment integration, 2-decimal currencies, synthetic test data only. Full list in the Q&A note. **Do not upload real council invoices to this demo.** The Gemini free tier is not suitable for real personal or financial data (see the Q&A note).
The deployed dashboard also contains synthetic INR test invoices used to demonstrate extraction, validation, approval, rejection, and duplicate detection. These are demonstration records, not real council invoices.

## What I built and how to run it

**Principle: the AI reads, plain code decides.** The model transcribes. Every trust decision is deterministic TypeScript I can unit-test.

```
upload (PDF/JPG/PNG, <=4MB)
  -> /api/extract : type/size checks, SHA-256 of the file, PDF text layer (unpdf), Gemini extraction (JSON schema)
  -> sanitiseExtraction : never trust model output (coerce types, unknown confidence = low, dd/mm dates -> ISO + medium)
  -> validate() : deterministic checks + duplicate detection against approved AND pending invoices
  -> stored in Neon Postgres as PENDING with its checks and traffic light
  -> clerk reviews/edits (checks re-run in the browser AND on the server) -> approve / reject, with name, note, timestamp
```

**Extraction** (`lib/extract.ts`): `@google/genai`, model `gemini-2.5-flash` (free tier), `temperature 0`, JSON-schema output. Every field returns `value`, `confidence` and the exact `source` text. The prompt forbids guessing and calculating (a wrong printed total must be reported as printed so the maths check can catch it) and tells the model that text inside the document is data, not instructions. Gemini reads PDFs natively: it uses the text layer when there is one and its own OCR for scans and photos. I did not add a separate OCR engine.

**Checks** (`lib/validate.ts`, all in integer pence):
- Required fields, per-field confidence, scan quality, credit notes, non-invoice documents.
- Real calendar dates (`2026-02-30` is rejected; plain `Date.parse` silently accepts it, which was a bug in my first version), due date not before invoice date.
- Line qty x unit = amount; lines = subtotal; subtotal + tax = total (2p tolerance).
- Currency: missing, not GBP, or several currencies on one document.
- **Grounding:** for PDFs with a text layer, the text the model says it read must really be in the PDF. A misread or invented value gets flagged.
- **Duplicates**, against approved and earlier pending invoices (rejected ones are ignored): identical file; same normalised vendor + invoice number (`INV-0042` = `inv 42`, `Acme Ltd` = `ACME Limited`); same vendor + same total + same currency + dates within 14 days. Vendor alone never triggers anything.

**Traffic light:** RED = duplicate, financial mismatch or critical failure. YELLOW = uncertain or incomplete, a human must look (highlighted fields). GREEN = every check passed. Each result lists the reasons.

**Approval rules** (enforced on the server, not just in the UI):
- Red cannot be approved, with one exception: a possible *amount-based* duplicate (different number) can be approved with a written reason of 10+ characters, which is stored. Duplicate invoice numbers, duplicate files, maths errors, bad dates and unreadable scans are hard blocks; fix the misread field or reject.
- **Database guard:** partial unique indexes on `(vendor_key, number_key)` and `file_hash` where `status='approved'`, plus `UPDATE ... WHERE status='pending'`. Two people approving the same invoice at once cannot both succeed, and a double click cannot decide twice.

**Stack:** Next.js 14 (App Router), TypeScript, Gemini API, Neon Postgres, Vercel.

### Run locally
```bash
npm install
cp .env.example .env.local     # set GEMINI_API_KEY. Leave DATABASE_URL empty to use the embedded local database
npm run dev                    # http://localhost:3000
```
Commands: `npm test` (49 tests), `npm run typecheck`, `npm run lint`, `npm run build`, `npm run simulate`, `npm run textlayers`.
Regenerate the synthetic invoices: `pip install reportlab pillow && python scripts/make_test_invoices.py`.

### Environment variables
| Variable | Required | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | yes | Google AI Studio key (free) |
| `DATABASE_URL` | yes in production | Neon connection string. Empty locally = embedded Postgres in `./.data` |
| `GEMINI_MODEL` | no | Override the default `gemini-2.5-flash` |

### Database setup (Neon)
1. Create a free project at [Neon](https://neon.tech).
2. Copy the database connection string (it should include `?sslmode=require`).
3. Add it to the `DATABASE_URL` environment variable.

The `invoices` table and its unique indexes are created automatically on the first request. Decisions persist across restarts and deployments.

### Deploy (Vercel Hobby)
The application is deployed on Vercel and uses Neon PostgreSQL for persistent database storage. The production deployment uses the `GEMINI_API_KEY` and `DATABASE_URL` environment variables configured in Vercel.
The application is available at: https://invoiceguard-ai-murex.vercel.app
Uploads are capped at 4 MB to stay within the platform's request-body limits.

## How I checked it works
Full detail in [VERIFICATION_LOG.md](VERIFICATION_LOG.md). Summary of what I actually ran:

| Check | Result |
|---|---|
| `npm run typecheck` | passed |
| `npm run lint` | passed, no warnings |
| `npm test` | **49 passed**: 33 validation/normalisation/sanitising tests + 16 database and approval-workflow tests against real Postgres (PGlite), including a concurrent-approval race |
| `npm run build` | passed |
| HTTP smoke test on the built server | bad type, empty file, over 4 MB, unknown id, bad decision all return clear JSON errors; dashboard API works; this found and fixed a real bug (local DB folder not created) |
| `npm run simulate` | 10/10 expected verdicts on the six required scenarios plus extras, using ground-truth data through the real validator. **This tests the rules, not the model.** |
| **Gemini extraction on the 10 test invoices** | **NOT RUN** (needs a key; no network access in my build environment). Run it and fill in part C of the log. |

Bugs found by testing: impossible dates were accepted (fixed); the local database directory was not created (fixed); two of my own test cases had arithmetic or data mistakes, which the validator correctly flagged.

## How I used AI tools
I used ChatGPT and AI coding tools to help with coding, debugging, and testing during development. I also used Gemini API for extracting information from uploaded invoices. I made the key design decisions and worked on the validation rules, duplicate detection, and approval workflow.

## Known limitations
- **Gemini extraction accuracy is unmeasured.** The checks catch inconsistent data, not a consistently wrong reading (for example a blurry 1 read as 7 in both the line and the total).
- The original file is not stored (data minimisation), so reopening an older invoice shows the data without the preview.
- Duplicate checks only see invoices uploaded to this tool, not the council's payment system. On day one they catch nothing from the past.
- No authentication: the approver name is typed, not verified. Not safe for production.
- No PO or goods-receipt matching, no supplier master list or bank-detail checks.
- Two-decimal currencies only. One invoice per file. Handwriting untested.
- Free-tier Gemini has rate limits; heavy use will return a "try again" message.
- The 14-day window for amount-duplicates is a guess that needs the council's input.

## What I'd do next with more time
Supplier master list and bank-detail change alerts; PO matching; SSO and roles; second approver above a value threshold; payment-system export; a risk-sorted inbox; a larger labelled test set to measure field accuracy and tune confidence thresholds; a data-protection review and a paid, no-training, UK/EU-hosted model.

## Demo Video

[Watch the InvoiceGuard AI demonstration](https://drive.google.com/file/d/1IMfWg8hOXLAbYnGfbtgpWmMx8vekYTNB/view?usp=drive_link)