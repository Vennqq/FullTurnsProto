# Floor 1 – AI back office (Full Turns)

Branch `review-for-local`: everything built for Floor 1, for local review.

| Folder | What it is |
|---|---|
| `agents/` | Operating manual and shift prompts for the AI employees (Email, Work Order, Drive, Calendar, Task Master, Bookkeeper). The live scheduled tasks use these, with later changes: hourly check runs 24/7 and only wakes employees with work, Gmail labeling is off (handled email is tracked in the Audit Log), and the Bookkeeper creates Square **draft** invoices only. |
| `boards/` | Floor 1 Boards page (Work Order Board + Task Board), reads/writes the "00 Floor 1 HQ" Google Sheet. |
| `office/` | Floor 1 virtual office page (live view of the employees, handoffs and audit log). |
| `whatsapp/bot/` | WhatsApp Manager bot (Node, Baileys) for a spare WhatsApp number, deployable on Railway, plus `apps-script/Code.gs` for the HQ sheet. See its README. |

Rules the agents follow: no emails, WhatsApp messages or Square invoices are sent without David's approval.
