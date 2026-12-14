# Booking timezone parity

The booking app and PostgreSQL independently convert studio wall-clock times into UTC. A timezone data mismatch can make the database refuse an app-offered slot. Capture the serving runtime and check database parity before enabling affected studios or following a timezone-data upgrade.

Use an authorized platform-operator session with an active studio to open `/api/admin/runtime?probe=timezone` on the deployment under review. Save the serving Node, ICU, timezone data, deployment and offset sample values. Keep this response private. Match the exact Node, ICU and timezone data versions for the parity CLI.

Supply the explicitly selected, trusted PostgreSQL URL as `TZ_PARITY_DB_URL` using the existing secret environment. Run the following in the project checkout.

```sh
node scripts/verify-tz-tier-parity.mjs --db-url-env
```

By default the read-only transaction checks 732 UTC days, taking four samples per day across every zone listed by `Intl`, UTC, and all stored studio zone spellings. Around a clock transition detected by either tier it samples each minute within that six-hour window. Use `--from YYYY-MM-DD` and `--days 1-732` to reproduce a bounded check. The report lists any stored aliases separately and gives sample counts, unsupported names, and the first disagreement per zone. This is a finite sampled check.

Exit 0 means both tiers matched all sampled offsets and both recognized every checked zone. Exit 1 means at least one mismatch or unsupported zone. Exit 2 means the check could not establish parity, including a failed connection, incomplete response, or invalid arguments. The expected inventory and sample SQL are exported as `INVENTORY_SQL` and `SAMPLE_SQL` in the script for local reproduction.
