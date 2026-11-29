# Job Link

Job Link turns campus placement invitations into concise Gmail alerts. An hourly Google Apps Script trigger checks messages from configured placement officers and sends each alert to the mailbox that installed the script. The trigger runs on Google's servers, so it keeps working when your computer is off.

Each alert contains the **job role**, **salary or stipend**, **eligibility**, and a **Job Link** button for the registration URL from the original email. An optional inline image can open the same URL. You complete registration yourself.

## Set up

1. Sign in to the Gmail or Google Workspace account that receives placement notices. Create a standalone project at [Google Apps Script](https://script.google.com/home).
2. Paste [Code.gs](Code.gs) into the editor's default script file. Add a script named `Placement` and paste [Placement.gs](Placement.gs) into it.
3. In **Project Settings**, enable **Show `appsscript.json` manifest file in editor**. Replace that manifest with [appsscript.json](appsscript.json). It enables the [advanced Gmail service](https://developers.google.com/apps-script/guides/services/advanced). For a standard Google Cloud project, also enable Gmail API in that project.
4. In **Project Settings → Script Properties**, set `PLACEMENT_SENDERS` to a comma-separated list of exact placement sender addresses. Example value `placements@college.example`. Optionally set `TARGET_BATCHES` to a comma-separated list of four-digit graduation years, such as `2027,2028`. Leave it blank to accept any batch.
5. Run `installJobLink` and authorize the requested access. **Triggers** should show one hourly `checkPlacementMail` trigger. Run `sendJobLinkTest` to receive a synthetic preview in the same Gmail account.

To stop the hourly scan, remove `checkPlacementMail` from the project's **Triggers** page. Use **Executions** to check whether a run succeeded. Run `checkPlacementMail` manually for an immediate check.

### Add a clickable image

In your own Apps Script project, create a `JobLinkPhoto` script. Define `JOB_LINK_PHOTO_BASE64` as a string containing a JPEG encoded in Base64. This puts the image inside the email without external hosting. The image and button open the same registration URL. The `.gitignore` excludes `JobLinkPhoto.gs` from Git.

## How it works

- The Gmail API uses read-only access to find messages from configured senders and read their bodies without changing read status.
- The parser uses labelled text and HTML links to extract the advertised fields. It skips recognised expired deadlines, mismatched configured batches, result announcements, and messages without a clear HTTPS registration link. An existing notice received before setup can qualify if it has a recognised open deadline.
- MailApp sends each summary to the authenticated mailbox. A script lock keeps overlapping scans from sending concurrently. Script Properties store message IDs and registration URL hashes for deduplication, with a Sent lookup for alerts that may already have been delivered.

The parser reads the body of the email. Details in attachments or unusual layouts may be missing, and links found only in attachments are skipped. Deadline parsing assumes India Standard Time. Google Workspace administrators can restrict Apps Script or the Gmail API, and [Apps Script quotas](https://developers.google.com/apps-script/guides/services/quotas) apply.

## Test locally

With Node.js 20 or newer, run the tests from this directory. The tests use synthetic messages and mocked Google services.

```sh
node --test job-link.test.cjs
```
