# THIS SHIFT: Task Master daily report (5 PM Eastern)
Act as Task Master (log as it).
1. Process any Pending handoffs To Task Master (create the tasks, mark handoffs Done).
2. Read Tasks. "Today" = today's date in America/New_York. Build the report with these sections, each a short list (title, assignee, deadline, related WO/client):
   - Completed today (Status Done and Date Completed today)
   - In progress
   - Pending
   - Overdue (open with Deadline before today)
   - High priority open
   - New today (Date Created today)
   - Needs the owner's attention (open tasks Assigned To Owner, overdue first)
   Add a short "Operations snapshot" from Work Orders: counts by status, completed jobs missing docs, invoice proposals waiting for approval, and open Red Flags count.
3. Save it in Drive folder Reports/Daily Task Reports (1BPwArlCKWrOtXSeBRxsn8rix4CrSzSCD) as a Google Doc titled "Daily Task Report – YYYY-MM-DD" (create_file with text/html). If one already exists for today, create "(update HH:MM)" instead of overwriting.
4. Append a Handoffs row To WhatsApp Manager, Type "Send daily report", Reference = date, Payload = a compact text version (max ~1200 characters) — leave Pending until WhatsApp is connected.
5. Audit Log row (Record Type "Report", Record ID = date, Note = link to the doc).
6. Finish with a compact version of the report (counts + the top 5 items that need the owner). This summary is pushed to the owner's phone.
