# Decision record 0031: Public IP on the speed dashboard

Date: 2026-12-14. Status: accepted. Chosen by: the lead agent, with the consultant model's review, which changed row 1 from on by default to off by default. Owner should review: no. The owner approved rows 1 and 2 as shipped in 0.8.8 on 2026-12-14.

| # | Question | Options | Choice and reason | Owner should review |
| --- | --- | --- | --- | --- |
| 1 | Default | On, or off with a switch | Off. The setting `speed.recordPublicIp` and a Record public IP switch on the dashboard's result card change the same value. Scheduled tests run every hour, so on by default would build an address history the user never asked for | no, approved by the owner on 2026-12-14 |
| 2 | Decision 0012 row 4 | Keep it for everyone, or depart from it when the user asks | Depart from it for users who turn the switch on. Row 4 says raw network identifiers are never stored or exported. With the switch on, each result keeps the public address the provider saw, only on this computer, and the CSV export gains a `public_ip` column. Network ids stay salted hashes, and the gateway's MAC and address are still never stored | no, approved by the owner on 2026-12-14 |
| 3 | Where the address comes from | A separate lookup service, or each provider | Each provider, so no new host is contacted. Cloudflare: `https://speed.cloudflare.com/cdn-cgi/trace`, the `ip=` line. That host is already on the runner allow-list. M-Lab: `ConnectionInfo.Client` in the ndt7 server measurements, without the port or IPv6 brackets. Not every server sends it [Likely], and then the result has no address. LibreSpeed: `backend/getIP.php` on the configured server, from `processedString` in JSON or the plain body | no |
| 4 | Decision 0012 row 5 | No extra Cloudflare request, or one | One extra request, only while the switch is on: the trace page, without cookies, in parallel with the test. Cloudflare already sees the address from the test traffic, as the privacy notice says. Result logging stays off | no |
| 5 | A lookup that fails | Fail the test, or keep the result | Keep the result with no address. Each lookup has a 5-second limit, reads at most 4,096 characters and never rejects | no |
| 6 | Checks | Trust the runner, or check again | The runner keeps only text that looks like an address and drops it when the run did not ask. Main reads the setting when the test starts, sends it to the runner, and stores the address only if the setting was on and `net.isIP` accepts it. The contract caps the field at 64 characters | no |
| 7 | Storage | A new table, or a column | Speed migration version 2 adds `public_ip TEXT` to `speed_results`. Older results read as null. Results are still deleted after a year | no |
| 8 | Display | Live, or with the result | With the result: the card shows the address of the finished test, or of the newest stored result, and "n/a" when there is none. The live status has no address | no |

## Checks

The LibreSpeed e2e test now turns the switch on and runs against the real LibreSpeed server image, and the card shows the address the server saw. The Cloudflare trace page was fetched with curl: it has the `ip=` line and answers any origin (`Access-Control-Allow-Origin: *`). Not checked: a real Cloudflare or M-Lab run from the app with the switch on.
