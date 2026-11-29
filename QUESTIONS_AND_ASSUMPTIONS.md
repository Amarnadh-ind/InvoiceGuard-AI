# Questions & Assumptions

I had no access to the council. **None of these questions have been answered, and I have not invented answers.** The right-hand column is what I assumed so I could carry on.

| # | Question for the council | Why it matters | What I assumed instead |
|---|---|---|---|
| 1 | Which payment/ERP system does this feed, and what import format does it take? | Defines the output | None. The tool shows data on screen and records a decision. No export. |
| 2 | **May invoice images and data be processed by an external AI API?** Where may data be stored (UK only)? Is a DPIA needed? | May rule out this architecture entirely | Demo uses synthetic data only. The Gemini free tier is not suitable for real data: as I understand it, free-tier inputs can be used to improve Google's products (verify current terms). Production needs a paid, no-training, UK/EU-region option or a self-hosted model, with data-protection sign-off. |
| 3 | What exactly is a duplicate (same supplier and number? same amount and date?) and who resolves exceptions? | Sets rules and false-positive tolerance | Three rules: identical file; same normalised vendor + invoice number; same vendor + total + currency within 14 days. The first two are hard blocks. The amount rule can be overridden with a written reason. |
| 4 | Must duplicates also be checked against invoices already in the finance system, and for how far back? | A tool with an empty history catches nothing on day one | Only invoices uploaded to this tool are checked. Flagged as the biggest real-world gap. |
| 5 | Who may approve? Are there value thresholds or a second approver? | Workflow and audit | Any user may approve. One approver. No thresholds. Approver name is typed, not authenticated. |
| 6 | Are purchase orders mandatory? Should invoices be matched to a PO or goods receipt? | Biggest fraud and error control | Not mandatory, no matching. PO number is extracted and shown but not checked. |
| 7 | Which currencies and tax rules apply (VAT rates, reverse charge, non-UK suppliers)? | Currency and tax checks | GBP is the default. Any other currency is yellow for finance review. VAT rates are not validated, only that subtotal + tax = total. Two-decimal currencies only. |
| 8 | Is there a supplier master list with bank details? | Catches fake suppliers and changed bank details | None. Vendor matching is by normalised name only. |
| 9 | What file formats and scan qualities are common? Handwriting? Several invoices in one PDF? Volume per week? | Accuracy, cost, limits | Mostly digital PDFs plus some scans and phone photos, one invoice per file, English, around 500 a week. Poor scans are flagged yellow, unreadable ones red. 4 MB upload limit. |
| 10 | **What happens when extraction confidence is low?** Who looks, how fast, and is there an SLA? | Defines the human step | Low confidence is yellow: highlighted fields, source text shown, the clerk corrects and the checks re-run. A wrong "safe" is far worse than an extra review, so the tool leans cautious. |
| 11 | What are the data retention and audit requirements? Is the original document kept? | Storage design, GDPR | The original file is not stored. Extracted data, checks and decisions (name, time, note, override reason) are kept indefinitely. No retention policy. |
| 12 | Who uses it, on what devices, and with what accessibility needs? | UI and compliance (WCAG 2.2 AA for public bodies) | Desktop browser. Keyboard use, visible focus, status given in words as well as colour. Not formally audited. |
| 13 | Single sign-on / roles? | Authenticated approvals | None in the demo. Not suitable for production. |
| 14 | What does a wrong "safe" cost compared with a wrongly flagged invoice? | Sets how cautious triage is | A wrong "safe" costs far more. Any doubt becomes yellow or red. |

**Other assumptions:** English-language invoices; UK date order (dd/mm) for ambiguous dates, always marked medium confidence; the tool never initiates payment; all test data is synthetic.
