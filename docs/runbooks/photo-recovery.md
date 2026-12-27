# Independent storage recovery (HON-217, HON-20)

This proposed operator stack is outside the app. It has no automatic deployment. Publishing code creates no account, bucket or schedule. Use synthetic storage only until the owner approves the provider, contracts, regions, credential handling, retention, deletion workflow and activation. Confirm compliance scope independently.

## Prepare an isolated rehearsal

1. In a separate AWS account prepare a dedicated empty private S3 bucket, block public access, enable versioning, restrict bucket policy to approved roles and enforce TLS and the selected KMS key. Review retention before enabling any lock or lifecycle. Never expire bytes referenced by retained manifests. Do not share the bucket with a different source. Keep a recovery role and key recovery process separate from the application.
2. Use a synthetic Supabase project. Create two synthetic studios with different UUIDs. Upload a known image to each treatment-images studio/client prefix and one private portrait to client-identification-photos. Keep expected paths and independent checksums. Include archived rows in the database fixture. Confirm region and endpoint match the project's S3 settings. Store only accessKeyId and secretAccessKey as JSON in Secrets Manager. Scope source access to listing and reading these buckets where supported. Supabase S3 project keys can be powerful. Never expose them to a browser or app processes.
3. The Lambda role needs access to that secret, function logs, bucket versioning, public access block and list (missing keys must return 404), object reads and conditional writes on photos/v1 and snapshots/v1, and KMS GenerateDataKey and Decrypt for this key. Deny deletes, unconditional overwrites and policy changes. Restrict recovery to versioned reads, bucket checks and decrypt. No source credentials are needed for recovery.
4. Validate schedule.yaml using SAM in the infrastructure environment. Package the two mjs files at the function root. Node 22 Lambda supplies AWS SDK v3. Confirm the runtime supports IfNoneMatch and ChecksumSHA256. Deploy only in the approved isolated account with Enabled=no. IncludePortraits must be explicitly yes or no. Select yes whenever that bucket is in use. Invoke once manually against synthetic data and retain the returned receipt separately. The log includes only snapshot locator, version, digest and counts.

## Qualify the recovery

On a restricted, encrypted scratch host with Node 22 and the approved AWS SDK v3 client-s3 installed, assume the read-only recovery role. Supply AWS_REGION, VAULT_ACCOUNT, VAULT_BUCKET, VAULT_KEY_ARN, SOURCE_PROJECT, the trusted JSON RECOVERY_RECEIPT and one synthetic STUDIO_ID via the operator environment. Use a fresh destination under an operator-only parent.

    node scripts/ops/photo-recovery/index.mjs /private/scratch/new-drill

Only verified files enter the verified directory. Quarantine incomplete output. Verify the other studio is absent. Change and remove synthetic source objects and recover the older receipt again. Match paths and checksums to independent expected values. Pair with the database restore drill in restore-drill.md. Reconcile the matching database snapshot, current deletion register and consent status before any reimport. The tool never changes clinical rows or writes into Supabase. Never reactivate an archived image or restore a purged portrait to service. Securely dispose of scratch data after sign-off.

## Monitor and stop

After separate approval enable the hourly schedule. Test the subscribed SNS destination with a deliberate synthetic failure and a missed invocation. Errors and 90 minutes of missing invocations have separate alarms. Monitor successful receipt age and bucket totals independently. The cadence is not a recovery guarantee. Disable the schedule on an incident without deleting the vault or key. Rehearse monthly and after key changes.

The worker inventories twice and rejects changing listings, empty snapshots and missing buckets. A HEAD request per object verifies prior version metadata, not an independent reread of source bytes. A changed object gets a new opaque key. Source removals do not delete backups. A stable inventory cannot detect losses predating a run. Compare against expected database counts separately. The worker is sequential and bounded to 32 MiB per photo and per manifest. Measure backfill and steady-state against the 15-minute Lambda timeout. For large backfills use the same handler in a supervised long-running Node job, never publish partial results. No automatic purge is included.

## Independent manifest monitor

Use monitor.yaml as a separate stack after validating the writer. It is disabled by default. Use a separate role with logging, bucket versioning and public-access inspection, listing limited to snapshots/v1/, manifest reads and the necessary KMS permissions. Deny access to the source secret, original photo objects and writes. Keep the same vault, project, key and portrait setting as the writer.

On synthetic infrastructure, wait for two successful scheduled snapshots. Verify the monitor manually before activation. A check lists up to 32 manifests from the last three hours and reads the latest two. It checks storage checksums, version presence, KMS key, project, time bounds, selected buckets and unique paths. It reports counts and age only. It does not download photos, establish receipt authenticity or replace the isolated restore and database comparison. Confirm access constraints in the deployed account.

The proposed cadence is every 15 minutes. A capture age of 90 minutes or more, a removed path, invalid evidence or too few manifests causes a function error. The separate missing-invocations alarm covers a silent monitor. Verify delivery of both alerts to the approved topic before relying on them. A removal may be an authorized deletion or a replaced portrait. Investigate with the deletion register. Never restore automatically. The next pair can agree even after loss, so preserve alerts independently and keep investigations open until reconciled. Pausing the monitor does not stop the writer.

Rehearse a failed write, a disabled schedule and replacement of one synthetic photo with another of equal size. Verify that unchanged total counts do not mask removal. Document verified timings and notification delivery with the restore drill.
